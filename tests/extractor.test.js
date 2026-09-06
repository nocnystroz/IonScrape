/*
 * Testy ekstrakcji i transformacji wartości pól.
 */
const { suite, assertEqual, assertDeepEqual, assertTrue, loadContentScripts, CONTENT_FILES } = require('./helpers');

const LIST_HTML = `<ul>
  <li class="p"><span class="t">  Alfa  </span><a class="l" href="/a">link A</a></li>
  <li class="p"><span class="t">Beta</span><a class="l" href="/b">link B</a></li>
  <li class="p"><span class="t">Gamma</span><a class="l" href="/c">link C</a></li>
</ul>`;

module.exports = function run() {
  suite('extractor — zbieranie wierszy');

  {
    const { IonScrape } = loadContentScripts(LIST_HTML, CONTENT_FILES);
    const rows = IonScrape.Extractor.extractCurrentPage({
      list: { itemSelector: 'li.p', selectorType: 'css' },
      fields: [
        { name: 'tytul', selector: 'span.t', selectorType: 'css', attribute: 'text' },
        { name: 'link', selector: 'a.l', selectorType: 'css', attribute: 'href' },
      ],
    });
    assertEqual(rows.length, 3, 'zbiera wiersz dla każdego elementu listy');
    assertEqual(rows[0].tytul, 'Alfa', 'textContent jest przycinany z białych znaków');
    assertTrue(/^https?:\/\//.test(rows[1].link), 'href w wierszu jest adresem absolutnym');
  }

  // Nieprawidłowy selektor nie może wywalić całej ekstrakcji.
  {
    const { IonScrape } = loadContentScripts(LIST_HTML, CONTENT_FILES);
    const rows = IonScrape.Extractor.extractCurrentPage({
      list: { itemSelector: 'li.p', selectorType: 'css' },
      fields: [{ name: 'zle', selector: '>>>nieprawidłowy<<<', selectorType: 'css', attribute: 'text' }],
    });
    assertEqual(rows.length, 3, 'niepoprawny selektor pola nie przerywa ekstrakcji');
    assertEqual(rows[0].zle, null, 'niepoprawny selektor pola daje pustą wartość');
  }

  {
    const { IonScrape } = loadContentScripts(LIST_HTML, CONTENT_FILES);
    const rows = IonScrape.Extractor.extractCurrentPage({
      list: { itemSelector: '//li[@class="p"]', selectorType: 'xpath' },
      fields: [{ name: 'tytul', selector: './/span', selectorType: 'xpath', attribute: 'text' }],
    });
    assertEqual(rows.length, 3, 'lista wskazana przez XPath jest obsługiwana');
    assertEqual(rows[0].tytul, 'Alfa', 'pole wskazane przez XPath jest wyciągane');
  }

  suite('extractor — czyszczenie / transformacja');

  {
    const html = `<ul><li class="p"><span class="t">  <b>100</b> zł  </span></li></ul>`;
    const { IonScrape } = loadContentScripts(html, CONTENT_FILES);
    const extract = (transform) =>
      IonScrape.Extractor.extractCurrentPage({
        list: { itemSelector: 'li.p', selectorType: 'css' },
        fields: [{ name: 'v', selector: 'span.t', selectorType: 'css', attribute: 'html', transform }],
      })[0].v;

    assertEqual(extract({ stripHtml: true, trim: true }), '100 zł', 'usuwanie tagów HTML + przycinanie');
    assertEqual(
      extract({ trim: true, findReplace: { find: 'zł', replace: 'PLN', isRegex: false } }),
      '<b>100</b> PLN',
      'find & replace na zwykłym tekście'
    );
    assertEqual(
      extract({ stripHtml: true, trim: true, findReplace: { find: '\\d+', replace: '#', isRegex: true } }),
      '# zł',
      'find & replace jako wyrażenie regularne'
    );
    assertEqual(
      extract({ trim: true, findReplace: { find: '[niedomknięty', replace: 'x', isRegex: true } }),
      '<b>100</b> zł',
      'błędne wyrażenie regularne nie psuje wartości'
    );
  }

  // Regresja: pola z podstron (dociąganie danych z linku) traktują CAŁĄ
  // stronę jako "listę jednoelementową" (itemSelector ':root') — transform
  // musi działać identycznie na tej ścieżce co dla zwykłych pól listy.
  {
    const html = `<html><body><article>  <b>Pełny opis</b> produktu  </article></body></html>`;
    const { IonScrape } = loadContentScripts(html, CONTENT_FILES);
    const rows = IonScrape.Extractor.extractCurrentPage({
      list: { itemSelector: ':root', selectorType: 'css' },
      fields: [
        {
          name: 'opis',
          selector: 'article',
          selectorType: 'css',
          attribute: 'html',
          transform: { trim: true, stripHtml: true },
        },
      ],
    });
    assertEqual(rows.length, 1, 'podstrona jako ":root" daje dokładnie jeden wiersz');
    assertEqual(rows[0].opis, 'Pełny opis produktu', 'transformacja działa identycznie dla pól z podstron (":root")');
  }

  suite('extractor — fingerprint wierszy (deduplikacja)');

  {
    const { IonScrape } = loadContentScripts('<div></div>', CONTENT_FILES);
    const fp = IonScrape.Extractor.rowFingerprint;
    assertEqual(fp({ a: '1', b: '2' }, ['a']), '1', 'fingerprint po wskazanym polu kluczowym');
    assertEqual(fp({ a: '1', b: '2' }, []), fp({ a: '1', b: '2' }, []), 'fingerprint jest stabilny dla tych samych danych');
    assertTrue(fp({ a: '1' }, []) !== fp({ a: '2' }, []), 'różne dane dają różny fingerprint');
  }
};
