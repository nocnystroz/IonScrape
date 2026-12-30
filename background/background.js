/*
 * IonScrape — service worker (klasyczny, nie moduł — używa importScripts,
 * co upraszcza współdzielenie kodu z panelem/options przez ten sam wzorzec
 * "klasyczny skrypt dopisujący się do globalnego obiektu IonScrape").
 *
 * Rola:
 * (1) otwieranie panelu bocznego (Side Panel API) po kliknięciu ikony —
 *     panel jest ZADOKOWANY w oknie przeglądarki i nie zamyka się przy
 *     kliknięciu na stronie, co jest kluczowe dla trybu wskazywania
 *     elementów (anchorowany default_popup zamykał się przy utracie fokusu);
 * (2) informowanie panelu, która karta jest aktualnie aktywna, żeby podążał
 *     za nią przy przełączaniu kart i nawigacji;
 * (3) proaktywne wstrzykiwanie content scriptu na już zatwierdzonych
 *     domenach, gdy strona się przeładuje (od v0.1.48 tylko domeny
 *     zatwierdzone JAWNIE — także w opcjonalnym trybie „wszystkie strony”);
 * (4) synchronizacja whitelisty w chrome.storage.local z rzeczywistymi
 *     uprawnieniami Chrome (np. gdy użytkownik cofnie dostęp w
 *     chrome://extensions zamiast w Ustawieniach IonScrape);
 * (5) WYKONYWANIE ZADAŃ W TLE (background/taskRunner.js): paginacja także
 *     przez prawdziwą nawigację, dane z podstron, pauza/wznowienie/anulowanie,
 *     wznawianie po uśpieniu workera (chrome.alarms jako keepalive);
 * (5a) partie „Wiele URL-i naraz” (ten sam przepis na liście adresów;
 *      status per URL, zgody sprawdzane przed każdym URL-em);
 * (6) harmonogram zapisanych przepisów i "uruchom ponownie"
 *     (background/scheduler.js), zapis historii przebiegów;
 * (7) menu kontekstowe „Zrzut / Drukuj” (background/captureMenu.js) —
 *     tylko routing akcji do panelu; zrzut i druk wykonuje panel;
 * (8) walidacja wyniku i alerty danych (background/runValidation.js,
 *     shared/validation.js, shared/dataAlerts.js): badge na ikonie z liczbą
 *     aktywnych alertów — bez uprawnienia `notifications`;
 * (9) przepisy „endpoint JSON” (background/endpointRunner.js, v0.1.40):
 *     stronicowanie endpointu w tle — samo żądanie wykonuje content script
 *     na karcie strony tej samej domeny (sesja użytkownika), nigdy worker.
 * (11) automatyzacja kliknięć (background/automationRunner.js, v0.1.42):
 *      faza przed zbieraniem albo samodzielna, ten sam mechanizm kolejki,
 *      checkpointów i zgód; sesja nagrywania w chrome.storage.session.
 * (12) „Warstwa nad stroną” (v0.1.43): nakładka adnotacji i reguły
 *      ukrywania ładują się SAME przez istniejący proaktywny wstrzyk (3) —
 *      content script po wstrzyknięciu czyta adnotacje/reguły z
 *      chrome.storage.local i stosuje je (content/pageLayer.js). Bez
 *      nowych uprawnień, bez content_scripts w manifeście: na domenie bez
 *      zgody nic nie jest wstrzykiwane, więc i nakładki nie ma. Worker NIE
 *      ładuje modułu adnotacji (shared/annotations.js) — adnotacje nigdy
 *      nie trafiają do zadań, historii ani webhooka; klasyfikacja regułami
 *      (shared/classify.js) dopisuje kolumnę tylko do kopii wierszy webhooka.
 * (10) webhook (background/webhookRunner.js, v0.1.41): JEDYNE miejsce, w
 *      którym worker sam łączy się z serwerem — POST wyników na adres
 *      wpisany przez użytkownika, tylko przy włączonym trybie automatycznym
 *      i istniejącej zgodzie Chrome na ten origin (z tła nigdy o nią nie
 *      prosi). Poza tym worker nie łączy się z żadnym serwerem.
 */
