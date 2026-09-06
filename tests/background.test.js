/*
 * Testy background.js — w szczególności odzyskiwanie jobów "osieroconych"
 * przez prawdziwą nawigację strony w trakcie paginacji (patrz
 * recoverOrphanedJob). Ładuje REALNY plik service workera, symulując
 * `importScripts` (niedostępne poza kontekstem service workera) przez
 * ręczne wczytanie tych samych plików współdzielonych.
 */
const fs = require('fs');
const path = require('path');
const { suite, assertEqual, assertTrue, check } = require('./helpers');

const ROOT = path.join(__dirname, '..');

function loadBackground() {
  const listeners = {
    onClicked: null,
    onActivated: null,
    onUpdated: null,
    onPermAdded: null,
    onPermRemoved: null,
  };
  const sentRuntimeMessages = [];
  const sentTabMessages = [];
  const local = {};
  const session = {};

  // Odpowiedź chrome.tabs.sendMessage sterowana przez test — domyślnie "job
  // nadal żyje" (żeby recoverOrphanedJob nic nie robił, dopóki test tego
  // jawnie nie zmieni).
  const tabResponder = { current: () => ({ job: null }) };

  const chromeMock = {
    runtime: {
      lastError: null,
      sendMessage: (msg, cb) => {
        sentRuntimeMessages.push(msg);
        if (cb) cb();
      },
      onMessage: { addListener() {} },
    },
    action: { onClicked: { addListener: (fn) => { listeners.onClicked = fn; } } },
    sidePanel: { setPanelBehavior: async () => {}, open: async () => {} },
    tabs: {
      onActivated: { addListener: (fn) => { listeners.onActivated = fn; } },
      onUpdated: { addListener: (fn) => { listeners.onUpdated = fn; } },
      sendMessage: (tabId, msg, cb) => {
        sentTabMessages.push({ tabId, msg });
        cb(tabResponder.current());
      },
    },
    scripting: { insertCSS: async () => {}, executeScript: async () => {} },
    permissions: {
      contains: (perms, cb) => cb(true), // domena zawsze "zatwierdzona" w tym teście
      onAdded: { addListener: (fn) => { listeners.onPermAdded = fn; } },
      onRemoved: { addListener: (fn) => { listeners.onPermRemoved = fn; } },
    },
    storage: {
      local: {
        get: (keys, cb) => cb(local),
        set: (obj, cb) => { Object.assign(local, obj); cb && cb(); },
        remove: (keys, cb) => { for (const k of keys) delete local[k]; cb && cb(); },
      },
      session: {
        get: (keys, cb) => cb(session),
        set: (obj, cb) => { Object.assign(session, obj); cb && cb(); },
        remove: (keys, cb) => { for (const k of keys) delete session[k]; cb && cb(); },
      },
    },
  };

  // importScripts nie istnieje poza service workerem — symulujemy je,
  // wczytując te same pliki współdzielone ręcznie (ścieżki w background.js
  // są względne wobec katalogu background/, dokładnie jak w prawdziwym SW).
  globalThis.importScripts = (...paths) => {
    for (const rel of paths) {
      const abs = path.resolve(path.join(ROOT, 'background'), rel);
      new Function(fs.readFileSync(abs, 'utf8'))();
      if (globalThis.window?.IonScrape) globalThis.IonScrape = globalThis.window.IonScrape;
    }
  };

  // Service worker nie ma `window`, tylko `self` (== globalThis) — shared/storage.js
  // rozróżnia oba środowiska (`typeof window !== 'undefined' ? window : self`).
  const injected = ['chrome', 'self'];
  const saved = {};
  for (const name of injected) saved[name] = globalThis[name];
  globalThis.chrome = chromeMock;
  globalThis.self = globalThis;

  const code = fs.readFileSync(path.join(ROOT, 'background/background.js'), 'utf8');
  new Function(code)();

  const cleanup = () => {
    delete globalThis.importScripts;
    for (const name of injected) {
      if (saved[name] === undefined) delete globalThis[name];
      else globalThis[name] = saved[name];
    }
  };

  return { listeners, local, session, sentRuntimeMessages, sentTabMessages, tabResponder, cleanup };
}

