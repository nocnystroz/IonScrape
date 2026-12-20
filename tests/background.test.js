/*
 * Testy background.js jako całości (wiring service workera): ładuje REALNY
 * plik z symulowanym importScripts na fałszywej przeglądarce
 * (tests/fakeBrowser.js). Logikę zadań testuje tests/taskRunner.test.js.
 *
 * Historia: do v0.1.32 był tu test recoverOrphanedJob (finalizowanie joba
 * "osieroconego" przez przeładowanie strony). Od v0.1.33 przeładowanie to
 * zwykły krok zadania w tle — odpowiednik tej regresji ("paginacja nie wisi
 * w nieskończoność na Trwa scrapowanie…" + "przeładowanie nie gubi danych")
 * sprawdza taskRunner.test.js („Klikaj Następna”, gdy klik przeładowuje stronę).
 */
const { suite, assertEqual, assertTrue } = require('./helpers');
const { createFakeBrowser, loadServiceWorker, FAST_CONFIG } = require('./fakeBrowser');

module.exports = async function run() {
  suite('background.js — start service workera i proaktywne wstrzykiwanie');

  {
    const browser = createFakeBrowser({ pages: { 'https://ok.test/a': '<p>x</p>', 'https://obca.test/a': '<p>y</p>' }, granted: ['https://ok.test/*'] });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    assertTrue(!!IS.TaskRunner && !!IS.Scheduler && !!IS.History && !!IS.Tasks, 'importScripts ładuje runner, harmonogram, historię i kolejkę');
    await browser.openTab('https://ok.test/a');
    await new Promise((r) => setTimeout(r, 30));
    assertEqual(browser.stats.injections.filter((u) => u === 'https://ok.test/a').length, 1, 'po załadowaniu zatwierdzonej domeny content script jest wstrzykiwany');
    await browser.openTab('https://obca.test/a');
    await new Promise((r) => setTimeout(r, 30));
    assertEqual(browser.stats.injections.filter((u) => u.startsWith('https://obca.test')).length, 0, 'na niezatwierdzonej domenie NIC nie jest wstrzykiwane');
    cleanup();
  }

  suite('background.js — synchronizacja whitelisty i polecenia z panelu');

  {
    const browser = createFakeBrowser({ pages: {}, granted: ['https://ok.test/*'] });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    await IS.Storage.addDomain('ok.test', 'https://ok.test/*');
    browser.revoke('https://ok.test/*');
    await browser.api.__permRemoved({ origins: ['https://ok.test/*'] });
    const domains = await IS.Storage.getDomains();
    assertEqual(domains['ok.test'].active, false, 'cofnięcie zgody poza UI dezaktywuje domenę na whiteliście');

    const res = await browser.sendToBackground({ type: IS.MSG.TASK_START, spec: { recipe: { list: null, fields: [] }, startUrl: 'https://ok.test/' } });
    assertTrue(res && /listy albo pól/.test(res.error), 'TASK_START z niekompletnym przepisem zwraca czytelny błąd');
    const ctl = await browser.sendToBackground({ type: IS.MSG.TASK_CONTROL, taskId: 'nie-ma', action: 'pause' });
    assertTrue(ctl && ctl.error, 'TASK_CONTROL dla nieistniejącego zadania zwraca błąd');
    const unknown = await browser.sendToBackground({ type: 'ionscrape/cos-innego' });
    assertEqual(unknown, undefined, 'nieznane wiadomości nie są obsługiwane przez worker');
    cleanup();
  }

  suite('background.js — menu kontekstowe „Zrzut / Drukuj” (rejestracja i routing)');

  {
    const browser = createFakeBrowser({ pages: {}, granted: [] });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    assertEqual(browser.menus.items.size, 0, 'samo uruchomienie workera nie tworzy menu (rejestracja w onInstalled)');
    assertEqual(browser.menus.clickListeners.length, 1, 'listener onClicked jest rejestrowany synchronicznie przy starcie (działa po uśpieniu workera)');

    await browser.fireInstalled();
    const ids = [...browser.menus.items.keys()];
    assertEqual(
      ids.join(','),
      'ionscrape-shot-page,ionscrape-shot-element,ionscrape-print-page,ionscrape-print-element',
      'onInstalled rejestruje 4 pozycje menu'
    );
    const titles = [...browser.menus.items.values()].map((m) => m.title);
    assertEqual(
      titles.join(' | '),
      'Zrzut całej strony | Zrzut tego elementu/ramki | Drukuj całą stronę | Drukuj ten element/ramkę',
      'tytuły pozycji menu (z shared/strings.js)'
    );
    const shotEl = browser.menus.items.get('ionscrape-shot-element');
    assertTrue(shotEl.contexts.includes('frame') && shotEl.contexts.includes('page'), 'menu dostępne na stronie i wewnątrz ramki (kontekst „frame”)');
    assertEqual(JSON.stringify(shotEl.documentUrlPatterns), JSON.stringify(['http://*/*', 'https://*/*']), 'menu tylko na stronach http(s) — bez żadnego uprawnienia do hosta');

    // Ponowna rejestracja (aktualizacja wtyczki / start przeglądarki) — idempotentna.
    await browser.fireInstalled();
    await browser.fireStartup();
    assertEqual(browser.menus.items.size, 4, 'ponowna rejestracja nie dubluje pozycji');
    const creates = browser.menus.log.filter((e) => e[0] === 'create').length;
    const removes = browser.menus.log.filter((e) => e[0] === 'removeAll').length;
    assertTrue(removes === 3 && creates === 12, 'każda rejestracja zaczyna od removeAll() (brak błędu „duplicate id”)');

    // Routing: kliknięcie w ramce → akcja z info.frameId, panel otwarty, akcja w storage.session.
    const tab = { id: 42, windowId: 7, url: 'https://strona.test/a' };
    await browser.clickMenu({ menuItemId: 'ionscrape-shot-element', frameId: 5, frameUrl: 'https://obca-ramka.test/embed', pageUrl: 'https://strona.test/a' }, tab);
    assertEqual(browser.sidePanelOpens.length, 1, 'kliknięcie w menu otwiera panel boczny (gest użytkownika)');
    assertEqual(browser.sidePanelOpens[0].windowId, 7, 'panel otwierany w oknie karty');
    const pending = browser.session.data[IS.CAPTURE_PENDING_KEY];
    assertTrue(pending && pending.kind === 'shot-element', 'akcja zapisana w chrome.storage.session (panel mógł być zamknięty)');
    assertEqual(pending.frameId, 5, 'akcja niesie info.frameId ramki, w której kliknięto');
    assertEqual(pending.frameUrl, 'https://obca-ramka.test/embed', 'akcja niesie adres ramki (frameUrl)');
    assertEqual(pending.tabId, 42, 'akcja dotyczy karty, na której kliknięto');
    const broadcast = browser.runtimeMessages.filter((m) => m.type === IS.MSG.CAPTURE_ACTION);
    assertTrue(broadcast.length === 1 && broadcast[0].action.id === pending.id, 'otwarty panel dostaje tę samą akcję (to samo id — panel wykona ją raz)');

    const routes = {
      'ionscrape-shot-page': 'shot-page',
      'ionscrape-print-page': 'print-page',
      'ionscrape-print-element': 'print-element',
    };
    for (const [menuItemId, kind] of Object.entries(routes)) {
      const a = IS.CaptureMenu.routeClick({ menuItemId }, tab);
      assertTrue(a && a.kind === kind && a.frameId === 0 && a.frameUrl === null, `routing: ${menuItemId} → ${kind} (ramka główna)`);
    }
    assertEqual(IS.CaptureMenu.routeClick({ menuItemId: 'cos-obcego' }, tab), null, 'nieznana pozycja menu jest ignorowana');
    const a1 = IS.CaptureMenu.routeClick({ menuItemId: 'ionscrape-shot-page' }, tab);
    const a2 = IS.CaptureMenu.routeClick({ menuItemId: 'ionscrape-shot-page' }, tab);
    assertTrue(a1.id !== a2.id, 'każde kliknięcie ma unikalne id akcji');
    cleanup();

    // „Uśpienie” i ponowny start workera: listener znów jest na miejscu,
    // a menu (utrwalone przez Chrome) nie jest tworzone drugi raz.
    const again = loadServiceWorker(browser, FAST_CONFIG);
    assertEqual(browser.menus.clickListeners.length, 1, 'nowa instancja workera ma dokładnie jeden listener onClicked');
    await browser.clickMenu({ menuItemId: 'ionscrape-print-page', frameId: 0, pageUrl: tab.url }, tab);
    assertEqual(browser.session.data[again.IS.CAPTURE_PENDING_KEY].kind, 'print-page', 'kliknięcie po „przebudzeniu” workera jest obsłużone');
    again.cleanup();
  }
};