importScripts(
  '../shared/messaging.js',
  '../shared/strings.js',
  '../shared/permissions.js',
  '../shared/storage.js',
  '../shared/urlPattern.js',
  '../shared/urlList.js',
  '../shared/frames.js',
  '../shared/schedule.js',
  '../shared/extractors.js',
  '../shared/fieldTypes.js',
  '../shared/computed.js',
  '../shared/imageDownload.js',
  '../shared/validation.js',
  '../shared/structuredData.js',
  '../shared/endpointSource.js',
  '../shared/webhook.js',
  '../shared/automation.js',
  '../shared/classify.js',
  '../shared/recipeSchema.js',
  '../shared/diff.js',
  '../shared/history.js',
  '../shared/tasks.js',
  '../shared/dataAlerts.js',
  '../shared/diagSnapshots.js',
  'runValidation.js',
  'endpointRunner.js',
  'webhookRunner.js',
  'automationRunner.js',
  'taskRunner.js',
  'scheduler.js',
  'captureMenu.js'
);

const MSG = IonScrape.MSG;
const CONTENT_FILES = IonScrape.TaskRunner.config.contentFiles;

// Proaktywny wstrzyk po zgodzie domeny — niesie też „Warstwę nad stroną”
// (adnotacje i reguły ukrywania stosują się same po załadowaniu strony).
// Bez zgody: żadnej próby wstrzyknięcia (test: tests/layerPanel.test.js).
//
// v0.1.48 — decyzja (a) przy opcjonalnym trybie „wszystkie strony”: zgoda
// szeroka sprawia, że chrome.permissions.contains zwraca true dla KAŻDEJ
// strony, więc samo contains() wstrzykiwałoby 29 plików do każdej ramki
// każdej ładowanej strony. Proaktywny wstrzyk zostaje WYŁĄCZNIE dla domen
// zatwierdzonych jawnie per domena (Permissions.isApproved), a ramki dostają
// skrypt tylko, gdy ich domena też jest jawnie zatwierdzona
// (Permissions.injectionTarget). Na pozostałych stronach nic nie jest
// wstrzykiwane, dopóki użytkownik nie włączy wtyczki na domenie w panelu.
async function injectIfApproved(tabId, url) {
  const origin = IonScrape.Permissions.originFromUrl(url);
  if (!origin) return false;
  const granted = await IonScrape.Permissions.isApproved(origin);
  if (!granted) return false;
  try {
    // Bez trybu szerokiego: allFrames — Chrome i tak wstrzyknie tylko do
    // ramek z zatwierdzonych domen. W trybie szerokim: lista frameIds.
    const target = await IonScrape.Permissions.injectionTarget(tabId);
    await chrome.scripting.insertCSS({ target, files: ['content/contentStyles.css'] });
    await chrome.scripting.executeScript({ target, files: CONTENT_FILES });
    return true;
  } catch (err) {
    // Strony wewnętrzne (chrome://, Web Store, itp.) zawsze odrzucą wstrzyknięcie — to oczekiwane.
    console.debug('IonScrape: pominięto wstrzyknięcie content scriptu:', err.message);
    return false;
  }
}

// ---------------- Panel boczny (zadokowane UI narzędzia) ----------------

// Panel otwieramy WŁASNYM handlerem kliknięcia ikony, a nie przez
// setPanelBehavior({openPanelOnActionClick:true}).
//
// Powód jest istotny: przy openPanelOnActionClick Chrome sam konsumuje
// kliknięcie i chrome.action.onClicked w ogóle nie wystrzeliwuje — a wraz
// z nim NIE dostajemy grantu `activeTab`. Bez niego `tab.url` jest ukryte
// dla stron, do których nie mamy jeszcze host permission, więc panel nie
// potrafiłby nawet ustalić, o zgodę na jaką domenę zapytać (objawiało się
// to komunikatem "ta strona nie obsługuje scrapowania" na zwykłych
// stronach). Własny handler zachowuje grant activeTab, a kliknięcie ikony
// jest wystarczającym gestem użytkownika dla chrome.sidePanel.open().
chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: false })
  .catch((err) => console.debug('IonScrape: nie udało się ustawić zachowania panelu:', err.message));

