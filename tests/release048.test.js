/*
 * v0.1.48-pre „Dostęp do adresu karty” — testy na PRAWDZIWYCH plikach wtyczki:
 *  W1 baner braku dostępu do adresu karty: jasny krok, krótkie „dlaczego”,
 *     bez mylącego zdania „celowo nie ma dostępu…”; kliknięcie ikony
 *     (action.onClicked) → SET_TARGET_TAB → panel sam się odświeża,
 *  W2 opcjonalny tryb „Zezwól na wszystkie strony”: przycisk najpierw tylko
 *     pokazuje potwierdzenie, prośba do Chrome pada synchronicznie w geście
 *     „Zezwól…”, odmowa nic nie zmienia, cofnięcie usuwa wyłącznie szerokie
 *     wzorce (zgody per domena zostają),
 *  (a) brak proaktywnego/masowego wstrzyku w trybie szerokim (tylko domeny
 *      jawnie zatwierdzone; ramki — tylko z domen jawnie zatwierdzonych),
 *  (b) zadania w tle (harmonogram) tylko na domenach jawnie zatwierdzonych,
 *  (c) whitelist w Ustawieniach bez wpisu „*”, status trybu pokazany osobno,
 *  manifest: wersja 0.1.48, lista uprawnień bez zmian, brak host_permissions.
 */
const fs = require('fs');
const path = require('path');
const { suite, assertEqual, assertDeepEqual, assertTrue, check } = require('./helpers');
const { createFakeBrowser, loadServiceWorker, FAST_CONFIG, waitFor } = require('./fakeBrowser');
const { bootPopup } = require('./popup.test');
const { bootOptions } = require('./options.test');

const ROOT = path.join(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BROAD = ['http://*/*', 'https://*/*'];
const readJson = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));

// Atrapa chrome.permissions z prawdziwym stanem (getAll/contains/request/remove).
function permState(initial = []) {
  const granted = new Set(initial);
  const log = { requests: [], removes: [] };
  const covers = (o) => {
    if (granted.has(o)) return true;
    const m = /^(https?):\/\/([^/]+)\//.exec(o);
    return !!m && m[2] !== '*' && granted.has(`${m[1]}://*/*`);
  };
  let answer = true;
  const api = {
    contains: (p, cb) => cb(p.origins.every(covers)),
    request: (p, cb) => {
      log.requests.push(p.origins.slice());
      if (answer) for (const o of p.origins) granted.add(o);
      // Asynchronicznie, jak w Chrome (okno zgody).
      setTimeout(() => cb(answer), 0);
    },
    remove: (p, cb) => {
      log.removes.push(p.origins.slice());
      for (const o of p.origins) granted.delete(o);
      cb(true);
    },
    getAll: (cb) => cb({ origins: [...granted] }),
    onAdded: { addListener() {} },
    onRemoved: { addListener() {} },
  };
  return { api, granted, log, setAnswer: (v) => (answer = v) };
}

function click(win, el) {
  el.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
}

