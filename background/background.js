/*
 * IonScrape — service worker (klasyczny, nie moduł — używa importScripts,
 * co upraszcza współdzielenie kodu z popupem/options przez ten sam wzorzec
 * "klasyczny skrypt dopisujący się do globalnego obiektu IonScrape").
 *
 * Rola:
 * (1) otwieranie/fokusowanie trwałego okna narzędzia po kliknięciu ikony —
 *     UI NIE jest już anchorowanym default_popup (Chrome zamyka go przy
 *     utracie fokusu, co zrywało tryb zaznaczania elementów w trakcie
 *     klikania na stronie) — jest osobnym oknem, znika dopiero gdy
 *     użytkownik sam je zamknie;
 * (2) proaktywne wstrzykiwanie content scriptu na już zatwierdzonych
 *     domenach, gdy strona się przeładuje;
 * (3) synchronizacja whitelisty w chrome.storage.local z rzeczywistymi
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

const TOOL_WINDOW_ID_KEY = 'ionscrape_tool_window_id';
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

// ---------------- Okno narzędzia (zastępuje default_popup) ----------------

async function getStoredToolWindowId() {
  return new Promise((resolve) => {
    chrome.storage.session.get([TOOL_WINDOW_ID_KEY], (res) => resolve(res[TOOL_WINDOW_ID_KEY] || null));
  });
}

async function setStoredToolWindowId(id) {
  if (id === null) {
    await chrome.storage.session.remove([TOOL_WINDOW_ID_KEY]);
  } else {
    await chrome.storage.session.set({ [TOOL_WINDOW_ID_KEY]: id });
  }
}

const TOOL_WINDOW_WIDTH = 480;
const TOOL_WINDOW_HEIGHT = 720;
// Odstęp od góry okna przeglądarki, żeby okno narzędzia (z własnym przyciskiem
// zamknięcia w prawym górnym rogu) nie nakładało się na przyciski
// zamknij/minimalizuj/maksymalizuj przeglądarki, tuż pod paskiem
// tytułu/zakładek.
const TOOL_WINDOW_TOP_OFFSET = 90;

// Liczy pozycję przypinającą okno narzędzia do PRAWEJ krawędzi okna
// przeglądarki, w którym jest karta docelowa — tak żeby nie zasłaniało
// treści strony (większość witryn jest wyrównana do lewej). Przy błędzie
// (np. nietypowy typ okna) zwraca null i Chrome samo dobierze pozycję.
async function computeRightAlignedPosition(targetTabId) {
  try {
    const tab = await chrome.tabs.get(targetTabId);
    const win = await chrome.windows.get(tab.windowId);
    if (win.left == null || win.top == null || win.width == null) return null;
    const left = Math.max(0, win.left + win.width - TOOL_WINDOW_WIDTH);
    const top = Math.max(0, win.top + TOOL_WINDOW_TOP_OFFSET);
    return { left, top };
  } catch {
    return null;
  }
}

// Zwraca {windowId, tabId} okna narzędzia dla danej karty docelowej —
// tworzy nowe okno albo fokusuje/aktualizuje istniejące.
async function openOrFocusToolWindow(targetTabId) {
  const existingId = await getStoredToolWindowId();
  if (existingId) {
    try {
      const win = await chrome.windows.get(existingId, { populate: true });
      await chrome.windows.update(existingId, { focused: true });
      const toolTab = win.tabs && win.tabs[0];
      if (toolTab) {
        IonScrape.sendToTab(toolTab.id, { type: MSG.SET_TARGET_TAB, tabId: targetTabId });
        return { windowId: existingId, tabId: toolTab.id };
      }
    } catch {
      // Okno zostało zamknięte spoza naszej kontroli — utworzymy nowe poniżej.
      await setStoredToolWindowId(null);
    }
  }

  const url = chrome.runtime.getURL(`popup/popup.html?tabId=${targetTabId}`);
  const position = await computeRightAlignedPosition(targetTabId);
  const win = await chrome.windows.create({
    url,
    type: 'popup',
    width: TOOL_WINDOW_WIDTH,
    height: TOOL_WINDOW_HEIGHT,
    ...(position || {}),
  });
  await setStoredToolWindowId(win.id);
  const toolTab = win.tabs && win.tabs[0];
  return { windowId: win.id, tabId: toolTab ? toolTab.id : null };
}

chrome.windows.onRemoved.addListener(async (closedId) => {
  const stored = await getStoredToolWindowId();
  if (stored === closedId) await setStoredToolWindowId(null);
});

chrome.action.onClicked.addListener((tab) => {
  openOrFocusToolWindow(tab.id);
});
