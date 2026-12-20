/*
 * IonScrape — schemat przepisu (recipe): wartości domyślne, migracja
 * starszych zapisów i "spłaszczenie" do postaci uruchomieniowej.
 *
 * Jedno źródło prawdy dla panelu (popup/modules/core.js), service workera
 * (uruchamianie z harmonogramu / "uruchom ponownie") i strony ustawień.
 *
 * Postać EDYCYJNA (zapisywana w ionscrape_recipes[hostname][]):
 *   { schemaVersion, id, name, startUrl, frame, createdAt, updatedAt,
 *     list:   { itemSelector, itemSelectorXPath, selectorType, matchCount },
 *     fields: [{ id, name, selector, selectorXPath, selectorType, attribute, transform, ... }],
 *     pagination: { enabled, mode, selector, selectorXPath, selectorType,
 *                   maxPages, delayMs, stepTimeoutMs,
 *                   urlPattern: { pattern, from, to, step } },
 *     dedupe: { enabled, keyFields },
 *     detail: { enabled, linkFieldName, fields, concurrency, delayMs, maxRetries },
 *     diff:   { enabled, keyFields },
 *     urlList: { enabled, urls: string[], settings: { concurrency, delayMs,
 *                maxRetries, limit, dedupeScope, includeSourceColumn } },
 *     source: 'list' | 'table' | 'endpoint',
 *     endpoint: null | { url, recordsPath, paging: { mode, from, step, cursorPath, maxPages, delayMs } },
 *     table:  null | { selector, selectorType: 'css', header: 'auto'|'first'|'none',
 *                      keepLinks, skipHidden, caption },
 *     schedule: (patrz shared/schedule.js),
 *     webhook: { enabled, url, headerName, mode: 'manual'|'auto', batchSize,
 *                configuredAt } (patrz shared/webhook.js) }
 *
 * Wersje schematu (migrate()):
 *   1 (brak schemaVersion) → 2: paginacja przez nawigację, ramki, diff,
 *     harmonogram (wartości domyślne uzupełnia normalize()),
 *   2 → 3: lista URL-i („Wiele URL-i naraz”, shared/urlList.js) — przepis
 *     może zapamiętać listę adresów, na której uruchamia go harmonogram,
 *   3 → 4: typ źródła (source) — obok klasycznej listy z polami ('list')
 *     przepis może być „tabelą HTML” ('table'): selektor tabeli + opcje
 *     trybu tabeli (content/quickExtract.js). Taki przepis działa w tle,
 *     z harmonogramu i na liście URL-i jak każdy inny; silnik dostaje
 *     selektor tabeli w list.itemSelector (toRunRecipe).
 *   4 → 5: typy pól, pola obliczane, obrazy,
 *   5 → 6: walidacja wyniku (v0.1.39, shared/validation.js) — reguły per
 *     pole (field.validation) i progi przebiegu (recipe.validation). Stare
 *     przepisy dostają reguły puste i progi domyślne (strażnik strony
 *     włączony, min. 1 wiersz, alert przy spadku liczby wierszy > 50%).
 *   6 → 7: dane strukturalne i endpoint JSON (v0.1.40) — pole i lista mogą
 *     mieć selectorType 'struct' (selektor = ścieżka w danych strukturalnych:
 *     „Product.offers.price”, „og:title”, „ItemList.itemListElement[]”,
 *     „@page” = cała strona jako jeden wiersz; shared/structuredData.js),
 *     a przepis — source 'endpoint' z konfiguracją `endpoint` (adres,
 *     ścieżka rekordów, stronicowanie; shared/endpointSource.js). Stare
 *     przepisy dostają `endpoint: null`. Przepis zapisuje tylko ścieżki,
 *     adresy i szablony — nigdy danych.
 *   7 → 8: webhook (v0.1.41, shared/webhook.js) — wysyłka wyników POST na
 *     adres użytkownika; stare przepisy dostają webhook WYŁĄCZONY. Wartość
 *     własnego nagłówka NIE jest częścią przepisu (osobny klucz storage).
 *     Przepis zaimportowany z pliku nigdy nie przenosi webhooka, a webhook
 *     skonfigurowany PRZED importem (configuredAt < importedAt) jest
 *     wyłączany przez normalize() — wymaga ponownej konfiguracji i zgody.
 *   8 → 9: automatyzacja kliknięć (v0.1.42, shared/automation.js) —
 *     `automation: { enabled, steps[], runBefore: 'extract'|'only', onError,
 *     onCaptcha, stepDelayMs, maxTotalMs, maxClicks, inputs, … }`. Stare
 *     przepisy dostają automatyzację WYŁĄCZONĄ i pustą. Przepis z importu
 *     (importedAt) ma automatyzację wyłączoną i niepotwierdzoną do czasu
 *     przeglądu kroków w panelu (reviewedAt >= importedAt).
 *   9 → 10: „Warstwa nad stroną” (v0.1.43) — lokalna klasyfikacja regułami
 *     użytkownika (`classify`, shared/classify.js: reguły „pole spełnia
 *     warunek → etykieta”, liczone na etapie eksportu, bez AI) oraz opcja
 *     `layer: { skipHidden }` — „pomijaj elementy ukryte regułą warstwy
 *     przy zbieraniu” (domyślnie NIE: ukrywanie dotyczy tylko widoku).
 *     Stare przepisy dostają pustą, wyłączoną klasyfikację i skipHidden=false.
 *     Adnotacje i reguły ukrywania NIE są częścią przepisu (osobne klucze
 *     storage, shared/annotations.js) — nie trafiają do pliku przepisów.
 *
 * Postać URUCHOMIENIOWA (toRunRecipe) ma JEDEN aktywny selektor na element
 * (CSS albo XPath) i tylko to, czego potrzebuje silnik.
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};

  const SCHEMA_VERSION = 10;
  const FIELD_KINDS = ['selector', 'computed'];
  const RELATIVE_MODES = ['none', 'afterLabel', 'nextSibling'];
  const SOURCES = ['list', 'table', 'endpoint'];
  const SELECTOR_TYPES = ['css', 'xpath', 'struct'];
  const TABLE_HEADER_MODES = ['auto', 'first', 'none'];
  const PAGINATION_MODES = ['click-next', 'next-href', 'url-pattern', 'infinite-scroll'];

  const DETAIL_LIMITS = { concurrency: [1, 4, 1], delayMs: [0, 60000, 1000], maxRetries: [0, 5, 2] };
  // [min, max, domyślna] — jedno źródło dla przebiegu (toRunRecipe), panelu i walidacji inline.
  const PAGINATION_LIMITS = { maxPages: [1, 300, 20], delayMs: [0, 60000, 800], stepTimeoutMs: [500, 60000, 4000] };

  function clampInt(value, min, max, fallback) {
    const n = parseInt(value, 10);
    if (Number.isNaN(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  function genId() {
    const S = global.IonScrape.Storage;
    return S ? S.genId() : 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  }

  function emptyPagination() {
    return {
      enabled: false,
      mode: 'click-next',
      selector: null,
      selectorXPath: null,
      selectorType: 'css',
      maxPages: 20,
      delayMs: 800,
      stepTimeoutMs: 4000,
      urlPattern: { pattern: '', from: 1, to: null, step: 1 },
    };
  }

  function emptyDetail() {
    return { enabled: false, linkFieldName: null, fields: [], concurrency: 1, delayMs: 1000, maxRetries: 2 };
  }

  function emptyUrlList() {
    const UL = global.IonScrape.UrlList;
    return { enabled: false, urls: [], settings: UL ? UL.normalizeSettings(null) : {} };
  }

  function normalizeUrlList(raw) {
    const UL = global.IonScrape.UrlList;
    const src = raw && typeof raw === 'object' ? raw : {};
    const settings = UL ? UL.normalizeSettings(src.settings) : { ...(src.settings || {}) };
    const urls = Array.isArray(src.urls) ? (UL ? UL.sanitizeUrls(src.urls, settings.limit) : src.urls.slice()) : [];
    return { enabled: !!src.enabled && urls.length > 0, urls, settings };
  }

  // Jawne kroki migracji (wersja źródłowa → docelowa). Każdy krok tylko
  // DODAJE/porządkuje pola — niczego nie usuwa z przepisu użytkownika.
  const MIGRATIONS = {
    1: (r) => r, // v1 → v2: brakujące sekcje uzupełnia normalize()
    2: (r) => {
      // v2 → v3: lista URL-i. Stare przepisy dostają wyłączoną, pustą listę.
      if (!r.urlList) r.urlList = emptyUrlList();
      return r;
    },
    3: (r) => {
      // v3 → v4: typ źródła. Wszystkie dotychczasowe przepisy to listy.
      if (!r.source) r.source = 'list';
      if (r.table === undefined) r.table = null;
      return r;
    },
    4: (r) => {
      // v4 → v5: typy pól, pola obliczane, obrazy. Wartości domyślne pól
      // uzupełnia normalizeField() (type 'text', kind 'selector').
      if (!r.images) r.images = emptyImages();
      return r;
    },
    5: (r) => {
      // v5 → v6: walidacja. Reguły pól uzupełnia normalizeField(), progi
      // przebiegu — normalize() (wartości domyślne z shared/validation.js).
      if (!r.validation) r.validation = emptyValidation();
      return r;
    },
    6: (r) => {
      // v6 → v7: dane strukturalne i endpoint JSON. Istniejące pola/listy
      // CSS/XPath zostają bez zmian; brak konfiguracji endpointu.
      if (r.endpoint === undefined) r.endpoint = null;
      return r;
    },
    7: (r) => {
      // v7 → v8: webhook (domyślnie wyłączony).
      if (!r.webhook) r.webhook = emptyWebhook();
      return r;
    },
    8: (r) => {
      // v8 → v9: automatyzacja kliknięć (domyślnie wyłączona, bez kroków).
      if (!r.automation) r.automation = emptyAutomation();
      return r;
    },
    9: (r) => {
      // v9 → v10: klasyfikacja regułami (pusta, wyłączona) i opcja warstwy.
      if (!r.classify) r.classify = emptyClassify();
      if (!r.layer) r.layer = emptyLayer();
      return r;
    },
  };

  function CL() {
    return global.IonScrape.Classify;
  }

  function emptyClassify() {
    return CL() ? CL().emptyConfig() : { enabled: false, column: 'Klasa', mode: 'first', separator: ', ', defaultLabel: '', rules: [] } // awaryjnie (bez shared/classify.js);
  }

  // Bez modułu (kontekst, który go nie ładuje) nie gubimy reguł.
  function normalizeClassify(raw) {
    if (CL()) return CL().normalizeConfig(raw);
    return raw && typeof raw === 'object' ? JSON.parse(JSON.stringify(raw)) : emptyClassify();
  }

  function emptyLayer() {
    return { skipHidden: false };
  }

  function normalizeLayer(raw) {
    return { skipHidden: !!(raw && typeof raw === 'object' && raw.skipHidden === true) };
  }

  function AU() {
    return global.IonScrape.Automation;
  }

  function emptyAutomation() {
    return AU()
      ? AU().emptyConfig()
      : { enabled: false, steps: [], runBefore: 'extract', onError: 'stop', onCaptcha: 'stop', stepDelayMs: 500, maxTotalMs: 600000, maxClicks: 300, highlight: true, stepByStep: false, confirmFirstRun: true, confirmedSignature: null, reviewedAt: null, inputs: { name: 'wartosc', values: [] } };
  }

  // Bez modułu (kontekst, który go nie ładuje) nie gubimy konfiguracji —
  // ale też jej nie „ulepszamy”; reguła importu działa zawsze.
  function normalizeAutomation(raw, importedAt) {
    if (AU()) return AU().normalizeConfig(raw, { importedAt });
    const c = raw && typeof raw === 'object' ? JSON.parse(JSON.stringify(raw)) : emptyAutomation();
    const imp = Number(importedAt);
    if (Number.isFinite(imp) && imp > 0 && (!c.reviewedAt || c.reviewedAt < imp)) {
      c.enabled = false;
      c.confirmedSignature = null;
    }
    return c;
  }

  function emptyWebhook() {
    const W = global.IonScrape.Webhook;
    return W ? W.emptyConfig() : { enabled: false, url: '', headerName: '', mode: 'manual', batchSize: 500, configuredAt: null };
  }

  // Webhook: normalizacja + reguła importu (konfiguracja sprzed importu nie działa).
  function normalizeWebhook(raw, importedAt) {
    const W = global.IonScrape.Webhook;
    const c = W ? W.normalizeConfig(raw) : { ...emptyWebhook(), ...(raw && typeof raw === 'object' ? raw : {}) };
    const imp = Number(importedAt);
    if (Number.isFinite(imp) && imp > 0 && (!c.configuredAt || c.configuredAt < imp)) {
      c.enabled = false;
      c.mode = 'manual';
    }
    return c;
  }

  function selectorTypeOf(v) {
    return SELECTOR_TYPES.includes(v) ? v : 'css';
  }

  function normalizeStructPath(p) {
    const SD = global.IonScrape.StructData;
    if (SD) return SD.normalizePath(p);
    return String(p == null ? '' : p).trim().slice(0, 500);
  }

  function normalizeEndpoint(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const ES = global.IonScrape.EndpointSource;
    // Bez modułu (np. stara strona ustawień) nie gubimy konfiguracji.
    return ES ? ES.normalizeConfig(raw) : JSON.parse(JSON.stringify(raw));
  }

  function normalizeList(l) {
    if (!l || typeof l !== 'object') return l || null;
    l.selectorType = selectorTypeOf(l.selectorType);
    if (l.selectorType === 'struct') l.itemSelector = normalizeStructPath(l.itemSelector) || '@page';
    return l;
  }

  function V() {
    return global.IonScrape.Validation;
  }

  function emptyValidation() {
    return V() ? V().normalizeRecipeConfig(null) : { pageGuard: true };
  }

  function emptyImages() {
    const ID = global.IonScrape.ImageDownload;
    return ID ? ID.emptyConfig() : { auto: false, fields: [] };
  }

  function normalizeRelative(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const mode = RELATIVE_MODES.includes(r.mode) ? r.mode : 'none';
    const offset = clampInt(r.offset, -10, 10, 1) || 1;
    return { mode, label: typeof r.label === 'string' ? r.label.slice(0, 200) : '', offset };
  }

  // Uzupełnia pole o wartości domyślne v5 (mutuje i zwraca to samo pole).
  function normalizeField(f, { allowComputed = true } = {}) {
    const FT = global.IonScrape.FieldTypes;
    const CP = global.IonScrape.Computed;
    if (!f || typeof f !== 'object') return f;
    f.kind = allowComputed && FIELD_KINDS.includes(f.kind) ? f.kind : 'selector';
    f.type = FT ? FT.normalizeType(f.type) : f.type || 'text';
    f.typeOptions = FT ? FT.normalizeTypeOptions(f.type, f.typeOptions) : f.typeOptions || {};
    f.onError = f.onError === 'raw' ? 'raw' : 'empty';
    f.relative = normalizeRelative(f.relative);
    f.selectorType = selectorTypeOf(f.selectorType);
    if (f.selectorType === 'struct' && f.kind !== 'computed') {
      // Pole „ze struktury”: selektor to ścieżka; atrybut i tryb względny nie dotyczą.
      f.selector = normalizeStructPath(f.selector);
      f.attribute = 'text';
      f.relative = normalizeRelative(null);
    }
    f.validation = V() ? V().normalizeFieldRules(f.validation) : f.validation || {};
    if (f.kind === 'computed') {
      f.compute = CP ? CP.normalizeCompute(f.compute) : f.compute || { op: 'template', template: '' };
      f.selector = f.selector || null;
    } else if (f.compute !== undefined) delete f.compute;
    return f;
  }

  function normalizeTable(raw) {
    if (!raw || typeof raw !== 'object' || !raw.selector) return null;
    return {
      selector: String(raw.selector),
      selectorType: 'css',
      header: TABLE_HEADER_MODES.includes(raw.header) ? raw.header : 'auto',
      keepLinks: !!raw.keepLinks,
      skipHidden: raw.skipHidden !== false,
      caption: raw.caption ? String(raw.caption).slice(0, 100) : '',
    };
  }

  // Czy przepis (postać edycyjna albo uruchomieniowa) ma co zebrać:
  // lista + co najmniej jedno pole, albo tabela ze wskazanym selektorem.
  function isRunnable(recipe) {
    if (!recipe) return false;
    // Sama automatyzacja (runBefore 'only') — bez listy i pól.
    if (automationOnly(recipe)) return true;
    return isExtractable(recipe);
  }

  // Czy przepis ma konfigurację ZBIERANIA (bez względu na automatyzację).
  function isExtractable(recipe) {
    if (!recipe) return false;
    if (recipe.source === 'table') return !!(recipe.table && recipe.table.selector);
    if (recipe.source === 'endpoint') return !!(recipe.endpoint && recipe.endpoint.url && (recipe.fields || []).length);
    return !!(recipe.list && recipe.list.itemSelector && (recipe.fields || []).length);
  }

  // Przepis „tylko automatyzacja” (v0.1.42): włączona sekwencja bez zbierania.
  function automationOnly(recipe) {
    const a = recipe && recipe.automation;
    return !!(a && a.enabled && a.runBefore === 'only' && Array.isArray(a.steps) && a.steps.length);
  }

  function migrate(recipe) {
    const r = recipe || {};
    let v = parseInt(r.schemaVersion, 10) || 1;
    while (v < SCHEMA_VERSION) {
      if (MIGRATIONS[v]) MIGRATIONS[v](r);
      v++;
    }
    r.schemaVersion = SCHEMA_VERSION;
    return r;
  }

  function emptyRecipe() {
    return {
      schemaVersion: SCHEMA_VERSION,
      id: genId(),
      name: '',
      startUrl: null,
      frame: null,
      list: null,
      fields: [],
      pagination: emptyPagination(),
      // enabled domyślnie true: patrz komentarz w content/paginator.js.
      dedupe: { enabled: true, keyFields: [] },
      detail: emptyDetail(),
      diff: { enabled: false, keyFields: [] },
      urlList: emptyUrlList(),
      source: 'list',
      table: null,
      endpoint: null,
      images: emptyImages(),
      validation: emptyValidation(),
      schedule: global.IonScrape.Schedule ? global.IonScrape.Schedule.normalize(null) : { enabled: false },
      webhook: emptyWebhook(),
      automation: emptyAutomation(),
      classify: emptyClassify(),
      layer: emptyLayer(),
    };
  }

  // Przepis „tabela HTML” (tryb tabeli zapisany do ponownego uruchomienia).
  // Bez paginacji, podstron i deduplikacji (tabela może mieć identyczne wiersze).
  function emptyTableRecipe(table) {
    const r = emptyRecipe();
    r.source = 'table';
    r.table = normalizeTable(table);
    r.dedupe = { enabled: false, keyFields: [] };
    return r;
  }

  // Przepis „endpoint JSON” (v0.1.40): konfiguracja endpointu + pola ze
  // ścieżkami względnymi do rekordu. Bez paginacji DOM i podstron.
  function emptyEndpointRecipe(endpoint, fields) {
    const r = emptyRecipe();
    r.source = 'endpoint';
    r.endpoint = normalizeEndpoint(endpoint || {});
    r.list = { itemSelector: (r.endpoint && r.endpoint.recordsPath) || '[]', itemSelectorXPath: null, selectorType: 'struct', matchCount: 0 };
    r.fields = (fields || []).map((f) => normalizeField({ ...f, selectorType: 'struct', kind: 'selector' }));
    return r;
  }

  // Uzupełnia pola, których mogło nie być w przepisach/szkicach zapisanych
  // przez wcześniejsze wersje wtyczki. Mutuje i zwraca ten sam obiekt.
  function normalize(recipe) {
    const r = migrate(recipe || {});
    r.fields = (Array.isArray(r.fields) ? r.fields : []).map((f) => normalizeField(f));
    r.frame = r.frame || null;
    r.list = normalizeList(r.list);
    r.startUrl = r.startUrl || null;
    r.pagination = { ...emptyPagination(), ...(r.pagination || {}) };
    r.pagination.urlPattern = { ...emptyPagination().urlPattern, ...(r.pagination.urlPattern || {}) };
    if (!PAGINATION_MODES.includes(r.pagination.mode)) r.pagination.mode = 'click-next';
    r.dedupe = r.dedupe || { enabled: true, keyFields: [] };
    r.dedupe.keyFields = r.dedupe.keyFields || [];
    r.detail = { ...emptyDetail(), ...(r.detail || {}) };
    for (const [k, [min, max, def]] of Object.entries(DETAIL_LIMITS)) r.detail[k] = clampInt(r.detail[k], min, max, def);
    // Pola z podstron: typy i czyszczenie tak samo, ale bez pól obliczanych
    // (te liczone są w wierszu, po dociągnięciu podstron — w r.fields).
    r.detail.fields = (Array.isArray(r.detail.fields) ? r.detail.fields : []).map((f) => normalizeField(f, { allowComputed: false }));
    r.diff = { enabled: false, keyFields: [], ...(r.diff || {}) };
    r.diff.keyFields = r.diff.keyFields || [];
    r.urlList = normalizeUrlList(r.urlList);
    if (!SOURCES.includes(r.source)) r.source = 'list';
    r.table = normalizeTable(r.table);
    if (r.source === 'table' && !r.table) r.source = 'list';
    r.endpoint = normalizeEndpoint(r.endpoint);
    if (r.source === 'endpoint' && !r.endpoint) r.source = 'list';
    if (r.source === 'endpoint') {
      // Endpoint: lista „ze struktury” (ścieżka rekordów), bez paginacji DOM i podstron.
      r.list = { itemSelector: r.endpoint.recordsPath || '[]', itemSelectorXPath: null, selectorType: 'struct', matchCount: (r.list && r.list.matchCount) || 0 };
      r.pagination.enabled = false;
      r.detail.enabled = false;
    }
    const ID = global.IonScrape.ImageDownload;
    r.images = ID ? ID.normalizeConfig(r.images) : r.images || { auto: false, fields: [] };
    r.validation = V() ? V().normalizeRecipeConfig(r.validation) : r.validation || { pageGuard: true };
    if (global.IonScrape.Schedule) r.schedule = global.IonScrape.Schedule.normalize(r.schedule);
    r.webhook = normalizeWebhook(r.webhook, r.importedAt);
    r.automation = normalizeAutomation(r.automation, r.importedAt);
    r.classify = normalizeClassify(r.classify);
    r.layer = normalizeLayer(r.layer);
    return r;
  }

  function activeSelector(obj, cssKey = 'selector', xpathKey = 'selectorXPath') {
    if (!obj) return null;
    return obj.selectorType === 'xpath' ? obj[xpathKey] : obj[cssKey];
  }

  function toRunRecipe(recipe) {
    const s = normalize(JSON.parse(JSON.stringify(recipe || {})));
    const p = s.pagination;
    const usesSelector = p.mode === 'click-next' || p.mode === 'next-href';
    const isTable = s.source === 'table';
    const isEndpoint = s.source === 'endpoint';
    return {
      schemaVersion: SCHEMA_VERSION,
      id: s.id,
      name: s.name,
      frame: s.frame,
      source: s.source,
      // Dla tabeli silnik (resolveList, sygnatura listy, licznik dopasowań)
      // widzi selektor tabeli jako „kontener”, a wiersze daje QuickExtract.
      table: isTable ? { ...s.table } : null,
      endpoint: isEndpoint ? JSON.parse(JSON.stringify(s.endpoint)) : null,
      list: isTable
        ? { itemSelector: s.table.selector, selectorType: 'css', matchCount: 1 }
        : s.list
        ? {
            itemSelector: activeSelector(s.list, 'itemSelector', 'itemSelectorXPath') || s.list.itemSelector,
            selectorType: s.list.selectorType || 'css',
            matchCount: s.list.matchCount,
          }
        : null,
      fields: s.fields.map((f) => runField(f)),
      pagination: {
        enabled: !!p.enabled && !isEndpoint,
        mode: p.mode,
        selector: usesSelector ? activeSelector(p) : null,
        selectorType: p.selectorType || 'css',
        maxPages: clampInt(p.maxPages, ...PAGINATION_LIMITS.maxPages),
        delayMs: clampInt(p.delayMs, ...PAGINATION_LIMITS.delayMs),
        stepTimeoutMs: clampInt(p.stepTimeoutMs, ...PAGINATION_LIMITS.stepTimeoutMs),
        urlPattern: p.mode === 'url-pattern' ? { ...p.urlPattern } : null,
      },
      dedupe: { enabled: s.dedupe.enabled, keyFields: s.dedupe.keyFields },
      detail: {
        enabled: !!s.detail.enabled,
        linkFieldName: s.detail.linkFieldName,
        fields: (s.detail.fields || []).map((f) => runField(f, true)),
        concurrency: s.detail.concurrency,
        delayMs: s.detail.delayMs,
        maxRetries: s.detail.maxRetries,
      },
      diff: { enabled: !!s.diff.enabled, keyFields: s.diff.keyFields },
      urlList: { enabled: s.urlList.enabled, urls: s.urlList.urls.slice(), settings: { ...s.urlList.settings } },
      images: { ...s.images, fields: (s.images.fields || []).slice() },
      validation: { ...s.validation },
      // Webhook (v0.1.41): tylko konfiguracja — wartość nagłówka service
      // worker czyta sam z osobnego klucza storage w chwili wysyłki.
      webhook: { ...s.webhook },
      // Automatyzacja (v0.1.42): tylko kroki włączone + podpis i stan
      // potwierdzenia (service worker odmawia uruchomienia niepotwierdzonej).
      automation: AU() ? AU().toRunConfig(s.automation) : { ...s.automation, enabled: false },
      // Klasyfikacja regułami (v0.1.43): liczona na etapie eksportu/webhooka,
      // NIE w wierszach zadania (diff i deduplikacja jej nie widzą).
      classify: normalizeClassify(s.classify),
      // Warstwa nad stroną: czy pomijać elementy ukryte regułą przy zbieraniu.
      layer: normalizeLayer(s.layer),
      // Sygnatura typów/pól obliczanych — diff unieważnia linię bazową po jej zmianie.
      fieldsSignature: global.IonScrape.FieldTypes ? global.IonScrape.FieldTypes.signature(s) : '',
    };
  }

  // Pole w postaci uruchomieniowej (jeden aktywny selektor + typ/obliczenia).
  function runField(f, fallbackCss = false) {
    const out = {
      name: f.name,
      kind: f.kind || 'selector',
      selector: f.kind === 'computed' ? null : activeSelector(f) || (fallbackCss ? f.selector : activeSelector(f)),
      selectorType: f.selectorType || 'css',
      attribute: f.attribute,
      transform: f.transform,
      type: f.type || 'text',
      typeOptions: f.typeOptions ? JSON.parse(JSON.stringify(f.typeOptions)) : {},
      onError: f.onError || 'empty',
    };
    if (f.relative && f.relative.mode && f.relative.mode !== 'none') out.relative = { ...f.relative };
    if (f.kind === 'computed') out.compute = { ...(f.compute || {}) };
    // Reguły walidacji tylko, gdy coś ustawiono (mniejsze zadania w storage).
    if (f.validation && V() && V().hasFieldRules(f.validation)) out.validation = V().normalizeFieldRules(f.validation);
    return out;
  }

  // Kopia do zapisu na stałe: pełny kształt edycyjny, bez dużych podglądów HTML.
  function cloneForSave(recipe) {
    const clone = normalize(JSON.parse(JSON.stringify(recipe)));
    if (clone.list) delete clone.list.snippetHtml;
    if (clone.pagination) delete clone.pagination.snippetHtml;
    (clone.fields || []).forEach((f) => delete f.snippetHtml);
    return clone;
  }

  global.IonScrape.RecipeSchema = {
    SCHEMA_VERSION,
    SOURCES,
    SELECTOR_TYPES,
    TABLE_HEADER_MODES,
    PAGINATION_MODES,
    DETAIL_LIMITS,
    PAGINATION_LIMITS,
    emptyRecipe,
    emptyTableRecipe,
    emptyEndpointRecipe,
    normalizeEndpoint,
    normalizeList,
    normalizeTable,
    isRunnable,
    isExtractable,
    emptyPagination,
    emptyUrlList,
    emptyImages,
    emptyValidation,
    emptyWebhook,
    normalizeWebhook,
    emptyAutomation,
    normalizeAutomation,
    emptyClassify,
    normalizeClassify,
    emptyLayer,
    normalizeLayer,
    automationOnly,
    normalizeField,
    normalizeRelative,
    runField,
    FIELD_KINDS,
    RELATIVE_MODES,
    normalizeUrlList,
    migrate,
    MIGRATIONS,
    normalize,
    toRunRecipe,
    cloneForSave,
    clampInt,
  };
})(typeof window !== 'undefined' ? window : self);
