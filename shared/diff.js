/*
 * IonScrape — tryb "diff": porównanie bieżącego przebiegu przepisu z
 * poprzednim (nowe / zmienione / usunięte wiersze po kluczu).
 *
 * Punktem odniesienia NIE jest pełna kopia poprzednich danych (ta mogłaby
 * być przycięta przez limity historii), tylko kompaktowa "linia bazowa":
 * mapa klucz -> skrót (hash) wiersza. Dzięki temu diff działa poprawnie
 * nawet dla dużych list, a zajmuje w chrome.storage.local ułamek miejsca.
 *
 * Klucz wiersza: wartości pól z `keyFields` (np. ["link"]). Bez kluczy
 * kluczem jest cały wiersz — wtedy zmiana dowolnej wartości wygląda jak
 * "usunięty + nowy" (nie da się odróżnić "zmienionego" od "innego").
 *
 * Pola techniczne (zaczynające się od "__", np. __detailError, __zmiana,
 * __bledy) są pomijane zarówno w kluczu, jak i w skrócie — podobnie pola
 * z listy `ignore` (pola obliczane o wartościach zmiennych: data bieżąca,
 * numer wiersza/strony), które inaczej zmieniałyby skrót przy każdym
 * przebiegu.
 *
 * Wartości porównujemy PO normalizacji typów (shared/fieldTypes.js), np.
 * „1 234,50 zł” i „1234,5 zł” to ta sama liczba 1234.5. Zmiana typu pola,
 * jego opcji albo definicji pola obliczanego zmienia `signature` przepisu —
 * linia bazowa z inną sygnaturą jest traktowana jak nieaktualna (tak samo
 * jak przy zmianie pól klucza): przebieg wygląda jak pierwszy, a po jego
 * zakończeniu zapisuje się nowa linia bazowa. Linie bazowe sprzed v0.1.38
 * nie mają sygnatury — pasują do przepisów bez typów i pól obliczanych.
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};

  const STATUS = { ADDED: 'nowy', CHANGED: 'zmieniony', UNCHANGED: 'bez zmian', REMOVED: 'usunięty' };
  const DIFF_COLUMN = '__zmiana';
  const t = (k, ...a) => (global.IonScrape && global.IonScrape.t ? global.IonScrape.t(k, ...a) : k);
  const KEY_SEP = '||';
  const MAX_REMOVED_LISTED = 500;

  function dataKeys(row, ignore) {
    return Object.keys(row || {})
      .filter((k) => !k.startsWith('__') && !(ignore && ignore.includes(k)))
      .sort();
  }

  function rowKey(row, keyFields, ignore) {
    const keys = keyFields && keyFields.length ? keyFields : dataKeys(row, ignore);
    return keys.map((k) => String((row && row[k]) ?? '')).join(KEY_SEP);
  }

  // FNV-1a 32-bit po kanonicznym JSON-ie pól danych — deterministyczny,
  // szybki i wystarczający do wykrywania zmian (to nie kryptografia).
  function rowHash(row, ignore) {
    const canonical = JSON.stringify(dataKeys(row, ignore).map((k) => [k, row[k] ?? '']));
    let h = 0x811c9dc5;
    for (let i = 0; i < canonical.length; i++) {
      h ^= canonical.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(36);
  }

  function sameKeyFields(a, b) {
    return JSON.stringify(a || []) === JSON.stringify(b || []);
  }

  function buildBaseline(rows, keyFields, at = Date.now(), { signature = '', ignore = [] } = {}) {
    const entries = {};
    for (const row of rows || []) entries[rowKey(row, keyFields, ignore)] = rowHash(row, ignore);
    return { keyFields: keyFields || [], at, count: Object.keys(entries).length, entries, signature: signature || '' };
  }

  // Zwraca { hasBaseline, baselineAt, added, changed, unchanged, removed,
  // removedKeys, rows } — `rows` to KOPIE wierszy z kolumną __zmiana, plus
  // na końcu wiersze-zaślepki dla usuniętych (tylko pola klucza).
  function computeDiff(baseline, rows, keyFields, { signature = '', ignore = [] } = {}) {
    const kf = keyFields || [];
    const sameSignature = !!baseline && (baseline.signature || '') === (signature || '');
    const usable = baseline && baseline.entries && sameKeyFields(baseline.keyFields, kf) && sameSignature;
    const result = {
      hasBaseline: !!usable,
      // Była linia bazowa, ale z innymi typami/polami obliczanymi.
      baselineReset: !!(baseline && baseline.entries && !sameSignature),
      baselineAt: usable ? baseline.at : null,
      keyFields: kf,
      added: 0,
      changed: 0,
      unchanged: 0,
      removed: 0,
      removedKeys: [],
      rows: [],
    };
    const seen = new Set();
    for (const row of rows || []) {
      const key = rowKey(row, kf, ignore);
      let status;
      if (!usable) status = STATUS.ADDED;
      else if (!(key in baseline.entries)) status = STATUS.ADDED;
      else if (baseline.entries[key] !== rowHash(row, ignore)) status = STATUS.CHANGED;
      else status = STATUS.UNCHANGED;
      seen.add(key);
      if (status === STATUS.ADDED) result.added++;
      else if (status === STATUS.CHANGED) result.changed++;
      else result.unchanged++;
      result.rows.push({ ...row, [DIFF_COLUMN]: status });
    }
    if (usable) {
      for (const key of Object.keys(baseline.entries)) {
        if (seen.has(key)) continue;
        result.removed++;
        if (result.removedKeys.length < MAX_REMOVED_LISTED) result.removedKeys.push(key);
        const stub = { [DIFF_COLUMN]: STATUS.REMOVED };
        if (kf.length) {
          const parts = key.split(KEY_SEP);
          kf.forEach((k, i) => (stub[k] = parts[i] ?? ''));
        } else {
          stub.__klucz = key;
        }
        result.rows.push(stub);
      }
    }
    return result;
  }

  function summarize(diff) {
    if (!diff) return '';
    if (!diff.hasBaseline && diff.baselineReset) {
      return t('opDiffSumReset');
    }
    if (!diff.hasBaseline) return t('opDiffSumFirst');
    return t('opDiffSumCounts', diff.added, diff.changed, diff.removed, diff.unchanged);
  }

  global.IonScrape.Diff = {
    STATUS,
    DIFF_COLUMN,
    rowKey,
    rowHash,
    buildBaseline,
    computeDiff,
    summarize,
  };
})(typeof window !== 'undefined' ? window : self);
