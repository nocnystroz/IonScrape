/*
 * IonScrape — generator skryptów: KOD WYJŚCIOWY w JavaScript (v0.1.41).
 *
 * Funkcje poniżej NIE są wywoływane przez wtyczkę w czasie pracy — ich
 * źródło (Function.prototype.toString) jest wklejane do wygenerowanego
 * skryptu (Playwright / Node fetch). Dzięki temu kod wyjściowy jest
 * prawdziwym, testowanym kodem (tests/codegen.test.js wykonuje go na DOM-ie
 * jsdom), a nie sklejanym tekstem. Każda funkcja musi być SAMOWYSTARCZALNA
 * (bez odwołań do zmiennych tego modułu) — w skrypcie wyjściowym są
 * zwykłymi deklaracjami najwyższego poziomu.
 *
 * Wartości z przepisu NIGDY nie są wklejane do tych funkcji — trafiają do
 * skryptu wyłącznie jako dane (obiekt CONFIG serializowany JSON-em).
 * Brak eval / new Function — także w kodzie wyjściowym.
 *
 * Język: komunikaty błędów typów („brak liczby”…) trafiają do kolumny danych
 * __bledy, a „Kolumna N” to nazwa kolumny danych — zostają po polsku (dane,
 * nie UI; funkcje są testowane bezpośrednio, bez tabeli ION_MSG). Komentarze
 * to komentarze kodu (po polsku). Komunikaty konsoli skryptu: ionMsg/ION_MSG
 * (shared/codegen/codegen.js).
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};
  global.IonScrape.Codegen = global.IonScrape.Codegen || {};

  // ===================== Funkcja uruchamiana W STRONIE =====================
  // Playwright: frame.evaluate(ionPage, { action, cfg }). Akcje:
  //   'extract'     → { rows: [{ pole: wartość surowa }], count }
  //   'nextHref'    → absolutny adres linku „Następna” albo null
  //   'nextElement' → element „Następna” (evaluateHandle) albo null
  //   'table'       → { rows } z tabeli HTML (uproszczenie: bez rowspan)
  //   'scroll'      → przewinięcie na dół (infinite scroll), zwraca wysokość
  function ionPage(req) {
    const cfg = req.cfg;
    const SPLIT = /\s*>>>\s*/;
    // Selektor CSS (także łańcuch przez shadow DOM: "host >>> .item") albo XPath.
    function queryAll(sel, root) {
      if (!sel || !sel.value) return [];
      if (sel.type === 'xpath') {
        const out = [];
        const r = document.evaluate(sel.value, root, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
        for (let i = 0; i < r.snapshotLength; i++) out.push(r.snapshotItem(i));
        return out;
      }
      const parts = String(sel.value).split(SPLIT).filter(Boolean);
      let ctx = [root];
      for (let i = 0; i < parts.length; i++) {
        const found = [];
        for (const c of ctx) {
          const hits = parts[i] === ':scope' ? (c.nodeType === 1 ? [c] : []) : [...c.querySelectorAll(parts[i])];
          for (const el of hits) if (!found.includes(el)) found.push(el);
        }
        if (i === parts.length - 1) return found;
        ctx = found.map((el) => el.shadowRoot).filter(Boolean);
        if (!ctx.length) return [];
      }
      return [];
    }
    function queryOne(sel, root) {
      if (!sel || !sel.value || sel.value === ':scope') return root;
      return queryAll(sel, root)[0] || null;
    }
    const URL_ATTRS = { href: 'href', src: 'src', action: 'action', poster: 'poster' };
    function valueOf(el, attribute) {
      if (!el) return null;
      if (!attribute || attribute === 'text') return el.textContent.trim();
      if (attribute === 'html') return el.innerHTML;
      const attr = attribute === 'image' ? 'src' : attribute;
      // Adresy względne → absolutne (właściwość DOM rozwiązuje je względem <base>/strony).
      if (URL_ATTRS[attr] && el.hasAttribute(attr) && typeof el[URL_ATTRS[attr]] === 'string' && el[URL_ATTRS[attr]]) return el[URL_ATTRS[attr]];
      if (attr === 'src' && !el.hasAttribute('src')) {
        const lazy = el.getAttribute('data-src') || el.getAttribute('data-lazy-src') || el.getAttribute('data-original');
        if (lazy) return new URL(lazy, document.baseURI).href;
      }
      const raw = el.getAttribute(attr);
      return raw;
    }
    function norm(s) {
      return String(s || '').replace(/\s+/g, ' ').trim();
    }
    // „Tekst po etykiecie” — UPROSZCZONA wersja silnika IonScrape: najgłębszy
    // element zaczynający się od etykiety; reszta jego tekstu albo następny brat.
    function afterLabel(scope, label) {
      const l = norm(label).replace(/[\s:：]+$/, '').toLowerCase();
      if (!scope || !l) return null;
      let best = null;
      for (const el of [scope, ...scope.querySelectorAll('*')]) {
        if (best && !best.contains(el)) break;
        if (norm(el.textContent).toLowerCase().startsWith(l)) best = el;
      }
      if (!best) return null;
      const rest = norm(best.textContent).slice(l.length).replace(/^[\s:：\-–—]+/, '');
      if (rest) return { text: rest };
      // Tekst zaraz za elementem etykiety („<b>Cena:</b> 12 zł”), potem element-brat.
      let after = '';
      for (let n = best.nextSibling; n; n = n.nextSibling) {
        if (n.nodeType === 3) {
          after += n.textContent;
          continue;
        }
        if (n.nodeType !== 1) continue;
        if (n.tagName === 'BR' || norm(after)) break;
        return { el: n };
      }
      after = norm(after).replace(/^[:：\-–—]\s*/, '');
      if (after) return { text: after };
      return best.nextElementSibling ? { el: best.nextElementSibling } : null;
    }
    function sibling(el, offset) {
      let cur = el;
      for (let i = 0; i < Math.abs(offset || 1) && cur; i++) cur = offset < 0 ? cur.previousElementSibling : cur.nextElementSibling;
      return cur || null;
    }
    function fieldValue(item, f) {
      if (f.unsupported) return null;
      let el;
      if (f.relative && f.relative.mode === 'afterLabel') {
        const hit = afterLabel(queryOne(f.sel, item), f.relative.label);
        if (!hit) return null;
        if (hit.text !== undefined) return hit.text;
        el = hit.el;
      } else {
        el = queryOne(f.sel, item);
        if (el && f.relative && f.relative.mode === 'nextSibling') el = sibling(el, f.relative.offset);
      }
      return valueOf(el, f.attribute);
    }
    function isDisabled(el) {
      return !el || el.disabled || el.getAttribute('aria-disabled') === 'true' || /\bdisabled\b/.test(el.className || '');
    }
    if (req.action === 'extract') {
      const items = queryAll(cfg.list, document);
      return { count: items.length, rows: items.map((item) => Object.fromEntries(cfg.fields.map((f) => [f.name, fieldValue(item, f)]))) };
    }
    if (req.action === 'nextHref' || req.action === 'nextElement') {
      const el = queryOne(cfg.pagination.next, document);
      if (!el || el === document || isDisabled(el)) return null;
      if (req.action === 'nextElement') return el;
      const a = el.closest('a[href]') || el.querySelector('a[href]') || el;
      return a.href ? String(a.href) : null;
    }
    if (req.action === 'table') {
      const table = queryOne(cfg.table, document);
      if (!table || !table.rows) return { rows: [] };
      const trs = [...table.rows].filter((tr) => !cfg.tableSkipHidden || (!tr.hidden && getComputedStyle(tr).display !== 'none'));
      const cells = (tr) => [...tr.cells].map((c) => norm(c.textContent));
      let header = [];
      let body = trs;
      const hasTh = trs.length && [...trs[0].cells].every((c) => c.tagName === 'TH');
      if (cfg.tableHeader === 'first' || (cfg.tableHeader === 'auto' && hasTh)) {
        header = cells(trs[0]);
        body = trs.slice(1);
      }
      return {
        rows: body.map((tr) => {
          const vals = cells(tr);
          const row = {};
          vals.forEach((v, i) => {
            row[header[i] || 'Kolumna ' + (i + 1)] = v;
          });
          return row;
        }),
      };
    }
    if (req.action === 'scroll') {
      window.scrollTo(0, document.documentElement.scrollHeight);
      return document.documentElement.scrollHeight;
    }
    return null;
  }

  // ===================== Funkcje pomocnicze (Node.js) =====================

  function ionSleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  // Liczba z tekstu (PL/EN/auto) — UPROSZCZONA wersja normalizacji IonScrape.
  function ionParseNumber(input, locale) {
    if (typeof input === 'number') return Number.isFinite(input) ? { ok: true, value: input } : { ok: false, error: 'liczba nieskończona' };
    const s = String(input == null ? '' : input).replace(/[\u00a0\u202f\u2009\u2007]/g, ' ').trim();
    const m = /[-\u2212]?\s*\d[\d .,']*/.exec(s);
    if (!m) return { ok: false, error: 'brak liczby' };
    let t = m[0].replace(/[\s']/g, '');
    const negative = /^[-\u2212]/.test(t);
    t = t.replace(/^[-\u2212]/, '').replace(/[.,]+$/, '');
    const dots = (t.match(/\./g) || []).length;
    const commas = (t.match(/,/g) || []).length;
    let dec = null;
    if (dots && commas) dec = t.lastIndexOf('.') > t.lastIndexOf(',') ? '.' : ',';
    else if (dots || commas) {
      const sep = dots ? '.' : ',';
      const count = dots || commas;
      const forced = locale === 'pl' ? ',' : locale === 'en' ? '.' : null;
      if (forced) dec = sep === forced ? sep : count === 1 && !/^\d{1,3}[.,]\d{3}$/.test(t) ? sep : null;
      else if (count === 1) {
        const parts = t.split(sep);
        dec = parts[1].length === 3 && parts[0] !== '0' && parts[0] !== '' ? null : sep;
      }
    }
    let n = t;
    if (dec) {
      const i = t.lastIndexOf(dec);
      n = t.slice(0, i).replace(/[.,]/g, '') + '.' + t.slice(i + 1);
    } else n = t.replace(/[.,]/g, '');
    const v = Number(n);
    if (!n || !Number.isFinite(v)) return { ok: false, error: 'niepoprawny format liczby' };
    return { ok: true, value: negative ? -v : v };
  }

  function ionRound(v, decimals) {
    if (decimals === null || decimals === undefined) return v;
    const f = 10 ** decimals;
    return Math.round(v * f) / f;
  }

  function ionCurrency(s) {
    const map = [[/zł|pln/i, 'PLN'], [/€|eur/i, 'EUR'], [/\$|usd/i, 'USD'], [/£|gbp/i, 'GBP'], [/chf/i, 'CHF'], [/kč|czk/i, 'CZK']];
    for (const [re, code] of map) if (re.test(s)) return code;
    return '';
  }

  // Daty liczbowe (dmy/mdy/ymd) i ISO → „RRRR-MM-DD” (z czasem: „RRRR-MM-DDTGG:MM:SS”).
  function ionParseDate(input, order) {
    const s = String(input == null ? '' : input).trim();
    const pad = (n, w) => String(n).padStart(w || 2, '0');
    let y;
    let mo;
    let d;
    let m = /(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
    if (m) [y, mo, d] = [m[1], m[2], m[3]].map(Number);
    else if ((m = /(\d{1,4})[./-](\d{1,2})[./-](\d{1,4})/.exec(s))) {
      const [a, b, c] = [m[1], m[2], m[3]].map(Number);
      if (order === 'ymd' || m[1].length === 4) [y, mo, d] = [a, b, c];
      else if (order === 'mdy') [mo, d, y] = [a, b, c];
      else [d, mo, y] = [a, b, c];
      if (y < 100) y += 2000;
    } else return { ok: false, error: 'nierozpoznana data (nazwy miesięcy i daty względne odtwórz ręcznie)' };
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return { ok: false, error: 'niepoprawna data' };
    const t = /(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(s.slice(m.index + m[0].length));
    const date = pad(y, 4) + '-' + pad(mo) + '-' + pad(d);
    return { ok: true, value: t ? date + 'T' + pad(t[1]) + ':' + t[2] + ':' + pad(t[3] || 0) : date };
  }

  // Czyszczenie: usuń HTML → znajdź/zamień → przytnij (kolejność jak w IonScrape).
  function ionTransform(value, tr) {
    if (value === null || value === undefined || !tr) return value;
    let v = String(value);
    if (tr.stripHtml) v = v.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
    if (tr.findReplace && tr.findReplace.find) {
      const fr = tr.findReplace;
      try {
        v = fr.isRegex ? v.replace(new RegExp(fr.find, 'g'), fr.replace || '') : v.split(fr.find).join(fr.replace || '');
      } catch {
        /* niepoprawne wyrażenie — wartość bez zmian */
      }
    }
    if (tr.trim) v = v.trim();
    return v;
  }

  // Typ pola → { value, error, extra }. Typy bez wiernego odpowiednika zostają tekstem.
  function ionApplyType(value, f) {
    const o = f.typeOptions || {};
    if (value === null || value === undefined || String(value).trim() === '' || !f.type || f.type === 'text') return { value: value === null || value === undefined ? '' : value, error: null };
    const s = String(value);
    if (f.type === 'number' || f.type === 'price' || f.type === 'percent') {
      const n = ionParseNumber(f.type === 'price' ? s.replace(/zł|pln|eur|usd|gbp|chf|czk|[€$£]/gi, ' ') : s, o.locale);
      if (!n.ok) return { value: '', error: n.error };
      let v = n.value;
      if (f.type === 'percent' && o.asFraction) v = v / 100;
      v = ionRound(v, o.decimals);
      if (f.type === 'price') {
        const cur = ionCurrency(s) || o.defaultCurrency || '';
        if (o.currencyMode === 'column') return { value: v, error: null, extra: { [f.name + '_waluta']: cur } };
        if (o.currencyMode === 'suffix') return { value: cur ? v + ' ' + cur : v, error: null };
      }
      return { value: v, error: null };
    }
    if (f.type === 'date') {
      const d = ionParseDate(s, o.order);
      return d.ok ? { value: d.value, error: null } : { value: '', error: d.error };
    }
    if (f.type === 'boolean') {
      const key = s.trim().toLowerCase();
      const list = (x, def) => (x ? String(x).split(',').map((v) => v.trim().toLowerCase()).filter(Boolean) : def);
      if (list(o.trueValues, ['tak', 'true', '1', 'yes', 'prawda', 'dostępny', 'in stock']).includes(key)) return { value: true, error: null };
      if (list(o.falseValues, ['nie', 'false', '0', 'no', 'fałsz', 'brak', 'niedostępny', 'out of stock']).includes(key)) return { value: false, error: null };
      return { value: '', error: 'nie rozpoznano wartości tak/nie' };
    }
    if (f.type === 'enum') {
      const hit = (o.map || []).find((e) => String(e.from).toLowerCase() === s.trim().toLowerCase());
      if (hit) return { value: hit.to, error: null };
      return o.unmatched === 'keep' ? { value: s.trim(), error: null } : { value: '', error: 'wartość spoza listy' };
    }
    if (f.type === 'email') return { value: s.replace(/^mailto:/i, '').split('?')[0].trim().toLowerCase(), error: null };
    if (f.type === 'phone') return { value: s.replace(/^tel:/i, '').replace(/[^\d+]/g, ''), error: null };
    return { value: s, error: null }; // url / image: adres jest już absolutny (strona)
  }

  // Pola obliczane (te same operacje co w IonScrape, bez eval).
  function ionCompute(row, c, ctx) {
    const get = (n) => (Object.prototype.hasOwnProperty.call(row, n) && row[n] !== null && row[n] !== undefined ? row[n] : '');
    const text = (v) => (v === null || v === undefined || typeof v === 'object' ? '' : String(v));
    const num = (x) => {
      if (Object.prototype.hasOwnProperty.call(row, x)) return typeof row[x] === 'number' ? row[x] : ionParseNumber(row[x]).value;
      return /^-?\d+([.,]\d+)?$/.test(String(x).trim()) ? Number(String(x).replace(',', '.')) : undefined;
    };
    switch (c.op) {
      case 'template':
        return String(c.template || '').replace(/\{([^{}]{1,100})\}/g, (m, n) => text(get(n.trim()))).replace(/[ \t]{2,}/g, ' ').trim();
      case 'join': {
        const vals = (c.fields || []).map((n) => text(get(n)));
        return (c.skipEmpty !== false ? vals.filter((v) => v.trim() !== '') : vals).join(c.separator == null ? ' ' : c.separator);
      }
      case 'coalesce':
        for (const n of c.fields || []) if (text(get(n)).trim() !== '') return get(n);
        return '';
      case 'copy':
        return get(c.source);
      case 'const':
        return c.value;
      case 'case': {
        const s = text(get(c.source));
        if (c.mode === 'upper') return s.toUpperCase();
        if (c.mode === 'title') return s.toLowerCase().replace(/(^|[\s\-/(])(\p{L})/gu, (m, p, ch) => p + ch.toUpperCase());
        if (c.mode === 'sentence') return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
        return s.toLowerCase();
      }
      case 'substring': {
        const s = text(get(c.source));
        const start = c.start < 0 ? Math.max(0, s.length + c.start) : c.start || 0;
        return c.length === null || c.length === undefined ? s.slice(start) : s.slice(start, start + c.length);
      }
      case 'math': {
        const a = num(c.a);
        const b = c.operator === 'round' ? 0 : num(c.b);
        if (typeof a !== 'number' || typeof b !== 'number' || Number.isNaN(a) || Number.isNaN(b)) return '';
        const r = c.operator === '+' ? a + b : c.operator === '-' ? a - b : c.operator === '*' ? a * b : c.operator === '/' ? (b === 0 ? NaN : a / b) : a;
        if (!Number.isFinite(r)) return '';
        const d = c.decimals !== null && c.decimals !== undefined ? c.decimals : c.operator === 'round' ? 0 : 10;
        return Math.round(r * 10 ** d) / 10 ** d;
      }
      case 'regex': {
        try {
          const m = new RegExp(c.pattern, c.ignoreCase ? 'i' : '').exec(text(get(c.source)).slice(0, 10000));
          return m ? (m[c.group] !== undefined ? m[c.group] : m.length > 1 ? '' : m[0]) || '' : '';
        } catch {
          return '';
        }
      }
      case 'context': {
        const iso = new Date(ctx.now).toISOString().slice(0, 19);
        return { now: iso, today: iso.slice(0, 10), pageUrl: ctx.pageUrl, sourceUrl: ctx.sourceUrl || ctx.pageUrl, rowNumber: ctx.rowNumber, pageNumber: ctx.pageNumber }[c.what] ?? '';
      }
      default:
        return '';
    }
  }

  // Surowy wiersz ze strony → wiersz z typami, polami obliczanymi i kolumną __bledy.
  function ionNormalizeRow(raw, config, ctx) {
    const row = {};
    const errors = [];
    for (const f of config.fields) {
      const r = ionApplyType(ionTransform(raw[f.name], f.transform), f);
      row[f.name] = r.error && f.onError === 'raw' ? ionTransform(raw[f.name], f.transform) : r.value;
      if (r.extra) Object.assign(row, r.extra);
      if (r.error) errors.push(f.name + ': ' + r.error);
    }
    for (const f of config.computed) {
      const r = ionApplyType(ionCompute(row, f.compute, ctx), f);
      row[f.name] = r.value;
      if (r.error) errors.push(f.name + ': ' + r.error);
    }
    if (errors.length) row.__bledy = errors.join(' | ');
    return row;
  }

  // Klucz deduplikacji: wybrane pola albo cały wiersz (bez kolumn technicznych __*).
  function ionRowKey(row, keyFields) {
    const keys = keyFields && keyFields.length ? keyFields : Object.keys(row).filter((k) => !k.startsWith('__'));
    return JSON.stringify(keys.map((k) => (row[k] === undefined ? null : row[k])));
  }

  function ionColumns(rows) {
    const cols = [];
    for (const r of rows) for (const k of Object.keys(r)) if (!cols.includes(k)) cols.push(k);
    return cols;
  }

  // CSV (RFC 4180, BOM dla Excela).
  function ionToCsv(rows, columns) {
    const cell = (v) => {
      const s = v === null || v === undefined ? '' : String(v);
      return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    return '\ufeff' + [columns.map(cell).join(','), ...rows.map((r) => columns.map((c) => cell(r[c])).join(','))].join('\r\n');
  }

  // Ścieżka w JSON w zapisie IonScrape („items[]”, „offers[0].price”, „tags[]”, „$”).
  // UPROSZCZENIE: bez typów Schema.org („Product.name”) i bez cudzysłowów w kluczach.
  function ionGetPath(obj, path) {
    const p = String(path || '').trim().replace(/^\$\.?/, '');
    if (!p || p === '[]') return obj;
    let cur = [obj];
    let many = false;
    for (const seg of p.split('.')) {
      const m = /^([^[\]]*)((\[\d*\])*)$/.exec(seg);
      if (!m) return undefined;
      const next = [];
      for (const c of cur) {
        let v = m[1] ? (c && typeof c === 'object' && Object.prototype.hasOwnProperty.call(c, m[1]) ? c[m[1]] : undefined) : c;
        let vs = [v];
        for (const idx of m[2].match(/\[\d*\]/g) || []) {
          const out = [];
          for (const x of vs) {
            if (!Array.isArray(x)) continue;
            if (idx === '[]') {
              many = true;
              out.push(...x);
            } else out.push(x[Number(idx.slice(1, -1))]);
          }
          vs = out;
        }
        next.push(...vs);
      }
      cur = next;
    }
    return many ? cur.filter((x) => x !== undefined) : cur[0];
  }

  // Tablica rekordów z odpowiedzi: jawna ścieżka albo korzeń/pierwsza tablica obiektów.
  function ionRecords(json, recordsPath) {
    if (recordsPath) {
      const r = ionGetPath(json, recordsPath);
      return Array.isArray(r) ? r : r === undefined ? [] : [r];
    }
    if (Array.isArray(json)) return json;
    if (json && typeof json === 'object') {
      for (const v of Object.values(json)) if (Array.isArray(v) && v.length && typeof v[0] === 'object') return v;
    }
    return [];
  }

  // Wartość pola rekordu: tablica → „ | ”, obiekt → JSON.
  function ionRecordValue(rec, path) {
    const v = ionGetPath(rec, path);
    if (Array.isArray(v)) return v.map((x) => (x && typeof x === 'object' ? JSON.stringify(x) : String(x))).join(' | ');
    if (v && typeof v === 'object') return JSON.stringify(v);
    return v === undefined ? null : v;
  }

  // Adres strony endpointu: {n} / {offset} / {cursor}.
  function ionEndpointUrl(ep, pageIndex, cursor) {
    const n = ep.paging.from + pageIndex * ep.paging.step;
    return ep.url
      .split('{n}').join(String(n))
      .split('{offset}').join(String(n))
      .split('{cursor}').join(cursor == null ? '' : encodeURIComponent(String(cursor)));
  }

  global.IonScrape.Codegen.JsRuntime = {
    page: ionPage,
    helpers: [ionSleep, ionParseNumber, ionRound, ionCurrency, ionParseDate, ionTransform, ionApplyType, ionCompute, ionNormalizeRow, ionRowKey, ionColumns, ionToCsv],
    endpointHelpers: [ionGetPath, ionRecords, ionRecordValue, ionEndpointUrl],
    fns: { ionPage, ionSleep, ionParseNumber, ionRound, ionCurrency, ionParseDate, ionTransform, ionApplyType, ionCompute, ionNormalizeRow, ionRowKey, ionColumns, ionToCsv, ionGetPath, ionRecords, ionRecordValue, ionEndpointUrl },
  };
})(typeof window !== 'undefined' ? window : self);
