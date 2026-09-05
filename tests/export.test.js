/*
 * Testy modułów eksportu (czysta logika formatowania — bez pobierania pliku).
 */
const fs = require('fs');
const path = require('path');
const { suite, assertEqual, assertTrue } = require('./helpers');

const ROOT = path.join(__dirname, '..');

// Moduły eksportu dopisują się do window.IonScrape.Export i wymagają tylko
// minimalnego środowiska — nie potrzebują pełnego DOM.
function loadExportModules() {
  const win = { IonScrape: {} };
  for (const file of ['shared/export/download.js', 'shared/export/csv.js', 'shared/export/json.js']) {
    new Function('window', fs.readFileSync(path.join(ROOT, file), 'utf8'))(win);
  }
  return win.IonScrape.Export;
}

module.exports = function run() {
  suite('export — CSV');

  const Export = loadExportModules();

  {
    const csv = Export.rowsToCsv([{ a: '1', b: 'x' }], ['a', 'b']);
    const lines = csv.replace(/^﻿/, '').split('\r\n');
    assertEqual(lines[0], 'a,b', 'nagłówek zawiera nazwy kolumn');
    assertEqual(lines[1], '1,x', 'wiersz danych jest poprawny');
    assertTrue(csv.charCodeAt(0) === 0xfeff, 'plik zaczyna się od BOM (poprawne UTF-8 w Excelu)');
  }

  {
    const csv = Export.rowsToCsv(
      [{ a: 'ma, przecinek', b: 'ma "cudzysłów"', c: 'ma\nnową linię' }],
      ['a', 'b', 'c']
    );
    const body = csv.replace(/^﻿/, '').split('\r\n').slice(1).join('\r\n');
    assertTrue(body.includes('"ma, przecinek"'), 'wartość z przecinkiem jest cytowana');
    assertTrue(body.includes('"ma ""cudzysłów"""'), 'cudzysłowy są podwajane wg RFC 4180');
    assertTrue(body.includes('"ma\nnową linię"'), 'wartość z nową linią jest cytowana');
  }

  {
    const csv = Export.rowsToCsv([{ a: null, b: undefined, c: 0 }], ['a', 'b', 'c']);
    const row = csv.replace(/^﻿/, '').split('\r\n')[1];
    assertEqual(row, ',,0', 'null/undefined dają puste komórki, zero jest zachowane');
  }

  suite('export — nazwa pliku');

  {
    assertEqual(Export.safeFilenamePart('Listing Produktów!'), 'listing-produkt-w', 'nazwa jest sanityzowana do bezpiecznych znaków');
    assertEqual(Export.safeFilenamePart(''), 'ionscrape', 'pusta nazwa dostaje wartość domyślną');
    assertTrue(!Export.safeFilenamePart('../../etc/passwd').includes('/'), 'nazwa nie może zawierać separatorów ścieżki');
    assertTrue(Export.safeFilenamePart('a'.repeat(200)).length <= 60, 'nazwa jest przycinana do rozsądnej długości');
  }
};