chrome.action.onClicked.addListener(async (tab) => {
  try {
    await chrome.sidePanel.open({ windowId: tab.windowId });
  } catch (err) {
    console.debug('IonScrape: nie udało się otworzyć panelu:', err.message);
    return;
  }
  // Panel mógł być już otwarty na innej karcie — powiedz mu, że celem jest
  // ta, na której użytkownik właśnie kliknął ikonę (i dla której dostaliśmy
  // świeży grant activeTab). To jest też ścieżka z banera „Kliknij ikonę
  // IonScrape” (v0.1.48): otwarty panel dostaje SET_TARGET_TAB i sam
  // przeładowuje widok karty (popup.js → loadForTab), tym razem z adresem.
  notifyPanelAboutTab(tab.id);
});

// Panel jest związany z OKNEM, nie z kartą — sam musi więc wiedzieć, którą
// kartę aktualnie obsługuje. Informujemy go przy każdej zmianie aktywnej
// karty i przy nawigacji w obrębie tej karty.
function notifyPanelAboutTab(tabId) {
  chrome.runtime.sendMessage({ type: MSG.SET_TARGET_TAB, tabId }, () => {
    // Panel może być zamknięty — "Receiving end does not exist" jest tu normalne.
    void chrome.runtime.lastError;
  });
}

chrome.tabs.onActivated.addListener(({ tabId }) => {
  notifyPanelAboutTab(tabId);
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  // Nagrywanie automatyzacji: nawigacja nagrywanej karty (sesja przeżywa przeładowanie).
  IonScrape.AutomationRunner.onTabUpdated(tabId, changeInfo, tab).catch(() => {});
  if (changeInfo.status !== 'complete' || !tab.url) return;
  await injectIfApproved(tabId, tab.url);
  // Przeładowanie/nawigacja aktywnej karty: panel musi odświeżyć stan
  // (np. zmieniła się domena, więc i status zgody).
  if (tab.active) notifyPanelAboutTab(tabId);
});

// Uwaga (historia): do v0.1.32 paginacja "klikaj Następna" działała w
// całości w content scripcie i ginęła przy prawdziwym przeładowaniu strony
// (tu był recoverOrphanedJob, który jedynie finalizował taki job jako
// "przerwany"). Od v0.1.33 zadania prowadzi taskRunner.js — stan jest w
// chrome.storage, a przeładowanie strony to po prostu kolejny krok.

// ---------------- Zadania w tle: polecenia z panelu / ustawień ----------------

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || !message.type) return false;
  const reply = (promise) => {
    promise
      .then((res) => {
        if (res && res.task) res = { ...res, task: IonScrape.Tasks.summarize(res.task) };
        sendResponse(res || {});
      })
      .catch((err) => sendResponse({ error: String((err && err.message) || err) }));
    return true;
  };
  switch (message.type) {
    case MSG.TASK_START:
      return reply(IonScrape.TaskRunner.startTask(message.spec));
    case MSG.BATCH_START:
      return reply(IonScrape.TaskRunner.startBatch(message.spec));
    case MSG.BATCH_RETRY:
      return reply(IonScrape.TaskRunner.retryBatch(message.taskId));
    case MSG.TASK_CONTROL:
      // Baner „Stop” na stronie (v0.1.46): content script może tylko anulować
      // zadanie własnej karty — walidacja nadawcy w automationRunner.js.
      if (IonScrape.AutomationRunner.fromPage(sender)) return reply(IonScrape.AutomationRunner.controlFromPage(message, sender));
      return reply(IonScrape.TaskRunner.control(message.taskId, message.action));
    case MSG.RECIPE_RUN_NOW:
      return reply(IonScrape.Scheduler.runRecipeNow(message.hostname, message.recipeId));
    case MSG.SCHEDULES_CHANGED:
      return reply(IonScrape.Scheduler.syncAll().then((alarms) => ({ alarms })));
    case MSG.ALERTS_CHANGED:
      return reply(IonScrape.DataAlerts.updateBadge().then((badge) => ({ badge })));
    // Panel otwarty (v0.1.47): znacznik „zakończono” na ikonie obejrzany.
    case MSG.RUN_BADGE_SEEN:
      return reply(
        IonScrape.DataAlerts.clearRunSignal()
          .then(() => IonScrape.DataAlerts.updateBadge())
          .then((badge) => ({ badge }))
      );
    case MSG.WIPE_ALL:
      return reply(wipeAllData());
    // Automatyzacja kliknięć (v0.1.42): sesja nagrywania (panel ↔ worker ↔ content script).
    case MSG.AUTO_REC_START:
    case MSG.AUTO_REC_STOP:
    case MSG.AUTO_REC_EVENT:
    case MSG.AUTO_REC_QUERY:
    case MSG.AUTO_REC_GET:
    case MSG.AUTO_BANNER_QUERY:
      return reply(IonScrape.AutomationRunner.handleMessage(message, sender));
    default:
      return false;
  }
});

