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

  suite('extractor — typy pól w content scripcie (lista i podstrony), __bledy');

  {
    const html = `<ul>
      <li class="p"><span class="c"> <b>1 299</b>,99 zł </span><span class="d">5 marca 2024</span><span class="s">Dostępny</span><a class="l" href="/p/1">x</a><span class="t">+48 600 100 200</span></li>
      <li class="p"><span class="c">cena do uzgodnienia</span><span class="d">32.01.2024</span><span class="s">brak</span><a class="l" href="/p/2">y</a><span class="t">12</span></li>
    </ul>`;
    const { IonScrape } = loadContentScripts(html, CONTENT_FILES);
    const rows = IonScrape.Extractor.extractCurrentPage({
      list: { itemSelector: 'li.p', selectorType: 'css' },
      fields: [
        { name: 'cena', selector: '.c', attribute: 'html', transform: { stripHtml: true, trim: true, findReplace: { find: ' ,', replace: ',' } }, type: 'price', typeOptions: { currencyMode: 'column' } },
        { name: 'data', selector: '.d', type: 'date' },
        { name: 'dostepny', selector: '.s', type: 'boolean' },
        { name: 'link', selector: '.l', attribute: 'href', type: 'url' },
        { name: 'tel', selector: '.t', type: 'phone', onError: 'raw' },
        { name: 'suma', kind: 'computed', compute: { op: 'math', operator: '*', a: 'cena', b: '2' } },
      ],
    });
    assertDeepEqual([rows[0].cena, rows[0].cena_waluta], [1299.99, 'PLN'], 'cena: czyszczenie HTML → liczba + kolumna waluty');
    assertEqual(rows[0].data, '2024-03-05', 'data PL → ISO');
    assertEqual(rows[0].dostepny, true, 'boolean „Dostępny” → true');
    assertEqual(rows[0].link, 'https://przyklad.test/p/1', 'URL absolutny');
    assertEqual(rows[0].tel, '+48600100200', 'telefon znormalizowany');
    assertEqual(rows[0].__bledy, undefined, 'poprawny wiersz bez kolumny __bledy');
    assertTrue(!('suma' in rows[0]), 'pole obliczane nie jest liczone w content scripcie (liczy je panel / service worker)');
    assertDeepEqual([rows[1].cena, rows[1].data, rows[1].dostepny], ['', '', false], 'wartości niepoprawne → puste komórki (wiersz zebrany dalej)');
    assertEqual(rows[1].tel, '12', '„zostaw surowy tekst” dla niepoprawnego telefonu');
    assertTrue(/cena: brak liczby/.test(rows[1].__bledy) && /data: dzień poza zakresem/.test(rows[1].__bledy) && /tel: /.test(rows[1].__bledy), '__bledy opisuje każde niepoprawne pole');
  }

  suite('extractor — selektor względny: tekst po etykiecie, sąsiedni element');

  {
    const html = `<ul>
      <li class="p"><dl><dt>Producent</dt><dd>ACME</dd><dt>Cena:</dt><dd><a href="/c/1">12,50 zł</a></dd></dl><p>Stan: nowy</p><div><b>Waga:</b> 2 kg<br>inne</div><table><tr><td><span>Kolor</span></td><td>czerwony</td></tr></table><span class="m">A</span><span>B</span><span>C</span></li>
      <li class="p"><p>Stan: używany</p><dl><dt>Cena:</dt><dd>9 zł</dd><dt>Producent</dt><dd>Beta</dd></dl><div><b>Waga:</b> 1 kg</div><span class="m">X</span><span>Y</span></li>
    </ul>`;
    const { IonScrape } = loadContentScripts(html, CONTENT_FILES);
    const rows = IonScrape.Extractor.extractCurrentPage({
      list: { itemSelector: 'li.p', selectorType: 'css' },
      fields: [
        { name: 'producent', selector: '', relative: { mode: 'afterLabel', label: 'Producent' } },
        { name: 'cena', selector: '', relative: { mode: 'afterLabel', label: 'Cena:' }, type: 'number' },
        { name: 'cenaLink', selector: '', attribute: 'href', relative: { mode: 'afterLabel', label: 'cena:' } },
        { name: 'stan', selector: '', relative: { mode: 'afterLabel', label: 'Stan' } },
        { name: 'waga', selector: '', relative: { mode: 'afterLabel', label: 'Waga:' } },
        { name: 'kolor', selector: 'table', relative: { mode: 'afterLabel', label: 'Kolor' } },
        { name: 'brak', selector: '', relative: { mode: 'afterLabel', label: 'Gwarancja' } },
        { name: 'nastepny', selector: '.m', relative: { mode: 'nextSibling', offset: 1 } },
        { name: 'drugi', selector: '.m', relative: { mode: 'nextSibling', offset: 2 } },
      ],
    });
    assertDeepEqual([rows[0].producent, rows[1].producent], ['ACME', 'Beta'], '<dt>→<dd> niezależnie od kolejności pól w wierszu');
    assertDeepEqual([rows[0].cena, rows[1].cena], [12.5, 9], 'etykieta z dwukropkiem + typ liczba');
    assertEqual(rows[0].cenaLink, 'https://przyklad.test/c/1', 'po etykiecie element z linkiem → atrybut href (wielkość liter etykiety bez znaczenia)');
    assertDeepEqual([rows[0].stan, rows[1].stan], ['nowy', 'używany'], 'reszta tekstu tego samego elementu („Stan: nowy”)');
    assertDeepEqual([rows[0].waga, rows[1].waga], ['2 kg', '1 kg'], 'tekst zaraz za <b>etykietą</b> (do <br>)');
    assertEqual(rows[0].kolor, 'czerwony', 'etykieta w komórce → następna komórka (zakres z selektora)');
    assertEqual(rows[0].brak, null, 'brak etykiety → pusta wartość, bez wyjątku');
    assertDeepEqual([rows[0].nastepny, rows[0].drugi, rows[1].drugi], ['B', 'C', null], 'n-ty sąsiedni element; brak sąsiada → pusto');
  }

  suite('extractor — pole „obraz” (src/srcset/data-src/tło), bez data: w wierszach');

  {
    const html = `<ul>
      <li class="p"><img src="data:image/gif;base64,R0lGOD" data-src="/img/lazy.jpg"></li>
      <li class="p"><picture><source srcset="/img/a-400.webp 400w, /img/a-1200.webp 1200w"><img src="/img/a.jpg" srcset="/img/a-800.jpg 800w"></picture></li>
      <li class="p"><div class="bg" style="background-image:url('/img/tlo.png')"></div></li>
      <li class="p"><img src="data:image/png;base64,AAAA"></li>
    </ul>`;
    const { IonScrape } = loadContentScripts(html, CONTENT_FILES);
    const rows = IonScrape.Extractor.extractCurrentPage({
      list: { itemSelector: 'li.p', selectorType: 'css' },
      fields: [{ name: 'zdjecie', selector: ':scope', attribute: 'image', type: 'image' }],
    });
    assertEqual(rows[0].zdjecie, 'https://przyklad.test/img/lazy.jpg', 'leniwe ładowanie: data-src zamiast zaślepki data:');
    assertEqual(rows[1].zdjecie, 'https://przyklad.test/img/a-1200.webp', '<picture>/srcset: największy wariant');
    assertEqual(rows[2].zdjecie, 'https://przyklad.test/img/tlo.png', 'tło CSS (styl inline)');
    assertEqual(rows[3].zdjecie, '', 'obraz osadzony data: nie trafia do wiersza');
    assertTrue(/zdjecie: obraz osadzony/.test(rows[3].__bledy || ''), '… a powód jest w __bledy');
  }
};
