/*
 * IonScrape — przygotowanie wierszy do eksportu (CSV/JSON/XLSX/MD).
 *
 * Kolumny techniczne mają prefiks „__” (np. __zmiana z trybu diff,
 * __detailError z podstron, __zrodlo z partii „Wiele URL-i”). Diff je
 * pomija (shared/diff.js). Przy eksporcie kolumna __zrodlo (URL, z którego
 * pochodzi wiersz) jest — zależnie od przełącznika „dołącz kolumnę URL
 * źródłowego” — zamieniana na czytelną nazwę „URL źródłowy” albo usuwana.
 * Pozostałe kolumny techniczne zostają bez zmian (jak dotąd).
 *
 * Czysta logika (bez DOM) — używana przez panel i stronę ustawień.
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};
  // Napisy UI (shared/strings.js; leniwie — moduł bywa ładowany bez niego w testach).
  const t = (k, ...a) => (global.IonScrape && global.IonScrape.t ? global.IonScrape.t(k, ...a) : k);
  global.IonScrape.Export = global.IonScrape.Export || {};

  const SOURCE_COLUMN = '__zrodlo';
  // Etykieta kolumny __zrodlo w języku UI (liczona w chwili eksportu).
  const sourceLabel = () => t('cxExpSourceUrl');

  // Suma kluczy ze WSZYSTKICH wierszy, w kolejności pierwszego wystąpienia.
  function collectColumns(rows) {
    const cols = [];
    const seen = new Set();
    for (const row of rows || []) {
      for (const key of Object.keys(row || {})) {
        if (!seen.has(key)) {
          seen.add(key);
          cols.push(key);
        }
      }
    }
    return cols;
  }

  // Zwraca { rows, columns } gotowe do eksportu. Wiersze bez __zrodlo
  // (zwykły przebieg) przechodzą bez zmian.
  function prepareRows(rows, { includeSource = true } = {}) {
    const list = rows || [];
    const cols = collectColumns(list);
    if (!cols.includes(SOURCE_COLUMN)) return { rows: list, columns: cols };
    const SOURCE_LABEL = sourceLabel();
    const columns = [];
    for (const c of cols) {
      if (c === SOURCE_COLUMN) {
        if (includeSource) columns.push(SOURCE_LABEL);
      } else columns.push(c === SOURCE_LABEL ? t('cxExpDataSuffix', c) : c);
    }
    const out = list.map((row) => {
      const o = {};
      for (const [k, v] of Object.entries(row || {})) {
        if (k === SOURCE_COLUMN) {
          if (includeSource) o[SOURCE_LABEL] = v;
        } else o[k === SOURCE_LABEL ? t('cxExpDataSuffix', k) : k] = v;
      }
      return o;
    });
    return { rows: out, columns };
  }

  global.IonScrape.Export.SOURCE_COLUMN = SOURCE_COLUMN;
  Object.defineProperty(global.IonScrape.Export, 'SOURCE_LABEL', { get: sourceLabel, configurable: true, enumerable: true });
  global.IonScrape.Export.collectColumns = collectColumns;
  global.IonScrape.Export.prepareRows = prepareRows;
})(typeof window !== 'undefined' ? window : self);
