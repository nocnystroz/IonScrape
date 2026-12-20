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
  for (const file of ['shared/strings.js', 'shared/export/download.js', 'shared/export/csv.js', 'shared/export/json.js', 'shared/export/markdown.js']) {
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

  suite('export — Markdown (tabela GFM)');

  {
    const md = Export.rowsToMarkdown([{ a: '1', b: 'x' }, { a: '2', b: 'y' }], ['a', 'b']);
    const lines = md.trim().split('\n');
    assertEqual(lines[0], '| a | b |', 'nagłówek tabeli = nazwy pól');
    assertEqual(lines[1], '| --- | --- |', 'wiersz separatora GFM');
    assertEqual(lines[2], '| 1 | x |', 'wiersz danych');
    assertEqual(lines.length, 4, 'po jednym wierszu na rekord');
  }

  {
    const md = Export.rowsToMarkdown([{ a: 'x | y', b: 'linia1\nlinia2\r\nlinia3' }], ['a', 'b']);
    const row = md.trim().split('\n')[2];
    assertEqual(row, '| x \\| y | linia1<br>linia2<br>linia3 |', 'znak | jest escapowany, nowe linie → <br>');
    assertEqual(md.trim().split('\n').length, 3, 'nowe linie w komórce nie łamią wiersza tabeli');
  }

  {
    // Backslash przed | w danych nie może „zjeść” escapowania separatora.
    const md = Export.rowsToMarkdown([{ a: 'a\\|b' }], ['a']);
    assertEqual(md.trim().split('\n')[2], '| a\\\\\\|b |', 'backslash + | z danych dają escapowany backslash i escapowany |');
  }

  {
    const md = Export.rowsToMarkdown([{ 'na|zwa': null, b: undefined, c: 0 }], ['na|zwa', 'b', 'c']);
    const lines = md.trim().split('\n');
    assertEqual(lines[0], '| na\\|zwa | b | c |', 'nazwy pól też są escapowane');
    assertEqual(lines[2], '|  |  | 0 |', 'null/undefined dają puste komórki, zero jest zachowane');
  }

  {
    const md = Export.rowsToMarkdown([{ a: '1' }, { a: '2', extra: 'E' }], ['a', 'extra']);
    assertTrue(md.includes('| 2 | E |') && md.includes('| 1 |  |'), 'brakujące pole w wierszu daje pustą komórkę');
    assertEqual(Export.rowsToMarkdown([], []), '', 'brak kolumn → pusty wynik');
  }

  {
    assertEqual(Export.filenameFromTitle('Zażółć gęślą jaźń — Łódź'), 'zazolc-gesla-jazn-lodz', 'nazwa pliku z tytułu: polskie znaki → ASCII');
    assertEqual(Export.filenameFromTitle(''), 'strona', 'pusty tytuł → nazwa domyślna');
    assertTrue(!Export.filenameFromTitle('../../etc/passwd').includes('/'), 'tytuł nie wprowadza separatorów ścieżki');
  }

  {
    // Ta sama ścieżka pobierania co CSV/JSON/XLSX (downloadBlob z download.js).
    const calls = [];
    const origDownload = Export.downloadBlob;
    const origBlob = global.Blob;
    global.Blob = class { constructor(parts, opts) { this.parts = parts; this.type = opts && opts.type; } };
    Export.downloadBlob = (blob, name) => calls.push({ blob, name });
    try {
      Export.exportMarkdown([{ a: '1' }], ['a'], 'Listing Produktów');
      assertEqual(calls[0] && calls[0].name, 'listing-produkt-w.md', 'eksport MD używa downloadBlob z rozszerzeniem .md');
      assertTrue(calls[0] && /text\/markdown/.test(calls[0].blob.type), 'typ MIME text/markdown');
      const name = Export.downloadMarkdownText('# T', 'Mój artykuł');
      assertEqual(name, 'moj-artykul.md', 'zapis strony jako .md: nazwa z tytułu');
    } finally {
      Export.downloadBlob = origDownload;
      global.Blob = origBlob;
    }
  }
};
