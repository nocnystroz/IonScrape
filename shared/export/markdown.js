/*
 * IonScrape — eksport do Markdown:
 *  - wyniki scrapowania jako tabela GFM (rowsToMarkdown / exportMarkdown),
 *  - zapis gotowego tekstu Markdown do pliku .md (downloadMarkdownText) —
 *    używany przez „Zapisz stronę lub element jako Markdown”.
 * Ta sama ścieżka pobierania co CSV/JSON/XLSX (download.js), w 100% lokalnie.
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};
  // Napisy UI (shared/strings.js; leniwie — moduł bywa ładowany bez niego w testach).
  const t = (k, ...a) => (global.IonScrape && global.IonScrape.t ? global.IonScrape.t(k, ...a) : k);
  global.IonScrape.Export = global.IonScrape.Export || {};

  // Komórka tabeli GFM: najpierw backslash (żeby „\|” z danych nie zamienił
  // się w nieescapowany separator), potem |, a nowe linie → <br> (tabela GFM
  // nie dopuszcza łamania wiersza wewnątrz komórki).
  function escapeMarkdownCell(value) {
    const s = value === null || value === undefined ? '' : String(value);
    return s
      .replace(/\\/g, '\\\\')
      .replace(/\|/g, '\\|')
      .replace(/\r\n|\r|\n/g, '<br>');
  }

  function rowsToMarkdown(rows, columns) {
    const cols = columns && columns.length ? columns : Object.keys((rows && rows[0]) || {});
    if (!cols.length) return '';
    const line = (cells) => `| ${cells.join(' | ')} |`;
    const lines = [line(cols.map(escapeMarkdownCell)), line(cols.map(() => '---'))];
    for (const row of rows || []) {
      lines.push(line(cols.map((c) => escapeMarkdownCell(row[c]))));
    }
    return lines.join('\n') + '\n';
  }

  function exportMarkdown(rows, columns, filenameBase) {
    const md = rowsToMarkdown(rows, columns);
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const name = global.IonScrape.Export.safeFilenamePart(filenameBase);
    global.IonScrape.Export.downloadBlob(blob, `${name}.md`);
  }

  // Nazwa pliku z tytułu strony: polskie (i inne) znaki diakrytyczne
  // zamieniamy na ASCII, zanim safeFilenamePart wytnie resztę — inaczej
  // „Zażółć gęślą jaźń” dałoby same myślniki.
  function filenameFromTitle(title, fallback) {
    const ascii = String(title || '')
      .replace(/ł/g, 'l')
      .replace(/Ł/g, 'L')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
    const safe = global.IonScrape.Export.safeFilenamePart(ascii || fallback || t('cxMdFileFallback'));
    return safe;
  }

  // Zapisuje gotowy tekst Markdown; zwraca użytą nazwę pliku.
  function downloadMarkdownText(text, title) {
    const filename = `${filenameFromTitle(title)}.md`;
    const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
    global.IonScrape.Export.downloadBlob(blob, filename);
    return filename;
  }

  global.IonScrape.Export.escapeMarkdownCell = escapeMarkdownCell;
  global.IonScrape.Export.rowsToMarkdown = rowsToMarkdown;
  global.IonScrape.Export.exportMarkdown = exportMarkdown;
  global.IonScrape.Export.filenameFromTitle = filenameFromTitle;
  global.IonScrape.Export.downloadMarkdownText = downloadMarkdownText;
})(window);
