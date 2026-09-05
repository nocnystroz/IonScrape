/*
 * Testy wykrywania kontenera listy (relacja rodzic-dziecko).
 */
const { suite, assertEqual, assertTrue, loadContentScripts, CONTENT_FILES } = require('./helpers');

module.exports = function run() {
  suite('listDetector — wykrywanie powtarzalnego elementu');

  {
    const html = `<div id="grid">
      <div class="card"><h3>A</h3><span class="price">1</span></div>
      <div class="card"><h3>B</h3><span class="price">2</span></div>
      <div class="card"><h3>C</h3><span class="price">3</span></div>
    </div>`;
    const { window, IonScrape } = loadContentScripts(html, CONTENT_FILES);
    // Klik w GŁĘBOKO zagnieżdżony element (cena) powinien wywnioskować
    // kartę jako powtarzalny element listy, nie samą cenę.
    const priceEl = window.document.querySelector('.price');
    const { itemEl, matches } = IonScrape.ListDetector.inferContainer(priceEl);
    assertTrue(itemEl.classList.contains('card'), 'wnioskuje kartę jako element listy, nie kliknięty element wewnętrzny');
    assertEqual(matches.length, 3, 'znajduje wszystkie powtórzenia');
  }

  // Pojedynczy element bez rodzeństwa nie może być raportowany jako lista.
  {
    const html = `<div id="solo"><div class="only"><span>X</span></div></div>`;
    const { window, IonScrape } = loadContentScripts(html, CONTENT_FILES);
    const { matches } = IonScrape.ListDetector.inferContainer(window.document.querySelector('span'));
    assertEqual(matches.length, 1, 'brak powtórzeń zwraca pojedyncze dopasowanie');
  }

  {
    const { window, IonScrape } = loadContentScripts('<div class="a b">x</div><div class="b a">y</div>', CONTENT_FILES);
    const els = window.document.querySelectorAll('div');
    assertEqual(
      IonScrape.ListDetector.classSignature(els[0]),
      IonScrape.ListDetector.classSignature(els[1]),
      'sygnatura klas nie zależy od kolejności klas w atrybucie'
    );
  }
};
