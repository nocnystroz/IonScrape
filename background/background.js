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
 *     domenach, gdy strona się przeładuje;
 * (4) synchronizacja whitelisty w chrome.storage.local z rzeczywistymi
 *     uprawnieniami Chrome (np. gdy użytkownik cofnie dostęp w
 *     chrome://extensions zamiast w Ustawieniach IonScrape).
 * Nigdy nie łączy się z żadnym serwerem.
 */
importScripts('../shared/messaging.js', '../shared/permissions.js', '../shared/storage.js');

const CONTENT_FILES = [
  'shared/messaging.js',
  'shared/storage.js',
  'content/selectorEngine.js',
  'content/overlay.js',
  'content/listDetector.js',
  'content/extractor.js',
  'content/paginator.js',
  'content/content.js',
];

const MSG = IonScrape.MSG;

async function injectIfApproved(tabId, url) {
  const origin = IonScrape.Permissions.originFromUrl(url);
  if (!origin) return false;
  const granted = await IonScrape.Permissions.contains([origin]);
  if (!granted) return false;
  try {
    await chrome.scripting.insertCSS({ target: { tabId }, files: ['content/contentStyles.css'] });
    await chrome.scripting.executeScript({ target: { tabId }, files: CONTENT_FILES });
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
  // świeży grant activeTab).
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
  if (changeInfo.status !== 'complete' || !tab.url) return;
  await injectIfApproved(tabId, tab.url);
  await recoverOrphanedJob(tabId);
  // Przeładowanie/nawigacja aktywnej karty: panel musi odświeżyć stan
  // (np. zmieniła się domena, więc i status zgody).
  if (tab.active) notifyPanelAboutTab(tabId);
});

// ---------------- Odzyskiwanie po przerwaniu przez nawigację ----------------
//
// Paginacja typu "klikaj Następna" zakłada, że klik zmienia DOM w miejscu
// (SPA/AJAX) — ale sporo stron implementuje "Następna" jako zwykły <a href>,
// który powoduje PRAWDZIWĄ nawigację/przeładowanie. To niszczy CAŁY kontekst
// JS content scriptu w trakcie zbierania danych: świeżo wstrzyknięty skrypt
// zaczyna z czystym stanem (currentJob=null), nie ma pojęcia o wcześniej
// trwającym jobie. Bez tej detekcji zapisany w storage status zostawałby
// "running" NA ZAWSZE — panel pokazywałby "Trwa scrapowanie..." w
// nieskończoność, a przycisk "Zatrzymaj" nie miałby czego zatrzymać (wysyłał
// STOP_EXTRACTION do świeżego skryptu, który i tak nic nie wykonuje).
//
// Po każdym przeładowaniu sprawdzamy: czy dla tej karty jest zapisany
// aktywny job? jeśli tak, i świeżo wstrzyknięty skrypt go NIE ZNA (fresh
// currentJob=null) — job jest osierocony. Finalizujemy go jako "stopped" i
// wysyłamy EXTRACTION_DONE, żeby panel (jeśli otwarty) naturalnie
// zareagował dokładnie tak, jakby content script sam zgłosił zakończenie —
// bez żadnej dodatkowej logiki po stronie panelu.
async function recoverOrphanedJob(tabId) {
  const jobId = await IonScrape.Storage.getActiveJobId(tabId);
  if (!jobId) return;
  const snapshot = await IonScrape.Storage.getJob(jobId);
  if (!snapshot || snapshot.status !== 'running') return;

  const stillAlive = await new Promise((resolve) => {
    chrome.tabs.sendMessage(tabId, { type: MSG.GET_ACTIVE_JOB }, (res) => {
      resolve(!chrome.runtime.lastError && !!(res && res.job && res.job.jobId === jobId));
    });
  });
  if (stillAlive) return;

  await IonScrape.Storage.saveJobSnapshot(jobId, { ...snapshot, status: 'stopped', interruptedByNavigation: true });
  await IonScrape.Storage.clearActiveJob(tabId);
  chrome.runtime.sendMessage(
    {
      type: MSG.EXTRACTION_DONE,
      jobId,
      rowCount: (snapshot.rows || []).length,
      status: 'stopped',
      interruptedByNavigation: true,
    },
    () => void chrome.runtime.lastError
  );
}

// ---------------- Synchronizacja whitelisty ----------------

// Gdy uprawnienia zmienią się spoza naszego UI (np. użytkownik cofnie dostęp
// w chrome://extensions -> Site access).
chrome.permissions.onAdded.addListener(async ({ origins }) => {
  if (!origins) return;
  for (const origin of origins) {
    const hostname = IonScrape.Permissions.hostnameFromOrigin(origin);
    const domains = await IonScrape.Storage.getDomains();
    if (!domains[hostname]) {
      await IonScrape.Storage.addDomain(hostname, origin);
    }
  }
});

chrome.permissions.onRemoved.addListener(async ({ origins }) => {
  if (!origins) return;
  for (const origin of origins) {
    const hostname = IonScrape.Permissions.hostnameFromOrigin(origin);
    await IonScrape.Storage.deactivateDomain(hostname);
  }
});
