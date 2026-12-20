/*
 * IonScrape — źródło przepisu „endpoint JSON” (v0.1.40): CZYSTA logika
 * wspólna dla panelu, content scriptu i service workera.
 *
 * Przepis typu 'endpoint' zapisuje WYŁĄCZNIE konfigurację (nigdy danych):
 *   endpoint: { url, recordsPath, paging: { mode, from, step, cursorPath,
 *               maxPages, delayMs } }
 * a pola przepisu (fields) mają selectorType 'struct' i ścieżki względne
 * do rekordu (np. „name”, „offers[0].price”, „tags[]”).
 *
 * Pobieranie wykonuje content script na karcie strony TEJ SAMEJ domeny
 * (fetch z sesją/ciasteczkami strony, credentials: 'same-origin'), nigdy
 * service worker. Wtyczka nie dodaje nagłówków autoryzacyjnych, nie obchodzi
 * logowania ani zabezpieczeń — działa tylko na sesji zalogowanego
 * użytkownika i tylko na domenie z jego zgodą.
 *
 * Paginacja endpointu (rozsądne minimum):
 *   none   — jedno żądanie,
 *   page   — {n} w adresie: from, from+step, …,
 *   offset — {offset} w adresie: from, from+step, … (step = rozmiar strony),
 *   cursor — {cursor} w adresie, wartość z pola odpowiedzi (cursorPath).
 * Stop: limit stron, pusta tablica rekordów, brak nowych wierszy
 * (deduplikacja), brak kursora, powtórzony adres. Domyślny odstęp
 * między żądaniami 1000 ms (min. 500 ms), maks. 100 żądań na przebieg.
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};
  // Napisy UI (shared/strings.js; leniwie — moduł bywa ładowany bez niego w testach).
  const t = (k, ...a) => (global.IonScrape && global.IonScrape.t ? global.IonScrape.t(k, ...a) : k);

  const MODES = ['none', 'page', 'offset', 'cursor'];
  const PLACEHOLDER = { page: '{n}', offset: '{offset}', cursor: '{cursor}' };
  const LIMITS = {
    maxPages: [1, 100, 10],
    delayMs: [500, 60000, 1000],
    from: [-1000000, 100000000, 1],
    step: [1, 100000, 1],
    maxBytes: 5 * 1024 * 1024,
    maxRecords: 5000,
    timeoutMs: 30000,
    maxUrl: 2000,
  };

  function clampInt(value, [min, max, def]) {
    const n = parseInt(value, 10);
    if (Number.isNaN(n)) return def;
    return Math.min(max, Math.max(min, n));
  }

  function str(v, max) {
    return typeof v === 'string' ? v.replace(/[\u0000-\u001f]/g, '').trim().slice(0, max) : '';
  }

  function urlTemplateOk(s) {
    return /^https?:\/\/[^\s<>"]+$/i.test(s);
  }

  function emptyConfig() {
    return { url: '', recordsPath: '', paging: { mode: 'none', from: 1, step: 1, cursorPath: '', maxPages: 10, delayMs: 1000 } };
  }

  function normalizeConfig(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const pg = src.paging && typeof src.paging === 'object' ? src.paging : {};
    const url = str(src.url, LIMITS.maxUrl);
    const mode = MODES.includes(pg.mode) ? pg.mode : 'none';
    return {
      url: urlTemplateOk(url) ? url : '',
      recordsPath: str(src.recordsPath, 500),
      paging: {
        mode,
        from: clampInt(pg.from, mode === 'offset' ? [0, 100000000, 0] : LIMITS.from),
        step: clampInt(pg.step, LIMITS.step),
        cursorPath: str(pg.cursorPath, 500),
        maxPages: clampInt(pg.maxPages, LIMITS.maxPages),
        delayMs: clampInt(pg.delayMs, LIMITS.delayMs),
      },
    };
  }

  function originOf(url) {
    try {
      const u = new URL(String(url).replace(/\{(n|offset|cursor)\}/g, '1'));
      return /^https?:$/.test(u.protocol) ? u.origin : null;
    } catch {
      return null;
    }
  }

  // Zwraca opis błędu albo null. pageUrl: adres karty, na której pobieramy
  // (endpoint MUSI być w tym samym originie — fetch z sesją tej strony).
  function validate(cfg, pageUrl) {
    const c = normalizeConfig(cfg);
    if (!c.url) return t('cxEpNoUrl');
    const o = originOf(c.url);
    if (!o) return t('cxEpBadUrl');
    if (pageUrl) {
      const po = originOf(pageUrl);
      if (po !== o) return t('cxEpCrossOrigin', o, po || t('cxEpNone'));
    }
    const ph = PLACEHOLDER[c.paging.mode];
    if (ph && !c.url.includes(ph)) return t('cxEpNeedsToken', c.paging.mode, ph);
    if (c.paging.mode === 'cursor' && !c.paging.cursorPath) return t('cxEpNoCursorPath');
    return null;
  }

  // Adres żądania nr pageIndex (0 = pierwsze).
  function buildUrl(cfg, pageIndex, cursor) {
    const c = normalizeConfig(cfg);
    const i = Math.max(0, pageIndex | 0);
    const num = c.paging.from + i * c.paging.step;
    let url = c.url.replace(/\{n\}/g, String(num)).replace(/\{offset\}/g, String(num));
    url = url.replace(/\{cursor\}/g, cursor == null ? '' : encodeURIComponent(String(cursor).slice(0, 1000)));
    return url;
  }

  function SD() {
    return global.IonScrape.StructData;
  }

  // Tablica rekordów z odpowiedzi: jawna ścieżka albo automatycznie
  // (korzeń-tablica, inaczej najdłuższa tablica obiektów).
  function extractRecords(json, recordsPath) {
    const S = SD();
    const path = String(recordsPath || '').trim();
    if (!path) {
      if (Array.isArray(json)) return { records: json.slice(0, LIMITS.maxRecords), path: '[]' };
      const cands = S.findRecordArrays(json);
      if (!cands.length) {
        // Pusta tablica (np. ostatnia strona) to poprawny wynik „0 rekordów”.
        const empty = json && typeof json === 'object' ? Object.keys(json).find((k) => Array.isArray(json[k]) && !json[k].length) : null;
        if (empty !== null && empty !== undefined) return { records: [], path: `${empty}[]` };
        return { records: [], path: '', error: t('cxEpNoRecords') };
      }
      return { records: S.itemsAt(json, cands[0].path).items.slice(0, LIMITS.maxRecords), path: cands[0].path };
    }
    const r = S.itemsAt(json, path);
    if (r.error) return { records: [], path, error: r.error };
    return { records: r.items.slice(0, LIMITS.maxRecords), path };
  }

  function cursorFrom(json, cfg) {
    const c = normalizeConfig(cfg);
    if (c.paging.mode !== 'cursor' || !c.paging.cursorPath) return null;
    const v = SD().fieldValue(SD().resolveValue(json, c.paging.cursorPath));
    return v === null || v === undefined || v === '' ? null : String(v).slice(0, 1000);
  }

  // Wiersze z rekordów: ta sama ścieżka typów/czyszczenia co pola DOM.
  function rowsFromRecords(records, fields, { now = Date.now(), baseUrl = '' } = {}) {
    const FT = global.IonScrape.FieldTypes;
    const S = SD();
    const list = (fields || []).filter((f) => f && f.kind !== 'computed' && FT.isSafeFieldName(f.name));
    const canon = global.IonScrape.Extractor && global.IonScrape.Extractor.structCanonical;
    return (records || []).map((rec) => {
      const row = {};
      for (const f of list) {
        let raw = null;
        try {
          raw = S.fieldValue(S.resolveValue(rec, f.selector));
          if (canon) raw = canon(raw, f);
          else if (typeof raw === 'number' && !['number', 'price', 'percent'].includes(f.type)) raw = String(raw);
        } catch {
          raw = null;
        }
        FT.setFieldValue(row, f, FT.processValue(raw, f, { baseUrl, now }));
      }
      return row;
    });
  }

  // Decyzja po jednej stronie endpointu. Zwraca { stop: tekst|null, next: { url, cursor }|null }.
  function decideNext(cfg, { pageIndex, recordCount, added, dedupe, cursor, visited }) {
    const c = normalizeConfig(cfg);
    const page = pageIndex + 1;
    if (c.paging.mode === 'none') return { stop: t('cxEpStopSingle'), next: null };
    if (!recordCount) return { stop: t('cxEpStopEmpty', page), next: null };
    if (pageIndex > 0 && dedupe && added === 0) return { stop: t('cxEpStopNoNew', page), next: null };
    if (page >= c.paging.maxPages) return { stop: t('cxEpStopMaxPages', c.paging.maxPages), next: null };
    if (c.paging.mode === 'cursor' && !cursor) return { stop: t('cxEpStopNoCursor'), next: null };
    const url = buildUrl(c, pageIndex + 1, cursor);
    if ((visited || []).includes(url)) return { stop: t('cxEpStopLoop'), next: null };
    return { stop: null, next: { url, cursor: cursor || null } };
  }

  // Szablon z adresu przechwyconej odpowiedzi: wykryty parametr strony/offsetu → {n}/{offset}.
  function suggestTemplate(url) {
    let u;
    try {
      u = new URL(url);
    } catch {
      return { url: String(url || ''), mode: 'none', from: 1, step: 1 };
    }
    for (const [k, v] of u.searchParams.entries()) {
      if (!/^\d+$/.test(v)) continue;
      if (/^(page|p|pg|strona|pagenumber|page_number|pageindex)$/i.test(k)) {
        u.searchParams.set(k, '__N__');
        return { url: u.href.replace('__N__', '{n}'), mode: 'page', from: parseInt(v, 10), step: 1, param: k };
      }
      if (/^(offset|skip|start|from)$/i.test(k)) {
        const size = ['limit', 'size', 'per_page', 'perpage', 'pagesize', 'page_size', 'count', 'take'].map((x) => u.searchParams.get(x)).find((x) => x && /^\d+$/.test(x));
        u.searchParams.set(k, '__O__');
        return { url: u.href.replace('__O__', '{offset}'), mode: 'offset', from: parseInt(v, 10), step: size ? parseInt(size, 10) : 20, param: k };
      }
    }
    return { url: u.href, mode: 'none', from: 1, step: 1 };
  }

  global.IonScrape.EndpointSource = {
    MODES,
    PLACEHOLDER,
    LIMITS,
    emptyConfig,
    normalizeConfig,
    validate,
    originOf,
    buildUrl,
    extractRecords,
    cursorFrom,
    rowsFromRecords,
    decideNext,
    suggestTemplate,
  };
})(typeof window !== 'undefined' ? window : self);
