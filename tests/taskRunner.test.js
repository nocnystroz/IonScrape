/*
 * Testy END-TO-END zadań w tle (background/taskRunner.js + scheduler.js) na
 * "fałszywej przeglądarce" z PRAWDZIWYMI content scriptami w jsdom (patrz
 * tests/fakeBrowser.js). Żaden test nie otwiera panelu — dowodzą, że cały
 * przebieg (paginacja przez nawigację, dane z podstron, historia, diff)
 * działa bez niego.
 */
const { suite, assertEqual, assertTrue } = require('./helpers');
const { createFakeBrowser, loadServiceWorker, FAST_CONFIG, waitFor } = require('./fakeBrowser');

const ORIGIN = 'https://sklep.test/*';
const BASE = 'https://sklep.test/lista';

function listPage(items, { next = null, nextTag = 'a', detailLinks = false } = {}) {
  const lis = items
    .map(
      (t) =>
        `<li class="p"><span class="t">${t}</span>${detailLinks ? `<a class="lnk" href="/produkt/${encodeURIComponent(t)}">zobacz</a>` : ''}</li>`
    )
    .join('');
  let nav = '';
  if (next && nextTag === 'a') nav = `<a class="next" href="${next}">Następna</a>`;
  if (nextTag === 'button') nav = `<button class="next">Następna</button>`;
  return `<ul id="list">${lis}</ul>${nav}`;
}

function recipe(pagination, extra = {}) {
  return {
    id: extra.id || 'r-test',
    name: 'Test',
    list: { itemSelector: 'li.p', selectorType: 'css' },
    fields: [{ name: 'tytul', selector: 'span.t', selectorType: 'css', attribute: 'text' }, ...(extra.fields || [])],
    pagination: { enabled: true, selectorType: 'css', maxPages: 10, delayMs: 0, stepTimeoutMs: 300, ...pagination },
    dedupe: { enabled: true, keyFields: [] },
    detail: extra.detail || { enabled: false, fields: [] },
    diff: extra.diff || { enabled: false, keyFields: [] },
  };
}

