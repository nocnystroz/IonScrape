/*
 * Przepis „endpoint JSON” END-TO-END (v0.1.40): PRAWDZIWY service worker
 * (background.js + taskRunner.js + endpointRunner.js) na fałszywej
 * przeglądarce, PRAWDZIWY content script na karcie strony (fetch z
 * kontekstu strony — atrapa window.fetch strony liczy żądania).
 * Paginacja ({n}, {offset}, {cursor}), warunki stopu, limity i odstępy,
 * typy i walidacja, brak zgody → blokada BEZ żadnego fetch.
 */
const { suite, assertEqual, assertDeepEqual, assertTrue } = require('./helpers');
const { createFakeBrowser, loadServiceWorker, FAST_CONFIG, waitFor } = require('./fakeBrowser');

const ORIGIN = 'https://sklep.test/*';
const PAGE_URL = 'https://sklep.test/katalog';

// Strona z atrapą fetch: odpowiedzi JSON po ścieżce+zapytaniu, licznik żądań.
function pageWithApi(api, log) {
  return {
    html: '<h1>Katalog</h1><div id="app"></div>',
    setup(w) {
      w.fetch = (url, init) => {
        const u = new w.URL(url, w.location.href);
        log.push({ url: u.href, init: init ? { credentials: init.credentials, headers: init.headers, method: init.method } : null, at: Date.now() });
        const r = api(u);
        if (!r) return Promise.reject(new w.TypeError('Failed to fetch'));
        const body = typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
        return Promise.resolve({
          ok: (r.status || 200) < 400,
          status: r.status || 200,
          url: u.href,
          headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? r.type || 'application/json' : null) },
          text: () => Promise.resolve(body),
        });
      };
    },
  };
}

function itemsApi(pages) {
  return (u) => {
    if (u.pathname !== '/api/produkty') return null;
    const n = parseInt(u.searchParams.get('page') || u.searchParams.get('offset') || '1', 10);
    return { body: { data: { items: pages[n] || [] }, meta: { total: 99 } } };
  };
}

async function runEndpoint(IS, recipe, { tabId, startUrl = PAGE_URL } = {}, timeoutMs = 12000) {
  const run = IS.RecipeSchema.toRunRecipe(recipe);
  const res = await IS.TaskRunner.startTask({ recipe: run, startUrl, tabId, source: 'manual' });
  const id = res.task && res.task.id;
  if (!id) return { res };
  await waitFor(async () => {
    const t = await IS.Tasks.getTask(id);
    return t && IS.Tasks.isFinal(t);
  }, timeoutMs);
  await IS.TaskRunner.idle();
  return { res, task: await IS.Tasks.getTask(id), rows: await IS.Tasks.getRows(id) };
}

function epRecipe(IS, endpoint, fields, extra = {}) {
  const r = IS.RecipeSchema.emptyEndpointRecipe(endpoint, fields);
  r.id = extra.id || 'ep-1';
  r.name = 'Endpoint';
  Object.assign(r, extra);
  return r;
}

const FIELDS = [
  { name: 'id', selector: 'id', type: 'number' },
  { name: 'nazwa', selector: 'name', transform: { trim: true, stripHtml: false, findReplace: { find: '', replace: '', isRegex: false } } },
  { name: 'cena', selector: 'price.amount', type: 'price', typeOptions: { defaultCurrency: 'PLN', currencyMode: 'none' } },
  { name: 'tagi', selector: 'tags[]' },
];

