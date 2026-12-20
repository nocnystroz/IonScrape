/*
 * IonScrape — „Wiele URL-i naraz”: parsowanie i walidacja listy adresów
 * (wklejonej do pola albo wczytanej z pliku .txt/.csv) oraz zbieranie
 * unikalnych domen do JEDNEGO okna zgody (chrome.permissions.request).
 *
 * Zasady parsowania (parseList):
 *  - każda linia to jeden wpis; białe znaki na brzegach są obcinane,
 *  - puste linie i komentarze (linia zaczynająca się od „#”) są pomijane,
 *  - z pliku CSV (format 'csv') brana jest PIERWSZA kolumna (separator
 *    „,” „;” albo tabulator wykrywany z pierwszej linii, cudzysłowy RFC 4180);
 *    nagłówek typu „url”/„adres”/„link” jest pomijany,
 *  - przy wklejaniu (format 'auto') separatorem kolumn jest tabulator, „;”
 *    albo spacja — przecinek NIE, bo bywa częścią adresu (?a=1,2),
 *  - akceptowane są wyłącznie adresy http:// i https:// z nazwą hosta, bez
 *    loginu/hasła w adresie; reszta trafia do „odrzuconych” z powodem,
 *  - normalizacja: postać kanoniczna WHATWG URL (mała nazwa hosta, punycode,
 *    bez domyślnego portu), bez #fragmentu,
 *  - deduplikacja po adresie znormalizowanym jak przy wykrywaniu pętli
 *    paginacji (shared/urlPattern.js: kolejność parametrów, końcowy „/”),
 *  - limit liczby adresów (domyślnie 500, konfigurowalny) — nadmiarowe są
 *    odrzucane z powodem „ponad limit”, nic nie jest ucinane po cichu.
 *
 * Czysta logika, bez API Chrome — używana przez panel i service worker.
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};
  // Napisy UI (shared/strings.js; leniwie — moduł bywa ładowany bez niego w testach).
  const t = (k, ...a) => (global.IonScrape && global.IonScrape.t ? global.IonScrape.t(k, ...a) : k);

  const DEFAULT_LIMIT = 500;
  const LIMIT_RANGE = [1, 2000];
  const MAX_FILE_BYTES = 2 * 1024 * 1024;
  const HEADER_RE = /^(url|urls|adres|adresy|adres url|link|linki|href|address|źródło|zrodlo|source)$/i;
  const MAX_REJECTED_LISTED = 200;

  // Ustawienia partii (zapisywane w przepisie: recipe.urlList.settings).
  // [min, max, domyślna]
  const SETTINGS_LIMITS = {
    concurrency: [1, 4, 1],
    delayMs: [0, 60000, 1500],
    maxRetries: [0, 5, 2],
    limit: [LIMIT_RANGE[0], LIMIT_RANGE[1], DEFAULT_LIMIT],
  };
  const DEDUPE_SCOPES = ['global', 'per-url'];

  function clampInt(value, min, max, fallback) {
    const n = parseInt(value, 10);
    if (Number.isNaN(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  function normalizeSettings(raw) {
    const s = raw || {};
    const out = {};
    for (const [k, [min, max, def]] of Object.entries(SETTINGS_LIMITS)) out[k] = clampInt(s[k], min, max, def);
    out.dedupeScope = DEDUPE_SCOPES.includes(s.dedupeScope) ? s.dedupeScope : 'global';
    out.includeSourceColumn = s.includeSourceColumn !== false;
    return out;
  }

  function dedupeKey(url) {
    const U = global.IonScrape.UrlPattern;
    if (U && U.normalizeUrl) return U.normalizeUrl(url);
    return String(url);
  }

  // Dzieli linię CSV na komórki (cudzysłowy RFC 4180, "" = cudzysłów).
  function splitCsvLine(line, sep) {
    const cells = [];
    let cur = '';
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quoted) {
        if (ch === '"' && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else if (ch === '"') quoted = false;
        else cur += ch;
      } else if (ch === '"' && cur.trim() === '') {
        quoted = true;
        cur = '';
      } else if (ch === sep) {
        cells.push(cur);
        cur = '';
      } else cur += ch;
    }
    cells.push(cur);
    return cells;
  }

  function detectCsvSeparator(line) {
    const counts = { ',': 0, ';': 0, '\t': 0 };
    let quoted = false;
    for (const ch of line) {
      if (ch === '"') quoted = !quoted;
      else if (!quoted && ch in counts) counts[ch]++;
    }
    const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
    return best[1] > 0 ? best[0] : ',';
  }

  function firstCell(line, format, csvSep) {
    if (format === 'csv') return splitCsvLine(line, csvSep)[0];
    // Wklejanie: tabulator / średnik / spacja oddzielają kolumny.
    return line.split(/[\t; ]/)[0];
  }

  function cleanCell(cell) {
    let s = String(cell || '').trim();
    if (s.length >= 2 && ((s[0] === '"' && s[s.length - 1] === '"') || (s[0] === "'" && s[s.length - 1] === "'"))) s = s.slice(1, -1).trim();
    if (s.startsWith('<') && s.endsWith('>')) s = s.slice(1, -1).trim();
    return s;
  }

  // Zwraca { url } (znormalizowany) albo { reason } (czytelny powód odrzucenia).
  function validateUrl(raw) {
    if (!raw) return { reason: t('cxUlEmpty') };
    if (/\s/.test(raw)) return { reason: t('cxUlSpaces') };
    let u;
    try {
      u = new URL(raw);
    } catch {
      if (/^[a-z0-9.-]+\.[a-z]{2,}(\/|$)/i.test(raw)) return { reason: t('cxUlNoScheme') };
      return { reason: t('cxUlInvalid') };
    }
    if (!/^https?:$/.test(u.protocol)) return { reason: t('cxUlBadScheme', u.protocol.replace(/:$/, '')) };
    if (!u.hostname) return { reason: t('cxUlNoHost') };
    if (u.username || u.password) return { reason: t('cxUlCreds') };
    u.hash = '';
    return { url: u.toString() };
  }

  // text: zawartość pola/pliku; opts: { format: 'auto'|'csv', limit }
  function parseList(text, opts = {}) {
    const format = opts.format === 'csv' ? 'csv' : 'auto';
    const limit = clampInt(opts.limit, LIMIT_RANGE[0], LIMIT_RANGE[1], DEFAULT_LIMIT);
    const lines = String(text || '')
      .replace(/^\uFEFF/, '')
      .split(/\r\n|\r|\n/);
    const out = {
      urls: [],
      rejected: [], // { line, value, reason } (maks. MAX_REJECTED_LISTED pozycji)
      rejectedCount: 0,
      duplicates: 0,
      duplicateExamples: [],
      comments: 0,
      blank: 0,
      header: false,
      overLimit: 0,
      limit,
      totalLines: lines.length,
    };
    const reject = (line, value, reason) => {
      out.rejectedCount++;
      if (out.rejected.length < MAX_REJECTED_LISTED) out.rejected.push({ line, value: String(value).slice(0, 300), reason });
    };
    const seen = new Set();
    let csvSep = null;
    let firstData = true;
    lines.forEach((rawLine, i) => {
      const lineNo = i + 1;
      const line = rawLine.trim();
      if (!line) {
        out.blank++;
        return;
      }
      if (line.startsWith('#')) {
        out.comments++;
        return;
      }
      if (format === 'csv' && csvSep === null) csvSep = detectCsvSeparator(line);
      const cell = cleanCell(firstCell(line, format, csvSep));
      if (firstData) {
        firstData = false;
        if (HEADER_RE.test(cell)) {
          out.header = true;
          return;
        }
      }
      const v = validateUrl(cell);
      if (!v.url) return reject(lineNo, cell || line, v.reason);
      const key = dedupeKey(v.url);
      if (seen.has(key)) {
        out.duplicates++;
        if (out.duplicateExamples.length < 10) out.duplicateExamples.push(v.url);
        return;
      }
      seen.add(key);
      if (out.urls.length >= limit) {
        out.overLimit++;
        return reject(lineNo, v.url, t('cxUlOverLimit', limit));
      }
      out.urls.push(v.url);
    });
    out.origins = collectOrigins(out.urls);
    return out;
  }

  // Ponowna walidacja zapisanej listy (np. z przepisu) — bez raportu.
  function sanitizeUrls(urls, limit) {
    return parseList((urls || []).filter((u) => typeof u === 'string').join('\n'), { limit }).urls;
  }

  function originOf(url) {
    const P = global.IonScrape.Permissions;
    if (P && P.originFromUrl) return P.originFromUrl(url);
    try {
      const u = new URL(url);
      return /^https?:$/.test(u.protocol) ? `${u.protocol}//${u.hostname}/*` : null;
    } catch {
      return null;
    }
  }

  // Unikalne wzorce originów (jak w shared/permissions.js) z liczbą adresów.
  function collectOrigins(urls) {
    const map = new Map();
    for (const url of urls || []) {
      const o = originOf(url);
      if (!o) continue;
      map.set(o, (map.get(o) || 0) + 1);
    }
    return [...map.entries()].map(([origin, count]) => ({ origin, count })).sort((a, b) => a.origin.localeCompare(b.origin));
  }

  // Rozpoznanie formatu po nazwie pliku.
  function formatForFile(name) {
    return /\.csv$/i.test(name || '') ? 'csv' : 'auto';
  }

  global.IonScrape.UrlList = {
    DEFAULT_LIMIT,
    LIMIT_RANGE,
    MAX_FILE_BYTES,
    SETTINGS_LIMITS,
    DEDUPE_SCOPES,
    normalizeSettings,
    parseList,
    sanitizeUrls,
    validateUrl,
    collectOrigins,
    originOf,
    splitCsvLine,
    formatForFile,
    dedupeKey,
  };
})(typeof window !== 'undefined' ? window : self);
