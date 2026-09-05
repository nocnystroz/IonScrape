/*
 * Testy silnika selektorów. Każdy przypadek odpowiada realnemu błędowi,
 * który wystąpił w praktyce — służą jako zabezpieczenie przed regresją.
 */
const { suite, assertEqual, assertTrue, loadContentScripts, CONTENT_FILES } = require('./helpers');

module.exports = function run() {
  suite('selectorEngine — generowanie selektorów');

  // Regresja: strony nadające unikalne id KAŻDEJ instancji listy (np.
  // id="product-101") powodowały, że selektor łapał tylko jeden element.
  {
    const html = `<ul id="feed">
      <li id="product-101" class="product-card"><span class="title">Alfa</span></li>
      <li id="product-102" class="product-card"><span class="title">Beta</span></li>
      <li id="product-103" class="product-card"><span class="title">Gamma</span></li>
    </ul>`;
    const { window, IonScrape } = loadContentScripts(html, CONTENT_FILES);
    const S = IonScrape.Selector;
    const item = window.document.getElementById('product-102');
    const sel = S.ensureRepeatableSelector(S.getCssSelector(item), item, 3);
    assertEqual(window.document.querySelectorAll(sel).length, 3, 'unikalne id per element — selektor łapie całą listę');
  }

  // Regresja: CSS-in-JS przydziela ten sam hash klasy niepowiązanym elementom
  // gdzie indziej na stronie; walidacja globalna odrzucała dobry selektor
  // i osuwała się do bare "div" (na tme.eu: 1741 dopasowań zamiast 25).
  {
    const html = `
      <div id="unrelated">
        <div class="x1y2">inne 1</div><div class="x1y2">inne 2</div>
        <div class="x1y2">inne 3</div><div class="x1y2">inne 4</div>
      </div>
      <div id="real-list">
        <div class="x1y2">Produkt A</div><div class="x1y2">Produkt B</div><div class="x1y2">Produkt C</div>
      </div>`;
    const { window, IonScrape } = loadContentScripts(html, CONTENT_FILES);
    const S = IonScrape.Selector;
    const realList = window.document.getElementById('real-list');
    const item = realList.children[0];
    const sel = S.ensureRepeatableSelector(S.getCssSelector(item), item, 3);
    const matches = [...window.document.querySelectorAll(sel)];
    assertEqual(matches.length, 3, 'kolizja hashy klas — selektor łapie dokładnie 3 elementy');
    assertTrue(matches.every((el) => realList.contains(el)), 'kolizja hashy klas — wyłącznie elementy z właściwej listy');
  }

  // Regresja: pole wewnątrz elementu listy, które SAMO ma unikalne id.
  {
    const html = `<ul>
      <li class="product"><a id="link-1" class="buy" href="/p/1">Kup A</a></li>
      <li class="product"><a id="link-2" class="buy" href="/p/2">Kup B</a></li>
      <li class="product"><a id="link-3" class="buy" href="/p/3">Kup C</a></li>
    </ul>`;
    const { window, IonScrape } = loadContentScripts(html, CONTENT_FILES);
    const S = IonScrape.Selector;
    const items = [...window.document.querySelectorAll('li.product')];
    const fieldSel = S.getScopedCssSelector(items[0], items[0].querySelector('a'));
    const allMatch = items.every((it) => it.querySelector(fieldSel));
    assertTrue(allMatch, 'pole z własnym unikalnym id generalizuje się na wszystkie elementy');
  }

  // Regresja: pierwszy element listy strukturalnie odstaje (dodatkowa klasa),
  // więc selektor klasowy z niego nie generalizuje — fallback pozycyjny.
  {
    const html = `<ul>
      <li class="product"><span class="price price--featured">100</span></li>
      <li class="product"><span class="price">200</span></li>
      <li class="product"><span class="price">300</span></li>
    </ul>`;
    const { window, IonScrape } = loadContentScripts(html, CONTENT_FILES);
    const S = IonScrape.Selector;
    const items = [...window.document.querySelectorAll('li.product')];
    const classSel = S.getScopedCssSelector(items[0], items[0].querySelector('.price'));
    assertTrue(!items[1].querySelector(classSel), 'wyróżniony pierwszy element — selektor klasowy faktycznie NIE generalizuje');
    const posSel = S.getScopedPositionalCss(items[0], items[0].querySelector('.price'));
    assertTrue(items.every((it) => it.querySelector(posSel)), 'wyróżniony pierwszy element — fallback pozycyjny działa dla wszystkich');
  }

  suite('selectorEngine — extractValue');

  // Regresja: getAttribute('href') zwracał adres względny ("/pl/produkt/1"),
  // bezużyteczny w eksporcie i niedziałający przy dociąganiu podstron.
  // Na tme.eu 81% linków (202/248) miało href względny.
  {
    const html = `<a id="rel" href="/pl/produkt/1">Względny</a>
      <a id="abs" href="https://example.com/x">Absolutny</a>
      <img id="img" src="/img/a.png">
      <div id="plain" data-sku="ABC-1">tekst</div>`;
    const { window, IonScrape } = loadContentScripts(html, CONTENT_FILES);
    const S = IonScrape.Selector;
    const doc = window.document;
    assertTrue(
      /^https?:\/\//.test(S.extractValue(doc.getElementById('rel'), 'href')),
      'href względny jest rozwiązywany do adresu absolutnego'
    );
    assertEqual(S.extractValue(doc.getElementById('abs'), 'href'), 'https://example.com/x', 'href absolutny pozostaje bez zmian');
    assertTrue(
      /^https?:\/\//.test(S.extractValue(doc.getElementById('img'), 'src')),
      'src względny jest rozwiązywany do adresu absolutnego'
    );
    assertEqual(S.extractValue(doc.getElementById('plain'), 'data-sku'), 'ABC-1', 'zwykły atrybut data-* zwracany dosłownie');
    assertEqual(S.extractValue(doc.getElementById('plain'), 'text'), 'tekst', 'tryb tekstowy zwraca textContent');
    assertEqual(S.extractValue(null, 'text'), null, 'brak elementu zwraca null zamiast rzucać wyjątkiem');
  }
};
