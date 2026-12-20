/*
 * „Wiele URL-i naraz” END-TO-END: partia w service workerze
 * (background/taskRunner.js: startBatch/runBatch/retryBatch) na fałszywej
 * przeglądarce z PRAWDZIWYMI content scriptami (tests/fakeBrowser.js).
 * Żaden test nie otwiera panelu.
 */
const { suite, assertEqual, assertDeepEqual, assertTrue } = require('./helpers');
const { createFakeBrowser, loadServiceWorker, FAST_CONFIG, waitFor } = require('./fakeBrowser');

const A = 'https://sklep.test/*';
const B = 'https://hurt.test/*';
const NO = 'https://obcy.test/*';

const BATCH_CONFIG = { ...FAST_CONFIG, batchPollMs: 5 };

function listPage(items, { next = null } = {}) {
  const lis = items.map((t) => `<li class="p"><span class="t">${t}</span></li>`).join('');
  return `<ul id="list">${lis}</ul>${next ? `<a class="next" href="${next}">Następna</a>` : ''}`;
}

function recipe(extra = {}) {
  return {
    id: extra.id || 'r-batch',
    name: 'Partia',
    list: { itemSelector: 'li.p', selectorType: 'css' },
    fields: [{ name: 'tytul', selector: 'span.t', selectorType: 'css', attribute: 'text' }],
    pagination: { enabled: false, mode: 'next-href', selectorType: 'css', maxPages: 10, delayMs: 0, stepTimeoutMs: 300, ...(extra.pagination || {}) },
    dedupe: { enabled: true, keyFields: [], ...(extra.dedupe || {}) },
    detail: { enabled: false, fields: [] },
    diff: extra.diff || { enabled: false, keyFields: [] },
  };
}

function settings(extra = {}) {
  return { concurrency: 2, delayMs: 0, maxRetries: 1, limit: 500, dedupeScope: 'global', includeSourceColumn: true, ...extra };
}

async function waitBatch(IS, id, timeoutMs = 10000) {
  await waitFor(async () => IS.Tasks.isFinal(await IS.Tasks.getTask(id)), timeoutMs);
  await IS.TaskRunner.idle();
  return { task: await IS.Tasks.getTask(id), rows: await IS.Tasks.getRows(id) };
}

async function runBatch(IS, spec, timeoutMs) {
  const res = await IS.TaskRunner.startBatch(spec);
  if (!res.task) return { res };
  return { res, ...(await waitBatch(IS, res.task.id, timeoutMs)) };
}

const byUrl = (task) => Object.fromEntries(task.items.map((it) => [it.url, it]));