module.exports = async function run() {
  suite('background.js — odzyskiwanie jobów osieroconych przez nawigację');

  {
    const bg = loadBackground();
    const TAB_ID = 7;
    const JOB_ID = 'job-123';

    // Zasiej: job "w toku" zapisany dokładnie tak, jak robi to content.js
    // (getJob/saveJobSnapshot -> storage.local; setActiveJob -> storage.session).
    bg.local['ionscrape_job_' + JOB_ID] = { status: 'running', pagesDone: 2, rows: [{ a: '1' }, { a: '2' }] };
    bg.session['ionscrape_active_job_' + TAB_ID] = JOB_ID;

    // Scenariusz A: świeżo wstrzyknięty skrypt ZNA ten job (np. zwykła
    // aktualizacja SPA, kontekst JS przetrwał) — recoverOrphanedJob nie
    // powinien niczego ruszać.
    bg.tabResponder.current = () => ({ job: { jobId: JOB_ID } });
    await bg.listeners.onUpdated(TAB_ID, { status: 'complete' }, { url: 'https://przyklad.test/lista?p=2', active: true });

    assertEqual(bg.local['ionscrape_job_' + JOB_ID].status, 'running', 'job wciąż "żywy" w skrypcie — status bez zmian');
    assertEqual(bg.session['ionscrape_active_job_' + TAB_ID], JOB_ID, 'aktywny job wciąż zarejestrowany');
    assertTrue(
      !bg.sentRuntimeMessages.some((m) => m.type === 'ionscrape/extraction-done'),
      'nie wysłano fałszywego EXTRACTION_DONE, gdy job faktycznie żyje'
    );

    // Scenariusz B: KOLEJNE przeładowanie (prawdziwa nawigacja) — świeżo
    // wstrzyknięty skrypt NIC nie wie o tym jobie (currentJob=null).
    bg.tabResponder.current = () => ({ job: null });
    await bg.listeners.onUpdated(TAB_ID, { status: 'complete' }, { url: 'https://przyklad.test/lista?p=3', active: true });

    const finalSnapshot = bg.local['ionscrape_job_' + JOB_ID];
    assertEqual(finalSnapshot.status, 'stopped', 'job osierocony przez nawigację jest finalizowany jako "stopped"');
    assertTrue(finalSnapshot.interruptedByNavigation === true, 'migawka jest oznaczona jako przerwana przez nawigację');
    assertEqual(finalSnapshot.rows.length, 2, 'wcześniej zebrane wiersze NIE giną przy finalizacji');
    assertEqual(bg.session['ionscrape_active_job_' + TAB_ID], undefined, 'rejestr aktywnego joba dla karty jest czyszczony');

    const doneMsg = bg.sentRuntimeMessages.find((m) => m.type === 'ionscrape/extraction-done');
    assertTrue(!!doneMsg, 'wysłano EXTRACTION_DONE, żeby otwarty panel naturalnie zareagował');
    assertEqual(doneMsg.jobId, JOB_ID, 'EXTRACTION_DONE niesie właściwe jobId');
    assertEqual(doneMsg.status, 'stopped', 'EXTRACTION_DONE niesie status "stopped"');
    assertEqual(doneMsg.interruptedByNavigation, true, 'EXTRACTION_DONE niesie flagę interruptedByNavigation');
    assertEqual(doneMsg.rowCount, 2, 'EXTRACTION_DONE niesie liczbę zebranych wierszy');

    bg.cleanup();
  }

  {
    // Brak jakiegokolwiek aktywnego joba dla karty — recoverOrphanedJob nie
    // powinien nic wysyłać ani dotykać storage.
    const bg = loadBackground();
    await bg.listeners.onUpdated(99, { status: 'complete' }, { url: 'https://przyklad.test/inna', active: true });
    assertTrue(
      !bg.sentRuntimeMessages.some((m) => m.type === 'ionscrape/extraction-done'),
      'bez aktywnego joba recoverOrphanedJob nic nie finalizuje (inne wiadomości, np. SET_TARGET_TAB, to osobna, poprawna ścieżka)'
    );
    bg.cleanup();
  }

  {
    // Job już zakończony ('done'/'stopped') — nie powinien być ponownie
    // "finalizowany" ani generować drugiego EXTRACTION_DONE.
    const bg = loadBackground();
    bg.local['ionscrape_job_x'] = { status: 'done', rows: [] };
    bg.session['ionscrape_active_job_5'] = 'x';
    await bg.listeners.onUpdated(5, { status: 'complete' }, { url: 'https://przyklad.test/x', active: true });
    assertTrue(
      !bg.sentRuntimeMessages.some((m) => m.type === 'ionscrape/extraction-done'),
      'job już zakończony (status inny niż "running") nie jest ponownie finalizowany'
    );
    assertEqual(bg.local['ionscrape_job_x'].status, 'done', 'status już zakończonego joba pozostaje bez zmian');
    bg.cleanup();
  }
};