// ---------------- „Wyczyść wszystkie dane wtyczki” (Ustawienia, v0.1.44) ----------------
// Kolejność ma znaczenie: najpierw zatrzymujemy zadania (inaczej dopisałyby
// swój stan końcowy PO wyczyszczeniu), potem alarmy harmonogramu, całe
// chrome.storage.local/session i na końcu zgody Chrome na domeny/webhooki
// (chrome.permissions.remove — bez nowych uprawnień). Odinstalowanie wtyczki
// usuwa to samo.
async function wipeAllData() {
  const report = { tasksStopped: 0, alarmsCleared: 0, originsRevoked: 0 };
  const T = IonScrape.Tasks;
  try {
    const active = (await T.listTasks()).filter((task) => T.isActive(task));
    for (const task of active) {
      try {
        await IonScrape.TaskRunner.control(task.id, 'cancel');
        report.tasksStopped++;
      } catch {
        /* zadanie mogło się właśnie zakończyć */
      }
    }
    for (let i = 0; i < 40; i++) {
      if (!(await T.listTasks()).some((task) => T.isActive(task))) break;
      await new Promise((r) => setTimeout(r, 100));
    }
  } catch {
    /* brak zadań / uszkodzony indeks — i tak czyścimy storage */
  }
  if (chrome.alarms) {
    for (const a of (await chrome.alarms.getAll()) || []) {
      await chrome.alarms.clear(a.name);
      report.alarmsCleared++;
    }
  }
  for (const area of [chrome.storage.local, chrome.storage.session]) {
    if (!area) continue;
    if (typeof area.clear === 'function') await area.clear();
    else {
      const all = await area.get(null);
      await area.remove(Object.keys(all || {}));
    }
  }
  if (chrome.permissions && chrome.permissions.getAll) {
    const granted = await new Promise((resolve) => chrome.permissions.getAll((p) => resolve(p || {})));
    const origins = granted.origins || [];
    if (origins.length) {
      const removed = await new Promise((resolve) => chrome.permissions.remove({ origins }, (ok) => resolve(!!ok)));
      if (removed) report.originsRevoked = origins.length;
    }
  }
  try {
    await IonScrape.DataAlerts.updateBadge();
  } catch {
    /* badge nieistotny */
  }
  return { ok: true, ...report };
}

// ---------------- Alarmy: keepalive zadań + harmonogram ----------------

if (chrome.alarms) {
  chrome.alarms.onAlarm.addListener(async (alarm) => {
    if (alarm.name === IonScrape.TaskRunner.config.keepaliveAlarm) {
      // Budzi uśpiony worker i wznawia zadania od ostatniego checkpointu.
      await IonScrape.TaskRunner.resumeAll();
      return;
    }
    await IonScrape.Scheduler.onAlarm(alarm.name);
  });
}

