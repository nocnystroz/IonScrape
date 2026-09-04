/* IonScrape — eksport do CSV (RFC 4180 + BOM dla poprawnego UTF-8 w Excelu). */
(function (global) {
  global.IonScrape = global.IonScrape || {};
  global.IonScrape.Export = global.IonScrape.Export || {};

  function escapeCsvCell(value) {
    const s = value === null || value === undefined ? '' : String(value);
    if (/[",\n\r]/.test(s)) {
      return '"' + s.replace(/"/g, '""') + '"';
    }
    return s;
  }

  function rowsToCsv(rows, columns) {
    const cols = columns && columns.length ? columns : Object.keys(rows[0] || {});
    const lines = [cols.map(escapeCsvCell).join(',')];
    for (const row of rows) {
      lines.push(cols.map((c) => escapeCsvCell(row[c])).join(','));
    }
    return '﻿' + lines.join('\r\n');
  }

  function exportCsv(rows, columns, filenameBase) {
    const csv = rowsToCsv(rows, columns);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const name = global.IonScrape.Export.safeFilenamePart(filenameBase);
    global.IonScrape.Export.downloadBlob(blob, `${name}.csv`);
  }

  global.IonScrape.Export.rowsToCsv = rowsToCsv;
  global.IonScrape.Export.exportCsv = exportCsv;
})(window);
