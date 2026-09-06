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
  };

  // Wysyła wiadomość do content scriptu na danej karcie, ignorując
  // "Receiving end does not exist" — to normalne gdy popup jest zamykany
  // albo content script jeszcze się nie zainicjalizował.
  global.IonScrape.sendToTab = function sendToTab(tabId, message, callback) {
    try {
      chrome.tabs.sendMessage(tabId, message, (response) => {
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
