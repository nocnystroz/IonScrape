/*
 * IonScrape — „Ekstraktory jednym kliknięciem” i „tryb tabeli”: CZYSTA
 * logika bez DOM (wzorce, walidacja, normalizacja, deduplikacja, srcset,
 * rozwijanie colspan/rowspan do siatki, nagłówki). Część DOM-owa (zbieranie
 * tekstu, linków, obrazów, tabel z dokumentu/ramki/shadow DOM) mieszka
 * w content/quickExtract.js i woła te funkcje.
 *
 * Ładowany w content scripcie (wstrzykiwany jak reszta silnika) — dlatego
 * klasyczny skrypt dopisujący się do IonScrape. Bez DOM, więc da się go
 * dokładnie przetestować na samych napisach.
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};
  // Napisy UI (shared/strings.js; leniwie — moduł bywa ładowany bez niego w testach).
  const tr = (k, ...a) => (global.IonScrape && global.IonScrape.t ? global.IonScrape.t(k, ...a) : k);

  // ---------------------------------------------------------------------------
  // Tekst
  // ---------------------------------------------------------------------------

  // Trim + zwinięcie białych znaków (także twardej spacji) do jednej spacji.
  function cleanText(value) {
    return String(value == null ? '' : value)
      .replace(/[\s\u00a0\u200b]+/g, ' ')
      .trim();
  }

  // Fragment tekstu wokół trafienia (kolumna „Kontekst”).
  function contextAround(text, index, length, radius = 40) {
    const s = String(text || '');
    const from = Math.max(0, index - radius);
    const to = Math.min(s.length, index + length + radius);
    return cleanText((from > 0 ? '…' : '') + s.slice(from, to) + (to < s.length ? '…' : ''));
  }

  // ---------------------------------------------------------------------------
  // E-maile
  // ---------------------------------------------------------------------------

  // Końcówki, które w tekście stron wyglądają jak domena, a są nazwą pliku
  // (np. logo@2x.png, ikona@3x.webp, bundle@1.2.js). To NIE są domeny
  // najwyższego poziomu, więc odrzucenie ich nie zgubi prawdziwego adresu.
  // Celowo bez .zip/.mov (to prawdziwe TLD).
  const FILE_EXTENSIONS = new Set(
    'png jpg jpeg gif webp svg bmp ico avif tif tiff heic css js mjs cjs ts map json xml html htm php asp aspx jsp txt pdf gz tgz rar 7z mp3 mp4 m4a wav ogg webm woff woff2 ttf otf eot exe dll'.split(' ')
  );

  // Kandydat na adres: część lokalna, @, domena z TLD literowym.
  const EMAIL_RE = /[a-z0-9](?:[a-z0-9._%+-]*[a-z0-9_%+-])?@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,24}(?![a-z0-9-])/gi;

  function isValidEmail(address) {
    const a = String(address || '');
    const at = a.lastIndexOf('@');
    if (at <= 0 || at !== a.indexOf('@')) return false;
    const local = a.slice(0, at);
    const domain = a.slice(at + 1);
    if (local.length > 64 || domain.length > 253 || a.length > 254) return false;
    if (!/^[a-z0-9._%+-]+$/i.test(local)) return false;
    if (local.startsWith('.') || local.endsWith('.') || local.includes('..')) return false;
    const labels = domain.split('.');
    if (labels.length < 2) return false;
    for (const l of labels) {
      if (!l || l.length > 63 || !/^[a-z0-9-]+$/i.test(l) || l.startsWith('-') || l.endsWith('-')) return false;
    }
    const tld = labels[labels.length - 1].toLowerCase();
    if (!/^[a-z]{2,24}$/.test(tld)) return false;
    if (FILE_EXTENSIONS.has(tld)) return false;
    // „@2x.”, „@3x.” — znacznik rozdzielczości grafiki (retina), nie domena.
    if (/^\d+(\.\d+)?x$/i.test(labels[0])) return false;
    return true;
  }

  // Normalizacja: bez „mailto:”, bez parametrów (?subject=…), zdekodowane
  // %XX, małe litery, bez otaczających znaków interpunkcyjnych.
  function normalizeEmail(raw) {
    const strip = (v) => v.trim().replace(/^[<("'[\s]+|[>)"'\].,;:\s]+$/g, '');
    let s = strip(String(raw || ''));
    s = s.replace(/^mailto:/i, '');
    const q = s.indexOf('?');
    if (q >= 0) s = s.slice(0, q);
    try {
      s = decodeURIComponent(s);
    } catch {
      /* zostaw */
    }
    return strip(s).toLowerCase();
  }

  // Adresy z linku mailto: (także kilka adresatów po przecinku oraz to/cc/bcc
  // z części zapytania). Zwraca znormalizowane, POPRAWNE adresy.
  function emailsFromMailto(href) {
    const s = String(href || '').trim();
    if (!/^mailto:/i.test(s)) return [];
    const body = s.slice(7);
    const qi = body.indexOf('?');
    const path = qi >= 0 ? body.slice(0, qi) : body;
    const query = qi >= 0 ? body.slice(qi + 1) : '';
    const parts = path.split(/[,;]/);
    for (const pair of query.split('&')) {
      const [k, v] = pair.split('=');
      if (/^(to|cc|bcc)$/i.test(k || '') && v) parts.push(...v.split(/[,;]|%2C/i));
    }
    const out = [];
    for (const p of parts) {
      const e = normalizeEmail(p);
      if (e && isValidEmail(e) && !out.includes(e)) out.push(e);
    }
    return out;
  }

  // Cloudflare „email protection”: data-cfemail="<hex>" — pierwszy bajt to
  // klucz, każdy kolejny XOR klucz = znak adresu. Dekodowanie w 100% lokalne.
  function decodeCfEmail(hex) {
    const h = String(hex || '').trim();
    if (!/^[0-9a-f]+$/i.test(h) || h.length < 4 || h.length % 2) return null;
    const key = parseInt(h.slice(0, 2), 16);
    let out = '';
    for (let i = 2; i < h.length; i += 2) out += String.fromCharCode(parseInt(h.slice(i, i + 2), 16) ^ key);
    try {
      out = decodeURIComponent(escape(out)); // UTF-8 jak w skrypcie Cloudflare
    } catch {
      /* zostaw surowe */
    }
    const e = normalizeEmail(out);
    return isValidEmail(e) ? e : null;
  }

  // Proste, BEZPIECZNE obfuskacje — tylko w nawiasach ([at], (at), {at},
  // [małpa], [dot], (kropka)) oraz „ @ ” otoczone spacjami. Gołe słowa
  // „at”/„dot” celowo NIE są zamieniane (zbyt wiele fałszywych trafień
  // w zwykłym tekście). Domyślnie wyłączone (przełącznik w panelu).
  function deobfuscate(text) {
    return String(text || '')
      .replace(/\s*[[({]\s*(?:at|małpa|malpa)\s*[\])}]\s*/gi, '@')
      .replace(/\s*[[({]\s*(?:dot|kropka)\s*[\])}]\s*/gi, '.')
      .replace(/([a-z0-9])\s+@\s+([a-z0-9])/gi, '$1@$2');
  }

  // Szuka adresów w tekście. Zwraca [{ email, raw, index, kind }] —
  // kind: 'tekst' albo 'obfuskacja' (adres widoczny dopiero po odkodowaniu).
  // `rejected` (opcjonalna tablica) dostaje odrzucone kandydatury.
  function findEmailsInText(text, { obfuscated = false, rejected = null } = {}) {
    const src = String(text || '');
    const out = [];
    const seenIdx = new Set();
    const scan = (s, kind) => {
      EMAIL_RE.lastIndex = 0;
      let m;
      while ((m = EMAIL_RE.exec(s))) {
        const email = normalizeEmail(m[0]);
        if (!isValidEmail(email)) {
          if (rejected) rejected.push(m[0]);
          continue;
        }
        if (kind === 'obfuskacja' && out.some((o) => o.email === email)) continue;
        const key = `${kind}|${m.index}`;
        if (seenIdx.has(key)) continue;
        seenIdx.add(key);
        out.push({ email, raw: m[0], index: m.index, kind, context: contextAround(s, m.index, m[0].length) });
      }
    };
    scan(src, 'tekst');
    if (obfuscated) {
      const decoded = deobfuscate(src);
      if (decoded !== src) {
        const plain = new Set(out.map((o) => o.email));
        const before = out.length;
        scan(decoded, 'obfuskacja');
        // Zostaw tylko adresy, których nie było w zwykłym tekście.
        for (let i = out.length - 1; i >= before; i--) if (plain.has(out[i].email)) out.splice(i, 1);
      }
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // Telefony
  // ---------------------------------------------------------------------------

  // Kandydat: opcjonalny „+”/„00”, cyfry z separatorami (spacja, twarda
  // spacja, -, ., /, nawiasy). Bez nowej linii — numer nie przechodzi przez
  // granicę bloku.
  const PHONE_RE = /(?:\+|\b00)?\(?\d[\d \t\u00a0().\/-]{5,80}\d/g;

  // Słowa tuż PRZED liczbą, które oznaczają, że to nie telefon.
  const NOT_PHONE_BEFORE = /(?<!\p{L})(?:nip|regon|krs|pesel|bdo|vat|iban|swift|bic|konto|konta|rachunk\w*|nr\s+rach\w*|faktur\w*|zamówieni\w*|zamowieni\w*|zamówienie|order|sku|ean|isbn|issn|gtin|kod|id|ref|nr\s+ref\w*|numer\s+(?:katalogowy|seryjny|zamówienia|zamowienia))\s*[:#.]?\s*(?:nr\.?\s*)?$/iu;
  // Słowa przed liczbą, które ją uwiarygadniają jako telefon.
  const PHONE_BEFORE = /(?<!\p{L})(?:tel|tel\.|telefon\w*|phone|mobile|kom\.?|komórk\w*|komork\w*|gsm|fax|faks|infolinia|hotline|whatsapp|sms|zadzwoń|zadzwon|call|☎|📞|📱)\s*[:.]?\s*(?:\+?\s*)?$/iu;
  // Jednostki/waluty tuż PO liczbie — to kwota albo miara, nie telefon.
  const NOT_PHONE_AFTER = /^\s*(?:zł|zl\b|pln|eur|€|\$|usd|gbp|chf|%|km|kg|g\b|mm|cm|m2|m²|m\b|szt|sztuk|osób|osob|lat\b|r\.|rok|godz|min\b|mb\b|gb\b|tb\b|kb\b)/i;

  const DATE_RE = /^(?:\d{1,2}[./-]\d{1,2}[./-](?:\d{4}|\d{2})|\d{4}[./-]\d{1,2}[./-]\d{1,2})$/;
  const TIME_RANGE_RE = /^\d{1,2}[.:]\d{2}\s*[-–]\s*\d{1,2}[.:]\d{2}$/;
  const POSTAL_RE = /^\d{2}-\d{3}$/;
  const NIP_FMT_RE = /^\d{3}-\d{3}-\d{2}-\d{2}$|^\d{3}-\d{2}-\d{2}-\d{3}$/;

  function digitsOf(s) {
    return String(s || '').replace(/\D/g, '');
  }

  // „000000000”, „111111” albo pełny ciąg „123456789” — wypełniacze, nie numery.
  function boringDigits(d) {
    if (d.length >= 6 && /^(\d)\1+$/.test(d)) return true;
    return d.length >= 9 && ('0123456789'.includes(d) || '9876543210'.includes(d));
  }

  // Normalizacja do postaci porównywalnej (E.164 bez spacji, np.
  // +48123456789). Zwraca { valid, normalized, digits, country, reason }.
  //   trusted: true — numer z linku tel: (autor strony SAM oznaczył go jako
  //            telefon), więc walidacja jest łagodniejsza (3–15 cyfr);
  //   context: true — tuż przed liczbą stoi „tel.”, „telefon”, „fax”…
  function normalizePhone(raw, { trusted = false, context = false } = {}) {
    let s = String(raw || '').trim();
    s = s.replace(/^tel:/i, '').replace(/^callto:/i, '');
    try {
      s = decodeURIComponent(s);
    } catch {
      /* zostaw */
    }
    // Numer wewnętrzny / pauzy z tel: — poza porównywalną częścią.
    s = s.replace(/(?:;ext=|;isub=|[pw,;]|\s*(?:wew\.?|ext\.?|x)\s*\d+$).*$/i, '');
    const plus = /^\s*\+/.test(s);
    let d = digitsOf(s);
    let international = plus;
    if (!plus && /^\s*00/.test(s) && d.length > 10) {
      d = d.slice(2);
      international = true;
    }
    const fail = (reason) => ({ valid: false, normalized: '', digits: d, country: '', reason });
    if (!d) return fail(tr('cxPhNoDigits'));
    if (boringDigits(d)) return fail(tr('cxPhRepeated'));

    if (international) {
      if (d.startsWith('48')) {
        if (d.length !== 11) return fail(tr('cxPhPl9'));
        return { valid: true, normalized: '+' + d, digits: d, country: 'PL', reason: '' };
      }
      if (d.length < 8 || d.length > 15) return fail(tr('cxPhIntlLen'));
      return { valid: true, normalized: '+' + d, digits: d, country: '', reason: '' };
    }
    // Bez prefiksu: polski numer 9-cyfrowy (komórkowy albo stacjonarny
    // z numerem kierunkowym), dawny zapis z „0” przed kierunkowym,
    // albo „48” bez plusa.
    if (d.length === 9 && d[0] !== '0') return { valid: true, normalized: '+48' + d, digits: d, country: 'PL', reason: '' };
    if (d.length === 10 && d[0] === '0' && d[1] !== '0') return { valid: true, normalized: '+48' + d.slice(1), digits: d, country: 'PL', reason: '' };
    if (d.length === 11 && d.startsWith('48')) return { valid: true, normalized: '+' + d, digits: d, country: 'PL', reason: '' };
    if ((trusted && d.length >= 3 && d.length <= 15) || (context && d.length >= 7 && d.length <= 15)) {
      return { valid: true, normalized: d, digits: d, country: '', reason: '' };
    }
    return fail(tr('cxPhOddLen'));
  }

  // Szuka telefonów w tekście. Zwraca [{ raw, normalized, country, index, context }].
  // Odrzuca daty, godziny, kody pocztowe, NIP/REGON/KRS/PESEL/konta,
  // kwoty i miary, numery zamówień oraz długie ciągi cyfr bez separatorów
  // (bez „+” albo słowa „tel.” przed nimi).
  function findPhonesInText(text, { rejected = null } = {}) {
    const src = String(text || '');
    const out = [];
    PHONE_RE.lastIndex = 0;
    let m;
    // Kilka numerów sklejonych separatorami („123 456 789 / 987 654 321”,
    // tabulator, wiele spacji) — oceniamy każdą część osobno.
    const SPLIT_RE = /\s+\/\s*|\s*\/\s+|\t|[ \u00a0]{2,}|\.[ \u00a0]+/g;
    const parts = [];
    while ((m = PHONE_RE.exec(src))) {
      SPLIT_RE.lastIndex = 0;
      let last = 0;
      let sm;
      const chunk = m[0];
      while ((sm = SPLIT_RE.exec(chunk))) {
        if (sm.index > last) parts.push([chunk.slice(last, sm.index), m.index + last]);
        last = sm.index + sm[0].length;
      }
      if (last < chunk.length) parts.push([chunk.slice(last), m.index + last]);
    }
    for (const [part, partIndex] of parts) {
      let raw = part;
      let index = partIndex;
      if (!/\d/.test(raw)) continue;
      const lead = /^[\s\u00a0]+/.exec(raw);
      if (lead) {
        raw = raw.slice(lead[0].length);
        index += lead[0].length;
      }
      // Zbędny nawias zamykający/otwierający na brzegach.
      if (raw.startsWith('(') && !raw.includes(')')) {
        raw = raw.slice(1);
        index++;
      }
      raw = raw.replace(/[\s(./-]+$/, '');
      const prevCh = src[index - 1] || '';
      const nextCh = src[index + raw.length] || '';
      const reject = (why) => {
        if (rejected) rejected.push({ raw, reason: why });
      };
      // Część dłuższego ciągu (litery/cyfry obok, np. kod produktu ABC123456789).
      const glued = /[/.,-]/.test(prevCh) && /\d/.test(src[index - 2] || '');
      if (/[\p{L}\d_]/u.test(prevCh) || /[\p{L}\d_]/u.test(nextCh) || glued) {
        reject(tr('cxPhGlued'));
        continue;
      }
      const before = src.slice(Math.max(0, index - 30), index);
      const after = src.slice(index + raw.length, index + raw.length + 12);
      const core = raw.trim();
      if (DATE_RE.test(core) || TIME_RANGE_RE.test(core)) {
        reject(tr('cxPhDate'));
        continue;
      }
      if (POSTAL_RE.test(core)) {
        reject(tr('cxPhPostal'));
        continue;
      }
      if (NIP_FMT_RE.test(core)) {
        reject(tr('cxPhNip'));
        continue;
      }
      if (NOT_PHONE_BEFORE.test(before)) {
        reject(tr('cxPhIdent'));
        continue;
      }
      if (NOT_PHONE_AFTER.test(after)) {
        reject(tr('cxPhAmount'));
        continue;
      }
      // Kropki jako separatory wyglądają jak data/wersja/kwota — tylko ze słowem „tel.”.
      const context = PHONE_BEFORE.test(before);
      if (/\d\.\d/.test(core) && !context) {
        reject(tr('cxPhDots'));
        continue;
      }
      const hasSeparator = /[ \t\u00a0()\/-]/.test(core.replace(/^\+/, ''));
      const prefixed = /^(\+|00)/.test(core);
      if (!hasSeparator && !prefixed && !context) {
        reject(tr('cxPhNoSep'));
        continue;
      }
      const n = normalizePhone(core, { context });
      if (!n.valid) {
        reject(n.reason);
        continue;
      }
      out.push({ raw: cleanText(core), normalized: n.normalized, country: n.country, index, context: contextAround(src, index, raw.length) });
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // Linki
  // ---------------------------------------------------------------------------

  function hostOf(url) {
    try {
      return new URL(url).hostname.toLowerCase();
    } catch {
      return '';
    }
  }

  function stripWww(h) {
    return String(h || '').replace(/^www\./, '');
  }

  // Typ linku: 'wewnętrzny' | 'zewnętrzny' | 'kotwica' | 'mailto' | 'tel' |
  // 'javascript' | 'inny'. Wewnętrzny = ten sam hostname co strona (www.
  // traktujemy jako ten sam host). Kotwica = odnośnik do miejsca na tej
  // samej stronie (#…).
  function classifyLink(rawHref, absUrl, pageUrl) {
    const raw = String(rawHref || '').trim();
    if (/^javascript:/i.test(raw)) return 'javascript';
    if (/^mailto:/i.test(raw)) return 'mailto';
    if (/^(tel|callto|sms):/i.test(raw)) return 'tel';
    if (raw.startsWith('#')) return 'kotwica';
    let u;
    let p;
    try {
      u = new URL(absUrl || raw, pageUrl);
      p = new URL(pageUrl);
    } catch {
      return 'inny';
    }
    if (!/^https?:$/.test(u.protocol)) return 'inny';
    if (u.hash && u.origin === p.origin && u.pathname === p.pathname && u.search === p.search) return 'kotwica';
    return stripWww(u.hostname) === stripWww(p.hostname) ? 'wewnętrzny' : 'zewnętrzny';
  }

  function anchorOf(absUrl) {
    try {
      const h = new URL(absUrl).hash;
      return h ? decodeURIComponent(h.slice(1)) : '';
    } catch {
      return '';
    }
  }

  const SPECIAL_LINK_TYPES = ['kotwica', 'mailto', 'tel', 'javascript'];

  // Filtr: scope 'all' | 'internal' | 'external'; skipSpecial — bez #,
  // javascript:, mailto:, tel:.
  function linkPassesFilter(type, { scope = 'all', skipSpecial = true } = {}) {
    if (skipSpecial && SPECIAL_LINK_TYPES.includes(type)) return false;
    if (scope === 'internal') return type === 'wewnętrzny';
    if (scope === 'external') return type === 'zewnętrzny';
    return true;
  }

  // ---------------------------------------------------------------------------
  // Obrazy
  // ---------------------------------------------------------------------------

  function absolutize(url, base) {
    const s = String(url || '').trim();
    if (!s) return '';
    try {
      return new URL(s, base).href;
    } catch {
      return s;
    }
  }

  // Parser srcset zgodny z regułami HTML w zakresie, który ma znaczenie
  // w praktyce: adres kończy się na białym znaku (przecinek w środku adresu,
  // np. Cloudinary „w_100,h_100”, NIE dzieli kandydatów), deskryptor „123w”
  // albo „2x”. Zwraca [{ url, w, x }].
  function parseSrcset(srcset, base) {
    const s = String(srcset || '');
    const out = [];
    let i = 0;
    while (i < s.length) {
      while (i < s.length && /[\s,]/.test(s[i])) i++;
      if (i >= s.length) break;
      let start = i;
      while (i < s.length && !/\s/.test(s[i])) i++;
      let url = s.slice(start, i);
      let desc = '';
      if (url.endsWith(',')) {
        url = url.replace(/,+$/, '');
      } else {
        start = i;
        let depth = 0;
        while (i < s.length) {
          const c = s[i];
          if (c === '(') depth++;
          else if (c === ')') depth = Math.max(0, depth - 1);
          else if (c === ',' && depth === 0) break;
          i++;
        }
        desc = s.slice(start, i).trim();
        i++;
      }
      if (!url) continue;
      const wm = /(\d+)w\b/.exec(desc);
      const xm = /(\d+(?:\.\d+)?)x\b/.exec(desc);
      out.push({ url: absolutize(url, base), w: wm ? parseInt(wm[1], 10) : 0, x: xm ? parseFloat(xm[1]) : wm ? 0 : 1 });
    }
    return out;
  }

  // Największy wariant: najpierw szerokość (w), potem gęstość (x).
  function pickLargest(candidates) {
    let best = null;
    for (const c of candidates || []) {
      if (!c || !c.url) continue;
      if (!best || c.w > best.w || (c.w === best.w && c.x > best.x)) best = c;
    }
    return best;
  }

  function isDataUri(url) {
    return /^data:/i.test(String(url || '').trim());
  }

  // Heurystyka „piksel śledzący / ikonka”: znane rozmiary mniejsze niż próg
  // w OBU wymiarach albo 1×1, lub typowa nazwa pliku-szpiega.
  function isSmallImage({ width, height, url }, minSize = 50) {
    const w = Number(width) || 0;
    const h = Number(height) || 0;
    if ((w && w <= 1) || (h && h <= 1)) return true;
    if (w && h && w < minSize && h < minSize) return true;
    if (/(?:^|[/_.-])(pixel|spacer|blank|1x1|tracking|beacon)\.(gif|png)(?:$|\?)/i.test(String(url || ''))) return true;
    return false;
  }

  // URL-e z wartości CSS background-image (może być kilka warstw).
  function urlsFromCssBackground(value, base) {
    const out = [];
    const re = /url\(\s*(['"]?)(.*?)\1\s*\)/gi;
    let m;
    while ((m = re.exec(String(value || '')))) if (m[2]) out.push(absolutize(m[2], base));
    return out;
  }

  // ---------------------------------------------------------------------------
  // Deduplikacja
  // ---------------------------------------------------------------------------

  // Łączy elementy o tym samym kluczu: pierwszy wygrywa (kolejność w
  // dokumencie), `merge(prev, next)` może uzupełnić braki; licznik w __count.
  function dedupeBy(items, keyFn, merge) {
    const map = new Map();
    for (const it of items || []) {
      const k = keyFn(it);
      if (!k) continue;
      if (!map.has(k)) map.set(k, { ...it, __count: 1 });
      else {
        const prev = map.get(k);
        prev.__count++;
        if (merge) merge(prev, it);
      }
    }
    return [...map.values()];
  }

  // ---------------------------------------------------------------------------
  // Tabele
  // ---------------------------------------------------------------------------

  // Model wejściowy (z DOM, content/quickExtract.js):
  //   { rows: [{ section: 'thead'|'tbody'|'tfoot', hidden, cells: [{ text,
  //     link, header, colspan, rowspan, hidden }] }] }
  // Wynik: prostokątna siatka (każda komórka ma kopię wartości z komórki
  // rozpiętej przez colspan/rowspan; origin=true tylko w lewym górnym rogu).
  const MAX_COLSPAN = 1000;
  const MAX_ROWSPAN = 65534;

  function clampSpan(v, max) {
    const n = parseInt(v, 10);
    if (Number.isNaN(n) || n < 0) return 1;
    return Math.min(n, max);
  }

  function buildGrid(model) {
    const rows = (model && model.rows) || [];
    const grid = [];
    // Koniec sekcji dla rowspan="0" (rozpięcie do końca sekcji).
    const sectionEnd = [];
    for (let r = rows.length - 1, end = rows.length; r >= 0; r--) {
      if (r < rows.length - 1 && rows[r].section !== rows[r + 1].section) end = r + 1;
      sectionEnd[r] = end;
    }
    let width = 0;
    rows.forEach((row, r) => {
      grid[r] = grid[r] || [];
      let c = 0;
      for (const cell of row.cells || []) {
        while (grid[r][c]) c++;
        const cs = Math.max(1, clampSpan(cell.colspan, MAX_COLSPAN));
        let rs = clampSpan(cell.rowspan, MAX_ROWSPAN);
        if (rs === 0) rs = sectionEnd[r] - r;
        rs = Math.max(1, Math.min(rs, rows.length - r));
        for (let dr = 0; dr < rs; dr++) {
          grid[r + dr] = grid[r + dr] || [];
          for (let dc = 0; dc < cs; dc++) {
            if (grid[r + dr][c + dc]) continue; // nakładające się spany — pierwszy wygrywa
            grid[r + dr][c + dc] = {
              text: cleanText(cell.text),
              link: cell.link || '',
              header: !!cell.header,
              hidden: !!cell.hidden,
              origin: dr === 0 && dc === 0,
            };
          }
        }
        c += cs;
        width = Math.max(width, c);
      }
      width = Math.max(width, grid[r].length);
    });
    const empty = () => ({ text: '', link: '', header: false, hidden: false, origin: false, pad: true });
    for (let r = 0; r < rows.length; r++) {
      for (let c = 0; c < width; c++) if (!grid[r][c]) grid[r][c] = empty();
      grid[r].length = width;
    }
    return { grid, width, height: rows.length };
  }

  // Nazwy kolumn bez duplikatów: „Cena”, „Cena_2”, „Cena_3”. Pusta nazwa →
  // „Kolumna N”. Prefiks „__” jest zarezerwowany dla kolumn technicznych
  // wtyczki (__zmiana, __zrodlo…), więc nagłówek strony zaczynający się od
  // „__” traci jeden podkreślnik.
  function uniqueNames(names) {
    const used = new Set();
    return (names || []).map((raw, i) => {
      let base = cleanText(raw) || tr('cxColumnN', i + 1);
      if (base.startsWith('__')) base = base.replace(/^_+/, '_');
      let name = base;
      for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base}_${n}`;
      used.add(name.toLowerCase());
      return name;
    });
  }

  // Siatka → { columns, rows (obiekty), headerRowCount, rowCount, colCount }.
  // opts:
  //   header: 'auto' (thead albo wiersz z samych <th>) | 'first' (pierwszy
  //           widoczny wiersz to nagłówek) | 'none' (Kolumna 1…N);
  //   keepLinks: dodatkowa kolumna „<nazwa> (link)” z URL-em pierwszego
  //              linku w komórce (tylko dla kolumn, w których link występuje);
  //   skipHidden: pomija ukryte wiersze i kolumny złożone z samych ukrytych komórek.
  function tableToRecords(model, { header = 'auto', keepLinks = false, skipHidden = true } = {}) {
    const srcRows = (model && model.rows) || [];
    const { grid, width } = buildGrid(model);
    let rowIdx = grid.map((_, i) => i);
    if (skipHidden) rowIdx = rowIdx.filter((i) => !srcRows[i].hidden && !grid[i].every((c) => c.hidden || c.pad));
    let colIdx = [...Array(width).keys()];
    if (skipHidden) colIdx = colIdx.filter((c) => !rowIdx.length || !rowIdx.every((r) => grid[r][c].hidden || grid[r][c].pad));

    // Wiersze nagłówka.
    let headerRows = [];
    if (header === 'first') {
      headerRows = rowIdx.slice(0, 1);
      // thead z kilkoma wierszami (grupy kolumn) — bierzemy wszystkie.
      const theadRows = rowIdx.filter((i) => srcRows[i].section === 'thead');
      if (theadRows.length > 1 && theadRows[0] === rowIdx[0]) headerRows = theadRows;
    } else if (header === 'auto') {
      const theadRows = rowIdx.filter((i) => srcRows[i].section === 'thead');
      if (theadRows.length) headerRows = theadRows;
      else {
        for (const i of rowIdx) {
          const cells = colIdx.map((c) => grid[i][c]).filter((c) => !c.pad);
          if (cells.length && cells.every((c) => c.header) && srcRows[i].section !== 'tfoot') headerRows.push(i);
          else break;
        }
      }
    }
    const headerSet = new Set(headerRows);

    const rawNames = colIdx.map((c) => {
      const parts = [];
      for (const r of headerRows) {
        const t = grid[r][c].text;
        if (t && parts[parts.length - 1] !== t) parts.push(t);
      }
      return parts.join(' / ');
    });
    const names = uniqueNames(rawNames);

    const dataRows = rowIdx.filter((i) => !headerSet.has(i));
    // Kolumny linków tylko tam, gdzie link faktycznie jest.
    const linkCols = new Set();
    if (keepLinks) colIdx.forEach((c, k) => dataRows.some((r) => grid[r][c].link) && linkCols.add(k));

    const columns = [];
    names.forEach((n, k) => {
      columns.push(n);
      if (linkCols.has(k)) columns.push(n + ' (link)');
    });
    const finalColumns = uniqueNames(columns);
    const hasFooter = dataRows.some((r) => srcRows[r].section === 'tfoot');
    if (hasFooter) finalColumns.push('__sekcja');

    const records = [];
    for (const r of dataRows) {
      const cells = colIdx.map((c) => grid[r][c]);
      if (cells.every((c) => !c.text && !c.link)) continue; // pusty wiersz-odstęp
      const rec = {};
      let j = 0;
      cells.forEach((cell, k) => {
        rec[finalColumns[j++]] = cell.text;
        if (linkCols.has(k)) rec[finalColumns[j++]] = cell.link || '';
      });
      if (hasFooter) rec.__sekcja = srcRows[r].section === 'tfoot' ? 'tfoot' : srcRows[r].section || 'tbody';
      records.push(rec);
    }
    return { columns: finalColumns, rows: records, headerRowCount: headerRows.length, rowCount: records.length, colCount: colIdx.length };
  }

  // ---------------------------------------------------------------------------
  // Eksport pomocniczy
  // ---------------------------------------------------------------------------

  // Tekst do schowka: TSV (wkleja się wprost do arkusza).
  function rowsToTsv(rows, columns) {
    const cols = columns && columns.length ? columns : Object.keys((rows && rows[0]) || {});
    const cell = (v) => String(v == null ? '' : v).replace(/[\t\r\n]+/g, ' ');
    return [cols.map(cell).join('\t'), ...(rows || []).map((r) => cols.map((c) => cell(r[c])).join('\t'))].join('\n');
  }

  global.IonScrape.Extractors = {
    cleanText,
    contextAround,
    // e-maile
    EMAIL_RE,
    FILE_EXTENSIONS,
    isValidEmail,
    normalizeEmail,
    emailsFromMailto,
    decodeCfEmail,
    deobfuscate,
    findEmailsInText,
    // telefony
    normalizePhone,
    findPhonesInText,
    // linki
    hostOf,
    classifyLink,
    anchorOf,
    linkPassesFilter,
    SPECIAL_LINK_TYPES,
    // obrazy
    absolutize,
    parseSrcset,
    pickLargest,
    isDataUri,
    isSmallImage,
    urlsFromCssBackground,
    // wspólne
    dedupeBy,
    // tabele
    buildGrid,
    uniqueNames,
    tableToRecords,
    rowsToTsv,
  };
})(typeof window !== 'undefined' ? window : self);
