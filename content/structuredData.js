/*
 * IonScrape — dane strukturalne strony: część DOM (content script, v0.1.40).
 *
 * Zbiera bloki danych obecne w źródle strony — TYLKO czytając tekst i
 * atrybuty, bez wykonywania jakiegokolwiek kodu strony:
 *  - JSON-LD (<script type="application/ld+json">, tablice, @graph, błędy
 *    parsowania tolerowane i raportowane, duplikaty pomijane),
 *  - microdata (itemscope/itemprop/itemtype, zagnieżdżone itemscope),
 *  - RDFa lite (vocab/typeof/property — prosty zakres),
 *  - meta: OpenGraph/Twitter Card/article:/product:, name=description itd.
 *    (bez meta z tokenami CSRF/nonce),
 *  - stany aplikacji z <script type="application/json"> (np. __NEXT_DATA__,
 *    __NUXT_DATA__) — wyłącznie JSON.parse na tekście; skrypty JS typu
 *    „window.__NUXT__=…” są pomijane (wymagałyby wykonania kodu),
 *  - atrybuty data-* zawierające JSON (z limitem liczby i rozmiaru).
 * Wszystko przechodzi przez StructData.sanitizeJson (limity, bez
 * __proto__/constructor/prototype). Czysta logika ścieżek, spłaszczania
 * i rozwiązywania: shared/structuredData.js.
 *
 * Zakres: dokument tej ramki albo wskazany element (wtedy bez meta).
 * Otwarte shadow rooty są przeszukiwane (Selector.collectElementsDeep).
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};
  // Napisy UI (shared/strings.js; leniwie — moduł bywa ładowany bez niego w testach).
  const tr = (k, ...a) => (global.IonScrape && global.IonScrape.t ? global.IonScrape.t(k, ...a) : k);

  const LIMITS = {
    maxScriptBytes: 4 * 1024 * 1024,
    maxTotalBytes: 12 * 1024 * 1024,
    maxBlocks: 300,
    maxDataAttr: 30,
    maxDataAttrBytes: 100 * 1024,
    maxMicroDepth: 20,
    maxMicroItems: 200,
    maxTextLength: 5000,
  };
  const SENSITIVE_META_RE = /(csrf|xsrf|token|nonce|secret|session|password|api[-_]?key)/i;
  const MEDIA_SRC = ['AUDIO', 'EMBED', 'IFRAME', 'IMG', 'SOURCE', 'TRACK', 'VIDEO'];
  const HREF_TAGS = ['A', 'AREA', 'LINK'];

  function SD() {
    return global.IonScrape.StructData;
  }

  function text(el) {
    return String((el && el.textContent) || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, LIMITS.maxTextLength);
  }

  function absUrl(raw, el) {
    const v = String(raw || '').trim();
    if (!v) return '';
    try {
      return new URL(v, (el && el.ownerDocument && el.ownerDocument.baseURI) || document.baseURI).href;
    } catch {
      return v;
    }
  }

  function allElements(root) {
    const Sel = global.IonScrape.Selector;
    const start = root && root.nodeType === 9 ? root.documentElement : root;
    if (!start) return [];
    if (Sel && Sel.collectElementsDeep) {
      try {
        return Sel.collectElementsDeep(start);
      } catch {
        /* zwykły DOM niżej */
      }
    }
    return [start, ...start.querySelectorAll('*')];
  }

  function scriptType(el) {
    return String(el.getAttribute('type') || '')
      .toLowerCase()
      .split(';')[0]
      .trim();
  }

  // ---------- microdata ----------

  function microValue(el) {
    const tag = el.tagName;
    if (tag === 'META') return el.getAttribute('content') || '';
    if (MEDIA_SRC.includes(tag)) return absUrl(el.getAttribute('src'), el);
    if (HREF_TAGS.includes(tag)) return absUrl(el.getAttribute('href'), el);
    if (tag === 'OBJECT') return absUrl(el.getAttribute('data'), el);
    if (tag === 'DATA' || tag === 'METER') return el.getAttribute('value') || text(el);
    if (tag === 'TIME') return el.getAttribute('datetime') || text(el);
    if (el.hasAttribute('content')) return el.getAttribute('content');
    return text(el);
  }

  function addProp(obj, name, value) {
    if (SD().isForbiddenKey(name)) return;
    if (!Object.prototype.hasOwnProperty.call(obj, name)) obj[name] = value;
    else if (Array.isArray(obj[name])) obj[name].push(value);
    else obj[name] = [obj[name], value];
  }

  function microTypes(el) {
    return String(el.getAttribute('itemtype') || '')
      .split(/\s+/)
      .filter(Boolean)
      .map((t) => SD().shortType(t));
  }

  function parseMicroItem(scopeEl, depth = 0) {
    const item = {};
    const types = microTypes(scopeEl);
    if (types.length) item['@type'] = types.length === 1 ? types[0] : types;
    if (scopeEl.hasAttribute('itemid')) item['@id'] = scopeEl.getAttribute('itemid');
    if (depth > LIMITS.maxMicroDepth) return item;
    const visit = (parent) => {
      for (const child of parent.children) {
        const props = child.hasAttribute('itemprop') ? child.getAttribute('itemprop').split(/\s+/).filter(Boolean) : [];
        const nested = child.hasAttribute('itemscope');
        if (props.length) {
          const value = nested ? parseMicroItem(child, depth + 1) : microValue(child);
          for (const p of props) addProp(item, p, value);
        }
        // Zagnieżdżony itemscope ma własne właściwości — nie schodzimy w niego.
        if (!nested) visit(child);
      }
    };
    visit(scopeEl);
    return item;
  }

  // ---------- RDFa lite ----------

  function rdfaName(raw) {
    return String(raw || '')
      .trim()
      .split(/\s+/)[0]
      .replace(/^[a-z]+:/i, '')
      .replace(/^https?:\/\/(www\.)?schema\.org\//i, '');
  }

  function rdfaValue(el) {
    if (el.hasAttribute('content')) return el.getAttribute('content');
    if (el.hasAttribute('resource')) return absUrl(el.getAttribute('resource'), el);
    if (HREF_TAGS.includes(el.tagName) && el.hasAttribute('href')) return absUrl(el.getAttribute('href'), el);
    if (MEDIA_SRC.includes(el.tagName) && el.hasAttribute('src')) return absUrl(el.getAttribute('src'), el);
    if (el.tagName === 'TIME' && el.hasAttribute('datetime')) return el.getAttribute('datetime');
    return text(el);
  }

  function parseRdfaItem(scopeEl, depth = 0) {
    const item = {};
    const types = String(scopeEl.getAttribute('typeof') || '')
      .split(/\s+/)
      .filter(Boolean)
      .map(rdfaName);
    if (types.length) item['@type'] = types.length === 1 ? types[0] : types;
    if (scopeEl.hasAttribute('resource')) item['@id'] = scopeEl.getAttribute('resource');
    if (depth > LIMITS.maxMicroDepth) return item;
    const visit = (parent) => {
      for (const child of parent.children) {
        const prop = child.hasAttribute('property') ? rdfaName(child.getAttribute('property')) : '';
        const nested = child.hasAttribute('typeof');
        if (prop) addProp(item, prop, nested ? parseRdfaItem(child, depth + 1) : rdfaValue(child));
        if (!nested) visit(child);
      }
    };
    visit(scopeEl);
    return item;
  }

  // ---------- meta ----------

  function collectMeta(doc) {
    const data = {};
    const add = (k, v) => {
      const key = String(k || '').trim();
      if (!key || key.length > 100 || SENSITIVE_META_RE.test(key) || SD().isForbiddenKey(key)) return;
      const val = String(v == null ? '' : v).slice(0, LIMITS.maxTextLength);
      if (!Object.prototype.hasOwnProperty.call(data, key)) data[key] = val;
      else if (Array.isArray(data[key])) data[key].push(val);
      else data[key] = [data[key], val];
    };
    if (doc.title) add('title', doc.title.trim());
    for (const m of doc.querySelectorAll('meta[property], meta[name], meta[itemprop]')) {
      if (m.closest('[itemscope]')) continue; // to są właściwości microdata
      const key = m.getAttribute('property') || m.getAttribute('name');
      if (!key) continue;
      const lower = key.toLowerCase();
      if (['viewport', 'theme-color', 'color-scheme', 'referrer', 'format-detection'].includes(lower)) continue;
      add(/^[a-z]+:/i.test(key) ? key : lower, m.getAttribute('content'));
    }
    const canonical = doc.querySelector('link[rel~="canonical"][href]');
    if (canonical) add('canonical', absUrl(canonical.getAttribute('href'), canonical));
    const lang = doc.documentElement && doc.documentElement.getAttribute('lang');
    if (lang) add('lang', lang);
    return data;
  }

  // ---------- zbieranie ----------

  function collect(root, opts = {}) {
    const S = SD();
    const doc = root && root.nodeType === 9 ? root : (root && root.ownerDocument) || document;
    const scope = root && root.nodeType === 1 ? root : doc;
    const isWholeDoc = scope === doc;
    const blocks = [];
    const errors = [];
    const stats = { jsonld: 0, microdata: 0, rdfa: 0, meta: 0, next: 0, appjson: 0, dataattr: 0, duplicates: 0, errors: 0, skippedJs: 0, truncated: 0 };
    const seen = new Set();
    let total = 0;
    let n = 0;

    const addBlock = (source, value, extra = {}) => {
      if (blocks.length >= LIMITS.maxBlocks) {
        stats.truncated++;
        return null;
      }
      const clean = S.sanitizeJson(value);
      const canon = S.canonical(clean.value);
      const dupKey = `${source === 'meta' ? 'meta' : 'data'}|${canon}`;
      if (seen.has(dupKey)) {
        stats.duplicates++;
        return null;
      }
      seen.add(dupKey);
      const size = S.byteSize(canon);
      let data = clean.value;
      let truncated = clean.truncated;
      if (total + size > LIMITS.maxTotalBytes) {
        data = null;
        truncated = true;
        stats.truncated++;
      } else total += size;
      const types = S.typesOf(data);
      const b = {
        id: `b${++n}`,
        source,
        type: extra.type || types[0] || '',
        types,
        label: extra.label || '',
        key: extra.key || '',
        data,
        size,
        truncated,
        error: data === null && truncated ? tr('cxSdTotalLimit') : null,
      };
      blocks.push(b);
      stats[source] = (stats[source] || 0) + 1;
      return b;
    };

    const els = allElements(scope);

    // JSON-LD i skrypty JSON (stany aplikacji)
    for (const el of els) {
      if (el.tagName !== 'SCRIPT') continue;
      const type = scriptType(el);
      const id = el.id || '';
      if (type === 'application/ld+json') {
        const res = S.parseJsonText(el.textContent, { maxBytes: LIMITS.maxScriptBytes });
        if (!res.ok) {
          stats.errors++;
          errors.push({ source: 'jsonld', message: res.error, snippet: String(el.textContent || '').trim().slice(0, 120) });
          blocks.push({ id: `b${++n}`, source: 'jsonld', type: '', types: [], label: tr('cxSdParseError'), key: '', data: null, size: (el.textContent || '').length, error: res.error });
          continue;
        }
        for (const item of S.expandJsonLd(res.value)) addBlock('jsonld', item, { label: res.repaired ? tr('cxSdRepaired') : '' });
        continue;
      }
      const isJson = type === 'application/json' || (type.endsWith('+json') && type !== 'application/ld+json');
      if (isJson) {
        const res = S.parseJsonText(el.textContent, { maxBytes: LIMITS.maxScriptBytes });
        const source = id === '__NEXT_DATA__' ? 'next' : 'appjson';
        if (!res.ok) {
          stats.errors++;
          errors.push({ source, message: res.error, snippet: String(el.textContent || '').trim().slice(0, 120) });
          continue;
        }
        addBlock(source, res.value, { type: id || type, key: id, label: id ? `#${id}` : type });
        continue;
      }
      // Skrypty JS ze stanem (window.__NUXT__ = …) — świadomie pomijane:
      // odczyt wymagałby wykonania kodu strony.
      if ((!type || type.includes('javascript')) && /^\s*window\.__[A-Z_]+__\s*=/.test(String(el.textContent || '').slice(0, 200))) stats.skippedJs++;
    }

    // microdata: elementy itemscope najwyższego poziomu (bez itemprop)
    let microCount = 0;
    for (const el of els) {
      if (microCount >= LIMITS.maxMicroItems) break;
      if (!el.hasAttribute || !el.hasAttribute('itemscope') || el.hasAttribute('itemprop')) continue;
      microCount++;
      addBlock('microdata', parseMicroItem(el), { label: (el.getAttribute('itemtype') || '').slice(0, 120) });
    }

    // RDFa lite: typeof bez property
    let rdfaCount = 0;
    for (const el of els) {
      if (rdfaCount >= LIMITS.maxMicroItems) break;
      if (!el.hasAttribute || !el.hasAttribute('typeof') || el.hasAttribute('property')) continue;
      rdfaCount++;
      addBlock('rdfa', parseRdfaItem(el), { label: (el.getAttribute('typeof') || '').slice(0, 120) });
    }

    // meta (tylko dla całego dokumentu)
    if (isWholeDoc && opts.meta !== false) {
      const meta = collectMeta(doc);
      if (Object.keys(meta).length) addBlock('meta', meta, { type: 'Meta', label: 'OpenGraph / Twitter / meta' });
    }

    // data-* z JSON
    if (opts.dataAttributes !== false) {
      let dn = 0;
      for (const el of els) {
        if (dn >= LIMITS.maxDataAttr) break;
        if (!el.attributes) continue;
        for (const attr of el.attributes) {
          if (dn >= LIMITS.maxDataAttr) break;
          if (!attr.name.startsWith('data-')) continue;
          const v = attr.value;
          if (!v || v.length < 2 || v.length > LIMITS.maxDataAttrBytes) continue;
          const c = v.trimStart()[0];
          if (c !== '{' && c !== '[') continue;
          const res = S.parseJsonText(v, { maxBytes: LIMITS.maxDataAttrBytes });
          if (!res.ok || res.value === null || typeof res.value !== 'object') continue;
          dn++;
          addBlock('dataattr', res.value, { type: attr.name, label: `<${el.tagName.toLowerCase()} ${attr.name}>` });
        }
      }
    }

    return { version: 1, url: (doc.location && doc.location.href) || '', title: doc.title || '', scope: isWholeDoc ? 'page' : 'element', blocks, stats, errors: errors.slice(0, 50) };
  }

  // Microdata/RDFa wiersza listy DOM: element sam z itemscope albo pierwszy
  // potomek z itemscope (ścieżki względne pola „ze struktury”).
  function itemDataOf(el) {
    if (!el || el.nodeType !== 1) return null;
    const S = SD();
    let scope = el.hasAttribute('itemscope') ? el : el.querySelector('[itemscope]');
    if (scope) return S.sanitizeJson(parseMicroItem(scope)).value;
    scope = el.hasAttribute('typeof') ? el : el.querySelector('[typeof]');
    if (scope) return S.sanitizeJson(parseRdfaItem(scope)).value;
    return null;
  }

  // Wartość „surowa” pola ze struktury dla wiersza DOM albo elementu JSON.
  // cache: { dataset } — zbiór danych strony liczony raz na ekstrakcję.
  function fieldRaw(field, cache, { item, element } = {}) {
    const S = SD();
    const p = S.parsePath(field.selector);
    if (!p.ok) return null;
    let ctxItem = item;
    if (ctxItem === undefined && p.kind === 'relative' && element) ctxItem = itemDataOf(element);
    if (p.kind !== 'relative' && p.kind !== 'page' && !cache.dataset) cache.dataset = collect(document);
    return S.fieldValue(S.resolve(cache.dataset, p, { item: ctxItem === undefined ? null : ctxItem }));
  }

  global.IonScrape.StructDom = { LIMITS, collect, parseMicroItem, parseRdfaItem, collectMeta, itemDataOf, fieldRaw };
})(window);