if (chrome.runtime.onStartup) {
  chrome.runtime.onStartup.addListener(() => {
    IonScrape.Scheduler.syncAll();
    // Badge nie przeżywa restartu przeglądarki — odtwarzamy go z alertów w storage.
    IonScrape.DataAlerts.updateBadge();
    // Menu kontekstowe Chrome zwykle pamięta między restartami, ale
    // ponowna (idempotentna) rejestracja nic nie kosztuje.
    IonScrape.CaptureMenu.registerMenus();
  });
}
if (chrome.runtime.onInstalled) {
  chrome.runtime.onInstalled.addListener(() => {
    IonScrape.Scheduler.syncAll();
    IonScrape.DataAlerts.updateBadge();
    IonScrape.CaptureMenu.registerMenus();
  });
}

// ---------------- Menu kontekstowe: zrzut i druk ----------------

// Zmiana języka w stopce: menu i podpis ikony od razu w nowym języku
// (listener w shared/strings.js podmienia napisy przed tym).
if (chrome.storage.onChanged) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes[IonScrape.UI_LANG_KEY]) return;
    IonScrape.CaptureMenu.registerMenus();
    if (chrome.action && chrome.action.setTitle) chrome.action.setTitle({ title: IonScrape.t('extActionTitle') });
  });
}

// Listener rejestrowany synchronicznie na najwyższym poziomie skryptu —
// dzięki temu Chrome dostarcza kliknięcie także uśpionemu workerowi MV3.
if (chrome.contextMenus && chrome.contextMenus.onClicked) {
  chrome.contextMenus.onClicked.addListener((info, tab) => {
    IonScrape.CaptureMenu.handleClick(info, tab);
  });
}

// Każde (ponowne) uruchomienie workera: dokończ to, co zostało przerwane.
IonScrape.TaskRunner.resumeAll();
// Badge (alerty danych) odtwarzany z chrome.storage przy każdym starcie workera.
IonScrape.DataAlerts.updateBadge();

// ---------------- Synchronizacja whitelisty ----------------

// Gdy uprawnienia zmienią się spoza naszego UI (np. użytkownik cofnie dostęp
// w chrome://extensions -> Site access).
chrome.permissions.onAdded.addListener(async ({ origins }) => {
  if (!origins) return;
  for (const origin of origins) {
    // Decyzja (c), v0.1.48: szeroki wzorzec („wszystkie strony”) NIE jest
    // domeną — nie trafia na whitelistę (wpis „*” zalałby/zepsułby widok
    // „Zatwierdzone domeny”); Ustawienia pokazują go osobno.
    if (IonScrape.Permissions.isBroadPattern(origin)) continue;
    const hostname = IonScrape.Permissions.hostnameFromOrigin(origin);
    const domains = await IonScrape.Storage.getDomains();
    if (!domains[hostname]) {
      await IonScrape.Storage.addDomain(hostname, origin);
    }
  }
});

chrome.permissions.onRemoved.addListener(async ({ origins }) => {
  if (!origins) return;
  const stopped = [];
  let broadRemoved = false;
  for (const origin of origins) {
    if (IonScrape.Permissions.isBroadPattern(origin)) {
      broadRemoved = true;
      continue;
    }
    const hostname = IonScrape.Permissions.hostnameFromOrigin(origin);
    await IonScrape.Storage.deactivateDomain(hostname);
    stopped.push(origin);
  }
  // Cofnięto tryb „wszystkie strony” (w Ustawieniach albo w
  // chrome://extensions): zgody per domena zostają, ale domeny włączone
  // TYLKO w tym trybie tracą dostęp — whitelist i trwające zadania muszą to
  // odzwierciedlić.
  if (broadRemoved) {
    for (const { origin } of await IonScrape.Permissions.reconcileDomains()) stopped.push(origin);
  }
  // Trwające zadania na tej domenie zatrzymują się z jasnym komunikatem.
  await IonScrape.TaskRunner.onPermissionsRemoved(stopped);
});
