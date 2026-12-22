/*
 * IonScrape — wspólne stałe komunikatów między popup / content script / background.
 * Ładowany jako klasyczny (nie-modułowy) skrypt wszędzie: <script src> w HTML,
 * `files:[...]` w chrome.scripting.executeScript, oraz importScripts() w service workerze.
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};

  global.IonScrape.MSG = {
    PING: 'ionscrape/ping',
    START_PICK_CONTAINER: 'ionscrape/start-pick-container',
    START_PICK_FIELD: 'ionscrape/start-pick-field',
    START_PICK_PAGINATION: 'ionscrape/start-pick-pagination',
    STOP_PICK: 'ionscrape/stop-pick',
    CONTAINER_PICKED: 'ionscrape/container-picked',
    FIELD_PICKED: 'ionscrape/field-picked',
    PAGINATION_PICKED: 'ionscrape/pagination-picked',
    PREVIEW_REQUEST: 'ionscrape/preview-request',
    PREVIEW_RESULT: 'ionscrape/preview-result',
    RUN_EXTRACTION: 'ionscrape/run-extraction',
    EXTRACTION_PROGRESS: 'ionscrape/extraction-progress',
    EXTRACTION_DONE: 'ionscrape/extraction-done',
    STOP_EXTRACTION: 'ionscrape/stop-extraction',
    GET_ACTIVE_JOB: 'ionscrape/get-active-job',
    REMOVE_FIELD: 'ionscrape/remove-field',
    SET_TARGET_TAB: 'ionscrape/set-target-tab',
    COUNT_MATCHES: 'ionscrape/count-matches',
    VERIFY_FIELD: 'ionscrape/verify-field',
    SET_LIST_HIGHLIGHT: 'ionscrape/set-list-highlight',
    AUTO_DETECT_LISTS: 'ionscrape/auto-detect-lists',
    // Autopropozycja kolumn po wyborze listy (v0.1.47; panel -> content script)
    SUGGEST_FIELDS: 'ionscrape/suggest-fields',
    // Panel otwarty -> service worker gasi znacznik „zakończono” na ikonie (v0.1.47)
    RUN_BADGE_SEEN: 'ionscrape/run-badge-seen',
    // Zapis strony / wskazanego elementu jako Markdown (migawka HTML z
    // content scriptu; konwersja w panelu — patrz shared/htmlToMarkdown.js)
    PICK_ELEMENT_HTML: 'ionscrape/pick-element-html',
    GET_PAGE_HTML: 'ionscrape/get-page-html',
    // Zrzuty ekranu i druk (panel -> content script; patrz shared/screenshot.js,
    // content/screenshot.js, content/print.js)
    SHOT_PICK: 'ionscrape/shot-pick',
    SHOT_PREPARE: 'ionscrape/shot-prepare',
    SHOT_PRELOAD: 'ionscrape/shot-preload',
    SHOT_SCROLL: 'ionscrape/shot-scroll',
    SHOT_FINISH: 'ionscrape/shot-finish',
    FRAME_LOCATE: 'ionscrape/frame-locate',
    FRAME_ANNOUNCE: 'ionscrape/frame-announce',
    PRINT_RUN: 'ionscrape/print-run',
    // „Szybkie wyciąganie” i tryb tabeli (panel -> content script; patrz
    // content/quickExtract.js, popup/modules/quickStep.js)
    QUICK_EXTRACT: 'ionscrape/quick-extract',
    QUICK_TABLES: 'ionscrape/quick-tables',
    QUICK_TABLE_DATA: 'ionscrape/quick-table-data',
    QUICK_PICK: 'ionscrape/quick-pick',
    // Dane strukturalne i podsłuch JSON (v0.1.40; panel -> content script,
    // patrz content/structuredData.js, content/netCapture.js, shared/netHook.js)
    STRUCT_COLLECT: 'ionscrape/struct-collect',
    STRUCT_VERIFY: 'ionscrape/struct-verify',
    NET_ARM: 'ionscrape/net-arm',
    NET_DISARM: 'ionscrape/net-disarm',
    NET_STATUS: 'ionscrape/net-status',
    NET_LIST: 'ionscrape/net-list',
    NET_GET: 'ionscrape/net-get',
    NET_CLEAR: 'ionscrape/net-clear',
    // Endpoint JSON jako źródło przepisu (service worker/panel -> content script)
    ENDPOINT_PAGE: 'ionscrape/endpoint-page',
    ENDPOINT_PREVIEW: 'ionscrape/endpoint-preview',
    // service worker -> panel: akcja wybrana z menu kontekstowego (PPM)
    CAPTURE_ACTION: 'ionscrape/capture-action',
    // Silnik krokowy (sterowany przez service worker, patrz background/taskRunner.js)
    EXTRACT_PAGE: 'ionscrape/extract-page',
    PAGINATION_STEP: 'ionscrape/pagination-step',
    // Migawka diagnostyczna HTML (service worker -> content script, v0.1.39)
    DIAG_SNAPSHOT: 'ionscrape/diag-snapshot',
    // Alerty danych zmienione w Ustawieniach (odrzucenie) -> service worker odświeża badge
    ALERTS_CHANGED: 'ionscrape/alerts-changed',
    // Zadania w tle: panel/ustawienia -> service worker
    TASK_START: 'ionscrape/task-start',
    TASK_CONTROL: 'ionscrape/task-control',
    RECIPE_RUN_NOW: 'ionscrape/recipe-run-now',
    SCHEDULES_CHANGED: 'ionscrape/schedules-changed',
    // Ustawienia -> service worker: „Wyczyść wszystkie dane wtyczki” (v0.1.44)
    WIPE_ALL: 'ionscrape/wipe-all',
    // Partia „Wiele URL-i naraz” (panel -> service worker)
    BATCH_START: 'ionscrape/batch-start',
    BATCH_RETRY: 'ionscrape/batch-retry',
    // service worker -> panel/ustawienia (rozgłoszenie postępu)
    TASK_UPDATE: 'ionscrape/task-update',
    // Automatyzacja kliknięć (v0.1.42; content/automation.js,
    // background/automationRunner.js, popup/modules/automationStep.js)
    AUTO_STEP: 'ionscrape/auto-step', // SW/panel -> content: wykonaj JEDEN krok
    AUTO_COND: 'ionscrape/auto-cond', // SW -> content: oceń warunek if/pętli
    AUTO_HIGHLIGHT: 'ionscrape/auto-highlight', // panel -> content: podświetl selektor kroku
    AUTO_PICK: 'ionscrape/auto-pick', // panel -> content: wskaż element dla kroku
    AUTO_DOC: 'ionscrape/auto-doc', // SW -> content: identyfikator dokumentu + strażnik
    AUTO_REC_START: 'ionscrape/auto-rec-start', // panel -> SW, SW -> content
    AUTO_REC_STOP: 'ionscrape/auto-rec-stop',
    AUTO_REC_EVENT: 'ionscrape/auto-rec-event', // content -> SW: nagrany krok
    AUTO_REC_QUERY: 'ionscrape/auto-rec-query', // content -> SW: czy ta karta nagrywa?
    AUTO_REC_GET: 'ionscrape/auto-rec-get', // panel -> SW: stan sesji nagrywania
    AUTO_REC_UPDATE: 'ionscrape/auto-rec-update', // SW -> panel: zmiana sesji nagrywania
    // Baner „Stop” na stronie (v0.1.46; content/runBanner.js). Zatrzymanie
    // z banera używa ISTNIEJĄCYCH poleceń TASK_CONTROL / AUTO_REC_STOP.
    AUTO_BANNER: 'ionscrape/auto-banner', // SW -> content (ramka główna): stan banera zadania
    AUTO_BANNER_QUERY: 'ionscrape/auto-banner-query', // content -> SW: czy ta karta ma aktywną automatyzację?
    // „Warstwa nad stroną” (v0.1.43; content/pageLayer.js, popup/modules/layerStep.js).
    // Content script tylko CZYTA adnotacje/reguły z chrome.storage.local.
    LAYER_STATUS: 'ionscrape/layer-status', // panel -> content: stan nakładki i licznik ukrytych
    LAYER_REFRESH: 'ionscrape/layer-refresh', // panel -> content: przeładuj dane i zastosuj
    LAYER_PICK: 'ionscrape/layer-pick', // panel -> content: wskaż element/link (adnotacja lub reguła)
    LAYER_TEST_RULE: 'ionscrape/layer-test-rule', // panel -> content: ile elementów pasuje do reguły
    LAYER_REVEAL: 'ionscrape/layer-reveal', // panel -> content: chwilowo pokaż wszystko / przywróć
  };

  // Klucz chrome.storage.session z akcją z menu kontekstowego czekającą na
  // panel (background/captureMenu.js zapisuje, popup/modules/captureStep.js
  // wykonuje dokładnie raz i usuwa).
  global.IonScrape.CAPTURE_PENDING_KEY = 'ionscrape_capture_pending';

  // Wysyła wiadomość do content scriptu na danej karcie, ignorując
  // "Receiving end does not exist" — to normalne gdy popup jest zamykany
  // albo content script jeszcze się nie zainicjalizował.
  //
  // ZAWSZE adresujemy konkretną ramkę (domyślnie główną, frameId 0). Content
  // script wstrzykujemy z allFrames:true, więc wiadomość bez frameId trafiłaby
  // do WSZYSTKICH ramek, a odpowiedź przyszłaby z tej, która odpowie
  // pierwsza — czyli z losowej.
  global.IonScrape.sendToTab = function sendToTab(tabId, message, callback, frameId) {
    try {
      chrome.tabs.sendMessage(tabId, message, { frameId: frameId || 0 }, (response) => {
        if (chrome.runtime.lastError) {
          if (callback) callback(null, chrome.runtime.lastError);
          return;
        }
        if (callback) callback(response, null);
      });
    } catch (err) {
      if (callback) callback(null, err);
    }
  };
})(typeof window !== 'undefined' ? window : self);
