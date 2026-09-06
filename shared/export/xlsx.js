/*
 * IonScrape — eksport do XLSX. Cienki wrapper nad zwendorowaną biblioteką
 * SheetJS (lib/xlsx.full.min.js). Biblioteka jest na licencji Apache-2.0 —
 * jej pełny tekst leży obok, w lib/XLSX-LICENSE (pakiet npm nie zawiera
 * pliku NOTICE, więc nie ma czego dołączać ponad samą licencję). Kod naszej
 * wtyczki pozostaje na MIT. Bibliotekę pobrano raz w trakcie budowy i
 * zwendorowano — w runtime nie ma żadnych wywołań sieciowych.
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};
  global.IonScrape.Export = global.IonScrape.Export || {};

  function exportXlsx(rows, columns, filenameBase) {
    if (typeof XLSX === 'undefined') {
      console.error('IonScrape: biblioteka XLSX nie została załadowana (lib/xlsx.full.min.js).');
      return;
    }
    const cols = columns && columns.length ? columns : Object.keys(rows[0] || {});
    const worksheet = XLSX.utils.json_to_sheet(rows, { header: cols });
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Dane');
    const arrayBuffer = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' });
    const blob = new Blob([arrayBuffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const name = global.IonScrape.Export.safeFilenamePart(filenameBase);
    global.IonScrape.Export.downloadBlob(blob, `${name}.xlsx`);
  }

  global.IonScrape.Export.exportXlsx = exportXlsx;
})(window);
