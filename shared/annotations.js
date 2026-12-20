/*
 * IonScrape — „Warstwa nad stroną” (v0.1.43): adnotacje (notatki, tagi,
 * ocena), słownik tagów, reguły ukrywania i ustawienia nakładki.
 * CZYSTA LOGIKA (bez DOM) + cienki, asynchroniczny magazyn w
 * chrome.storage.local (Annotations.Store) — używana przez panel, stronę
 * ustawień i content script (ten ostatni tylko CZYTA dane).
 *
 * Wszystko LOKALNIE: adnotacje i reguły nigdy nie są wysyłane poza
 * przeglądarkę — nie wchodzą do webhooka, skryptów generatora ani pliku
 * przepisów (osobne klucze storage, do których te moduły nie sięgają).
 *
 * Klucze storage (osobne, wersjonowane):
 *   ionscrape_annotations     -> { schemaVersion, items: Annotation[] }
 *   ionscrape_ann_tags        -> { schemaVersion, tags: Tag[] }
 *   ionscrape_hide_rules      -> { schemaVersion, rules: HideRule[] }
 *   ionscrape_layer_settings  -> Settings
 *
 * Adnotacja:
 *   { id, scope: 'domain'|'page'|'entity'|'element', key, target, tags[],
 *     note, rating (0 = brak, 1–5), color, createdAt, updatedAt }
 *   target zależnie od zakresu:
 *     domain  { host }
 *     page    { url }
 *     entity  { url }  — encja po adresie linku (profil, firma, ogłoszenie)
 *             { host, value, field?, locator? } — encja po wartości pola
 *               klucza przepisu (locator = jak znaleźć wartość w elemencie
 *               listy, żeby nakładka mogła oznaczyć element na stronie)
 *     element { url, selector, selectorType, anchor } — rozwiązanie
 *               awaryjne: selektor + kotwica tekstowa na danej stronie
 *   Klucz (key) NIE jest zaufany z pliku ani storage — zawsze liczony z
 *   target przez keyOf() (normalizacja adresu: bez utm_* i innych
 *   parametrów śledzących, bez fragmentu, opcjonalnie bez „www.”).
 *
 * Budżet: bez „unlimitedStorage” — maks. liczba adnotacji i rozmiar
 * (LIMITS), czytelny komunikat po przekroczeniu (jak historia przebiegów).
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};

  const SCHEMA_VERSION = 1;
  const FORMAT = 'ionscrape-annotations';
  const KEYS = {
    ANNOTATIONS: 'ionscrape_annotations',
    TAGS: 'ionscrape_ann_tags',
    HIDE_RULES: 'ionscrape_hide_rules',
    SETTINGS: 'ionscrape_layer_settings',
  };
  const SCOPES = ['domain', 'page', 'entity', 'element'];
  const HIDE_KINDS = ['selector', 'text', 'tag'];
  const HIDE_MODES = ['hide', 'dim', 'collapse'];
  const AUTO_LOAD = ['annotated', 'always'];
  const FORBIDDEN = ['__proto__', 'constructor', 'prototype'];
  const DEFAULT_COLOR = '#6366f1';
  // Kolumny eksportowe (NIE techniczne — bez prefiksu „__”, który jest
  // zarezerwowany dla kolumn technicznych silnika).
  // Nazwy w języku UI w chwili eksportu (getter).
  const EXPORT_COLUMNS = Object.freeze({
    get tags() {
      return msg('sxColTags');
    },
    get note() {
      return msg('sxColNote');
    },
    get rating() {
      return msg('sxColRating');
    },
  });

  const LIMITS = {
    maxAnnotations: 5000,
    maxBytes: 1536 * 1024, // 1,5 MB na adnotacje (całe chrome.storage.local ma ok. 10 MB)
    note: 2000,
    tagsPerAnnotation: 20,
    tagName: 40,
    maxTags: 200,
    maxRules: 1000,
    rulesPerHost: 200,
    ruleText: 500,
    selector: 2000,
    path: 200,
    value: 300,
    anchor: 120,
    label: 80,
    importBytes: 4 * 1024 * 1024,
    url: 2000,
  };

  // Wbudowane tagi z kolorami (można zmienić kolor/nazwę albo usunąć).
  // Nazwy w języku UI w chwili odczytu (getter) — słownik tagów zapisuje się w
  // storage dopiero po zmianie przez użytkownika, potem nazwy są stałe.
  const BUILTIN_TAGS = [
    ['sxTagLead', '#16a34a'],
    ['sxTagClient', '#0ea5e9'],
    ['sxTagCompetitor', '#f97316'],
    ['sxTagImportant', '#dc2626'],
    ['sxTagToCheck', '#eab308'],
    ['sxTagRejected', '#6b7280'],
  ].map(([key, color]) => Object.freeze({ get name() { return msg(key); }, color }));

  // Parametry śledzące usuwane z adresów przy liczeniu klucza.
  const TRACKING_PARAM = /^(utm_[a-z0-9_]+|fbclid|gclid|dclid|gbraid|wbraid|msclkid|mc_cid|mc_eid|yclid|igshid|_ga|_gl|_hsenc|_hsmi|ref_src|ref_url|spm|si|trk|trkcampaign|mkt_tok|oly_anon_id|oly_enc_id|vero_id|wickedid)$/i;

  // Napis UI z shared/strings.js (IonScrape.t; bez niego — sam klucz).
  function msg(key, ...subs) {
    const I = global.IonScrape;
    return I && I.t ? I.t(key, ...subs) : key;
  }

  // ---------------------------------------------------------------------------
  // Drobne narzędzia (sanityzacja wartości z pliku/storage)
  // ---------------------------------------------------------------------------

  // Zwykły obiekt danych (także z innego „realmu”, np. odpowiedź
  // chrome.storage) — nie tablica, nie instancja klasy.
  function isPlainObject(v) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
    const proto = Object.getPrototypeOf(v);
    return proto === null || Object.getPrototypeOf(proto) === null;
  }

  function str(v, max) {
    if (typeof v === 'string') return v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, max);
    if (typeof v === 'number' && Number.isFinite(v)) return String(v).slice(0, max);
    return '';
  }

  function oneLine(v, max) {
    return str(v, max * 2).replace(/\s+/g, ' ').trim().slice(0, max);
  }

  function num(v, def) {
    const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
    return Number.isFinite(n) ? n : def;
  }

  function color(v, def = DEFAULT_COLOR) {
    return typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v.trim()) ? v.trim().toLowerCase() : def;
  }

  function genId(prefix = 'an') {
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  }

  function safeId(v, prefix) {
    const s = str(v, 80);
    return /^[A-Za-z0-9_-]{1,80}$/.test(s) ? s : genId(prefix);
  }

  function byteSize(value) {
    const json = JSON.stringify(value);
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(json).length;
    return json.length * 2;
  }

  function isValidHost(h) {
    return typeof h === 'string' && /^(localhost|(\d{1,3}\.){3}\d{1,3}|(?=.{1,253}$)(?:[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63})(:\d{1,5})?$/i.test(h) && !FORBIDDEN.includes(h);
  }

  // ---------------------------------------------------------------------------
  // Normalizacja kluczy
  // ---------------------------------------------------------------------------

  function normalizeHost(host, { stripWww = true } = {}) {
    let h = String(host || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/[/?#].*$/, '').replace(/\.$/, '');
    if (stripWww) h = h.replace(/^www\./, '');
    return isValidHost(h) ? h : '';
  }

  // Adres → postać kanoniczna bez protokołu (http i https = ten sam
  // zasób), bez fragmentu, bez parametrów śledzących (utm_*, fbclid, …),
  // z posortowanymi pozostałymi parametrami, bez końcowego „/” (poza
  // korzeniem), z hostem małymi literami i (opcjonalnie) bez „www.”.
  // Zwraca '' dla adresów innych niż http/https.
  function normalizeUrl(input, { stripWww = true, base } = {}) {
    let u;
    try {
      u = base ? new URL(String(input || '').trim(), base) : new URL(String(input || '').trim());
    } catch {
      return '';
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    const host = normalizeHost(u.hostname, { stripWww });
    if (!host) return '';
    const port = u.port && !((u.protocol === 'http:' && u.port === '80') || (u.protocol === 'https:' && u.port === '443')) ? `:${u.port}` : '';
    let path = u.pathname || '/';
    path = path.replace(/\/{2,}/g, '/');
    if (path.length > 1) path = path.replace(/\/+$/, '');
    const params = [];
    for (const [k, v] of u.searchParams) if (!TRACKING_PARAM.test(k)) params.push([k, v]);
    params.sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : a[0] < b[0] ? -1 : 1));
    const qs = params.length ? '?' + params.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&') : '';
    return `${host}${port}${path}${qs}`.slice(0, LIMITS.url);
  }

  function normalizeValue(v) {
    return oneLine(v, LIMITS.value).toLowerCase();
  }

  function isHttpUrl(v) {
    return typeof v === 'string' && /^https?:\/\/[^\s]+$/i.test(v.trim());
  }

  // Klucz dopasowania z zakresu i celu. '' = cel niepoprawny.
  function keyOf(scope, target, opts = {}) {
    const t = target || {};
    switch (scope) {
      case 'domain': {
        const h = normalizeHost(t.host, opts);
        return h ? `d:${h}` : '';
      }
      case 'page': {
        const u = normalizeUrl(t.url, opts);
        return u ? `p:${u}` : '';
      }
      case 'entity': {
        if (t.url) {
          const u = normalizeUrl(t.url, opts);
          return u ? `u:${u}` : '';
        }
        const h = normalizeHost(t.host, opts);
        const v = normalizeValue(t.value);
        return h && v ? `v:${h}|${v}` : '';
      }
      case 'element': {
        const u = normalizeUrl(t.url, opts);
        const sel = str(t.selector, LIMITS.selector).trim();
        if (!u || !sel) return '';
        return `e:${u}|${t.selectorType === 'xpath' ? 'x' : 'c'}:${sel}|${normalizeValue(t.anchor).slice(0, LIMITS.anchor)}`;
      }
      default:
        return '';
    }
  }

  // ---------------------------------------------------------------------------
  // Słownik tagów
  // ---------------------------------------------------------------------------

  function normalizeTagName(name) {
    return oneLine(name, LIMITS.tagName * 2).replace(/[,;|]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, LIMITS.tagName);
  }

  function tagId(name) {
    return normalizeTagName(name).toLowerCase();
  }

  function defaultTags() {
    return BUILTIN_TAGS.map((t) => ({ name: t.name, color: t.color, builtin: true }));
  }

  function normalizeTags(raw) {
    const list = Array.isArray(raw) ? raw : raw && Array.isArray(raw.tags) ? raw.tags : null;
    if (!list) return defaultTags();
    const seen = new Set();
    const out = [];
    for (const t of list) {
      if (!isPlainObject(t)) continue;
      const name = normalizeTagName(t.name);
      const id = name.toLowerCase();
      if (!name || seen.has(id) || FORBIDDEN.includes(id)) continue;
      seen.add(id);
      out.push({ name, color: color(t.color), builtin: t.builtin === true });
      if (out.length >= LIMITS.maxTags) break;
    }
    return out;
  }

  function findTag(tags, name) {
    const id = tagId(name);
    return (tags || []).find((t) => t.name.toLowerCase() === id) || null;
  }

  function tagColor(tags, name) {
    const t = findTag(tags, name);
    return t ? t.color : DEFAULT_COLOR;
  }

  // Każdy tag użyty w adnotacjach musi istnieć w słowniku (dopisywany z
  // domyślnym kolorem). Zwraca nową listę albo { error } przy przekroczeniu.
  function ensureTags(tags, names) {
    const out = (tags || []).map((t) => ({ ...t }));
    for (const n of names || []) {
      const name = normalizeTagName(n);
      if (!name || findTag(out, name)) continue;
      if (out.length >= LIMITS.maxTags) return { tags: out, error: msg('lyErrTooManyTags', LIMITS.maxTags) };
      out.push({ name, color: DEFAULT_COLOR, builtin: false });
    }
    return { tags: out, error: null };
  }

  function addTag(tags, name, col) {
    const n = normalizeTagName(name);
    if (!n) return { tags, error: msg('lyErrTagName') };
    if (findTag(tags, n)) return { tags, error: msg('lyErrTagExists') };
    if ((tags || []).length >= LIMITS.maxTags) return { tags, error: msg('lyErrTooManyTags', LIMITS.maxTags) };
    return { tags: [...(tags || []), { name: n, color: color(col), builtin: false }], error: null };
  }

  function recolorTag(tags, name, col) {
    return (tags || []).map((t) => (t.name.toLowerCase() === tagId(name) ? { ...t, color: color(col, t.color) } : t));
  }

  function renameInList(list, oldId, newName) {
    const out = [];
    for (const x of list || []) {
      const v = x.toLowerCase() === oldId ? newName : x;
      if (!out.some((y) => y.toLowerCase() === v.toLowerCase())) out.push(v);
    }
    return out;
  }

  // Zmiana nazwy z KASKADĄ: adnotacje i reguły ukrywania „po tagu”.
  function renameTag(data, oldName, newName) {
    const oldId = tagId(oldName);
    const n = normalizeTagName(newName);
    if (!n) return { ...data, error: msg('lyErrTagName') };
    const existing = findTag(data.tags, n);
    if (existing && existing.name.toLowerCase() !== oldId) return { ...data, error: msg('lyErrTagExists') };
    const tags = (data.tags || []).map((t) => (t.name.toLowerCase() === oldId ? { ...t, name: n } : t));
    const items = (data.annotations || []).map((a) => (a.tags.some((x) => x.toLowerCase() === oldId) ? { ...a, tags: renameInList(a.tags, oldId, n), updatedAt: Date.now() } : a));
    const rules = (data.rules || []).map((r) => (r.kind === 'tag' && tagId(r.tag) === oldId ? { ...r, tag: n } : r));
    return { tags, annotations: items, rules, error: null };
  }

  // Usunięcie z KASKADĄ: tag znika ze wszystkich adnotacji, a reguły
  // ukrywania „po tym tagu” są usuwane (inaczej zostałyby martwe).
  // Adnotacja bez tagów, notatki i oceny przestaje mieć sens — też znika.
  function deleteTag(data, name) {
    const id = tagId(name);
    const tags = (data.tags || []).filter((t) => t.name.toLowerCase() !== id);
    let touched = 0;
    let removed = 0;
    const items = [];
    for (const a of data.annotations || []) {
      if (!a.tags.some((x) => x.toLowerCase() === id)) {
        items.push(a);
        continue;
      }
      touched++;
      const next = { ...a, tags: a.tags.filter((x) => x.toLowerCase() !== id), updatedAt: Date.now() };
      if (!next.tags.length && !next.note && !next.rating) {
        removed++;
        continue;
      }
      items.push(next);
    }
    const before = (data.rules || []).length;
    const rules = (data.rules || []).filter((r) => !(r.kind === 'tag' && tagId(r.tag) === id));
    return { tags, annotations: items, rules, stats: { touched, removed, rulesRemoved: before - rules.length } };
  }

  function tagUsage(annotations, name) {
    const id = tagId(name);
    return (annotations || []).filter((a) => a.tags.some((x) => x.toLowerCase() === id)).length;
  }

  // ---------------------------------------------------------------------------
  // Adnotacje
  // ---------------------------------------------------------------------------

  function normalizeLocator(l) {
    if (!isPlainObject(l)) return null;
    const itemSelector = str(l.itemSelector, LIMITS.selector).trim();
    if (!itemSelector) return null;
    return {
      itemSelector,
      itemSelectorType: l.itemSelectorType === 'xpath' ? 'xpath' : 'css',
      selector: str(l.selector, LIMITS.selector).trim(),
      selectorType: l.selectorType === 'xpath' ? 'xpath' : 'css',
      attribute: /^[A-Za-z_:][-A-Za-z0-9_:.]{0,79}$/.test(str(l.attribute, 80)) ? str(l.attribute, 80) : 'text',
    };
  }

  function normalizeTarget(scope, t) {
    const src = isPlainObject(t) ? t : {};
    switch (scope) {
      case 'domain':
        return { host: normalizeHost(src.host, { stripWww: false }) };
      case 'page':
        return { url: isHttpUrl(src.url) ? str(src.url, LIMITS.url).trim() : '' };
      case 'entity':
        if (src.url) return { url: isHttpUrl(src.url) ? str(src.url, LIMITS.url).trim() : '' };
        return {
          host: normalizeHost(src.host, { stripWww: false }),
          value: oneLine(src.value, LIMITS.value),
          field: oneLine(src.field, 100),
          locator: normalizeLocator(src.locator),
        };
      case 'element':
        return {
          url: isHttpUrl(src.url) ? str(src.url, LIMITS.url).trim() : '',
          selector: str(src.selector, LIMITS.selector).trim(),
          selectorType: src.selectorType === 'xpath' ? 'xpath' : 'css',
          anchor: oneLine(src.anchor, LIMITS.anchor),
        };
      default:
        return {};
    }
  }

  function normalizeTagList(list) {
    const out = [];
    for (const x of Array.isArray(list) ? list : typeof list === 'string' ? list.split(',') : []) {
      const n = normalizeTagName(x);
      if (n && !out.some((y) => y.toLowerCase() === n.toLowerCase())) out.push(n);
      if (out.length >= LIMITS.tagsPerAnnotation) break;
    }
    return out;
  }

  // Surowa adnotacja (z panelu, pliku, storage) → postać kanoniczna albo
  // null (niepoprawny zakres/cel). Klucz zawsze liczony od nowa.
  function normalizeAnnotation(raw, opts = {}) {
    if (!isPlainObject(raw)) return null;
    const scope = SCOPES.includes(raw.scope) ? raw.scope : null;
    if (!scope) return null;
    const target = normalizeTarget(scope, raw.target);
    const key = keyOf(scope, target, opts);
    if (!key) return null;
    const now = Date.now();
    const rating = Math.max(0, Math.min(5, Math.round(num(raw.rating, 0))));
    return {
      id: safeId(raw.id, 'an'),
      scope,
      key,
      target,
      tags: normalizeTagList(raw.tags),
      note: str(raw.note, LIMITS.note),
      rating,
      color: raw.color ? color(raw.color, '') : '',
      createdAt: num(raw.createdAt, now),
      updatedAt: num(raw.updatedAt, now),
    };
  }

  function isEmptyAnnotation(a) {
    return !a || (!a.tags.length && !a.note.trim() && !a.rating && !a.color);
  }

  // Lista adnotacji → znormalizowana, bez duplikatów kluczy (scalanie:
  // suma tagów, nowsza notatka/ocena). Klucze przeliczane z bieżącymi
  // opcjami (np. przełącznik „www.” w Ustawieniach).
  function normalizeItems(list, opts = {}) {
    const byKey = new Map();
    for (const raw of Array.isArray(list) ? list : []) {
      const a = normalizeAnnotation(raw, opts);
      if (!a) continue;
      const prev = byKey.get(a.key);
      byKey.set(a.key, prev ? mergeAnnotations(prev, a) : a);
    }
    return [...byKey.values()];
  }

  function mergeAnnotations(a, b) {
    const newer = (b.updatedAt || 0) >= (a.updatedAt || 0) ? b : a;
    const older = newer === b ? a : b;
    return {
      ...older,
      id: a.id,
      tags: normalizeTagList([...older.tags, ...newer.tags]),
      note: newer.note || older.note,
      rating: newer.rating || older.rating,
      color: newer.color || older.color,
      createdAt: Math.min(a.createdAt || Date.now(), b.createdAt || Date.now()),
      updatedAt: Math.max(a.updatedAt || 0, b.updatedAt || 0),
    };
  }

  function checkBudget(items) {
    if (items.length > LIMITS.maxAnnotations) {
      return msg('lyErrBudgetCount', LIMITS.maxAnnotations);
    }
    const bytes = byteSize(items);
    if (bytes > LIMITS.maxBytes) {
      return msg('lyErrBudgetBytes', Math.round(bytes / 1024), Math.round(LIMITS.maxBytes / 1024));
    }
    return null;
  }

  // Dodaje/aktualizuje adnotację (deduplikacja po kluczu). Pusta
  // adnotacja (bez tagów, notatki, oceny i koloru) = usunięcie.
  // Zwraca { items, annotation, error }.
  function upsert(items, raw, opts = {}) {
    const a = normalizeAnnotation({ ...raw, updatedAt: Date.now() }, opts);
    if (!a) return { items, annotation: null, error: msg('lyErrTarget') };
    const list = (items || []).slice();
    const idx = list.findIndex((x) => x.key === a.key || (raw && raw.id && x.id === raw.id));
    if (isEmptyAnnotation(a)) {
      if (idx >= 0) list.splice(idx, 1);
      return { items: list, annotation: null, removed: idx >= 0, error: null };
    }
    if (idx >= 0) {
      a.id = list[idx].id;
      a.createdAt = list[idx].createdAt || a.createdAt;
      list[idx] = a;
      // Druga kopia o tym samym kluczu (zmiana celu edytowanej adnotacji).
      for (let i = list.length - 1; i >= 0; i--) if (i !== idx && list[i].key === a.key) list.splice(i, 1);
    } else list.push(a);
    const error = checkBudget(list);
    if (error) return { items, annotation: null, error };
    return { items: list, annotation: a, error: null };
  }

  function removeById(items, id) {
    return (items || []).filter((a) => a.id !== id);
  }

  function usage(items) {
    return { count: (items || []).length, bytes: byteSize(items || []), maxCount: LIMITS.maxAnnotations, maxBytes: LIMITS.maxBytes };
  }

  // Indeks: klucz → adnotacja (szybkie dopasowanie linków na stronie i
  // wierszy w eksporcie).
  function buildIndex(items) {
    const map = new Map();
    for (const a of items || []) map.set(a.key, a);
    return map;
  }

  // Adnotacje dotyczące bieżącej strony: domena + ta strona.
  function forPage(items, url, opts = {}) {
    let host = '';
    try {
      host = new URL(url).hostname;
    } catch {
      return [];
    }
    const dk = keyOf('domain', { host }, opts);
    const pk = keyOf('page', { url }, opts);
    const pageNorm = normalizeUrl(url, opts);
    return (items || []).filter((a) => a.key === dk || a.key === pk || (a.scope === 'element' && a.key.startsWith(`e:${pageNorm}|`)));
  }

  // Klucze, pod którymi szukać adnotacji dla adresu linku.
  function linkKeys(href, opts = {}) {
    const u = normalizeUrl(href, opts);
    return u ? [`u:${u}`, `p:${u}`] : [];
  }

  function valueKey(host, value, opts = {}) {
    return keyOf('entity', { host, value }, opts);
  }

  // Filtrowanie listy w Ustawieniach.
  function filterItems(items, f = {}) {
    const tag = f.tag ? tagId(f.tag) : '';
    const dom = String(f.domain || '').trim().toLowerCase();
    const text = String(f.text || '').trim().toLowerCase();
    const minRating = Math.max(0, num(f.minRating, 0));
    return (items || []).filter((a) => {
      if (tag && !a.tags.some((x) => x.toLowerCase() === tag)) return false;
      if (minRating && (a.rating || 0) < minRating) return false;
      if (f.scope && a.scope !== f.scope) return false;
      if (dom && !a.key.toLowerCase().includes(dom)) return false;
      if (text) {
        const hay = `${a.key} ${a.note} ${a.tags.join(' ')} ${(a.target && (a.target.value || a.target.anchor)) || ''}`.toLowerCase();
        if (!hay.includes(text)) return false;
      }
      return true;
    });
  }

  function describeTarget(a) {
    if (!a) return '';
    const t = a.target || {};
    switch (a.scope) {
      case 'domain':
        return t.host;
      case 'page':
        return t.url;
      case 'entity':
        return t.url || `${t.field ? t.field + ' = ' : ''}${t.value} (${t.host})`;
      case 'element':
        return `${t.selector}${t.anchor ? ` „${t.anchor}”` : ''} @ ${t.url}`;
      default:
        return a.key;
    }
  }

  // ---------------------------------------------------------------------------
  // Reguły ukrywania
  // ---------------------------------------------------------------------------

  function checkRegex(source) {
    const V = global.IonScrape.Validation;
    if (V && V.checkPattern) return V.checkPattern(source);
    // Bez modułu walidacji (nie powinno się zdarzyć) — odrzucamy regex całkowicie.
    return { ok: false, error: msg('sxNoRegexModule') };
  }

  // Wzorzec ścieżki z gwiazdką („/blog/*”) → RegExp bez wyrażeń
  // użytkownika (wszystko poza „*” jest literałem — brak ryzyka ReDoS).
  function pathRegex(pattern) {
    const p = str(pattern, LIMITS.path).trim();
    if (!p) return null;
    const stars = (p.match(/\*/g) || []).length;
    if (stars > 10) return null;
    const src = p
      .split('*')
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
      .join('[^]*');
    return new RegExp(`^${src}$`, 'i');
  }

  function pathMatches(pattern, pathname) {
    if (!pattern) return true;
    const re = pathRegex(pattern);
    return !!re && re.test(String(pathname || '/'));
  }

  // Selektor wolno wpisać do wstrzykiwanego ARKUSZA STYLÓW tylko, gdy jest
  // „prosty”: CSS, bez przejścia przez shadow DOM, bez znaków, którymi
  // dałoby się wyjść z reguły i dopisać własny CSS (np. url() do
  // wycieku danych) — inaczej reguła działa przez oznaczanie elementów.
  function isSheetSafeSelector(sel) {
    const s = String(sel || '');
    return !!s && s.length <= 500 && !/[{}@;\\<]|\/\*|>>>|url\s*\(|\n|\r/i.test(s);
  }

  function normalizeHideRule(raw, opts = {}) {
    const errors = [];
    if (!isPlainObject(raw)) return { rule: null, errors: [msg('lyErrRule')] };
    const kind = HIDE_KINDS.includes(raw.kind) ? raw.kind : 'selector';
    const host = normalizeHost(raw.host, { stripWww: false });
    if (!host) errors.push(msg('lyErrRuleHost'));
    const rule = {
      id: safeId(raw.id, 'hr'),
      host,
      path: str(raw.path, LIMITS.path).trim(),
      kind,
      selector: str(raw.selector, LIMITS.selector).trim(),
      selectorType: raw.selectorType === 'xpath' ? 'xpath' : 'css',
      itemSelector: str(raw.itemSelector, LIMITS.selector).trim(),
      itemSelectorType: raw.itemSelectorType === 'xpath' ? 'xpath' : 'css',
      text: str(raw.text, LIMITS.ruleText),
      isRegex: raw.isRegex === true,
      ignoreCase: raw.ignoreCase !== false,
      tag: normalizeTagName(raw.tag),
      mode: HIDE_MODES.includes(raw.mode) ? raw.mode : 'hide',
      enabled: raw.enabled !== false,
      label: oneLine(raw.label, LIMITS.label),
      createdAt: num(raw.createdAt, Date.now()),
      updatedAt: num(raw.updatedAt, Date.now()),
    };
    if (rule.path && !pathRegex(rule.path)) errors.push(msg('lyErrRulePath'));
    if (kind === 'selector' && !rule.selector) errors.push(msg('lyErrRuleSelector'));
    if (kind === 'text') {
      if (!rule.itemSelector) errors.push(msg('lyErrRuleItem'));
      if (!rule.text.trim()) errors.push(msg('lyErrRuleText'));
      if (rule.isRegex && rule.text) {
        const c = checkRegex(rule.text);
        if (!c.ok) errors.push(msg('lyErrRuleRegex', c.error));
      }
    }
    if (kind === 'tag' && !rule.tag) errors.push(msg('lyErrRuleTag'));
    // Wartości nieużywane przez dany rodzaj czyścimy (mniejszy zapis, brak niespodzianek).
    if (kind !== 'selector') {
      rule.selector = '';
    }
    if (kind === 'selector') {
      rule.itemSelector = '';
      rule.text = '';
      rule.tag = '';
    }
    if (kind === 'tag') rule.text = '';
    if (kind === 'text') rule.tag = '';
    return { rule: errors.length ? null : rule, errors, draft: rule };
  }

  function ruleSignature(r) {
    return [r.host, r.path, r.kind, r.selectorType, r.selector, r.itemSelectorType, r.itemSelector, r.isRegex ? 1 : 0, r.ignoreCase ? 1 : 0, r.text, r.tag.toLowerCase(), r.mode].join('\u0001');
  }

  function normalizeRules(raw) {
    const list = Array.isArray(raw) ? raw : raw && Array.isArray(raw.rules) ? raw.rules : [];
    const out = [];
    const seen = new Set();
    for (const r of list) {
      const { rule } = normalizeHideRule(r);
      if (!rule) continue;
      const sig = ruleSignature(rule);
      if (seen.has(sig)) continue;
      seen.add(sig);
      out.push(rule);
      if (out.length >= LIMITS.maxRules) break;
    }
    return out;
  }

  // Zwraca { rules, rule, error } — dodanie/aktualizacja z limitami.
  function upsertRule(rules, raw) {
    const { rule, errors } = normalizeHideRule({ ...raw, updatedAt: Date.now() });
    if (!rule) return { rules, rule: null, error: errors.join(' ') };
    const list = (rules || []).slice();
    const idx = list.findIndex((r) => r.id === rule.id);
    const dup = list.findIndex((r, i) => i !== idx && ruleSignature(r) === ruleSignature(rule));
    if (dup >= 0) return { rules, rule: null, error: msg('lyErrRuleDup') };
    if (idx >= 0) {
      rule.createdAt = list[idx].createdAt;
      list[idx] = rule;
    } else {
      if (list.length >= LIMITS.maxRules) return { rules, rule: null, error: msg('lyErrRulesLimit', LIMITS.maxRules) };
      if (list.filter((r) => r.host === rule.host).length >= LIMITS.rulesPerHost) return { rules, rule: null, error: msg('lyErrRulesHostLimit', LIMITS.rulesPerHost) };
      list.push(rule);
    }
    return { rules: list, rule, error: null };
  }

  function rulesForUrl(rules, url, opts = {}) {
    let u;
    try {
      u = new URL(url);
    } catch {
      return [];
    }
    const host = normalizeHost(u.hostname, opts);
    return (rules || []).filter((r) => r.enabled && normalizeHost(r.host, opts) === host && pathMatches(r.path, u.pathname));
  }

  function describeRule(r) {
    if (!r) return '';
    const where = r.path ? `${r.host}${r.path}` : r.host;
    const modes = { hide: msg('lyModeHide'), dim: msg('lyModeDim'), collapse: msg('lyModeCollapse') };
    let what;
    if (r.kind === 'selector') what = `${r.selectorType === 'xpath' ? 'XPath' : 'CSS'} ${r.selector}`;
    else if (r.kind === 'text') what = `${r.itemSelector} ${msg('lyRuleContains')} ${r.isRegex ? `/${r.text}/` : `„${r.text}”`}`;
    else what = `${r.itemSelector || msg('lyRuleLinks')} ${msg('lyRuleTagged')} „${r.tag}”`;
    return `${r.label ? r.label + ': ' : ''}${modes[r.mode] || r.mode} · ${what} · ${where}`;
  }

  // ---------------------------------------------------------------------------
  // Ustawienia nakładki
  // ---------------------------------------------------------------------------

  function defaultSettings() {
    return { overlay: true, hide: true, autoLoad: 'annotated', stripWww: true, domains: {}, exportColumns: { tags: false, note: false, rating: false } };
  }

  function normalizeSettings(raw) {
    const d = defaultSettings();
    const s = isPlainObject(raw) ? raw : {};
    const domains = {};
    if (isPlainObject(s.domains)) {
      for (const [h, v] of Object.entries(s.domains).slice(0, 2000)) {
        const host = normalizeHost(h, { stripWww: false });
        if (!host || !isPlainObject(v)) continue;
        domains[host] = { overlay: v.overlay !== false, hide: v.hide !== false };
      }
    }
    const ec = isPlainObject(s.exportColumns) ? s.exportColumns : {};
    return {
      overlay: s.overlay !== false,
      hide: s.hide !== false,
      autoLoad: AUTO_LOAD.includes(s.autoLoad) ? s.autoLoad : d.autoLoad,
      stripWww: s.stripWww !== false,
      domains,
      exportColumns: { tags: ec.tags === true, note: ec.note === true, rating: ec.rating === true },
    };
  }

  function keyOpts(settings) {
    return { stripWww: !settings || settings.stripWww !== false };
  }

  function domainSettings(settings, host) {
    const s = settings || defaultSettings();
    const h = normalizeHost(host, { stripWww: false });
    const d = (s.domains && (s.domains[h] || s.domains[normalizeHost(h)])) || {};
    return { overlay: s.overlay !== false && d.overlay !== false, hide: s.hide !== false && d.hide !== false, overlayDomain: d.overlay !== false, hideDomain: d.hide !== false };
  }

  // ---------------------------------------------------------------------------
  // Dołączanie adnotacji do wyników (etap eksportu — NIE w wierszach zadania)
  // ---------------------------------------------------------------------------

  function hostOf(url) {
    try {
      return new URL(url).hostname;
    } catch {
      return '';
    }
  }

  // Kandydaci kluczy dla wiersza, w kolejności ważności:
  //  1) adresy z pól-linków (pole podstron, pola href / typu URL),
  //  2) inne wartości wyglądające na adres http(s),
  //  3) wartości pól klucza przepisu (deduplikacja/diff) — „v:<domena>|wartość”.
  // Kolumny techniczne („__…”) są pomijane.
  function rowKeys(row, ctx, opts) {
    const keys = [];
    const urls = [];
    const push = (k) => k && !keys.includes(k) && keys.push(k);
    const own = (k) => Object.prototype.hasOwnProperty.call(row, k) && !FORBIDDEN.includes(k);
    for (const f of ctx.linkFields || []) if (own(f) && isHttpUrl(row[f])) urls.push(row[f]);
    for (const [k, v] of Object.entries(row)) if (!k.startsWith('__') && isHttpUrl(v) && !urls.includes(v)) urls.push(v);
    for (const u of urls) for (const k of linkKeys(u, opts)) push(k);
    for (const f of ctx.keyFields || []) if (own(f) && row[f] !== null && row[f] !== undefined && String(row[f]).trim()) push(valueKey(ctx.hostname, row[f], opts));
    return { keys, urls };
  }

  function matchRow(row, index, ctx, opts) {
    const { keys, urls } = rowKeys(row || {}, ctx, opts);
    const hits = [];
    for (const k of keys) {
      const a = index.get(k);
      if (a && !hits.includes(a)) hits.push(a);
    }
    // Zapasowo: domena adresu z wiersza (np. „konkurencja” nadana domenie).
    if (!hits.length && ctx.domainFallback !== false) {
      for (const u of urls) {
        const a = index.get(keyOf('domain', { host: hostOf(u) }, opts));
        if (a) {
          hits.push(a);
          break;
        }
      }
    }
    return hits;
  }

  function uniqueColumn(name, taken) {
    if (!taken.has(name)) return name;
    let c = `${name} (adnotacje)`;
    for (let i = 2; taken.has(c); i++) c = `${name} (adnotacje ${i})`;
    return c;
  }

  // Zwraca NOWE wiersze (kopie) z kolumnami „Tagi”/„Notatka”/„Ocena”
  // (tylko włączonymi). Wiersze wejściowe NIE są modyfikowane — kolumny
  // nie trafiają więc do zadania, historii, diff ani deduplikacji.
  //   ctx: { hostname, linkFields[], keyFields[], columns: {tags,note,rating}, opts }
  function attachColumns(rows, items, ctx = {}) {
    const cols = ctx.columns || {};
    const list = rows || [];
    if (!cols.tags && !cols.note && !cols.rating) return { rows: list, columns: [], matched: 0 };
    const opts = ctx.opts || {};
    const index = buildIndex(items);
    const taken = new Set();
    for (const r of list) for (const k of Object.keys(r || {})) taken.add(k);
    const names = {};
    for (const k of ['tags', 'note', 'rating']) if (cols[k]) taken.add((names[k] = uniqueColumn(EXPORT_COLUMNS[k], taken)));
    let matched = 0;
    const out = list.map((row) => {
      const hits = matchRow(row, index, ctx, opts);
      if (hits.length) matched++;
      const o = { ...(row || {}) };
      if (names.tags) o[names.tags] = normalizeTagList(hits.flatMap((a) => a.tags)).join(', ');
      if (names.note) o[names.note] = hits.map((a) => a.note).filter(Boolean).join(' | ');
      if (names.rating) {
        const r = hits.map((a) => a.rating).find((x) => x > 0);
        o[names.rating] = r ? r : '';
      }
      return o;
    });
    return { rows: out, columns: Object.values(names), matched };
  }

  // Kontekst dopasowania z przepisu (pola-linki i pola klucza).
  function contextFromRecipe(recipe, hostname) {
    const r = recipe || {};
    const linkFields = [];
    if (r.detail && r.detail.linkFieldName) linkFields.push(r.detail.linkFieldName);
    for (const f of r.fields || []) if (f && (f.attribute === 'href' || f.type === 'url') && !linkFields.includes(f.name)) linkFields.push(f.name);
    const keyFields = [...((r.diff && r.diff.keyFields) || []), ...((r.dedupe && r.dedupe.keyFields) || [])].filter((x, i, a) => x && a.indexOf(x) === i);
    return { hostname: hostname || '', linkFields, keyFields };
  }

  // Tagi z klasyfikacji (shared/classify.js) → adnotacje encji wierszy.
  // rowsTags: [{ row, tags[] }]. Zwraca { items, tags, added, skipped, error }.
  function applyTagsToEntities(items, tags, rowsTags, ctx = {}, opts = {}) {
    let list = (items || []).slice();
    let dict = tags || [];
    let added = 0;
    let skipped = 0;
    for (const { row, tags: newTags } of rowsTags || []) {
      if (!newTags || !newTags.length) continue;
      const { keys } = rowKeys(row || {}, ctx, opts);
      const k = keys[0];
      if (!k) {
        skipped++;
        continue;
      }
      const existing = list.find((a) => a.key === k);
      const target = k.startsWith('v:')
        ? { host: ctx.hostname, value: row[(ctx.keyFields || []).find((f) => row[f] !== undefined && valueKey(ctx.hostname, row[f], opts) === k)], field: (ctx.keyFields || [])[0] || '' }
        : { url: rowKeys(row, ctx, opts).urls[0] };
      const raw = existing ? { ...existing, tags: [...existing.tags, ...newTags] } : { scope: 'entity', target, tags: newTags };
      const res = upsert(list, raw, opts);
      if (res.error) return { items, tags, added, skipped, error: res.error };
      list = res.items;
      const ens = ensureTags(dict, newTags);
      if (ens.error) return { items, tags, added, skipped, error: ens.error };
      dict = ens.tags;
      added++;
    }
    return { items: list, tags: dict, added, skipped, error: null };
  }

  // ---------------------------------------------------------------------------
  // Eksport / import pliku (obwoluta „ionscrape-annotations”)
  // ---------------------------------------------------------------------------

  function buildExport(data, { include = { annotations: true, tags: true, rules: true }, now = Date.now() } = {}) {
    const out = { format: FORMAT, schemaVersion: SCHEMA_VERSION, exportedAt: new Date(now).toISOString(), generator: 'IonScrape' };
    if (include.annotations) out.annotations = (data.annotations || []).map((a) => ({ id: a.id, scope: a.scope, target: a.target, tags: a.tags, note: a.note, rating: a.rating, color: a.color, createdAt: a.createdAt, updatedAt: a.updatedAt }));
    if (include.tags) out.tags = (data.tags || []).map((t) => ({ name: t.name, color: t.color }));
    if (include.rules) out.hideRules = (data.rules || []).map((r) => ({ ...r }));
    return out;
  }

  function exportFilename(kind, now = Date.now()) {
    const d = new Date(now);
    const p = (n) => String(n).padStart(2, '0');
    return `ionscrape-${kind || 'warstwa'}-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  function safeParse(text) {
    return JSON.parse(text, (k, v) => (FORBIDDEN.includes(k) ? undefined : v));
  }

  // Zwraca { ok, error?, annotations, tags, rules, rejected, counts }.
  // Import NIE nadaje zgód na domeny (ten moduł w ogóle nie zna chrome.permissions).
  function parseImport(text, { maxBytes = LIMITS.importBytes } = {}) {
    const fail = (error) => ({ ok: false, error, annotations: [], tags: [], rules: [], rejected: 0 });
    if (typeof text !== 'string' || !text.trim()) return fail(msg('lyImpEmpty'));
    const bytes = typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(text).length : text.length * 2;
    if (bytes > maxBytes) return fail(msg('lyImpTooBig', Math.round(maxBytes / 1024 / 1024)));
    let data;
    try {
      data = safeParse(text.replace(/^\uFEFF/, ''));
    } catch {
      return fail(msg('lyImpNotJson'));
    }
    if (!isPlainObject(data) || data.format !== FORMAT) return fail(msg('lyImpFormat'));
    const v = num(data.schemaVersion, NaN);
    if (!Number.isInteger(v) || v < 1) return fail(msg('lyImpVersion'));
    if (v > SCHEMA_VERSION) return fail(msg('lyImpNewer', v));
    const rawA = Array.isArray(data.annotations) ? data.annotations : [];
    const rawR = Array.isArray(data.hideRules) ? data.hideRules : [];
    const rawT = Array.isArray(data.tags) ? data.tags : [];
    if (rawA.length > LIMITS.maxAnnotations) return fail(msg('lyImpTooMany', rawA.length, LIMITS.maxAnnotations));
    if (rawR.length > LIMITS.maxRules) return fail(msg('lyImpTooManyRules', rawR.length, LIMITS.maxRules));
    if (rawT.length > LIMITS.maxTags) return fail(msg('lyErrTooManyTags', LIMITS.maxTags));
    let rejected = 0;
    const annotations = [];
    for (const a of rawA) {
      const n = normalizeAnnotation(a);
      if (!n || isEmptyAnnotation(n)) rejected++;
      else annotations.push(n);
    }
    const rules = [];
    for (const r of rawR) {
      const { rule } = normalizeHideRule(r);
      if (!rule) rejected++;
      else rules.push(rule);
    }
    const tags = data.tags ? normalizeTags(rawT) : [];
    if (!annotations.length && !rules.length && !tags.length) return fail(msg('lyImpNothing'));
    return { ok: true, annotations, tags, rules, rejected, counts: { annotations: annotations.length, rules: rules.length, tags: tags.length }, exportedAt: str(data.exportedAt, 40) };
  }

  // Scala import z bieżącymi danymi. mode 'merge' (domyślnie) albo
  // 'replace' (podmienia tylko te kategorie, które są w pliku).
  // Zwraca { data, stats, error }.
  function mergeImport(current, parsed, { mode = 'merge', opts = {} } = {}) {
    const cur = { annotations: current.annotations || [], tags: current.tags || defaultTags(), rules: current.rules || [] };
    const stats = { annotations: 0, rules: 0, tags: 0, skippedRules: 0 };
    let items = mode === 'replace' && parsed.annotations.length ? [] : cur.annotations.slice();
    const byKey = buildIndex(items);
    for (const a of parsed.annotations) {
      const n = normalizeAnnotation(a, opts);
      if (!n) continue;
      const prev = byKey.get(n.key);
      if (prev) {
        const m = mergeAnnotations(prev, n);
        items[items.indexOf(prev)] = m;
        byKey.set(n.key, m);
      } else {
        if (items.some((x) => x.id === n.id)) n.id = genId('an');
        items.push(n);
        byKey.set(n.key, n);
      }
      stats.annotations++;
    }
    const budget = checkBudget(items);
    if (budget) return { data: current, stats, error: budget };
    let tags = mode === 'replace' && parsed.tags.length ? [] : cur.tags.slice();
    for (const t of parsed.tags) {
      if (findTag(tags, t.name)) continue;
      if (tags.length >= LIMITS.maxTags) return { data: current, stats, error: msg('lyErrTooManyTags', LIMITS.maxTags) };
      tags.push({ name: t.name, color: t.color, builtin: false });
      stats.tags++;
    }
    const ens = ensureTags(tags, items.flatMap((a) => a.tags));
    if (ens.error) return { data: current, stats, error: ens.error };
    stats.tags += ens.tags.length - tags.length; // tagi użyte w adnotacjach, a brakujące w słowniku
    tags = ens.tags;
    let rules = mode === 'replace' && parsed.rules.length ? [] : cur.rules.slice();
    for (const r of parsed.rules) {
      const res = upsertRule(rules, { ...r, id: rules.some((x) => x.id === r.id) ? genId('hr') : r.id });
      if (res.error) stats.skippedRules++;
      else {
        rules = res.rules;
        stats.rules++;
      }
    }
    return { data: { annotations: items, tags, rules }, stats, error: null };
  }

  // Wiersze do eksportu CSV/XLSX z Ustawień.
  function toExportRows(items) {
    const SCOPE_KEYS = { domain: 'lyScopeDomain', page: 'lyScopePage', entity: 'lyScopeEntity', element: 'lyScopeElement' };
    // Nagłówki kolumn w języku UI (eksport tylko do pliku — nie są kluczami logiki).
    const H = {
      scope: msg('sxAnExpScope'),
      target: msg('sxAnExpTarget'),
      key: msg('sxAnExpKey'),
      tags: msg('sxAnExpTags'),
      note: msg('sxAnExpNote'),
      rating: msg('sxAnExpRating'),
      created: msg('sxAnExpCreated'),
      updated: msg('sxAnExpUpdated'),
    };
    return (items || []).map((a) => ({
      [H.scope]: Object.prototype.hasOwnProperty.call(SCOPE_KEYS, a.scope) ? msg(SCOPE_KEYS[a.scope]) : a.scope,
      [H.target]: describeTarget(a),
      [H.key]: a.key,
      [H.tags]: a.tags.join(', '),
      [H.note]: a.note,
      [H.rating]: a.rating || '',
      [H.created]: new Date(a.createdAt || 0).toISOString(),
      [H.updated]: new Date(a.updatedAt || 0).toISOString(),
    }));
  }

  // ---------------------------------------------------------------------------
  // Magazyn (chrome.storage.local) — panel i Ustawienia zapisują, content
  // script tylko czyta.
  // ---------------------------------------------------------------------------

  function area() {
    return typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local ? chrome.storage.local : null;
  }

  function readKeys(keys) {
    const a = area();
    if (!a) return Promise.resolve({});
    return new Promise((resolve) => {
      try {
        a.get(keys, (res) => resolve(res || {}));
      } catch {
        resolve({});
      }
    });
  }

  function writeKeys(obj) {
    const a = area();
    if (!a) return Promise.resolve();
    return new Promise((resolve) => {
      try {
        a.set(obj, () => resolve());
      } catch {
        resolve();
      }
    });
  }

  // Normalizacja surowego zapisu ze storage (wszystkie cztery klucze).
  function fromStorage(res) {
    const settings = normalizeSettings(res[KEYS.SETTINGS]);
    const opts = keyOpts(settings);
    const ann = res[KEYS.ANNOTATIONS];
    const annotations = normalizeItems(ann && Array.isArray(ann.items) ? ann.items : [], opts);
    const tagsRaw = res[KEYS.TAGS];
    const tags = tagsRaw && Array.isArray(tagsRaw.tags) ? normalizeTags(tagsRaw.tags) : defaultTags();
    const rules = normalizeRules(res[KEYS.HIDE_RULES]);
    return { annotations, tags, rules, settings, opts };
  }

  const Store = {
    async load() {
      return fromStorage(await readKeys([KEYS.ANNOTATIONS, KEYS.TAGS, KEYS.HIDE_RULES, KEYS.SETTINGS]));
    },
    async saveItems(items) {
      const error = checkBudget(items);
      if (error) return { ok: false, error };
      await writeKeys({ [KEYS.ANNOTATIONS]: { schemaVersion: SCHEMA_VERSION, items } });
      return { ok: true };
    },
    async saveTags(tags) {
      await writeKeys({ [KEYS.TAGS]: { schemaVersion: SCHEMA_VERSION, tags } });
      return { ok: true };
    },
    async saveRules(rules) {
      await writeKeys({ [KEYS.HIDE_RULES]: { schemaVersion: SCHEMA_VERSION, rules } });
      return { ok: true };
    },
    async saveSettings(partial) {
      const d = await this.load();
      const next = normalizeSettings({ ...d.settings, ...(partial || {}), domains: { ...d.settings.domains, ...((partial && partial.domains) || {}) }, exportColumns: { ...d.settings.exportColumns, ...((partial && partial.exportColumns) || {}) } });
      await writeKeys({ [KEYS.SETTINGS]: next });
      return next;
    },
    async setDomain(host, patch) {
      const d = await this.load();
      const h = normalizeHost(host, { stripWww: false });
      if (!h) return d.settings;
      const cur = d.settings.domains[h] || { overlay: true, hide: true };
      return this.saveSettings({ domains: { [h]: { ...cur, ...patch } } });
    },
    // Zapis adnotacji (+ dopisanie nowych tagów do słownika).
    async saveAnnotation(raw) {
      const d = await this.load();
      const res = upsert(d.annotations, raw, d.opts);
      if (res.error) return { ok: false, error: res.error };
      const ens = ensureTags(d.tags, res.annotation ? res.annotation.tags : []);
      if (ens.error) return { ok: false, error: ens.error };
      await writeKeys({ [KEYS.ANNOTATIONS]: { schemaVersion: SCHEMA_VERSION, items: res.items }, [KEYS.TAGS]: { schemaVersion: SCHEMA_VERSION, tags: ens.tags } });
      return { ok: true, annotation: res.annotation, removed: !!res.removed };
    },
    async deleteAnnotation(id) {
      const d = await this.load();
      await writeKeys({ [KEYS.ANNOTATIONS]: { schemaVersion: SCHEMA_VERSION, items: removeById(d.annotations, id) } });
      return { ok: true };
    },
    async addTag(name, col) {
      const d = await this.load();
      const res = addTag(d.tags, name, col);
      if (res.error) return { ok: false, error: res.error };
      await this.saveTags(res.tags);
      return { ok: true };
    },
    async recolorTag(name, col) {
      const d = await this.load();
      await this.saveTags(recolorTag(d.tags, name, col));
      return { ok: true };
    },
    async renameTag(oldName, newName) {
      const d = await this.load();
      const res = renameTag(d, oldName, newName);
      if (res.error) return { ok: false, error: res.error };
      await writeKeys({
        [KEYS.TAGS]: { schemaVersion: SCHEMA_VERSION, tags: res.tags },
        [KEYS.ANNOTATIONS]: { schemaVersion: SCHEMA_VERSION, items: normalizeItems(res.annotations, d.opts) },
        [KEYS.HIDE_RULES]: { schemaVersion: SCHEMA_VERSION, rules: res.rules },
      });
      return { ok: true };
    },
    async deleteTag(name) {
      const d = await this.load();
      const res = deleteTag(d, name);
      await writeKeys({
        [KEYS.TAGS]: { schemaVersion: SCHEMA_VERSION, tags: res.tags },
        [KEYS.ANNOTATIONS]: { schemaVersion: SCHEMA_VERSION, items: res.annotations },
        [KEYS.HIDE_RULES]: { schemaVersion: SCHEMA_VERSION, rules: res.rules },
      });
      return { ok: true, stats: res.stats };
    },
    async saveRule(raw) {
      const d = await this.load();
      const res = upsertRule(d.rules, raw);
      if (res.error) return { ok: false, error: res.error };
      await this.saveRules(res.rules);
      return { ok: true, rule: res.rule };
    },
    async deleteRule(id) {
      const d = await this.load();
      await this.saveRules(d.rules.filter((r) => r.id !== id));
      return { ok: true };
    },
    // ---- „Cofnij” usunięć (Ustawienia, v0.1.46): DOKŁADNIE ten sam rekord
    // (to samo id, znaczniki czasu) na tej samej pozycji listy. ----
    async restoreAnnotation(record, index) {
      if (!record || !record.id) return { ok: false, error: msg('lyErrUndoGone') };
      const d = await this.load();
      if (d.annotations.some((a) => a.id === record.id || a.key === record.key)) return { ok: false, error: msg('lyErrUndoExists') };
      const items = d.annotations.slice();
      items.splice(Math.max(0, Math.min(items.length, Number.isInteger(index) ? index : items.length)), 0, record);
      const ens = ensureTags(d.tags, record.tags || []);
      if (ens.error) return { ok: false, error: ens.error };
      const budget = checkBudget(items);
      if (budget) return { ok: false, error: budget };
      await writeKeys({ [KEYS.ANNOTATIONS]: { schemaVersion: SCHEMA_VERSION, items }, [KEYS.TAGS]: { schemaVersion: SCHEMA_VERSION, tags: ens.tags } });
      return { ok: true };
    },
    async restoreRule(record, index) {
      if (!record || !record.id) return { ok: false, error: msg('lyErrUndoGone') };
      const d = await this.load();
      if (d.rules.some((r) => r.id === record.id || ruleSignature(r) === ruleSignature(record))) return { ok: false, error: msg('lyErrUndoExists') };
      if (d.rules.length >= LIMITS.maxRules) return { ok: false, error: msg('lyErrRulesLimit', LIMITS.maxRules) };
      const rules = d.rules.slice();
      rules.splice(Math.max(0, Math.min(rules.length, Number.isInteger(index) ? index : rules.length)), 0, record);
      await this.saveRules(rules);
      return { ok: true };
    },
    // Migawka przed usunięciem tagu: tag (z pozycją), adnotacje z tym tagiem
    // (pełne rekordy z pozycjami) i usunięte reguły „po tagu”.
    tagSnapshot(d, name) {
      const id = tagId(name);
      const tagIndex = d.tags.findIndex((x) => x.name.toLowerCase() === id);
      return {
        tag: tagIndex >= 0 ? d.tags[tagIndex] : null,
        tagIndex,
        annotations: d.annotations.map((a, i) => ({ a, i })).filter((x) => x.a.tags.some((t) => t.toLowerCase() === id)),
        rules: d.rules.map((r, i) => ({ r, i })).filter((x) => x.r.kind === 'tag' && tagId(x.r.tag) === id),
      };
    },
    async restoreTag(snap) {
      if (!snap || !snap.tag) return { ok: false, error: msg('lyErrUndoGone') };
      const d = await this.load();
      if (findTag(d.tags, snap.tag.name)) return { ok: false, error: msg('lyErrUndoExists') };
      const tags = d.tags.slice();
      tags.splice(Math.max(0, Math.min(tags.length, snap.tagIndex)), 0, snap.tag);
      const items = d.annotations.slice();
      for (const { a, i } of snap.annotations) {
        const at = items.findIndex((x) => x.id === a.id);
        if (at >= 0) items[at] = a; // tag wraca do adnotacji (ten sam rekord)
        else if (!items.some((x) => x.key === a.key)) items.splice(Math.min(items.length, i), 0, a); // adnotacja usunięta kaskadą (została pusta)
      }
      const rules = d.rules.slice();
      for (const { r, i } of snap.rules) if (!rules.some((x) => x.id === r.id)) rules.splice(Math.min(rules.length, i), 0, r);
      await writeKeys({
        [KEYS.TAGS]: { schemaVersion: SCHEMA_VERSION, tags },
        [KEYS.ANNOTATIONS]: { schemaVersion: SCHEMA_VERSION, items },
        [KEYS.HIDE_RULES]: { schemaVersion: SCHEMA_VERSION, rules },
      });
      return { ok: true };
    },
    async setRuleEnabled(id, enabled) {
      const d = await this.load();
      await this.saveRules(d.rules.map((r) => (r.id === id ? { ...r, enabled: !!enabled, updatedAt: Date.now() } : r)));
      return { ok: true };
    },
    // Import pliku (po parseImport). NIE dotyka zgód na domeny.
    async importParsed(parsed, mode = 'merge') {
      const d = await this.load();
      const res = mergeImport(d, parsed, { mode, opts: d.opts });
      if (res.error) return { ok: false, error: res.error, stats: res.stats };
      await writeKeys({
        [KEYS.ANNOTATIONS]: { schemaVersion: SCHEMA_VERSION, items: res.data.annotations },
        [KEYS.TAGS]: { schemaVersion: SCHEMA_VERSION, tags: res.data.tags },
        [KEYS.HIDE_RULES]: { schemaVersion: SCHEMA_VERSION, rules: res.data.rules },
      });
      return { ok: true, stats: res.stats };
    },
  };

  global.IonScrape.Annotations = {
    SCHEMA_VERSION,
    FORMAT,
    KEYS,
    SCOPES,
    HIDE_KINDS,
    HIDE_MODES,
    LIMITS,
    BUILTIN_TAGS,
    EXPORT_COLUMNS,
    DEFAULT_COLOR,
    TRACKING_PARAM,
    normalizeHost,
    normalizeUrl,
    normalizeValue,
    isHttpUrl,
    keyOf,
    linkKeys,
    valueKey,
    normalizeTagName,
    normalizeTags,
    defaultTags,
    findTag,
    tagColor,
    ensureTags,
    addTag,
    recolorTag,
    renameTag,
    deleteTag,
    tagUsage,
    normalizeAnnotation,
    normalizeItems,
    isEmptyAnnotation,
    upsert,
    removeById,
    checkBudget,
    usage,
    buildIndex,
    forPage,
    filterItems,
    describeTarget,
    checkRegex,
    pathRegex,
    pathMatches,
    isSheetSafeSelector,
    normalizeHideRule,
    normalizeRules,
    upsertRule,
    rulesForUrl,
    describeRule,
    ruleSignature,
    defaultSettings,
    normalizeSettings,
    keyOpts,
    domainSettings,
    rowKeys,
    matchRow,
    attachColumns,
    contextFromRecipe,
    applyTagsToEntities,
    buildExport,
    exportFilename,
    safeParse,
    parseImport,
    mergeImport,
    toExportRows,
    fromStorage,
    Store,
  };
})(typeof window !== 'undefined' ? window : self);
