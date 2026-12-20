/*
 * IonScrape — odbiornik podsłuchu JSON w content scripcie (ISOLATED world)
 * oraz pobieranie endpointu JSON dla przepisu „endpoint” (v0.1.40).
 *
 * Podsłuch: panel generuje jednorazowy token, „uzbraja” ten moduł (NET_ARM)
 * i dopiero potem wstrzykuje hook do MAIN world (shared/netHook.js). Tutaj
 * nasłuchujemy WYŁĄCZNIE zdarzenia `ionscrape-net-<token>` na własnym
 * `document`; każda wiadomość jest niezaufana: tekst o ograniczonej
 * długości → JSON.parse → NetHook.validateMessage (token, typy, rozmiary)
 * → magazyn w PAMIĘCI karty (limity: 100 wpisów, 2 MB na odpowiedź, 20 MB
 * łącznie; nadmiar = obcięcie z oznaczeniem). Nic nie trafia do
 * chrome.storage ani poza przeglądarkę.
 *
 * Endpoint: fetch z kontekstu content scriptu — Chrome wykonuje go z
 * originem i ciasteczkami strony (credentials: 'same-origin'); adres
 * musi być w TYM SAMYM originie co strona (inaczej odmawiamy). Bez
 * żadnych nagłówków autoryzacyjnych — tylko Accept. Limit bajtów i czasu.
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};
  // Napisy UI (shared/strings.js; leniwie — moduł bywa ładowany bez niego w testach).
  const t = (k, ...a) => (global.IonScrape && global.IonScrape.t ? global.IonScrape.t(k, ...a) : k);
  // Pliki content scriptu są wykonywane ponownie przy każdym wstrzyknięciu
  // (panel, przeładowanie) — stan podsłuchu (token, magazyn) musi przetrwać,
  // więc drugi raz niczego nie podmieniamy.
  if (global.IonScrape.NetCapture) return;

  const NH = () => global.IonScrape.NetHook;
  const SD = () => global.IonScrape.StructData;
  const ES = () => global.IonScrape.EndpointSource;

  const state = { token: null, listener: null, store: null, hook: null, armedAt: 0, rejected: 0 };

  function store() {
    if (!state.store) state.store = NH().createStore();
    return state.store;
  }

  function onEvent(e) {
    if (!state.token || e.target !== document) return;
    const detail = e.detail;
    const L = store().limits;
    if (typeof detail !== 'string' || detail.length > L.maxEntryBytes + 64 * 1024) {
      state.rejected++;
      return;
    }
    let raw;
    try {
      raw = JSON.parse(detail);
    } catch {
      state.rejected++;
      return;
    }
    const msg = NH().validateMessage(raw, state.token, L);
    if (!msg.ok) {
      state.rejected++;
      return;
    }
    if (msg.kind === 'hello') state.hook = { ...msg.payload, connectedAt: Date.now() };
    else store().add(msg.payload);
  }

  // Uzbrojenie z tokenem od panelu; sygnał „pull” — hook (jeśli już jest,
  // np. wstrzyknięty przy przeładowaniu) wysyła „hello” i bufor.
  function arm(token) {
    if (typeof token !== 'string' || !NH().TOKEN_RE.test(token)) return { ok: false, error: 'token' };
    disarm();
    state.token = token;
    state.armedAt = Date.now();
    state.hook = null;
    state.listener = onEvent;
    document.addEventListener(NH().EVENT_PREFIX + token, state.listener);
    pull();
    return { ok: true };
  }

  function pull() {
    if (!state.token) return false;
    try {
      document.dispatchEvent(new CustomEvent(NH().PULL_PREFIX + state.token));
      return true;
    } catch {
      return false;
    }
  }

  function disarm() {
    if (state.token && state.listener) document.removeEventListener(NH().EVENT_PREFIX + state.token, state.listener);
    state.token = null;
    state.listener = null;
  }

  function status() {
    const s = state.store;
    return {
      armed: !!state.token,
      hook: state.hook,
      armedAt: state.armedAt,
      entries: s ? s.size : 0,
      totalBytes: s ? s.totalBytes : 0,
      stats: s ? { ...s.stats, rejectedMessages: state.rejected } : { rejectedMessages: state.rejected },
      limits: s ? s.limits : NH().DEFAULT_LIMITS,
    };
  }

  // ---------------- Endpoint JSON ----------------

  const cache = new Map(); // url -> { at, json, status, contentType }
  const CACHE_MS = 120000;
  let lastFetchAt = 0;

  async function readLimited(resp, maxBytes) {
    const len = parseInt(resp.headers && resp.headers.get('content-length'), 10);
    if (len > maxBytes) return { text: '', truncated: true, size: len };
    if (resp.body && typeof resp.body.getReader === 'function' && typeof TextDecoder === 'function') {
      const reader = resp.body.getReader();
      const dec = new TextDecoder('utf-8');
      let out = '';
      let size = 0;
      for (;;) {
        const r = await reader.read();
        if (r.done) break;
        size += r.value ? r.value.byteLength || r.value.length || 0 : 0;
        if (size > maxBytes) {
          try {
            await reader.cancel();
          } catch {
            /* ignoruj */
          }
          return { text: '', truncated: true, size };
        }
        out += dec.decode(r.value, { stream: true });
      }
      out += dec.decode();
      return { text: out, truncated: false, size };
    }
    const text = await resp.text();
    return text.length > maxBytes ? { text: '', truncated: true, size: text.length } : { text, truncated: false, size: text.length };
  }

  // Jedno żądanie GET (ta sama domena). Zwraca { ok, status, contentType, json, error }.
  async function fetchJson(url, { maxBytes, timeoutMs } = {}) {
    const L = ES().LIMITS;
    let target;
    try {
      target = new URL(url, location.href);
    } catch {
      return { ok: false, error: t('cxNetBadUrl') };
    }
    if (target.origin !== location.origin) return { ok: false, error: t('cxNetCrossOrigin', target.origin) };
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = setTimeout(() => ctrl && ctrl.abort(), timeoutMs || L.timeoutMs);
    try {
      lastFetchAt = Date.now();
      const resp = await fetch(target.href, {
        method: 'GET',
        credentials: 'same-origin',
        headers: { Accept: 'application/json, text/plain, */*' },
        redirect: 'follow',
        cache: 'no-store',
        signal: ctrl ? ctrl.signal : undefined,
      });
      if (resp.url) {
        try {
          if (new URL(resp.url).origin !== location.origin) return { ok: false, status: resp.status, error: t('cxNetRedirect') };
        } catch {
          /* ignoruj */
        }
      }
      const contentType = String((resp.headers && resp.headers.get('content-type')) || '').slice(0, 200);
      const body = await readLimited(resp, maxBytes || L.maxBytes);
      if (body.truncated) return { ok: false, status: resp.status, contentType, error: t('cxNetTooLarge', Math.round((maxBytes || L.maxBytes) / 1048576)) };
      if (!resp.ok) return { ok: false, status: resp.status, contentType, error: `HTTP ${resp.status}` };
      const parsed = SD().parseJsonText(body.text, { maxBytes: maxBytes || L.maxBytes });
      if (!parsed.ok) return { ok: false, status: resp.status, contentType, error: t('cxNetNotJson', parsed.error) };
      return { ok: true, status: resp.status, contentType, json: SD().sanitizeJson(parsed.value).value, size: body.size };
    } catch (err) {
      return { ok: false, error: err && err.name === 'AbortError' ? t('cxNetTimeout') : String((err && err.message) || err) };
    } finally {
      clearTimeout(timer);
    }
  }

  // Strona endpointu dla przebiegu (service worker): wiersze + kursor.
  async function endpointPage(recipe, url) {
    const cfg = ES().normalizeConfig(recipe && recipe.endpoint);
    const res = await fetchJson(url);
    if (!res.ok) return { ok: false, status: res.status || 0, error: res.error, rows: [] };
    cache.set(url, { at: Date.now(), json: res.json });
    const rec = ES().extractRecords(res.json, cfg.recordsPath);
    if (rec.error) return { ok: false, status: res.status, error: rec.error, rows: [] };
    const rows = ES().rowsFromRecords(rec.records, recipe.fields, { baseUrl: location.href, now: Date.now() });
    return { ok: true, status: res.status, contentType: res.contentType, recordCount: rec.records.length, recordsPath: rec.path, rows, cursor: ES().cursorFrom(res.json, cfg), url };
  }

  // Podgląd w panelu: ostatnia odpowiedź pierwszej strony (pamięć podręczna
  // 2 min) — klikanie w ustawienia pól nie zasypuje serwisu żądaniami.
  async function endpointPreview(recipe, { refresh = false } = {}) {
    const cfg = ES().normalizeConfig(recipe && recipe.endpoint);
    const err = ES().validate(cfg, location.href);
    if (err) return { ok: false, error: err, rows: [] };
    const url = ES().buildUrl(cfg, 0, null);
    let hit = cache.get(url);
    if (!hit || refresh || Date.now() - hit.at > CACHE_MS) {
      if (Date.now() - lastFetchAt < 1000) return { ok: false, error: t('cxNetThrottled'), rows: [] };
      const res = await fetchJson(url);
      if (!res.ok) return { ok: false, status: res.status || 0, error: res.error, rows: [] };
      hit = { at: Date.now(), json: res.json };
      cache.set(url, hit);
    }
    const rec = ES().extractRecords(hit.json, cfg.recordsPath);
    if (rec.error) return { ok: false, error: rec.error, rows: [], json: hit.json };
    const rows = ES().rowsFromRecords(rec.records.slice(0, 50), recipe.fields, { baseUrl: location.href, now: Date.now() });
    return { ok: true, recordCount: rec.records.length, recordsPath: rec.path, rows, json: hit.json, url };
  }

  // Synchroniczny podgląd dla Extractor.extractCurrentPage (tylko z pamięci).
  function cachedRows(recipe) {
    const cfg = ES().normalizeConfig(recipe && recipe.endpoint);
    const hit = cache.get(ES().buildUrl(cfg, 0, null));
    if (!hit) return [];
    const rec = ES().extractRecords(hit.json, cfg.recordsPath);
    return ES().rowsFromRecords(rec.records.slice(0, 50), recipe.fields, { baseUrl: location.href, now: Date.now() });
  }

  global.IonScrape.NetCapture = {
    arm,
    disarm,
    pull,
    status,
    // Uzbrojony, ale hook jeszcze się nie zgłosił (np. wstrzyknięty po
    // uzbrojeniu) — każde odświeżenie listy ponawia „pull”.
    list: (opts) => {
      if (state.token && !state.hook) pull();
      return store().list(opts);
    },
    get: (id) => store().get(id),
    clear: () => store().clear(),
    _state: state,
  };
  global.IonScrape.EndpointPage = { fetchJson, endpointPage, endpointPreview, cachedRows, _cache: cache };
})(window);
