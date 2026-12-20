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
  // Napisy UI (shared/strings.js; leniwie — moduł bywa ładowany bez niego w testach).
  const t = (k, ...a) => (global.IonScrape && global.IonScrape.t ? global.IonScrape.t(k, ...a) : k);
  global.IonScrape.Export = global.IonScrape.Export || {};

  // Data ISO 8601 („2024-03-05”, „2024-03-05T14:30:00+01:00”) → numer
  // seryjny Excela liczony z czasu „ściennego” zapisanego w tekście (Excel
  // nie zna stref czasowych; przesunięcie strefy zostaje w JSON/CSV).
  const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?)?/;
  const EXCEL_EPOCH = Date.UTC(1899, 11, 30);

  function isoToExcel(value) {
    const m = ISO_RE.exec(String(value || ''));
    if (!m) return null;
    const hasTime = m[4] !== undefined;
    const ms = Date.UTC(+m[1], +m[2] - 1, +m[3], hasTime ? +m[4] : 0, hasTime ? +m[5] : 0, m[6] ? +m[6] : 0);
    if (Number.isNaN(ms)) return null;
    return { serial: (ms - EXCEL_EPOCH) / 86400000, hasTime };
  }

  // Arkusz z PRAWDZIWYMI typami komórek: liczby jako liczby (t:'n'), daty
  // jako daty (numer seryjny + format daty), wartości logiczne (t:'b').
  // columnTypes: { kolumna: 'number'|'date'|'boolean'|… } — z
  // FieldTypes.columnTypes(przepis). Komórki niepasujące do typu (np.
  // surowy tekst przy błędzie) zostają tekstem.
  function typedSheet(rows, columns, columnTypes) {
    const cols = columns && columns.length ? columns : Object.keys((rows && rows[0]) || {});
    const types = columnTypes || {};
    const dateCells = [];
    const prepared = (rows || []).map((row, r) => {
      const o = {};
      for (const c of cols) {
        let v = row ? row[c] : undefined;
        if (types[c] === 'date' && typeof v === 'string' && v) {
          const x = isoToExcel(v);
          if (x) {
            dateCells.push({ r: r + 1, c: cols.indexOf(c), hasTime: x.hasTime });
            v = x.serial;
          }
        } else if (types[c] === 'number' && typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v))) {
          v = Number(v);
        }
        if (v !== undefined) o[c] = v;
      }
      return o;
    });
    const ws = XLSX.utils.json_to_sheet(prepared, { header: cols });
    for (const d of XLSX.utils.encode_cell ? dateCells : []) {
      const ref = XLSX.utils.encode_cell({ r: d.r, c: d.c });
      if (ws[ref]) {
        ws[ref].t = 'n';
        ws[ref].z = d.hasTime ? 'yyyy-mm-dd hh:mm:ss' : 'yyyy-mm-dd';
      }
    }
    return ws;
  }

  function workbookBlob(workbook) {
    const arrayBuffer = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' });
    return new Blob([arrayBuffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  }

  function exportXlsx(rows, columns, filenameBase, { columnTypes = null } = {}) {
    if (typeof XLSX === 'undefined') {
      console.error('IonScrape: biblioteka XLSX nie została załadowana (lib/xlsx.full.min.js).');
      return;
    }
    const cols = columns && columns.length ? columns : Object.keys(rows[0] || {});
    const worksheet = columnTypes ? typedSheet(rows, cols, columnTypes) : XLSX.utils.json_to_sheet(rows, { header: cols });
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, t('cxXlsxSheet'));
    const blob = workbookBlob(workbook);
    const name = global.IonScrape.Export.safeFilenamePart(filenameBase);
    global.IonScrape.Export.downloadBlob(blob, `${name}.xlsx`);
  }

  // Nazwa arkusza: maks. 31 znaków, bez []:*?/\ i unikalna w skoroszycie.
  function sheetName(raw, used) {
    let base = String(raw || t('cxXlsxSheet')).replace(/[[\]:*?/\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 31) || t('cxXlsxSheet');
    let name = base;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base.slice(0, 31 - String(n).length - 1)}_${n}`;
    used.add(name.toLowerCase());
    return name;
  }

  // Kilka tabel → JEDEN plik XLSX, osobny arkusz na tabelę
  // (tryb tabeli w „Szybkim wyciąganiu”). sheets: [{ name, rows, columns }].
  function exportXlsxSheets(sheets, filenameBase) {
    if (typeof XLSX === 'undefined') {
      console.error('IonScrape: biblioteka XLSX nie została załadowana (lib/xlsx.full.min.js).');
      return [];
    }
    const workbook = XLSX.utils.book_new();
    const used = new Set();
    const names = [];
    for (const sh of sheets || []) {
      const cols = sh.columns && sh.columns.length ? sh.columns : Object.keys((sh.rows && sh.rows[0]) || {});
      const name = sheetName(sh.name, used);
      names.push(name);
      XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(sh.rows || [], { header: cols }), name);
    }
    const arrayBuffer = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' });
    const blob = new Blob([arrayBuffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const name = global.IonScrape.Export.safeFilenamePart(filenameBase);
    global.IonScrape.Export.downloadBlob(blob, `${name}.xlsx`);
    return names;
  }

  global.IonScrape.Export.exportXlsx = exportXlsx;
  global.IonScrape.Export.typedSheet = typedSheet;
  global.IonScrape.Export.isoToExcel = isoToExcel;
  global.IonScrape.Export.exportXlsxSheets = exportXlsxSheets;
  global.IonScrape.Export.sheetName = sheetName;
})(window);
