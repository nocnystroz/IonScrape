/*
 * IonScrape — typy pól i normalizacja wartości (czysta logika, bez DOM).
 *
 * JEDEN moduł używany wszędzie, gdzie powstaje wartość pola:
 *  - content script (content/extractor.js) — pola listy i pola z podstron,
 *  - service worker (background/taskRunner.js) — pola obliczane w tle,
 *  - panel (podgląd na żywo, edytor pól obliczanych) i eksport (XLSX z typami).
 *
 * Kolejność przetwarzania wartości pola (opisana też w UI):
 *   1) odczyt z elementu (tekst / atrybut / HTML / „tekst po etykiecie”),
 *   2) czyszczenie (transform): usuń tagi HTML → znajdź/zamień → przytnij,
 *   3) typ i normalizacja (ten moduł): liczba, cena, data, procent, …
 * Pola obliczane (shared/computed.js) liczone są PO wszystkich polach
 * z selektorem (także z podstron) i same też mogą mieć typ.
 *
 * Wartość niepoprawna dla typu NIE przerywa przebiegu: komórka zostaje
 * pusta (albo — jeśli tak ustawiono — z surowym tekstem po czyszczeniu),
 * a opis błędu trafia do kolumny technicznej __bledy (prefiks „__” jest
 * zarezerwowany i pomijany przez diff oraz deduplikację).
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};

  // Napisy UI z shared/strings.js (leniwie — moduł bywa ładowany bez niego).
  // Nazwa `tx`, bo `t` jest zmienną lokalną parsera liczb.
  const tx = (k, ...a) => (global.IonScrape && global.IonScrape.t ? global.IonScrape.t(k, ...a) : k);

  const ERRORS_COLUMN = '__bledy';
  const ERROR_SEP = ' | ';
  const MAX_ERRORS_LEN = 2000;
  const FORBIDDEN_NAMES = ['__proto__', 'constructor', 'prototype'];

  // Typy dostępne w UI (kolejność = kolejność na liście wyboru).
  const TYPES = ['text', 'number', 'price', 'date', 'percent', 'boolean', 'url', 'email', 'phone', 'enum', 'image'];
  const NUMERIC_TYPES = ['number', 'price', 'percent'];
  const ON_ERROR = ['empty', 'raw'];
  const NUMBER_LOCALES = ['auto', 'pl', 'en'];
  const DATE_ORDERS = ['dmy', 'mdy', 'ymd'];
  const CURRENCY_MODES = ['column', 'suffix', 'none'];
  const CURRENCY_COLUMN_SUFFIX = '_waluta';

  const DEFAULT_TRUE = ['tak', 'true', '1', 'yes', 'y', 't', 'prawda', 'dostępny', 'dostępne', 'dostępna', 'w magazynie', 'na stanie', 'available', 'in stock'];
  const DEFAULT_FALSE = ['nie', 'false', '0', 'no', 'n', 'f', 'fałsz', 'niedostępny', 'niedostępne', 'niedostępna', 'brak', 'brak w magazynie', 'wyprzedany', 'wyprzedane', 'unavailable', 'out of stock', 'sold out'];

  function isEmpty(v) {
    return v === null || v === undefined || (typeof v === 'string' && v.trim() === '');
  }

  // Nazwa pola, która może być bezpiecznie kluczem wiersza (obiektu JS):
  // bez __proto__/constructor/prototype i bez zarezerwowanego prefiksu „__”.
  function isSafeFieldName(name) {
    const n = String(name == null ? '' : name);
    return !!n && !FORBIDDEN_NAMES.includes(n) && !n.startsWith('__');
  }

  function sanitizeFieldName(name, fallback = 'pole') {
    let n = String(name == null ? '' : name).replace(/[\u0000-\u001f]/g, '').slice(0, 100);
    n = n.replace(/^_+/, '');
    if (!n || FORBIDDEN_NAMES.includes(n)) n = fallback;
    return n;
  }

  // ---------------------------------------------------------------------------
  // Czyszczenie (dawniej Extractor.applyTransform — bez zmian zachowania)
  // ---------------------------------------------------------------------------

  function applyTransform(value, transform) {
    if (value == null || !transform) return value;
    let v = String(value);
    if (transform.stripHtml) v = v.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
    if (transform.findReplace && transform.findReplace.find) {
      const { find, replace, isRegex } = transform.findReplace;
      try {
        v = isRegex ? v.replace(new RegExp(String(find).slice(0, 500), 'g'), replace || '') : v.split(find).join(replace || '');
      } catch {
        // Niepoprawne wyrażenie regularne — zostaw wartość bez zmian zamiast wywalać całą ekstrakcję.
      }
    }
    if (transform.trim) v = v.trim();
    return v;
  }

  function hasTransform(t) {
    return !!(t && (t.trim || t.stripHtml || (t.findReplace && t.findReplace.find)));
  }

  // ---------------------------------------------------------------------------
  // Liczby: „1 234,56”, „1,234.56”, „1.234,56”, „-12”, „(12)”, „12,-”
  // ---------------------------------------------------------------------------

  const NUM_TOKEN_RE = /[-+\u2212\u2013(]?\s*\d[\d\s.,'\u2019]*/;

  function ok(value, extra) {
    return { ok: true, value, error: null, ...(extra || {}) };
  }
  function fail(error) {
    return { ok: false, value: null, error };
  }

  function groupsValid(intPart, sep) {
    if (!sep) return /^\d+$/.test(intPart);
    const parts = intPart.split(sep);
    if (!/^\d{1,3}$/.test(parts[0])) return false;
    return parts.slice(1).every((p) => /^\d{3}$/.test(p));
  }

  function parseNumber(input, opts = {}) {
    if (typeof input === 'number') return Number.isFinite(input) ? ok(input) : fail(tx('sxFtInfinite'));
    const locale = NUMBER_LOCALES.includes(opts.locale) ? opts.locale : 'auto';
    const s0 = String(input == null ? '' : input).replace(/[\u00a0\u202f\u2009\u2007]/g, ' ').trim();
    if (!s0) return fail(tx('sxFtEmpty'));
    const m = NUM_TOKEN_RE.exec(s0);
    if (!m) return fail(tx('sxFtNoNumber'));
    let tok = m[0].trim();
    const negative = /^[-\u2212\u2013(]/.test(tok);
    tok = tok.replace(/^[-+\u2212\u2013(]\s*/, '');
    // „12,-” / „12,–” (zapis ceny bez groszy) oraz końcowe separatory.
    tok = tok.replace(/[\s.,'\u2019]+$/, '');
    // Spacje jako separator tysięcy tylko w grupach po 3 cyfry; inaczej liczba kończy się na spacji.
    const spaceGroups = tok.split(' ');
    let t = spaceGroups[0];
    for (let i = 1; i < spaceGroups.length; i++) {
      if (/^\d{3}([.,]|$)/.test(spaceGroups[i]) && /\d$/.test(t)) t += spaceGroups[i];
      else break;
    }
    t = t.replace(/['\u2019]/g, (c, idx) => (/^\d{3}/.test(t.slice(idx + 1)) ? '' : c));
    if (/['\u2019]/.test(t)) return fail(tx('sxFtBadNumberFormat'));
    const dots = (t.match(/\./g) || []).length;
    const commas = (t.match(/,/g) || []).length;
    let decimalSep = null;
    let thousandSep = null;
    if (dots && commas) {
      decimalSep = t.lastIndexOf('.') > t.lastIndexOf(',') ? '.' : ',';
      thousandSep = decimalSep === '.' ? ',' : '.';
    } else if (dots || commas) {
      const sep = dots ? '.' : ',';
      const count = dots || commas;
      // Jawna lokalizacja: separator dziesiętny PL to „,”, EN to „.”. Drugi
      // znak jest separatorem tysięcy — chyba że występuje raz i NIE tworzy
      // poprawnej grupy 3 cyfr („12.5” w trybie PL to nadal 12,5).
      const decFor = locale === 'pl' ? ',' : locale === 'en' ? '.' : null;
      if (decFor) {
        if (sep === decFor) {
          if (count > 1) return fail(tx('sxFtBadNumberFormatLocale', locale.toUpperCase()));
          decimalSep = sep;
        } else if (count === 1 && !new RegExp(`^\\d{1,3}\\${sep}\\d{3}$`).test(t)) decimalSep = sep;
        else thousandSep = sep;
      } else if (count > 1) {
        thousandSep = sep;
      } else {
        const [a, b] = t.split(sep);
        // Niejednoznaczne „1.234” / „1,234”: przy dokładnie 3 cyfrach po
        // separatorze i niezerowej części całkowitej — separator tysięcy.
        if (b.length === 3 && a !== '0' && a !== '') thousandSep = sep;
        else decimalSep = sep;
      }
    }
    let intPart = t;
    let fracPart = '';
    if (decimalSep) {
      const idx = t.lastIndexOf(decimalSep);
      intPart = t.slice(0, idx);
      fracPart = t.slice(idx + 1);
      if (!/^\d*$/.test(fracPart)) return fail(tx('sxFtBadNumberFormat'));
    }
    if (!intPart && !fracPart) return fail(tx('sxFtNoNumber'));
    if (intPart && !groupsValid(intPart, thousandSep)) return fail(tx('sxFtBadGrouping'));
    const n = Number(`${(intPart || '0').split(thousandSep || '\u0000').join('')}${fracPart ? '.' + fracPart : ''}`);
    if (!Number.isFinite(n)) return fail(tx('sxFtBadNumber'));
    return ok(negative ? -n : n);
  }

  // ---------------------------------------------------------------------------
  // Cena / waluta
  // ---------------------------------------------------------------------------

  // Kolejność ma znaczenie: dłuższe/jednoznaczne symbole najpierw.
  const CURRENCY_PATTERNS = [
    [/\bPLN\b|z\u0142|\bzl\b/i, 'PLN'],
    [/\bEUR\b|\u20ac/i, 'EUR'],
    [/\bUSD\b|US\$|\$/i, 'USD'],
    [/\bGBP\b|\u00a3/i, 'GBP'],
    [/\bCHF\b/i, 'CHF'],
    [/\bCZK\b|K\u010d/i, 'CZK'],
    [/\bSEK\b/i, 'SEK'],
    [/\bNOK\b/i, 'NOK'],
    [/\bDKK\b/i, 'DKK'],
    [/\bUAH\b|\u20b4/i, 'UAH'],
    [/\bJPY\b|\u00a5/i, 'JPY'],
  ];

  function detectCurrency(s) {
    for (const [re, code] of CURRENCY_PATTERNS) if (re.test(s)) return code;
    return '';
  }

  function parsePrice(input, opts = {}) {
    const s = String(input == null ? '' : input);
    const currency = detectCurrency(s) || String(opts.defaultCurrency || '').toUpperCase().slice(0, 3);
    let rest = s;
    for (const [re] of CURRENCY_PATTERNS) rest = rest.replace(new RegExp(re.source, 'gi'), ' ');
    const n = typeof input === 'number' ? ok(input) : parseNumber(rest, opts);
    if (!n.ok) return n;
    return ok(n.value, { currency });
  }

  // ---------------------------------------------------------------------------
  // Procent
  // ---------------------------------------------------------------------------

  function parsePercent(input, opts = {}) {
    const n = parseNumber(input, opts);
    if (!n.ok) return n;
    return ok(opts.asFraction ? round(n.value / 100, 10) : n.value);
  }

  function round(n, decimals) {
    const f = Math.pow(10, decimals);
    return Math.round((n + Number.EPSILON * Math.sign(n)) * f) / f;
  }

  // ---------------------------------------------------------------------------
  // Boolean
  // ---------------------------------------------------------------------------

  function splitList(v) {
    if (Array.isArray(v)) return v.map((x) => String(x).trim().toLowerCase()).filter(Boolean);
    return String(v || '')
      .split(/[,;\n]/)
      .map((x) => x.trim().toLowerCase())
      .filter(Boolean);
  }

  function parseBoolean(input, opts = {}) {
    if (typeof input === 'boolean') return ok(input);
    const s = String(input == null ? '' : input).replace(/\s+/g, ' ').trim().toLowerCase();
    if (!s) return fail(tx('sxFtEmpty'));
    const trueList = splitList(opts.trueValues).length ? splitList(opts.trueValues) : DEFAULT_TRUE;
    const falseList = splitList(opts.falseValues).length ? splitList(opts.falseValues) : DEFAULT_FALSE;
    if (falseList.includes(s)) return ok(false);
    if (trueList.includes(s)) return ok(true);
    // Dopasowanie po słowie — najdłuższe hasło wygrywa (żeby „niedostępny”
    // nie dał prawdy przez „dostępny”).
    const all = [...trueList.map((v) => [v, true]), ...falseList.map((v) => [v, false])].sort((a, b) => b[0].length - a[0].length);
    for (const [v, val] of all) {
      if (v.length < 2) continue;
      const re = new RegExp(`(^|[^\\p{L}\\p{N}])${v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}\\p{N}])`, 'u');
      if (re.test(s)) return ok(val);
    }
    return fail(tx('sxFtBadBoolean', s.slice(0, 40)));
  }

  // ---------------------------------------------------------------------------
  // Data / czas → ISO 8601
  // ---------------------------------------------------------------------------

  // Rdzenie nazw miesięcy (PL w odmianach i EN) → numer miesiąca.
  const MONTHS = [
    [/^(stycz|sty\b|jan)/, 1],
    [/^(lut|feb)/, 2],
    [/^(marz|marc|mar\b|mar$|march)/, 3],
    [/^(kwie|kwi\b|apr)/, 4],
    [/^(maj|maja|may)/, 5],
    [/^(czerw|cze\b|jun)/, 6],
    [/^(lip|jul)/, 7],
    [/^(sierp|sie\b|aug)/, 8],
    [/^(wrze|wrz\b|sep)/, 9],
    [/^(pa\u017a|paz|oct)/, 10],
    [/^(listop|lis\b|nov)/, 11],
    [/^(grud|gru\b|dec)/, 12],
  ];

  function monthFromName(word) {
    const w = String(word || '').toLowerCase().replace(/\.$/, '');
    for (const [re, n] of MONTHS) if (re.test(w)) return n;
    return 0;
  }

  const MONTH_WORD = '([A-Za-z\\u00c0-\\u017f]{3,12}\\.?)';
  const TIME_PART = '(?:[,\\s]+(?:o\\s+|godz\\.?\\s+|at\\s+)?(\\d{1,2})[:.](\\d{2})(?:[:.](\\d{2}))?(?:\\s*([ap])\\.?m\\.?)?)?';

  function pad(n, w = 2) {
    return String(Math.trunc(Math.abs(n))).padStart(w, '0');
  }

  function daysInMonth(y, m) {
    return new Date(Date.UTC(y, m, 0)).getUTCDate();
  }

  function fullYear(y) {
    const n = parseInt(y, 10);
    if (String(y).length <= 2) return n < 70 ? 2000 + n : 1900 + n;
    return n;
  }

  function hour12(h, ampm) {
    let hh = parseInt(h, 10);
    if (!ampm) return hh;
    const pm = ampm.toLowerCase() === 'p';
    if (hh === 12) hh = pm ? 12 : 0;
    else if (pm) hh += 12;
    return hh;
  }

  // Strefa: 'local' (domyślnie), 'utc', 'none' (czas „ścienny” bez strefy) albo stała „+02:00”.
  function parseOffset(tz) {
    const m = /^([+-])(\d{2}):?(\d{2})$/.exec(String(tz || ''));
    if (!m) return null;
    return (m[1] === '-' ? -1 : 1) * (parseInt(m[2], 10) * 60 + parseInt(m[3], 10));
  }

  function normalizeTimezone(tz) {
    const s = String(tz || 'local').trim();
    if (['local', 'utc', 'none'].includes(s.toLowerCase())) return s.toLowerCase();
    return parseOffset(s) !== null ? s : 'local';
  }

  function fmtOffset(min) {
    if (min === 0) return 'Z';
    const sign = min < 0 ? '-' : '+';
    return `${sign}${pad(Math.floor(Math.abs(min) / 60))}:${pad(Math.abs(min) % 60)}`;
  }

  // Składa wynik ISO z komponentów { y,mo,d,h,mi,s, offset (min|null), hasTime }.
  function formatDateParts(p, tz) {
    const date = `${pad(p.y, 4)}-${pad(p.mo)}-${pad(p.d)}`;
    if (!p.hasTime) return date;
    const wall = (y, mo, d, h, mi, s) => `${pad(y, 4)}-${pad(mo)}-${pad(d)}T${pad(h)}:${pad(mi)}:${pad(s)}`;
    const mode = normalizeTimezone(tz);
    // Chwila w UTC (ms), jeśli znamy strefę źródła; inaczej interpretacja wg trybu.
    let instant = null;
    if (p.offset !== null && p.offset !== undefined) instant = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - p.offset * 60000;
    if (mode === 'none') {
      return wall(p.y, p.mo, p.d, p.h, p.mi, p.s) + (p.offset !== null && p.offset !== undefined ? fmtOffset(p.offset) : '');
    }
    if (mode === 'utc') {
      if (instant === null) instant = new Date(p.y, p.mo - 1, p.d, p.h, p.mi, p.s).getTime();
      const u = new Date(instant);
      return wall(u.getUTCFullYear(), u.getUTCMonth() + 1, u.getUTCDate(), u.getUTCHours(), u.getUTCMinutes(), u.getUTCSeconds()) + 'Z';
    }
    if (mode === 'local') {
      const l = instant === null ? new Date(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) : new Date(instant);
      const off = -l.getTimezoneOffset();
      return wall(l.getFullYear(), l.getMonth() + 1, l.getDate(), l.getHours(), l.getMinutes(), l.getSeconds()) + (off === 0 ? '+00:00' : fmtOffset(off));
    }
    // Stała strefa użytkownika.
    const fixed = parseOffset(mode);
    if (instant === null) return wall(p.y, p.mo, p.d, p.h, p.mi, p.s) + (fixed === 0 ? '+00:00' : fmtOffset(fixed));
    const f = new Date(instant + fixed * 60000);
    return wall(f.getUTCFullYear(), f.getUTCMonth() + 1, f.getUTCDate(), f.getUTCHours(), f.getUTCMinutes(), f.getUTCSeconds()) + (fixed === 0 ? '+00:00' : fmtOffset(fixed));
  }

  function validParts(p) {
    if (!(p.y >= 1000 && p.y <= 9999)) return tx('sxFtYearRange');
    if (!(p.mo >= 1 && p.mo <= 12)) return tx('sxFtMonthRange');
    if (!(p.d >= 1 && p.d <= daysInMonth(p.y, p.mo))) return tx('sxFtDayRange');
    if (p.hasTime && !(p.h >= 0 && p.h <= 23 && p.mi >= 0 && p.mi <= 59 && p.s >= 0 && p.s <= 59)) return tx('sxFtHourRange');
    return null;
  }

  // „wczoraj”, „2 dni temu”, „3 hours ago”… względem `now` (ms, czas lokalny).
  const REL_UNITS = [
    [/^(sekund|sek\b|s\b|second|sec)/, 1000],
    [/^(minut|min\b|minute)/, 60000],
    [/^(godzin|godz|h\b|hour)/, 3600000],
    [/^(dni|dzie|day)/, 86400000],
    [/^(tydz|tygod|week)/, 7 * 86400000],
    [/^(miesi|month)/, 'month'],
    [/^(lat|rok|year)/, 'year'],
  ];

  function parseRelative(s, now) {
    const base = new Date(now);
    const dayParts = (d, time) => {
      const out = { y: d.getFullYear(), mo: d.getMonth() + 1, d: d.getDate(), h: 0, mi: 0, s: 0, offset: null, hasTime: false };
      if (time) {
        out.h = parseInt(time[1], 10);
        out.mi = parseInt(time[2], 10);
        out.hasTime = true;
      }
      return out;
    };
    const time = /(\d{1,2})[:.](\d{2})/.exec(s);
    const shiftDays = (n) => {
      const d = new Date(base);
      d.setDate(d.getDate() + n);
      return d;
    };
    if (/^(dzi[sś]|dzisiaj|today)\b/.test(s)) return dayParts(shiftDays(0), time);
    if (/^(przedwczoraj)\b/.test(s)) return dayParts(shiftDays(-2), time);
    if (/^(wczoraj|yesterday)\b/.test(s)) return dayParts(shiftDays(-1), time);
    if (/^(jutro|tomorrow)\b/.test(s)) return dayParts(shiftDays(1), time);
    const m = /^(\d+|an?|jedn[aą]|jeden|godzin[eę]|minut[eę]|tydzie[nń]|miesi[aą]c|rok)\s*([a-ząćęłńóśźż]*)\s*(temu|ago)$/.exec(s);
    if (!m) return null;
    let n = /^\d+$/.test(m[1]) ? parseInt(m[1], 10) : 1;
    let unitWord = m[2] || m[1];
    if (!/^\d+$/.test(m[1]) && !m[2]) unitWord = m[1];
    if (/^(an?|jedn[aą]|jeden)$/.test(m[1]) && !m[2]) return null;
    const unit = REL_UNITS.find(([re]) => re.test(unitWord));
    if (!unit) return null;
    const d = new Date(base);
    if (unit[1] === 'month') d.setMonth(d.getMonth() - n);
    else if (unit[1] === 'year') d.setFullYear(d.getFullYear() - n);
    else d.setTime(d.getTime() - n * unit[1]);
    const withTime = typeof unit[1] === 'number' && unit[1] < 86400000;
    return {
      y: d.getFullYear(),
      mo: d.getMonth() + 1,
      d: d.getDate(),
      h: withTime ? d.getHours() : 0,
      mi: withTime ? d.getMinutes() : 0,
      s: withTime ? d.getSeconds() : 0,
      offset: null,
      hasTime: withTime,
    };
  }

  function parseDateParts(input, opts = {}) {
    const raw = String(input == null ? '' : input).replace(/[\u00a0\u202f]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!raw) return { error: tx('sxFtEmpty') };
    const s = raw.toLowerCase();
    const order = DATE_ORDERS.includes(opts.order) ? opts.order : 'dmy';
    let m;
    // ISO 8601: 2024-03-05, 2024-03-05T14:30, 2024-03-05 14:30:15.123+01:00
    m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[t ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(z|[+-]\d{2}:?\d{2})?)?$/.exec(s);
    if (m) {
      return {
        y: +m[1], mo: +m[2], d: +m[3],
        h: m[4] ? +m[4] : 0, mi: m[5] ? +m[5] : 0, s: m[6] ? +m[6] : 0,
        hasTime: !!m[4],
        offset: m[7] ? (m[7] === 'z' ? 0 : parseOffset(m[7])) : null,
      };
    }
    // Liczbowo: dd.mm.rrrr, dd/mm/rrrr, dd-mm-rr, rrrr.mm.dd, rrrr/mm/dd
    m = new RegExp(`^(\\d{1,4})[./-](\\d{1,2})[./-](\\d{1,4})\\.?${TIME_PART}$`, 'i').exec(s);
    if (m) {
      let y, mo, d;
      if (m[1].length === 4 || order === 'ymd') [y, mo, d] = [m[1], m[2], m[3]];
      else if (order === 'mdy') [mo, d, y] = [m[1], m[2], m[3]];
      else [d, mo, y] = [m[1], m[2], m[3]];
      if (String(y).length === 3 || String(d).length > 2) return { error: tx('sxFtBadDateFormat') };
      return {
        y: fullYear(y), mo: +mo, d: +d,
        h: m[4] ? hour12(m[4], m[7]) : 0, mi: m[5] ? +m[5] : 0, s: m[6] ? +m[6] : 0,
        hasTime: !!m[4], offset: null,
      };
    }
    // Słownie: „5 marca 2024”, „5 mar. 2024, 14:30”, „March 5, 2024”, „5 March 2024”.
    m = new RegExp(`^(?:[a-ząćęłńóśźż]+,?\\s+)?(\\d{1,2})\\.?\\s+${MONTH_WORD}\\s+(\\d{4})(?:\\s*r\\.?)?${TIME_PART}$`, 'i').exec(raw);
    if (m && monthFromName(m[2])) {
      return { y: +m[3], mo: monthFromName(m[2]), d: +m[1], h: m[4] ? hour12(m[4], m[7]) : 0, mi: m[5] ? +m[5] : 0, s: m[6] ? +m[6] : 0, hasTime: !!m[4], offset: null };
    }
    m = new RegExp(`^(?:[a-z]+,?\\s+)?${MONTH_WORD}\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})${TIME_PART}$`, 'i').exec(raw);
    if (m && monthFromName(m[1])) {
      return { y: +m[3], mo: monthFromName(m[1]), d: +m[2], h: m[4] ? hour12(m[4], m[7]) : 0, mi: m[5] ? +m[5] : 0, s: m[6] ? +m[6] : 0, hasTime: !!m[4], offset: null };
    }
    if (opts.relative) {
      const r = parseRelative(s, opts.now != null ? opts.now : Date.now());
      if (r) return r;
    }
    return { error: tx('sxFtBadDate', raw.slice(0, 40)) };
  }

  function parseDate(input, opts = {}) {
    const p = parseDateParts(input, opts);
    if (p.error) return fail(p.error);
    const bad = validParts(p);
    if (bad) return fail(bad);
    return ok(formatDateParts(p, opts.timezone), { hasTime: p.hasTime });
  }

  // ---------------------------------------------------------------------------
  // URL, e-mail, telefon, wyliczenie, obraz
  // ---------------------------------------------------------------------------

  function parseUrl(input, opts = {}) {
    const s = String(input == null ? '' : input).trim();
    if (!s) return fail(tx('sxFtEmpty'));
    let u;
    try {
      u = new URL(s, opts.baseUrl || undefined);
    } catch {
      return fail(tx('sxFtBadUrl'));
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return fail(tx('sxFtBadProtocol', u.protocol));
    return ok(u.href);
  }

  function X() {
    return global.IonScrape.Extractors;
  }

  function parseEmail(input) {
    const E = X();
    const raw = String(input == null ? '' : input);
    const n = E ? E.normalizeEmail(raw) : raw.trim().replace(/^mailto:/i, '').toLowerCase();
    const valid = E ? E.isValidEmail(n) : /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(n);
    return valid ? ok(n) : fail(tx('sxFtBadEmail'));
  }

  function parsePhone(input) {
    const E = X();
    if (!E) return fail(tx('sxFtNoPhoneModule'));
    const r = E.normalizePhone(String(input == null ? '' : input), { trusted: true });
    return r.valid ? ok(r.normalized) : fail(tx('sxFtBadPhone', r.reason));
  }

  // Mapowanie „wartość=etykieta” (jedna para na linię) albo tablica [{from,to}].
  function parseEnumMap(map) {
    if (Array.isArray(map)) {
      return map
        .filter((e) => e && typeof e === 'object')
        .map((e) => ({ from: String(e.from == null ? '' : e.from).slice(0, 200), to: String(e.to == null ? '' : e.to).slice(0, 200) }))
        .filter((e) => e.from);
    }
    return String(map || '')
      .split('\n')
      .map((line) => {
        const i = line.indexOf('=');
        if (i < 0) return null;
        return { from: line.slice(0, i).trim().slice(0, 200), to: line.slice(i + 1).trim().slice(0, 200) };
      })
      .filter((e) => e && e.from)
      .slice(0, 200);
  }

  function parseEnum(input, opts = {}) {
    const s = String(input == null ? '' : input).replace(/\s+/g, ' ').trim();
    const key = s.toLowerCase();
    for (const e of parseEnumMap(opts.map)) if (e.from.toLowerCase() === key) return ok(e.to);
    if (opts.unmatched === 'keep') return ok(s);
    return fail(tx('sxFtNotInEnum', s.slice(0, 40)));
  }

  function parseImage(input, opts = {}) {
    const s = String(input == null ? '' : input).trim();
    if (/^data:/i.test(s)) return fail(tx('sxFtDataImage'));
    if (/^blob:/i.test(s)) return fail(tx('sxFtBlobImage'));
    return parseUrl(s, opts);
  }

  // ---------------------------------------------------------------------------
  // Opcje typów (normalizacja/sanityzacja — także dla importu z pliku)
  // ---------------------------------------------------------------------------

  function normalizeTypeOptions(type, raw) {
    const o = raw && typeof raw === 'object' ? raw : {};
    const str = (v, max) => (typeof v === 'string' || typeof v === 'number' ? String(v).slice(0, max) : '');
    switch (type) {
      case 'number':
        return { locale: NUMBER_LOCALES.includes(o.locale) ? o.locale : 'auto', decimals: decimalsOpt(o.decimals) };
      case 'price':
        return {
          locale: NUMBER_LOCALES.includes(o.locale) ? o.locale : 'auto',
          currencyMode: CURRENCY_MODES.includes(o.currencyMode) ? o.currencyMode : 'column',
          defaultCurrency: /^[A-Za-z]{3}$/.test(o.defaultCurrency || '') ? o.defaultCurrency.toUpperCase() : '',
          decimals: decimalsOpt(o.decimals),
        };
      case 'percent':
        return { locale: NUMBER_LOCALES.includes(o.locale) ? o.locale : 'auto', asFraction: !!o.asFraction };
      case 'date':
        return { order: DATE_ORDERS.includes(o.order) ? o.order : 'dmy', relative: !!o.relative, timezone: normalizeTimezone(o.timezone) };
      case 'boolean':
        return { trueValues: str(o.trueValues, 500), falseValues: str(o.falseValues, 500) };
      case 'enum':
        return { map: parseEnumMap(o.map), unmatched: o.unmatched === 'keep' ? 'keep' : 'error' };
      default:
        return {};
    }
  }

  function decimalsOpt(v) {
    if (v === '' || v === null || v === undefined) return null;
    const n = parseInt(v, 10);
    return Number.isNaN(n) ? null : Math.min(10, Math.max(0, n));
  }

  function normalizeType(t) {
    return TYPES.includes(t) ? t : 'text';
  }

  // ---------------------------------------------------------------------------
  // Zastosowanie typu do wartości pola
  // ---------------------------------------------------------------------------

  // Zwraca { value, error, extras } — extras: dodatkowe kolumny (np. waluta).
  function applyType(value, field, ctx = {}) {
    const type = normalizeType(field && field.type);
    if (type === 'text') return { value, error: null, extras: null };
    const opts = { ...normalizeTypeOptions(type, field.typeOptions), baseUrl: ctx.baseUrl, now: ctx.now };
    const extras = {};
    const currencyCol = `${field.name}${CURRENCY_COLUMN_SUFFIX}`;
    if (type === 'price' && opts.currencyMode === 'column') extras[currencyCol] = '';
    if (isEmpty(value)) return { value: value == null ? value : '', error: null, extras: Object.keys(extras).length ? extras : null };
    let r;
    switch (type) {
      case 'number':
        r = parseNumber(value, opts);
        if (r.ok && opts.decimals !== null) r.value = round(r.value, opts.decimals);
        break;
      case 'price':
        r = parsePrice(value, opts);
        if (r.ok) {
          if (opts.decimals !== null) r.value = round(r.value, opts.decimals);
          if (opts.currencyMode === 'column') extras[currencyCol] = r.currency || '';
          else if (opts.currencyMode === 'suffix') r.value = r.currency ? `${r.value} ${r.currency}` : r.value;
        }
        break;
      case 'percent':
        r = parsePercent(value, opts);
        break;
      case 'date':
        r = parseDate(value, opts);
        break;
      case 'boolean':
        r = parseBoolean(value, opts);
        break;
      case 'url':
        r = parseUrl(value, opts);
        break;
      case 'email':
        r = parseEmail(value);
        break;
      case 'phone':
        r = parsePhone(value);
        break;
      case 'enum':
        r = parseEnum(value, opts);
        break;
      case 'image':
        r = parseImage(value, opts);
        break;
      default:
        r = ok(value);
    }
    const ex = Object.keys(extras).length ? extras : null;
    if (r.ok) return { value: r.value, error: null, extras: ex };
    const raw = field.onError === 'raw' && !(type === 'image' && /^data:/i.test(String(value)));
    return { value: raw ? String(value) : '', error: r.error, extras: ex };
  }

  // Pełna ścieżka: czyszczenie → typ. Wartości nie-tekstowe (np. liczba
  // z pola obliczanego) bez czyszczenia przechodzą do typu bez String().
  function processValue(raw, field, ctx = {}) {
    let v = raw;
    if (hasTransform(field && field.transform) && v != null) v = applyTransform(v, field.transform);
    return applyType(v, field || {}, ctx);
  }

  // Dopisuje błąd pola do kolumny __bledy wiersza (bez duplikatów).
  function addError(row, fieldName, message) {
    if (!row || !message) return;
    const entry = `${fieldName}: ${message}`;
    const prev = row[ERRORS_COLUMN] ? String(row[ERRORS_COLUMN]) : '';
    const parts = prev ? prev.split(ERROR_SEP) : [];
    if (parts.includes(entry)) return;
    parts.push(entry);
    row[ERRORS_COLUMN] = parts.join(ERROR_SEP).slice(0, MAX_ERRORS_LEN);
  }

  // Usuwa z __bledy wpisy dotyczące wskazanych pól.
  function clearErrors(row, fieldNames) {
    if (!row || !row[ERRORS_COLUMN]) return;
    const names = new Set(fieldNames || []);
    const left = String(row[ERRORS_COLUMN])
      .split(ERROR_SEP)
      .filter((p) => {
        const i = p.indexOf(': ');
        return !names.has(i >= 0 ? p.slice(0, i) : p);
      });
    if (left.length) row[ERRORS_COLUMN] = left.join(ERROR_SEP);
    else delete row[ERRORS_COLUMN];
  }

  // Łączy __bledy dwóch źródeł (np. wiersz listy + wynik podstrony).
  function mergeErrors(a, b) {
    const parts = [];
    for (const src of [a, b]) for (const p of String(src || '').split(ERROR_SEP)) if (p && !parts.includes(p)) parts.push(p);
    return parts.join(ERROR_SEP).slice(0, MAX_ERRORS_LEN);
  }

  // Bezpieczne scalenie wyniku podstrony z wierszem: __bledy są łączone,
  // a klucze niebezpieczne (__proto__ itd.) pomijane.
  function mergeDetailInto(row, detail) {
    for (const [k, v] of Object.entries(detail || {})) {
      if (FORBIDDEN_NAMES.includes(k)) continue;
      if (k === ERRORS_COLUMN) {
        const merged = mergeErrors(row[ERRORS_COLUMN], v);
        if (merged) row[ERRORS_COLUMN] = merged;
        continue;
      }
      row[k] = v;
    }
    return row;
  }

  // Ustawia wartość pola w wierszu wraz z kolumnami dodatkowymi i błędem.
  function setFieldValue(row, field, result) {
    if (!isSafeFieldName(field.name)) return;
    row[field.name] = result.value;
    if (result.extras) for (const [k, v] of Object.entries(result.extras)) if (isSafeFieldName(k)) row[k] = v;
    if (result.error) addError(row, field.name, result.error);
  }

  // ---------------------------------------------------------------------------
  // Metadane przepisu: typy kolumn (eksport) i sygnatura pól (diff)
  // ---------------------------------------------------------------------------

  function allFields(recipe) {
    const r = recipe || {};
    return [...(r.fields || []), ...((r.detail && r.detail.enabled && r.detail.fields) || [])];
  }

  // { kolumna: 'number'|'date'|'datetime'|'boolean'|… } — dla XLSX z typami.
  function columnTypes(recipe) {
    const out = {};
    for (const f of allFields(recipe)) {
      if (!f || !f.name) continue;
      const t = normalizeType(f.type);
      if (t === 'text') continue;
      if (t === 'price') {
        const o = normalizeTypeOptions('price', f.typeOptions);
        out[f.name] = o.currencyMode === 'suffix' ? 'text' : 'number';
        if (o.currencyMode === 'column') out[f.name + CURRENCY_COLUMN_SUFFIX] = 'text';
      } else if (t === 'date') out[f.name] = 'date';
      else if (NUMERIC_TYPES.includes(t)) out[f.name] = 'number';
      else out[f.name] = t;
    }
    // Pole obliczane z operacją arytmetyczną albo numerem wiersza/strony też jest liczbą.
    for (const f of (recipe && recipe.fields) || []) {
      if (f && f.kind === 'computed' && normalizeType(f.type) === 'text' && f.compute) {
        if (f.compute.op === 'math') out[f.name] = 'number';
        if (f.compute.op === 'context' && ['rowNumber', 'pageNumber'].includes(f.compute.what)) out[f.name] = 'number';
        if (f.compute.op === 'context' && ['now', 'today'].includes(f.compute.what)) out[f.name] = 'date';
      }
    }
    return out;
  }

  // Kanoniczny JSON (posortowane klucze) — sygnatura nie zależy od kolejności właściwości.
  function canonical(v) {
    if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
    if (v && typeof v === 'object') {
      return `{${Object.keys(v)
        .sort()
        .map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`)
        .join(',')}}`;
    }
    return JSON.stringify(v === undefined ? null : v);
  }

  // Sygnatura „jak liczone są wartości” — zmiana typu pola, jego opcji
  // albo definicji pola obliczanego zmienia sygnaturę, a diff traktuje
  // wtedy linię bazową jak nieaktualną (tak samo jak zmianę pól klucza).
  // Przepis bez typów i pól obliczanych ma sygnaturę '' — zgodną ze
  // starymi liniami bazowymi (sprzed v0.1.38).
  function signature(recipe) {
    const parts = [];
    for (const f of allFields(recipe)) {
      if (!f || !f.name) continue;
      const t = normalizeType(f.type);
      const computed = f.kind === 'computed';
      if (t === 'text' && !computed) continue;
      parts.push([f.name, t, t === 'text' ? {} : normalizeTypeOptions(t, f.typeOptions), f.onError === 'raw' ? 'raw' : 'empty', computed ? f.compute || {} : null]);
    }
    if (!parts.length) return '';
    parts.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    const s = canonical(parts);
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return 'v1:' + h.toString(36);
  }

  global.IonScrape.FieldTypes = {
    ERRORS_COLUMN,
    TYPES,
    NUMERIC_TYPES,
    ON_ERROR,
    NUMBER_LOCALES,
    DATE_ORDERS,
    CURRENCY_MODES,
    CURRENCY_COLUMN_SUFFIX,
    DEFAULT_TRUE,
    DEFAULT_FALSE,
    FORBIDDEN_NAMES,
    isEmpty,
    isSafeFieldName,
    sanitizeFieldName,
    applyTransform,
    hasTransform,
    parseNumber,
    parsePrice,
    detectCurrency,
    parsePercent,
    parseBoolean,
    parseDate,
    parseDateParts,
    formatDateParts,
    monthFromName,
    parseUrl,
    parseEmail,
    parsePhone,
    parseEnum,
    parseEnumMap,
    parseImage,
    normalizeType,
    normalizeTypeOptions,
    normalizeTimezone,
    applyType,
    processValue,
    addError,
    clearErrors,
    mergeErrors,
    mergeDetailInto,
    setFieldValue,
    columnTypes,
    signature,
    canonical,
    round,
  };
})(typeof window !== 'undefined' ? window : self);
