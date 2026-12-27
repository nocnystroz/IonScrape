/*
 * IonScrape — wspólny mechanizm zapisu pliku na dysk, w 100% lokalnie.
 * Musi być wywoływany z kontekstu strony rozszerzenia (popup/options),
 * bo potrzebuje Blob/URL.createObjectURL.
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};
  global.IonScrape.Export = global.IonScrape.Export || {};

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    chrome.downloads.download({ url, filename, saveAs: false }, (downloadId) => {
      // Panel podpina tu pasek oceny (popup/modules/ratingBar.js).
      const ok = downloadId !== undefined && !(chrome.runtime && chrome.runtime.lastError);
      if (global.IonScrape.Export.onResult) global.IonScrape.Export.onResult(ok);
      // Zwalniamy URL dopiero po chwili, żeby przeglądarka zdążyła
      // odczytać dane — natychmiastowy revoke potrafi urwać pobieranie.
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    });
  }

  global.IonScrape.Export.downloadBlob = downloadBlob;

  function safeFilenamePart(name) {
    return String(name || 'ionscrape')
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'ionscrape';
  }
  global.IonScrape.Export.safeFilenamePart = safeFilenamePart;
})(window);
