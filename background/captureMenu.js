/*
 * IonScrape — menu kontekstowe (PPM) „Zrzut / Drukuj”: rejestracja i
 * routing kliknięć w service workerze.
 *
 * Uprawnienie: wyłącznie `contextMenus`. Menu NIE daje dostępu do żadnej
 * strony; kliknięcie w pozycję menu to gest użytkownika, który:
 *  - daje jednorazowy grant `activeTab` dla tej karty (potrzebny
 *    chrome.tabs.captureVisibleTab),
 *  - pozwala otworzyć panel boczny (chrome.sidePanel.open, Chrome 116+).
 * Samo sklejanie zrzutu i druk wykonuje PANEL (ma <canvas> i pobieranie
 * plików) — worker tylko przekazuje akcję. Dostęp do strony i ramek nadal
 * wymaga zgody na domenę; bez niej panel pokazuje komunikat z „Zezwól”.
 *
 * Odporność na uśpienie workera MV3:
 *  - menu tworzymy w onInstalled (i onStartup) przez removeAll() → create(),
 *    więc ponowna rejestracja nigdy nie dubluje pozycji ani nie rzuca
 *    „duplicate id”;
 *  - listener onClicked jest rejestrowany SYNCHRONICZNIE przy starcie
 *    skryptu — Chrome budzi uśpiony worker i dostarcza mu zdarzenie;
 *  - akcja ma unikalne id i trafia do chrome.storage.session (panel mógł
 *    być zamknięty i dopiero się otwiera) ORAZ jest rozgłaszana do już
 *    otwartego panelu; panel wykonuje każde id dokładnie raz.
 */
(function (global) {
  const IS = global.IonScrape;
  const t = (k) => (IS.t ? IS.t(k) : k);

  const PENDING_KEY = IS.CAPTURE_PENDING_KEY || 'ionscrape_capture_pending';
  const ACTION_TTL_MS = 60000;

  const MENU = [
    { id: 'ionscrape-shot-page', kind: 'shot-page', titleKey: 'menuShotPage' },
    { id: 'ionscrape-shot-element', kind: 'shot-element', titleKey: 'menuShotElement' },
    { id: 'ionscrape-print-page', kind: 'print-page', titleKey: 'menuPrintPage' },
    { id: 'ionscrape-print-element', kind: 'print-element', titleKey: 'menuPrintElement' },
  ];
  // Wszystkie konteksty na zwykłej stronie (bez „action” — to menu ikony).
  const CONTEXTS = ['page', 'frame', 'selection', 'link', 'editable', 'image', 'video', 'audio'];
  const DOCUMENT_PATTERNS = ['http://*/*', 'https://*/*'];

  function cm() {
    return global.chrome && chrome.contextMenus;
  }

  // Idempotentna rejestracja: najpierw usuń wszystko, potem utwórz.
  function registerMenus() {
    const api = cm();
    if (!api) return Promise.resolve(false);
    // Tytuły menu w wybranym języku — najpierw odczytaj wybór.
    return Promise.resolve(IS.uiReady).then(() => new Promise((resolve) => {
      api.removeAll(() => {
        void chrome.runtime.lastError;
        for (const item of MENU) {
          api.create(
            { id: item.id, title: t(item.titleKey), contexts: CONTEXTS, documentUrlPatterns: DOCUMENT_PATTERNS },
            () => void chrome.runtime.lastError
          );
        }
        resolve(true);
      });
    }));
  }

  // Kliknięcie w pozycję menu → opis akcji dla panelu (albo null).
  // info.frameId (Chrome 51+) mówi, w której ramce kliknięto — 0 = główna.
  function routeClick(info, tab) {
    const item = MENU.find((m) => m.id === (info && info.menuItemId));
    if (!item || !tab || typeof tab.id !== 'number') return null;
    const frameId = typeof info.frameId === 'number' ? info.frameId : 0;
    return {
      id: `${item.kind}:${tab.id}:${frameId}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
      kind: item.kind,
      tabId: tab.id,
      windowId: tab.windowId,
      frameId,
      frameUrl: frameId ? info.frameUrl || null : null,
      pageUrl: info.pageUrl || tab.url || null,
      at: Date.now(),
    };
  }

  async function handleClick(info, tab) {
    const action = routeClick(info, tab);
    if (!action) return null;
    // sidePanel.open MUSI paść od razu w obsłudze gestu (przed jakimkolwiek
    // await), inaczej Chrome uzna, że gest już wygasł.
    let opened = null;
    try {
      opened = chrome.sidePanel && chrome.sidePanel.open ? chrome.sidePanel.open({ windowId: tab.windowId }) : null;
    } catch (err) {
      console.debug('IonScrape: nie udało się otworzyć panelu z menu:', err && err.message);
    }
    if (chrome.storage && chrome.storage.session) {
      await chrome.storage.session.set({ [PENDING_KEY]: action });
    }
    if (opened && opened.catch) opened.catch((err) => console.debug('IonScrape: panel:', err && err.message));
    // Już otwarty panel dostaje akcję od razu (zamknięty odczyta ją ze storage).
    chrome.runtime.sendMessage({ type: IS.MSG.CAPTURE_ACTION, action }, () => void chrome.runtime.lastError);
    return action;
  }

  IS.CaptureMenu = { MENU, CONTEXTS, PENDING_KEY, ACTION_TTL_MS, registerMenus, routeClick, handleClick };
})(typeof window !== 'undefined' ? window : self);
