/*
 * Testy END-TO-END v0.1.38 w service workerze (background/taskRunner.js) na
 * fałszywej przeglądarce z PRAWDZIWYMI content scriptami: typy pól (także
 * z podstron), pola obliczane liczone w tle, __bledy, deduplikacja przy
 * polach zmiennych, diff a zmiana typu (unieważnienie linii bazowej) oraz
 * automatyczne pobieranie obrazów przez chrome.downloads.
 */
const { suite, assertEqual, assertDeepEqual, assertTrue } = require('./helpers');
const { createFakeBrowser, loadServiceWorker, FAST_CONFIG, waitFor } = require('./fakeBrowser');

const ORIGIN = 'https://sklep.test/*';
const BASE = 'https://sklep.test/lista';

function item(t, cena, img) {
  return `<li class="p"><span class="t">${t}</span><span class="c">${cena}</span><a class="lnk" href="/produkt/${t}">zobacz</a>${img ? `<img src="${img}">` : ''}</li>`;
}

async function runToEnd(IS, spec, timeoutMs = 10000) {
  const res = await IS.TaskRunner.startTask(spec);
  const id = res.task && res.task.id;
  await waitFor(async () => {
    const t = await IS.Tasks.getTask(id);
    return t && IS.Tasks.isFinal(t);
  }, timeoutMs);
  await IS.TaskRunner.idle();
  return { res, task: await IS.Tasks.getTask(id), rows: await IS.Tasks.getRows(id) };
}

