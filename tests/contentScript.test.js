/*
 * Testy content.js jako CAŁOŚCI (nie pojedynczych modułów) — ładuje realny
 * punkt wejścia content scriptu z zamockowanym chrome.runtime, symuluje
 * prawdziwe kliknięcie przez Overlay i sprawdza odpowiedź message handlera.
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
  'content/pageCleaner.js',
  'content/htmlSnapshot.js',
  'shared/extractors.js',
  'content/quickExtract.js',
  'content/content.js',
];

// content.js (i shared/messaging.js itp.) odwołują się do GOŁEGO `IonScrape`
// (nie `window.IonScrape`), dokładnie jak w przeglądarce, gdzie `window` JEST
// globalnym scope'em. Skoro ładujemy pliki przez `new Function` (nie przez
// natywne wykonanie skryptów jsdom), trzeba to podstawienie zasymulować:
// tymczasowo instalujemy potrzebne obiekty na `globalThis` procesu Node,
// a po każdym pliku przenosimy świeżo dopisane przestrzenie nazw
// (IonScrape) na globalThis, żeby kolejne pliki je widziały (ten sam wzorzec
// co w tests/popup.test.js).
function loadContentScriptFull(html) {
  const dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true, url: 'https://przyklad.test/lista' });
  const { window } = dom;

  let registeredListener = null;
  const chromeMock = {
    runtime: {
      getManifest: () => ({ version: '0.0.0-test' }),
      sendMessage: () => {},
      lastError: null,
      onMessage: { addListener: (fn) => { registeredListener = fn; } },
    },
    storage: {
      local: { get: (k, cb) => cb({}), set: (o, cb) => cb && cb() },
      session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
    },
  };

  const injected = ['window', 'document', 'chrome', 'CSS', 'XPathResult', 'MutationObserver', 'Node', 'requestAnimationFrame', 'cancelAnimationFrame'];
  const saved = {};
  for (const name of injected) saved[name] = globalThis[name];
  globalThis.window = window;
  globalThis.document = window.document;
  globalThis.chrome = chromeMock;
  globalThis.CSS = window.CSS || { escape: (s) => String(s).replace(/([^\w-])/g, '\\$1') };
  globalThis.XPathResult = window.XPathResult;
  globalThis.MutationObserver = window.MutationObserver;
  globalThis.Node = window.Node;
  globalThis.requestAnimationFrame = window.requestAnimationFrame || ((cb) => window.setTimeout(cb, 0));
  globalThis.cancelAnimationFrame = window.cancelAnimationFrame || ((id) => window.clearTimeout(id));

  for (const file of FILES) {
    const code = fs.readFileSync(path.join(ROOT, file), 'utf8');
    new Function(code)();
    if (window.IonScrape) globalThis.IonScrape = window.IonScrape;
  }

  const cleanup = () => {
    for (const name of [...injected, 'IonScrape']) {
      if (saved[name] === undefined) delete globalThis[name];
      else globalThis[name] = saved[name];
    }
  };

  return {
    window,
    cleanup,
    // Wywołuje zarejestrowany listener chrome.runtime.onMessage, zwraca to,
    // co handler przekazał do sendResponse (obsługuje zarówno synchroniczny,
    // jak i asynchroniczny sendResponse — patrz różne "return true/false").
    sendMessage(message) {
      return new Promise((resolve) => {
        registeredListener(message, {}, resolve);
      });
    },
  };
}

module.exports = async function run() {
  suite('content.js — sugerowanie atrybutu przy dodawaniu pola');

  const html = `<ul id="list">
    <li class="p"><a class="lnk" href="/produkt/1">Zobacz</a></li>
    <li class="p"><a class="lnk" href="/produkt/2">Zobacz</a></li>
    <li class="p"><a class="lnk" href="/produkt/3">Zobacz</a></li>
  </ul>
  <img id="photo" src="/img/a.png" alt="zdjęcie" />
  <span id="plain">zwykły tekst</span>`;

  const ctx = loadContentScriptFull(html);
  const doc = ctx.window.document;
  const MSG = ctx.window.IonScrape.MSG;

  // Symuluje realne kliknięcie w trybie wskazywania pola: Overlay.start
  // zarejestrował nasłuch 'click' na document — wysyłamy syntetyczne
  // zdarzenie, podstawiając document.elementFromPoint pod docelowy element
  // (dokładnie jak w overlay.js/onClick).
  function clickOn(el) {
    doc.elementFromPoint = () => el;
    el.dispatchEvent(new ctx.window.MouseEvent('click', { bubbles: true, cancelable: true, clientX: 1, clientY: 1 }));
  }

  {
    const promise = ctx.sendMessage({ type: MSG.START_PICK_FIELD, list: null });
    clickOn(doc.querySelector('a.lnk'));
    const res = await promise;
    assertEqual(res.suggestedAttribute, 'href', 'kliknięcie linku sugeruje atrybut href');
  }

  {
    const promise = ctx.sendMessage({ type: MSG.START_PICK_FIELD, list: null });
    clickOn(doc.getElementById('photo'));
    const res = await promise;
    assertEqual(res.suggestedAttribute, 'src', 'kliknięcie obrazka sugeruje atrybut src');
  }

  {
    const promise = ctx.sendMessage({ type: MSG.START_PICK_FIELD, list: null });
    clickOn(doc.getElementById('plain'));
    const res = await promise;
    assertEqual(res.suggestedAttribute, 'text', 'kliknięcie zwykłego elementu sugeruje atrybut text (domyślny)');
  }

  {
    // Ten sam link, ale WEWNĄTRZ zakresu listy (containerEl) — sugestia
    // musi działać identycznie na obu ścieżkach kodu (scoped/unscoped).
    const promise = ctx.sendMessage({
      type: MSG.START_PICK_FIELD,
      list: { itemSelector: 'li.p', selectorType: 'css' },
    });
    clickOn(doc.querySelectorAll('a.lnk')[1]);
    const res = await promise;
    assertEqual(res.suggestedAttribute, 'href', 'sugestia href działa też dla pola scope\'owanego do kontenera listy');
    assertTrue(res.selector && !res.selector.startsWith('body'), 'selektor scope\'owany jest liczony względem kontenera, nie całego dokumentu');
  }

  suite('content.js — migawka HTML do zapisu jako Markdown');

  {
    // Tryb całej strony: odpowiedź z HTML-em klonu, bez zmiany strony.
    const before = doc.documentElement.outerHTML;
    const res = await ctx.sendMessage({ type: MSG.GET_PAGE_HTML, clean: true });
    assertEqual(res.mode, 'page', 'GET_PAGE_HTML zwraca migawkę całej strony');
    assertTrue(res.html.includes('href="https://przyklad.test/produkt/1"'), 'migawka strony ma absolutne adresy');
    assertEqual(doc.documentElement.outerHTML, before, 'GET_PAGE_HTML nie zmienia strony');
  }

  {
    // Tryb elementu: istniejący wybór elementu (Overlay) → migawka TEGO elementu.
    const promise = ctx.sendMessage({ type: MSG.PICK_ELEMENT_HTML, clean: true });
    clickOn(doc.getElementById('list'));
    const res = await promise;
    assertEqual(res.mode, 'element', 'PICK_ELEMENT_HTML zwraca migawkę wskazanego elementu');
    assertTrue(/^<ul id="list"/.test(res.html) && res.html.includes('https://przyklad.test/produkt/3'), 'migawka obejmuje wskazany element z absolutnymi linkami');
    assertTrue(!res.html.includes('zwykły tekst'), 'migawka elementu nie zawiera reszty strony');
  }

  {
    const promise = ctx.sendMessage({ type: MSG.PICK_ELEMENT_HTML, clean: true });
    doc.dispatchEvent(new ctx.window.KeyboardEvent('keydown', { key: 'Escape' }));
    const res = await promise;
    assertTrue(res && res.cancelled, 'Esc anuluje wskazywanie elementu do Markdown');
  }

  ctx.cleanup();
};
module.exports.loadContentScriptFull = loadContentScriptFull;
