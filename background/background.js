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
 * (2) menu kontekstowe na stronie (PPM na elemencie) jako skrót do
 *     wskazywania kontenera/pola/paginacji bez klikania w oknie narzędzia;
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
  const win = await chrome.windows.create({ url, type: 'popup', width: 480, height: 720 });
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

// ---------------- Menu kontekstowe (PPM na elemencie strony) ----------------

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'ionscrape-root', title: 'IonScrape', contexts: ['all'] });
    chrome.contextMenus.create({
      id: 'ionscrape-pick-container',
      parentId: 'ionscrape-root',
      title: 'Ustaw jako kontener listy',
      contexts: ['all'],
    });
    chrome.contextMenus.create({
      id: 'ionscrape-pick-field',
      parentId: 'ionscrape-root',
      title: 'Dodaj jako pole',
      contexts: ['all'],
    });
    chrome.contextMenus.create({
      id: 'ionscrape-pick-pagination',
      parentId: 'ionscrape-root',
      title: 'Ustaw jako przycisk „Następna”',
      contexts: ['all'],
    });
  });
});

const CONTEXT_KIND_BY_MENU_ID = {
  'ionscrape-pick-container': 'container',
  'ionscrape-pick-field': 'field',
  'ionscrape-pick-pagination': 'pagination',
};

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  const kind = CONTEXT_KIND_BY_MENU_ID[info.menuItemId];
  if (!kind || !tab || !tab.url) return;

  const origin = IonScrape.Permissions.originFromUrl(tab.url);
  if (!origin) return;
  const approved = await IonScrape.Permissions.contains([origin]);
  if (!approved) {
    // Brak zgody na domenę — otwórz/fokusuj okno narzędzia, żeby użytkownik
    // mógł kliknąć "Zezwól"; nie próbujemy nic wstrzykiwać bez zgody.
    openOrFocusToolWindow(tab.id);
    return;
  }

  await injectIfApproved(tab.id, tab.url);

  const draft = await IonScrape.Storage.getDraft(tab.id);
  const list = kind === 'field' && draft ? draft.list : null;

  const response = await new Promise((resolve) => {
    IonScrape.sendToTab(tab.id, { type: MSG.APPLY_CONTEXT_PICK, kind, list }, (res) => resolve(res));
  });
  if (!response || response.error) return;

  await IonScrape.Storage.setContextPick(tab.id, response);
  await openOrFocusToolWindow(tab.id);
});
