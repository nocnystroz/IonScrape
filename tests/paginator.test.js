/*
 * Testy silnika paginacji — najbardziej podatnej na błędy części wtyczki
 * (asynchroniczność, wyścigi, przerywanie).
 */
const { suite, assertEqual, assertTrue, loadContentScripts, CONTENT_FILES } = require('./helpers');

const BASE_HTML = `<ul id="list">
  <li class="p"><span class="t">Produkt 1</span></li>
  <li class="p"><span class="t">Produkt 2</span></li>
  <li class="p"><span class="t">Produkt 3</span></li>
</ul>
<button id="more">Pokaż więcej</button>`;

const RECIPE = (over = {}) => ({
  list: { itemSelector: 'li.p', selectorType: 'css' },
  fields: [{ name: 'tytul', selector: 'span.t', selectorType: 'css', attribute: 'text' }],
  pagination: {
    enabled: true,
    mode: 'click-next',
    selector: '#more',
    selectorType: 'css',
    maxPages: 3,
    delayMs: 5,
    stepTimeoutMs: 800,
    ...over,
  },
});

// Podpina przycisk "Pokaż więcej" DOPISUJĄCY kolejne elementy do tej samej
// listy (najczęstszy wariant, na którym wykładała się poprzednia wersja).
function wireLoadMore(window, { async: isAsync, batches = 99 }) {
  const doc = window.document;
  let counter = 3;
  let used = 0;
  const addBatch = () => {
    if (used >= batches) return;
    used++;
    for (let i = 0; i < 3; i++) {
      counter++;
      const li = doc.createElement('li');
      li.className = 'p';
      li.innerHTML = `<span class="t">Produkt ${counter}</span>`;
      doc.getElementById('list').appendChild(li);
    }
  };
  doc.getElementById('more').addEventListener('click', () => {
    if (isAsync) window.setTimeout(addBatch, 30);
    else addBatch();
  });
}

module.exports = async function run() {
  suite('paginator — tryb "klikaj Następna" / "Pokaż więcej"');

  // Regresja: MutationObserver podłączany PO kliknięciu przegapiał
  // synchroniczną aktualizację DOM — paginacja kończyła się po 1 stronie.
  {
    const { window, IonScrape } = loadContentScripts(BASE_HTML, CONTENT_FILES);
    wireLoadMore(window, { async: false });
    const rows = await IonScrape.Paginator.run(RECIPE(), { onProgress: () => {}, shouldStop: () => false });
    assertEqual(rows.length, 9, 'synchroniczna aktualizacja DOM — zbiera wszystkie 3 strony');
    assertEqual(new Set(rows.map((r) => r.tytul)).size, 9, 'synchroniczna aktualizacja DOM — bez duplikatów');
  }

  {
    const { window, IonScrape } = loadContentScripts(BASE_HTML, CONTENT_FILES);
    wireLoadMore(window, { async: true });
    const rows = await IonScrape.Paginator.run(RECIPE(), { onProgress: () => {}, shouldStop: () => false });
    assertEqual(rows.length, 9, 'asynchroniczna aktualizacja (AJAX) — zbiera wszystkie 3 strony');
    assertEqual(new Set(rows.map((r) => r.tytul)).size, 9, 'asynchroniczna aktualizacja (AJAX) — bez duplikatów');
  }

  // Regresja: dedupe było martwym kodem; bez niego "Pokaż więcej" zbiera
  // wcześniejsze wiersze w kółko (3 + 6 + 9 = 18 zamiast 9).
  {
    const { window, IonScrape } = loadContentScripts(BASE_HTML, CONTENT_FILES);
    wireLoadMore(window, { async: false });
    const recipe = RECIPE();
    recipe.dedupe = { enabled: false, keyFields: [] };
    const rows = await IonScrape.Paginator.run(recipe, { onProgress: () => {}, shouldStop: () => false });
    assertEqual(rows.length, 18, 'z wyłączoną deduplikacją duplikaty faktycznie występują (dowód, że dedupe ma znaczenie)');
  }

  // Zatrzymanie się na końcu danych, gdy przycisk przestaje coś zmieniać.
  {
    const { window, IonScrape } = loadContentScripts(BASE_HTML, CONTENT_FILES);
    wireLoadMore(window, { async: false, batches: 1 });
    const rows = await IonScrape.Paginator.run(RECIPE({ maxPages: 10 }), { onProgress: () => {}, shouldStop: () => false });
    assertEqual(rows.length, 6, 'kończy pracę, gdy nie pojawiają się nowe elementy');
  }

  // Limit stron musi być respektowany.
  {
    const { window, IonScrape } = loadContentScripts(BASE_HTML, CONTENT_FILES);
    wireLoadMore(window, { async: false });
    const rows = await IonScrape.Paginator.run(RECIPE({ maxPages: 2 }), { onProgress: () => {}, shouldStop: () => false });
    assertEqual(rows.length, 6, 'respektuje limit "maks. stron"');
  }

  suite('paginator — przerywanie (przycisk Zatrzymaj)');

  // Regresja: shouldStop sprawdzane tylko między krokami — zatrzymanie
  // czekało do pełnego timeoutu kroku (do 4s), sprawiając wrażenie awarii.
  {
    const { window, IonScrape } = loadContentScripts(BASE_HTML, CONTENT_FILES);
    wireLoadMore(window, { async: true });
    let stop = false;
    const started = Date.now();
    const promise = IonScrape.Paginator.run(RECIPE({ stepTimeoutMs: 5000 }), {
      onProgress: () => { stop = true; },   // zatrzymaj natychmiast po 1. stronie
      shouldStop: () => stop,
    });
    const rows = await promise;
    const elapsed = Date.now() - started;
    assertEqual(rows.length, 3, 'po zatrzymaniu zwraca dane zebrane do tej pory');
    assertTrue(elapsed < 2000, `zatrzymanie jest szybkie, nie czeka na pełny timeout (zajęło ${elapsed}ms)`);
  }

  suite('paginator — brak paginacji');

  {
    const { IonScrape } = loadContentScripts(BASE_HTML, CONTENT_FILES);
    const recipe = RECIPE();
    recipe.pagination.enabled = false;
    const rows = await IonScrape.Paginator.run(recipe, { onProgress: () => {}, shouldStop: () => false });
    assertEqual(rows.length, 3, 'z wyłączoną paginacją zbiera tylko bieżącą stronę');
  }
};
