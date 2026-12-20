/*
 * IonScrape — „🎧 Podsłuch ruchu JSON” (v0.1.40): hook fetch/XHR w świecie
 * strony (MAIN world) + walidacja jego wiadomości + magazyn w pamięci.
 *
 * BEZ `debugger`, BEZ `webRequest`, BEZ nowych uprawnień: panel wstrzykuje
 * funkcję `mainWorldHook` przez chrome.scripting.executeScript({ func,
 * args, world = MAIN }) — jako FUNKCJĘ (Chrome ją serializuje), nigdy jako
 * tekst do eval. Dlatego funkcja jest w 100% samowystarczalna (bez domknięć
 * i odwołań do reszty modułu).
 *
 * Zasady hooka (strona ma działać dokładnie tak samo):
 *  - fetch: zwracamy ORYGINALNĄ obietnicę; kopia odpowiedzi (`clone()`)
 *    jest czytana osobno, z limitem bajtów (anulowanie tylko gałęzi kopii),
 *    tylko gdy content-type to JSON (albo — opcja — tekst wyglądający na
 *    JSON); nigdy text/event-stream, odpowiedzi „opaque”, ciała użytego;
 *  - XHR: open/send opakowane, odczyt w zdarzeniu `loadend` (osobny
 *    listener — onreadystatechange/onload strony nietknięte), tylko
 *    responseType '' / 'text' / 'json';
 *  - NIE czytamy ani nie zapisujemy nagłówków żądań, ciasteczek ani ciał
 *    żądań (POST) — tylko metoda, adres, status, content-type, rozmiar, czas
 *    i ciało ODPOWIEDZI;
 *  - wszystko w try/catch — błąd hooka nigdy nie psuje żądania strony;
 *  - stop: przywraca oryginalne fetch/XHR, jeśli nikt ich w międzyczasie
 *    nie opakował; inaczej nasze opakowanie staje się przezroczystym no-op
 *    (do przeładowania strony).
 *
 * Kanał do content scriptu (ISOLATED world): CustomEvent na `document`
 * o nazwie `ionscrape-net-<token>` z `detail` jako TEKSTEM JSON. Token
 * (jednorazowy, losowy, na sesję podsłuchu) zna tylko panel, content script
 * i domknięcie hooka — strona go nie zna, więc nie podsłucha nazwy zdarzenia
 * ani nie wstrzyknie fałszywych wpisów do wtyczki. Content script i tak
 * traktuje każdą wiadomość jako niezaufaną: validateMessage (struktura,
 * typy, rozmiary, token) + StructData.sanitizeJson + render przez textContent.
 *
 * Ograniczenia (opisane w README): hook widzi tylko żądania wykonane PO
 * wstrzyknięciu (opcja „przeładuj i podsłuchuj od początku” wstrzykuje go
 * jak najwcześniej), nie widzi zasobów statycznych, WebSocket/SSE, Service
 * Workerów strony ani innych kart; strona ze złośliwym kodem może i tak
 * podawać sobie fałszywe dane (to jej własne odpowiedzi).
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};

  const TOKEN_RE = /^[A-Za-z0-9_-]{16,64}$/;
  const EVENT_PREFIX = 'ionscrape-net-';
  const PULL_PREFIX = 'ionscrape-net-pull-';
  const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
  const DEFAULT_LIMITS = {
    maxEntries: 100,
    maxEntryBytes: 2 * 1024 * 1024,
    maxTotalBytes: 20 * 1024 * 1024,
    maxUrl: 4000,
    maxPreview: 2000,
  };

  // ---------------------------------------------------------------------------
  // Funkcja wstrzykiwana do MAIN world — SAMOWYSTARCZALNA (bez domknięć).
  // targetWindow: tylko dla testów (Chrome przekazuje wyłącznie token/opcje).
  // ---------------------------------------------------------------------------
  function mainWorldHook(token, options, targetWindow) {
    var w = targetWindow || window;
    var KEY = Symbol.for('ionscrape.netHook');
    var opts = options && typeof options === 'object' ? options : {};
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(token)) return { ok: false, error: 'token' };
    var maxBytes = Math.min(Math.max(Number(opts.maxBytes) || 2097152, 1024), 8388608);
    var bufferMax = Math.min(Math.max(Number(opts.bufferMax) || 50, 0), 200);
    var sniff = opts.sniff !== false;
    try {
      var existing = w[KEY];
      if (existing && typeof existing.adopt === 'function') {
        existing.adopt(token, { maxBytes: maxBytes, bufferMax: bufferMax, sniff: sniff });
        return { ok: true, reused: true, early: existing.isEarly() };
      }
    } catch (e) {
      /* zainstaluj od nowa niżej */
    }
    var doc = w.document;
    var ET = w.EventTarget && w.EventTarget.prototype;
    var dispatch = ET && ET.dispatchEvent;
    var addL = ET && ET.addEventListener;
    var removeL = ET && ET.removeEventListener;
    var CE = w.CustomEvent;
    var stringify = JSON.stringify;
    var origFetch = typeof w.fetch === 'function' ? w.fetch : null;
    var XHR = w.XMLHttpRequest;
    var xhrOpen = XHR && XHR.prototype && XHR.prototype.open;
    var xhrSend = XHR && XHR.prototype && XHR.prototype.send;
    var meta = typeof WeakMap === 'function' ? new WeakMap() : null;
    var listened = typeof WeakSet === 'function' ? new WeakSet() : null;
    var st = {
      token: token,
      active: true,
      connected: false,
      seq: 0,
      buffer: [],
      dropped: 0,
      early: !!(doc && doc.readyState === 'loading'),
      installedAt: Date.now(),
      maxBytes: maxBytes,
      bufferMax: bufferMax,
      sniff: sniff,
    };

    function send(kind, payload) {
      try {
        var text = stringify({ v: 1, token: st.token, kind: kind, payload: payload });
        dispatch.call(doc, new CE('ionscrape-net-' + st.token, { detail: text }));
      } catch (e) {
        /* nic — hook nie może psuć strony */
      }
    }

    function emit(entry) {
      if (!st.active) return;
      if (!st.connected) {
        if (st.buffer.length < st.bufferMax) st.buffer.push(entry);
        else st.dropped++;
        return;
      }
      send('entry', entry);
    }

    function onPull() {
      st.connected = true;
      var buf = st.buffer;
      st.buffer = [];
      send('hello', { installedAt: st.installedAt, early: st.early, buffered: buf.length, dropped: st.dropped });
      for (var i = 0; i < buf.length; i++) send('entry', buf[i]);
    }

    function absolute(u) {
      try {
        return new URL(String(u), w.location.href).href;
      } catch (e) {
        return String(u || '');
      }
    }

    function jsonType(ct) {
      return /(^|[\/+])json(\s*;|$)/i.test(ct) || /\bjson\b/i.test(ct);
    }

    function maybeJsonType(ct) {
      if (!st.sniff) return false;
      if (!ct) return true;
      return /^(text\/plain|text\/javascript|application\/javascript|application\/x-javascript|application\/octet-stream)\b/i.test(ct);
    }

    function wanted(ct) {
      if (/event-stream|multipart|^image\/|^video\/|^audio\/|^font\//i.test(ct)) return false;
      return jsonType(ct) || maybeJsonType(ct);
    }

    function looksJson(text) {
      var t = String(text || '').replace(/^\uFEFF/, '').replace(/^\s+/, '');
      return t[0] === '{' || t[0] === '[';
    }

    function utf8Len(s) {
      var n = 0;
      for (var i = 0; i < s.length; i++) {
        var c = s.charCodeAt(i);
        n += c < 0x80 ? 1 : c < 0x800 ? 2 : c >= 0xd800 && c <= 0xdbff ? 2 : 3;
      }
      return n;
    }

    function readLimited(resp, max) {
      var body = resp.body;
      if (body && typeof body.getReader === 'function' && typeof w.TextDecoder === 'function') {
        var reader = body.getReader();
        var dec = new w.TextDecoder('utf-8');
        var parts = [];
        var size = 0;
        var pump = function () {
          return reader.read().then(function (r) {
            if (r.done) {
              parts.push(dec.decode());
              return { text: parts.join(''), size: size, truncated: false };
            }
            size += r.value ? r.value.byteLength || r.value.length || 0 : 0;
            if (size > max) {
              try {
                reader.cancel();
              } catch (e) {
                /* gałąź kopii — oryginał strony nietknięty */
              }
              return { text: parts.join(''), size: size, truncated: true };
            }
            parts.push(dec.decode(r.value, { stream: true }));
            return pump();
          });
        };
        return pump();
      }
      return resp.text().then(function (t) {
        var size = utf8Len(t);
        return size > max ? { text: t.slice(0, 2000), size: size, truncated: true } : { text: t, size: size, truncated: false };
      });
    }

    function record(base, text, size, truncated, ct) {
      if (!jsonType(ct) && !looksJson(text)) return; // „sniff”: tylko tekst wyglądający na JSON
      base.size = size;
      base.truncated = !!truncated;
      base.body = truncated ? null : text;
      base.preview = String(text || '').slice(0, 2000);
      base.durationMs = Date.now() - base.startedAt;
      emit(base);
    }

    function captureFetch(resp, method, url, startedAt) {
      if (!st.active || !resp || resp.type === 'opaque' || resp.type === 'opaqueredirect') return;
      var ct = '';
      try {
        ct = String((resp.headers && resp.headers.get('content-type')) || '');
      } catch (e) {
        ct = '';
      }
      if (!wanted(ct)) return;
      var base = { id: ++st.seq, api: 'fetch', method: method, url: absolute(resp.url || url), status: resp.status | 0, contentType: ct.slice(0, 200), startedAt: startedAt };
      var len = NaN;
      try {
        len = parseInt(resp.headers.get('content-length'), 10);
      } catch (e) {
        len = NaN;
      }
      if (len > st.maxBytes) {
        base.size = len;
        base.truncated = true;
        base.body = null;
        base.preview = '';
        base.durationMs = Date.now() - startedAt;
        if (jsonType(ct)) emit(base);
        return;
      }
      if (resp.bodyUsed) return;
      var copy;
      try {
        copy = resp.clone();
      } catch (e) {
        return;
      }
      readLimited(copy, st.maxBytes).then(
        function (r) {
          try {
            record(base, r.text, r.size, r.truncated, ct);
          } catch (e) {
            /* ignoruj */
          }
        },
        function () {}
      );
    }

    var hookedFetch = function (input, init) {
      var p = origFetch.apply(this, arguments);
      if (!st.active) return p;
      try {
        var startedAt = Date.now();
        var method = 'GET';
        var url = '';
        try {
          method = String((init && init.method) || (input && typeof input === 'object' && input.method) || 'GET').toUpperCase();
          url = typeof input === 'string' ? input : input && (input.url || input.href) ? input.url || input.href : String(input);
        } catch (e) {
          /* zostaw domyślne */
        }
        p.then(
          function (resp) {
            try {
              captureFetch(resp, method, url, startedAt);
            } catch (e) {
              /* ignoruj */
            }
          },
          function () {}
        );
      } catch (e) {
        /* ignoruj */
      }
      return p;
    };

    function captureXhr(xhr) {
      if (!st.active) return;
      var m = meta && meta.get(xhr);
      if (!m) return;
      var status = xhr.status | 0;
      if (!status) return; // przerwane / błąd sieci
      var ct = '';
      try {
        ct = String(xhr.getResponseHeader('content-type') || '');
      } catch (e) {
        ct = '';
      }
      if (!wanted(ct)) return;
      var rt = xhr.responseType;
      var text;
      if (rt === '' || rt === 'text') text = String(xhr.responseText || '');
      else if (rt === 'json') {
        if (xhr.response === null || xhr.response === undefined) return;
        try {
          text = stringify(xhr.response);
        } catch (e) {
          return;
        }
      } else return; // blob/arraybuffer/document — pomijamy
      var size = utf8Len(text);
      var base = { id: ++st.seq, api: 'xhr', method: m.method, url: absolute(xhr.responseURL || m.url), status: status, contentType: ct.slice(0, 200), startedAt: m.startedAt || Date.now() };
      record(base, size > st.maxBytes ? text.slice(0, 2000) : text, size, size > st.maxBytes, ct);
    }

    var hookedOpen = function (method, url) {
      try {
        if (st.active && meta) meta.set(this, { method: String(method || 'GET').toUpperCase(), url: String(url), startedAt: 0 });
      } catch (e) {
        /* ignoruj */
      }
      return xhrOpen.apply(this, arguments);
    };

    var hookedSend = function () {
      try {
        var m = meta && meta.get(this);
        if (m && st.active) {
          m.startedAt = Date.now();
          if (listened && !listened.has(this)) {
            listened.add(this);
            var xhr = this;
            addL.call(xhr, 'loadend', function () {
              try {
                captureXhr(xhr);
              } catch (e) {
                /* ignoruj */
              }
            });
          }
        }
      } catch (e) {
        /* ignoruj */
      }
      return xhrSend.apply(this, arguments);
    };

    if (origFetch) w.fetch = hookedFetch;
    if (xhrOpen && xhrSend) {
      XHR.prototype.open = hookedOpen;
      XHR.prototype.send = hookedSend;
    }
    var pullName = 'ionscrape-net-pull-' + st.token;
    addL.call(doc, pullName, onPull);

    var ctl = {
      isEarly: function () {
        return st.early;
      },
      adopt: function (newToken, o) {
        if (typeof newToken !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(newToken)) return false;
        try {
          removeL.call(doc, pullName, onPull);
        } catch (e) {
          /* ignoruj */
        }
        st.token = newToken;
        st.active = true;
        st.connected = false;
        if (o) {
          st.maxBytes = o.maxBytes || st.maxBytes;
          st.bufferMax = o.bufferMax === undefined ? st.bufferMax : o.bufferMax;
          st.sniff = o.sniff !== false;
        }
        pullName = 'ionscrape-net-pull-' + newToken;
        addL.call(doc, pullName, onPull);
        return true;
      },
      stop: function (tok) {
        if (tok !== st.token) return { ok: false, error: 'token' };
        st.active = false;
        st.buffer = [];
        var restored = true;
        if (origFetch) {
          if (w.fetch === hookedFetch) w.fetch = origFetch;
          else restored = false;
        }
        if (xhrOpen && xhrSend) {
          if (XHR.prototype.open === hookedOpen && XHR.prototype.send === hookedSend) {
            XHR.prototype.open = xhrOpen;
            XHR.prototype.send = xhrSend;
          } else restored = false;
        }
        try {
          removeL.call(doc, pullName, onPull);
        } catch (e) {
          /* ignoruj */
        }
        // Pełne przywrócenie = brak śladu; inaczej zostaje przezroczysty no-op
        // (opakowania przepuszczają żądania bez kopiowania) do przeładowania.
        if (restored) {
          try {
            delete w[KEY];
          } catch (e) {
            /* ignoruj */
          }
        }
        return { ok: true, restored: restored };
      },
    };
    try {
      Object.defineProperty(w, KEY, { value: ctl, configurable: true, enumerable: false, writable: false });
    } catch (e) {
      /* bez rejestru: ponowne wstrzyknięcie zainstaluje drugi hook (nieszkodliwy) */
    }
    return { ok: true, reused: false, early: st.early, fetch: !!origFetch, xhr: !!(xhrOpen && xhrSend) };
  }

  // Wyłączenie hooka (też wstrzykiwane do MAIN world jako funkcja).
  function mainWorldStop(token, targetWindow) {
    var w = targetWindow || window;
    var c = w[Symbol.for('ionscrape.netHook')];
    if (!c || typeof c.stop !== 'function') return { ok: true, absent: true };
    try {
      return c.stop(token);
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  }

  // ---------------------------------------------------------------------------
  // Walidacja wiadomości z MAIN world (NIEZAUFANE dane strony)
  // ---------------------------------------------------------------------------

  function isInt(v, min, max) {
    return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
  }

  // Zwraca { ok, kind, payload } (kopia tylko dozwolonych pól) albo { ok:false, reason }.
  function validateMessage(raw, token, limits = {}) {
    const L = { ...DEFAULT_LIMITS, ...limits };
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, reason: 'format' };
    if (raw.v !== 1) return { ok: false, reason: 'wersja' };
    if (typeof token !== 'string' || !TOKEN_RE.test(token) || raw.token !== token) return { ok: false, reason: 'token' };
    const p = raw.payload;
    if (!p || typeof p !== 'object' || Array.isArray(p)) return { ok: false, reason: 'payload' };
    if (raw.kind === 'hello') {
      return {
        ok: true,
        kind: 'hello',
        payload: {
          installedAt: isInt(p.installedAt, 0, 1e15) ? p.installedAt : 0,
          early: p.early === true,
          buffered: isInt(p.buffered, 0, 10000) ? p.buffered : 0,
          dropped: isInt(p.dropped, 0, 1e9) ? p.dropped : 0,
        },
      };
    }
    if (raw.kind !== 'entry') return { ok: false, reason: 'rodzaj' };
    if (!isInt(p.id, 1, 1e9)) return { ok: false, reason: 'id' };
    if (p.api !== 'fetch' && p.api !== 'xhr') return { ok: false, reason: 'api' };
    const method = typeof p.method === 'string' ? p.method.toUpperCase() : '';
    if (!METHODS.includes(method)) return { ok: false, reason: 'metoda' };
    if (typeof p.url !== 'string' || p.url.length > L.maxUrl) return { ok: false, reason: 'url' };
    let url;
    try {
      const u = new URL(p.url);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, reason: 'url' };
      u.username = '';
      u.password = '';
      url = u.href;
    } catch {
      return { ok: false, reason: 'url' };
    }
    if (!isInt(p.status, 0, 999)) return { ok: false, reason: 'status' };
    if (p.body !== null && typeof p.body !== 'string') return { ok: false, reason: 'body' };
    if (typeof p.body === 'string' && p.body.length > L.maxEntryBytes) return { ok: false, reason: 'rozmiar' };
    return {
      ok: true,
      kind: 'entry',
      payload: {
        hookId: p.id,
        api: p.api,
        method,
        url,
        status: p.status,
        contentType: typeof p.contentType === 'string' ? p.contentType.slice(0, 200) : '',
        size: isInt(p.size, 0, 1e12) ? p.size : typeof p.body === 'string' ? p.body.length : 0,
        durationMs: typeof p.durationMs === 'number' && Number.isFinite(p.durationMs) ? Math.max(0, Math.min(3600000, Math.round(p.durationMs))) : 0,
        startedAt: isInt(p.startedAt, 0, 1e15) ? p.startedAt : Date.now(),
        truncated: p.truncated === true || (p.body === null && !!p.size),
        body: typeof p.body === 'string' ? p.body : null,
        preview: typeof p.preview === 'string' ? p.preview.slice(0, L.maxPreview) : '',
      },
    };
  }

  // ---------------------------------------------------------------------------
  // Magazyn wpisów w PAMIĘCI karty (nigdy chrome.storage)
  // ---------------------------------------------------------------------------

  function createStore(limits = {}) {
    const L = { ...DEFAULT_LIMITS, ...limits };
    const entries = [];
    let nextId = 1;
    let totalBytes = 0;
    const stats = { accepted: 0, rejected: 0, evicted: 0, dropped: 0, notJson: 0 };

    function evict() {
      while (entries.length > L.maxEntries) {
        const e = entries.shift();
        totalBytes -= e.bodyBytes || 0;
        stats.dropped++;
      }
      for (let i = 0; totalBytes > L.maxTotalBytes && i < entries.length; i++) {
        const e = entries[i];
        if (!e.body) continue;
        totalBytes -= e.bodyBytes || 0;
        e.body = null;
        e.bodyBytes = 0;
        e.evicted = true;
        stats.evicted++;
      }
    }

    // entry: payload z validateMessage. Parsowanie JSON + podsumowanie.
    function add(entry) {
      const S = global.IonScrape.StructData;
      let summary = null;
      let parseError = null;
      if (entry.body !== null) {
        const res = S.parseJsonText(entry.body, { maxBytes: L.maxEntryBytes });
        if (res.ok) summary = S.summarize(res.value);
        else {
          // Odpowiedź „zgadywana” (nie-JSON content-type), która nie jest JSON-em, odpada.
          if (!/json/i.test(entry.contentType)) {
            stats.notJson++;
            return null;
          }
          parseError = res.error;
        }
      }
      const e = { ...entry, id: nextId++, summary, parseError, template: S.urlTemplate(entry.url), bodyBytes: entry.body ? entry.body.length : 0, evicted: false };
      entries.push(e);
      totalBytes += e.bodyBytes;
      stats.accepted++;
      evict();
      return e;
    }

    function meta(e) {
      return {
        id: e.id,
        api: e.api,
        method: e.method,
        url: e.url,
        template: e.template,
        status: e.status,
        contentType: e.contentType,
        size: e.size,
        durationMs: e.durationMs,
        startedAt: e.startedAt,
        truncated: e.truncated,
        evicted: e.evicted,
        hasBody: !!e.body,
        summary: e.summary,
        parseError: e.parseError,
        preview: e.preview ? e.preview.slice(0, 200) : '',
      };
    }

    // Filtr tekstowy: adres i treść (bez rozróżniania wielkości liter).
    function list({ filter = '' } = {}) {
      const q = String(filter || '').trim().toLowerCase();
      return entries.filter((e) => !q || e.url.toLowerCase().includes(q) || (e.body && e.body.toLowerCase().includes(q))).map(meta);
    }

    function get(id) {
      const e = entries.find((x) => x.id === id);
      if (!e) return null;
      const S = global.IonScrape.StructData;
      let json = null;
      let error = e.parseError;
      if (e.body) {
        const res = S.parseJsonText(e.body, { maxBytes: L.maxEntryBytes });
        if (res.ok) json = S.sanitizeJson(res.value).value;
        else error = res.error;
      }
      return { ...meta(e), json, error };
    }

    function clear() {
      entries.length = 0;
      totalBytes = 0;
    }

    return { add, list, get, clear, stats, limits: L, get size() {
      return entries.length;
    }, get totalBytes() {
      return totalBytes;
    } };
  }

  function makeToken(cryptoObj) {
    const c = cryptoObj || (typeof crypto !== 'undefined' ? crypto : null);
    const bytes = new Uint8Array(24);
    if (c && c.getRandomValues) c.getRandomValues(bytes);
    else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    let s = '';
    for (const b of bytes) s += abc[b & 63];
    return s;
  }

  global.IonScrape.NetHook = {
    TOKEN_RE,
    EVENT_PREFIX,
    PULL_PREFIX,
    METHODS,
    DEFAULT_LIMITS,
    mainWorldHook,
    mainWorldStop,
    validateMessage,
    createStore,
    makeToken,
  };
})(typeof window !== 'undefined' ? window : self);
