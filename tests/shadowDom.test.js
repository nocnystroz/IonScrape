/*
 * Testy obsługi otwartego Shadow DOM w silniku selektorów, ekstraktorze,
 * wykrywaniu list i overlayu. Strony testowe budują shadow rooty przez
 * attachShadow({mode:'open'}) — tak jak komponenty webowe w praktyce.
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const { suite, assertEqual, assertTrue } = require('./helpers');

const ROOT = path.join(__dirname, '..');
const FILES = [
  'shared/messaging.js',
  'shared/storage.js',
  'content/selectorEngine.js',
  'content/overlay.js',
  'content/listDetector.js',
  'shared/fieldTypes.js',
  'content/extractor.js',
  'content/paginator.js',
  'content/content.js',
];

// Ładuje content scripty W KONTEKŚCIE okna jsdom (window.eval) — gołe
// identyfikatory rozwiązują się do globalnych tej strony.
function loadPage(html, build) {
  const dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true, url: 'https://przyklad.test/' });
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
  };
}

module.exports = async function run() {
  suite('shadow DOM — selektory przez granicę shadow root (" >>> ")');

  {
    // Lista w JEDNYM shadow root komponentu <product-list>.
    const { doc, IS } = loadPage('<div id="app"><product-list></product-list></div>', (d) => {
      const host = d.querySelector('product-list');
      const root = host.attachShadow({ mode: 'open' });
      root.innerHTML = `<ul class="items">
        <li class="item"><span class="name">Alfa</span><b class="price">10</b></li>
        <li class="item"><span class="name">Beta</span><b class="price">20</b></li>
        <li class="item"><span class="name">Gamma</span><b class="price">30</b></li>
      </ul>`;
    });
    const S = IS.Selector;
    const root = doc.querySelector('product-list').shadowRoot;
    const second = root.querySelectorAll('li.item')[1];

    const sel = S.getCssSelector(second.querySelector('.name'));
    assertTrue(sel.includes(' >>> '), `selektor elementu w shadow DOM jest łańcuchem przez host („${sel}”)`);
    assertEqual(S.querySelectorDeep(sel, doc), second.querySelector('.name'), 'selektor rozwiązuje się z powrotem do tego samego elementu');
    assertEqual(doc.querySelectorAll('.name').length, 0, '(kontrola) zwykły querySelectorAll NIE widzi wnętrza shadow root');

    const { itemEl, matches } = IS.ListDetector.inferContainer(second.querySelector('.name'));
    assertEqual(matches.length, 3, 'wykrywanie listy działa wewnątrz shadow root');
    const itemSel = S.ensureRepeatableSelector(S.getCssSelector(itemEl), itemEl, 3);
    assertEqual(S.querySelectorAllDeep(itemSel, doc).length, 3, `selektor kontenera łapie całą listę w shadow DOM („${itemSel}”)`);

    const field = S.getScopedCssSelector(itemEl, itemEl.querySelector('.price'));
    const rows = IS.Extractor.extractCurrentPage({
      list: { itemSelector: itemSel, selectorType: 'css' },
      fields: [
        { name: 'nazwa', selector: S.getScopedCssSelector(itemEl, itemEl.querySelector('.name')), selectorType: 'css', attribute: 'text' },
        { name: 'cena', selector: field, selectorType: 'css', attribute: 'text' },
      ],
    });
    assertEqual(rows.map((r) => `${r.nazwa}:${r.cena}`).join(','), 'Alfa:10,Beta:20,Gamma:30', 'ekstrakcja z listy w shadow DOM');
    assertEqual(S.getXPath(second), null, 'XPath dla elementu w shadow DOM = null (XPath nie przechodzi przez shadow root)');
  }

  {
    // Każdy element listy to OSOBNY host (<product-card>) z własnym shadow root.
    const { doc, IS, send } = loadPage('<section id="grid"><product-card></product-card><product-card></product-card><product-card></product-card></section>', (d) => {
      [...d.querySelectorAll('product-card')].forEach((host, i) => {
        const root = host.attachShadow({ mode: 'open' });
        root.innerHTML = `<div class="card"><h3 class="title">Produkt ${i + 1}</h3><a class="more" href="/p/${i + 1}">więcej</a></div>`;
      });
    });
    const S = IS.Selector;
    const cards = [...doc.querySelectorAll('product-card')];
    const title2 = cards[1].shadowRoot.querySelector('.title');
    const { itemEl, matches } = IS.ListDetector.inferContainer(title2);
    assertEqual(itemEl, cards[1], 'wspinaczka z wnętrza shadow root dochodzi do hosta (karta = element listy)');
    assertEqual(matches.length, 3, 'rodzeństwo hostów rozpoznane jako lista');

    const fieldSel = S.getScopedCssSelector(cards[1], title2);
    assertTrue(fieldSel.startsWith(':scope >>> '), `pole w shadow root hosta-elementu listy: „${fieldSel}”`);
    const linkSel = S.getScopedCssSelector(cards[0], cards[0].shadowRoot.querySelector('a.more'));
    const rows = IS.Extractor.extractCurrentPage({
      list: { itemSelector: 'product-card', selectorType: 'css' },
      fields: [
        { name: 't', selector: fieldSel, selectorType: 'css', attribute: 'text' },
        { name: 'link', selector: linkSel, selectorType: 'css', attribute: 'href' },
      ],
    });
    assertEqual(rows.map((r) => r.t).join('|'), 'Produkt 1|Produkt 2|Produkt 3', 'pole z shadow root generalizuje się na wszystkie karty');
    assertEqual(rows[2].link, 'https://przyklad.test/p/3', 'href z shadow DOM rozwiązywany do adresu absolutnego');

    const positional = S.getScopedPositionalCss(cards[0], cards[0].shadowRoot.querySelector('a.more'));
    assertEqual(S.querySelectorDeep(positional, cards[2]), cards[2].shadowRoot.querySelector('a.more'), `pozycyjny selektor zapasowy też przechodzi przez shadow („${positional}”)`);

    const detected = await send({ type: IS.MSG.AUTO_DETECT_LISTS });
    assertTrue(
      detected.candidates.some((c) => S.querySelectorAllDeep(c.itemSelector, doc).length === 3),
      'automatyczne wykrywanie list widzi listy zbudowane z komponentów webowych'
    );

    const res = await send({
      type: IS.MSG.EXTRACT_PAGE,
      recipe: { list: { itemSelector: 'product-card', selectorType: 'css' }, fields: [{ name: 't', selector: fieldSel, selectorType: 'css', attribute: 'text' }], pagination: { enabled: false } },
    });
    assertEqual(res.rows.length, 3, 'EXTRACT_PAGE (krok service workera) obsługuje shadow DOM');
  }

  suite('shadow DOM — overlay wskazuje elementy wewnątrz shadow root');
  {
    const { doc, IS } = loadPage('<my-widget></my-widget>', (d) => {
      const root = d.querySelector('my-widget').attachShadow({ mode: 'open' });
      root.innerHTML = '<button class="inner">Kup</button>';
    });
    const host = doc.querySelector('my-widget');
    const inner = host.shadowRoot.querySelector('.inner');
    doc.elementFromPoint = () => host; // tak robi przeglądarka: zwraca HOST
    host.shadowRoot.elementFromPoint = () => inner;
    assertEqual(IS.Overlay.deepElementFromPoint(1, 1), inner, 'elementFromPoint schodzi w głąb otwartego shadow root');
    assertTrue(IS.Selector.containsDeep(host, inner), 'containsDeep: host „zawiera” element ze swojego shadow root');
    assertTrue(!host.contains(inner), '(kontrola) natywne contains() tego nie widzi');
  }
};