module.exports = async function run() {
  // ------------------------------------------------------------------
  suite('partia URL-i — ten sam przepis, status per URL, błąd jednego nie zatrzymuje reszty');
  {
    const pages = (url) => {
      const u = new URL(url);
      if (u.hostname === 'sklep.test' && u.pathname === '/a') return listPage(['A1', 'A2']);
      if (u.hostname === 'sklep.test' && u.pathname === '/zepsuty') return { hang: true }; // nigdy się nie ładuje
      if (u.hostname === 'hurt.test') return listPage(['H1']);
      if (u.hostname === 'obcy.test') return listPage(['TAJNE']);
      return undefined;
    };
    const browser = createFakeBrowser({ pages, granted: [A, B] });
    const { IS, cleanup } = loadServiceWorker(browser, { ...BATCH_CONFIG, tabLoadTimeoutMs: 120 });
    const urls = ['https://sklep.test/a', 'https://obcy.test/x', 'https://sklep.test/zepsuty', 'https://hurt.test/h'];
    const { task, rows } = await runBatch(IS, { recipe: recipe(), urls, settings: settings({ concurrency: 1, maxRetries: 1 }), source: 'manual' });
    const it = byUrl(task);
    assertEqual(task.kind, 'batch', 'zadanie jest partią');
    assertEqual(task.status, 'done', 'partia kończy się „done” mimo błędów pojedynczych URL-i');
    assertEqual(it['https://sklep.test/a'].status, 'ok', 'URL 1: ok');
    assertEqual(it['https://obcy.test/x'].status, 'blocked', 'URL z domeny bez zgody: zablokowany');
    assertTrue(/Brak zgody na domenę obcy\.test/.test(it['https://obcy.test/x'].message), 'jasny komunikat z nazwą domeny');
    assertTrue(/nie otwarto karty/.test(it['https://obcy.test/x'].message), 'komunikat: nie otwarto karty, nic nie wstrzyknięto');
    assertEqual(it['https://obcy.test/x'].attempts, 0, 'zgoda sprawdzona PRZED startem: nie powstało nawet zadanie-dziecko');
    assertEqual(it['https://sklep.test/zepsuty'].status, 'error', 'URL, który się nie ładuje: błąd (po ponowieniach)');
    assertTrue(/nie pomogło 1 ponowień/.test(it['https://sklep.test/zepsuty'].message), `retry z backoffem wg ustawień partii („${it['https://sklep.test/zepsuty'].message}”)`);
    assertEqual(it['https://hurt.test/h'].status, 'ok', 'URL za zepsutym też zebrany — partia jedzie dalej');
    assertDeepEqual(rows.map((r) => r.tytul), ['A1', 'A2', 'H1'], 'wiersze z udanych URL-i (bez zablokowanego)');
    assertDeepEqual(rows.map((r) => r.__zrodlo), ['https://sklep.test/a', 'https://sklep.test/a', 'https://hurt.test/h'], 'każdy wiersz ma kolumnę __zrodlo z URL-em źródłowym');
    assertEqual(Object.keys(rows[0])[0], '__zrodlo', '__zrodlo jest pierwszą kolumną');
    assertTrue(!browser.stats.created.some((u) => u.includes('obcy.test')), 'dla domeny bez zgody NIE otwarto karty');
    assertTrue(!browser.stats.injections.some((u) => u.includes('obcy.test')), 'na domenę bez zgody NIC nie wstrzyknięto');
    const hist = await IS.History.listRuns();
    assertEqual(hist.length, 1, 'JEDEN wpis historii dla całej partii (nie po jednym na URL)');
    const b = hist[0].batch;
    assertDeepEqual([b.urlCount, b.ok, b.error, b.blocked, b.skipped], [4, 2, 1, 1, 0], 'historia: liczba URL-i i ok/błąd/zablokowane');
    assertEqual(hist[0].rowCount, 3, 'historia: łączna liczba wierszy');
    assertEqual(hist[0].kind, 'batch', 'historia: rodzaj „partia”');
    assertTrue(b.failed.some((f) => f.status === 'blocked'), 'historia: lista nieudanych z powodami');
    const leftover = (await IS.Tasks.listTasks()).filter((t) => t.parentId);
    assertEqual(leftover.length, 0, 'zadania-dzieci usunięte po zebraniu wierszy');
    assertEqual(browser.tabs.size, 0, 'wszystkie karty w tle zamknięte');
    assertTrue(!browser.alarms.has('ionscrape-keepalive'), 'alarm keepalive usunięty po zakończeniu');
    const s = IS.Tasks.summarize(task);
    assertTrue(/4 z 4 URL-i/.test(IS.Tasks.describe(s)), `opis postępu partii („${IS.Tasks.describe(s)}”)`);
    cleanup();
  }

  suite('partia URL-i — paginacja z przepisu działa w każdym URL-u');
  {
    const pages = (url) => {
      const u = new URL(url);
      const n = parseInt(u.searchParams.get('page') || '1', 10);
      const last = u.pathname === '/k1' ? 3 : 2;
      return listPage([`${u.pathname.slice(1)}-${n}`], { next: n < last ? `${u.pathname}?page=${n + 1}` : null });
    };
    const browser = createFakeBrowser({ pages, granted: [A] });
    const { IS, cleanup } = loadServiceWorker(browser, BATCH_CONFIG);
    const { task, rows } = await runBatch(IS, {
      recipe: recipe({ pagination: { enabled: true, mode: 'next-href', selector: 'a.next' } }),
      urls: ['https://sklep.test/k1', 'https://sklep.test/k2'],
      settings: settings({ concurrency: 1 }),
    });
    assertDeepEqual(rows.map((r) => r.tytul), ['k1-1', 'k1-2', 'k1-3', 'k2-1', 'k2-2'], 'każdy URL to osobny start z własną paginacją');
    assertDeepEqual(task.items.map((i) => i.pages), [3, 2], 'liczba stron per URL');
    assertEqual(task.pagesDone, 5, 'partia sumuje strony');
    cleanup();
  }
  {
    const browser = createFakeBrowser({ pages: () => listPage(['X']), granted: [A] });
    const { IS, cleanup } = loadServiceWorker(browser, BATCH_CONFIG);
    const res = await IS.TaskRunner.startBatch({
      recipe: recipe({ pagination: { enabled: true, mode: 'url-pattern', urlPattern: { pattern: 'https://sklep.test/?p={n}' } } }),
      urls: ['https://sklep.test/a'],
    });
    assertTrue(res.error && /wzorzec/.test(res.error), 'tryb paginacji „wzorzec URL” jest odrzucany z czytelnym błędem');
    const empty = await IS.TaskRunner.startBatch({ recipe: recipe(), urls: ['ftp://x', 'zly'] });
    assertTrue(empty.error && /poprawnego adresu/.test(empty.error), 'lista bez poprawnych adresów jest odrzucana');
    assertEqual((await IS.Tasks.listTasks()).length, 0, 'odrzucona partia nie tworzy zadania');
    cleanup();
  }

  // ------------------------------------------------------------------
  suite('partia URL-i — zgoda po przekierowaniu');
  {
    const pages = (url) => {
      const u = new URL(url);
      if (u.pathname === '/przekieruj') return { redirect: 'https://obcy.test/login' };
      if (u.hostname === 'obcy.test') return listPage(['TAJNE']);
      return listPage(['OK1']);
    };
    const browser = createFakeBrowser({ pages, granted: [A], hideUnapprovedUrls: true });
    const { IS, cleanup } = loadServiceWorker(browser, BATCH_CONFIG);
    const { task, rows } = await runBatch(IS, {
      recipe: recipe(),
      urls: ['https://sklep.test/przekieruj', 'https://sklep.test/ok'],
      settings: settings(),
    });
    const it = byUrl(task);
    assertEqual(browser.stats.redirects.length, 1, 'strona faktycznie przekierowała');
    assertEqual(it['https://sklep.test/przekieruj'].status, 'blocked', 'przekierowanie na domenę bez zgody → zablokowany');
    assertTrue(/przekierowała/.test(it['https://sklep.test/przekieruj'].message), 'komunikat mówi o przekierowaniu');
    assertTrue(!browser.stats.injections.some((u) => u.includes('obcy.test')), 'po przekierowaniu NIC nie wstrzyknięto');
    assertDeepEqual(rows.map((r) => r.tytul), ['OK1'], 'reszta partii zebrana');
    cleanup();
  }

  // ------------------------------------------------------------------
  suite('partia URL-i — deduplikacja globalna vs per URL');
  {
    const pages = (url) => (new URL(url).pathname === '/1' ? listPage(['X', 'Y']) : listPage(['Y', 'Z']));
    const browser = createFakeBrowser({ pages, granted: [A] });
    const { IS, cleanup } = loadServiceWorker(browser, BATCH_CONFIG);
    const urls = ['https://sklep.test/1', 'https://sklep.test/2'];
    const g = await runBatch(IS, { recipe: recipe(), urls, settings: settings({ concurrency: 1, dedupeScope: 'global' }) });
    assertDeepEqual(g.rows.map((r) => r.tytul), ['X', 'Y', 'Z'], 'globalnie: „Y” z drugiego URL-a pominięte mimo innego __zrodlo');
    assertEqual(g.task.items[1].rows, 2, 'licznik wierszy URL-a = zebrane (przed dedupe partii)');
    const p = await runBatch(IS, { recipe: recipe(), urls, settings: settings({ concurrency: 1, dedupeScope: 'per-url' }) });
    assertDeepEqual(p.rows.map((r) => r.tytul), ['X', 'Y', 'Y', 'Z'], 'per URL: powtórka z innego URL-a zostaje');
    const off = await runBatch(IS, { recipe: recipe({ dedupe: { enabled: false } }), urls, settings: settings({ concurrency: 1 }) });
    assertEqual(off.rows.length, 4, 'deduplikacja wyłączona w przepisie → nic nie jest pomijane');
    const key = await runBatch(IS, {
      recipe: recipe({ dedupe: { enabled: true, keyFields: ['tytul'] } }),
      urls,
      settings: settings({ concurrency: 1 }),
    });
    assertEqual(key.rows.length, 3, 'globalnie z polami klucza z przepisu');
    cleanup();
  }

  // ------------------------------------------------------------------
  suite('partia URL-i — limit współbieżności i odstęp między startami');
  {
    const browser = createFakeBrowser({ pages: () => listPage(['W']), granted: [A], loadDelayMs: 25 });
    let maxOpen = 0;
    const origCreate = browser.api.tabs.create;
    const starts = [];
    browser.api.tabs.create = async (opts) => {
      starts.push(Date.now());
      const r = await origCreate(opts);
      maxOpen = Math.max(maxOpen, browser.tabs.size);
      return r;
    };
    const { IS, cleanup } = loadServiceWorker(browser, BATCH_CONFIG);
    const urls = Array.from({ length: 6 }, (_, i) => `https://sklep.test/w${i}`);
    const { task } = await runBatch(IS, { recipe: recipe(), urls, settings: settings({ concurrency: 2, delayMs: 0 }) });
    assertEqual(task.items.filter((i) => i.status === 'ok').length, 6, 'wszystkie 6 URL-i zebrane');
    assertTrue(maxOpen <= 2, `maks. 2 karty naraz (było ${maxOpen})`);
    assertTrue(maxOpen === 2, 'współbieżność faktycznie wykorzystana (2 naraz)');
    starts.length = 0;
    await runBatch(IS, { recipe: recipe(), urls: urls.slice(0, 3), settings: settings({ concurrency: 4, delayMs: 60 }) });
    const gaps = starts.slice(1).map((t, i) => t - starts[i]);
    assertTrue(gaps.every((g) => g >= 45), `odstęp między startami URL-i ≥ ustawionego (${gaps.join(', ')} ms)`);
    cleanup();
  }

  // ------------------------------------------------------------------
  suite('partia URL-i — pauza, wznowienie, anulowanie');
  {
    const browser = createFakeBrowser({
      pages: (url) => {
        const u = new URL(url);
        const n = parseInt(u.searchParams.get('page') || '1', 10);
        return listPage([`${u.pathname}-${n}`], { next: n < 3 ? `${u.pathname}?page=${n + 1}` : null });
      },
      granted: [A],
    });
    const { IS, cleanup } = loadServiceWorker(browser, BATCH_CONFIG);
    const urls = ['https://sklep.test/p1', 'https://sklep.test/p2', 'https://sklep.test/p3'];
    const res = await IS.TaskRunner.startBatch({
      recipe: recipe({ pagination: { enabled: true, mode: 'next-href', selector: 'a.next', delayMs: 30 } }),
      urls,
      settings: settings({ concurrency: 1 }),
    });
    const id = res.task.id;
    await waitFor(async () => ((await IS.Tasks.getTask(id)).items[0].pages || 0) >= 1);
    await browser.sendToBackground({ type: IS.MSG.TASK_CONTROL, taskId: id, action: 'pause' });
    await waitFor(async () => (await IS.Tasks.getTask(id)).status === 'paused', 5000);
    const paused = await IS.Tasks.getTask(id);
    assertEqual(paused.status, 'paused', 'pauza partii');
    const child = await IS.Tasks.getTask(paused.items[0].childId);
    assertEqual(child && child.status, 'paused', 'bieżący URL też wstrzymany (na granicy kroku)');
    const snap = JSON.stringify(paused.items.map((i) => [i.status, i.pages]));
    await new Promise((r) => setTimeout(r, 120));
    assertEqual(JSON.stringify((await IS.Tasks.getTask(id)).items.map((i) => [i.status, i.pages])), snap, 'w czasie pauzy nic się nie dzieje');
    await browser.sendToBackground({ type: IS.MSG.TASK_CONTROL, taskId: id, action: 'resume' });
    await waitFor(async () => ((await IS.Tasks.getTask(id)).items[1].pages || 0) >= 1, 5000);
    await IS.TaskRunner.control(id, 'cancel');
    const { task, rows } = await waitBatch(IS, id);
    assertEqual(task.status, 'stopped', 'anulowanie partii → „stopped”');
    assertEqual(task.items[0].status, 'ok', 'URL dokończony przed anulowaniem: ok (po wznowieniu)');
    assertEqual(task.items[1].status, 'skipped', 'URL w trakcie: pominięty');
    assertTrue(/zachowano/.test(task.items[1].message), 'częściowe wiersze przerwanego URL-a zachowane');
    assertEqual(task.items[2].status, 'skipped', 'URL oczekujący: pominięty');
    assertTrue(rows.some((r) => r.__zrodlo === urls[1]), 'wiersze przerwanego URL-a są w wyniku');
    assertEqual(rows.filter((r) => r.__zrodlo === urls[0]).length, 3, 'pierwszy URL kompletny (3 strony), bez duplikatów po pauzie');
    assertEqual((await IS.History.listRuns())[0].status, 'stopped', 'anulowana partia w historii');
    assertEqual((await IS.Tasks.listTasks()).filter((t) => t.parentId).length, 0, 'po anulowaniu nie zostały dzieci');
    cleanup();
  }

  // ------------------------------------------------------------------
  suite('partia URL-i — wznowienie po uśpieniu service workera');
  {
    const pages = (url) => {
      const u = new URL(url);
      const n = parseInt(u.searchParams.get('page') || '1', 10);
      return listPage([`${u.pathname}-${n}`], { next: n < 3 ? `${u.pathname}?page=${n + 1}` : null });
    };
    const browser = createFakeBrowser({ pages, granted: [A] });
    // Instancja #1 zostawia w storage stan „w połowie”: URL 1 rozliczony
    // (ale jego dziecko nie zdążyło zostać usunięte), URL 2 w trakcie (dziecko
    // po 1. stronie), URL 3 oznaczony „running” bez dziecka (worker zginął
    // między checkpointem a utworzeniem dziecka), URL 4 oczekuje.
    const sw1 = loadServiceWorker(browser, BATCH_CONFIG);
    const S = sw1.IS;
    const r = recipe({ pagination: { enabled: true, mode: 'next-href', selector: 'a.next' } });
    const urls = ['https://sklep.test/s1', 'https://sklep.test/s2', 'https://sklep.test/s3', 'https://sklep.test/s4'];
    const batch = await S.Tasks.createTask({
      id: 'b1',
      kind: 'batch',
      phase: 'batch',
      status: 'running',
      startedAt: Date.now(),
      recipe: r,
      startUrl: urls[0],
      settings: S.UrlList.normalizeSettings({ concurrency: 2, delayMs: 0, maxRetries: 1 }),
      items: [
        { url: urls[0], origin: A, status: 'ok', attempts: 1, childId: 'b1-u0-a1', rows: 3, pages: 3 },
        { url: urls[1], origin: A, status: 'running', attempts: 1, childId: 'b1-u1-a1', rows: 1, pages: 1 },
        { url: urls[2], origin: A, status: 'running', attempts: 1, childId: 'b1-u2-a1', rows: 0, pages: 0 },
        { url: urls[3], origin: A, status: 'pending', attempts: 0, childId: null, rows: 0, pages: 0 },
      ],
    });
    await S.Tasks.checkpoint(batch, ['/s1-1', '/s1-2', '/s1-3'].map((t) => ({ __zrodlo: urls[0], tytul: t })));
    const orphan = await S.Tasks.createTask({ id: 'b1-u0-a1', kind: 'child', parentId: 'b1', status: 'done', recipe: r, startUrl: urls[0] });
    await S.Tasks.checkpoint(orphan, [{ tytul: '/s1-1' }]);
    const mid = await S.Tasks.createTask({
      id: 'b1-u1-a1',
      kind: 'child',
      parentId: 'b1',
      status: 'running',
      recipe: r,
      startUrl: urls[1],
      origin: A,
      tabId: 999,
      cursor: { pageIndex: 1, url: `${urls[1]}?page=2`, needsLoad: true, visited: [urls[1]] },
    });
    await S.Tasks.checkpoint(mid, [{ tytul: '/s2-1' }]);
    sw1.cleanup();

    const sw2 = loadServiceWorker(browser, BATCH_CONFIG);
    const { task, rows } = await waitBatch(sw2.IS, 'b1');
    assertEqual(task.status, 'done', 'partia dokończona przez nową instancję workera');
    assertDeepEqual(task.items.map((i) => i.status), ['ok', 'ok', 'ok', 'ok'], 'wszystkie URL-e ok');
    const titles = rows.map((x) => x.tytul);
    assertEqual(titles.length, 12, '4 URL-e × 3 strony — bez duplikatów i bez zgubionych wierszy');
    assertEqual(titles.filter((x) => x === '/s1-1').length, 1, 'wiersze URL-a rozliczonego przed uśpieniem nie zostały zebrane drugi raz');
    assertDeepEqual(titles.filter((x) => x.startsWith('/s2')), ['/s2-1', '/s2-2', '/s2-3'], 'URL w trakcie: wznowiony od checkpointu (strona 2), nie od początku');
    assertTrue(!browser.stats.created.includes(urls[1]), 'URL w trakcie nie był otwierany od nowa');
    assertTrue(browser.stats.created.includes(urls[2]), 'URL „running” bez dziecka: dziecko utworzone po wznowieniu');
    assertTrue(!(await sw2.IS.Tasks.getTask('b1-u0-a1')), 'osierocone dziecko rozliczonego URL-a usunięte');
    assertTrue(task.resumeCount >= 1, 'partia oznaczona jako wznowiona');
    sw2.cleanup();
  }

  // ------------------------------------------------------------------
  suite('partia URL-i — „Ponów nieudane” po udzieleniu zgody');
  {
    const browser = createFakeBrowser({ pages: (url) => listPage([new URL(url).hostname]), granted: [A] });
    const { IS, cleanup } = loadServiceWorker(browser, BATCH_CONFIG);
    const first = await runBatch(IS, { recipe: recipe(), urls: ['https://sklep.test/1', 'https://hurt.test/1'], settings: settings() });
    assertEqual(first.task.items[1].status, 'blocked', 'bez zgody: zablokowany');
    const notYet = await IS.TaskRunner.retryBatch('nie-ma');
    assertTrue(!!notYet.error, 'ponowienie nieistniejącej partii → błąd');
    browser.grant(B);
    const res = await browser.sendToBackground({ type: IS.MSG.BATCH_RETRY, taskId: first.task.id });
    assertTrue(res && res.task, 'BATCH_RETRY odpowiada podsumowaniem partii');
    const { task, rows } = await waitBatch(IS, first.task.id);
    assertDeepEqual(task.items.map((i) => i.status), ['ok', 'ok'], 'po zgodzie i ponowieniu: oba ok');
    assertDeepEqual(rows.map((r) => r.tytul), ['sklep.test', 'hurt.test'], 'ponowiony URL dopisany, udany nie zebrany drugi raz');
    assertEqual(task.items[0].attempts, 1, 'udany URL nie był ponawiany');
    const again = await IS.TaskRunner.retryBatch(first.task.id);
    assertTrue(/Brak nieudanych/.test(again.error || ''), 'gdy nie ma nieudanych — czytelny komunikat');
    assertEqual((await IS.History.listRuns()).length, 2, 'ponowienie zapisuje nowy wpis historii');
    cleanup();
  }

  // ------------------------------------------------------------------
  suite('partia URL-i — harmonogram przepisu z listą URL-i (schemat v3)');
  {
    const browser = createFakeBrowser({ pages: (url) => listPage([new URL(url).pathname]), granted: [A] });
    const { IS, cleanup } = loadServiceWorker(browser, BATCH_CONFIG);
    const saved = IS.RecipeSchema.normalize({
      ...IS.RecipeSchema.emptyRecipe(),
      id: 'r-lista',
      name: 'Lista',
      startUrl: null,
      list: { itemSelector: 'li.p', selectorType: 'css' },
      fields: [{ name: 'tytul', selector: 'span.t', selectorType: 'css', attribute: 'text' }],
      schedule: { enabled: true, every: 1, unit: 'hours' },
      urlList: { enabled: true, urls: ['https://sklep.test/x', 'https://obcy.test/y'], settings: { delayMs: 0 } },
    });
    await IS.Storage.saveRecipe('sklep.test', saved);
    await IS.Scheduler.syncAll();
    assertTrue(browser.alarms.has('ionscrape-schedule:r-lista'), 'przepis z listą URL-i (bez adresu startowego) ma alarm');
    await browser.fireAlarm('ionscrape-schedule:r-lista');
    await waitFor(async () => (await IS.History.listRuns()).length === 1, 5000);
    await IS.TaskRunner.idle();
    const h = (await IS.History.listRuns())[0];
    assertEqual(h.source, 'schedule', 'uruchomione z harmonogramu');
    assertEqual(h.kind, 'batch', 'harmonogram uruchomił PARTIĘ');
    assertDeepEqual([h.batch.urlCount, h.batch.ok, h.batch.blocked], [2, 1, 1], 'z tła: domena bez zgody zablokowana, reszta zebrana');
    assertEqual(browser.stats.permissionRequests.length, 0, 'z tła nigdy nie prosimy o zgodę');
    const rerun = await browser.sendToBackground({ type: IS.MSG.RECIPE_RUN_NOW, hostname: 'sklep.test', recipeId: 'r-lista' });
    assertTrue(rerun && rerun.task && rerun.task.kind === 'batch', '„Uruchom ponownie” przepisu z listą też uruchamia partię');
    await waitFor(async () => (await IS.History.listRuns()).length === 2, 5000);
    await IS.TaskRunner.idle();
    cleanup();
  }

  // ------------------------------------------------------------------
  suite('partia URL-i — diff z __zrodlo');
  {
    let v = 1;
    const pages = (url) => (new URL(url).pathname === '/1' ? listPage(v === 1 ? ['A', 'B'] : ['A', 'C']) : listPage(['D']));
    const browser = createFakeBrowser({ pages, granted: [A] });
    const { IS, cleanup } = loadServiceWorker(browser, BATCH_CONFIG);
    const r = recipe({ id: 'r-bd', diff: { enabled: true, keyFields: ['tytul'] } });
    const spec = { recipe: r, recipeId: 'r-bd', urls: ['https://sklep.test/1', 'https://sklep.test/2'], settings: settings({ concurrency: 1 }) };
    await runBatch(IS, spec);
    v = 2;
    const second = await runBatch(IS, spec);
    const d = (await IS.History.listRuns())[0].diff;
    assertEqual(`${d.added}/${d.removed}/${d.unchanged}`, '1/1/2', 'diff partii: nowy C, usunięty B, A i D bez zmian');
    const st = Object.fromEntries(second.rows.map((x) => [x.tytul, x.__zmiana]));
    assertEqual(st.A, 'bez zmian', '__zrodlo nie wpływa na porównanie');
    assertTrue(second.rows.filter((x) => x.__zmiana !== 'usunięty').every((x) => x.__zrodlo), 'wiersze z wyniku diff zachowują __zrodlo');
    cleanup();
  }
};
