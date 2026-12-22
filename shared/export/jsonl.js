/*
 * IonScrape — eksport do JSONL / NDJSON (v0.1.47): jeden obiekt JSON na
 * linię, bez wcięć — format strumieniowy dla jq, BigQuery, pandas
 * (`read_json(lines=True)`) i loaderów LLM. Znaki nowej linii wewnątrz
 * wartości są escapowane przez JSON.stringify, więc linia = wiersz.
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};
  global.IonScrape.Export = global.IonScrape.Export || {};

  function rowsToJsonl(rows) {
    return (rows || []).map((row) => JSON.stringify(row == null ? {} : row)).join('\n') + ((rows || []).length ? '\n' : '');
  }

  function exportJsonl(rows, filenameBase) {
    const blob = new Blob([rowsToJsonl(rows)], { type: 'application/x-ndjson;charset=utf-8' });
    const name = global.IonScrape.Export.safeFilenamePart(filenameBase);
    global.IonScrape.Export.downloadBlob(blob, `${name}.jsonl`);
  }

  global.IonScrape.Export.rowsToJsonl = rowsToJsonl;
  global.IonScrape.Export.exportJsonl = exportJsonl;
})(typeof window !== 'undefined' ? window : self);