async function runToEnd(browser, IS, spec, timeoutMs = 8000) {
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
  suite('taskRunner — paginacja „podążaj za href” przez prawdziwą nawigację');
  {
    const pages = {
      [`${BASE}?page=1`]: listPage(['A1', 'A2', 'A3'], { next: '/lista?page=2' }),
      [`${BASE}?page=2`]: listPage(['B1', 'B2', 'B3'], { next: '/lista?page=3' }),
      [`${BASE}?page=3`]: listPage(['C1', 'C2', 'C3']),
    };
    const browser = createFakeBrowser({ pages, granted: [ORIGIN] });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const tabId = await browser.openTab(`${BASE}?page=1`);
    const { task, rows } = await runToEnd(browser, IS, {
      recipe: recipe({ mode: 'next-href', selector: 'a.next' }),
      startUrl: `${BASE}?page=1`,
      tabId,
      source: 'manual',
    });
    assertEqual(task.status, 'done', 'zadanie kończy się statusem „done”');
    assertEqual(rows.length, 9, 'zebrano wiersze ze WSZYSTKICH 3 stron mimo pełnych przeładowań');
    assertEqual(rows.map((r) => r.tytul).join(','), 'A1,A2,A3,B1,B2,B3,C1,C2,C3', 'kolejność stron zachowana');
    assertEqual(task.pagesDone, 3, 'licznik stron = 3');
    assertTrue(/ostatnia strona/.test(task.message), `czytelny powód zakończenia („${task.message}”)`);
    assertEqual(browser.stats.navigations.length, 2, 'karta była nawigowana dokładnie 2 razy (href → kolejne strony)');
    const hist = await IS.History.listRuns();
    assertEqual(hist.length, 1, 'przebieg zapisany w historii');
    assertEqual(hist[0].rowCount, 9, 'historia: liczba wierszy');
    assertEqual(hist[0].status, 'done', 'historia: status');
    assertTrue(!browser.alarms.has('ionscrape-keepalive'), 'alarm keepalive usunięty po zakończeniu kolejki');
    cleanup();
  }

  suite('taskRunner — wykrywanie pętli (ten sam URL) i zero nowych wierszy');
  {
    const pages = {
      [`${BASE}?page=1`]: listPage(['A1', 'A2'], { next: '/lista?page=2' }),
      [`${BASE}?page=2`]: listPage(['B1', 'B2'], { next: '/lista?page=1' }), // wraca na 1. stronę
    };
    const browser = createFakeBrowser({ pages, granted: [ORIGIN] });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const tabId = await browser.openTab(`${BASE}?page=1`);
    const { task, rows } = await runToEnd(browser, IS, {
      recipe: recipe({ mode: 'next-href', selector: 'a.next' }),
      startUrl: `${BASE}?page=1`,
      tabId,
    });
    assertEqual(rows.length, 4, 'pętla przerwana — bez powtórnego zbierania 1. strony');
    assertTrue(/pętl/i.test(task.message), `komunikat mówi o pętli („${task.message}”)`);
    cleanup();
  }
  {
    // Różne adresy, ale ta sama treść (np. strona ignoruje parametr ?page).
    const browser = createFakeBrowser({
      pages: (url) => (url.startsWith(BASE) ? listPage(['X1', 'X2'], { next: `/lista?page=${Math.random().toString(36).slice(2, 6)}` }) : undefined),
      granted: [ORIGIN],
    });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const tabId = await browser.openTab(`${BASE}?page=1`);
    const { task, rows } = await runToEnd(browser, IS, {
      recipe: recipe({ mode: 'next-href', selector: 'a.next' }),
      startUrl: `${BASE}?page=1`,
      tabId,
    });
    assertEqual(rows.length, 2, 'strona bez nowych wierszy kończy paginację (brak nieskończonej pętli)');
    assertTrue(/nowych wierszy/.test(task.message), `komunikat o braku nowych wierszy („${task.message}”)`);
    assertEqual(task.pagesDone, 2, 'zatrzymano na 2. stronie');
    cleanup();
  }

  suite('taskRunner — wzorzec URL z licznikiem (?page={n})');
  {
    const browser = createFakeBrowser({
      pages: (url) => {
        const n = parseInt(new URL(url).searchParams.get('page'), 10);
        return listPage([`P${n}a`, `P${n}b`]);
      },
      granted: [ORIGIN],
    });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const tabId = await browser.openTab(`${BASE}`);
    const { task, rows } = await runToEnd(browser, IS, {
      recipe: recipe({ mode: 'url-pattern', urlPattern: { pattern: `${BASE}?page={n}`, from: 2, to: 8, step: 2 } }),
      startUrl: BASE,
      tabId,
    });
    assertEqual(rows.map((r) => r.tytul).join(','), 'P2a,P2b,P4a,P4b,P6a,P6b,P8a,P8b', 'strony od 2 do 8 co 2');
    assertTrue(/ostatni numer/.test(task.message), 'koniec po osiągnięciu „do”');
    cleanup();
  }
  {
    const browser = createFakeBrowser({
      pages: (url) => {
        const n = parseInt(new URL(url).searchParams.get('page'), 10);
        return n <= 3 ? listPage([`Q${n}`]) : listPage([]);
      },
      granted: [ORIGIN],
    });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const { task, rows } = await runToEnd(browser, IS, {
      recipe: recipe({ mode: 'url-pattern', maxPages: 50, urlPattern: { pattern: `${BASE}?page={n}`, from: 1, to: null, step: 1 } }),
      startUrl: BASE,
      source: 'rerun',
    });
    assertEqual(rows.length, 3, 'bez „do”: koniec na pierwszej pustej stronie');
    assertEqual(task.ownsTab, true, 'zadanie bez karty otworzyło własną kartę w tle');
    assertTrue(browser.stats.removed.includes(task.tabId), 'własna karta zadania została zamknięta po zakończeniu');
    cleanup();
  }
  {
    const browser = createFakeBrowser({ pages: () => listPage(['Z']), granted: [ORIGIN] });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const res = await IS.TaskRunner.startTask({
      recipe: recipe({ mode: 'url-pattern', urlPattern: { pattern: `${BASE}?page=1` } }),
      startUrl: BASE,
    });
    assertTrue(!!res.error && /\{n\}/.test(res.error), 'wzorzec bez {n} jest odrzucany z czytelnym błędem');
    cleanup();
  }

  suite('taskRunner — „Klikaj Następna”, gdy klik przeładowuje stronę');
  {
    const pages = {
      [`${BASE}?page=1`]: listPage(['K1', 'K2'], { next: '/lista?page=2' }),
      [`${BASE}?page=2`]: listPage(['K3', 'K4'], { next: '/lista?page=3' }),
      [`${BASE}?page=3`]: listPage(['K5']),
    };
    const browser = createFakeBrowser({ pages, granted: [ORIGIN] });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const tabId = await browser.openTab(`${BASE}?page=1`);
    const { task, rows } = await runToEnd(browser, IS, {
      recipe: recipe({ mode: 'click-next', selector: 'a.next', stepTimeoutMs: 1500 }),
      startUrl: `${BASE}?page=1`,
      tabId,
    });
    assertEqual(rows.length, 5, 'zbieranie KONTYNUUJE po przeładowaniu (regresja: wcześniej urywało się na 1. stronie)');
    assertEqual(task.navigationFollowed, true, 'zadanie odnotowało, że „Następna” nawigowała');
    assertEqual(task.status, 'done', 'status „done”, nie „przerwano”');
    cleanup();
  }
  {
    // Klasyczny AJAX: klik podmienia zawartość listy w miejscu (ta sama liczba elementów).
    const browser = createFakeBrowser({
      pages: {
        [BASE]: {
          html: listPage(['S1', 'S2'], { nextTag: 'button' }),
          setup: (w) => {
            let page = 1;
            w.document.querySelector('button.next').addEventListener('click', () => {
              page++;
              if (page > 3) return;
              w.setTimeout(() => {
                w.document.getElementById('list').innerHTML = `<li class="p"><span class="t">S${page * 2 - 1}</span></li><li class="p"><span class="t">S${page * 2}</span></li>`;
              }, 5);
            });
          },
        },
      },
      granted: [ORIGIN],
    });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const tabId = await browser.openTab(BASE);
    const { task, rows } = await runToEnd(browser, IS, {
      recipe: recipe({ mode: 'click-next', selector: 'button.next' }),
      startUrl: BASE,
      tabId,
    });
    assertEqual(rows.length, 6, 'AJAX podmieniający listę (ta sama liczba elementów) — wszystkie 3 strony');
    assertTrue(/nie zmieniło/.test(task.message), `koniec, gdy klik przestaje zmieniać listę („${task.message}”)`);
    cleanup();
  }

  suite('taskRunner — limity bezpieczeństwa');
  {
    const browser = createFakeBrowser({
      pages: (url) => {
        const n = parseInt(new URL(url).searchParams.get('page') || '1', 10);
        return listPage([`L${n}`], { next: `/lista?page=${n + 1}` });
      },
      granted: [ORIGIN],
    });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const tabId = await browser.openTab(`${BASE}?page=1`);
    const { task, rows } = await runToEnd(browser, IS, {
      recipe: recipe({ mode: 'next-href', selector: 'a.next', maxPages: 4 }),
      startUrl: `${BASE}?page=1`,
      tabId,
    });
    assertEqual(rows.length, 4, 'respektuje „maks. stron”');
    assertTrue(/limit stron/.test(task.message), 'komunikat o limicie stron');
    cleanup();
  }

  // ------------------------------------------------------------------
  suite('taskRunner — prywatność: brak/wygaśnięcie zgody na domenę');
  {
    const browser = createFakeBrowser({ pages: () => listPage(['A']), granted: [] });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const { task } = await runToEnd(browser, IS, {
      recipe: recipe({ mode: 'next-href', selector: 'a.next' }),
      startUrl: BASE,
      source: 'schedule',
    });
    assertEqual(task.status, 'blocked', 'bez zgody zadanie od razu ma status „blocked”');
    assertTrue(/Brak zgody na domenę sklep\.test/.test(task.message), 'jasny komunikat z nazwą domeny');
    assertEqual(browser.stats.created.length, 0, 'nie otwarto żadnej karty');
    assertEqual(browser.stats.injections.length, 0, 'nic nie wstrzyknięto');
    const hist = await IS.History.listRuns();
    assertEqual(hist[0] && hist[0].status, 'blocked', 'zablokowany przebieg też trafia do historii');
    cleanup();
  }
  {
    let revokeAfterPage1 = null;
    const pages = (url) => {
      const n = parseInt(new URL(url).searchParams.get('page') || '1', 10);
      if (n === 2 && revokeAfterPage1) revokeAfterPage1();
      return listPage([`R${n}`], { next: `/lista?page=${n + 1}` });
    };
    const browser = createFakeBrowser({ pages, granted: [ORIGIN] });
    revokeAfterPage1 = () => browser.revoke(ORIGIN);
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const tabId = await browser.openTab(`${BASE}?page=1`);
    const { task, rows } = await runToEnd(browser, IS, {
      recipe: recipe({ mode: 'next-href', selector: 'a.next' }),
      startUrl: `${BASE}?page=1`,
      tabId,
    });
    assertEqual(task.status, 'blocked', 'zgoda cofnięta w trakcie → zadanie zatrzymane („blocked”)');
    assertEqual(rows.length, 1, 'dane zebrane przed cofnięciem zgody zachowane');
    assertEqual(browser.stats.injections.filter((u) => u.includes('page=2')).length, 0, 'na stronę bez zgody NIC nie wstrzyknięto');
    cleanup();
  }
  {
    // chrome.permissions.onRemoved w trakcie zadania (np. cofnięcie w Ustawieniach).
    const browser = createFakeBrowser({
      pages: (url) => {
        const n = parseInt(new URL(url).searchParams.get('page') || '1', 10);
        return listPage([`W${n}`], { next: `/lista?page=${n + 1}` });
      },
      granted: [ORIGIN],
    });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const tabId = await browser.openTab(`${BASE}?page=1`);
    const res = await IS.TaskRunner.startTask({
      recipe: recipe({ mode: 'next-href', selector: 'a.next', maxPages: 50, delayMs: 30 }),
      startUrl: `${BASE}?page=1`,
      tabId,
    });
    await waitFor(async () => ((await IS.Tasks.getTask(res.task.id)).pagesDone || 0) >= 2);
    browser.revoke(ORIGIN);
    await browser.api.__permRemoved({ origins: [ORIGIN] });
    await IS.TaskRunner.idle();
    const task = await IS.Tasks.getTask(res.task.id);
    assertEqual(task.status, 'blocked', 'permissions.onRemoved zatrzymuje trwające zadanie');
    cleanup();
  }

  // ------------------------------------------------------------------
  suite('taskRunner — wznawianie po uśpieniu service workera (checkpoint)');
  {
    const pages = {
      [`${BASE}?page=1`]: listPage(['A1', 'A2'], { next: '/lista?page=2' }),
      [`${BASE}?page=2`]: listPage(['B1', 'B2'], { next: '/lista?page=3' }),
      [`${BASE}?page=3`]: listPage(['C1']),
    };
    const browser = createFakeBrowser({ pages, granted: [ORIGIN] });
    // Instancja #1 tylko tworzy zadanie; potem "worker umiera", zostawiając
    // w storage checkpoint po 1. stronie (zadanie w statusie "running").
    const sw1 = loadServiceWorker(browser, FAST_CONFIG);
    const task = await sw1.IS.Tasks.createTask({
      recipe: recipe({ mode: 'next-href', selector: 'a.next' }),
      recipeId: 'r-test',
      startUrl: `${BASE}?page=1`,
      origin: ORIGIN,
      hostname: 'sklep.test',
      status: 'running',
      startedAt: Date.now(),
      tabId: 999, // karta już nie istnieje (np. restart przeglądarki)
      cursor: { pageIndex: 1, url: `${BASE}?page=2`, needsLoad: true, visited: [`${BASE}?page=1`] },
    });
    await sw1.IS.Tasks.checkpoint(task, [{ tytul: 'A1' }, { tytul: 'A2' }]);
    sw1.cleanup();

    // Instancja #2 = worker obudzony (np. przez alarm keepalive) — sam
    // podejmuje zadanie od checkpointu.
    const sw2 = loadServiceWorker(browser, FAST_CONFIG);
    await waitFor(async () => sw2.IS.Tasks.isFinal(await sw2.IS.Tasks.getTask(task.id)), 6000);
    await sw2.IS.TaskRunner.idle();
    const done = await sw2.IS.Tasks.getTask(task.id);
    const rows = await sw2.IS.Tasks.getRows(task.id);
    assertEqual(done.status, 'done', 'zadanie dokończone przez nową instancję workera');
    assertEqual(rows.map((r) => r.tytul).join(','), 'A1,A2,B1,B2,C1', 'wiersze sprzed uśpienia + reszta, bez duplikatów');
    assertEqual(done.resumeCount, 1, 'zadanie oznaczone jako wznowione');
    assertEqual(browser.stats.created[0], `${BASE}?page=2`, 'po utracie karty otwarto nową — od strony z checkpointu, nie od początku');
    sw2.cleanup();
  }
  {
    // Anulowanie zlecone tuż przed śmiercią workera nie może przepaść:
    // polecenie jest trwałe i wykonuje je wznowiona pętla.
    const browser = createFakeBrowser({ pages: () => listPage(['X']), granted: [ORIGIN] });
    const sw1 = loadServiceWorker(browser, FAST_CONFIG);
    const task = await sw1.IS.Tasks.createTask({
      recipe: recipe({ mode: 'next-href', selector: 'a.next' }),
      startUrl: BASE,
      origin: ORIGIN,
      status: 'running',
      cursor: { pageIndex: 3, url: BASE, needsLoad: true, visited: [] },
    });
    await sw1.IS.Tasks.checkpoint(task, [{ tytul: 'zebrane' }]);
    await sw1.IS.Storage.set('ionscrape_task_ctl_' + task.id, { flag: 'cancel' });
    sw1.cleanup();
    const sw2 = loadServiceWorker(browser, FAST_CONFIG);
    await waitFor(async () => sw2.IS.Tasks.isFinal(await sw2.IS.Tasks.getTask(task.id)), 4000);
    await sw2.IS.TaskRunner.idle();
    const t = await sw2.IS.Tasks.getTask(task.id);
    assertEqual(t.status, 'stopped', 'trwałe polecenie „anuluj” wykonane po wznowieniu workera');
    assertEqual(browser.stats.created.length, 0, 'anulowane zadanie nie otworzyło już żadnej karty');
    assertTrue(!('ionscrape_task_ctl_' + task.id in browser.local.data), 'polecenie usunięte po wykonaniu');
    sw2.cleanup();
  }
  {
    // Alarm keepalive istnieje, gdy coś trwa, i budzi kolejkę.
    const browser = createFakeBrowser({ pages: { [BASE]: { hang: true } }, granted: [ORIGIN] });
    const { IS, cleanup } = loadServiceWorker(browser, { ...FAST_CONFIG, tabLoadTimeoutMs: 200 });
    const res = await IS.TaskRunner.startTask({ recipe: recipe({ enabled: false }), startUrl: BASE });
    assertTrue(browser.alarms.has('ionscrape-keepalive'), 'podczas zadania istnieje alarm keepalive (chrome.alarms)');
    await waitFor(async () => IS.Tasks.isFinal(await IS.Tasks.getTask(res.task.id)), 6000);
    await IS.TaskRunner.idle();
    const t = await IS.Tasks.getTask(res.task.id);
    assertEqual(t.status, 'error', 'strona, która się nie ładuje: po ponowieniach status „error”');
    assertTrue(/nie pomogło 2 ponowień/.test(t.message), `retry z backoffem przed poddaniem się („${t.message}”)`);
    assertTrue(!browser.alarms.has('ionscrape-keepalive'), 'alarm keepalive usunięty, gdy kolejka pusta');
    cleanup();
  }

  // ------------------------------------------------------------------
  suite('taskRunner — dane z podstron w tle (bez panelu), współbieżność, retry');
  {
    let flaky = 0;
    const pages = (url) => {
      const u = new URL(url);
      if (u.pathname === '/lista') return listPage(['D1', 'D2', 'D3', 'D4', 'D5'], { detailLinks: true });
      if (u.pathname.startsWith('/produkt/')) {
        const name = decodeURIComponent(u.pathname.split('/').pop());
        if (name === 'D3' && flaky++ === 0) return { hang: true }; // pierwszy raz się nie ładuje
        if (name === 'D5') return { hang: true }; // nigdy się nie ładuje
        return `<article>Opis ${name}</article>`;
      }
      return undefined;
    };
    const browser = createFakeBrowser({ pages, granted: [ORIGIN] });
    const { IS, cleanup } = loadServiceWorker(browser, { ...FAST_CONFIG, tabLoadTimeoutMs: 150 });
    const tabId = await browser.openTab(BASE);
    const { task, rows } = await runToEnd(
      browser,
      IS,
      {
        recipe: recipe(
          { enabled: false },
          {
            fields: [{ name: 'link', selector: 'a.lnk', selectorType: 'css', attribute: 'href' }],
            detail: {
              enabled: true,
              linkFieldName: 'link',
              fields: [{ name: 'opis', selector: 'article', selectorType: 'css', attribute: 'text' }],
              concurrency: 2,
              delayMs: 0,
              maxRetries: 1,
            },
          }
        ),
        startUrl: BASE,
        tabId,
      },
      10000
    );
    assertEqual(task.status, 'done', 'zadanie z podstronami kończy się „done”');
    assertEqual(rows.map((r) => r.opis).join('|'), 'Opis D1|Opis D2|Opis D3|Opis D4|', 'każdy wiersz dostał WŁASNY opis');
    assertTrue(!rows[2].__detailError, 'podstrona, która za 1. razem zawiodła, udała się po ponowieniu');
    assertTrue(/załadowała/.test(rows[4].__detailError || ''), 'podstrona trwale niedostępna: błąd tylko w tym wierszu');
    assertEqual(task.detailDone, 5, 'licznik podstron 5/5');
    const leftover = [...browser.tabs.keys()].filter((id) => id !== tabId);
    assertEqual(leftover.length, 0, 'wszystkie karty podstron zamknięte');
    cleanup();
  }

  // ------------------------------------------------------------------
  suite('taskRunner — pauza, wznowienie, anulowanie');
  {
    const browser = createFakeBrowser({
      pages: (url) => {
        const n = parseInt(new URL(url).searchParams.get('page') || '1', 10);
        return n <= 6 ? listPage([`M${n}`], { next: `/lista?page=${n + 1}` }) : listPage([`M${n}`]);
      },
      granted: [ORIGIN],
    });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const tabId = await browser.openTab(`${BASE}?page=1`);
    const res = await IS.TaskRunner.startTask({
      recipe: recipe({ mode: 'next-href', selector: 'a.next', delayMs: 40 }),
      startUrl: `${BASE}?page=1`,
      tabId,
    });
    const id = res.task.id;
    const dup = await IS.TaskRunner.startTask({ recipe: recipe({ mode: 'next-href', selector: 'a.next' }), startUrl: `${BASE}?page=1`, tabId });
    assertTrue(dup.error && /trwa już zadanie/.test(dup.error), 'drugie zadanie na tej samej karcie jest odrzucane');
    await waitFor(async () => ((await IS.Tasks.getTask(id)).pagesDone || 0) >= 2);
    await browser.sendToBackground({ type: IS.MSG.TASK_CONTROL, taskId: id, action: 'pause' });
    await waitFor(async () => (await IS.Tasks.getTask(id)).status === 'paused');
    const paused = await IS.Tasks.getTask(id);
    assertEqual(paused.status, 'paused', 'pauza zatrzymuje zadanie na granicy kroku');
    const pagesAtPause = paused.pagesDone;
    await new Promise((r) => setTimeout(r, 120));
    assertEqual((await IS.Tasks.getTask(id)).pagesDone, pagesAtPause, 'w czasie pauzy nic się nie dzieje');
    const resumed = await browser.sendToBackground({ type: IS.MSG.TASK_CONTROL, taskId: id, action: 'resume' });
    assertTrue(resumed && resumed.task, 'TASK_CONTROL odpowiada podsumowaniem zadania');
    await waitFor(async () => IS.Tasks.isFinal(await IS.Tasks.getTask(id)), 6000);
    await IS.TaskRunner.idle();
    const rows = await IS.Tasks.getRows(id);
    assertEqual((await IS.Tasks.getTask(id)).status, 'done', 'po wznowieniu zadanie kończy się normalnie');
    assertEqual(rows.length, 7, 'po wznowieniu zebrano resztę stron bez duplikatów');
    cleanup();
  }
  {
    const browser = createFakeBrowser({
      pages: (url) => {
        const n = parseInt(new URL(url).searchParams.get('page') || '1', 10);
        return listPage([`C${n}`], { next: `/lista?page=${n + 1}` });
      },
      granted: [ORIGIN],
    });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const tabId = await browser.openTab(`${BASE}?page=1`);
    const res = await IS.TaskRunner.startTask({
      recipe: recipe({ mode: 'next-href', selector: 'a.next', delayMs: 40, maxPages: 100 }),
      startUrl: `${BASE}?page=1`,
      tabId,
    });
    await waitFor(async () => ((await IS.Tasks.getTask(res.task.id)).pagesDone || 0) >= 1);
    await IS.TaskRunner.control(res.task.id, 'cancel');
    await IS.TaskRunner.idle();
    const t = await IS.Tasks.getTask(res.task.id);
    assertEqual(t.status, 'stopped', 'anulowanie kończy zadanie statusem „stopped”');
    assertTrue((await IS.Tasks.getRows(res.task.id)).length >= 1, 'dane zebrane przed anulowaniem zachowane');
    assertEqual((await IS.History.listRuns())[0].status, 'stopped', 'anulowany przebieg w historii');
    cleanup();
  }
  {
    // Limit współbieżności: 3 zadania naraz, maks. 2 działają, trzecie czeka.
    const browser = createFakeBrowser({ pages: { [BASE]: { hang: true } }, granted: [ORIGIN] });
    const { IS, cleanup } = loadServiceWorker(browser, { ...FAST_CONFIG, tabLoadTimeoutMs: 300, maxRetries: 0 });
    const ids = [];
    for (let i = 0; i < 3; i++) ids.push((await IS.TaskRunner.startTask({ recipe: recipe({ enabled: false }), startUrl: BASE })).task.id);
    const statuses = await Promise.all(ids.map(async (id) => (await IS.Tasks.getTask(id)).status));
    assertEqual(statuses.filter((s) => s === 'running').length, 2, 'maks. 2 zadania jednocześnie');
    assertEqual(statuses[2], 'queued', 'trzecie zadanie czeka w kolejce');
    await waitFor(async () => (await Promise.all(ids.map((id) => IS.Tasks.getTask(id)))).every((t) => IS.Tasks.isFinal(t)), 6000);
    await IS.TaskRunner.idle();
    assertEqual((await IS.Tasks.getTask(ids[2])).status, 'error', 'zadanie z kolejki zostało w końcu wykonane');
    cleanup();
  }

  // ------------------------------------------------------------------
  suite('taskRunner — tryb diff względem poprzedniego przebiegu');
  {
    let version = 1;
    const pages = (url) => {
      if (!url.startsWith(BASE)) return undefined;
      const items =
        version === 1
          ? '<li class="p"><span class="t">Alfa</span><b class="c">10</b></li><li class="p"><span class="t">Beta</span><b class="c">20</b></li><li class="p"><span class="t">Gamma</span><b class="c">30</b></li>'
          : '<li class="p"><span class="t">Alfa</span><b class="c">10</b></li><li class="p"><span class="t">Beta</span><b class="c">25</b></li><li class="p"><span class="t">Delta</span><b class="c">40</b></li>';
      return `<ul>${items}</ul>`;
    };
    const browser = createFakeBrowser({ pages, granted: [ORIGIN] });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const r = recipe(
      { enabled: false },
      {
        id: 'r-diff',
        fields: [{ name: 'cena', selector: 'b.c', selectorType: 'css', attribute: 'text' }],
        diff: { enabled: true, keyFields: ['tytul'] },
      }
    );
    const first = await runToEnd(browser, IS, { recipe: r, startUrl: BASE, recipeId: 'r-diff', source: 'rerun' });
    assertTrue(/Pierwszy przebieg/.test(first.task.message), 'pierwszy przebieg: brak punktu odniesienia');
    version = 2;
    const second = await runToEnd(browser, IS, { recipe: r, startUrl: BASE, recipeId: 'r-diff', source: 'schedule' });
    const hist = await IS.History.listRuns();
    const d = hist[0].diff;
    assertEqual(`${d.added}/${d.changed}/${d.removed}/${d.unchanged}`, '1/1/1/1', 'diff: 1 nowy, 1 zmieniony, 1 usunięty, 1 bez zmian');
    const status = Object.fromEntries(second.rows.map((row) => [row.tytul, row.__zmiana]));
    assertEqual(status.Delta, 'nowy', 'wiersz nowy oznaczony kolumną __zmiana');
    assertEqual(status.Beta, 'zmieniony', 'wiersz zmieniony oznaczony');
    assertEqual(status.Gamma, 'usunięty', 'usunięty wiersz dopisany jako zaślepka z kluczem');
    assertEqual(second.task.rowCount, 3, 'liczba rekordów nie wlicza zaślepek usuniętych');
    cleanup();
  }

  // ------------------------------------------------------------------
  suite('scheduler — harmonogram przez chrome.alarms i „uruchom ponownie”');
  {
    const browser = createFakeBrowser({ pages: () => listPage(['H1', 'H2']), granted: [ORIGIN] });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const saved = {
      ...IS.RecipeSchema.emptyRecipe(),
      id: 'r-sched',
      name: 'Harmonogram',
      startUrl: BASE,
      list: { itemSelector: 'li.p', selectorType: 'css', matchCount: 2 },
      fields: [{ name: 'tytul', selector: 'span.t', selectorType: 'css', attribute: 'text' }],
      schedule: { enabled: true, every: 2, unit: 'hours' },
    };
    await IS.Storage.saveRecipe('sklep.test', saved);
    const now = Date.now();
    await IS.Scheduler.syncAll(now);
    const alarm = browser.alarms.get('ionscrape-schedule:r-sched');
    assertTrue(!!alarm, 'syncAll tworzy alarm dla przepisu z włączonym harmonogramem');
    assertTrue(Math.abs(alarm.scheduledTime - (now + 2 * 3600 * 1000)) < 5000, 'alarm ustawiony za 2 godziny');
    await IS.Scheduler.syncAll(now + 60 * 1000);
    assertEqual(browser.alarms.get('ionscrape-schedule:r-sched').scheduledTime, alarm.scheduledTime, 'ponowna synchronizacja NIE przesuwa terminu (trwały nextRunAt)');

    await browser.fireAlarm('ionscrape-schedule:r-sched');
    await waitFor(async () => (await IS.History.listRuns()).length === 1, 5000);
    await IS.TaskRunner.idle();
    const hist = await IS.History.listRuns();
    assertEqual(hist[0].source, 'schedule', 'alarm uruchomił przepis (źródło: harmonogram)');
    assertEqual(hist[0].rowCount, 2, 'przebieg z harmonogramu zebrał dane');
    const after = (await IS.Storage.getRecipesForDomain('sklep.test'))[0].schedule;
    assertTrue(after.lastRunAt && after.nextRunAt > after.lastRunAt, 'po uruchomieniu zaplanowano kolejny termin');
    assertTrue(browser.alarms.get('ionscrape-schedule:r-sched').scheduledTime > now, 'alarm przestawiony na następny termin');

    const rerun = await browser.sendToBackground({ type: IS.MSG.RECIPE_RUN_NOW, hostname: 'sklep.test', recipeId: 'r-sched' });
    assertTrue(rerun && rerun.task && rerun.task.source === 'rerun', '„Uruchom ponownie” tworzy zadanie w tle');
    await waitFor(async () => (await IS.History.listRuns()).length === 2, 5000);
    await IS.TaskRunner.idle();

    saved.schedule = { enabled: false };
    await IS.Storage.saveRecipe('sklep.test', saved);
    await browser.sendToBackground({ type: IS.MSG.SCHEDULES_CHANGED });
    assertTrue(!browser.alarms.has('ionscrape-schedule:r-sched'), 'wyłączenie harmonogramu usuwa alarm');
    cleanup();
  }
  {
    // Okno godzinowe: alarm poza oknem nie uruchamia zadania, tylko przesuwa termin.
    const browser = createFakeBrowser({ pages: () => listPage(['O']), granted: [ORIGIN] });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const startH = (d.getHours() + 2) % 24;
    const endH = (d.getHours() + 3) % 24;
    await IS.Storage.saveRecipe('sklep.test', {
      ...IS.RecipeSchema.emptyRecipe(),
      id: 'r-win',
      startUrl: BASE,
      list: { itemSelector: 'li.p', selectorType: 'css' },
      fields: [{ name: 'tytul', selector: 'span.t', selectorType: 'css', attribute: 'text' }],
      schedule: { enabled: true, every: 1, unit: 'hours', windowStart: `${pad(startH)}:00`, windowEnd: `${pad(endH)}:00` },
    });
    await browser.fireAlarm('ionscrape-schedule:r-win');
    await IS.TaskRunner.idle();
    assertEqual((await IS.Tasks.listTasks()).length, 0, 'poza oknem godzinowym nic nie jest uruchamiane');
    const s = (await IS.Storage.getRecipesForDomain('sklep.test'))[0].schedule;
    assertEqual(new Date(s.nextRunAt).getHours(), startH, 'termin przesunięty na początek okna');
    cleanup();
  }
};
