/*
 * IonScrape — dane strukturalne obok DOM-u: CZYSTA logika (bez DOM),
 * wspólna dla content scriptu, panelu i service workera (v0.1.40).
 *
 *  - parseJsonText: tolerancyjne parsowanie tekstu skryptu JSON(-LD)
 *    (BOM, komentarze HTML <!-- -->, CDATA, końcowy średnik, surowe znaki
 *    sterujące, przecinki na końcu). NIGDY nie wykonuje kodu — tylko
 *    JSON.parse na tekście.
 *  - sanitizeJson: głęboka kopia z limitami (głębokość, liczba węzłów,
 *    długość tekstów) i BEZ kluczy __proto__/constructor/prototype —
 *    ochrona przed zanieczyszczeniem prototypu, zanim dane dotkną reszty
 *    wtyczki. Każda wartość z MAIN world i ze strony przechodzi tędy.
 *  - ścieżki: parsePath/resolve/fieldValue/listItems — selektor pola
 *    „ze struktury” (np. `Product.offers.price`, `jsonld:Product.name`,
 *    `og:title`, `meta:description`, `next:props.pageProps.items[]`,
 *    `offers[0].price`, `itemListElement[].item.name`).
 *  - spłaszczanie (flatten/flattenBlocks/flattenRecords) do eksportu
 *    CSV/XLSX/JSON/MD, wyszukiwanie w drzewie, szablon URL (grupowanie
 *    przechwyconych odpowiedzi), cURL bez nagłówków.
 *
 * Zbiór danych strony (dataset) buduje content/structuredData.js:
 *   { version, url, blocks: [{ id, source, type, types, label, data, size,
 *     error, index }], stats, errors }
 * Źródła (source): jsonld | microdata | rdfa | meta | next | appjson | dataattr
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};
  // Napisy UI (shared/strings.js; leniwie — moduł bywa ładowany bez niego w testach).
  const tr = (k, ...a) => (global.IonScrape && global.IonScrape.t ? global.IonScrape.t(k, ...a) : k);

  const FORBIDDEN = ['__proto__', 'constructor', 'prototype'];
  const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

  const LIMITS = {
    maxDepth: 40,
    maxNodes: 200000,
    maxString: 100000,
    maxPath: 500,
    maxSegments: 50,
    maxResolved: 10000,
    maxFlatKeys: 2000,
    maxColumns: 300,
    valueText: 10000,
  };

  const SOURCES = ['jsonld', 'microdata', 'rdfa', 'meta', 'next', 'appjson', 'dataattr'];
  const TYPED_SOURCES = ['jsonld', 'microdata', 'rdfa'];
  const SOURCE_LABELS = {
    jsonld: 'JSON-LD',
    microdata: 'Microdata',
    rdfa: 'RDFa',
    meta: 'Meta/OpenGraph',
    next: '__NEXT_DATA__',
    get appjson() {
      return tr('cxSdSrcAppJson');
    },
    dataattr: 'data-* (JSON)',
  };
  // Prefiksy ścieżki → źródło. `og:`/`twitter:`/… to klucze meta wprost.
  const PATH_PREFIX = { jsonld: 'jsonld', microdata: 'microdata', rdfa: 'rdfa', meta: 'meta', next: 'next', json: 'appjson', data: 'dataattr' };
  const META_PREFIXES = ['og', 'twitter', 'article', 'product', 'fb', 'al', 'music', 'video', 'book', 'profile', 'place', 'business'];
  const JOIN = ' | ';

  function isObj(v) {
    return !!v && typeof v === 'object' && !Array.isArray(v);
  }

  function isForbiddenKey(k) {
    return FORBIDDEN.includes(String(k));
  }

  // ---------------------------------------------------------------------------
  // Parsowanie tekstu JSON (bez wykonywania kodu)
  // ---------------------------------------------------------------------------

  function stripWrappers(text) {
    let s = String(text == null ? '' : text).replace(/^\uFEFF/, '').trim();
    // <!-- … --> i CDATA (także „//<![CDATA[” / „/*<![CDATA[*/”) wokół JSON-a.
    s = s.replace(/^(?:\/\/|\/\*)?\s*<!\[CDATA\[\s*(?:\*\/)?/, '').replace(/(?:\/\/|\/\*)?\s*\]\]>\s*(?:\*\/)?$/, '').trim();
    s = s.replace(/^<!--/, '').replace(/-->$/, '').trim();
    s = s.replace(/^(?:\/\/|\/\*)?\s*<!\[CDATA\[\s*(?:\*\/)?/, '').replace(/(?:\/\/|\/\*)?\s*\]\]>\s*(?:\*\/)?$/, '').trim();
    s = s.replace(/;+\s*$/, '').trim();
    return s;
  }

  // Zwraca { ok, value } albo { ok:false, error }. maxBytes: tekst dłuższy
  // jest odrzucany BEZ parsowania (ochrona pamięci karty).
  function parseJsonText(text, { maxBytes = 8 * 1024 * 1024 } = {}) {
    const raw = String(text == null ? '' : text);
    if (raw.length > maxBytes) return { ok: false, error: tr('cxSdTooBig', Math.round(raw.length / 1024), Math.round(maxBytes / 1024)) };
    const s = stripWrappers(raw);
    if (!s) return { ok: false, error: tr('cxSdEmptyScript') };
    const attempts = [
      (x) => x,
      // Surowe znaki sterujące (np. nowa linia wewnątrz tekstu) — poza
      // tekstem to i tak białe znaki, więc zamiana na spację jest bezpieczna.
      (x) => x.replace(/[\u0000-\u001f]/g, ' '),
      // Przecinek przed } lub ] (częsty błąd ręcznie pisanych JSON-LD).
      (x) => x.replace(/[\u0000-\u001f]/g, ' ').replace(/,\s*([}\]])/g, '$1'),
    ];
    let firstError = null;
    for (const fix of attempts) {
      try {
        return { ok: true, value: JSON.parse(fix(s)), repaired: fix !== attempts[0] };
      } catch (err) {
        if (!firstError) firstError = String((err && err.message) || err).slice(0, 200);
      }
    }
    return { ok: false, error: firstError || tr('cxSdBadJson') };
  }

  // Głęboka kopia „tylko dane” z limitami. Zwraca { value, truncated, dropped, nodes }.
  function sanitizeJson(value, opts = {}) {
    const maxDepth = opts.maxDepth || LIMITS.maxDepth;
    const maxNodes = opts.maxNodes || LIMITS.maxNodes;
    const maxString = opts.maxString || LIMITS.maxString;
    const st = { nodes: 0, truncated: false, dropped: 0 };
    const walk = (v, depth) => {
      if (st.nodes++ > maxNodes) {
        st.truncated = true;
        return null;
      }
      if (v === null) return null;
      const t = typeof v;
      if (t === 'string') {
        if (v.length > maxString) {
          st.truncated = true;
          return v.slice(0, maxString) + '…';
        }
        return v;
      }
      if (t === 'number') return Number.isFinite(v) ? v : null;
      if (t === 'boolean') return v;
      if (t !== 'object') return undefined; // funkcje, symbole, undefined — pomijamy
      if (depth >= maxDepth) {
        st.truncated = true;
        return '[…]';
      }
      if (Array.isArray(v)) {
        const out = [];
        for (let i = 0; i < v.length; i++) {
          if (st.nodes > maxNodes) {
            st.truncated = true;
            break;
          }
          const x = walk(v[i], depth + 1);
          out.push(x === undefined ? null : x);
        }
        return out;
      }
      const out = {};
      for (const k of Object.keys(v)) {
        if (isForbiddenKey(k)) {
          st.dropped++;
          continue;
        }
        if (st.nodes > maxNodes) {
          st.truncated = true;
          break;
        }
        const x = walk(v[k], depth + 1);
        if (x !== undefined) out[k] = x;
      }
      return out;
    };
    const out = walk(value, 0);
    return { value: out === undefined ? null : out, truncated: st.truncated, dropped: st.dropped, nodes: st.nodes };
  }

  // ---------------------------------------------------------------------------
  // JSON-LD: tablice i @graph, typy
  // ---------------------------------------------------------------------------

  function expandJsonLd(value) {
    const out = [];
    const push = (v, depth) => {
      if (depth > 3 || out.length > 500) return;
      if (Array.isArray(v)) {
        for (const x of v) push(x, depth + 1);
        return;
      }
      if (!isObj(v)) return;
      if (Array.isArray(v['@graph'])) {
        for (const x of v['@graph']) push(x, depth + 1);
        return;
      }
      out.push(v);
    };
    push(value, 0);
    return out;
  }

  function shortType(t) {
    return String(t == null ? '' : t)
      .trim()
      .replace(/^https?:\/\/(www\.)?schema\.org\//i, '')
      .replace(/^schema:/i, '')
      .replace(/^.*[#/]/, '');
  }

  function typesOf(obj) {
    if (!isObj(obj)) return [];
    const raw = obj['@type'];
    const list = Array.isArray(raw) ? raw : raw == null ? [] : [raw];
    return list.map(shortType).filter(Boolean).slice(0, 10);
  }

  function canonical(v) {
    try {
      return JSON.stringify(v);
    } catch {
      return '';
    }
  }

  function byteSize(v) {
    const s = typeof v === 'string' ? v : canonical(v);
    let n = 0;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      n += c < 0x80 ? 1 : c < 0x800 ? 2 : c >= 0xd800 && c <= 0xdbff ? 2 : 3;
    }
    return n;
  }

  // ---------------------------------------------------------------------------
  // Ścieżki
  // ---------------------------------------------------------------------------

  function err(error) {
    return { ok: false, error };
  }

  // „offers[0].price”, „itemListElement[].item.name”, „["a.b"].c”, „$” = korzeń.
  function tokenize(s) {
    const segs = [];
    let i = 0;
    const str = String(s);
    while (i < str.length) {
      const ch = str[i];
      if (ch === '.') {
        i++;
        continue;
      }
      if (ch === '[') {
        const end = str.indexOf(']', i);
        if (end < 0) return err(tr('cxSdUnclosedBracket'));
        const inner = str.slice(i + 1, end).trim();
        if (inner === '' || inner === '*') segs.push({ all: true });
        else if (/^-?\d{1,6}$/.test(inner)) segs.push({ index: parseInt(inner, 10) });
        else if (/^"[^"]*"$/.test(inner) || /^'[^']*'$/.test(inner)) segs.push({ key: inner.slice(1, -1) });
        else return err(tr('cxSdBadIndex', inner.slice(0, 30)));
        i = end + 1;
        continue;
      }
      let j = i;
      while (j < str.length && str[j] !== '.' && str[j] !== '[') j++;
      const key = str.slice(i, j).trim();
      if (key && !(key === '$' && !segs.length)) segs.push({ key });
      i = j;
    }
    if (segs.length > LIMITS.maxSegments) return err(tr('cxSdPathTooLong'));
    for (const sg of segs) if (sg.key !== undefined && isForbiddenKey(sg.key)) return err(tr('cxSdForbiddenKey', sg.key));
    return { ok: true, segments: segs };
  }

  function segmentsToString(segs) {
    let out = '';
    for (const sg of segs || []) {
      if (sg.all) out += '[]';
      else if (sg.index !== undefined) out += `[${sg.index}]`;
      else if (/^[A-Za-z_$@][\w$@:-]*$/.test(sg.key) && sg.key !== '$') out += (out ? '.' : '') + sg.key;
      else out += `["${String(sg.key).replace(/"/g, '')}"]`;
    }
    return out;
  }

  // Wynik: { ok, kind: 'page'|'meta'|'type'|'block'|'relative', source,
  //          type, typeIndex ('all'|n), metaKey, metaIndex, blockKey, blockIndex, segments }
  function parsePath(input) {
    const s = String(input == null ? '' : input).trim();
    if (s.length > LIMITS.maxPath) return err(tr('cxSdPathMax'));
    if (!s || s === '$') return { ok: true, kind: 'relative', segments: [] };
    if (s === '@page') return { ok: true, kind: 'page', segments: [] };
    const m = /^([a-z]{2,12}):(.*)$/.exec(s);
    if (m && (META_PREFIXES.includes(m[1]) || m[1] === 'meta')) {
      const rest = m[1] === 'meta' ? m[2] : s;
      const mm = /^([^[\]]+?)(?:\[(-?\d{1,4}|)\])?$/.exec(rest.trim());
      if (!mm || !mm[1]) return err(tr('cxSdBadMetaKey'));
      const key = mm[1].trim();
      if (isForbiddenKey(key)) return err(tr('cxSdForbiddenKey', key));
      return { ok: true, kind: 'meta', source: 'meta', metaKey: key, metaIndex: mm[2] === undefined ? null : mm[2] === '' ? 'all' : parseInt(mm[2], 10), segments: [] };
    }
    if (m && PATH_PREFIX[m[1]]) {
      const source = PATH_PREFIX[m[1]];
      const rest = m[2].trim();
      // „jsonld:#2.name” — n-ty blok danego źródła (bloki bez @type).
      const hash = /^#(\d{1,4})(.*)$/.exec(rest);
      if (hash) {
        const t = tokenize(hash[2]);
        if (!t.ok) return t;
        return { ok: true, kind: 'block', source, blockIndex: parseInt(hash[1], 10), segments: t.segments };
      }
      if (source === 'next' || source === 'dataattr') {
        const t = tokenize(rest);
        if (!t.ok) return t;
        return { ok: true, kind: 'block', source, blockIndex: 0, segments: t.segments };
      }
      if (source === 'appjson') {
        const idm = /^([A-Za-z0-9_-]{1,100})(.*)$/.exec(rest);
        if (!idm) return err(tr('cxSdJsonId'));
        if (isForbiddenKey(idm[1])) return err(tr('cxSdForbiddenKey', idm[1]));
        const t = tokenize(idm[2]);
        if (!t.ok) return t;
        return { ok: true, kind: 'block', source, blockKey: idm[1], segments: t.segments };
      }
      return parseTypePath(rest, source);
    }
    // Bez prefiksu: pierwszy segment z wielkiej litery = typ Schema.org.
    if (/^[A-Z]/.test(s)) return parseTypePath(s, null);
    const t = tokenize(s);
    if (!t.ok) return t;
    return { ok: true, kind: 'relative', segments: t.segments };
  }

  function parseTypePath(s, source) {
    const t = tokenize(s);
    if (!t.ok) return t;
    const segs = t.segments;
    if (!segs.length || segs[0].key === undefined) return err(tr('cxSdNoTypeName'));
    const type = shortType(segs[0].key);
    let rest = segs.slice(1);
    let typeIndex = 0;
    if (rest.length && (rest[0].index !== undefined || rest[0].all)) {
      typeIndex = rest[0].all ? 'all' : rest[0].index;
      rest = rest.slice(1);
    }
    return { ok: true, kind: 'type', source, type, typeIndex, segments: rest };
  }

  function normalizePath(input) {
    return String(input == null ? '' : input)
      .replace(/[\u0000-\u001f]/g, '')
      .trim()
      .slice(0, LIMITS.maxPath);
  }

  // Rozwiązuje segmenty na wartości. Klucz na tablicy działa jak „dla
  // każdego elementu” (JSON-LD bywa raz obiektem, raz tablicą), indeks [0]
  // na obiekcie zwraca sam obiekt. Zwraca { values, multi }.
  function resolveSegments(value, segments) {
    let cur = [value];
    let multi = false;
    for (const sg of segments || []) {
      const next = [];
      for (const v of cur) {
        if (v === null || v === undefined) continue;
        if (sg.key !== undefined) {
          if (isForbiddenKey(sg.key)) continue;
          if (Array.isArray(v)) {
            for (const x of v) if (isObj(x) && hasOwn(x, sg.key)) next.push(x[sg.key]);
          } else if (isObj(v) && hasOwn(v, sg.key)) next.push(v[sg.key]);
        } else if (sg.index !== undefined) {
          if (Array.isArray(v)) {
            const i = sg.index < 0 ? v.length + sg.index : sg.index;
            if (i >= 0 && i < v.length) next.push(v[i]);
          } else if (sg.index === 0 || sg.index === -1) next.push(v);
        } else if (sg.all) {
          multi = true;
          if (Array.isArray(v)) for (const x of v) next.push(x);
          else next.push(v);
        }
        if (next.length > LIMITS.maxResolved) break;
      }
      cur = next;
      if (!cur.length) break;
    }
    return { values: cur, multi };
  }

  function blocksOf(dataset, sources) {
    const blocks = (dataset && Array.isArray(dataset.blocks) ? dataset.blocks : []).filter((b) => b && !b.error);
    return sources ? blocks.filter((b) => sources.includes(b.source)) : blocks;
  }

  // Obiekty danego typu: najpierw bloki najwyższego poziomu (w kolejności
  // JSON-LD → microdata → RDFa), potem — jeśli brak — w głąb bloków (np.
  // Product jako mainEntity strony WebPage), maks. 8 poziomów.
  function objectsOfType(dataset, type, source) {
    const pool = blocksOf(dataset, source ? [source] : TYPED_SOURCES);
    const sorted = [];
    for (const s of TYPED_SOURCES) for (const b of pool) if (b.source === s) sorted.push(b);
    const top = sorted.filter((b) => typesOf(b.data).includes(type)).map((b) => ({ value: b.data, block: b }));
    if (top.length) return top;
    const found = [];
    const walk = (v, depth, block) => {
      if (found.length > 500 || depth > 8 || v === null || typeof v !== 'object') return;
      if (Array.isArray(v)) {
        for (const x of v) walk(x, depth + 1, block);
        return;
      }
      if (depth > 0 && typesOf(v).includes(type)) {
        found.push({ value: v, block });
        return;
      }
      for (const k of Object.keys(v)) if (!isForbiddenKey(k)) walk(v[k], depth + 1, block);
    };
    for (const b of sorted) walk(b.data, 0, b);
    return found;
  }

  function metaLookup(dataset, key) {
    const b = blocksOf(dataset, ['meta'])[0];
    if (!b || !isObj(b.data)) return [];
    const k = String(key);
    let v;
    if (hasOwn(b.data, k)) v = b.data[k];
    else {
      const lower = k.toLowerCase();
      const found = Object.keys(b.data).find((x) => x.toLowerCase() === lower);
      if (found === undefined) return [];
      v = b.data[found];
    }
    return Array.isArray(v) ? v : [v];
  }

  // Główne rozwiązywanie ścieżki. ctx.item — bieżący element listy „ze
  // struktury” (JSON) albo dane microdata wiersza DOM (ścieżki względne).
  function resolve(dataset, pathOrParsed, ctx = {}) {
    const p = typeof pathOrParsed === 'string' || pathOrParsed == null ? parsePath(pathOrParsed) : pathOrParsed;
    if (!p.ok) return { values: [], multi: false, error: p.error };
    switch (p.kind) {
      case 'page':
        return { values: ctx.item !== undefined && ctx.item !== null ? [ctx.item] : [], multi: false };
      case 'relative':
        if (ctx.item === undefined || ctx.item === null) return { values: [], multi: false, error: tr('cxSdRelNoItem') };
        return resolveSegments(ctx.item, p.segments);
      case 'meta': {
        const vals = metaLookup(dataset, p.metaKey);
        if (p.metaIndex === 'all') return { values: vals, multi: true };
        if (p.metaIndex === null) return { values: vals.slice(0, 1), multi: false };
        const i = p.metaIndex < 0 ? vals.length + p.metaIndex : p.metaIndex;
        return { values: vals[i] !== undefined ? [vals[i]] : [], multi: false };
      }
      case 'block': {
        const pool = blocksOf(dataset, [p.source]);
        let block;
        if (p.blockKey !== undefined) block = pool.find((b) => b.key === p.blockKey || b.type === p.blockKey);
        else block = pool[p.blockIndex || 0];
        if (!block) return { values: [], multi: false };
        return resolveSegments(block.data, p.segments);
      }
      case 'type': {
        const objs = objectsOfType(dataset, p.type, p.source).map((x) => x.value);
        let roots;
        let multi = false;
        if (p.typeIndex === 'all') {
          roots = objs;
          multi = true;
        } else {
          const i = p.typeIndex < 0 ? objs.length + p.typeIndex : p.typeIndex;
          roots = objs[i] !== undefined ? [objs[i]] : [];
        }
        const vals = [];
        let m = multi;
        for (const r of roots) {
          const res = resolveSegments(r, p.segments);
          m = m || res.multi;
          vals.push(...res.values);
          if (vals.length > LIMITS.maxResolved) break;
        }
        return { values: vals, multi: m };
      }
      default:
        return { values: [], multi: false };
    }
  }

  // Wartość prosta z węzła JSON (do komórki): @value, @id-odnośnik, obiekt → JSON.
  function toCellValue(v) {
    if (v === null || v === undefined) return null;
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return v;
    if (isObj(v)) {
      if (hasOwn(v, '@value')) return toCellValue(v['@value']);
      const keys = Object.keys(v);
      if (hasOwn(v, '@id') && keys.every((k) => k === '@id' || k === '@type')) return String(v['@id']);
    }
    const s = canonical(v);
    return s.length > LIMITS.valueText ? s.slice(0, LIMITS.valueText) + '…' : s;
  }

  // Wartość pola: bez „[]” w ścieżce — PIERWSZA znaleziona wartość, z „[]”
  // — wszystkie, złączone „ | ”. Liczba zostaje liczbą (typy pól).
  function fieldValue(result) {
    const vals = ((result && result.values) || []).map(toCellValue).filter((v) => v !== null && v !== '');
    if (!vals.length) return null;
    if (!result.multi || vals.length === 1) return vals[0];
    return vals.map(String).join(JOIN).slice(0, LIMITS.valueText);
  }

  // Elementy listy „ze struktury”: „@page” = jeden wiersz (cała strona),
  // ścieżka do tablicy (z „[]” albo bez) = wiersz na element.
  function listItems(dataset, path, ctx = {}) {
    const p = parsePath(path);
    if (!p.ok) return { items: [], error: p.error };
    if (p.kind === 'page') return { items: [null] };
    const res = resolve(dataset, p, ctx);
    let items = res.values;
    if (!res.multi && items.length === 1 && Array.isArray(items[0])) items = items[0];
    return { items: items.slice(0, LIMITS.maxResolved), error: res.error || null, truncated: items.length > LIMITS.maxResolved };
  }

  // Na zwykłym JSON-ie (odpowiedź endpointu/podsłuchu): tylko ścieżki
  // względne („data.items[]”, „$”, „[]”).
  // Bez prefiksów i typów: „Items[].Name” to klucze (API często mają wielkie litery).
  function resolveValue(json, path) {
    const s = String(path == null ? '' : path).trim();
    if (s.length > LIMITS.maxPath) return { values: [], multi: false, error: tr('cxSdPathMax') };
    const t = tokenize(s);
    if (!t.ok) return { values: [], multi: false, error: t.error };
    return resolveSegments(json, t.segments);
  }

  function itemsAt(json, path) {
    const res = resolveValue(json, path);
    let items = res.values;
    if (!res.multi && items.length === 1 && Array.isArray(items[0])) items = items[0];
    return { items: items.slice(0, LIMITS.maxResolved), error: res.error || null };
  }

  // Kandydaci na „tablicę rekordów” w odpowiedzi JSON (tablice obiektów),
  // najdłuższe pierwsze. path zawsze kończy się „[]”.
  function findRecordArrays(json, { maxDepth = 6, max = 20 } = {}) {
    const out = [];
    const walk = (v, segs, depth) => {
      if (depth > maxDepth || out.length > 200 || v === null || typeof v !== 'object') return;
      if (Array.isArray(v)) {
        const objs = v.filter(isObj).length;
        if (v.length && objs >= Math.ceil(v.length / 2)) {
          const sample = v.find(isObj) || {};
          out.push({ path: segmentsToString([...segs, { all: true }]) || '[]', segments: [...segs, { all: true }], length: v.length, sampleKeys: Object.keys(sample).slice(0, 12) });
        }
        if (v.length && isObj(v[0])) walk(v[0], [...segs, { index: 0 }], depth + 1);
        return;
      }
      for (const k of Object.keys(v)) if (!isForbiddenKey(k)) walk(v[k], [...segs, { key: k }], depth + 1);
    };
    walk(json, [], 0);
    // Rekordy w tablicy „pierwszego elementu” to zwykle zagnieżdżenie — za korzeniem.
    out.sort((a, b) => b.length - a.length || a.segments.length - b.segments.length);
    return out.slice(0, max);
  }

  // ---------------------------------------------------------------------------
  // Spłaszczanie i eksport
  // ---------------------------------------------------------------------------

  function flatten(value, { maxDepth = 20, maxKeys = LIMITS.maxFlatKeys } = {}) {
    const out = {};
    let count = 0;
    let truncated = false;
    const walk = (v, segs, depth) => {
      if (count >= maxKeys) {
        truncated = true;
        return;
      }
      if (v === null || typeof v !== 'object') {
        const key = segmentsToString(segs) || tr('cxSdValue');
        out[key] = typeof v === 'string' && v.length > LIMITS.valueText ? v.slice(0, LIMITS.valueText) + '…' : v;
        count++;
        return;
      }
      if (depth >= maxDepth) {
        out[segmentsToString(segs) || tr('cxSdValue')] = toCellValue(v);
        count++;
        return;
      }
      if (Array.isArray(v)) {
        v.forEach((x, i) => walk(x, [...segs, { index: i }], depth + 1));
        return;
      }
      for (const k of Object.keys(v)) {
        if (isForbiddenKey(k)) continue;
        walk(v[k], [...segs, { key: k }], depth + 1);
      }
    };
    walk(value, [], 0);
    return { values: out, truncated };
  }

  function rowsWithColumns(flatRows, leading, maxColumns = LIMITS.maxColumns) {
    const cols = [...leading];
    const seen = new Set(cols);
    let truncated = false;
    for (const r of flatRows) {
      for (const k of Object.keys(r)) {
        if (seen.has(k)) continue;
        if (cols.length >= maxColumns) {
          truncated = true;
          continue;
        }
        seen.add(k);
        cols.push(k);
      }
    }
    const rows = flatRows.map((r) => {
      const o = {};
      for (const c of cols) o[c] = r[c] === undefined || r[c] === null ? '' : r[c];
      return o;
    });
    return { columns: cols, rows, truncated };
  }

  // Blok na wiersz: kolumny „Typ”, „Źródło”, potem spłaszczone ścieżki.
  function flattenBlocks(blocks) {
    const colType = tr('cxColType');
    const colSource = tr('cxColSource');
    const flat = (blocks || [])
      .filter((b) => b && !b.error)
      .map((b) => {
        const f = flatten(b.data).values;
        const row = { [colType]: b.type || '', [colSource]: SOURCE_LABELS[b.source] || b.source || '' };
        for (const [k, v] of Object.entries(f)) row[k === colType || k === colSource ? tr('cxSdFieldSuffix', k) : k] = v;
        return row;
      });
    return rowsWithColumns(flat, [colType, colSource]);
  }

  function flattenRecords(records) {
    const flat = (records || []).slice(0, LIMITS.maxResolved).map((r) => (r !== null && typeof r === 'object' ? flatten(r).values : { [tr('cxSdValue')]: r }));
    return rowsWithColumns(flat, []);
  }

  // Pełny zestaw do pobrania .json (dane, bez metadanych technicznych).
  function exportDataset(dataset, blockIds) {
    const want = blockIds ? new Set(blockIds) : null;
    return {
      url: dataset && dataset.url,
      zebrano: new Date().toISOString(),
      bloki: blocksOf(dataset)
        .filter((b) => !want || want.has(b.id))
        .map((b) => ({ typ: b.type, zrodlo: SOURCE_LABELS[b.source] || b.source, etykieta: b.label || '', dane: b.data })),
    };
  }

  // ---------------------------------------------------------------------------
  // Drzewo: podsumowanie, wyszukiwanie, ścieżka pola z węzła
  // ---------------------------------------------------------------------------

  function summarize(v) {
    if (Array.isArray(v)) return { kind: 'array', count: v.length };
    if (isObj(v)) return { kind: 'object', count: Object.keys(v).length };
    return { kind: v === null ? 'null' : typeof v, count: 0 };
  }

  function previewText(v, max = 80) {
    if (v === null) return 'null';
    if (typeof v === 'string') return v.length > max ? v.slice(0, max) + '…' : v;
    if (typeof v !== 'object') return String(v);
    const s = summarize(v);
    return s.kind === 'array' ? `[${s.count}]` : `{${s.count}}`;
  }

  // Wyszukiwanie po kluczach i wartościach prostych (bez rozróżniania
  // wielkości liter). Zwraca [{ segments, path, preview }].
  function searchJson(value, query, { maxResults = 200, maxNodes = 50000 } = {}) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return [];
    const out = [];
    let nodes = 0;
    const walk = (v, segs, keyName) => {
      if (out.length >= maxResults || nodes++ > maxNodes) return;
      const keyHit = keyName !== undefined && String(keyName).toLowerCase().includes(q);
      if (v === null || typeof v !== 'object') {
        if (keyHit || String(v).toLowerCase().includes(q)) out.push({ segments: segs, path: segmentsToString(segs), preview: previewText(v) });
        return;
      }
      if (keyHit) out.push({ segments: segs, path: segmentsToString(segs), preview: previewText(v) });
      if (Array.isArray(v)) v.forEach((x, i) => walk(x, [...segs, { index: i }]));
      else for (const k of Object.keys(v)) if (!isForbiddenKey(k)) walk(v[k], [...segs, { key: k }], k);
    };
    walk(value, []);
    return out;
  }

  // Ścieżka do pola przepisu z węzła drzewa bloku.
  //  - meta: klucz („og:title” albo „meta:description”),
  //  - jsonld/microdata/rdfa z typem: „Typ.ścieżka” (albo „Typ[k].…”,
  //    gdy na stronie jest kilka obiektów tego typu; prefiks źródła, gdy
  //    bez niego ścieżka trafiłaby gdzie indziej),
  //  - next: „next:ścieżka”, appjson: „json:<id>.ścieżka”, inne: „źródło:#n.ścieżka”.
  function pathForNode(dataset, block, segments) {
    const segs = segments || [];
    const rest = segmentsToString(segs);
    const join = (head) => (rest ? (rest.startsWith('[') || head.endsWith(':') ? head + rest : `${head}.${rest}`) : head);
    if (!block) return rest;
    if (block.source === 'meta') {
      const first = segs[0];
      if (!first || first.key === undefined) return '';
      const key = first.key;
      const idx = segs[1] && segs[1].index !== undefined ? `[${segs[1].index}]` : '';
      const head = META_PREFIXES.includes(key.split(':')[0]) && key.includes(':') ? key : `meta:${key}`;
      return head + idx;
    }
    const prefixFor = { jsonld: 'jsonld', microdata: 'microdata', rdfa: 'rdfa', next: 'next', appjson: 'json', dataattr: 'data' };
    const sameSource = blocksOf(dataset, [block.source]);
    if (TYPED_SOURCES.includes(block.source)) {
      const type = typesOf(block.data)[0];
      if (type) {
        const all = objectsOfType(dataset, type, null);
        const k = all.findIndex((x) => x.block === block || x.block.id === block.id);
        if (k >= 0 && all[k].value === block.data) return join(k === 0 ? type : `${type}[${k}]`);
        const own = objectsOfType(dataset, type, block.source);
        const k2 = own.findIndex((x) => x.block.id === block.id);
        if (k2 >= 0) return join(`${prefixFor[block.source]}:${k2 === 0 ? type : `${type}[${k2}]`}`);
      }
    }
    if (block.source === 'next') return join('next:');
    if (block.source === 'appjson' && block.key && /^[A-Za-z0-9_-]{1,100}$/.test(block.key)) {
      const dup = sameSource.filter((b) => b.key === block.key).length > 1;
      if (!dup) return join(`json:${block.key}`);
    }
    const n = sameSource.findIndex((b) => b.id === block.id);
    return join(`${prefixFor[block.source] || block.source}:#${Math.max(0, n)}`);
  }

  // ---------------------------------------------------------------------------
  // Przechwycone odpowiedzi: szablon URL i cURL
  // ---------------------------------------------------------------------------

  const SENSITIVE_PARAM_RE = /^(access_?token|token|auth|authorization|api_?key|apikey|key|secret|signature|sig|session|sessionid|sid|password|passwd|pass|code|jwt|bearer|credentials?)$/i;

  // Grupowanie: bez zapytania i fragmentu; numery/UUID/hashe w ścieżce → {n}/{id}.
  function urlTemplate(url) {
    let u;
    try {
      u = new URL(url);
    } catch {
      return String(url || '').split('?')[0];
    }
    const parts = u.pathname.split('/').map((seg) => {
      if (/^\d+$/.test(seg)) return '{n}';
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(seg)) return '{id}';
      if (/^[0-9a-f]{16,}$/i.test(seg)) return '{id}';
      if (seg.length >= 20 && /\d/.test(seg) && /^[\w-]+$/.test(seg)) return '{id}';
      return seg;
    });
    return `${u.origin}${parts.join('/')}`;
  }

  function sensitiveParams(url) {
    try {
      return [...new URL(url).searchParams.keys()].filter((k) => SENSITIVE_PARAM_RE.test(k));
    } catch {
      return [];
    }
  }

  function shellQuote(s) {
    return `'${String(s).replace(/'/g, "'\\''")}'`;
  }

  // cURL BEZ nagłówków autoryzacyjnych i ciasteczek (wtyczka ich nie zna
  // i nie zapisuje) — tylko metoda i adres.
  function toCurl(entry) {
    const method = String((entry && entry.method) || 'GET').toUpperCase();
    const url = String((entry && entry.url) || '');
    return `curl ${method !== 'GET' ? `-X ${method} ` : ''}${shellQuote(url)} -H ${shellQuote('Accept: application/json')}`;
  }

  global.IonScrape.StructData = {
    LIMITS,
    SOURCES,
    TYPED_SOURCES,
    SOURCE_LABELS,
    META_PREFIXES,
    FORBIDDEN,
    isForbiddenKey,
    parseJsonText,
    stripWrappers,
    sanitizeJson,
    expandJsonLd,
    shortType,
    typesOf,
    canonical,
    byteSize,
    tokenize,
    segmentsToString,
    parsePath,
    normalizePath,
    resolveSegments,
    resolve,
    objectsOfType,
    toCellValue,
    fieldValue,
    listItems,
    resolveValue,
    itemsAt,
    findRecordArrays,
    flatten,
    flattenBlocks,
    flattenRecords,
    exportDataset,
    summarize,
    previewText,
    searchJson,
    pathForNode,
    urlTemplate,
    sensitiveParams,
    toCurl,
  };
})(typeof window !== 'undefined' ? window : self);
