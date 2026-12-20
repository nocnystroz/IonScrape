/*
 * Testy UI panelu v0.1.38 (prawdziwy popup.html + moduły w jsdom): typy pól,
 * selektor względny, edytor pól obliczanych z podglądem, pola z podstron,
 * eksport XLSX z typami, pobieranie obrazów z wyników (atrapa
 * chrome.downloads) oraz import/eksport przepisów w pasku przepisów.
 */
const { suite, assertEqual, assertDeepEqual, assertTrue } = require('./helpers');
const { bootPopup } = require('./popup.test');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fire(window, el, type) {
  el.dispatchEvent(new window.Event(type, { bubbles: true }));
}

function readBlob(window, blob) {
  if (blob && typeof blob.text === 'function') return blob.text();
  return new Promise((resolve, reject) => {
    const fr = new window.FileReader();
    fr.onload = () => resolve(String(fr.result));
    fr.onerror = () => reject(fr.error);
    fr.readAsText(blob);
  });
}

module.exports = async function run() {
  suite('panel — typ pola, opcje typu i selektor względny');
  {
    const ctx = await bootPopup({
      onTabMessage: (msg) => {
        if (msg.type === 'ionscrape/preview-request') return { rows: [{ tytul: 'Alfa', cena: 10, cena_waluta: 'PLN' }] };
        return { ok: true };
      },
    });
    const { P, window } = ctx;
    P.applyContainerResult({ itemSelector: 'li.p', itemSelectorXPath: '//li', matchCount: 3, snippetHtml: '' });
    P.applyFieldResult({ selector: 'span.t', selectorXPath: './/span', snippetHtml: '' });
    P.applyFieldResult({ selector: 'span.c', selectorXPath: './/span[2]', snippetHtml: '' });
    const rows = P.els.fieldsList.querySelectorAll('.ion-field-row[data-field-id]');
    const second = rows[1];
    assertTrue(!!second.querySelector('.field-type'), 'wiersz pola ma wybór typu');
    assertTrue(/1\) odczyt.*2\) czyszczenie.*3\) typ/.test(second.querySelector('.ion-type-order').textContent), 'UI opisuje kolejność: odczyt → czyszczenie → typ');
    const typeSel = second.querySelector('.field-type');
    typeSel.value = 'price';
    fire(window, typeSel, 'change');
    assertEqual(P.state.recipe.fields[1].type, 'price', 'wybór typu „cena” zapisuje się w polu');
    const mode = second.querySelector('[data-opt="currencyMode"]');
    assertTrue(!!mode, 'po zmianie typu pojawiają się opcje typu (waluta)');
    mode.value = 'suffix';
    fire(window, mode, 'change');
    assertEqual(P.state.recipe.fields[1].typeOptions.currencyMode, 'suffix', 'opcja typu zapisuje się');
    const locale = second.querySelector('[data-opt="locale"]');
    locale.value = 'pl';
    fire(window, locale, 'change');
    assertEqual(P.state.recipe.fields[1].typeOptions.locale, 'pl', 'jawny wybór formatu liczb (PL)');
    const onErr = second.querySelector('.field-on-error');
    onErr.value = 'raw';
    fire(window, onErr, 'change');
    assertEqual(P.state.recipe.fields[1].onError, 'raw', 'zachowanie przy błędzie: „zostaw surowy tekst”');
    typeSel.value = 'date';
    fire(window, typeSel, 'change');
    const tzMode = second.querySelector('.field-tz-mode');
    tzMode.value = 'fixed';
    fire(window, tzMode, 'change');
    const tzFixed = second.querySelector('.field-tz-fixed');
    tzFixed.value = '+02:00';
    fire(window, tzFixed, 'input');
    assertEqual(P.state.recipe.fields[1].typeOptions.timezone, '+02:00', 'data: jawna strefa czasowa');
    const rel = second.querySelector('.field-rel-mode');
    rel.value = 'afterLabel';
    fire(window, rel, 'change');
    const lbl = second.querySelector('.field-rel-label');
    assertEqual(lbl.style.display, '', 'tryb „tekst po etykiecie” odsłania pole etykiety');
    lbl.value = 'Cena:';
    fire(window, lbl, 'input');
    assertDeepEqual([P.state.recipe.fields[1].relative.mode, P.state.recipe.fields[1].relative.label], ['afterLabel', 'Cena:'], 'selektor względny zapisany');
    const run = P.buildRecipeForRun();
    assertDeepEqual([run.fields[1].type, run.fields[1].typeOptions.timezone, run.fields[1].relative.label], ['date', '+02:00', 'Cena:'], 'przepis do uruchomienia niesie typ i selektor względny');
    const name = rows[0].querySelector('.field-name');
    name.value = '__tajne';
    fire(window, name, 'input');
    assertEqual(P.state.recipe.fields[0].name, 'tajne', 'nazwa z prefiksem „__” (zarezerwowanym) jest poprawiana');
    // Pole wskazane na obrazku od razu dostaje typ „obraz”.
    P.applyFieldResult({ selector: 'img', selectorXPath: './/img', snippetHtml: '', suggestedAttribute: 'src' });
    assertEqual(P.state.recipe.fields[2].type, 'image', 'pole z obrazka → typ „Obraz (adres)”');
    ctx.cleanup();
  }

  suite('panel — pole obliczane: edytor, podgląd na 1. wierszu i w tabeli, cykle');
  {
    const ctx = await bootPopup({
      onTabMessage: (msg) => {
        if (msg.type === 'ionscrape/preview-request') return { rows: [{ tytul: 'Alfa', cena: 10 }, { tytul: 'Beta', cena: 20 }] };
        return { ok: true };
      },
    });
    const { P, window } = ctx;
    P.applyContainerResult({ itemSelector: 'li.p', itemSelectorXPath: '//li', matchCount: 3, snippetHtml: '' });
    P.applyFieldResult({ selector: 'span.t', selectorXPath: './/span', snippetHtml: '' });
    P.els.btnAddComputed.click();
    const f = P.state.recipe.fields[1];
    assertDeepEqual([f.kind, f.compute.op], ['computed', 'template'], '„➕ Pole obliczane” dodaje pole bez selektora');
    const li = P.els.fieldsList.querySelector(`[data-field-id="${f.id}"]`);
    assertTrue(!li.querySelector('.field-verify') && !li.querySelector('.field-selector'), 'pole obliczane nie ma selektora ani weryfikacji');
    const tpl = li.querySelector('[data-p="template"]');
    tpl.value = '{tytul} za {cena} zł';
    fire(window, tpl, 'input');
    assertEqual(P.state.recipe.fields[1].compute.template, '{tytul} za {cena} zł', 'szablon zapisany w polu');
    await sleep(450); // debounce podglądu (300 ms) + odpowiedź karty
    const preview = li.querySelector('.cmp-preview').textContent;
    assertTrue(/Alfa za 10 zł/.test(preview), `podgląd wyniku na pierwszym wierszu („${preview}”)`);
    const table = P.els.previewWrap.textContent;
    assertTrue(/Beta za 20 zł/.test(table), 'tabela podglądu pokazuje pole obliczane dla wszystkich wierszy');
    // Zmiana operacji: działanie na liczbach.
    const op = li.querySelector('.cmp-op');
    op.value = 'math';
    fire(window, op, 'change');
    const liM = P.els.fieldsList.querySelector(`[data-field-id="${f.id}"]`);
    const a = liM.querySelector('[data-p="a"]');
    a.value = 'cena';
    fire(window, a, 'input');
    const b = liM.querySelector('[data-p="b"]');
    b.value = '1,23';
    fire(window, b, 'input');
    const dec = liM.querySelector('[data-p="decimals"]');
    dec.value = '2';
    fire(window, dec, 'input');
    const opr = liM.querySelector('[data-p="operator"]');
    opr.value = '*';
    fire(window, opr, 'change');
    assertTrue(/12\.3/.test(liM.querySelector('.cmp-preview').textContent), 'podgląd przelicza się od razu (bez odpytywania strony)');
    // Cykl: dwa pola obliczane wzajemnie od siebie zależne.
    P.els.btnAddComputed.click();
    P.els.btnAddComputed.click();
    const [c1, c2] = P.state.recipe.fields.slice(2);
    c1.name = 'x';
    c1.compute = { op: 'copy', source: 'y' };
    c2.name = 'y';
    c2.compute = { op: 'copy', source: 'x' };
    P.renderFieldsList();
    const warn = P.els.fieldsList.querySelector(`[data-field-id="${c1.id}"] .cmp-warn`).textContent;
    assertTrue(/cykliczna/.test(warn), `ostrzeżenie o cyklu w edytorze („${warn}”)`);
    const prevX = P.els.fieldsList.querySelector(`[data-field-id="${c1.id}"] .cmp-preview`).textContent;
    assertTrue(/⚠️/.test(prevX), 'podgląd pola w cyklu pokazuje błąd zamiast wartości');
    const ctxCol = P.state.recipe.fields.length;
    P.els.btnAddComputed.click();
    const ctxField = P.state.recipe.fields[ctxCol];
    const liC = P.els.fieldsList.querySelector(`[data-field-id="${ctxField.id}"]`);
    const opC = liC.querySelector('.cmp-op');
    opC.value = 'context';
    fire(window, opC, 'change');
    const what = P.els.fieldsList.querySelector(`[data-field-id="${ctxField.id}"] [data-p="what"]`);
    what.value = 'rowNumber';
    fire(window, what, 'change');
    assertEqual(P.els.fieldsList.querySelector(`[data-field-id="${ctxField.id}"] .cmp-volatile`).style.display, '', 'pole zmienne (numer wiersza) ma informację o pominięciu w diff');
    const forRun = P.buildRecipeForRun();
    assertDeepEqual([forRun.fields[1].kind, forRun.fields[1].compute.operator, forRun.fields[1].compute.b], ['computed', '*', '1,23'], 'pole obliczane trafia do przepisu dla service workera');
    const saved = P.cloneRecipeForSave();
    assertEqual(saved.fields[1].compute.op, 'math', 'zapis przepisu zachowuje pole obliczane');
    ctx.cleanup();
  }

  suite('panel — typy dla pól z podstron i eksport XLSX z typami');
  {
    const ctx = await bootPopup({
      onTabMessage: (msg) => {
        if (msg.type === 'ionscrape/preview-request') return { rows: [{ link: 'https://przyklad.test/p/1' }] };
        if (msg.type === 'ionscrape/start-pick-field') return { selector: '.waga', selectorXPath: './/div', snippetHtml: '' };
        return { ok: true };
      },
    });
    const { P, window } = ctx;
    P.applyContainerResult({ itemSelector: 'li.p', itemSelectorXPath: '//li', matchCount: 3, snippetHtml: '' });
    P.applyFieldResult({ selector: 'a', selectorXPath: './/a', snippetHtml: '', suggestedAttribute: 'href' });
    P.state.recipe.fields[0].name = 'link';
    P.state.recipe.fields[0].type = 'price';
    P.renderFieldsList();
    await P.onAddDetailField();
    const row = P.els.detailFieldsList.querySelector('.ion-field-row');
    const sel = row.querySelector('.field-type');
    assertTrue(!!sel, 'pole z podstrony ma wybór typu');
    sel.value = 'number';
    fire(window, sel, 'change');
    assertEqual(P.state.recipe.detail.fields[0].type, 'number', 'typ pola z podstrony zapisany');
    P.state.recipe.detail.enabled = true;
    assertEqual(P.buildRecipeForRun().detail.fields[0].type, 'number', 'typ pola z podstrony trafia do service workera');
    const captured = [];
    window.IonScrape.Export.exportXlsx = (rows, cols, name, opts) => captured.push(opts);
    P.state.job = { jobId: 'j', rows: [{ link: 5, podstrona1: 2 }] };
    P.exportRows('xlsx');
    assertDeepEqual(captured[0].columnTypes, { link: 'number', link_waluta: 'text', podstrona1: 'number' }, 'eksport XLSX dostaje typy kolumn (lista + kolumna waluty + podstrony)');
    ctx.cleanup();
  }

  suite('panel — pobieranie obrazów z wyników (kolejka, nazwy, raport, kolumna w eksporcie)');
  {
    const ctx = await bootPopup();
    const { P, window, mock } = ctx;
    const requests = [];
    const listeners = [];
    mock.api.downloads = {
      download: (opts, cb) => {
        requests.push(opts);
        const id = requests.length;
        setTimeout(() => cb(id), 0);
        setTimeout(() => {
          const state = opts.url.includes('403') ? { state: { current: 'interrupted' }, error: { current: 'SERVER_FORBIDDEN' } } : { state: { current: 'complete' } };
          for (const fn of [...listeners]) fn({ id, ...state });
        }, 2);
      },
      onChanged: { addListener: (fn) => listeners.push(fn), removeListener: (fn) => listeners.splice(listeners.indexOf(fn), 1) },
      cancel: (id, cb) => cb && cb(),
    };
    P.applyContainerResult({ itemSelector: 'li.p', itemSelectorXPath: '//li', matchCount: 3, snippetHtml: '' });
    P.applyFieldResult({ selector: 'span', selectorXPath: './/span', snippetHtml: '' });
    P.applyFieldResult({ selector: 'img', selectorXPath: './/img', snippetHtml: '', suggestedAttribute: 'src' });
    P.state.recipe.fields[0].name = 'tytul';
    P.state.recipe.fields[1].name = 'zdjecie';
    P.state.recipe.name = 'Sklep';
    P.state.job = {
      jobId: 'j',
      finished: true,
      rows: [
        { tytul: 'Ala', zdjecie: 'https://cdn.test/a.png' },
        { tytul: 'Ola', zdjecie: 'https://cdn.test/403.png' },
        { tytul: 'Ela', zdjecie: 'https://cdn.test/a.png' },
        { tytul: 'Iza', zdjecie: '' },
      ],
    };
    P.renderImagesCard();
    assertEqual(P.els.imagesDetails.style.display, '', 'sekcja obrazów widoczna przy wynikach');
    assertTrue(!!P.els.imagesColumns.querySelector('.images-col[value="zdjecie"]'), 'kolumna z obrazami zaproponowana (pole typu „obraz”)');
    P.els.imagesPattern.value = '{nr}-{slug:tytul}.{rozszerzenie}';
    fire(window, P.els.imagesPattern, 'change');
    P.els.imagesDelay.value = '0';
    fire(window, P.els.imagesDelay, 'change');
    const res = await P.onDownloadImages();
    assertEqual(requests.length, 2, 'deduplikacja po URL: 2 pobrania dla 3 adresów');
    assertTrue(/^IonScrape\/sklep-\d{4}-\d{2}-\d{2}_\d{4}\/001-ala\.png$/.test(requests[0].filename), `nazwa pliku z wzorca i podkatalog (${requests[0].filename})`);
    assertDeepEqual([res.result.ok.length, res.result.failed.length], [1, 1], 'raport: 1 pobrany, 1 nieudany');
    assertTrue(/pobrane: 1, nieudane: 1/.test(P.els.imagesStatus.textContent) && /SERVER_FORBIDDEN/.test(P.els.imagesStatus.textContent), 'status z raportem i powodem błędu');
    assertEqual(P.state.recipe.images.filenamePattern, '{nr}-{slug:tytul}.{rozszerzenie}', 'ustawienia obrazów zapisane w przepisie');
    const captured = [];
    window.IonScrape.Export.exportCsv = (rows, cols) => captured.push({ rows, cols });
    P.exportRows('csv');
    assertTrue(captured[0].cols.includes('zdjecie (plik)'), 'eksport ma kolumnę z lokalną nazwą pliku');
    assertEqual(captured[0].rows[2]['zdjecie (plik)'], captured[0].rows[0]['zdjecie (plik)'], 'duplikat w eksporcie wskazuje ten sam plik');
    assertTrue(P.state.job.rows[0]['zdjecie (plik)'] === undefined, 'wiersze zadania bez zmian (kolumna tylko w eksporcie)');
    P.els.imagesAuto.checked = true;
    fire(window, P.els.imagesAuto, 'change');
    assertEqual(P.buildRecipeForRun().images.auto, true, 'opcja „pobieraj automatycznie” trafia do przepisu dla service workera');
    ctx.cleanup();
  }

  suite('panel — eksport i import przepisów (pasek przepisów)');
  {
    const existing = {
      id: 'r1',
      schemaVersion: 5,
      name: 'Lista',
      startUrl: 'https://przyklad.test/lista',
      list: { itemSelector: 'li', selectorType: 'css', snippetHtml: '<li>x</li>' },
      fields: [{ id: 'f1', name: 'a', selector: '.a', selectorType: 'css', attribute: 'text', type: 'number' }],
      schedule: { enabled: true, every: 1, unit: 'hours', nextRunAt: 123 },
    };
    const ctx = await bootPopup({ initialLocalStorage: { ionscrape_recipes: { 'przyklad.test': [existing] }, ionscrape_history_index: [] } });
    const { P, window, mock } = ctx;
    await P.loadRecipes();
    const blobs = [];
    window.IonScrape.Export.downloadBlob = (blob, name) => blobs.push({ blob, name });
    window.document.getElementById('btn-export-recipes').click();
    assertEqual(blobs.length, 1, 'eksport przepisów domeny zapisuje plik');
    assertTrue(/^ionscrape-przepis-lista-\d{4}-\d{2}-\d{2}\.json$/.test(blobs[0].name), `nazwa pliku eksportu (${blobs[0].name})`);
    const text = await readBlob(window, blobs[0].blob);
    const data = JSON.parse(text);
    assertDeepEqual([data.format, data.schemaVersion, data.recipes.length], ['ionscrape-recipes', 10, 1], 'plik eksportu ma obwolutę');
    assertTrue(!/snippetHtml|nextRunAt/.test(text), 'eksport bez podglądu HTML i stanu harmonogramu');

    // Import: ten sam przepis (konflikt id) + nowy.
    data.recipes.push({ hostname: 'inna.test', recipe: { ...data.recipes[0].recipe, id: 'r2', name: 'Inny' } });
    data.recipes[0].recipe.name = 'Lista v2';
    const file = new window.File([JSON.stringify(data)], 'przepisy.json', { type: 'application/json' });
    const input = window.document.getElementById('recipes-import-file');
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    const pending = P.onImportRecipesFile({ target: input });
    await sleep(50);
    const slot = window.document.getElementById('recipe-transfer-slot');
    assertTrue(/2 przepisów \(konflikty: 1/.test(slot.textContent), `podgląd importu z liczbą konfliktów („${slot.textContent.replace(/\s+/g, ' ').slice(0, 90)}”)`);
    assertTrue(/nie nadaje zgód/.test(slot.textContent), 'podgląd informuje, że import nie nadaje zgód i nie włącza harmonogramu');
    const items = slot.querySelectorAll('.rt-item');
    assertEqual(items[0].querySelector('.rt-decision').value, 'skip', 'konflikt: domyślnie „pomiń”');
    items[0].querySelector('.rt-decision').value = 'overwrite';
    slot.querySelector('.rt-apply').click();
    const result = await pending;
    assertDeepEqual([result.imported.length, result.skipped], [2, 0], 'zaimportowano 2 przepisy');
    const store = mock.storage.local.ionscrape_recipes;
    assertEqual(store['przyklad.test'][0].name, 'Lista v2', 'nadpisanie istniejącego przepisu');
    assertTrue(store['inna.test'] && store['inna.test'][0].schedule.enabled === false, 'nowa domena dodana, harmonogram wyłączony');
    assertTrue(!mock.sentToRuntime.some((m) => m.type && /permission/i.test(m.type)), 'import nie prosi o zgody na domeny');
    assertTrue(mock.sentToRuntime.some((m) => m.type === 'ionscrape/schedules-changed'), 'po imporcie service worker przelicza harmonogramy');
    assertTrue(/Zaimportowano: 2/.test(window.document.getElementById('recipe-transfer-slot').textContent), 'komunikat po imporcie');

    // Zły plik → jasny komunikat, nic nie zapisane.
    const bad = new window.File([JSON.stringify({ format: 'ionscrape-recipes', schemaVersion: 99, recipes: [{}] })], 'x.json');
    const input2 = window.document.getElementById('recipes-import-file');
    Object.defineProperty(input2, 'files', { value: [bad], configurable: true });
    await P.onImportRecipesFile({ target: input2 });
    assertTrue(/nowszej wersji/.test(window.document.getElementById('recipe-transfer-slot').textContent), 'zbyt nowa wersja schematu → komunikat w panelu');
    ctx.cleanup();
  }
};
