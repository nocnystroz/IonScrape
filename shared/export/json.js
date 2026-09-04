/* IonScrape — eksport do JSON. */
(function (global) {
  global.IonScrape = global.IonScrape || {};
  global.IonScrape.Export = global.IonScrape.Export || {};

  function exportJson(rows, filenameBase) {
    const json = JSON.stringify(rows, null, 2);
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const name = global.IonScrape.Export.safeFilenamePart(filenameBase);
    global.IonScrape.Export.downloadBlob(blob, `${name}.json`);
  }

  global.IonScrape.Export.exportJson = exportJson;
})(window);
