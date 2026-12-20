/*
 * Testy DOM-owej części „Szybkiego wyciągania” i trybu tabeli
 * (content/quickExtract.js + content.js) na PRAWDZIWYCH plikach wtyczki
 * w jsdom: e-maile/telefony/linki/obrazy z całej strony i ze wskazanego
 * elementu, otwarty shadow DOM, tabele HTML z thead/tfoot/colspan/rowspan,
 * zagnieżdżone, ukryte wiersze, role ARIA, display:table, wybór tabeli
 * kliknięciem, oraz przepis typu „table” uruchamiany przez service worker
 * (zadanie w tle i partia URL-i) na fałszywej przeglądarce.
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const { suite, assertEqual, assertDeepEqual, assertTrue } = require('./helpers');
const { createFakeBrowser, loadServiceWorker, FAST_CONFIG, waitFor } = require('./fakeBrowser');

const ROOT = path.join(__dirname, '..');
const FILES = [
  'shared/messaging.js',
  'shared/strings.js',
  'shared/storage.js',
  'content/selectorEngine.js',
  'content/overlay.js',
  'content/listDetector.js',
  'shared/fieldTypes.js',
  'content/extractor.js',
  'content/paginator.js',
  'content/pageCleaner.js',
  'content/htmlSnapshot.js',
  'shared/extractors.js',
  'content/quickExtract.js',
  'content/content.js',
];

const cfEncode = (email, key) =>
  key.toString(16).padStart(2, '0') + [...email].map((c) => (c.charCodeAt(0) ^ key).toString(16).padStart(2, '0')).join('');

const PAGE = `
<header>
  <a href="mailto:Biuro@Firma.pl?subject=Zapytanie">Napisz do nas</a>
  <a href="tel:+48600700800">600 700 800</a>
</header>
<main>
  <p>Kontakt: sklep@firma.pl, tel. (22) 123 45 67.</p>
  <p>NIP 123-456-78-90 · REGON 123 456 789 · Data 12.05.2024 · 00-950 Warszawa · Cena 600 700 800 zł</p>
  <p>Grafika: logo@2x.png</p>
  <p>Obfuskacja: jan [at] firma [dot] pl</p>
  <a class="__cf_email__" href="/cdn-cgi/l/email-protection" data-cfemail="${cfEncode('ukryty@firma.pl', 0x42)}">[email&#160;protected]</a>
  <a href="/cdn-cgi/l/email-protection#${cfEncode('cf2@firma.pl', 0x17)}">e-mail</a>
  <nav>
    <a href="/o-nas">O nas</a>
    <a href="https://partner.pl/oferta" rel="nofollow" target="_blank">Partner</a>
    <a href="#top">Do góry</a>
    <a href="javascript:void(0)">Menu</a>
    <a href="/o-nas">O nas (stopka)</a>
    <a href="https://www.przyklad.test/kontakt#formularz"><img src="/i/k.png" alt="Kontakt"></a>
  </nav>
  <img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" data-src="/img/lazy.jpg" alt="leniwy">
  <img src="/img/small.jpg" srcset="/img/s.jpg 300w, /img/l.jpg 1200w" alt="duży" width="300" height="200">
  <picture>
    <source srcset="/img/p.webp 800w, /img/p2.webp 1600w" type="image/webp">
    <img src="/img/p.jpg" alt="obraz picture">
  </picture>
  <img src="/img/pixel.gif" width="1" height="1" alt="">
  <img src="/img/icon.png" width="16" height="16" alt="ikona">
  <img src="data:image/png;base64,iVBORw0KGgo=" alt="osadzony" width="200" height="200">
  <img src="/img/dup.jpg" alt="" width="100" height="100">
  <img src="/img/dup.jpg" alt="powtórka" width="100" height="100">
  <div class="hero" style="background-image: url('/img/bg.jpg')">tło</div>

  <table id="t1">
    <caption>Cennik</caption>
    <thead><tr><th>Produkt</th><th>Cena</th></tr></thead>
    <tfoot><tr><td>Suma</td><td>150</td></tr></tfoot>
    <tbody>
      <tr><td><a href="/p/1">Buty</a> <br>sportowe</td><td>100</td></tr>
      <tr><td>Czapka<table id="inner"><tr><td>X</td><td>Y</td></tr><tr><td>Z</td><td>W</td></tr></table></td><td>50</td></tr>
      <tr style="display:none"><td>Ukryty</td><td>0</td></tr>
    </tbody>
  </table>

  <table id="t2">
    <tr><th>Region</th><th colspan="2">Sprzedaż</th></tr>
    <tr><td rowspan="2">Północ</td><td>10</td><td>20</td></tr>
    <tr><td>11</td><td>21</td></tr>
  </table>

  <div role="table" aria-label="Godziny otwarcia" id="aria">
    <div role="rowgroup">
      <div role="row"><span role="columnheader">Dzień</span><span role="columnheader">Godziny</span></div>
    </div>
    <div role="rowgroup">
      <div role="row"><span role="cell">Pn</span><span role="cell">8–16</span></div>
      <div role="row"><span role="cell">Wt</span><span role="cell" aria-colspan="1">8–18</span></div>
    </div>
  </div>

  <table role="presentation" id="layout"><tr><td>układ</td><td>strony</td></tr></table>

  <div id="css" style="display:table">
    <div style="display:table-row"><div style="display:table-cell">K1</div><div style="display:table-cell">K2</div></div>
    <div style="display:table-row"><div style="display:table-cell">v1</div><div style="display:table-cell">v2</div></div>
  </div>

  <section id="footer"><p>Stopka: stopka@firma.pl, infolinia 801 100 200</p><a href="https://social.pl/firma">FB</a></section>
  <contact-card></contact-card>
</main>`;

function buildShadow(doc) {
  const host = doc.querySelector('contact-card');
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `<p>Napisz: cien@firma.pl, tel. 501 502 503</p>
    <a href="https://shadow.pl/">Shadow</a>
    <img src="/img/shadow.jpg" alt="z cienia">
    <table class="sh"><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>`;
}

function loadPage(html, build) {
  const dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true, url: 'https://przyklad.test/strona' });
  const w = dom.window;
  w.console.log = () => {};
  if (!w.CSS || !w.CSS.escape) w.CSS = { escape: (s) => String(s).replace(/([^\w-])/g, '\\$1') };
  let listener = null;
  w.chrome = {
    runtime: { getManifest: () => ({ version: 't' }), sendMessage: () => {}, lastError: null, onMessage: { addListener: (fn) => { listener = fn; } } },
    storage: { local: { get: (k, cb) => cb({}), set: (o, cb) => cb && cb() }, session: { get: (k, cb) => cb({}), set: async () => {}, remove: async () => {} } },
  };
  if (build) build(w.document, w);
  for (const f of FILES) w.eval(fs.readFileSync(path.join(ROOT, f), 'utf8'));
  return {
    w,
    doc: w.document,
    IS: w.IonScrape,
    send: (msg) => new Promise((resolve) => listener(msg, {}, resolve)),
    clickOn(el) {
      w.document.elementFromPoint = () => el;
      // composed: prawdziwe kliknięcie przechodzi przez granicę shadow DOM.
      el.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true, composed: true, clientX: 1, clientY: 1 }));
    },
  };
}

function tablePage(rows) {
  return `<h1>Kursy</h1><table id="kursy"><thead><tr><th>Waluta</th><th>Kurs</th></tr></thead><tbody>${rows
    .map(([a, b]) => `<tr><td>${a}</td><td>${b}</td></tr>`)
    .join('')}</tbody></table>`;
}

module.exports = async function run() {
  const ctx = loadPage(PAGE, buildShadow);
  const { IS, doc, send } = ctx;
  const QX = IS.QuickExtract;
  const MSG = IS.MSG;

  // ------------------------------------------------------------------
  suite('szybkie wyciąganie — e-maile ze strony (mailto, tekst, Cloudflare, shadow DOM)');
  {
    const res = await send({ type: MSG.QUICK_EXTRACT, kind: 'emails', options: {} });
    const emails = res.rows.map((r) => r['E-mail']);
    assertDeepEqual(
      emails.slice().sort(),
      ['biuro@firma.pl', 'cf2@firma.pl', 'cien@firma.pl', 'sklep@firma.pl', 'stopka@firma.pl', 'ukryty@firma.pl'],
      'komplet adresów: mailto (bez ?subject, małe litery), tekst, Cloudflare (data-cfemail i #hash), shadow DOM'
    );
    assertTrue(!emails.includes('logo@2x.png'), 'logo@2x.png odrzucone');
    assertTrue(!emails.includes('jan@firma.pl'), 'obfuskacja domyślnie wyłączona');
    assertEqual(res.rows.find((r) => r['E-mail'] === 'biuro@firma.pl').Źródło, 'mailto', 'źródło „mailto” dla linku');
    assertEqual(res.rows.find((r) => r['E-mail'] === 'ukryty@firma.pl').Źródło, 'cloudflare', 'źródło „cloudflare”');
    assertTrue(res.stats.odrzucone >= 1, 'licznik odrzuconych kandydatów');
    assertDeepEqual(res.columns, QX.COLUMNS.emails, 'kolumny wyniku');
    const on = await send({ type: MSG.QUICK_EXTRACT, kind: 'emails', options: { obfuscated: true } });
    assertTrue(on.rows.some((r) => r['E-mail'] === 'jan@firma.pl' && r.Źródło === 'obfuskacja'), 'po włączeniu: „jan [at] firma [dot] pl” rozpoznany');
  }

  suite('szybkie wyciąganie — telefony (tel:, tekst, odrzucanie dat/NIP/kwot)');
  {
    const res = await send({ type: MSG.QUICK_EXTRACT, kind: 'phones' });
    const nums = res.rows.map((r) => r.Telefon).sort();
    assertDeepEqual(nums, ['+48221234567', '+48501502503', '+48600700800', '+48801100200'], 'telefony z tel:, tekstu i shadow DOM; bez NIP/REGON/daty/kodu/kwoty');
    const mob = res.rows.find((r) => r.Telefon === '+48600700800');
    assertEqual(mob.Wystąpień, 2, 'ten sam numer z tel: i z tekstu linku — jeden wiersz, 2 wystąpienia');
    assertTrue(/tel:/.test(mob.Źródło) && /tekst/.test(mob.Źródło), 'źródła połączone');
    assertTrue(mob['Zapis oryginalny'].includes('600 700 800'), 'zapis oryginalny obok znormalizowanego');
    assertTrue(res.stats.odrzucone >= 4, `odrzucone liczby policzone (${res.stats.odrzucone})`);
  }

  suite('szybkie wyciąganie — linki (typ, rel/target, kotwica, filtr, deduplikacja)');
  {
    const res = await send({ type: MSG.QUICK_EXTRACT, kind: 'links', options: {} });
    const byUrl = Object.fromEntries(res.rows.map((r) => [r.URL, r]));
    assertEqual(byUrl['https://przyklad.test/o-nas'].Typ, 'wewnętrzny', 'względny link → absolutny, wewnętrzny');
    assertEqual(byUrl['https://przyklad.test/o-nas'].Wystąpień, 2, 'duplikat linku zliczony, jeden wiersz');
    assertEqual(byUrl['https://partner.pl/oferta'].Typ, 'zewnętrzny', 'inna domena → zewnętrzny');
    assertEqual(byUrl['https://partner.pl/oferta'].rel, 'nofollow', 'rel');
    assertEqual(byUrl['https://partner.pl/oferta'].target, '_blank', 'target');
    assertEqual(byUrl['https://www.przyklad.test/kontakt#formularz'].Kotwica, 'formularz', 'kotwica w osobnej kolumnie');
    assertEqual(byUrl['https://www.przyklad.test/kontakt#formularz'].Tekst, 'Kontakt', 'link-obrazek: tekst z alt');
    assertTrue(!!byUrl['https://shadow.pl/'], 'link z shadow DOM');
    assertTrue(!res.rows.some((r) => /^(javascript|mailto|tel):/.test(r.URL) || r.Typ === 'kotwica'), 'domyślnie bez #, javascript:, mailto:, tel:');
    const ext = await send({ type: MSG.QUICK_EXTRACT, kind: 'links', options: { scope: 'external' } });
    assertTrue(ext.rows.length > 0 && ext.rows.every((r) => r.Typ === 'zewnętrzny'), 'filtr „tylko zewnętrzne”');
    const all = await send({ type: MSG.QUICK_EXTRACT, kind: 'links', options: { skipSpecial: false } });
    assertTrue(all.rows.some((r) => r.Typ === 'mailto') && all.rows.some((r) => r.Typ === 'kotwica'), 'bez filtra specjalne linki są w wyniku');
  }

  suite('szybkie wyciąganie — obrazy (srcset, picture, lazy data-src, małe, data:)');
  {
    const res = await send({ type: MSG.QUICK_EXTRACT, kind: 'images', options: {} });
    const urls = res.rows.map((r) => r.URL);
    assertTrue(urls.includes('https://przyklad.test/img/lazy.jpg'), 'leniwy obraz: adres z data-src zamiast placeholdera data:');
    assertTrue(urls.includes('https://przyklad.test/img/l.jpg') && !urls.includes('https://przyklad.test/img/s.jpg'), 'srcset: największy wariant (1200w)');
    assertTrue(urls.includes('https://przyklad.test/img/p2.webp'), '<picture><source>: największy wariant');
    assertTrue(!urls.some((u) => /pixel\.gif|icon\.png/.test(u)), 'piksel 1×1 i ikona 16×16 pominięte');
    assertTrue(!urls.some((u) => u.startsWith('data:')), 'osadzone data: URI pominięte');
    assertTrue(urls.includes('https://przyklad.test/img/shadow.jpg'), 'obraz z shadow DOM');
    assertTrue(!urls.includes('https://przyklad.test/img/bg.jpg'), 'tło CSS domyślnie pominięte');
    const big = res.rows.find((r) => r.URL === 'https://przyklad.test/img/l.jpg');
    assertEqual(big.Alt, 'duży', 'alt');
    assertEqual(big.Szerokość, 300, 'rozmiar z atrybutów, gdy naturalny nieznany');
    assertEqual(big.Źródło, 'srcset', 'źródło wariantu');
    const all = await send({ type: MSG.QUICK_EXTRACT, kind: 'images', options: { skipSmall: false, skipDataUri: false, cssBackgrounds: true } });
    const all2 = all.rows.map((r) => r.URL);
    assertTrue(all2.includes('https://przyklad.test/img/bg.jpg'), 'tło CSS po włączeniu opcji');
    assertTrue(all2.some((u) => u.startsWith('data:image/png')) && all2.some((u) => /pixel\.gif/.test(u)), 'bez filtrów: data: i piksel zostają');
    const dup = res.rows.filter((r) => r.URL === 'https://przyklad.test/img/dup.jpg');
    assertTrue(dup.length === 1 && dup[0].Wystąpień === 2 && dup[0].Alt === 'powtórka', 'ten sam obraz dwa razy → jeden wiersz, licznik 2, alt uzupełniony');
  }

  suite('szybkie wyciąganie — zakres „wskazany element” i wybór kliknięciem');
  {
    const p = send({ type: MSG.QUICK_PICK, target: 'scope' });
    ctx.clickOn(doc.querySelector('#footer p'));
    const pick = await p;
    assertTrue(!!pick.selector && pick.label.startsWith('<p'), `wskazany element → selektor i etykieta (${pick.label})`);
    const sec = await send({ type: MSG.QUICK_EXTRACT, kind: 'emails', scopeSelector: '#footer' });
    assertDeepEqual(sec.rows.map((r) => r['E-mail']), ['stopka@firma.pl'], 'e-maile tylko ze wskazanego elementu');
    const secLinks = await send({ type: MSG.QUICK_EXTRACT, kind: 'links', scopeSelector: '#footer' });
    assertDeepEqual(secLinks.rows.map((r) => r.URL), ['https://social.pl/firma'], 'linki tylko ze wskazanego elementu');
    const shadowSel = IS.Selector.getCssSelector(doc.querySelector('contact-card').shadowRoot.querySelector('p'));
    const sh = await send({ type: MSG.QUICK_EXTRACT, kind: 'phones', scopeSelector: shadowSel });
    assertDeepEqual(sh.rows.map((r) => r.Telefon), ['+48501502503'], 'zakres wewnątrz shadow DOM (selektor „host >>> element”)');
    const gone = await send({ type: MSG.QUICK_EXTRACT, kind: 'emails', scopeSelector: '#nie-ma' });
    assertEqual(gone.error, 'scope-not-found', 'zniknięty element zakresu → czytelny błąd');
    const p2 = send({ type: MSG.QUICK_PICK, target: 'scope' });
    doc.dispatchEvent(new ctx.w.KeyboardEvent('keydown', { key: 'Escape' }));
    assertTrue((await p2).cancelled, 'Esc anuluje wskazywanie');
  }

  // ------------------------------------------------------------------
  suite('tryb tabeli — wykrycie wszystkich tabel (HTML, zagnieżdżone, ARIA, CSS, shadow DOM)');
  {
    const res = await send({ type: MSG.QUICK_TABLES, options: {} });
    const bySel = Object.fromEntries(res.tables.map((x) => [x.selector, x]));
    assertTrue(!!bySel['#t1'] && !!bySel['#t2'] && !!bySel['#inner'] && !!bySel['#aria'] && !!bySel['#css'], 'wykryte: 2 tabele HTML, zagnieżdżona, role ARIA, display:table');
    assertTrue(!bySel['#layout'], 'tabela role="presentation" (układ strony) pominięta');
    const sh = res.tables.find((x) => x.inShadow);
    assertTrue(!!sh && sh.selector.includes('>>>'), 'tabela z shadow DOM (selektor przez host)');
    assertEqual(bySel['#t1'].caption, 'Cennik', 'podpis z <caption>');
    assertEqual(bySel['#t1'].rows, 3, 'liczba wierszy danych t1 (bez ukrytego, z tfoot, bez wierszy tabeli zagnieżdżonej)');
    assertEqual(bySel['#t1'].cols, 2, 'liczba kolumn t1');
    assertTrue(bySel['#t1'].preview.startsWith('Buty sportowe'), `pierwszy wiersz w podglądzie („${bySel['#t1'].preview}”)`);
    assertEqual(bySel['#inner'].depth, 1, 'tabela zagnieżdżona oznaczona');
    assertEqual(bySel['#aria'].kind, 'aria', 'rodzaj „aria”');
    assertEqual(bySel['#aria'].caption, 'Godziny otwarcia', 'podpis z aria-label');
    assertEqual(bySel['#css'].kind, 'css', 'rodzaj „css”');
    const scoped = await send({ type: MSG.QUICK_TABLES, scopeSelector: '#t1', options: {} });
    assertDeepEqual(scoped.tables.map((x) => x.selector), ['#t1', '#inner'], 'zakres = wskazany element (tabela i jej zagnieżdżona)');
  }

  suite('tryb tabeli — dane tabel: thead/tfoot, rowspan/colspan, ukryte, zagnieżdżone, linki');
  {
    const res = await send({ type: MSG.QUICK_TABLE_DATA, selectors: ['#t1', '#t2', '#aria', '#css', '#nie-ma'], options: { keepLinks: true } });
    const [t1, t2, aria, css, missing] = res.tables;
    assertDeepEqual(t1.columns, ['Produkt', 'Produkt (link)', 'Cena', '__sekcja'], 'nagłówki z thead, kolumna linku, __sekcja (bo jest tfoot)');
    assertDeepEqual(t1.rows.map((r) => r.Produkt), ['Buty sportowe', 'Czapka', 'Suma'], 'tfoot na końcu, ukryty wiersz pominięty, <br> → spacja');
    assertEqual(t1.rows[1].Produkt, 'Czapka', 'tekst komórki BEZ wierszy tabeli zagnieżdżonej');
    assertEqual(t1.rows[0]['Produkt (link)'], 'https://przyklad.test/p/1', 'link z komórki jako absolutny URL');
    assertEqual(t1.rows[2].__sekcja, 'tfoot', 'wiersz stopki oznaczony');
    assertEqual(t1.name, 'Cennik', 'nazwa tabeli z <caption>');
    assertDeepEqual(t2.columns, ['Region', 'Sprzedaż', 'Sprzedaż_2'], 'pierwszy wiersz z <th> = nagłówek; colspan → zduplikowana nazwa z sufiksem');
    assertDeepEqual(t2.rows.map((r) => [r.Region, r.Sprzedaż, r.Sprzedaż_2]), [['Północ', '10', '20'], ['Północ', '11', '21']], 'rowspan rozwinięty');
    assertDeepEqual(aria.rows, [{ Dzień: 'Pn', Godziny: '8–16' }, { Dzień: 'Wt', Godziny: '8–18' }], 'tabela z ról ARIA (columnheader/cell)');
    assertDeepEqual(css.rows.map((r) => r['Kolumna 1']), ['K1', 'v1'], 'tabela display:table bez nagłówka → Kolumna N');
    assertEqual(missing.error, 'not-found', 'brakująca tabela zgłoszona osobno');
    const withHidden = await send({ type: MSG.QUICK_TABLE_DATA, selectors: ['#t1'], options: { skipHidden: false } });
    assertTrue(withHidden.tables[0].rows.some((r) => r.Produkt === 'Ukryty'), 'opcja: ukryte wiersze mogą zostać');
    const first = await send({ type: MSG.QUICK_TABLE_DATA, selectors: ['#css'], options: { header: 'first' } });
    assertDeepEqual(first.tables[0].columns, ['K1', 'K2'], 'przełącznik „pierwszy wiersz to nagłówek”');
    const sh = (await send({ type: MSG.QUICK_TABLES, options: {} })).tables.find((x) => x.inShadow);
    const shData = await send({ type: MSG.QUICK_TABLE_DATA, selectors: [sh.selector], options: {} });
    assertDeepEqual(shData.tables[0].rows, [{ A: '1', B: '2' }], 'dane tabeli z shadow DOM');
  }

  suite('tryb tabeli — wskazanie tabeli kliknięciem');
  {
    const p = send({ type: MSG.QUICK_PICK, target: 'table', options: {} });
    ctx.clickOn(doc.querySelector('#t2 td'));
    const res = await p;
    assertEqual(res.table && res.table.selector, '#t2', 'klik w komórkę → najbliższa tabela');
    const p2 = send({ type: MSG.QUICK_PICK, target: 'table', options: {} });
    ctx.clickOn(doc.querySelector('#inner td'));
    assertEqual((await p2).table.selector, '#inner', 'klik w zagnieżdżoną tabelę → TA tabela, nie zewnętrzna');
    const p3 = send({ type: MSG.QUICK_PICK, target: 'table', options: {} });
    ctx.clickOn(doc.querySelector('#aria [role=cell]'));
    assertEqual((await p3).table.selector, '#aria', 'klik w komórkę ARIA');
    const p4 = send({ type: MSG.QUICK_PICK, target: 'table', options: {} });
    ctx.clickOn(doc.querySelector('header a'));
    assertEqual((await p4).error, 'no-table', 'klik poza tabelą → komunikat');
    const p5 = send({ type: MSG.QUICK_PICK, target: 'table', options: {} });
    ctx.clickOn(doc.querySelector('contact-card').shadowRoot.querySelector('td'));
    assertTrue(((await p5).table || {}).inShadow, 'klik w tabelę w shadow DOM (przez granicę shadow)');
  }

  suite('tryb tabeli — przepis „table” w silniku (extractCurrentPage)');
  {
    // RecipeSchema nie jest częścią content scriptu — postać uruchomieniową
    // (jak z toRunRecipe) podajemy wprost.
    const rows = IS.Extractor.extractCurrentPage({ source: 'table', list: { itemSelector: '#t2', selectorType: 'css' }, table: { header: 'auto' }, fields: [] });
    assertEqual(rows.length, 2, 'Extractor.extractCurrentPage dla przepisu „table” zwraca wiersze tabeli');
    assertEqual(IS.Paginator.listSignature({ itemSelector: '#t2', selectorType: 'css' }).split('|')[0], '1', 'sygnatura listy = jedna tabela (paginacja/pętle działają jak dla listy)');
    const none = IS.Extractor.extractCurrentPage({ source: 'table', list: { itemSelector: '#brak' }, table: {}, fields: [] });
    assertEqual(none.length, 0, 'brak tabeli → 0 wierszy, bez wyjątku');
    const listRows = IS.Extractor.extractCurrentPage({ list: { itemSelector: '#t2 tr', selectorType: 'css' }, fields: [{ name: 'a', selector: 'td', attribute: 'text' }] });
    assertEqual(listRows.length, 3, '(kontrola) zwykły przepis listy działa jak dotąd');
  }

  ctx.w.close();

  // ------------------------------------------------------------------
  suite('tryb tabeli — przepis „table” w tle (service worker) i na liście URL-i');
  {
    const ORIGIN = 'https://kantor.test/*';
    const pages = {
      'https://kantor.test/a': tablePage([['EUR', '4,30'], ['USD', '3,95']]),
      'https://kantor.test/b': tablePage([['CHF', '4,50']]),
    };
    const browser = createFakeBrowser({ pages, granted: [ORIGIN] });
    const { IS: SW, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const R = SW.RecipeSchema;
    const edit = R.emptyTableRecipe({ selector: '#kursy', header: 'auto', caption: 'Kursy' });
    edit.name = 'Kursy walut';
    assertTrue(R.isRunnable(edit), 'przepis „table” jest uruchamialny bez pól');
    assertTrue(!R.isRunnable(R.emptyRecipe()), '(kontrola) pusty przepis listy nie jest uruchamialny');
    const run = R.toRunRecipe(edit);
    assertEqual(run.list.itemSelector, '#kursy', 'postać uruchomieniowa: selektor tabeli jako kontener');
    assertEqual(run.source, 'table', 'postać uruchomieniowa niesie typ źródła');
    assertEqual(run.dedupe.enabled, false, 'tabela: bez deduplikacji (identyczne wiersze są legalne)');
    const tabId = await browser.openTab('https://kantor.test/a');
    const res = await SW.TaskRunner.startTask({ recipe: run, startUrl: 'https://kantor.test/a', tabId, recipeId: edit.id, recipeName: edit.name, hostname: 'kantor.test', source: 'manual' });
    assertTrue(!!res.task, `zadanie w tle wystartowało (${res.error || 'ok'})`);
    await waitFor(async () => SW.Tasks.isFinal(await SW.Tasks.getTask(res.task.id)), 8000);
    await SW.TaskRunner.idle();
    const task = await SW.Tasks.getTask(res.task.id);
    const rows = await SW.Tasks.getRows(res.task.id);
    assertEqual(task.status, 'done', 'zadanie „table” kończy się statusem done');
    assertDeepEqual(rows, [{ Waluta: 'EUR', Kurs: '4,30' }, { Waluta: 'USD', Kurs: '3,95' }], 'wiersze tabeli zebrane w tle');
    const hist = await SW.History.listRuns();
    assertEqual(hist[0].rowCount, 2, 'przebieg przepisu „table” w historii');

    const b = await SW.TaskRunner.startBatch({
      recipe: run,
      urls: ['https://kantor.test/a', 'https://kantor.test/b'],
      settings: { concurrency: 2, delayMs: 0, maxRetries: 0, limit: 500, dedupeScope: 'global', includeSourceColumn: true },
      recipeId: edit.id,
      recipeName: edit.name,
      hostname: 'kantor.test',
      source: 'manual',
    });
    assertTrue(!!b.task, `partia z przepisem „table” wystartowała (${b.error || 'ok'})`);
    await waitFor(async () => SW.Tasks.isFinal(await SW.Tasks.getTask(b.task.id)), 10000);
    await SW.TaskRunner.idle();
    const bRows = await SW.Tasks.getRows(b.task.id);
    assertEqual(bRows.length, 3, 'partia: wiersze tabel z obu adresów');
    assertTrue(bRows.every((r) => r.__zrodlo), 'partia: kolumna __zrodlo jak dla zwykłych przepisów');
    cleanup();
  }
};

// Dla tests/quickPanel.test.js: ta sama strona testowa z PRAWDZIWYM content scriptem.
module.exports.loadPage = loadPage;
module.exports.PAGE = PAGE;
module.exports.buildShadow = buildShadow;
