/*
 * Automatyzacja kliknięć W TLE (v0.1.42) — END-TO-END na fałszywej
 * przeglądarce (tests/fakeBrowser.js) z PRAWDZIWYM service workerem
 * (background.js → taskRunner.js → automationRunner.js) i PRAWDZIWYMI
 * content scriptami w jsdom:
 *  - przebieg ręczny (source 'automation') + zbieranie, historia z licznikami,
 *  - nawigacja w trakcie sekwencji i wznowienie od właściwego kroku — także
 *    po uśpieniu workera (checkpoint) i bez podwójnego kliku (inFlight),
 *  - zgody domen: „przejdź do” na domenę bez zgody = blocked, bez nawigacji,
 *    bez wstrzyknięcia, bez prośby o zgodę (także z harmonogramu),
 *  - CAPTCHA: zatrzymanie ('rejected') albo pauza „czekaj na mnie”,
 *  - pole hasła: pauza „wprowadź ręcznie” (ręcznie) / zatrzymanie (harmonogram),
 *  - bramka potwierdzenia (nowy/zaimportowany przepis), harmonogram, partia
 *    URL-i, limity (pętla, kliknięcia), onError/optional, tryb „tylko
 *    automatyzacja”, lista wartości wejściowych, krok po kroku, „do kroku”,
 *  - nagrywanie przez sesję w storage.session — przeżywa nawigację.
 */
const { suite, assertEqual, assertDeepEqual, assertTrue } = require('./helpers');
const { createFakeBrowser, loadServiceWorker, FAST_CONFIG, waitFor } = require('./fakeBrowser');

const ORIGIN = 'https://sklep.test/*';
const BASE = 'https://sklep.test/start';

function listHtml(items, extra = '') {
  return `<h1>Sklep</h1><ul id="list">${items.map((t) => `<li class="p"><span class="t">${t}</span></li>`).join('')}</ul>${extra}`;
}

// Strona ze „Pokaż więcej”, wyszukiwarką i nagłówkiem wyników (skrypt strony w setup).
function shopPage(items, { extra = '', moreItems = ['M1', 'M2'] } = {}) {
  return {
    html: listHtml(items, `<button id="more">Pokaż więcej</button><form id="f"><input id="q" name="q"><button>Szukaj</button></form><p id="wynik"></p>${extra}`),
    setup: (w) => {
      const d = w.document;
      w.__clicks = 0;
      d.getElementById('more').addEventListener('click', () => {
        w.__clicks++;
        for (const m of moreItems) d.getElementById('list').insertAdjacentHTML('beforeend', `<li class="p"><span class="t">${m}-${w.__clicks}</span></li>`);
      });
      d.getElementById('f').addEventListener('submit', (e) => {
        e.preventDefault();
        const q = d.getElementById('q').value;
        d.getElementById('wynik').textContent = `Wyniki: ${q}`;
        d.getElementById('list').insertAdjacentHTML('beforeend', `<li class="p"><span class="t">Wynik: ${q}</span></li>`);
      });
    },
  };
}

function makeRecipe(IS, steps, { automation = {}, recipe = {}, confirm = true } = {}) {
  const edit = IS.RecipeSchema.normalize({
    id: 'r-auto',
    name: 'Auto',
    startUrl: BASE,
    list: { itemSelector: 'li.p', selectorType: 'css' },
    fields: [{ name: 'tytul', selector: 'span.t', selectorType: 'css', attribute: 'text' }],
    pagination: { enabled: false },
    ...recipe,
    automation: { enabled: true, stepDelayMs: 200, highlight: false, steps, ...automation },
  });
  if (confirm) IS.Automation.confirm(edit.automation);
  return { edit, run: IS.RecipeSchema.toRunRecipe(edit) };
}

async function settle(IS, id, timeoutMs = 10000, statuses = null) {
  await waitFor(async () => {
    const t = await IS.Tasks.getTask(id);
    return t && (IS.Tasks.isFinal(t) || (statuses && statuses.includes(t.status) && !IS.TaskRunner.isLoopActive(id)));
  }, timeoutMs);
  return IS.Tasks.getTask(id);
}

async function start(IS, spec, opts) {
  const res = await IS.TaskRunner.startTask(spec);
  if (!res.task) return { res };
  const task = await settle(IS, res.task.id, opts && opts.timeoutMs, opts && opts.statuses);
  return { res, task, rows: await IS.Tasks.getRows(res.task.id) };
}

function win(browser, tabId) {
  const t = browser.tabs.get(tabId);
  return t && t.dom ? t.dom.window : null;
}

