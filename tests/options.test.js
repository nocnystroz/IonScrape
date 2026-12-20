/*
 * Smoke test strony ustawień: ładuje PRAWDZIWY options.html z modułami do
 * jsdom na zamockowanym API Chrome i sprawdza sekcje dodane w v0.1.33:
 * zadania w tle (pauza/wznów/anuluj), harmonogram i "uruchom teraz"
 * przepisu, historię przebiegów (eksport, usuwanie, retencja).
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const { suite, assertEqual, assertDeepEqual, assertTrue, check } = require('./helpers');
const { makeStorageArea } = require('./fakeBrowser');
const { makeI18n } = require('./i18nMock');

const ROOT = path.join(__dirname, '..');

async function bootOptions(initialLocal, opts = {}) {
  const html = fs.readFileSync(path.join(ROOT, 'options/options.html'), 'utf8');
  const dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true, url: 'chrome-extension://test/options/options.html' });
  const { window } = dom;
  const local = makeStorageArea(JSON.parse(JSON.stringify(initialLocal || {})));
  const sentToRuntime = [];
  const downloads = [];
  const messageListeners = [];
  const permissionRequests = [];
  const api = {
    // chrome.i18n z PRAWDZIWYCH plików _locales (opts.lang: 'pl' | 'en').
    i18n: makeI18n(opts.lang || 'pl'),
    runtime: {
      lastError: null,
      onMessage: { addListener: (fn) => messageListeners.push(fn) },
      sendMessage: (msg, cb) => {
        sentToRuntime.push(msg);
        if (cb) setTimeout(() => cb(msg.type === 'ionscrape/recipe-run-now' ? { task: { id: 'nowe', status: 'queued' } } : { ok: true }), 0);
      },
      getURL: (p) => `chrome-extension://test/${p}`,
    },
    storage: { local, session: makeStorageArea({}) },
    permissions: {
      contains: (p, cb) => cb(true),
      request: (p, cb) => {
        permissionRequests.push(p);
        cb(true);
      },
      remove: (p, cb) => cb(true),
      getAll: (cb) => cb({ origins: [] }),
    },
    downloads: { download: (opts, cb) => { downloads.push(opts); cb && cb(); } },
    tabs: { create: async () => ({}) },
  };
  window.chrome = api;
  window.URL.createObjectURL = () => 'blob:test';
  window.URL.revokeObjectURL = () => {};

  const injected = ['window', 'document', 'chrome', 'location', 'Blob', 'URL', 'XLSX', 'FileReader', 'Event'];
  const saved = {};
  for (const n of injected) saved[n] = globalThis[n];
  globalThis.window = window;
  globalThis.document = window.document;
  globalThis.chrome = api;
  globalThis.location = window.location;
  globalThis.Blob = window.Blob;
  globalThis.URL = window.URL;
  globalThis.FileReader = window.FileReader;
  globalThis.Event = window.Event;
  // Ciężka biblioteka XLSX (~900 KB) nie jest potrzebna w teście — atrapa.
  window.XLSX = { utils: { json_to_sheet: () => ({}), aoa_to_sheet: () => ({}), book_new: () => ({}), book_append_sheet: () => {} }, write: () => new ArrayBuffer(0) };
  globalThis.XLSX = window.XLSX;
  const scripts = [...window.document.querySelectorAll('script')].map((s) => s.getAttribute('src')).filter((src) => !src.includes('xlsx.full.min.js'));
  for (const src of scripts) {
    new Function(fs.readFileSync(path.resolve(path.join(ROOT, 'options'), src), 'utf8'))();
    for (const ns of ['IonScrape', 'IonLayout', 'IonOptions']) if (window[ns]) globalThis[ns] = window[ns];
  }
  await new Promise((r) => setTimeout(r, 120));
  const cleanup = () => {
    for (const n of [...injected, 'IonScrape', 'IonLayout', 'IonOptions']) {
      if (saved[n] === undefined) delete globalThis[n];
      else globalThis[n] = saved[n];
    }
  };
  return { window, doc: window.document, local, sentToRuntime, downloads, messageListeners, permissionRequests, cleanup };
}

module.exports = async function run() {
  suite('options — zadania w tle, harmonogram, historia przebiegów');

  const now = Date.now();
  let ctx;
  try {
    ctx = await bootOptions({
      ionscrape_recipes: {
        'sklep.test': [
          {
            id: 'r1',
            name: 'Listing',
            startUrl: 'https://sklep.test/lista',
            list: { itemSelector: 'li', selectorType: 'css' },
            fields: [{ name: 'a', selector: 'b', selectorType: 'css' }],
            pagination: { enabled: true, mode: 'next-href' },
          },
        ],
      },
      ionscrape_tasks_index: ['t1', 't2'],
      ionscrape_task_t1: { id: 't1', status: 'running', phase: 'list', source: 'schedule', recipeName: 'Listing', pagesDone: 2, rowCount: 40, createdAt: now, cursor: {}, detailCursor: {} },
      ionscrape_task_t2: { id: 't2', status: 'paused', phase: 'detail', source: 'manual', recipeName: 'Inny', pagesDone: 1, rowCount: 5, createdAt: now - 10, cursor: {}, detailCursor: { total: 5 } },
      ionscrape_history_index: [
        { id: 'h1', recipeId: 'r1', recipeName: 'Listing', url: 'https://sklep.test/lista', status: 'done', source: 'schedule', finishedAt: now, rowCount: 3000, storedRowCount: 2, truncated: true, storedBytes: 100, columns: ['a', '__zmiana'], diff: { hasBaseline: true, added: 2, changed: 1, removed: 4, unchanged: 0 } },
        { id: 'h2', recipeId: 'r1', recipeName: 'Listing', url: 'https://sklep.test/lista', status: 'blocked', source: 'schedule', finishedAt: now - 1000, rowCount: 0, storedRowCount: 0, storedBytes: 2, columns: [], message: 'Brak zgody na domenę sklep.test' },
      ],
      ionscrape_history_rows_h1: [{ a: '1', __zmiana: 'nowy' }, { a: '2', __zmiana: 'zmieniony' }],
      ionscrape_history_rows_h2: [],
    });
    check(true, 'strona ustawień startuje bez wyjątku');
  } catch (err) {
    check(false, 'strona ustawień startuje bez wyjątku', err.message);
    return;
  }
  const { doc, window } = ctx;

  const taskRows = doc.querySelectorAll('.ion-task-row');
  assertEqual(taskRows.length, 2, 'lista zadań w tle pokazuje oba zadania');
  assertTrue(taskRows[0].textContent.includes('40 rekordów'), 'zadanie pokazuje postęp');
  taskRows[0].querySelector('.btn-task-pause').click();
  await new Promise((r) => setTimeout(r, 30));
  const pause = ctx.sentToRuntime.find((m) => m.type === 'ionscrape/task-control');
  assertTrue(pause && pause.action === 'pause' && pause.taskId === 't1', '„Wstrzymaj” wysyła TASK_CONTROL do service workera');
  assertTrue(!!doc.querySelector('.ion-task-row[data-task-id="t2"] .btn-task-resume'), 'wstrzymane zadanie ma przycisk „Wznów”');

  const recipeRow = doc.querySelector('.ion-recipe-row[data-recipe-id="r1"]');
  assertTrue(recipeRow.textContent.includes('Harmonogram wyłączony'), 'przepis pokazuje stan harmonogramu');
  recipeRow.querySelector('.btn-run-recipe').click();
  await new Promise((r) => setTimeout(r, 30));
  assertTrue(ctx.sentToRuntime.some((m) => m.type === 'ionscrape/recipe-run-now' && m.recipeId === 'r1'), '„Uruchom teraz” zleca przepis service workerowi');

  recipeRow.querySelector('.btn-edit-schedule').click();
  const form = recipeRow.querySelector('.ion-schedule-form');
  assertTrue(!!form, 'edytor harmonogramu otwiera się przy przepisie');
  form.querySelector('.sf-enabled').checked = true;
  form.querySelector('.sf-every').value = '30';
  form.querySelector('.sf-unit').value = 'minutes';
  recipeRow.querySelector('.btn-save-schedule').click();
  await new Promise((r) => setTimeout(r, 60));
  const storedRecipe = ctx.local.data.ionscrape_recipes['sklep.test'][0];
  assertEqual(storedRecipe.schedule.every, 30, 'harmonogram zapisany w przepisie');
  assertEqual(storedRecipe.schedule.unit, 'minutes', 'jednostka zapisana');
  assertTrue(ctx.sentToRuntime.some((m) => m.type === 'ionscrape/schedules-changed'), 'po zapisie harmonogramu worker przelicza alarmy');

  const histRows = doc.querySelectorAll('.ion-history-row');
  assertEqual(histRows.length, 2, 'historia pokazuje wszystkie przebiegi');
  assertTrue(histRows[0].textContent.includes('przycięta kopia'), 'przycięta kopia jest jasno oznaczona');
  assertTrue(histRows[0].textContent.includes('+2 nowych') && histRows[0].textContent.includes('−4 usuniętych'), 'historia pokazuje wynik diff');
  assertTrue(histRows[1].textContent.includes('Brak zgody'), 'zablokowany przebieg z powodem');
  assertTrue(histRows[1].querySelector('.btn-history-csv').disabled, 'eksport wyłączony dla przebiegu bez danych');

  histRows[0].querySelector('.btn-history-csv').click();
  await new Promise((r) => setTimeout(r, 30));
  assertEqual(ctx.downloads.length, 1, 'eksport CSV z historii pobiera plik (lokalnie)');
  assertTrue(/^listing-.*\.csv$/.test(ctx.downloads[0].filename), `nazwa pliku z nazwą przepisu i datą (${ctx.downloads[0].filename})`);

  doc.getElementById('ret-max-runs').value = '1';
  doc.getElementById('btn-save-retention').click();
  await new Promise((r) => setTimeout(r, 80));
  assertEqual(ctx.local.data.ionscrape_settings.history.maxRuns, 1, 'retencja zapisana');
  assertEqual(doc.querySelectorAll('.ion-history-row').length, 1, 'zmniejszenie retencji od razu przycina historię');
  assertTrue(!('ionscrape_history_rows_h2' in ctx.local.data), 'przycięte przebiegi zwalniają miejsce');

  // v0.1.45: usuwanie jest dwuetapowe — pierwsze kliknięcie tylko pyta.
  const delBtn = doc.querySelector('.ion-history-row .btn-history-delete');
  delBtn.click();
  await new Promise((r) => setTimeout(r, 30));
  assertTrue(delBtn.classList.contains('ion-confirming') && doc.querySelectorAll('.ion-history-row').length === 1, 'pierwsze kliknięcie „Usuń” prosi o potwierdzenie i niczego nie usuwa');
  delBtn.click();
  await new Promise((r) => setTimeout(r, 60));
  assertTrue(doc.getElementById('history-list').textContent.includes('Brak zapisanych'), 'usunięcie ostatniego przebiegu');
  void window;
  ctx.cleanup();

  suite('options — partie „Wiele URL-i” w zadaniach i historii');
  {
    const now2 = Date.now();
    const c2 = await bootOptions({
      ionscrape_recipes: {
        'sklep.test': [
          {
            id: 'r-l',
            name: 'Z listą',
            startUrl: null,
            list: { itemSelector: 'li', selectorType: 'css' },
            fields: [{ name: 'a', selector: 'b', selectorType: 'css' }],
            urlList: { enabled: true, urls: ['https://sklep.test/1', 'https://hurt.test/2'] },
          },
        ],
      },
      ionscrape_tasks_index: ['b1', 'b1-u0-a1'],
      ionscrape_task_b1: {
        id: 'b1', kind: 'batch', status: 'running', phase: 'batch', source: 'manual', recipeName: 'Partia', rowCount: 7, createdAt: now2, cursor: {},
        items: [{ url: 'https://sklep.test/1', status: 'ok' }, { url: 'https://hurt.test/2', status: 'running' }],
      },
      'ionscrape_task_b1-u0-a1': { id: 'b1-u0-a1', kind: 'child', parentId: 'b1', status: 'running', phase: 'list', createdAt: now2, cursor: {} },
      ionscrape_history_index: [
        {
          id: 'hb', kind: 'batch', recipeName: 'Partia', url: '2 URL-i (pierwszy: https://sklep.test/1)', status: 'done', source: 'manual', finishedAt: now2, rowCount: 2,
          storedRowCount: 2, storedBytes: 50, columns: ['__zrodlo', 'a'],
          batch: { urlCount: 2, ok: 1, error: 0, blocked: 1, skipped: 0, includeSource: true, failed: [] },
        },
      ],
      ionscrape_history_rows_hb: [{ __zrodlo: 'https://sklep.test/1', a: 'x' }, { __zrodlo: 'https://sklep.test/1', a: 'y' }],
    });
    const d2 = c2.doc;
    const tasks = d2.querySelectorAll('.ion-task-row');
    assertEqual(tasks.length, 1, 'zadania-dzieci partii nie są pokazywane osobno');
    assertTrue(/URL-e: 1\/2/.test(tasks[0].textContent), `partia pokazuje postęp „X z N URL-i” („${tasks[0].textContent.replace(/\s+/g, ' ').trim().slice(0, 120)}”)`);
    const rr = d2.querySelector('.ion-recipe-row[data-recipe-id="r-l"]');
    assertTrue(rr.textContent.includes('lista URL-i (2)'), 'przepis pokazuje, że ma listę URL-i');
    assertTrue(!rr.querySelector('.btn-run-recipe').disabled, 'przepis z listą da się uruchomić bez adresu startowego');
    const hr = d2.querySelector('.ion-history-row[data-run-id="hb"]');
    assertTrue(hr.textContent.includes('Partia: 2 adresy URL · ok: 1 · błędy: 0 · zablokowane: 1'), 'historia: metadane partii');
    const captured = [];
    c2.window.IonScrape.Export.exportCsv = (rows, cols) => captured.push({ rows, cols });
    hr.querySelector('.btn-history-csv').click();
    await new Promise((r) => setTimeout(r, 30));
    assertTrue(captured[0] && captured[0].cols[0] === 'URL źródłowy', 'eksport z historii: „URL źródłowy” zamiast __zrodlo');
    c2.cleanup();
  }

  suite('options — eksport i import przepisów (plik .json)');
  {
    const recipe = (id, name, extra = {}) => ({
      id,
      schemaVersion: 5,
      name,
      startUrl: 'https://sklep.test/lista',
      list: { itemSelector: 'li', selectorType: 'css' },
      fields: [{ id: 'f', name: 'cena', selector: '.c', selectorType: 'css', attribute: 'text', type: 'price' }],
      schedule: { enabled: true, every: 2, unit: 'hours', nextRunAt: Date.now() + 1000, lastRunAt: 5 },
      ...extra,
    });
    const c3 = await bootOptions({
      ionscrape_recipes: { 'sklep.test': [recipe('r1', 'Ceny'), recipe('r2', 'Opinie')] },
      ionscrape_history_index: [{ id: 'h1', recipeId: 'r1', status: 'done', rowCount: 1, finishedAt: Date.now() }],
      ionscrape_history_rows_h1: [{ cena: 1, tajne: 'dane przebiegu' }],
      ionscrape_domains: { 'sklep.test': { origin: 'https://sklep.test/*', active: true } },
    });
    const d3 = c3.doc;
    const blobs = [];
    c3.window.IonScrape.Export.downloadBlob = (blob, name) => blobs.push({ blob, name });
    const readText = (b) => (typeof b.text === 'function' ? b.text() : new Promise((res) => { const fr = new c3.window.FileReader(); fr.onload = () => res(String(fr.result)); fr.readAsText(b); }));
    assertTrue(!!d3.getElementById('btn-export-all-recipes') && d3.getElementById('btn-export-all-recipes').textContent.includes('Eksportuj wszystkie'), 'przyciski importu/eksportu z napisami z strings.js');
    d3.getElementById('btn-export-selected-recipes').click();
    await new Promise((r) => setTimeout(r, 20));
    assertTrue(/Zaznacz co najmniej jeden/.test(d3.getElementById('recipes-status').textContent), 'eksport zaznaczonych bez zaznaczenia → komunikat');
    d3.querySelector('.ion-recipe-row[data-recipe-id="r2"] .recipe-export-cb').checked = true;
    d3.getElementById('btn-export-selected-recipes').click();
    await new Promise((r) => setTimeout(r, 20));
    const one = JSON.parse(await readText(blobs[0].blob));
    assertDeepEqual(one.recipes.map((x) => x.recipe.name), ['Opinie'], 'eksport tylko zaznaczonych przepisów');
    d3.getElementById('btn-export-all-recipes').click();
    await new Promise((r) => setTimeout(r, 20));
    const allText = await readText(blobs[1].blob);
    const all = JSON.parse(allText);
    assertEqual(all.recipes.length, 2, 'eksport wszystkich przepisów');
    assertTrue(!/dane przebiegu|ionscrape_history|ionscrape_domains|grantedAt/.test(allText), 'eksport bez historii przebiegów, wyników i zgód na domeny');

    // Import pliku z konfliktem nazwy i zanieczyszczeniem prototypu.
    const imp = JSON.parse(allText);
    imp.recipes[0].recipe.id = 'obcy-1'; // ta sama nazwa „Ceny” → konflikt po nazwie
    imp.recipes[1].recipe = { ...imp.recipes[1].recipe, id: 'obcy-2', name: 'Nowy z pliku' };
    const text = JSON.stringify(imp).replace('"recipes":[', '"__proto__":{"skazone":true},"recipes":[');
    const file = new c3.window.File([text], 'przepisy.json', { type: 'application/json' });
    const input = d3.getElementById('recipes-import-file');
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    const pending = c3.window.IonOptions.importRecipes(input);
    await new Promise((r) => setTimeout(r, 60));
    const slot = d3.getElementById('recipes-import-slot');
    const items = slot.querySelectorAll('.rt-item');
    assertEqual(items.length, 2, 'podgląd importu: 2 przepisy');
    assertTrue(/przepis o tej nazwie już istnieje/.test(items[0].textContent), 'konflikt nazwy pokazany w podglądzie');
    items[0].querySelector('.rt-decision').value = 'keepBoth';
    slot.querySelector('.rt-apply').click();
    const result = await pending;
    assertEqual(result.imported.length, 2, 'import zapisany');
    const stored = c3.local.data.ionscrape_recipes['sklep.test'];
    assertDeepEqual(stored.map((r) => r.name), ['Ceny', 'Opinie', 'Ceny (import)', 'Nowy z pliku'], 'zachowaj oba → nowa nazwa; nowe przepisy dopisane');
    assertTrue(stored.slice(2).every((r) => r.schedule.enabled === false && r.schedule.nextRunAt === null), 'zaimportowane przepisy mają wyłączony i wyzerowany harmonogram');
    assertTrue(stored[0].schedule.enabled === true, 'istniejące przepisy bez zmian');
    assertTrue(({}).skazone === undefined, 'brak zanieczyszczenia prototypu');
    assertEqual(c3.local.data.ionscrape_domains['sklep.test'].active, true, 'import nie zmienia zgód na domeny');
    assertTrue(c3.sentToRuntime.some((m) => m.type === 'ionscrape/schedules-changed'), 'po imporcie przeliczenie harmonogramów');
    assertTrue(!!d3.querySelector('.ion-recipe-row[data-recipe-id="obcy-2"]'), 'lista przepisów odświeżona po imporcie');
    // Nieznany format → komunikat.
    const bad = new c3.window.File(['{"format":"cos-innego"}'], 'x.json');
    const input2 = d3.getElementById('recipes-import-file');
    Object.defineProperty(input2, 'files', { value: [bad], configurable: true });
    await c3.window.IonOptions.importRecipes(input2);
    assertTrue(/Nieznany format/.test(d3.getElementById('recipes-import-slot').textContent), 'nieznany format pliku → jasny komunikat');
    c3.cleanup();
  }
};
module.exports.bootOptions = bootOptions;