module.exports = async function run() {
  // ==================================================================
  suite('v0.1.48 W1 — baner „brak dostępu do adresu karty” (panel)');
  {
    const ctx = await bootPopup({ tabsById: { 1: { id: 1 } } });
    const doc = ctx.window.document;
    const T = ctx.window.IonScrape.t;
    const banner = doc.getElementById('domain-banner');
    const text = banner.textContent;
    assertTrue(text.includes(T('ppNoUrlAccess')), 'baner pokazuje jeden jasny krok („Kliknij ikonę IonScrape…”)');
    assertTrue(/🧩/.test(T('ppNoUrlAccess')) && /przypiąć/.test(T('ppNoUrlAccess')), 'krok mówi, gdzie jest ikona (🧩 → IonScrape) i że można ją przypiąć');
    assertTrue(text.includes(T('ppNoUrlAccessWhy')) && /odświeży się sam/.test(T('ppNoUrlAccessWhy')), 'krótkie „dlaczego” po ludzku + zapowiedź samoczynnego odświeżenia');
    assertTrue(!/celowo nie ma dostępu/.test(text), 'BRAK mylącego zdania „Wtyczka celowo nie ma dostępu…”');
    const pl = readJson('_locales/pl/messages.json');
    const en = readJson('_locales/en/messages.json');
    assertTrue(!pl.ppNoUrlAccessHint && !en.ppNoUrlAccessHint, 'klucz mylącego zdania usunięty z _locales (PL i EN)');
    assertTrue(!Object.values(pl).some((m) => /celowo nie ma dostępu/.test(m.message)), 'żaden napis PL nie zawiera już „celowo nie ma dostępu”');
    assertTrue(!!banner.querySelector('.btn-broad-offer'), 'baner ma przycisk opcjonalnego trybu „Zezwól na wszystkie strony…”');
    assertEqual(ctx.window.IonPopup.els.listCard.style.display, 'none', 'kroki scrapowania ukryte, dopóki panel nie zna adresu');

    // Kliknięcie ikony: Chrome daje grant activeTab → tab.url widoczny →
    // background wysyła SET_TARGET_TAB (switchToTab symuluje ten komunikat).
    ctx.window.IonPopup.state.tab = null;
    const tabs = ctx.mock.api.tabs;
    const origGet = tabs.get;
    tabs.get = async (id) => ({ id, url: 'https://przyklad.test/lista' });
    await ctx.switchToTab(1);
    await sleep(40);
    assertTrue(/przyklad\.test/.test(banner.textContent) && !banner.textContent.includes(T('ppNoUrlAccess')), 'po SET_TARGET_TAB (kliknięcie ikony) panel sam przeładowuje widok karty — już z adresem');
    tabs.get = origGet;
    ctx.cleanup();
  }

  {
    const ctx = await bootPopup({ tabsById: { 1: { id: 1 } }, lang: 'en' });
    const text = ctx.window.document.getElementById('domain-banner').textContent;
    assertTrue(/Click the IonScrape icon/.test(text) && /Why\?/.test(text) && !/deliberately/.test(text), 'EN: ten sam baner (krok + „Why?”), bez mylącego zdania');
    ctx.cleanup();
  }

  suite('v0.1.48 W1 — kliknięcie ikony daje grant activeTab i odświeża otwarty panel (service worker)');
  {
    const browser = createFakeBrowser({ pages: {}, granted: [] });
    const opened = [];
    browser.api.sidePanel.open = async (o) => opened.push(o);
    const { cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    assertTrue(typeof browser.api.__actionClicked === 'function', 'worker rejestruje własny chrome.action.onClicked (nie openPanelOnActionClick — ten zjadłby grant activeTab)');
    browser.runtimeMessages.length = 0;
    await browser.api.__actionClicked({ id: 42, windowId: 7 });
    assertEqual(opened[0] && opened[0].windowId, 7, 'kliknięcie ikony otwiera panel w oknie karty');
    const msg = browser.runtimeMessages.find((m) => m && m.type === 'ionscrape/set-target-tab') || browser.runtimeMessages[0];
    assertTrue(!!msg && msg.tabId === 42, 'i wysyła panelowi SET_TARGET_TAB z kartą, dla której jest świeży grant activeTab', JSON.stringify(browser.runtimeMessages));
    cleanup();
  }

  // ==================================================================
  suite('v0.1.48 W2 — „Zezwól na wszystkie strony”: potwierdzenie i gest (panel)');
  {
    const ctx = await bootPopup({ tabsById: { 1: { id: 1 } } });
    const win = ctx.window;
    const doc = win.document;
    const T = win.IonScrape.t;
    const perm = permState();
    Object.assign(ctx.mock.api.permissions, perm.api);
    const files = [];
    const prevExec = ctx.mock.api.scripting.executeScript;
    ctx.mock.api.scripting.executeScript = async (opts) => {
      if (opts.files) files.push(opts.target);
      return prevExec(opts);
    };
    assertEqual(perm.log.requests.length, 0, 'samo wyświetlenie banera o nic nie prosi');
    click(win, doc.querySelector('.btn-broad-offer'));
    const confirm = doc.querySelector('.ion-broad-confirm');
    assertTrue(!!confirm, 'pierwsze kliknięcie pokazuje potwierdzenie');
    assertEqual(perm.log.requests.length, 0, '… i NIE prosi Chrome o zgodę (prośba dopiero po potwierdzeniu)');
    const ct = confirm.textContent;
    for (const k of ['baConfirmGives1', 'baConfirmKeeps1', 'baConfirmKeeps2', 'baConfirmKeeps3', 'baConfirmKeeps4']) {
      assertTrue(ct.includes(T(k)), `potwierdzenie mówi uczciwie: ${k}`);
    }
    assertTrue(/telemetrii/.test(ct) && /wstrzykiwane/.test(ct) && /harmonogram/.test(ct), 'co się NIE zmienia: lokalnie/bez telemetrii, brak wstrzyku bez kliknięcia, harmonogram nie prosi o zgody');
    click(win, confirm.querySelector('.btn-broad-cancel'));
    assertTrue(!doc.querySelector('.ion-broad-confirm') && doc.querySelector('.btn-broad-offer').style.display === '', '„Anuluj” zamyka potwierdzenie i przywraca przycisk');
    assertEqual(perm.log.requests.length, 0, 'anulowanie o nic nie prosi');

    // Odmowa w oknie Chrome.
    perm.setAnswer(false);
    click(win, doc.querySelector('.btn-broad-offer'));
    click(win, doc.querySelector('.btn-broad-allow'));
    assertEqual(perm.log.requests.length, 1, 'kliknięcie „Zezwól na wszystkie strony” prosi Chrome SYNCHRONICZNIE w geście (przed jakimkolwiek await)');
    assertDeepEqual(perm.log.requests[0], BROAD, '… dokładnie o wzorce z optional_host_permissions');
    await sleep(20);
    assertTrue(doc.querySelector('.ion-broad-status').textContent === T('baDenied'), 'odmowa: czytelny komunikat, nic się nie zmienia');
    assertTrue(!(await win.IonScrape.Permissions.hasBroadAccess()), 'odmowa: tryb nadal wyłączony');

    // Zgoda: po niej panel widzi adresy kart.
    perm.setAnswer(true);
    ctx.mock.api.tabs.get = async (id) => ({ id, url: 'https://nowa.test/produkty' });
    click(win, doc.querySelector('.btn-broad-allow'));
    assertEqual(perm.log.requests.length, 2, 'druga próba — znów prośba z gestu');
    await sleep(120);
    const banner = doc.getElementById('domain-banner');
    assertTrue(/nowa\.test/.test(banner.textContent) && !!doc.getElementById('btn-approve-domain'), 'po zgodzie panel sam przeładowuje kartę i od razu proponuje włączenie domeny');
    assertTrue(banner.textContent.includes(T('ppApproveBroadNote')), 'baner mówi, że kliknięcie włączy tylko tę domenę, bez okna Chrome');
    assertEqual(win.IonPopup.state.domainApproved, false, 'szeroka zgoda ≠ zatwierdzenie domeny (state.domainApproved = false)');
    assertEqual(files.length, 0, '(a) w trybie szerokim NIC nie jest wstrzykiwane na niezatwierdzonej domenie');
    assertEqual(win.IonPopup.els.listCard.style.display, 'none', 'kroki scrapowania ukryte do jawnego włączenia domeny');

    // Jawne włączenie domeny jednym kliknięciem.
    click(win, doc.getElementById('btn-approve-domain'));
    assertDeepEqual(perm.log.requests[2], ['https://nowa.test/*'], 'włączenie domeny to wciąż prośba z gestu (Chrome nie pokaże okna — zgoda objęta)');
    await sleep(80);
    const domains = ctx.mock.storage.local.ionscrape_domains || {};
    assertTrue(!!(domains['nowa.test'] && domains['nowa.test'].active), 'domena trafia na whitelistę jako jawnie zatwierdzona');
    assertEqual(win.IonPopup.state.domainApproved, true, 'teraz panel działa na tej domenie');
    assertTrue(files.length >= 1 && Array.isArray(files[0].frameIds) && files[0].frameIds[0] === 0 && !files[0].allFrames, '(a) wstrzyk dopiero po kliknięciu i w trybie szerokim z listą ramek (frameIds), nie allFrames', JSON.stringify(files[0]));

    // Tryb szeroki + karta bez adresu = strona wewnętrzna/nieobsługiwana.
    ctx.mock.api.tabs.get = async (id) => ({ id });
    await win.IonPopup.loadForTab(1);
    assertTrue(banner.textContent.includes(T('ppUnsupported')) && !banner.textContent.includes(T('ppNoUrlAccess')), 'w trybie szerokim karta bez adresu → „strona nieobsługiwana”, a nie „kliknij ikonę”');
    ctx.cleanup();
  }

  // ==================================================================
  suite('v0.1.48 — Permissions: isApproved, injectionTarget, filterFrames, removeBroad');
  {
    const browser = createFakeBrowser({ pages: {}, granted: ['https://ok.test/*'] });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const P = IS.Permissions;
    assertTrue(P.isBroadPattern('https://*/*') && P.isBroadPattern('*://*/*') && P.isBroadPattern('<all_urls>') && !P.isBroadPattern('https://*.ok.test/*') && !P.isBroadPattern('https://ok.test/*'), 'isBroadPattern: tylko host „*” / <all_urls>');
    assertTrue(P.patternCoversHost('*://*.ok.test/*', 'a.ok.test') && P.patternCoversHost('https://ok.test/*', 'ok.test') && !P.patternCoversHost('https://*/*', 'ok.test') && !P.patternCoversHost('https://ok.test/*', 'zle-ok.test'), 'patternCoversHost: dokładny host i *.domena, nigdy szeroki wzorzec');
    assertTrue((await P.isApproved('https://ok.test/*')) && !(await P.isApproved('https://obca.test/*')), 'bez trybu szerokiego isApproved ≡ contains');
    assertDeepEqual(await P.injectionTarget(10), { tabId: 10, allFrames: true }, 'bez trybu szerokiego wstrzyk jak dotąd (allFrames — Chrome sam pomija obce ramki)');
    for (const o of BROAD) browser.grant(o);
    assertTrue(await P.hasBroadAccess(), 'hasBroadAccess po przyznaniu szerokich wzorców');
    assertTrue(await P.contains(['https://obca.test/*']), 'kontrola atrapy: przy szerokiej zgodzie contains zwraca true dla KAŻDEJ domeny');
    assertTrue(!(await P.isApproved('https://obca.test/*')), 'isApproved: domena bez jawnego włączenia — NIE');
    assertTrue(await P.isApproved('https://ok.test/*'), 'isApproved: domena ze zgodą per domena — TAK');
    await IS.Storage.addDomain('sklep.test', 'https://sklep.test/*');
    assertTrue(await P.isApproved('https://sklep.test/*'), 'isApproved: domena włączona w panelu (aktywny wpis whitelisty) — TAK');
    await IS.Storage.deactivateDomain('sklep.test');
    assertTrue(!(await P.isApproved('https://sklep.test/*')), 'isApproved: wpis cofnięty — NIE');
    await IS.Storage.addDomain('sklep.test', 'https://sklep.test/*');

    // Ramki: główna + jawnie zatwierdzone; reklamy/obce iframe pominięte.
    const prev = browser.api.scripting.executeScript;
    browser.api.scripting.executeScript = async ({ func }) =>
      [
        { frameId: 0, url: 'https://sklep.test/lista' },
        { frameId: 3, url: 'https://reklamy.test/baner' },
        { frameId: 5, url: 'https://ok.test/widget' },
        { frameId: 8, url: 'about:blank' },
      ].map((f) => ({ frameId: f.frameId, result: func.name === 'frameUrlProbe' ? f.url : { url: f.url, isTop: f.frameId === 0 } }));
    assertDeepEqual(await P.injectionTarget(10), { tabId: 10, frameIds: [0, 5] }, '(a) tryb szeroki: wstrzyk tylko do ramki głównej i ramek z domen jawnie zatwierdzonych');
    const frames = await P.filterFrames([{ frameId: 0, url: 'https://sklep.test/lista' }, { frameId: 3, url: 'https://reklamy.test/baner' }, { frameId: 5, url: 'https://ok.test/widget' }]);
    assertDeepEqual(frames.map((f) => f.frameId), [0, 5], 'lista ramek w trybie szerokim bez obcych domen');
    browser.api.scripting.executeScript = prev;

    // Cofnięcie: tylko szerokie wzorce.
    const removed = [];
    const prevRemove = browser.api.permissions.remove;
    browser.api.permissions.remove = (p, cb) => {
      removed.push(...p.origins);
      return prevRemove(p, cb);
    };
    await P.removeBroad();
    assertTrue(removed.length > 0 && removed.every((o) => P.isBroadPattern(o)), 'removeBroad usuwa WYŁĄCZNIE szerokie wzorce', removed.join(', '));
    assertTrue(await P.contains(['https://ok.test/*']), 'zgoda per domena (ok.test) zostaje po cofnięciu trybu szerokiego');
    assertTrue(!(await P.hasBroadAccess()), 'tryb szeroki wyłączony');
    const lost = await P.reconcileDomains();
    assertDeepEqual(lost.map((d) => d.hostname), ['sklep.test'], 'reconcileDomains: domena włączona tylko w trybie szerokim traci dostęp (oznaczona jako cofnięta)');
    assertEqual((await IS.Storage.getDomains())['sklep.test'].active, false, '… i whitelist mówi prawdę');
    browser.api.permissions.remove = prevRemove;
    cleanup();
  }

  // ==================================================================
  suite('v0.1.48 (a) — brak proaktywnego wstrzyku w trybie szerokim (service worker)');
  {
    const browser = createFakeBrowser({
      pages: { 'https://ok.test/a': '<p>x</p>', 'https://obca.test/a': '<p>y</p>', 'https://druga.test/a': '<p>z</p>', 'https://jawna.test/a': '<p>j</p>' },
      granted: ['https://ok.test/*', ...BROAD],
    });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    await browser.openTab('https://obca.test/a');
    await browser.openTab('https://druga.test/a');
    await sleep(30);
    const filesTo = (host) => browser.stats.injectAttempts.filter((a) => a.kind === 'files' && a.url && a.url.includes(host));
    assertEqual(filesTo('obca.test').length + filesTo('druga.test').length, 0, '(a) strony bez jawnej zgody: ZERO prób wstrzyknięcia plików mimo szerokiej zgody');
    await browser.openTab('https://ok.test/a');
    await sleep(30);
    assertEqual(browser.stats.injections.filter((u) => u === 'https://ok.test/a').length, 1, 'domena zatwierdzona per domena: proaktywny wstrzyk działa jak dotąd');
    const att = filesTo('ok.test')[0];
    assertTrue(!!att && Array.isArray(att.target.frameIds) && !att.target.allFrames, '… z listą ramek (frameIds), a nie do wszystkich ramek strony', JSON.stringify(att && att.target));
    await IS.Storage.addDomain('jawna.test', 'https://jawna.test/*');
    await browser.openTab('https://jawna.test/a');
    await sleep(30);
    assertEqual(filesTo('jawna.test').length, 1, 'domena włączona w panelu (whitelist) w trybie szerokim: wstrzyk działa');

    // (c) szeroki wzorzec nie trafia na whitelistę.
    await browser.api.__permAdded({ origins: BROAD });
    const domains = await IS.Storage.getDomains();
    assertTrue(!Object.keys(domains).some((h) => h.includes('*')), '(c) permissions.onAdded z szerokim wzorcem nie dopisuje „*” do whitelisty', Object.keys(domains).join(', '));

    // (b) harmonogram na domenie bez jawnej zgody — zablokowany, bez kart i wstrzyku.
    const before = browser.stats.created.length;
    const res = await IS.TaskRunner.startTask({
      recipe: { id: 'r1', name: 'T', list: { itemSelector: 'p', selectorType: 'css' }, fields: [{ name: 'a', selector: 'p', selectorType: 'css', attribute: 'text' }], pagination: { enabled: false }, dedupe: { enabled: false, keyFields: [] }, detail: { enabled: false, fields: [] } },
      startUrl: 'https://obca.test/a',
      source: 'schedule',
    });
    const id = res.task && res.task.id;
    await waitFor(async () => {
      const t = await IS.Tasks.getTask(id);
      return t && IS.Tasks.isFinal(t);
    }, 4000);
    await IS.TaskRunner.idle();
    const task = await IS.Tasks.getTask(id);
    assertEqual(task && task.status, 'blocked', '(b) harmonogram w trybie szerokim na domenie bez jawnej zgody → „blocked”');
    assertEqual(browser.stats.created.length, before, '(b) … nie otwarto żadnej karty');
    assertEqual(filesTo('obca.test').length, 0, '(b) … i nic nie wstrzyknięto');

    // Cofnięcie trybu szerokiego (np. w chrome://extensions) → reconcile.
    for (const o of BROAD) browser.revoke(o);
    await browser.api.__permRemoved({ origins: BROAD });
    const after = await IS.Storage.getDomains();
    assertEqual(after['jawna.test'] && after['jawna.test'].active, false, 'po cofnięciu trybu szerokiego domena włączona tylko w nim → „cofnięta”');
    assertTrue(!after['ok.test'] || after['ok.test'].active !== false, 'domena z własną zgodą per domena nietknięta');
    assertTrue(await IS.Permissions.contains(['https://ok.test/*']), 'zgoda Chrome per domena (ok.test) zostaje');
    cleanup();
  }

  // ==================================================================
  suite('v0.1.48 W2/(c) — Ustawienia: status trybu, cofnięcie, whitelist bez „*”');
  {
    const now = Date.now();
    const ctx = await bootOptions({
      ionscrape_domains: {
        '*': { origin: 'https://*/*', grantedAt: now, active: true },
        'sklep.test': { origin: 'https://sklep.test/*', grantedAt: now, active: true },
        'tylko-szeroki.test': { origin: 'https://tylko-szeroki.test/*', grantedAt: now, active: true },
      },
    });
    const doc = ctx.doc;
    const T = ctx.window.IonScrape.t;
    const slot = doc.getElementById('broad-access-slot');
    assertTrue(!!slot && slot.textContent.includes(T('baStatusOff')), 'Ustawienia: „Dostęp do wszystkich stron: wyłączony” (domyślnie)');
    assertTrue(!!slot.querySelector('.btn-broad-offer') && !slot.querySelector('.btn-broad-revoke'), 'wyłączony: przycisk włączenia (z potwierdzeniem), bez cofania');
    const rows = [...doc.querySelectorAll('#domains-list .ion-domain-row')].map((r) => r.textContent);
    assertTrue(rows.length === 2 && !rows.some((r) => /^\s*\*/.test(r)), '(c) whitelist pokazuje tylko konkretne domeny — wpis „*” pominięty', rows.join(' | '));
    assertTrue(!doc.getElementById('domains-list').contains(slot), '(c) status trybu szerokiego jest osobnym blokiem, nie wierszem whitelisty');

    // Włączenie z Ustawień: też potwierdzenie przed prośbą.
    const perm = permState(['https://sklep.test/*']);
    Object.assign(ctx.window.chrome.permissions, perm.api);
    click(ctx.window, slot.querySelector('.btn-broad-offer'));
    assertEqual(perm.log.requests.length, 0, 'Ustawienia: pierwsze kliknięcie tylko pokazuje potwierdzenie');
    click(ctx.window, slot.querySelector('.btn-broad-allow'));
    assertDeepEqual(perm.log.requests[0], BROAD, 'Ustawienia: prośba o szerokie wzorce pada w geście „Zezwól…”');
    await sleep(60);
    assertTrue(slot.textContent.includes(T('baStatusOn')) && !!slot.querySelector('.btn-broad-revoke'), 'status „włączony” + przycisk cofnięcia');

    // Cofnięcie (dwuetapowe kliknięcie): tylko szerokie wzorce.
    const revoke = slot.querySelector('.btn-broad-revoke');
    click(ctx.window, revoke);
    assertEqual(perm.log.removes.length, 0, 'cofnięcie wymaga potwierdzenia (drugie kliknięcie)');
    click(ctx.window, revoke);
    await sleep(60);
    const removed = perm.log.removes.flat();
    assertTrue(removed.length && removed.every((o) => /:\/\/\*\//.test(o)), 'cofnięcie usuwa WYŁĄCZNIE szerokie wzorce — zgody per domena nietknięte', removed.join(', '));
    assertTrue(perm.granted.has('https://sklep.test/*'), 'zgoda per domena (sklep.test) zostaje');
    assertTrue(slot.textContent.includes(T('baStatusOff')), 'status wraca do „wyłączony”');
    assertTrue(/tylko-szeroki\.test/.test(slot.textContent), 'komunikat wymienia domeny, które były włączone tylko w trybie szerokim');
    const local = ctx.local.data.ionscrape_domains;
    assertTrue(local['sklep.test'].active === true && local['tylko-szeroki.test'].active === false, 'whitelist: sklep.test aktywna, tylko-szeroki.test cofnięta');
    ctx.cleanup();
  }

  // ==================================================================
  suite('v0.1.48 — manifest i wersja');
  {
    const m = readJson('manifest.json');
    const pkg = readJson('package.json');
    assertEqual(m.version, '0.1.48', 'manifest: wersja 0.1.48');
    assertEqual(pkg.version, '0.1.48', 'package.json: wersja 0.1.48');
    assertDeepEqual(m.permissions, ['storage', 'activeTab', 'scripting', 'downloads', 'sidePanel', 'alarms', 'contextMenus'], 'lista uprawnień bez zmian');
    assertDeepEqual(m.optional_host_permissions, BROAD, 'optional_host_permissions bez zmian (http/https)');
    check(!m.host_permissions && !m.content_scripts, 'brak stałych host_permissions i content_scripts');
    const code = ['shared/broadAccess.js', 'shared/permissions.js', 'popup/popup.js', 'background/background.js'].map((f) => fs.readFileSync(path.join(ROOT, f), 'utf8')).join('\n');
    check(!/\beval\s*\(|new Function/.test(code), 'nowy kod bez eval/new Function');
    check(!/permissions\.request\(\{\s*origins:\s*\[['"]https?:\/\/\*/.test(fs.readFileSync(path.join(ROOT, 'background/background.js'), 'utf8')), 'worker nigdy nie prosi o szeroką zgodę');
    for (const doc of ['README.md', 'README.en.md', 'PRIVACY.md', 'PRIVACY.en.md']) {
      const txt = fs.readFileSync(path.join(ROOT, doc), 'utf8');
      check(/0\.1\.48/.test(txt), `${doc}: wersja 0.1.48`);
      check(/(wszystkie strony|all sites)/i.test(txt) && /(domyślnie wyłączon|off by default)/i.test(txt), `${doc}: opisuje opcjonalny tryb „wszystkie strony” (domyślnie wyłączony)`);
    }
  }
};