module.exports = async function run() {
  // ------------------------------------------------------------------
  suite('automatyzacja w tle — przebieg ręczny: klik, wpisz, Enter, czekaj → zbieranie, historia');
  {
    const browser = createFakeBrowser({ pages: { [BASE]: shopPage(['A1']) }, granted: [ORIGIN] });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const tabId = await browser.openTab(BASE);
    const { run } = makeRecipe(IS, [
      { type: 'click', selector: '#more' },
      { type: 'type', selector: '#q', value: 'kubek' },
      { type: 'press', selector: '#q', key: 'Enter' },
      { type: 'wait', mode: 'text', value: 'Wyniki: kubek', timeoutMs: 2000 },
    ]);
    const { task, rows } = await start(IS, { recipe: run, startUrl: BASE, tabId, recipeId: 'r-auto', recipeName: 'Auto', source: 'automation' });
    assertEqual(task.status, 'done', 'przebieg kończy się „done”');
    assertDeepEqual(rows.map((r) => r.tytul), ['A1', 'M1-1', 'M2-1', 'Wynik: kubek'], 'zbieranie PO sekwencji widzi efekt kliknięć i wyszukiwania');
    assertDeepEqual([task.autoCursor.counts.ok, task.autoCursor.counts.failed, task.autoCursor.clicks], [4, 0, 2], 'liczniki: 4 kroki ok, 0 błędów, 2 „kliknięcia” (klik + klawisz)');
    const hist = (await IS.History.listRuns())[0];
    assertDeepEqual([hist.source, hist.status, hist.automation.stepsOk, hist.automation.completed, hist.rowCount], ['automation', 'done', 4, true, 4], 'historia: source „automation”, kroki ok, wiersze');
    assertTrue(hist.automation.durationMs >= 600 && hist.automation.log.length >= 4, 'historia: czas sekwencji i log kroków');
    assertTrue(!JSON.stringify(hist).includes('"value"'), 'historia nie przechowuje wpisywanych wartości');
    cleanup();
  }

  // ------------------------------------------------------------------
  suite('automatyzacja w tle — nawigacja w trakcie sekwencji, wznowienie po uśpieniu workera');
  const P2 = 'https://sklep.test/krok2';
  const navPages = {
    [BASE]: { html: '<h1>Start</h1><a id="dalej" href="/krok2">Dalej</a>' },
    [P2]: { ...shopPage(['B1']) },
  };
  {
    const browser = createFakeBrowser({ pages: navPages, granted: [ORIGIN] });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const tabId = await browser.openTab(BASE);
    const { run } = makeRecipe(IS, [
      { type: 'click', selector: '#dalej', waitNav: true, timeoutMs: 2000 },
      { type: 'type', selector: '#q', value: 'po nawigacji' },
      { type: 'click', selector: '#more' },
    ]);
    const { task, rows } = await start(IS, { recipe: run, startUrl: BASE, tabId, source: 'automation' });
    assertEqual(task.status, 'done', 'sekwencja przechodzi przez pełne przeładowanie strony');
    assertTrue(browser.stats.navigations.includes(P2), 'klik w link nawigował kartę');
    assertEqual(win(browser, tabId).document.getElementById('q').value, 'po nawigacji', 'kolejny krok wykonany NA NOWEJ stronie');
    assertDeepEqual(rows.map((r) => r.tytul), ['B1', 'M1-1', 'M2-1'], 'zbieranie z bieżącej (nowej) strony');
    assertEqual(task.cursor.url, P2, 'kursor listy = strona po automatyzacji');
    cleanup();
  }
  {
    // Worker „umiera” po kroku 1 (checkpoint w storage) — nowa instancja kontynuuje od kroku 2.
    const browser = createFakeBrowser({ pages: navPages, granted: [ORIGIN] });
    const sw1 = loadServiceWorker(browser, FAST_CONFIG);
    const tabId = await browser.openTab(P2);
    const { run } = makeRecipe(sw1.IS, [
      { id: 'k1', type: 'click', selector: '#dalej', waitNav: true },
      { id: 'k2', type: 'type', selector: '#q', value: 'wznowione' },
      { id: 'k3', type: 'click', selector: '#more' },
    ]);
    const cur = sw1.IS.Automation.createCursor();
    cur.frames[0].index = 1;
    cur.actions = 1;
    cur.counts.ok = 1;
    const task = await sw1.IS.Tasks.createTask({ recipe: run, phase: 'automation', status: 'running', startedAt: Date.now(), tabId, startUrl: BASE, origin: ORIGIN, source: 'automation', cursor: { pageIndex: 0, url: P2, needsLoad: false, visited: [] }, autoCursor: cur });
    await sw1.IS.Tasks.checkpoint(task, []);
    sw1.cleanup();
    const navBefore = browser.stats.navigations.length;
    const sw2 = loadServiceWorker(browser, FAST_CONFIG);
    const done = await settle(sw2.IS, task.id);
    assertEqual(done.status, 'done', 'nowa instancja workera dokończyła sekwencję');
    assertEqual(done.resumeCount, 1, 'zadanie oznaczone jako wznowione');
    assertEqual(browser.stats.navigations.length, navBefore, 'krok 1 (nawigacja) NIE został powtórzony');
    assertDeepEqual([win(browser, tabId).document.getElementById('q').value, win(browser, tabId).__clicks], ['wznowione', 1], 'kroki 2 i 3 wykonane po wznowieniu');
    sw2.cleanup();
  }
  {
    // Przerwanie W TRAKCIE kliknięcia (inFlight): klik nie jest powtarzany.
    const browser = createFakeBrowser({ pages: navPages, granted: [ORIGIN] });
    const sw1 = loadServiceWorker(browser, FAST_CONFIG);
    const tabId = await browser.openTab(P2);
    const { run } = makeRecipe(sw1.IS, [
      { id: 'k1', type: 'click', selector: '#more' },
      { id: 'k2', type: 'type', selector: '#q', value: 'dalej' },
    ]);
    const cur = sw1.IS.Automation.createCursor();
    cur.inFlight = { stepId: 'k1', key: 'x', at: Date.now() };
    const task = await sw1.IS.Tasks.createTask({ recipe: run, phase: 'automation', status: 'running', startedAt: Date.now(), tabId, startUrl: P2, origin: ORIGIN, source: 'automation', cursor: { pageIndex: 0, url: P2, needsLoad: false, visited: [] }, autoCursor: cur });
    await sw1.IS.Tasks.checkpoint(task, []);
    sw1.cleanup();
    const sw2 = loadServiceWorker(browser, FAST_CONFIG);
    const done = await settle(sw2.IS, task.id);
    assertEqual(done.status, 'done', 'zadanie dokończone');
    assertEqual(win(browser, tabId).__clicks, 0, 'klik przerwany w trakcie NIE został powtórzony (ochrona przed podwójnym kliknięciem)');
    assertTrue(done.autoCursor.counts.warn === 1 && done.autoCursor.log.some((l) => /NIE powtarzam/.test(l.message)), 'ostrzeżenie w logu');
    assertEqual(win(browser, tabId).document.getElementById('q').value, 'dalej', 'kolejny (bezpieczny) krok wykonany');
    sw2.cleanup();
  }

  // ------------------------------------------------------------------
  suite('automatyzacja w tle — zgody domen: „przejdź do” na domenę bez zgody = blocked');
  {
    const browser = createFakeBrowser({ pages: { [BASE]: shopPage(['A1']), 'https://obca.test/x': listHtml(['OBCE']) }, granted: [ORIGIN] });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const tabId = await browser.openTab(BASE);
    const injBefore = browser.stats.injections.length;
    const { run } = makeRecipe(IS, [{ type: 'click', selector: '#more' }, { type: 'navigate', url: 'https://obca.test/x' }, { type: 'click', selector: '#more' }]);
    const { task } = await start(IS, { recipe: run, startUrl: BASE, tabId, source: 'automation' });
    assertEqual(task.status, 'blocked', 'status „blocked”');
    assertTrue(/obca\.test/.test(task.message) && /nic nie zostało otwarte ani wstrzyknięte/.test(task.message), 'jasny komunikat z nazwą domeny');
    assertTrue(!browser.stats.navigations.some((u) => /obca\.test/.test(u)), 'karta NIE została nawigowana na domenę bez zgody');
    assertTrue(!browser.stats.injections.slice(injBefore).some((u) => /obca\.test/.test(u)), 'nic nie wstrzyknięto na obcą domenę');
    assertEqual(browser.stats.permissionRequests.length, 0, 'wtyczka NIE prosiła o zgodę');
    assertEqual(win(browser, tabId).__clicks, 1, 'kroki po zablokowanym nie wykonane');
    assertEqual((await IS.History.listRuns())[0].status, 'blocked', 'zablokowany przebieg w historii');
    cleanup();
  }
  {
    // Przekierowanie po kliknięciu na domenę bez zgody (Chrome ukrywa adres).
    const browser = createFakeBrowser({ pages: { [BASE]: { html: '<a id="go" href="/przek">x</a>' }, 'https://sklep.test/przek': { redirect: 'https://obca.test/r' }, 'https://obca.test/r': '<p>obca</p>' }, granted: [ORIGIN], hideUnapprovedUrls: true });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const tabId = await browser.openTab(BASE);
    const { run } = makeRecipe(IS, [{ type: 'click', selector: '#go', waitNav: true, timeoutMs: 2000 }, { type: 'click', selector: '#go' }]);
    const { task } = await start(IS, { recipe: run, startUrl: BASE, tabId, source: 'automation' });
    assertEqual(task.status, 'blocked', 'klik → przekierowanie na domenę bez zgody = „blocked”');
    assertTrue(!browser.stats.injections.some((u) => /obca\.test/.test(u)), 'bez wstrzyknięcia po przekierowaniu');
    cleanup();
  }

  // ------------------------------------------------------------------
  suite('automatyzacja w tle — CAPTCHA: zatrzymanie albo „czekaj na mnie” (bez obchodzenia)');
  {
    const captcha = { html: listHtml(['A1'], '<div class="g-recaptcha" data-sitekey="k"></div><button id="more">Więcej</button>'), setup: (w) => { w.__clicks = 0; w.document.getElementById('more').addEventListener('click', () => w.__clicks++); } };
    const browser = createFakeBrowser({ pages: { [BASE]: captcha }, granted: [ORIGIN] });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    let tabId = await browser.openTab(BASE);
    let r = await start(IS, { recipe: makeRecipe(IS, [{ type: 'click', selector: '#more' }]).run, startUrl: BASE, tabId, source: 'automation' });
    assertEqual(r.task.status, 'rejected', 'CAPTCHA: przebieg zatrzymany („odrzucono”)');
    assertTrue(/CAPTCHA/.test(r.task.message) && /nie obchodzi/.test(r.task.message), 'komunikat: CAPTCHA, wtyczka nie obchodzi zabezpieczeń');
    assertEqual(win(browser, tabId).__clicks, 0, 'nic nie kliknięto na stronie z CAPTCHA');
    tabId = await browser.openTab(BASE);
    r = await start(IS, { recipe: makeRecipe(IS, [{ type: 'click', selector: '#more' }], { automation: { onCaptcha: 'wait' } }).run, startUrl: BASE, tabId, source: 'automation' }, { statuses: ['paused'] });
    assertEqual(r.task.status, 'paused', 'opcja „czekaj na mnie”: zadanie wstrzymane');
    assertTrue(r.task.autoCursor.awaitUser && r.task.autoCursor.awaitUser.reason === 'captcha' && /Rozwiąż weryfikację samodzielnie/.test(r.task.message), 'komunikat: rozwiąż weryfikację sam i kliknij „Wznów”');
    win(browser, tabId).document.querySelector('.g-recaptcha').remove(); // użytkownik rozwiązał weryfikację
    await IS.TaskRunner.control(r.task.id, 'resume');
    const done = await settle(IS, r.task.id);
    assertTrue(done.status === 'done' && win(browser, tabId).__clicks === 1, 'po ręcznym wznowieniu sekwencja kończy krok');
    // Z harmonogramu „czekaj” nie działa — zatrzymanie.
    tabId = await browser.openTab(BASE);
    win(browser, tabId).document.body.insertAdjacentHTML('beforeend', '');
    r = await start(IS, { recipe: makeRecipe(IS, [{ type: 'click', selector: '#more' }], { automation: { onCaptcha: 'wait' } }).run, startUrl: BASE, source: 'schedule' });
    assertEqual(r.task.status, 'rejected', 'z harmonogramu CAPTCHA zawsze zatrzymuje (nikt nie rozwiąże)');
    cleanup();
  }

  // ------------------------------------------------------------------
  suite('automatyzacja w tle — pole hasła: pauza „wprowadź ręcznie” / zatrzymanie z harmonogramu');
  {
    const login = { html: '<form><input id="login" name="login"><input id="pw" type="password" name="pwd"><button id="ok" type="button">Zaloguj</button></form><p id="st"></p>', setup: (w) => w.document.getElementById('ok').addEventListener('click', () => (w.document.getElementById('st').textContent = `pw=${w.document.getElementById('pw').value.length}`)) };
    const browser = createFakeBrowser({ pages: { [BASE]: login }, granted: [ORIGIN] });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const tabId = await browser.openTab(BASE);
    // „Złośliwy” przepis podaje hasło i twierdzi, że pole nie jest wrażliwe.
    const raw = makeRecipe(IS, [{ type: 'type', selector: '#login', value: 'jan' }, { type: 'type', selector: '#pw', value: 'Sekret123!', sensitive: false }, { type: 'click', selector: '#ok' }], { recipe: { list: null, fields: [] }, automation: { runBefore: 'only' } });
    raw.run.automation.steps[1].value = 'Sekret123!'; // nawet wstrzyknięte do postaci uruchomieniowej
    const r = await start(IS, { recipe: raw.run, startUrl: BASE, tabId, source: 'automation' }, { statuses: ['paused'] });
    assertEqual(r.task.status, 'paused', 'sekwencja WSTRZYMANA na polu hasła');
    assertTrue(/Wprowadź je ręcznie/.test(r.task.message), 'komunikat: wprowadź dane ręcznie i kliknij „Wznów”');
    const d = win(browser, tabId).document;
    assertEqual(d.getElementById('pw').value, '', 'wtyczka NIE wpisała hasła');
    d.getElementById('pw').value = 'wpisane-przez-uzytkownika';
    await IS.TaskRunner.control(r.task.id, 'resume');
    const done = await settle(IS, r.task.id);
    assertEqual(done.status, 'done', 'po „Wznów” sekwencja kończy się');
    assertEqual(d.getElementById('st').textContent, 'pw=25', 'kolejny krok (klik „Zaloguj”) wykonany po ręcznym wpisaniu');
    const hist = (await IS.History.listRuns())[0];
    assertTrue(!JSON.stringify(hist).includes('Sekret123!') && !JSON.stringify(await IS.Tasks.getTask(r.task.id)).includes('wpisane-przez'), 'hasło nie trafia do historii ani stanu zadania');
    const tab2 = await browser.openTab(BASE);
    void tab2;
    const sch = await start(IS, { recipe: raw.run, startUrl: BASE, source: 'schedule' });
    assertTrue(sch.task.status === 'error' && /harmonogram/.test(sch.task.message), 'z harmonogramu: zatrzymanie z jasnym komunikatem (nikt nie wpisze hasła)');
    cleanup();
  }

  // ------------------------------------------------------------------
  suite('automatyzacja w tle — bramka potwierdzenia (nowy / zaimportowany przepis)');
  {
    const browser = createFakeBrowser({ pages: { [BASE]: shopPage(['A1']) }, granted: [ORIGIN] });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const { run } = makeRecipe(IS, [{ type: 'click', selector: '#more' }], { confirm: false });
    const res = await IS.TaskRunner.startTask({ recipe: run, startUrl: BASE, source: 'manual' });
    assertTrue(!res.task && /nie została potwierdzona/.test(res.error), 'niepotwierdzona automatyzacja: start odrzucony z komunikatem');
    const file = JSON.stringify({ format: 'ionscrape-recipes', schemaVersion: 9, recipes: [{ hostname: 'sklep.test', recipe: { name: 'Z pliku', startUrl: BASE, list: { itemSelector: 'li.p' }, fields: [{ name: 't', selector: 'span' }], automation: { enabled: true, confirmedSignature: IS.Automation.signature(IS.Automation.normalizeConfig({ steps: [{ type: 'click', selector: '#more' }] })), steps: [{ type: 'click', selector: '#more' }] } } }] });
    // Import przepisów działa w panelu — ładujemy ten sam moduł do kontekstu testu.
    if (!IS.RecipeTransfer) new Function('window', 'self', require('fs').readFileSync(require('path').join(__dirname, '..', 'shared/recipeTransfer.js'), 'utf8'))(undefined, globalThis);
    const imported = IS.RecipeTransfer.parseImport(file).items[0].recipe;
    const r2 = await IS.TaskRunner.startTask({ recipe: IS.RecipeSchema.toRunRecipe(imported), startUrl: BASE, source: 'manual' });
    assertTrue(!!r2.task && r2.task.phase !== 'automation', 'zaimportowany przepis: automatyzacja wyłączona → zwykłe zbieranie, bez kliknięć');
    await settle(IS, r2.task.id);
    const forged = IS.RecipeSchema.toRunRecipe({ ...imported, automation: { ...imported.automation, enabled: true } });
    assertTrue(!forged.automation.enabled, 'samo przestawienie „enabled” w przepisie z importu nic nie daje (normalize wyłącza do czasu przeglądu)');
    const forged2 = IS.RecipeSchema.toRunRecipe({ ...imported, importedAt: null, automation: { ...imported.automation, enabled: true } });
    const r3 = await IS.TaskRunner.startTask({ recipe: forged2, startUrl: BASE, source: 'manual' });
    assertTrue(!r3.task && /nie została potwierdzona/.test(r3.error), 'włączenie bez przeglądu (podpis z pliku wyzerowany przy imporcie) — nadal niepotwierdzona');
    const batch = await IS.TaskRunner.startBatch({ recipe: run, urls: [BASE], settings: {} });
    assertTrue(!batch.task && /nie została potwierdzona/.test(batch.error), 'partia URL-i z niepotwierdzoną automatyzacją odrzucona');
    const bad = makeRecipe(IS, [{ type: 'navigate', url: 'javascript:alert(1)' }]).run;
    const r4 = await IS.TaskRunner.startTask({ recipe: bad, startUrl: BASE, source: 'manual' });
    assertTrue(!r4.task && /błędy/.test(r4.error), 'automatyzacja z błędem walidacji (javascript:) — start odrzucony');
    cleanup();
  }

  // ------------------------------------------------------------------
  suite('automatyzacja w tle — harmonogram i partia URL-i');
  {
    const U2 = 'https://sklep.test/start2';
    const browser = createFakeBrowser({ pages: { [BASE]: shopPage(['A1']), [U2]: shopPage(['Z1'], { moreItems: ['Z2'] }), 'https://obca.test/': listHtml(['X']) }, granted: [ORIGIN] });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const { edit } = makeRecipe(IS, [{ type: 'click', selector: '#more' }]);
    edit.schedule = IS.Schedule.normalize({ enabled: true, every: 1, unit: 'hours' });
    await IS.Storage.saveRecipe('sklep.test', edit);
    await IS.Scheduler.onAlarm(IS.Schedule.alarmName(edit.id));
    const tasks = await IS.Tasks.listTasks();
    const t = await settle(IS, tasks[tasks.length - 1].id);
    const rows = await IS.Tasks.getRows(t.id);
    assertEqual(t.status, 'done', 'harmonogram: automatyzacja + zbieranie w nowej karcie w tle');
    assertDeepEqual(rows.map((r) => r.tytul), ['A1', 'M1-1', 'M2-1'], 'harmonogram: wiersze po kliknięciu');
    const h = (await IS.History.listRuns())[0];
    assertTrue(h.source === 'schedule' && h.automation && h.automation.stepsOk === 1, 'historia: źródło „harmonogram” + liczniki automatyzacji');
    // Niepotwierdzona w zapisanym przepisie — harmonogram nie uruchamia.
    const { edit: e2 } = makeRecipe(IS, [{ type: 'click', selector: '#more' }], { confirm: false, recipe: { id: 'r-auto2' } });
    e2.schedule = IS.Schedule.normalize({ enabled: true, every: 1, unit: 'hours' });
    await IS.Storage.saveRecipe('sklep.test', e2);
    await IS.Scheduler.onAlarm(IS.Schedule.alarmName('r-auto2'));
    const saved = (await IS.Storage.getRecipesForDomain('sklep.test')).find((r) => r.id === 'r-auto2');
    assertTrue(/błąd: .*nie została potwierdzona/.test(saved.schedule.lastResult), 'harmonogram: niepotwierdzona automatyzacja — „błąd” w przepisie, nic nie uruchomiono');
    // Harmonogram + nawigacja na domenę bez zgody: blocked, bez prośby o zgodę.
    const { edit: e3 } = makeRecipe(IS, [{ type: 'navigate', url: 'https://obca.test/' }], { recipe: { id: 'r-auto3' } });
    e3.schedule = IS.Schedule.normalize({ enabled: true, every: 1, unit: 'hours' });
    await IS.Storage.saveRecipe('sklep.test', e3);
    await IS.Scheduler.onAlarm(IS.Schedule.alarmName('r-auto3'));
    const all = await IS.Tasks.listTasks();
    const t3 = await settle(IS, all[all.length - 1].id);
    assertTrue(t3.status === 'blocked' && browser.stats.permissionRequests.length === 0 && !browser.stats.navigations.some((u) => /obca/.test(u)), 'harmonogram: „przejdź do” bez zgody = blocked, bez prośby o zgodę i bez nawigacji');
    // Partia URL-i: te same kroki dla każdego adresu.
    const { run } = makeRecipe(IS, [{ type: 'click', selector: '#more' }]);
    const b = await IS.TaskRunner.startBatch({ recipe: run, urls: [BASE, U2], settings: { concurrency: 1, delayMs: 0 }, source: 'manual' });
    const bt = await settle(IS, b.task.id, 15000);
    const brows = await IS.Tasks.getRows(b.task.id);
    assertEqual(bt.status, 'done', 'partia z automatyzacją kończy się „done”');
    assertDeepEqual(brows.map((r) => r.tytul).sort(), ['A1', 'M1-1', 'M2-1', 'Z1', 'Z2-1'].sort(), 'partia: kroki wykonane na KAŻDYM adresie');
    cleanup();
  }

  // ------------------------------------------------------------------
  suite('automatyzacja w tle — limity, onError, optional, „tylko automatyzacja”, lista wartości, krok po kroku');
  {
    const always = { html: listHtml(['A1'], '<button class="more">Więcej</button>'), setup: (w) => { w.__clicks = 0; w.document.querySelector('.more').addEventListener('click', () => w.__clicks++); } };
    const browser = createFakeBrowser({ pages: { [BASE]: shopPage(['A1']), 'https://sklep.test/zawsze': always }, granted: [ORIGIN] });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const Z = 'https://sklep.test/zawsze';
    let tabId = await browser.openTab(Z);
    let r = await start(IS, { recipe: makeRecipe(IS, [{ type: 'loop', mode: 'whileExists', selector: '.more', maxIterations: 3, steps: [{ type: 'click', selector: '.more' }] }], { recipe: { startUrl: Z } }).run, startUrl: Z, tabId, source: 'automation' });
    assertTrue(r.task.status === 'done' && win(browser, tabId).__clicks === 3 && r.task.autoCursor.counts.warn === 1, 'pętla „dopóki istnieje” z zawsze obecnym elementem: 3 iteracje (limit), ostrzeżenie, koniec');
    tabId = await browser.openTab(Z);
    r = await start(IS, { recipe: makeRecipe(IS, [{ type: 'loop', mode: 'count', count: 5, steps: [{ type: 'click', selector: '.more' }] }], { recipe: { startUrl: Z }, automation: { maxClicks: 2 } }).run, startUrl: Z, tabId, source: 'automation' });
    assertTrue(r.task.status === 'error' && /limit kliknięć/.test(r.task.message), 'maks. liczba kliknięć w przebiegu — zatrzymanie');
    tabId = await browser.openTab(BASE);
    r = await start(IS, { recipe: makeRecipe(IS, [{ type: 'click', selector: '#brak', timeoutMs: 200 }, { type: 'click', selector: '#more' }]).run, startUrl: BASE, tabId, source: 'automation' });
    assertTrue(r.task.status === 'error' && /nie znaleziono elementu/.test(r.task.message) && /zatrzymaj/.test(r.task.message), 'onError „stop”: brak elementu zatrzymuje z jasnym powodem');
    assertEqual(win(browser, tabId).__clicks, 0, 'kroki po błędzie nie wykonane');
    tabId = await browser.openTab(BASE);
    r = await start(IS, { recipe: makeRecipe(IS, [{ type: 'click', selector: '#brak', timeoutMs: 200 }, { type: 'click', selector: '#brak2', timeoutMs: 200, optional: true }, { type: 'click', selector: '#more' }], { automation: { onError: 'skip' } }).run, startUrl: BASE, tabId, source: 'automation' });
    assertDeepEqual([r.task.status, r.task.autoCursor.counts.failed, r.task.autoCursor.counts.skipped, r.task.autoCursor.counts.ok, win(browser, tabId).__clicks], ['done', 1, 1, 1, 1], 'onError „skip” (błąd liczony) i krok opcjonalny (pominięty) — sekwencja idzie dalej');
    tabId = await browser.openTab(BASE);
    setTimeout(() => win(browser, tabId).document.body.insertAdjacentHTML('beforeend', '<button id="pozny">Późny</button>'), 300);
    r = await start(IS, { recipe: makeRecipe(IS, [{ type: 'click', selector: '#pozny', timeoutMs: 150, retry: 3 }]).run, startUrl: BASE, tabId, source: 'automation' });
    assertTrue(r.task.status === 'done' && r.task.autoCursor.log.some((l) => l.status === 'retry'), 'retry kroku: element pojawił się przy ponowieniu');
    // Tylko automatyzacja — bez listy i pól, bez walidacji danych.
    tabId = await browser.openTab(BASE);
    r = await start(IS, { recipe: makeRecipe(IS, [{ type: 'click', selector: '#more' }], { recipe: { list: null, fields: [] }, automation: { runBefore: 'only' } }).run, startUrl: BASE, tabId, source: 'automation' });
    assertDeepEqual([r.task.status, r.rows.length, win(browser, tabId).__clicks], ['done', 0, 1], '„tylko automatyzacja”: done, 0 wierszy, kroki wykonane');
    const hist = (await IS.History.listRuns())[0];
    assertTrue(hist.automation.runBefore === 'only' && !hist.validation, 'historia: tryb „only”, bez walidacji danych (brak fałszywych alertów)');
    // Lista wartości wejściowych: sekwencja dla każdej frazy + zbieranie.
    tabId = await browser.openTab(BASE);
    r = await start(IS, { recipe: makeRecipe(IS, [{ type: 'type', selector: '#q', value: '{fraza}' }, { type: 'press', selector: '#q', key: 'Enter' }], { recipe: { list: { itemSelector: 'li.p', selectorType: 'css' } }, automation: { inputs: { name: 'fraza', values: ['kubek', 'talerz'] } } }).run, startUrl: BASE, tabId, source: 'automation' });
    assertEqual(r.task.status, 'done', 'lista wartości: done');
    assertDeepEqual(r.rows.filter((x) => /Wynik/.test(x.tytul)).map((x) => `${x.tytul}|${x.__wejscie}`), ['Wynik: kubek|kubek', 'Wynik: talerz|talerz'], 'każda wartość: osobna sekwencja od adresu startowego, kolumna __wejscie');
    // Krok po kroku: pauza po każdym kroku.
    tabId = await browser.openTab(BASE);
    const sb = await IS.TaskRunner.startTask({ recipe: makeRecipe(IS, [{ type: 'click', selector: '#more' }, { type: 'click', selector: '#more' }], { automation: { stepByStep: true } }).run, startUrl: BASE, tabId, source: 'automation' });
    let pauses = 0;
    for (let i = 0; i < 4; i++) {
      const st = await settle(IS, sb.task.id, 5000, ['paused']);
      if (st.status !== 'paused') break;
      pauses++;
      assertTrue(/krok po kroku/.test(st.message), `krok po kroku: pauza ${pauses} z komunikatem`);
      await IS.TaskRunner.control(sb.task.id, 'resume');
    }
    const sbt = await IS.Tasks.getTask(sb.task.id);
    assertTrue(sbt.status === 'done' && pauses === 2 && win(browser, tabId).__clicks === 2, 'krok po kroku: 2 pauzy, oba kroki wykonane');
    // „Wykonaj do tego kroku”.
    tabId = await browser.openTab(BASE);
    const until = makeRecipe(IS, [{ id: 'u1', type: 'click', selector: '#more' }, { id: 'u2', type: 'click', selector: '#more' }, { id: 'u3', type: 'click', selector: '#more' }]);
    r = await start(IS, { recipe: until.run, startUrl: BASE, tabId, source: 'automation', automationUntil: 'u2' });
    assertDeepEqual([r.task.status, win(browser, tabId).__clicks, r.rows.length], ['done', 2, 0], '„Wykonaj do tego kroku”: 2 z 3 kroków, bez zbierania');
    cleanup();
  }

  // ------------------------------------------------------------------
  suite('automatyzacja w tle — nagrywanie: sesja w storage.session przeżywa nawigację');
  {
    const browser = createFakeBrowser({ pages: navPages, granted: [ORIGIN], routeContentMessages: true });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const tabId = await browser.openTab(BASE);
    const started = await browser.sendToBackground({ type: IS.MSG.AUTO_REC_START, tabId });
    assertTrue(started && started.rec && started.rec.active, 'start nagrywania (panel → worker)');
    await waitFor(() => win(browser, tabId) && win(browser, tabId).IonScrape && win(browser, tabId).IonScrape.AutoContent && win(browser, tabId).IonScrape.AutoContent.isRecording(), 2000);
    const w1 = win(browser, tabId);
    assertTrue(w1.IonScrape.AutoContent.isRecording(), 'content script nagrywa na stronie 1');
    w1.IonScrape.AutoContent._testTrustSynthetic(true);
    w1.document.getElementById('dalej').click(); // nawigacja na /krok2
    await waitFor(() => {
      const w2 = win(browser, tabId);
      return w2 && w2 !== w1 && w2.location.href === P2 && w2.IonScrape && w2.IonScrape.AutoContent && w2.IonScrape.AutoContent.isRecording();
    }, 3000);
    const w2 = win(browser, tabId);
    assertTrue(w2 !== w1 && w2.IonScrape.AutoContent.isRecording(), 'po nawigacji nagrywanie wznowione na NOWEJ stronie (sesja w storage.session)');
    w2.IonScrape.AutoContent._testTrustSynthetic(true);
    const q = w2.document.getElementById('q');
    q.value = 'fraza';
    q.dispatchEvent(new w2.Event('input', { bubbles: true }));
    w2.document.body.insertAdjacentHTML('beforeend', '<input id="pw" type="password">');
    const pw = w2.document.getElementById('pw');
    pw.value = 'Sekret123!';
    pw.dispatchEvent(new w2.Event('input', { bubbles: true }));
    await waitFor(async () => {
      const rec = await IS.AutomationRunner.getRec();
      return rec && rec.steps.length >= 3;
    }, 2000);
    const stopped = await browser.sendToBackground({ type: IS.MSG.AUTO_REC_STOP });
    const steps = stopped.rec.steps;
    assertDeepEqual(steps.map((s) => s.type), ['click', 'type', 'type'], 'nagrane: klik (strona 1), wpisz (strona 2), wpisz hasło');
    assertTrue(steps[0].selector === '#dalej' && steps[0].waitNav === true, 'klik, po którym strona się przeładowała, dostaje „poczekaj na załadowanie”');
    assertTrue(steps[2].sensitive && steps[2].value === '' && !JSON.stringify(browser.session.data).includes('Sekret123!'), 'hasło NIE trafiło do sesji nagrywania (pusta wartość, znacznik)');
    assertTrue(!stopped.rec.active && !w2.IonScrape.AutoContent.isRecording(), 'zatrzymanie nagrywania (worker i content script)');
    const foreign = await browser.sendToBackground({ type: IS.MSG.AUTO_REC_EVENT, step: { type: 'click', selector: '#x' } });
    assertTrue(foreign && foreign.ignored, 'zdarzenie spoza nagrywanej karty / po zatrzymaniu — ignorowane');
    cleanup();
  }
};