module.exports = async function run() {
  // ------------------------------------------------------------------
  suite('taskRunner — typy pól, pola obliczane i podstrony w tle');
  {
    const pages = (url) => {
      const u = new URL(url);
      if (u.pathname === '/lista' && u.search === '?page=2') {
        // „A1” powtórzone (np. przesunięcie listy) — deduplikacja musi go odrzucić
        // MIMO pól zmiennych (numer wiersza/strony) w wierszu.
        return `<ul>${item('A1', '1 299,99 zł')}${item('B1', '10,50 zł')}${item('B2', 'zapytaj')}</ul>`;
      }
      if (u.pathname === '/lista') return `<ul>${item('A1', '1 299,99 zł')}${item('A2', '2.000 zł')}${item('A3', '99 zł')}</ul><a class="next" href="/lista?page=2">Następna</a>`;
      if (u.pathname.startsWith('/produkt/')) {
        const name = u.pathname.split('/').pop();
        // A3 i B2: niepoprawna waga na podstronie (B2 ma też błąd ceny na liście).
        return name === 'A3' || name === 'B2' ? '<div class="waga">Waga: nieznana</div><div class="dost">dostępny</div>' : `<div class="waga">Waga: 2,5 kg</div><div class="dost">${name === 'B1' ? 'niedostępny' : 'dostępny'}</div>`;
      }
      return undefined;
    };
    const browser = createFakeBrowser({ pages, granted: [ORIGIN] });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const tabId = await browser.openTab(BASE);
    const recipe = IS.RecipeSchema.toRunRecipe({
      id: 'r-typy',
      name: 'Typy',
      list: { itemSelector: 'li.p', selectorType: 'css' },
      fields: [
        { name: 'tytul', selector: 'span.t' },
        { name: 'cena', selector: 'span.c', type: 'price', typeOptions: { currencyMode: 'column' } },
        { name: 'link', selector: 'a.lnk', attribute: 'href' },
        { name: 'nr', kind: 'computed', compute: { op: 'context', what: 'rowNumber' } },
        { name: 'strona', kind: 'computed', compute: { op: 'context', what: 'pageNumber' } },
        { name: 'adres', kind: 'computed', compute: { op: 'context', what: 'pageUrl' } },
        { name: 'opis', kind: 'computed', compute: { op: 'template', template: '{tytul} @ {cena} {cena_waluta}' } },
        { name: 'cenaKg', kind: 'computed', compute: { op: 'math', operator: '/', a: 'cena', b: 'waga', decimals: 2 } },
        { name: 'kategoria', kind: 'computed', compute: { op: 'coalesce', fields: ['brakPola', 'tytul'] }, type: 'text', transform: { findReplace: { find: '\\d', replace: '', isRegex: true } } },
      ],
      pagination: { enabled: true, mode: 'next-href', selector: 'a.next', maxPages: 5, delayMs: 0, stepTimeoutMs: 300 },
      dedupe: { enabled: true, keyFields: [] },
      detail: {
        enabled: true,
        linkFieldName: 'link',
        fields: [
          { name: 'waga', selector: '.waga', type: 'number', transform: { findReplace: { find: 'Waga:', replace: '' }, trim: true } },
          { name: 'dostepny', selector: '.dost', type: 'boolean' },
        ],
        concurrency: 2,
        delayMs: 0,
        maxRetries: 0,
      },
    });
    const { task, rows } = await runToEnd(IS, { recipe, startUrl: BASE, tabId, recipeId: 'r-typy' });
    assertEqual(task.status, 'done', 'zadanie zakończone');
    assertDeepEqual(rows.map((r) => r.tytul), ['A1', 'A2', 'A3', 'B1', 'B2'], 'duplikat odrzucony mimo pól zmiennych (nr/strona) w wierszu');
    assertDeepEqual(rows.map((r) => r.cena), [1299.99, 2000, 99, 10.5, ''], 'ceny znormalizowane do liczb w tle');
    assertDeepEqual(rows.map((r) => r.nr), [1, 2, 3, 4, 5], 'numer wiersza ciągły (ostatecznie liczony po deduplikacji)');
    assertDeepEqual(rows.map((r) => r.strona), [1, 1, 1, 2, 2], 'numer strony z kontekstu strony');
    assertEqual(rows[4].adres, `${BASE}?page=2`, 'URL strony listy');
    assertEqual(rows[0].opis, 'A1 @ 1299.99 PLN', 'szablon z polami i kolumną waluty');
    assertDeepEqual(rows.map((r) => r.cenaKg), [520, 800, '', 4.2, ''], 'pole obliczane z pola z PODSTRONY (liczone po dociągnięciu podstron)');
    assertDeepEqual(rows.map((r) => r.dostepny), [true, true, true, false, true], 'typ boolean dla pola z podstrony');
    assertEqual(rows[0].kategoria, 'A', 'coalesce + czyszczenie regex na polu obliczanym');
    assertTrue(rows.every((r) => !('__ctx' in r)), 'kolumna techniczna __ctx usunięta z wyniku');
    assertTrue(/waga: nierozpoznana|waga: brak liczby/.test(rows[2].__bledy || '') && /cenaKg: pole „waga” jest puste/.test(rows[2].__bledy || ''), '__bledy z podstrony i z pola obliczanego scalone w jednym wierszu');
    assertTrue(/cena: brak liczby/.test(rows[4].__bledy || '') && /waga: /.test(rows[4].__bledy || '') && /cenaKg/.test(rows[4].__bledy || ''), '__bledy z listy ORAZ z podstrony zachowane po scaleniu (nie nadpisane)');
    assertEqual(rows[0].__bledy, undefined, 'poprawny wiersz bez __bledy (nieaktualny błąd sprzed podstron usunięty)');
    cleanup();
  }

  // ------------------------------------------------------------------
  suite('taskRunner — diff po wartościach znormalizowanych; zmiana typu unieważnia linię bazową');
  {
    let price = '1 234,50 zł';
    const pages = () => `<ul><li class="p"><span class="t">X</span><span class="c">${price}</span></li><li class="p"><span class="t">Y</span><span class="c">5 zł</span></li></ul>`;
    const browser = createFakeBrowser({ pages, granted: [ORIGIN] });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const mk = (type) =>
      IS.RecipeSchema.toRunRecipe({
        id: 'r-diff',
        name: 'Diff',
        list: { itemSelector: 'li.p' },
        fields: [
          { name: 'tytul', selector: 'span.t' },
          { name: 'cena', selector: 'span.c', type, typeOptions: { currencyMode: 'none' } },
          { name: 'nr', kind: 'computed', compute: { op: 'context', what: 'rowNumber' } },
        ],
        diff: { enabled: true, keyFields: ['tytul'] },
      });
    const runOnce = async (recipe) => {
      const tabId = await browser.openTab(BASE);
      const r = await runToEnd(IS, { recipe, startUrl: BASE, tabId, recipeId: 'r-diff' });
      const meta = (await IS.History.listRuns()).find((m) => m.taskId === r.task.id);
      return { ...r, meta };
    };
    const first = await runOnce(mk('price'));
    assertEqual(first.meta.diff.hasBaseline, false, '1. przebieg: brak linii bazowej');
    price = '1234,5 PLN'; // inny zapis, ta sama wartość znormalizowana
    const second = await runOnce(mk('price'));
    assertDeepEqual([second.meta.diff.changed, second.meta.diff.unchanged], [0, 2], 'inny zapis tej samej ceny → „bez zmian” (diff po wartości znormalizowanej)');
    const third = await runOnce(mk('text'));
    assertDeepEqual([third.meta.diff.hasBaseline, third.meta.diff.baselineReset], [false, true], 'zmiana typu pola → linia bazowa unieważniona');
    assertTrue(/unieważniony/.test(third.task.message), `komunikat w zadaniu/historii („${third.task.message}”)`);
    const fourth = await runOnce(mk('text'));
    assertEqual(fourth.meta.diff.unchanged, 2, 'kolejny przebieg z nowym typem porównuje się z nową linią bazową');
    cleanup();
  }

  // ------------------------------------------------------------------
  suite('taskRunner — automatyczne pobieranie obrazów po przebiegu (chrome.downloads)');
  {
    const pages = () =>
      `<ul>${item('A1', '1 zł', '/img/a1.jpg')}${item('A2', '2 zł', 'https://cdn.inny.test/zly.png')}${item('A3', '3 zł', '/img/a1.jpg')}${item('A4', '4 zł', 'data:image/png;base64,AAAA')}</ul>`;
    const browser = createFakeBrowser({
      pages,
      granted: [ORIGIN],
      downloadBehavior: (url) => (url.includes('zly') ? { state: 'interrupted', error: 'SERVER_FORBIDDEN' } : { state: 'complete', totalBytes: 2048 }),
    });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const tabId = await browser.openTab(BASE);
    const recipe = IS.RecipeSchema.toRunRecipe({
      id: 'r-img',
      name: 'Galeria Zdjęć',
      list: { itemSelector: 'li.p' },
      fields: [
        { name: 'tytul', selector: 'span.t' },
        { name: 'zdjecie', selector: 'img', attribute: 'image', type: 'image' },
      ],
      images: { auto: true, filenamePattern: '{nr}-{slug:tytul}.{rozszerzenie}', concurrency: 2, delayMs: 0 },
    });
    const { task, rows } = await runToEnd(IS, { recipe, startUrl: BASE, tabId, recipeId: 'r-img' });
    assertEqual(task.status, 'done', 'przebieg z obrazami zakończony');
    const req = browser.downloads.requests;
    assertEqual(req.length, 2, 'pobrano 2 unikalne adresy (duplikat i data: pominięte)');
    assertTrue(req.every((r) => /^IonScrape\/galeria-zdjec-\d{4}-\d{2}-\d{2}_\d{4}\//.test(r.filename) && r.saveAs === false && r.conflictAction === 'uniquify'), 'podkatalog IonScrape/<przepis>-<data>/, bez okna „Zapisz jako”');
    assertTrue(req[0].filename.endsWith('/001-a1.jpg'), 'nazwa pliku z wzorca');
    assertTrue(/pobrane: 1, nieudane: 1/.test(task.message), `raport w komunikacie zadania („${task.message}”)`);
    const meta = (await IS.History.listRuns())[0];
    assertDeepEqual([meta.images.ok, meta.images.failed, meta.images.duplicates, meta.images.skipped], [1, 1, 1, 0], 'raport obrazów w historii (pobrane/nieudane/duplikaty)');
    assertTrue(/SERVER_FORBIDDEN/.test(meta.images.failures[0].error), 'powód błędu per plik (np. ochrona przed hotlinkowaniem)');
    const hist = await IS.History.getRun(meta.id);
    assertTrue(hist.rows[0]['zdjecie (plik)'].endsWith('001-a1.jpg') && hist.rows[2]['zdjecie (plik)'] === hist.rows[0]['zdjecie (plik)'], 'kolumna z lokalną nazwą pliku (duplikat → ten sam plik)');
    assertEqual(hist.rows[1]['zdjecie (plik)'], '', 'nieudany plik → pusta nazwa');
    assertEqual(rows[3].zdjecie, '', 'obraz data: nie trafił do wierszy');
    const stored = JSON.stringify(browser.local.data);
    assertTrue(!/base64,AAAA/.test(stored), 'w storage nie ma danych obrazów (tylko adresy i nazwy)');
    assertEqual(browser.downloads.listeners.length, 0, 'listenery chrome.downloads.onChanged posprzątane');
    cleanup();
  }
};
