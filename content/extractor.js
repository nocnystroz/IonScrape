/*
 * IonScrape — silnik ekstrakcji: dla danego przepisu (recipe) zbiera
 * wszystkie pasujące elementy listy i wyciąga z nich wartości pól.
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};

  function resolveList(recipe) {
    if (!recipe.list || !recipe.list.itemSelector) return [];
    // Lista „ze struktury” (v0.1.40) nie ma elementów DOM — jej wiersze daje
    // structItems(); tu (podświetlenie, paginacja, weryfikacja DOM) = brak.
    if (recipe.list.selectorType === 'struct') return [];
    if (recipe.list.selectorType === 'xpath') {
      try {
        const result = document.evaluate(
          recipe.list.itemSelector,
          document,
          null,
          XPathResult.ORDERED_NODE_SNAPSHOT_TYPE,
          null
        );
        const nodes = [];
        for (let i = 0; i < result.snapshotLength; i++) nodes.push(result.snapshotItem(i));
        return nodes;
      } catch {
        return [];
      }
    }
    try {
      // querySelectorAllDeep: obsługuje też selektory przez granicę shadow
      // DOM ("host >>> li.item"); zwykły CSS działa jak querySelectorAll.
      return global.IonScrape.Selector.querySelectorAllDeep(recipe.list.itemSelector, document);
    } catch {
      return [];
    }
  }

  function resolveFieldElement(container, field) {
    if (field.selectorType === 'struct') return null;
    if (field.selectorType === 'xpath') {
      try {
        return global.IonScrape.Selector.resolveXPath(field.selector, container);
      } catch {
        return null;
      }
    }
    if (!field.selector || field.selector === ':scope') return container;
    try {
      return global.IonScrape.Selector.querySelectorDeep(field.selector, container);
    } catch {
      return null;
    }
  }

  // Proste, deterministyczne czyszczenie/transformacja wartości pola —
  // stosowane PO wyciągnięciu wartości z DOM, przed typem pola. Logika żyje
  // w shared/fieldTypes.js (wspólna z polami obliczanymi w service workerze).
  function applyTransform(value, transform) {
    return global.IonScrape.FieldTypes.applyTransform(value, transform);
  }

  // ---------- Selektor względny ----------

  function normText(s) {
    return String(s || '').replace(/\s+/g, ' ').trim();
  }

  const BLOCK_TAGS = new Set(['DIV', 'P', 'LI', 'TR', 'TD', 'TH', 'DT', 'DD', 'SECTION', 'ARTICLE', 'TABLE', 'UL', 'OL', 'DL', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6']);
  const COLON_RE = /^\s*[:：]/;

  // Czy tekst elementu zaczyna się od etykiety? Zwraca resztę tekstu po
  // etykiecie (string, może być pusty) albo null. Etykieta z dwukropkiem
  // („Cena:”) wymaga dwukropka; bez niego wystarczy granica słowa.
  function afterLabelText(text, label) {
    const t = normText(text);
    const raw = normText(label);
    const hadColon = /[:：]$/.test(raw);
    const l = raw.replace(/[\s:：]+$/, '');
    if (!l || t.length < l.length || t.slice(0, l.length).toLowerCase() !== l.toLowerCase()) return null;
    const r = t.slice(l.length);
    if (r === '') return '';
    if (COLON_RE.test(r)) return r.replace(/^\s*[:：]\s*/, '');
    if (!hadColon && /^[\s\-–—]/.test(r)) return r.replace(/^[\s\-–—]+/, '');
    return null;
  }

  // „Tekst po etykiecie”: w obrębie wiersza (albo elementu wskazanego
  // selektorem) szuka NAJGŁĘBSZEGO elementu, którego tekst zaczyna się od
  // etykiety (wielkość liter bez znaczenia), i zwraca to, co stoi po niej:
  // resztę tekstu tego elementu („<li>Cena: 12 zł</li>”), tekst zaraz za
  // nim („<b>Cena:</b> 12 zł<br>”), następny element-brat (<dt>→<dd>,
  // <span>→<span>) albo następny brat rodzica (<td><b>Cena</b></td><td>…).
  // Zwraca { text } albo { el } (wtedy działa też atrybut href/src) albo null.
  function resolveAfterLabel(scope, label) {
    if (!scope || !normText(label)) return null;
    let best = null;
    let bestRest = null;
    const walker = scope.ownerDocument.createTreeWalker(scope, 1 /* SHOW_ELEMENT */);
    for (let el = scope; el; el = walker.nextNode()) {
      if (best && !best.contains(el)) break; // pierwsze trafienie wygrywa, schodzimy tylko w głąb
      const rest = afterLabelText(el.textContent, label);
      if (rest !== null) {
        best = el;
        bestRest = rest;
      }
    }
    if (!best) return null;
    if (bestRest) return { text: bestRest };
    // Tekst/element bezpośrednio za elementem etykiety (do <br> albo bloku).
    let after = '';
    for (let n = best.nextSibling; n; n = n.nextSibling) {
      if (n.nodeType === 3) {
        after += n.textContent;
        continue;
      }
      if (n.nodeType !== 1) continue;
      if (n.tagName === 'BR' || BLOCK_TAGS.has(n.tagName) || normText(after).replace(/^[:：\-–—]/, '').trim()) break;
      return { el: n };
    }
    after = normText(after).replace(/^[:：\-–—]\s*/, '');
    if (after) return { text: after };
    if (best.nextElementSibling) return { el: best.nextElementSibling };
    for (let p = best.parentElement; p && p !== scope && scope.contains(p); p = p.parentElement) {
      if (p.nextElementSibling) return { el: p.nextElementSibling };
    }
    return null;
  }

  // N-ty brat (offset > 0: następny, < 0: poprzedni) elementu.
  function siblingAt(el, offset) {
    let cur = el;
    const n = Math.abs(offset || 1);
    for (let i = 0; i < n && cur; i++) cur = offset < 0 ? cur.previousElementSibling : cur.nextElementSibling;
    return cur || null;
  }

  // Dane strukturalne (v0.1.40): liczby w zapisie kanonicznym JSON
  // („1234.5”) zamieniamy na liczbę PRZED typem — inaczej tryb „auto”
  // przeczytałby „1.234” jako tysiące (schema.org używa kropki dziesiętnej).
  function structCanonical(raw, field) {
    if (typeof raw === 'number') return ['number', 'price', 'percent'].includes(field.type) ? raw : String(raw);
    if (typeof raw === 'boolean') return String(raw);
    if (typeof raw === 'string' && ['number', 'price', 'percent'].includes(field.type) && /^-?\d+(\.\d+)?$/.test(raw.trim())) return Number(raw.trim());
    return raw;
  }

  function structRaw(field, cache, where) {
    const SDD = global.IonScrape.StructDom;
    if (!SDD) return null;
    return structCanonical(SDD.fieldRaw(field, cache, where), field);
  }

  // Elementy listy „ze struktury” (JSON) dla przepisu z list.selectorType 'struct'.
  function structItems(recipe, cache) {
    const SD = global.IonScrape.StructData;
    const SDD = global.IonScrape.StructDom;
    if (!SD || !SDD) return [];
    if (!cache.dataset) cache.dataset = SDD.collect(document);
    return SD.listItems(cache.dataset, recipe.list.itemSelector).items;
  }

  // Wartość „surowa” pola (przed czyszczeniem i typem).
  function rawFieldValue(container, field, cache) {
    const Sel = global.IonScrape.Selector;
    if (field.selectorType === 'struct') return structRaw(field, cache || {}, { element: container });
    const rel = field.relative && field.relative.mode !== 'none' ? field.relative : null;
    const wantsImage = field.attribute === 'image' || (field.type === 'image' && (!field.attribute || field.attribute === 'src' || field.attribute === 'text'));
    let el;
    if (rel && rel.mode === 'afterLabel') {
      const scope = field.selector && field.selector !== ':scope' ? resolveFieldElement(container, field) : container;
      const hit = resolveAfterLabel(scope, rel.label);
      if (!hit) return null;
      if (hit.text !== undefined) return hit.text;
      el = hit.el;
    } else {
      el = resolveFieldElement(container, field);
      if (el && rel && rel.mode === 'nextSibling') el = siblingAt(el, rel.offset);
    }
    if (!el) return null;
    if (wantsImage) {
      const QX = global.IonScrape.QuickExtract;
      const url = QX && QX.bestImageUrl ? QX.bestImageUrl(el) : Sel.extractValue(el, 'src');
      return url || null;
    }
    const attr = field.attribute === 'image' ? 'src' : field.attribute;
    // Tryb względny wskazuje zwykle „pojemnik” wartości (<dd>, <td>, brat) —
    // atrybut (href/src/…) bierzemy wtedy z pierwszego potomka, który go ma.
    if (rel && attr && !['text', 'html'].includes(attr) && el.hasAttribute && !el.hasAttribute(attr)) {
      let inner = null;
      try {
        inner = el.querySelector(`[${CSS.escape(attr)}]`);
      } catch {
        inner = null;
      }
      if (inner) el = inner;
    }
    return Sel.extractValue(el, attr);
  }

  // Zwraca tablicę obiektów { [field.name]: wartość } dla bieżącego stanu DOM.
  // Pola obliczane (kind 'computed') są pomijane — liczy je service worker
  // / panel (shared/computed.js) po zebraniu wszystkich pól.
  function extractCurrentPage(recipe) {
    // Przepis typu „table” (tryb tabeli zapisany jako przepis): wiersze
    // tabeli wskazanej selektorem w list.itemSelector — logika w
    // content/quickExtract.js (rozwijanie colspan/rowspan, nagłówki).
    const PL = global.IonScrape.PageLayer;
    const skipHidden = !!(recipe && recipe.layer && recipe.layer.skipHidden && PL);
    if (recipe && recipe.source === 'table') {
      const QX = global.IonScrape.QuickExtract;
      if (!QX) return [];
      // Wiersze ukryte regułą warstwy liczą się jako widoczne, chyba że
      // przepis ma „pomijaj ukryte regułą” (content/pageLayer.js).
      return PL ? PL.withCollectSkip(skipHidden, () => QX.extractTableRowsForRecipe(recipe)) : QX.extractTableRowsForRecipe(recipe);
    }
    // Przepis „endpoint JSON” (v0.1.40): synchronicznie tylko z pamięci
    // podręcznej ostatniej odpowiedzi (content/netCapture.js) — żądania
    // wykonuje ENDPOINT_PAGE / ENDPOINT_PREVIEW, nie ekstrakcja DOM.
    if (recipe && recipe.source === 'endpoint') {
      const EP = global.IonScrape.EndpointPage;
      return EP ? EP.cachedRows(recipe) : [];
    }
    const FT = global.IonScrape.FieldTypes;
    const cache = {}; // zbiór danych strukturalnych liczony raz na stronę
    const fields = (recipe.fields || []).filter((f) => f && f.kind !== 'computed' && FT.isSafeFieldName(f.name));
    const ctx = { baseUrl: document.baseURI || location.href, now: Date.now() };
    const isStructList = !!(recipe.list && recipe.list.selectorType === 'struct');
    let items = isStructList ? structItems(recipe, cache) : resolveList(recipe);
    // „Warstwa nad stroną”: domyślnie ukrywanie dotyczy TYLKO widoku —
    // elementy ukryte regułą pomijamy wyłącznie na życzenie (layer.skipHidden).
    if (skipHidden && !isStructList) items = items.filter((el) => !PL.isHiddenByRule(el));
    return items.map((item) => {
      const row = {};
      for (const field of fields) {
        let raw;
        try {
          if (isStructList) raw = field.selectorType === 'struct' ? structRaw(field, cache, { item }) : null;
          else raw = rawFieldValue(item, field, cache);
        } catch {
          raw = null;
        }
        FT.setFieldValue(row, field, FT.processValue(raw, field, ctx));
      }
      return row;
    });
  }

  function rowFingerprint(row, keyFields) {
    const keys = keyFields && keyFields.length ? keyFields : Object.keys(row);
    return keys.map((k) => String(row[k] ?? '')).join('||');
  }

  global.IonScrape.Extractor = { resolveList, resolveFieldElement, extractCurrentPage, rowFingerprint, applyTransform, resolveAfterLabel, siblingAt, rawFieldValue, structItems, structCanonical };
})(window);
