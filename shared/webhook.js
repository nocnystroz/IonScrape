/*
 * IonScrape — webhook: wysyłka wyników (POST JSON) na adres podany przez
 * użytkownika (v0.1.41, „Eksport mostkowy”). Wspólne dla panelu (wysyłka
 * ręczna, testowy ping) i service workera (wysyłka automatyczna po
 * przebiegu — background/webhookRunner.js).
 *
 * WYJĄTEK PRYWATNOŚCI (drugi obok „Otwórz w r.jina.ai”) — twarde reguły:
 *  - domyślnie WYŁĄCZONY; konfiguracja per przepis (recipe.webhook, schemat v8):
 *      { enabled, url, headerName, mode: 'manual'|'auto', batchSize, configuredAt }
 *  - adres tylko https://; http:// wyłącznie dla localhost / 127.0.0.1 / [::1]
 *    (lokalne runnery, n8n); bez loginu/hasła w adresie, bez innych schematów,
 *  - przed wysyłką MUSI istnieć zgoda Chrome na ten jeden origin
 *    (chrome.permissions — prosi o nią WYŁĄCZNIE panel, z gestu użytkownika;
 *    service worker tylko sprawdza `contains` i bez zgody pomija wysyłkę),
 *  - wartość własnego nagłówka (np. Authorization / X-Api-Key) żyje TYLKO
 *    pod osobnym kluczem chrome.storage.local (SECRETS_KEY), powiązana z
 *    id przepisu i dokładnym adresem — nie ma jej w przepisie, w zadaniu
 *    w tle, w historii ani w pliku eksportu przepisów; nigdy nie jest logowana,
 *  - fetch: POST, Content-Type: application/json, credentials 'omit' (bez
 *    ciasteczek), redirect 'manual' (przekierowanie = błąd, nic nie jest
 *    wysyłane pod inny adres), referrerPolicy 'no-referrer', cache 'no-store',
 *    timeout, ograniczone ponowienia z backoffem,
 *  - treść odpowiedzi serwera NIE jest czytana ani zapisywana — w historii
 *    zostaje status, kod HTTP, liczba paczek i krótki komunikat wtyczki,
 *  - w ładunku są wyłącznie kolumny + wiersze + metadane przebiegu (bez
 *    migawek HTML, alertów, ustawień innych przepisów).
 *
 * Format ładunku (jedna paczka = jedno żądanie POST):
 * @typedef {Object} WebhookPayload
 * @property {'ionscrape-webhook/1'} schema   wersja formatu
 * @property {{name:string, version:string}} generator
 * @property {string} sentAt                  ISO 8601 (czas utworzenia paczki)
 * @property {boolean} test                   true tylko dla „testowego pingu”
 * @property {{recipeId:?string, recipeName:string, hostname:string, url:string,
 *             startedAt:?string, finishedAt:?string, status:string,
 *             source:string, trigger:'manual'|'auto'|'test', rowCount:number}} run
 * @property {{id:string, index:number, count:number, offset:number,
 *             rows:number, totalRows:number}} batch
 *           index liczone od 1; suma batch.rows ze wszystkich paczek = totalRows
 *           (suma kontrolna — odbiorca może sprawdzić kompletność po batch.id)
 * @property {string[]} columns
 * @property {Object[]} rows
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};

  const SCHEMA = 'ionscrape-webhook/1';
  const MODES = ['manual', 'auto'];
  const SECRETS_KEY = 'ionscrape_webhook_secrets';
  const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];
  const LIMITS = {
    batchSize: [1, 5000, 500],
    maxBatchBytes: 1024 * 1024, // limit rozmiaru JEDNEJ paczki (JSON, bajty UTF-8)
    maxBatches: 200,
    maxUrl: 2000,
    maxHeaderValue: 4096,
    timeoutMs: 15000,
    maxRetries: 2,
    backoffBaseMs: 1000,
    backoffMaxMs: 30000,
  };
  // Nagłówki, których nie wolno ustawić (zabronione w fetch albo mylące
  // dla serwera) — własny nagłówek służy wyłącznie uwierzytelnieniu.
  const FORBIDDEN_HEADERS = [
    'accept-charset', 'accept-encoding', 'access-control-request-headers', 'access-control-request-method',
    'connection', 'content-length', 'content-type', 'cookie', 'cookie2', 'date', 'dnt', 'expect', 'host',
    'keep-alive', 'origin', 'referer', 'set-cookie', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'via',
  ];
  const HEADER_NAME_RE = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/;

  // Napisy UI z shared/strings.js (leniwie — moduł bywa ładowany bez niego).
  const t = (k, ...a) => (global.IonScrape && global.IonScrape.t ? global.IonScrape.t(k, ...a) : k);

  // Zależności podmieniane w testach (atrapa fetch / sleep).
  const deps = { fetch: null, sleep: null };

  function clampInt(value, [min, max, def]) {
    const n = parseInt(value, 10);
    if (Number.isNaN(n)) return def;
    return Math.min(max, Math.max(min, n));
  }

  function emptyConfig() {
    return { enabled: false, url: '', headerName: '', mode: 'manual', batchSize: LIMITS.batchSize[2], configuredAt: null };
  }

  // ---------- Walidacja ----------

  // Zwraca { ok, url, origin, display, local, error }.
  //   origin  — wzorzec zgody Chrome (np. "https://hooks.example.com/*"),
  //   display — adres bez zapytania (do UI i podglądu „co zostanie wysłane”).
  function validateUrl(raw) {
    const fail = (error) => ({ ok: false, error, url: '', origin: null, display: '', local: false });
    const s = typeof raw === 'string' ? raw.trim() : '';
    if (!s) return fail(t('sxWhUrlEmpty'));
    if (s.length > LIMITS.maxUrl) return fail(t('sxWhUrlTooLong', LIMITS.maxUrl));
    if (/[\s<>"\\\u0000-\u001f\u007f]/.test(s)) return fail(t('sxWhUrlChars'));
    let u;
    try {
      u = new URL(s);
    } catch {
      return fail(t('sxWhUrlInvalid'));
    }
    if (u.username || u.password) return fail(t('sxWhUrlCreds'));
    const local = LOCAL_HOSTS.includes(u.hostname.toLowerCase());
    if (u.protocol === 'http:') {
      if (!local) return fail(t('sxWhUrlHttp'));
    } else if (u.protocol !== 'https:') {
      return fail(t('sxWhUrlScheme'));
    }
    if (!u.hostname) return fail(t('sxWhUrlNoHost'));
    u.hash = '';
    return {
      ok: true,
      url: u.href,
      origin: `${u.protocol}//${u.hostname}/*`,
      display: `${u.origin}${u.pathname}`,
      local,
      error: null,
    };
  }

  function validateHeaderName(name) {
    const n = typeof name === 'string' ? name.trim() : '';
    if (!n) return null; // brak nagłówka jest poprawny
    if (!HEADER_NAME_RE.test(n)) return t('sxWhHdrName');
    const l = n.toLowerCase();
    if (FORBIDDEN_HEADERS.includes(l) || l.startsWith('proxy-') || l.startsWith('sec-')) return t('sxWhHdrForbidden', n);
    return null;
  }

  function validateHeaderValue(value) {
    const v = typeof value === 'string' ? value : '';
    if (v.length > LIMITS.maxHeaderValue) return t('sxWhHdrTooLong', LIMITS.maxHeaderValue);
    // Tylko znaki dozwolone w wartości nagłówka HTTP (bez CR/LF — ochrona przed wstrzyknięciem nagłówków).
    if (/[^\t\u0020-\u007e\u0080-\u00ff]/.test(v)) return t('sxWhHdrChars');
    return null;
  }

  // Normalizacja konfiguracji (schemat v8). Niepoprawny adres = pusty i wyłączony.
  function normalizeConfig(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const out = emptyConfig();
    const v = validateUrl(src.url);
    out.url = v.ok ? v.url : '';
    const hn = typeof src.headerName === 'string' ? src.headerName.trim().slice(0, 100) : '';
    out.headerName = hn && !validateHeaderName(hn) ? hn : '';
    out.mode = MODES.includes(src.mode) ? src.mode : 'manual';
    out.batchSize = clampInt(src.batchSize, LIMITS.batchSize);
    const at = Number(src.configuredAt);
    out.configuredAt = Number.isFinite(at) && at > 0 ? at : null;
    out.enabled = src.enabled === true && !!out.url;
    if (!out.enabled && out.mode === 'auto' && !out.url) out.mode = 'manual';
    return out;
  }

  function isAuto(cfg) {
    const c = normalizeConfig(cfg);
    return c.enabled && c.mode === 'auto' && !!c.configuredAt;
  }

  function permissionOrigin(url) {
    const v = validateUrl(url);
    return v.ok ? v.origin : null;
  }

  // ---------- Paczki ----------

  function byteLength(text) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text).length;
    return unescape(encodeURIComponent(text)).length;
  }

  function collectColumns(rows) {
    const cols = [];
    const seen = new Set();
    for (const row of rows || []) {
      if (!row || typeof row !== 'object') continue;
      for (const k of Object.keys(row)) {
        if (!seen.has(k)) {
          seen.add(k);
          cols.push(k);
        }
      }
    }
    return cols;
  }

  function isoOrNull(ms) {
    const n = Number(ms);
    return Number.isFinite(n) && n > 0 ? new Date(n).toISOString() : null;
  }

  function sendId(now) {
    return `wh-${Number(now).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  }

  function runMeta(meta, rowCount, trigger) {
    const m = meta && typeof meta === 'object' ? meta : {};
    return {
      recipeId: m.recipeId ? String(m.recipeId).slice(0, 100) : null,
      recipeName: String(m.recipeName || '').slice(0, 200),
      hostname: String(m.hostname || '').slice(0, 253),
      url: String(m.url || '').slice(0, 2000),
      startedAt: isoOrNull(m.startedAt),
      finishedAt: isoOrNull(m.finishedAt),
      status: String(m.status || 'done').slice(0, 20),
      source: String(m.source || 'manual').slice(0, 20),
      trigger,
      rowCount,
    };
  }

  // Plan paczek: dzieli wiersze po batchSize i dodatkowo pilnuje limitu
  // bajtów paczki. Zwraca { ok, payloads, error }. Nic nie jest wysyłane.
  function planBatches(rows, opts = {}) {
    const list = Array.isArray(rows) ? rows : [];
    const batchSize = clampInt(opts.batchSize, LIMITS.batchSize);
    const maxBytes = opts.maxBatchBytes || LIMITS.maxBatchBytes;
    const now = opts.now != null ? opts.now : Date.now();
    const trigger = opts.trigger || 'manual';
    const columns = Array.isArray(opts.columns) && opts.columns.length ? opts.columns.slice() : collectColumns(list);
    const id = opts.id || sendId(now);
    const base = {
      schema: SCHEMA,
      generator: { name: 'IonScrape', version: String(opts.version || '') },
      sentAt: new Date(now).toISOString(),
      test: trigger === 'test',
      run: runMeta(opts.meta, list.length, trigger),
    };
    const baseBytes = byteLength(JSON.stringify({ ...base, batch: { id, index: 99999, count: 99999, offset: 9999999, rows: 99999, totalRows: 9999999 }, columns, rows: [] }));
    if (baseBytes >= maxBytes) return { ok: false, payloads: [], error: t('sxWhTooManyCols') };
    const groups = [];
    let cur = [];
    let curBytes = baseBytes;
    for (let i = 0; i < list.length; i++) {
      const rowBytes = byteLength(JSON.stringify(list[i])) + 1;
      if (baseBytes + rowBytes > maxBytes) {
        return { ok: false, payloads: [], error: t('sxWhRowTooBig', i + 1, Math.round(maxBytes / 1024)) };
      }
      if (cur.length && (cur.length >= batchSize || curBytes + rowBytes > maxBytes)) {
        groups.push(cur);
        cur = [];
        curBytes = baseBytes;
      }
      cur.push(list[i]);
      curBytes += rowBytes;
    }
    if (cur.length || !groups.length) groups.push(cur);
    if (groups.length > LIMITS.maxBatches) {
      return { ok: false, payloads: [], error: t('sxWhTooManyBatches', groups.length, LIMITS.maxBatches) };
    }
    let offset = 0;
    const payloads = groups.map((g, i) => {
      const p = { ...base, batch: { id, index: i + 1, count: groups.length, offset, rows: g.length, totalRows: list.length }, columns, rows: g };
      offset += g.length;
      return p;
    });
    return { ok: true, payloads, error: null, columns };
  }

  // Podgląd „co zostanie wysłane” (panel): bez ujawniania wartości nagłówka.
  function describe(cfg, rows) {
    const c = normalizeConfig(cfg);
    const v = validateUrl(c.url);
    const plan = planBatches(rows || [], { batchSize: c.batchSize, now: 0 });
    return {
      rows: (rows || []).length,
      columns: plan.ok ? plan.columns.length : collectColumns(rows).length,
      batches: plan.ok ? plan.payloads.length : 0,
      address: v.ok ? v.display : '',
      headerName: c.headerName,
      error: v.ok ? plan.error : v.error,
    };
  }

  // ---------- Sekrety (wartość nagłówka) ----------

  function storageArea() {
    return global.chrome && chrome.storage && chrome.storage.local;
  }

  function readSecrets() {
    const area = storageArea();
    if (!area) return Promise.resolve({});
    return new Promise((resolve) => area.get([SECRETS_KEY], (res) => resolve((res && res[SECRETS_KEY]) || {})));
  }

  function writeSecrets(map) {
    const area = storageArea();
    if (!area) return Promise.resolve();
    return new Promise((resolve) => area.set({ [SECRETS_KEY]: map }, () => resolve()));
  }

  // Wartość nagłówka TYLKO dla tego przepisu i dokładnie tego adresu
  // (zmiana adresu = sekret nie jest dołączany, trzeba go wpisać ponownie).
  async function getSecret(recipeId, url) {
    if (!recipeId) return '';
    const map = await readSecrets();
    const e = Object.prototype.hasOwnProperty.call(map, recipeId) ? map[recipeId] : null;
    return e && e.url && e.url === url && typeof e.value === 'string' ? e.value : '';
  }

  async function hasSecret(recipeId, url) {
    return !!(await getSecret(recipeId, url));
  }

  async function setSecret(recipeId, url, value) {
    if (!recipeId || ['__proto__', 'constructor', 'prototype'].includes(recipeId)) return false;
    const err = validateHeaderValue(value);
    if (err) return false;
    const map = await readSecrets();
    if (value) map[recipeId] = { url: String(url || ''), value: String(value), savedAt: Date.now() };
    else delete map[recipeId];
    await writeSecrets(map);
    return true;
  }

  async function removeSecret(recipeId) {
    const map = await readSecrets();
    if (!Object.prototype.hasOwnProperty.call(map, recipeId)) return false;
    delete map[recipeId];
    await writeSecrets(map);
    return true;
  }

  // ---------- Wysyłka ----------

  function getFetch() {
    if (deps.fetch) return deps.fetch;
    return typeof global.fetch === 'function' ? global.fetch.bind(global) : null;
  }

  function sleep(ms) {
    if (deps.sleep) return deps.sleep(ms);
    return new Promise((r) => setTimeout(r, ms));
  }

  function retryable(status) {
    return status === 408 || status === 425 || status === 429 || (status >= 500 && status <= 599);
  }

  function retryAfterMs(res) {
    try {
      const h = res && res.headers && typeof res.headers.get === 'function' ? res.headers.get('Retry-After') : null;
      const n = parseInt(h, 10);
      return Number.isFinite(n) && n >= 0 ? Math.min(LIMITS.backoffMaxMs, n * 1000) : null;
    } catch {
      return null;
    }
  }

  // Jedno żądanie POST z timeoutem. Zwraca { ok, status, retry, message }.
  // Treść odpowiedzi NIE jest czytana.
  async function postOnce(fetchImpl, url, body, headers, timeoutMs) {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers,
        body,
        credentials: 'omit',
        redirect: 'manual',
        referrerPolicy: 'no-referrer',
        cache: 'no-store',
        mode: 'cors',
        signal: ctrl ? ctrl.signal : undefined,
      });
      const status = Number(res && res.status) || 0;
      if ((res && res.type === 'opaqueredirect') || (status >= 300 && status < 400)) {
        return { ok: false, status, retry: false, message: t('sxWhRedirect') };
      }
      if (status >= 200 && status < 300) return { ok: true, status, retry: false, message: '' };
      return { ok: false, status, retry: retryable(status), message: `HTTP ${status}`, wait: retryAfterMs(res) };
    } catch (err) {
      const aborted = err && (err.name === 'AbortError' || /abort/i.test(String(err.message)));
      return { ok: false, status: 0, retry: true, message: aborted ? t('sxWhTimeout', Math.round(timeoutMs / 1000)) : t('sxWhNetwork') };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * Wysyła wiersze na webhook. NIGDY nie prosi o zgodę — sprawdza ją przez
   * `hasPermission(origin)` (panel prosi o zgodę wcześniej, z gestu).
   *
   * @param {Object} o
   * @param {Object} o.config     recipe.webhook (schemat v8)
   * @param {string} [o.secret]   wartość nagłówka (z getSecret) — nigdy nie trafia do wyniku
   * @param {Object[]} o.rows
   * @param {string[]} [o.columns]
   * @param {Object} [o.meta]     metadane przebiegu (patrz WebhookPayload.run)
   * @param {'manual'|'auto'|'test'} [o.trigger]
   * @param {(origin:string)=>Promise<boolean>} o.hasPermission
   * @returns {Promise<WebhookResult>} { status: 'ok'|'partial'|'error'|'skipped',
   *   reason?, httpStatus, batches, batchesOk, rowsSent, totalRows, origin, at,
   *   trigger, message } — bez treści odpowiedzi i bez nagłówka
   */
  async function send(o) {
    const now = o.now != null ? o.now : Date.now();
    const trigger = o.trigger || 'manual';
    const cfg = normalizeConfig(o.config);
    const v = validateUrl(cfg.url);
    const result = (status, extra) => ({
      status,
      reason: null,
      httpStatus: null,
      batches: 0,
      batchesOk: 0,
      rowsSent: 0,
      totalRows: (o.rows || []).length,
      origin: v.ok ? v.origin.replace(/\/\*$/, '') : '',
      at: now,
      trigger,
      message: '',
      ...extra,
    });
    if (!cfg.enabled && trigger !== 'test') return result('skipped', { reason: 'disabled', message: t('sxWhDisabled') });
    if (!v.ok) return result('skipped', { reason: 'invalid-url', message: v.error });
    if (trigger === 'auto' && !isAuto(cfg)) return result('skipped', { reason: 'not-auto', message: t('sxWhNotAuto') });
    const granted = o.hasPermission ? await o.hasPermission(v.origin) : false;
    if (!granted) {
      return result('skipped', { reason: 'no-permission', message: t('sxWhNoPermission', v.origin.replace(/\/\*$/, '')) });
    }
    const fetchImpl = getFetch();
    if (!fetchImpl) return result('error', { reason: 'no-fetch', message: t('sxWhNoFetch') });
    const rows = trigger === 'test' ? [{ test: true }] : o.rows || [];
    const plan = planBatches(rows, { batchSize: cfg.batchSize, columns: trigger === 'test' ? ['test'] : o.columns, meta: o.meta, trigger, now, version: o.version });
    if (!plan.ok) return result('error', { reason: 'too-large', message: plan.error });
    const headers = { 'Content-Type': 'application/json' };
    if (cfg.headerName && o.secret && !validateHeaderValue(o.secret)) headers[cfg.headerName] = o.secret;
    const timeoutMs = o.timeoutMs || LIMITS.timeoutMs;
    const maxRetries = o.maxRetries != null ? o.maxRetries : LIMITS.maxRetries;
    const backoff = o.backoffBaseMs != null ? o.backoffBaseMs : LIMITS.backoffBaseMs;
    let batchesOk = 0;
    let rowsSent = 0;
    let last = null;
    for (const payload of plan.payloads) {
      const body = JSON.stringify(payload);
      let attempt = 0;
      for (;;) {
        last = await postOnce(fetchImpl, v.url, body, headers, timeoutMs);
        if (last.ok || !last.retry || attempt >= maxRetries) break;
        attempt++;
        const wait = last.wait != null ? last.wait : Math.min(LIMITS.backoffMaxMs, backoff * 2 ** (attempt - 1));
        await sleep(wait);
      }
      if (!last.ok) break;
      batchesOk++;
      rowsSent += payload.batch.rows;
      if (o.onProgress) o.onProgress({ batchesOk, batches: plan.payloads.length });
    }
    const all = batchesOk === plan.payloads.length;
    const status = all ? 'ok' : batchesOk ? 'partial' : 'error';
    const message = all
      ? t(plan.payloads.length === 1 ? 'sxWhSentOne' : 'sxWhSentMany', rowsSent, plan.payloads.length)
      : t('sxWhPartial', batchesOk + 1, plan.payloads.length, last.message, batchesOk, plan.payloads.length);
    return result(status, { httpStatus: last ? last.status || null : null, batches: plan.payloads.length, batchesOk, rowsSent: trigger === 'test' ? 0 : rowsSent, message: message.slice(0, 300) });
  }

  // Krótki opis wyniku do UI/historii (bez treści odpowiedzi serwera).
  function describeResult(r) {
    if (!r) return '';
    const LABEL_KEYS = { ok: 'sxWhStOk', partial: 'sxWhStPartial', error: 'sxWhStError', skipped: 'sxWhStSkipped', sending: 'sxWhStSending' };
    const label = Object.prototype.hasOwnProperty.call(LABEL_KEYS, r.status) ? t(LABEL_KEYS[r.status]) : r.status;
    const http = r.httpStatus ? ` · HTTP ${r.httpStatus}` : '';
    const batches = r.batches ? ` · ${t('sxWhBatches', r.batchesOk, r.batches)}` : '';
    const trigger = t(r.trigger === 'auto' ? 'sxWhTrigAuto' : r.trigger === 'test' ? 'sxWhTrigTest' : 'sxWhTrigManual');
    return `${t('sxWhResult', trigger, label)}${http}${batches}${r.origin ? ` → ${r.origin}` : ''}${r.message ? ` — ${r.message}` : ''}`;
  }

  // Lista skonfigurowanych webhooków ze wszystkich przepisów (Ustawienia).
  function listConfigured(allRecipes) {
    const out = [];
    for (const [hostname, list] of Object.entries(allRecipes || {})) {
      for (const r of list || []) {
        if (!r || !r.webhook || !r.webhook.url) continue;
        const c = normalizeConfig(r.webhook);
        if (!c.url) continue;
        const v = validateUrl(c.url);
        out.push({ hostname, recipeId: r.id, recipeName: r.name || '', config: c, origin: v.origin, display: v.display });
      }
    }
    return out;
  }

  global.IonScrape.Webhook = {
    SCHEMA,
    MODES,
    SECRETS_KEY,
    LOCAL_HOSTS,
    LIMITS,
    FORBIDDEN_HEADERS,
    deps,
    emptyConfig,
    normalizeConfig,
    validateUrl,
    validateHeaderName,
    validateHeaderValue,
    permissionOrigin,
    isAuto,
    collectColumns,
    planBatches,
    describe,
    getSecret,
    hasSecret,
    setSecret,
    removeSecret,
    send,
    describeResult,
    listConfigured,
  };
})(typeof window !== 'undefined' ? window : self);
