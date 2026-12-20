/*
 * IonScrape — import/eksport przepisów do pliku .json (czysta logika).
 *
 * Plik ma obwolutę:
 *   { format: "ionscrape-recipes", schemaVersion, exportedAt, generator,
 *     recipes: [{ hostname, recipe }] }
 *
 * Eksport zawiera WYŁĄCZNIE konfigurację przepisów — nigdy historii
 * przebiegów, wierszy, linii bazowych diff ani zgód na domeny (to inne
 * klucze storage, do których ten moduł w ogóle nie sięga). Z przepisu
 * usuwane są też podglądy HTML i stan harmonogramu (ostatni/następny
 * przebieg).
 *
 * Import NIE ufa plikowi:
 *  - limit rozmiaru i liczby przepisów, odrzucenie nieznanego formatu
 *    i wersji schematu nowszej niż obsługiwana (jasny komunikat),
 *  - JSON.parse z reviverem wycinającym __proto__/constructor/prototype
 *    (ochrona przed zanieczyszczeniem prototypu),
 *  - biała lista pól na każdym poziomie (nieoczekiwane pola są pomijane),
 *    typy i długości sprawdzane, adresy tylko http/https, nazwa hosta
 *    walidowana; wartości są wyłącznie danymi (nic nie jest wykonywane),
 *  - migracja starszych wersji przez RecipeSchema.normalize(),
 *  - harmonogram zawsze WYŁĄCZONY (nextRunAt/lastRunAt wyzerowane), a
 *    import nie nadaje żadnych zgód — pierwsze uruchomienie na domenie
 *    bez zgody poprosi o nią jak zwykle (albo zatrzyma się „blocked”),
 *  - webhook (schemat v8) NIGDY nie jest przenoszony: eksport zeruje go
 *    (adres, nazwa nagłówka, tryb), a import zawsze ustawia pustą,
 *    wyłączoną konfigurację — nawet jeśli plik jakąś zawiera. Wartość
 *    nagłówka i tak nie należy do przepisu (osobny klucz storage), więc
 *    nie może trafić do pliku. Po imporcie webhook wymaga ponownej
 *    konfiguracji i zgody na origin (jak harmonogram),
 *  - automatyzacja kliknięć (schemat v9, shared/automation.js): kroki są
 *    przenoszone, ale przez białą listę typów i klawiszy, limity (liczba
 *    kroków, głębokość, długości), tylko http/https w krokach „przejdź do”,
 *    a wartości pól wrażliwych są zerowane. Po imporcie automatyzacja jest
 *    WYŁĄCZONA i NIEPOTWIERDZONA — użytkownik musi przejrzeć kroki
 *    w panelu i jawnie ją włączyć (ochrona przed złośliwym przepisem
 *    klikającym za użytkownika). Bez modułu Automation kroki są pomijane.
 *  - klasyfikacja regułami (schemat v10, shared/classify.js) jest
 *    przenoszona przez normalizeConfig (limity reguł/warunków/długości,
 *    wyrażenia regularne sprawdzane przy kompilacji — odrzucone nigdy nie
 *    pasują); opcja `layer.skipHidden` jako wartość logiczna. Adnotacje,
 *    tagi i reguły ukrywania („Warstwa nad stroną”) to OSOBNE klucze
 *    storage — ten moduł do nich nie sięga, więc nie trafiają do pliku.
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};

  const FORMAT = 'ionscrape-recipes';
  const MAX_BYTES = 2 * 1024 * 1024;
  const MAX_RECIPES = 200;
  const MAX_FIELDS = 100;
  const FORBIDDEN = ['__proto__', 'constructor', 'prototype'];
  const DECISIONS = ['import', 'overwrite', 'keepBoth', 'skip'];
  const t = (k, ...a) => (global.IonScrape && global.IonScrape.t ? global.IonScrape.t(k, ...a) : k);

  function RS() {
    return global.IonScrape.RecipeSchema;
  }
  function FT() {
    return global.IonScrape.FieldTypes;
  }

  function isPlainObject(v) {
    return !!v && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
  }

  function str(v, max, def = '') {
    if (typeof v === 'string') return v.slice(0, max);
    if (typeof v === 'number' && Number.isFinite(v)) return String(v).slice(0, max);
    return def;
  }

  function num(v, def = null) {
    const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
    return Number.isFinite(n) ? n : def;
  }

  function bool(v) {
    return v === true;
  }

  function httpUrl(v, max = 2000) {
    const s = str(v, max).trim();
    if (!s) return null;
    try {
      const u = new URL(s);
      return u.protocol === 'http:' || u.protocol === 'https:' ? u.href.slice(0, max) : null;
    } catch {
      return null;
    }
  }

  // Wzorzec adresu paginacji zawiera „{n}” — URL() go zakoduje, więc
  // sprawdzamy tylko protokół i długość.
  function urlTemplate(v) {
    const s = str(v, 2000).trim();
    return /^https?:\/\//i.test(s) && !/[\s<>"]/.test(s) ? s : '';
  }

  function hostname(v) {
    const s = str(v, 253).trim().toLowerCase();
    return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:\d{1,5})?$/.test(s) ? s : null;
  }

  function id(v) {
    const s = str(v, 100);
    return /^[A-Za-z0-9_-]{1,100}$/.test(s) ? s : null;
  }

  function names(list, max = 50) {
    return (Array.isArray(list) ? list : [])
      .map((x) => str(x, 100))
      .filter((x) => x && FT().isSafeFieldName(x))
      .slice(0, max);
  }

  // 'struct' (v0.1.40) = ścieżka w danych strukturalnych zamiast CSS/XPath.
  function selectorType(v) {
    return v === 'xpath' || v === 'struct' ? v : 'css';
  }

  // Ścieżka „ze struktury” z pliku: tylko tekst; StructData.parsePath odrzuca
  // __proto__/constructor/prototype — taka ścieżka jest czyszczona.
  function structPath(v) {
    const s = str(v, 500).replace(/[\u0000-\u001f]/g, '').trim();
    const SD = global.IonScrape.StructData;
    if (!s || !SD) return s || null;
    return SD.parsePath(s).ok ? s : null;
  }

  // Konfiguracja endpointu (adres-szablon tylko http/https, liczby w limitach).
  function sanitizeEndpoint(e) {
    if (!isPlainObject(e)) return null;
    const ES = global.IonScrape.EndpointSource;
    const pg = isPlainObject(e.paging) ? e.paging : {};
    if (!urlTemplate(e.url)) return null; // tylko http/https — inaczej przepis wraca do „list”
    const raw = {
      url: urlTemplate(e.url),
      recordsPath: structPath(e.recordsPath) || '',
      paging: { mode: str(pg.mode, 10), from: num(pg.from, 1), step: num(pg.step, 1), cursorPath: structPath(pg.cursorPath) || '', maxPages: num(pg.maxPages, 10), delayMs: num(pg.delayMs, 1000) },
    };
    return ES ? ES.normalizeConfig(raw) : raw;
  }

  function attribute(v) {
    const s = str(v, 80);
    return /^[A-Za-z_:][-A-Za-z0-9_:.]{0,79}$/.test(s) ? s : 'text';
  }

  function sanitizeTransform(t) {
    if (!isPlainObject(t)) return { trim: false, stripHtml: false, findReplace: { find: '', replace: '', isRegex: false } };
    const fr = isPlainObject(t.findReplace) ? t.findReplace : {};
    return {
      trim: bool(t.trim),
      stripHtml: bool(t.stripHtml),
      findReplace: { find: str(fr.find, 500), replace: str(fr.replace, 500), isRegex: bool(fr.isRegex) },
    };
  }

  function sanitizeField(f, { allowComputed }) {
    if (!isPlainObject(f)) return null;
    const out = {
      id: id(f.id) || undefined,
      name: FT().sanitizeFieldName(str(f.name, 100), 'pole'),
      kind: allowComputed && f.kind === 'computed' ? 'computed' : 'selector',
      selector: f.selectorType === 'struct' ? structPath(f.selector) : str(f.selector, 2000) || null,
      selectorXPath: str(f.selectorXPath, 2000) || null,
      selectorType: selectorType(f.selectorType),
      attribute: attribute(f.attribute),
      customAttribute: str(f.customAttribute, 80),
      transform: sanitizeTransform(f.transform),
      type: FT().normalizeType(f.type),
      onError: f.onError === 'raw' ? 'raw' : 'empty',
      verifiedUpTo: Math.max(1, Math.min(10, num(f.verifiedUpTo, 1) | 0)),
    };
    out.typeOptions = FT().normalizeTypeOptions(out.type, isPlainObject(f.typeOptions) ? f.typeOptions : {});
    if (isPlainObject(f.relative)) out.relative = RS().normalizeRelative(f.relative);
    if (out.kind === 'computed') out.compute = global.IonScrape.Computed.normalizeCompute(isPlainObject(f.compute) ? f.compute : {});
    // Reguły walidacji (schemat v6) — normalizacja odrzuca nieznane klucze i przycina wzorzec.
    if (isPlainObject(f.validation) && global.IonScrape.Validation) out.validation = global.IonScrape.Validation.normalizeFieldRules(f.validation);
    if (!out.id) delete out.id;
    return out;
  }

  function sanitizeFields(list, opts) {
    return (Array.isArray(list) ? list : [])
      .slice(0, MAX_FIELDS)
      .map((f) => sanitizeField(f, opts))
      .filter(Boolean);
  }

  function sanitizeList(l) {
    if (!isPlainObject(l)) return null;
    const itemSelector = l.selectorType === 'struct' ? structPath(l.itemSelector) : str(l.itemSelector, 2000);
    if (!itemSelector) return null;
    return {
      itemSelector,
      itemSelectorXPath: str(l.itemSelectorXPath, 2000) || null,
      selectorType: selectorType(l.selectorType),
      matchCount: Math.max(0, Math.min(1e6, num(l.matchCount, 0) | 0)),
    };
  }

  function sanitizePagination(p) {
    if (!isPlainObject(p)) return undefined;
    const up = isPlainObject(p.urlPattern) ? p.urlPattern : {};
    return {
      enabled: bool(p.enabled),
      mode: RS().PAGINATION_MODES.includes(p.mode) ? p.mode : 'click-next',
      selector: str(p.selector, 2000) || null,
      selectorXPath: str(p.selectorXPath, 2000) || null,
      selectorType: selectorType(p.selectorType),
      maxPages: num(p.maxPages, 20),
      delayMs: num(p.delayMs, 800),
      stepTimeoutMs: num(p.stepTimeoutMs, 4000),
      urlPattern: { pattern: urlTemplate(up.pattern), from: num(up.from, 1), to: num(up.to, null), step: num(up.step, 1) },
    };
  }

  function sanitizeFrame(fr) {
    if (!isPlainObject(fr)) return null;
    return { key: str(fr.key, 2000), url: httpUrl(fr.url) || '', name: str(fr.name, 200), index: Math.max(0, num(fr.index, 0) | 0) };
  }

  function sanitizeTable(t) {
    if (!isPlainObject(t)) return null;
    return { selector: str(t.selector, 2000), header: str(t.header, 10), keepLinks: bool(t.keepLinks), skipHidden: t.skipHidden !== false, caption: str(t.caption, 100) };
  }

  // Webhook z pliku jest IGNOROWANY (zawsze pusty i wyłączony).
  function emptyWebhook() {
    const W = global.IonScrape.Webhook;
    return W ? W.emptyConfig() : { enabled: false, url: '', headerName: '', mode: 'manual', batchSize: 500, configuredAt: null };
  }

  // Automatyzacja z pliku: normalizacja (biała lista, limity, zerowanie
  // wartości wrażliwych), zawsze wyłączona i bez potwierdzenia.
  function sanitizeAutomation(a) {
    const AU = global.IonScrape.Automation;
    if (!AU) return RS().emptyAutomation();
    const c = AU.normalizeConfig(isPlainObject(a) ? a : null);
    c.enabled = false;
    c.confirmedSignature = null;
    c.reviewedAt = null;
    c.confirmFirstRun = true;
    return c;
  }

  function sanitizeSchedule(s) {
    const src = isPlainObject(s) ? s : {};
    // Import NIGDY nie włącza harmonogramu i nie przenosi jego stanu.
    return { enabled: false, every: num(src.every, 1), unit: str(src.unit, 10, 'hours'), windowStart: str(src.windowStart, 5), windowEnd: str(src.windowEnd, 5), lastRunAt: null, nextRunAt: null, lastResult: '' };
  }

  function sanitizeUrlList(u) {
    if (!isPlainObject(u)) return undefined;
    const urls = (Array.isArray(u.urls) ? u.urls : []).map((x) => httpUrl(x)).filter(Boolean);
    return { enabled: bool(u.enabled), urls, settings: isPlainObject(u.settings) ? pickPrimitives(u.settings, 20) : {} };
  }

  function sanitizeImages(i) {
    const ID = global.IonScrape.ImageDownload;
    if (!isPlainObject(i) || !ID) return undefined;
    const c = ID.normalizeConfig(i);
    c.fields = names(c.fields, 20);
    return c;
  }

  // Płaski obiekt z prostymi wartościami (liczby/teksty/logiczne) — np.
  // ustawienia listy URL-i, które i tak przechodzą normalizeSettings().
  function pickPrimitives(obj, maxKeys) {
    const out = {};
    for (const k of Object.keys(obj).slice(0, maxKeys)) {
      if (FORBIDDEN.includes(k) || !/^[A-Za-z][A-Za-z0-9]{0,40}$/.test(k)) continue;
      const v = obj[k];
      if (typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) out[k] = v;
      else if (typeof v === 'string') out[k] = v.slice(0, 50);
    }
    return out;
  }

  // Przepis z pliku → przepis w postaci edycyjnej (zmigrowany, znormalizowany).
  function sanitizeRecipe(raw, schemaVersion) {
    if (!isPlainObject(raw)) return null;
    const r = {
      schemaVersion: Math.max(1, Math.min(RS().SCHEMA_VERSION, num(raw.schemaVersion, schemaVersion) | 0)),
      id: id(raw.id) || undefined,
      name: str(raw.name, 200).replace(/[\u0000-\u001f]/g, ' ').trim(),
      startUrl: httpUrl(raw.startUrl),
      frame: sanitizeFrame(raw.frame),
      list: sanitizeList(raw.list),
      fields: sanitizeFields(raw.fields, { allowComputed: true }),
      pagination: sanitizePagination(raw.pagination),
      dedupe: isPlainObject(raw.dedupe) ? { enabled: raw.dedupe.enabled !== false, keyFields: names(raw.dedupe.keyFields) } : undefined,
      detail: isPlainObject(raw.detail)
        ? {
            enabled: bool(raw.detail.enabled),
            linkFieldName: str(raw.detail.linkFieldName, 100) || null,
            fields: sanitizeFields(raw.detail.fields, { allowComputed: false }),
            concurrency: num(raw.detail.concurrency, 1),
            delayMs: num(raw.detail.delayMs, 1000),
            maxRetries: num(raw.detail.maxRetries, 2),
          }
        : undefined,
      diff: isPlainObject(raw.diff) ? { enabled: bool(raw.diff.enabled), keyFields: names(raw.diff.keyFields) } : undefined,
      urlList: sanitizeUrlList(raw.urlList),
      source: raw.source === 'table' || raw.source === 'endpoint' ? raw.source : 'list',
      table: sanitizeTable(raw.table),
      endpoint: sanitizeEndpoint(raw.endpoint),
      images: sanitizeImages(raw.images),
      validation: isPlainObject(raw.validation) && global.IonScrape.Validation ? global.IonScrape.Validation.normalizeRecipeConfig(raw.validation) : undefined,
      schedule: sanitizeSchedule(raw.schedule),
      webhook: emptyWebhook(),
      classify: isPlainObject(raw.classify) ? RS().normalizeClassify(raw.classify) : undefined,
      layer: isPlainObject(raw.layer) ? { skipHidden: bool(raw.layer.skipHidden) } : undefined,
      createdAt: num(raw.createdAt, null),
    };
    for (const k of Object.keys(r)) if (r[k] === undefined) delete r[k];
    const n = RS().normalize(r);
    // normalize() mogłoby wziąć domyślny harmonogram — wymuszamy wyłączony.
    n.schedule = { ...n.schedule, enabled: false, lastRunAt: null, nextRunAt: null, lastResult: '' };
    n.webhook = emptyWebhook();
    n.importedAt = Date.now();
    n.automation = sanitizeAutomation(raw.automation);
    return n;
  }

  // ---------- Eksport ----------

  function stripForExport(recipe) {
    const r = JSON.parse(JSON.stringify(recipe || {}));
    if (r.list) delete r.list.snippetHtml;
    if (r.pagination) delete r.pagination.snippetHtml;
    for (const f of [...(r.fields || []), ...((r.detail && r.detail.fields) || [])]) {
      delete f.snippetHtml;
      delete f.verifyStatus;
      delete f.verifyWarning;
    }
    if (r.schedule) {
      delete r.schedule.lastRunAt;
      delete r.schedule.nextRunAt;
      delete r.schedule.lastResult;
    }
    delete r.importedAt;
    // Automatyzacja: kroki tak, bez stanu potwierdzenia i bez wartości
    // pól wrażliwych (normalizacja i tak je zeruje — tu druga linia obrony).
    if (r.automation && typeof r.automation === 'object') {
      delete r.automation.confirmedSignature;
      delete r.automation.reviewedAt;
      const AU = global.IonScrape.Automation;
      if (AU) AU.walk(r.automation.steps, (st) => {
        if (st.type === 'type' && (st.sensitive || AU.isSensitiveSelector(st.selector))) st.value = '';
      });
    }
    // Webhook (adres, nazwa nagłówka, tryb) nigdy nie wychodzi w pliku.
    r.webhook = emptyWebhook();
    // Wartość nagłówka webhooka nie należy do przepisu — gdyby jednak trafiła
    // tu przez pomyłkę (stary szkic, ręczna edycja), usuwamy wszystko podobne.
    for (const k of Object.keys(r)) if (/secret|headerValue|webhookHeader/i.test(k)) delete r[k];
    return r;
  }

  // entries: [{ hostname, recipe }]
  function buildExport(entries, { now = Date.now(), generator = 'IonScrape' } = {}) {
    return {
      format: FORMAT,
      schemaVersion: RS().SCHEMA_VERSION,
      exportedAt: new Date(now).toISOString(),
      generator,
      recipes: (entries || []).map((e) => ({ hostname: e.hostname, recipe: stripForExport(e.recipe) })),
    };
  }

  // Wszystkie przepisy z mapy { host: [przepisy] } (opcjonalnie filtr id).
  function entriesFromStore(all, ids = null) {
    const out = [];
    for (const [host, list] of Object.entries(all || {})) {
      for (const r of list || []) if (!ids || ids.includes(r.id)) out.push({ hostname: host, recipe: r });
    }
    return out;
  }

  function exportFilename(entries, now = Date.now()) {
    const d = new Date(now);
    const p = (n) => String(n).padStart(2, '0');
    const date = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    if (entries && entries.length === 1) return t('opRtFileOne', entries[0].recipe.name || entries[0].hostname, date);
    return t('opRtFileMany', date);
  }

  // ---------- Import ----------

  function safeParse(text) {
    return JSON.parse(text, (k, v) => (FORBIDDEN.includes(k) ? undefined : v));
  }

  function byteLength(text) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text).length;
    return String(text).length * 2;
  }

  // Zwraca { ok, error?, items:[{ index, hostname, recipe, conflict }], rejected:[{ index, reason }] }.
  //   conflict: null | { type: 'id'|'name', existingId, existingName }
  function parseImport(text, { existing = {}, maxBytes = MAX_BYTES, maxRecipes = MAX_RECIPES } = {}) {
    const fail = (error) => ({ ok: false, error, items: [], rejected: [], warnings: [] });
    if (typeof text !== 'string' || !text.trim()) return fail(t('opRtEmpty'));
    if (byteLength(text) > maxBytes) return fail(t('opRtTooLarge', Math.round(maxBytes / 1024 / 1024)));
    let data;
    try {
      data = safeParse(text.replace(/^\uFEFF/, ''));
    } catch {
      return fail(t('opRtBadJson'));
    }
    if (!isPlainObject(data) || data.format !== FORMAT) return fail(t('opRtUnknownFormat'));
    const version = num(data.schemaVersion, NaN);
    if (!Number.isInteger(version) || version < 1) return fail(t('opRtNoVersion'));
    if (version > RS().SCHEMA_VERSION) {
      return fail(t('opRtNewer', version, RS().SCHEMA_VERSION));
    }
    if (!Array.isArray(data.recipes) || !data.recipes.length) return fail(t('opRtNoRecipes'));
    if (data.recipes.length > maxRecipes) return fail(t('opRtTooMany', data.recipes.length, maxRecipes));
    const items = [];
    const rejected = [];
    const warnings = [];
    data.recipes.forEach((entry, index) => {
      if (!isPlainObject(entry) || !isPlainObject(entry.recipe)) return rejected.push({ index, reason: t('opRtRejEntry') });
      const host = hostname(entry.hostname);
      if (!host) return rejected.push({ index, reason: t('opRtRejHost') });
      const rv = num(entry.recipe.schemaVersion, version);
      if (rv > RS().SCHEMA_VERSION) return rejected.push({ index, reason: t('opRtRejNewer', rv) });
      let recipe;
      try {
        recipe = sanitizeRecipe(entry.recipe, version);
      } catch (err) {
        return rejected.push({ index, reason: t('opRtRejValidation', (err && err.message) || err) });
      }
      if (!recipe) return rejected.push({ index, reason: t('opRtRejRecipe') });
      if (!recipe.name) recipe.name = `Import ${index + 1}`;
      if (!RS().isRunnable(recipe)) warnings.push({ index, message: t('opRtWarnIncomplete', recipe.name) });
      const list = existing[host] || [];
      const byId = list.find((r) => r.id === recipe.id);
      const byName = list.find((r) => String(r.name || '').toLowerCase() === recipe.name.toLowerCase());
      const hit = byId || byName;
      items.push({ index, hostname: host, recipe, conflict: hit ? { type: byId ? 'id' : 'name', existingId: hit.id, existingName: hit.name || '' } : null });
    });
    return { ok: true, items, rejected, warnings, schemaVersion: version, exportedAt: str(data.exportedAt, 40) };
  }

  function genId() {
    const S = global.IonScrape.Storage;
    return S ? S.genId() : 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  }

  function uniqueName(name, list) {
    const taken = new Set((list || []).map((r) => String(r.name || '').toLowerCase()));
    let candidate = `${name} (import)`;
    for (let n = 2; taken.has(candidate.toLowerCase()); n++) candidate = `${name} (import ${n})`;
    return candidate;
  }

  // Stosuje decyzje do kopii mapy przepisów. decisions: { [index]: 'import'|'overwrite'|'keepBoth'|'skip' }.
  // Domyślnie: bez konfliktu — import, z konfliktem — pomiń.
  // Zwraca { all, imported: [{ hostname, id, name, mode, replacedId }], skipped: number }.
  function applyImport(all, parsed, decisions = {}) {
    const out = JSON.parse(JSON.stringify(all || {}));
    const imported = [];
    let skipped = 0;
    const allIds = new Set();
    for (const list of Object.values(out)) for (const r of list || []) allIds.add(r.id);
    for (const item of (parsed && parsed.items) || []) {
      let d = decisions[item.index];
      if (!DECISIONS.includes(d)) d = item.conflict ? 'skip' : 'import';
      if (d === 'skip') {
        skipped++;
        continue;
      }
      const list = out[item.hostname] || (out[item.hostname] = []);
      const recipe = JSON.parse(JSON.stringify(item.recipe));
      const now = Date.now();
      if (d === 'overwrite' && item.conflict) {
        const idx = list.findIndex((r) => r.id === item.conflict.existingId);
        if (idx >= 0) {
          recipe.id = list[idx].id;
          recipe.createdAt = list[idx].createdAt || now;
          recipe.updatedAt = now;
          list[idx] = recipe;
          imported.push({ hostname: item.hostname, id: recipe.id, name: recipe.name, mode: 'overwrite', replacedId: recipe.id });
          continue;
        }
      }
      if (d === 'keepBoth' || (item.conflict && d !== 'overwrite')) recipe.name = uniqueName(recipe.name, list);
      if (!recipe.id || allIds.has(recipe.id)) recipe.id = genId();
      allIds.add(recipe.id);
      recipe.createdAt = recipe.createdAt || now;
      recipe.updatedAt = now;
      list.push(recipe);
      imported.push({ hostname: item.hostname, id: recipe.id, name: recipe.name, mode: d === 'keepBoth' ? 'keepBoth' : 'import', replacedId: null });
    }
    return { all: out, imported, skipped };
  }

  global.IonScrape.RecipeTransfer = {
    FORMAT,
    MAX_BYTES,
    MAX_RECIPES,
    DECISIONS,
    buildExport,
    entriesFromStore,
    exportFilename,
    stripForExport,
    parseImport,
    sanitizeRecipe,
    applyImport,
    safeParse,
  };
})(typeof window !== 'undefined' ? window : self);
