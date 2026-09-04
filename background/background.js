/*
 * IonScrape — service worker (klasyczny, nie moduł — używa importScripts,
 * co upraszcza współdzielenie kodu z popupem/options przez ten sam wzorzec
 * "klasyczny skrypt dopisujący się do globalnego obiektu IonScrape").
 *
 * Rola: (1) proaktywne wstrzykiwanie content scriptu na już zatwierdzonych
 * domenach, gdy strona się przeładuje; (2) synchronizacja whitelisty
 * w chrome.storage.local z rzeczywistymi uprawnieniami Chrome (na wypadek
 * gdy użytkownik cofnie/doda dostęp spoza naszego UI, np. w chrome://extensions).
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

async function injectIfApproved(tabId, url) {
  const origin = IonScrape.Permissions.originFromUrl(url);
  if (!origin) return;
  const granted = await IonScrape.Permissions.contains([origin]);
  if (!granted) return;
  try {
    await chrome.scripting.insertCSS({ target: { tabId }, files: ['content/contentStyles.css'] });
    await chrome.scripting.executeScript({ target: { tabId }, files: CONTENT_FILES });
  } catch (err) {
    // Strony wewnętrzne (chrome://, Web Store, itp.) zawsze odrzucą wstrzyknięcie — to oczekiwane.
    console.debug('IonScrape: pominięto wstrzyknięcie content scriptu:', err.message);
  }
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === 'complete' && tab.url) {
    injectIfApproved(tabId, tab.url);
  }
});

// Synchronizacja whitelisty, gdy uprawnienia zmienią się spoza naszego UI
// (np. użytkownik cofnie dostęp w chrome://extensions -> Site access).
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