module.exports = async function run() {
  suite('endpoint JSON — przepis w tle: paginacja {n}, stop na pustej tablicy, typy, sesja strony');
  {
    const log = [];
    const pages = {
      1: [{ id: '1', name: ' Kubek ', price: { amount: '12.50' }, tags: ['a', 'b'] }, { id: 2, name: 'Talerz', price: { amount: 30 } }],
      2: [{ id: 3, name: 'Miska', price: { amount: '7' } }],
      3: [],
    };
    const browser = createFakeBrowser({ pages: { [PAGE_URL]: pageWithApi(itemsApi(pages), log) }, granted: [ORIGIN] });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const tabId = await browser.openTab(PAGE_URL);
    const recipe = epRecipe(IS, { url: 'https://sklep.test/api/produkty?page={n}', recordsPath: 'data.items[]', paging: { mode: 'page', from: 1, step: 1, maxPages: 10, delayMs: 500 } }, FIELDS);
    const t0 = Date.now();
    const { task, rows } = await runEndpoint(IS, recipe, { tabId });
    const elapsed = Date.now() - t0;
    assertEqual(task.status, 'done', 'przebieg zakończony („done”)');
    assertDeepEqual(rows.map((r) => [r.id, r.nazwa, r.cena, r.tagi]), [[1, 'Kubek', 12.5, 'a | b'], [2, 'Talerz', 30, null], [3, 'Miska', 7, null]], 'rekordy → wiersze z typami (liczba, cena), czyszczeniem i „[]”');
    assertDeepEqual(log.map((l) => new URL(l.url).search), ['?page=1', '?page=2', '?page=3'], 'kolejne strony {n}; stop po pustej tablicy');
    assertTrue(/pustą tablicę/.test(task.message), `powód zakończenia („${task.message}”)`);
    assertTrue(log.every((l) => l.init.credentials === 'same-origin' && l.init.method === 'GET'), 'fetch z kontekstu strony z jej sesją (credentials: same-origin), GET');
    assertTrue(log.every((l) => !Object.keys(l.init.headers || {}).some((h) => /authorization|cookie/i.test(h))), 'wtyczka nie dodaje nagłówków autoryzacyjnych');
    assertTrue(log[1].at - log[0].at >= 450 && log[2].at - log[1].at >= 450 && elapsed >= 900, 'odstęp między żądaniami (min. 500 ms)');
    assertEqual(browser.stats.created.length, 1, 'bez nowych kart — żądania na karcie strony (jedyna karta to ta otwarta przez test)');
    const hist = await IS.History.listRuns();
    assertEqual(hist[0].rowCount, 3, 'przebieg w historii');
    cleanup();
  }

  suite('endpoint JSON — limit stron, brak nowych wierszy (deduplikacja), {offset}, kursor');
  {
    const log = [];
    const same = [{ id: 1, name: 'A' }];
    const api = (u) => {
      if (u.pathname === '/api/zawsze') return { body: { data: { items: same } } };
      if (u.pathname === '/api/off') {
        const off = parseInt(u.searchParams.get('offset'), 10);
        return { body: { rows: off < 4 ? [{ id: off + 1 }, { id: off + 2 }] : [] } };
      }
      if (u.pathname === '/api/kursor') {
        const c = u.searchParams.get('c') || '';
        const map = { '': { items: [{ id: 1 }], next: 'X1' }, X1: { items: [{ id: 2 }], next: 'X2' }, X2: { items: [{ id: 3 }], next: null } };
        return { body: map[c] };
      }
      return itemsApi({ 1: [{ id: 1 }], 2: [{ id: 2 }], 3: [{ id: 3 }], 4: [{ id: 4 }] })(u);
    };
    const browser = createFakeBrowser({ pages: { [PAGE_URL]: pageWithApi(api, log) }, granted: [ORIGIN] });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const tabId = await browser.openTab(PAGE_URL);

    let r = await runEndpoint(IS, epRecipe(IS, { url: 'https://sklep.test/api/produkty?page={n}', recordsPath: 'data.items[]', paging: { mode: 'page', maxPages: 2, delayMs: 500 } }, [{ name: 'id', selector: 'id' }], { id: 'ep-lim' }), { tabId });
    assertDeepEqual([r.task.status, r.rows.length, log.length], ['done', 2, 2], 'limit żądań (maxPages 2) — dalej nie pyta');
    assertTrue(/limit stron/.test(r.task.message), 'komunikat o limicie');

    log.length = 0;
    r = await runEndpoint(IS, epRecipe(IS, { url: 'https://sklep.test/api/zawsze?page={n}', recordsPath: 'data.items[]', paging: { mode: 'page', maxPages: 10, delayMs: 500 } }, [{ name: 'id', selector: 'id' }], { id: 'ep-dup' }), { tabId });
    assertDeepEqual([r.rows.length, log.length], [1, 2], 'te same rekordy na stronie 2 → stop „brak nowych wierszy” (ochrona przed pętlą)');

    log.length = 0;
    r = await runEndpoint(IS, epRecipe(IS, { url: 'https://sklep.test/api/off?offset={offset}&limit=2', recordsPath: '', paging: { mode: 'offset', from: 0, step: 2, maxPages: 10, delayMs: 500 } }, [{ name: 'id', selector: 'id', type: 'number' }], { id: 'ep-off' }), { tabId });
    assertDeepEqual(r.rows.map((x) => x.id), [1, 2, 3, 4], 'tryb {offset} + automatyczne wykrycie tablicy rekordów');
    assertDeepEqual(log.map((l) => new URL(l.url).searchParams.get('offset')), ['0', '2', '4'], 'offset 0, 2, 4');

    log.length = 0;
    r = await runEndpoint(IS, epRecipe(IS, { url: 'https://sklep.test/api/kursor?c={cursor}', recordsPath: 'items[]', paging: { mode: 'cursor', cursorPath: 'next', maxPages: 10, delayMs: 500 } }, [{ name: 'id', selector: 'id' }], { id: 'ep-cur' }), { tabId });
    assertDeepEqual([r.rows.map((x) => x.id).join(','), log.length], ['1,2,3', 3], 'kursor z pola odpowiedzi; stop, gdy brak kursora');
    assertTrue(/kursora/.test(r.task.message), 'komunikat o braku kursora');
    cleanup();
  }

  suite('endpoint JSON — brak zgody na domenę → blokada BEZ żadnego żądania; inna domena / HTTP 401');
  {
    const log = [];
    const browser = createFakeBrowser({ pages: { [PAGE_URL]: pageWithApi(itemsApi({ 1: [{ id: 1 }] }), log), 'https://inna.test/x': pageWithApi(() => ({ body: [] }), log) }, granted: [ORIGIN] });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const tabId = await browser.openTab(PAGE_URL);
    browser.revoke(ORIGIN);
    let r = await runEndpoint(IS, epRecipe(IS, { url: 'https://sklep.test/api/produkty?page={n}', recordsPath: 'data.items[]', paging: { mode: 'page' } }, [{ name: 'id', selector: 'id' }]), { tabId });
    assertEqual(r.task.status, 'blocked', 'brak zgody → status „zablokowany”');
    assertEqual(log.length, 0, 'ani jednego fetch bez zgody');
    browser.grant(ORIGIN);

    r = await runEndpoint(IS, epRecipe(IS, { url: 'https://inna.test/api?page={n}', recordsPath: '', paging: { mode: 'page' } }, [{ name: 'id', selector: 'id' }], { id: 'ep-x' }), { tabId });
    assertEqual(r.task.status, 'blocked', 'endpoint z domeny bez zgody → zablokowany przed startem');
    browser.grant('https://inna.test/*');
    r = await runEndpoint(IS, epRecipe(IS, { url: 'https://inna.test/api?page={n}', recordsPath: '', paging: { mode: 'page' } }, [{ name: 'id', selector: 'id' }], { id: 'ep-y' }), { tabId });
    assertTrue(r.task.status === 'error' && /tej samej domenie/.test(r.task.message), 'endpoint z INNEJ domeny niż strona — odmowa (fetch tylko z sesją tej strony)');
    assertEqual(log.length, 0, 'nadal bez żądań');

    cleanup();
    const log401 = [];
    const b2 = createFakeBrowser({ pages: { [PAGE_URL]: pageWithApi(() => ({ status: 401, body: { error: 'login' } }), log401) }, granted: [ORIGIN] });
    const sw2 = loadServiceWorker(b2, FAST_CONFIG);
    const tab2 = await b2.openTab(PAGE_URL);
    const r2 = await runEndpoint(sw2.IS, epRecipe(sw2.IS, { url: 'https://sklep.test/api/produkty?page={n}', recordsPath: 'data.items[]', paging: { mode: 'page' } }, [{ name: 'id', selector: 'id' }]), { tabId: tab2 });
    assertTrue(r2.task.status === 'error' && /401/.test(r2.task.message) && /nie obchodzi/.test(r2.task.message), 'HTTP 401 → zatrzymanie z komunikatem (bez obchodzenia logowania)');
    assertEqual(log401.length, 1, 'po 401 brak ponowień i kolejnych żądań');
    const batch = await sw2.IS.TaskRunner.startBatch({ recipe: sw2.IS.RecipeSchema.toRunRecipe(epRecipe(sw2.IS, { url: 'https://sklep.test/api?page={n}', paging: { mode: 'page' } }, [{ name: 'id', selector: 'id' }])), urls: [PAGE_URL] });
    assertTrue(!!batch.error && /listą URL-i/.test(batch.error), 'endpoint nie działa z listą URL-i (jasny komunikat)');
    sw2.cleanup();
  }

  suite('endpoint JSON — logika czysta: szablon z przechwyconego adresu, walidacja, stop');
  {
    const browser = createFakeBrowser({ pages: {}, granted: [] });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const ES = IS.EndpointSource;
    const s1 = ES.suggestTemplate('https://sklep.test/api/produkty?page=3&q=kubek');
    assertDeepEqual([s1.url, s1.mode, s1.from], ['https://sklep.test/api/produkty?page={n}&q=kubek', 'page', 3], 'wykrycie parametru strony → {n}');
    const s2 = ES.suggestTemplate('https://sklep.test/api/x?offset=40&limit=20');
    assertDeepEqual([s2.mode, s2.from, s2.step], ['offset', 40, 20], 'wykrycie offset/limit → {offset}, krok = limit');
    assertTrue(/\{n\}/.test(ES.validate({ url: 'https://sklep.test/api', paging: { mode: 'page' } }, PAGE_URL)), 'tryb page bez {n} → błąd walidacji');
    assertTrue(/tej samej domenie/.test(ES.validate({ url: 'https://evil.test/api' }, PAGE_URL)), 'inna domena → błąd walidacji');
    assertEqual(ES.validate({ url: 'javascript:alert(1)' }), 'Podaj adres endpointu (http/https, bez spacji).', 'adres nie-http odrzucony');
    assertEqual(ES.normalizeConfig({ url: 'https://a.test/?p={n}', paging: { mode: 'page', delayMs: 1, maxPages: 5000 } }).paging.delayMs, 500, 'odstęp min. 500 ms');
    assertTrue(!!ES.decideNext({ url: 'https://a.test/?p={n}', paging: { mode: 'page' } }, { pageIndex: 0, recordCount: 2, added: 2, dedupe: true, visited: ['https://a.test/?p=2'] }).stop, 'pętla adresów wykryta');
    cleanup();
  }
};
