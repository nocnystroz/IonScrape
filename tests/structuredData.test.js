/*
 * Dane strukturalne obok DOM-u (v0.1.40): PRAWDZIWE pliki wtyczki —
 * shared/structuredData.js (czysta logika), content/structuredData.js
 * (zbieranie z DOM), content/extractor.js (pola „ze struktury”),
 * content/content.js (STRUCT_COLLECT / STRUCT_VERIFY / COUNT_MATCHES),
 * shared/recipeSchema.js (schemat v7) i shared/recipeTransfer.js (import).
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const { suite, assertEqual, assertDeepEqual, assertTrue, check } = require('./helpers');

const ROOT = path.join(__dirname, '..');

const FILES = [
  'shared/messaging.js',
  'shared/strings.js',
  'shared/storage.js',
  'content/selectorEngine.js',
  'content/overlay.js',
  'content/listDetector.js',
  'shared/fieldTypes.js',
  'shared/structuredData.js',
  'content/structuredData.js',
  'content/extractor.js',
  'content/paginator.js',
  'content/pageCleaner.js',
  'content/htmlSnapshot.js',
  'content/pageGuard.js',
  'shared/extractors.js',
  'content/quickExtract.js',
  'shared/endpointSource.js',
  'shared/netHook.js',
  'content/netCapture.js',
  'content/content.js',
];

const PAGE = `<!doctype html><html lang="pl"><head>
  <title>Sklep — Kubek</title>
  <meta property="og:title" content="Kubek ceramiczny">
  <meta property="og:image" content="https://cdn.test/a.jpg">
  <meta property="og:image" content="https://cdn.test/b.jpg">
  <meta name="twitter:card" content="summary">
  <meta property="product:price:amount" content="49.90">
  <meta name="description" content="Najlepszy kubek">
  <meta name="csrf-token" content="SEKRET-123">
  <link rel="canonical" href="/kubek">
  <script type="application/ld+json">
  <!--
  {"@context":"https://schema.org","@type":"Product","name":"Kubek ceramiczny","sku":"K-1",
   "brand":{"@type":"Brand","name":"Ion"},
   "offers":[{"@type":"Offer","price":"1.234","priceCurrency":"PLN"},{"@type":"Offer","price":"59.00","priceCurrency":"EUR"}],
   "image":["https://cdn.test/1.jpg","https://cdn.test/2.jpg"],
   "description":"<img src=x onerror=alert(1)>"}
  -->
  </script>
  <script type="application/ld+json">[{"@type":"BreadcrumbList","itemListElement":[{"@type":"ListItem","position":1,"name":"Start"},{"@type":"ListItem","position":2,"name":"Kubki"}]},
    {"@context":"https://schema.org","@graph":[{"@type":"Organization","name":"Ion Sp. z o.o."},{"@type":"WebSite","name":"Sklep Ion"}]}]</script>
  <script type="application/ld+json">{"@type": "Thing", "name": "zepsuty", }</script>
  <script type="application/ld+json">{ to nie jest json </script>
  <script type="application/ld+json">{"@type":"Organization","name":"Ion Sp. z o.o."}</script>
  <script type="application/ld+json">{"@type":"ItemList","itemListElement":[
    {"@type":"ListItem","position":1,"item":{"@type":"Product","name":"Kubek A","offers":{"price":"10.50"}}},
    {"@type":"ListItem","position":2,"item":{"@type":"Product","name":"Kubek B","offers":{"price":"12"}}},
    {"@type":"ListItem","position":3,"item":{"@type":"Product","name":"Kubek C"}}]}</script>
  <script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"items":[{"id":7,"title":"N1"},{"id":8,"title":"N2"}],"__proto__":{"polluted":"tak"}}},"page":"/kubek"}</script>
  <script id="__NUXT_DATA__" type="application/json">[{"state":1},"x"]</script>
  <script>window.__NUXT__=(function(){window.__pwned=1;return {a:1}})()</script>
</head><body>
  <ul id="lista">
    <li class="it" itemscope itemtype="https://schema.org/Product">
      <span itemprop="name">Talerz</span>
      <a itemprop="url" href="/talerz">zobacz</a>
      <div itemprop="offers" itemscope itemtype="https://schema.org/Offer">
        <meta itemprop="price" content="19.99"><span itemprop="priceCurrency">PLN</span>
      </div>
      <div itemprop="brand" itemscope itemtype="https://schema.org/Brand"><span itemprop="name">Marka T</span></div>
    </li>
    <li class="it" itemscope itemtype="https://schema.org/Product">
      <span itemprop="name">Miska</span>
      <a itemprop="url" href="/miska">zobacz</a>
      <div itemprop="offers" itemscope itemtype="https://schema.org/Offer"><meta itemprop="price" content="29"></div>
    </li>
    <li class="it" itemscope itemtype="https://schema.org/Product"><span itemprop="name">Dzbanek</span></li>
  </ul>
  <div vocab="https://schema.org/" typeof="Event">
    <span property="name">Targi</span>
    <time property="startDate" datetime="2026-05-01">1 maja</time>
    <div property="location" typeof="Place"><span property="name">Hala A</span></div>
  </div>
  <div id="cfg" data-config='{"region":"pl","flags":[1,2]}' data-plain="abc"></div>
</body></html>`;

function loadFullPage(html = PAGE, url = 'https://sklep.test/kubek') {
  const dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true, url });
  const w = dom.window;
  w.console.log = () => {};
  if (!w.CSS || !w.CSS.escape) w.CSS = { escape: (s) => String(s).replace(/([^\w-])/g, '\\$1') };
  let listener = null;
  w.chrome = {
    runtime: { getManifest: () => ({ version: 't' }), sendMessage: () => {}, lastError: null, onMessage: { addListener: (fn) => { listener = fn; } } },
    storage: { local: { get: (k, cb) => cb({}), set: (o, cb) => cb && cb() }, session: { get: (k, cb) => cb({}), set: async () => {}, remove: async () => {} } },
  };
  for (const f of FILES) w.eval(fs.readFileSync(path.join(ROOT, f), 'utf8'));
  return { w, doc: w.document, IS: w.IonScrape, send: (msg) => new Promise((resolve) => { const keep = listener(msg, {}, resolve); if (keep !== true) setTimeout(() => resolve(undefined), 50); }) };
}

// Moduły czystej logiki bez DOM (jak w service workerze).
function loadPure(files) {
  const win = {};
  for (const f of files) new Function('window', 'self', fs.readFileSync(path.join(ROOT, f), 'utf8'))(win, win);
  return win.IonScrape;
}

module.exports = async function run() {
  const pure = loadPure(['shared/strings.js', 'shared/structuredData.js']);
  const SDp = pure.StructData;

  // ------------------------------------------------------------------
  suite('dane strukturalne — parsowanie tekstu JSON(-LD) bez wykonywania kodu');
  {
    assertDeepEqual(SDp.parseJsonText('<!-- {"a":1} -->').value, { a: 1 }, 'komentarz HTML <!-- --> wokół JSON-a');
    assertDeepEqual(SDp.parseJsonText('//<![CDATA[\n{"a":2}\n//]]>').value, { a: 2 }, 'CDATA (//<![CDATA[ … //]]>)');
    assertDeepEqual(SDp.parseJsonText('{"a":3};').value, { a: 3 }, 'końcowy średnik');
    const repaired = SDp.parseJsonText('{"a":"linia1\nlinia2", "b":[1,2,],}');
    assertTrue(repaired.ok && repaired.repaired && repaired.value.b.length === 2, 'surowa nowa linia w tekście i przecinki na końcu — naprawione');
    const bad = SDp.parseJsonText('{ to nie jest json');
    assertTrue(!bad.ok && typeof bad.error === 'string', 'błędny JSON → { ok:false, error } zamiast wyjątku');
    assertTrue(!SDp.parseJsonText('x'.repeat(2000), { maxBytes: 1000 }).ok, 'tekst ponad limit odrzucony bez parsowania');
    const js = SDp.parseJsonText('window.__x = (function(){ return 1 })()');
    assertTrue(!js.ok, 'kod JS nie jest „parsowany” (brak eval)');
  }

  suite('dane strukturalne — ścieżki: dot, [], [0], brak klucza, __proto__');
  {
    const obj = { offers: [{ price: '10', tags: ['a', 'b'] }, { price: '20' }], brand: { name: 'X' }, n: 0 };
    const rv = (p) => SDp.fieldValue(SDp.resolveValue(obj, p));
    assertEqual(rv('brand.name'), 'X', 'kropka');
    assertEqual(rv('offers[0].price'), '10', '[0]');
    assertEqual(rv('offers[-1].price'), '20', '[-1] = ostatni');
    assertEqual(rv('offers.price'), '10', 'klucz na tablicy → pierwsza wartość');
    assertEqual(rv('offers[].price'), '10 | 20', '[] → wszystkie, złączone „ | ”');
    assertEqual(rv('offers[0].tags[]'), 'a | b', '[] na końcu');
    assertEqual(rv('brand[0].name'), 'X', '[0] na obiekcie = sam obiekt (JSON-LD raz obiekt, raz tablica)');
    assertEqual(rv('brak.klucza'), null, 'brak klucza → null');
    assertEqual(rv('n'), 0, 'zero nie jest „puste”');
    assertEqual(rv('["brand"].name'), 'X', 'klucz w cudzysłowie');
    assertTrue(!SDp.parsePath('a.__proto__.b').ok, '__proto__ w ścieżce odrzucony');
    assertTrue(!SDp.parsePath('constructor.prototype').ok, 'constructor/prototype w ścieżce odrzucone');
    assertTrue(!SDp.parsePath('a[').ok, 'niezamknięty nawias → błąd');
    assertEqual(SDp.fieldValue(SDp.resolveValue(obj, 'constructor')), null, 'resolveValue nie zwraca konstruktora Object');
    assertEqual(SDp.parsePath('og:title').kind, 'meta', 'og:title → klucz meta');
    assertEqual(SDp.parsePath('meta:description').metaKey, 'description', 'meta:description');
    assertDeepEqual([SDp.parsePath('Product[1].name').type, SDp.parsePath('Product[1].name').typeIndex], ['Product', 1], 'Typ[1] = drugi obiekt typu');
    assertEqual(SDp.parsePath('jsonld:Product.name').source, 'jsonld', 'prefiks źródła');
    assertEqual(SDp.parsePath('next:props.pageProps').kind, 'block', 'next: → blok __NEXT_DATA__');
    assertEqual(SDp.parsePath('@page').kind, 'page', '@page = cała strona');
    assertEqual(SDp.parsePath('$.Name').kind, 'relative', '„$.” wymusza ścieżkę względną (klucz z wielkiej litery)');
    assertEqual(SDp.segmentsToString([{ key: 'a' }, { index: 0 }, { key: 'b c' }, { all: true }]), 'a[0]["b c"][]', 'segmenty → tekst');
  }

  suite('dane strukturalne — sanityzacja (prototyp, głębokość) i spłaszczanie');
  {
    const parsed = JSON.parse('{"a":1,"__proto__":{"polluted":"tak"},"constructor":{"prototype":{"polluted":"tak"}},"deep":[[[[1]]]]}');
    const s = SDp.sanitizeJson(parsed, { maxDepth: 3 });
    assertTrue(!Object.prototype.hasOwnProperty.call(s.value, '__proto__') && !Object.prototype.hasOwnProperty.call(s.value, 'constructor'), '__proto__/constructor usunięte z danych');
    assertEqual(s.dropped, 2, 'licznik odrzuconych kluczy');
    assertTrue(s.truncated && JSON.stringify(s.value.deep).includes('[…]'), 'limit głębokości obcina zagnieżdżenie');
    SDp.flatten(parsed);
    SDp.resolveValue(parsed, 'a');
    assertEqual({}.polluted, undefined, 'po sanityzacji/spłaszczaniu Object.prototype nie jest zanieczyszczony');
    const f = SDp.flatten({ name: 'K', offers: [{ price: 1 }, { price: 2 }], brand: { name: 'B' }, __proto__x: 1 }).values;
    assertDeepEqual(Object.keys(f), ['name', 'offers[0].price', 'offers[1].price', 'brand.name', '__proto__x'], 'ścieżki spłaszczenia: offers[0].price, brand.name');
    const rows = SDp.flattenRecords([{ a: 1, b: { c: 2 } }, { a: 3, d: [4] }]);
    assertDeepEqual(rows.columns, ['a', 'b.c', 'd[0]'], 'kolumny z unii rekordów');
    assertDeepEqual(rows.rows[1], { a: 3, 'b.c': '', 'd[0]': 4 }, 'brakujące wartości puste');
    assertEqual(SDp.urlTemplate('https://a.test/api/items/123/x?page=2&q=1'), 'https://a.test/api/items/{n}/x', 'szablon URL bez zapytania i numerów');
    assertEqual(SDp.toCurl({ method: 'GET', url: "https://a.test/x?q=it's" }), `curl 'https://a.test/x?q=it'\\''s' -H 'Accept: application/json'`, 'cURL: cytowanie i BEZ nagłówków autoryzacyjnych');
    assertDeepEqual(SDp.sensitiveParams('https://a.test/x?access_token=1&page=2&apiKey=3'), ['access_token', 'apiKey'], 'wykrywanie parametrów-tokenów w adresie');
    const arrays = SDp.findRecordArrays({ meta: { total: 2 }, data: { items: [{ id: 1 }, { id: 2 }], tags: ['x'] } });
    assertEqual(arrays[0].path, 'data.items[]', 'wykrywanie tablicy rekordów (tablica obiektów)');
  }

  // ------------------------------------------------------------------
  const ctx = loadFullPage();
  const { IS, send, w } = ctx;
  const SD = IS.StructData;
  const ds = IS.StructDom.collect(ctx.doc);

  suite('dane strukturalne — JSON-LD (tablica, @graph, błędy, wiele bloków, duplikaty)');
  {
    const jsonld = ds.blocks.filter((b) => b.source === 'jsonld');
    const types = jsonld.filter((b) => !b.error).map((b) => b.type);
    assertDeepEqual(types, ['Product', 'BreadcrumbList', 'Organization', 'WebSite', 'Thing', 'ItemList'], 'bloki: komentarz HTML, tablica, @graph rozwinięty, naprawiony JSON, wiele skryptów');
    assertEqual(ds.stats.duplicates, 1, 'identyczny blok (Organization) pominięty jako duplikat');
    assertEqual(jsonld.filter((b) => b.error).length, 1, 'zepsuty skrypt → blok z błędem (bez wyjątku)');
    assertTrue(ds.errors.some((e) => e.source === 'jsonld' && e.snippet.includes('to nie jest json')), 'błąd parsowania z fragmentem tekstu na liście błędów');
    assertEqual(jsonld[0].data.description, '<img src=x onerror=alert(1)>', 'tekst z HTML zostaje tekstem (render w panelu przez textContent)');
    assertTrue(jsonld[0].size > 100, 'rozmiar bloku');
  }

  suite('dane strukturalne — microdata (zagnieżdżone itemscope), RDFa lite, meta/OpenGraph');
  {
    const micro = ds.blocks.filter((b) => b.source === 'microdata');
    assertEqual(micro.length, 3, 'trzy elementy itemscope najwyższego poziomu (zagnieżdżone nie są osobnymi blokami)');
    const t = micro[0].data;
    assertEqual(t['@type'], 'Product', 'itemtype → @type');
    assertEqual(t.offers['@type'], 'Offer', 'zagnieżdżony itemscope = obiekt');
    assertEqual(t.offers.price, '19.99', '<meta itemprop content> w zagnieżdżonym obiekcie');
    assertEqual(t.url, 'https://sklep.test/talerz', 'href jako adres absolutny');
    assertEqual(t.brand.name, 'Marka T', 'właściwość zagnieżdżona nie „wycieka” do rodzica');
    assertTrue(!('name' in t.offers), 'nazwa marki nie trafiła do Offer');
    const rdfa = ds.blocks.find((b) => b.source === 'rdfa');
    assertDeepEqual([rdfa.type, rdfa.data.name, rdfa.data.startDate, rdfa.data.location.name], ['Event', 'Targi', '2026-05-01', 'Hala A'], 'RDFa lite: typeof/property, datetime, zagnieżdżony typeof');
    const meta = ds.blocks.find((b) => b.source === 'meta').data;
    assertEqual(meta['og:title'], 'Kubek ceramiczny', 'og:title');
    assertDeepEqual(meta['og:image'], ['https://cdn.test/a.jpg', 'https://cdn.test/b.jpg'], 'powtórzony og:image → tablica');
    assertEqual(meta['twitter:card'], 'summary', 'twitter:card');
    assertEqual(meta.canonical, 'https://sklep.test/kubek', 'canonical (absolutny)');
    assertTrue(!('csrf-token' in meta) && !JSON.stringify(ds).includes('SEKRET-123'), 'meta z tokenem CSRF pominięte');
    const da = ds.blocks.find((b) => b.source === 'dataattr');
    assertDeepEqual(da && da.data, { region: 'pl', flags: [1, 2] }, 'data-* z JSON (zwykłe data-* pominięte)');
  }

  suite('dane strukturalne — __NEXT_DATA__ i stany aplikacji BEZ wykonywania kodu');
  {
    const next = ds.blocks.find((b) => b.source === 'next');
    assertEqual(next.data.props.pageProps.items[1].title, 'N2', '__NEXT_DATA__ odczytany jako JSON');
    assertTrue(!Object.prototype.hasOwnProperty.call(next.data.props.pageProps, '__proto__'), '__proto__ z danych strony usunięty');
    assertEqual({}.polluted, undefined, 'prototyp nie zanieczyszczony');
    assertTrue(ds.blocks.some((b) => b.source === 'appjson' && b.key === '__NUXT_DATA__'), '<script type="application/json" id="__NUXT_DATA__"> jako blok');
    assertEqual(ds.stats.skippedJs, 1, 'window.__NUXT__ = … (kod JS) pominięty i policzony');
    assertEqual(w.__pwned, undefined, 'kod strony NIE został wykonany');
  }

  suite('dane strukturalne — rozwiązywanie ścieżek na zbiorze strony');
  {
    const v = (p, item) => SD.fieldValue(SD.resolve(ds, p, { item }));
    assertEqual(v('Product.name'), 'Kubek ceramiczny', 'Typ.ścieżka (JSON-LD przed microdata)');
    assertEqual(v('Product.offers.price'), '1.234', 'Product.offers.price → pierwsza oferta');
    assertEqual(v('Product.offers[1].priceCurrency'), 'EUR', 'offers[1]');
    assertEqual(v('Product[1].name'), 'Talerz', 'Product[1] = kolejny obiekt (microdata)');
    assertEqual(v('microdata:Product.name'), 'Talerz', 'prefiks źródła microdata:');
    assertEqual(v('jsonld:Organization.name'), 'Ion Sp. z o.o.', 'obiekt z @graph');
    assertEqual(v('og:title'), 'Kubek ceramiczny', 'og:title');
    assertEqual(v('og:image[1]'), 'https://cdn.test/b.jpg', 'og:image[1]');
    assertEqual(v('og:image[]'), 'https://cdn.test/a.jpg | https://cdn.test/b.jpg', 'og:image[] — wszystkie');
    assertEqual(v('meta:description'), 'Najlepszy kubek', 'meta:description');
    assertEqual(v('next:props.pageProps.items[].title'), 'N1 | N2', 'next: ścieżka w __NEXT_DATA__');
    assertEqual(v('json:__NUXT_DATA__[0].state'), 1, 'json:<id> — skrypt application/json po id');
    assertEqual(v('Event.location.name'), 'Hala A', 'RDFa');
    assertEqual(v('Nieznany.name'), null, 'nieznany typ → null');
    assertEqual(v('Product.__proto__'), null, '__proto__ → null (ścieżka odrzucona)');
    const items = SD.listItems(ds, 'ItemList.itemListElement[]');
    assertEqual(items.items.length, 3, 'lista ze struktury: ItemList.itemListElement[] → 3 elementy');
    assertEqual(v('item.name', items.items[1]), 'Kubek B', 'ścieżka względna do elementu listy');
    assertDeepEqual(SD.listItems(ds, '@page').items, [null], '@page = jeden wiersz');
    const block = ds.blocks.find((b) => b.source === 'microdata');
    assertEqual(SD.pathForNode(ds, block, [{ key: 'offers' }, { key: 'price' }]), 'Product[1].offers.price', 'ścieżka z węzła drzewa (drugi Product)');
    const meta = ds.blocks.find((b) => b.source === 'meta');
    assertEqual(SD.pathForNode(ds, meta, [{ key: 'og:title' }]), 'og:title', 'ścieżka z węzła meta');
    assertEqual(SD.pathForNode(ds, meta, [{ key: 'description' }]), 'meta:description', 'meta bez prefiksu → meta:');
    const next = ds.blocks.find((b) => b.source === 'next');
    assertEqual(SD.pathForNode(ds, next, [{ key: 'props' }, { key: 'page' }]), 'next:props.page', 'ścieżka next:');
    const flat = SD.flattenBlocks(ds.blocks);
    assertDeepEqual(flat.columns.slice(0, 2), ['Typ', 'Źródło'], 'eksport spłaszczony: kolumny Typ i Źródło');
    assertTrue(flat.columns.includes('offers[0].price') && flat.rows[0].Typ === 'Product', 'ścieżki offers[0].price w kolumnach, blok = wiersz');
  }

  suite('przepis — pola „ze struktury” w ekstrakcji (typy, czyszczenie, lista DOM + microdata, lista ze struktury, @page)');
  {
    const E = IS.Extractor;
    const RS = loadPure(['shared/fieldTypes.js', 'shared/structuredData.js', 'shared/endpointSource.js', 'shared/validation.js', 'shared/recipeSchema.js']).RecipeSchema;
    // Lista DOM (microdata w wierszu) + ścieżki względne i bezwzględne.
    const domRecipe = RS.toRunRecipe({
      list: { itemSelector: '#lista > li.it', selectorType: 'css' },
      fields: [
        { name: 'nazwa', selector: 'name', selectorType: 'struct' },
        { name: 'cena', selector: 'offers.price', selectorType: 'struct', type: 'price', typeOptions: { defaultCurrency: 'PLN', currencyMode: 'none' } },
        { name: 'tytul', selector: 'og:title', selectorType: 'struct', transform: { trim: true, findReplace: { find: 'Kubek', replace: 'KUBEK' } } },
        { name: 'css', selector: 'span', selectorType: 'css' },
      ],
    });
    const rows = E.extractCurrentPage(domRecipe);
    assertEqual(rows.length, 3, 'trzy wiersze DOM');
    assertDeepEqual([rows[0].nazwa, rows[0].cena, rows[1].cena, rows[2].cena], ['Talerz', 19.99, 29, null], 'ścieżka względna = microdata wiersza; typ „cena” na liczbie z JSON; brak wartości → null (jak brak elementu DOM)');
    assertEqual(rows[0].tytul, 'KUBEK ceramiczny', 'ścieżka bezwzględna (og:title) + czyszczenie (znajdź/zamień)');
    assertEqual(rows[0].css, 'Talerz', 'pole CSS działa obok pól ze struktury');

    // Lista ze struktury: wiersz = element ItemList.
    const listRecipe = RS.toRunRecipe({
      list: { itemSelector: 'ItemList.itemListElement[]', selectorType: 'struct' },
      fields: [
        { name: 'poz', selector: 'position', selectorType: 'struct', type: 'number' },
        { name: 'nazwa', selector: 'item.name', selectorType: 'struct' },
        { name: 'cena', selector: 'item.offers.price', selectorType: 'struct', type: 'number' },
        { name: 'sklep', selector: 'jsonld:Organization.name', selectorType: 'struct' },
      ],
    });
    const lrows = E.extractCurrentPage(listRecipe);
    assertDeepEqual(lrows.map((r) => [r.poz, r.nazwa, r.cena]), [[1, 'Kubek A', 10.5], [2, 'Kubek B', 12], [3, 'Kubek C', null]], 'wiersze z ItemList; typ liczba; brak wartości → null');
    assertEqual(lrows[2].sklep, 'Ion Sp. z o.o.', 'ścieżka bezwzględna w wierszu listy ze struktury');
    // Cała strona = jeden wiersz; „1.234” z JSON-LD = 1.234 (kropka dziesiętna schema.org), nie 1234.
    const pageRecipe = RS.toRunRecipe({
      list: { itemSelector: '@page', selectorType: 'struct' },
      fields: [
        { name: 'cena', selector: 'Product.offers.price', selectorType: 'struct', type: 'number' },
        { name: 'zdjecia', selector: 'Product.image[]', selectorType: 'struct' },
        { name: 'brak', selector: 'Product.nieistnieje', selectorType: 'struct', validation: { required: true } },
      ],
    });
    const prow = E.extractCurrentPage(pageRecipe);
    assertEqual(prow.length, 1, '@page → jeden wiersz');
    assertEqual(prow[0].cena, 1.234, 'liczba z JSON-LD bez pomyłki tysięcy');
    assertEqual(prow[0].zdjecia, 'https://cdn.test/1.jpg | https://cdn.test/2.jpg', '[] łączy wartości');
    const V = loadPure(['shared/fieldTypes.js', 'shared/validation.js']).Validation;
    const val = V.validateRows(prow, pageRecipe);
    assertTrue(val && val.rowIssues && val.rowIssues.length === 1, 'walidacja (wymagane) działa na polu ze struktury');

    const count = await send({ type: IS.MSG.COUNT_MATCHES, list: { itemSelector: 'ItemList.itemListElement[]', selectorType: 'struct' } });
    assertEqual(count.count, 3, 'COUNT_MATCHES dla listy ze struktury');
    const prev = await send({ type: IS.MSG.PREVIEW_REQUEST, recipe: listRecipe });
    assertEqual(prev.rows.length, 3, 'PREVIEW_REQUEST (podgląd w panelu) dla listy ze struktury');
  }

  suite('przepis — weryfikacja ścieżki „ze struktury” na kolejnych elementach (STRUCT_VERIFY)');
  {
    const MSG = IS.MSG;
    const ok = await send({ type: MSG.STRUCT_VERIFY, list: { itemSelector: 'ItemList.itemListElement[]', selectorType: 'struct' }, field: { selector: 'item.name', selectorType: 'struct' } });
    assertDeepEqual([ok.verified, ok.values, ok.available], [true, ['Kubek A', 'Kubek B', 'Kubek C'], 3], 'wartość w 3/3 elementach → zweryfikowane');
    const warn = await send({ type: MSG.STRUCT_VERIFY, list: { itemSelector: 'ItemList.itemListElement[]', selectorType: 'struct' }, field: { selector: 'item.offers.price', selectorType: 'struct' } });
    assertDeepEqual([warn.verified, warn.filled], [false, 2], 'brak wartości w 3. elemencie → ostrzeżenie');
    const dom = await send({ type: MSG.STRUCT_VERIFY, list: { itemSelector: '#lista > li.it', selectorType: 'css' }, field: { selector: 'name', selectorType: 'struct' } });
    assertTrue(dom.verified && dom.values[1] === 'Miska', 'lista DOM: microdata kolejnego wiersza');
    const abs = await send({ type: MSG.STRUCT_VERIFY, list: { itemSelector: '#lista > li.it', selectorType: 'css' }, field: { selector: 'og:title', selectorType: 'struct' } });
    assertTrue(abs.absolute, 'ścieżka bezwzględna oznaczona (ta sama wartość w każdym wierszu)');
    const bad = await send({ type: MSG.STRUCT_VERIFY, list: null, field: { selector: 'a.__proto__', selectorType: 'struct' } });
    assertEqual(bad.error, 'invalid-path', 'niepoprawna ścieżka zgłoszona');
    const col = await send({ type: MSG.STRUCT_COLLECT, listPath: 'ItemList.itemListElement[]' });
    assertTrue(col.dataset.blocks.length > 5 && col.itemCount === 3 && col.items[0].position === 1, 'STRUCT_COLLECT: zbiór + pierwsze elementy listy');
    const scoped = await send({ type: MSG.STRUCT_COLLECT, scopeSelector: '#lista' });
    assertTrue(scoped.dataset.blocks.every((b) => b.source === 'microdata') && scoped.dataset.blocks.length === 3, 'zakres „wskazany element”: tylko jego dane (bez meta)');
  }

  suite('schemat przepisu v7 — migracja v6 → v7, pola/listy „ze struktury”, endpoint, import');
  {
    const L = loadPure(['shared/fieldTypes.js', 'shared/computed.js', 'shared/structuredData.js', 'shared/endpointSource.js', 'shared/validation.js', 'shared/recipeSchema.js', 'shared/recipeTransfer.js']);
    const RS = L.RecipeSchema;
    const v6 = { schemaVersion: 6, name: 'stary', list: { itemSelector: 'li', selectorType: 'css' }, fields: [{ name: 'a', selector: '.a', selectorType: 'xpath', selectorXPath: '//a' }], validation: { pageGuard: true } };
    const mig = RS.migrate(JSON.parse(JSON.stringify(v6)));
    assertTrue(mig.schemaVersion === 10 && Object.prototype.hasOwnProperty.call(mig, 'endpoint') && mig.endpoint === null, 'krok migracji 6 → 7 dodaje „endpoint: null” (dalej do v10)');
    const m = RS.normalize(JSON.parse(JSON.stringify(v6)));
    assertDeepEqual([m.schemaVersion, m.endpoint, m.source, m.fields[0].selectorType, m.fields[0].selectorXPath], [10, null, 'list', 'xpath', '//a'], 'v6 → v10: endpoint null, pola CSS/XPath bez zmian');
    const weird = RS.normalize({ list: { itemSelector: 'li', selectorType: 'jquery' }, fields: [{ name: 'x', selectorType: 'eval', selector: 'a' }] });
    assertDeepEqual([weird.list.selectorType, weird.fields[0].selectorType], ['css', 'css'], 'nieznany typ selektora → css');
    const st = RS.normalize({ list: { itemSelector: '', selectorType: 'struct' }, fields: [{ name: 's', selectorType: 'struct', selector: '  Product.name  ', attribute: 'href', relative: { mode: 'afterLabel', label: 'x' } }] });
    assertDeepEqual([st.list.itemSelector, st.fields[0].selector, st.fields[0].attribute, st.fields[0].relative.mode], ['@page', 'Product.name', 'text', 'none'], 'pole ze struktury: ścieżka przycięta, atrybut/tryb względny wyzerowane, pusta lista → @page');
    const run = RS.toRunRecipe(st);
    assertDeepEqual([run.fields[0].selectorType, run.fields[0].selector, run.list.selectorType], ['struct', 'Product.name', 'struct'], 'toRunRecipe przenosi selectorType struct');
    const ep = RS.emptyEndpointRecipe({ url: 'https://sklep.test/api?page={n}', recordsPath: 'data.items[]', paging: { mode: 'page', delayMs: 10, maxPages: 999 } }, [{ name: 'n', selector: 'name' }]);
    const epn = RS.normalize(ep);
    assertDeepEqual([epn.source, epn.endpoint.paging.delayMs, epn.endpoint.paging.maxPages, epn.list.itemSelector, epn.fields[0].selectorType], ['endpoint', 500, 100, 'data.items[]', 'struct'], 'przepis endpoint: odstęp min. 500 ms, maks. 100 żądań, lista = ścieżka rekordów');
    assertTrue(RS.isRunnable(epn) && !RS.isRunnable({ ...epn, fields: [] }), 'isRunnable: endpoint wymaga adresu i pól');
    const epRun = RS.toRunRecipe(epn);
    assertTrue(epRun.endpoint.url.includes('{n}') && epRun.pagination.enabled === false, 'toRunRecipe: konfiguracja endpointu, bez paginacji DOM');
    assertTrue(!JSON.stringify(RS.cloneForSave(epn)).includes('"rows"'), 'przepis zapisuje konfigurację, nie dane');

    const RT = L.RecipeTransfer;
    const file = JSON.stringify({ format: 'ionscrape-recipes', schemaVersion: 7, recipes: [
      { hostname: 'sklep.test', recipe: { schemaVersion: 7, name: 'ep', source: 'endpoint', endpoint: { url: 'https://sklep.test/api?page={n}', recordsPath: 'items[]', paging: { mode: 'page' } }, fields: [{ name: 'a', selectorType: 'struct', selector: 'name' }, { name: 'b', selectorType: 'struct', selector: 'x.__proto__.y' }] } },
      { hostname: 'sklep.test', recipe: { schemaVersion: 6, name: 'zly', source: 'endpoint', endpoint: { url: 'javascript:alert(1)' }, fields: [{ name: 'a', selectorType: 'struct', selector: 'name' }] } },
    ] });
    const imp = RT.parseImport(file);
    assertTrue(imp.ok && imp.items.length === 2, 'import pliku z przepisami v7');
    const r0 = imp.items[0].recipe;
    assertDeepEqual([r0.source, r0.endpoint.url, r0.fields[0].selectorType, r0.fields[1].selector], ['endpoint', 'https://sklep.test/api?page={n}', 'struct', ''], 'import: endpoint + pola struct; ścieżka z __proto__ wyczyszczona');
    assertEqual(imp.items[1].recipe.source, 'list', 'endpoint z adresem javascript: odrzucony (przepis wraca do „list”)');
    assertEqual({}.polluted, undefined, 'import nie zanieczyszcza prototypu');
  }
};

module.exports.loadFullPage = loadFullPage;
module.exports.PAGE = PAGE;
module.exports.FILES = FILES;
