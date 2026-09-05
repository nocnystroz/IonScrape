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

// Kliknięcie ikony ma otwierać panel boczny. Ustawiamy to raz przy starcie
// service workera — Chrome sam otworzy panel, bez pośrednictwa naszego kodu
// (dzięki temu nie tracimy wymaganego "user gesture").
chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch((err) => console.debug('IonScrape: nie udało się ustawić zachowania panelu:', err.message));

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
  // Przeładowanie/nawigacja aktywnej karty: panel musi odświeżyć stan
  // (np. zmieniła się domena, więc i status zgody).
  if (tab.active) notifyPanelAboutTab(tabId);
});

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
