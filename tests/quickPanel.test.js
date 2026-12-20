/*
 * Test UI karty „⚡ Szybkie wyciąganie” w PRAWDZIWYM popup.html: wiadomości
 * z panelu trafiają do PRAWDZIWEGO content scriptu (content.js +
 * quickExtract.js) załadowanego do osobnego dokumentu jsdom — więc to test
 * całej ścieżki panel → strona → panel → eksport, bez przeglądarki.
 */
const { suite, assertEqual, assertDeepEqual, assertTrue, check } = require('./helpers');
const { bootPopup } = require('./popup.test');
const { loadPage, PAGE, buildShadow } = require('./quickExtract.test');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Kieruje wiadomości panelu do content scriptu strony (frameId 0) albo
// ramki (frameId 7); zapisuje, co i dokąd wysłano.
function router(pages) {
  return (msg, tabId, frameId) => {
    const page = pages[frameId || 0];
    if (!page) return undefined; // brak ramki = brak odbiorcy (jak w Chrome)
    return page.send(msg);
  };
}

module.exports = async function run() {
  suite('panel — karta „Szybkie wyciąganie”: start, e-maile, opcje, eksport, schowek');

  const page = loadPage(PAGE, buildShadow);
  const ctx = await bootPopup({ onTabMessage: router({ 0: page }) });
  const { P, window: W, mock } = ctx;
  const sentOf = (type) => mock.sentToTab.filter((m) => m.msg.type === type);

  {
    const API = [
      'renderQuickCard', 'renderQuickFrameSelect', 'renderQuickResult', 'renderQuickTables', 'renderQuickRecipeBox',
      'readQuickOptions', 'onQuickRun', 'onQuickListTables', 'onQuickPickTable', 'onQuickExtractTables', 'onQuickPickScope',
      'exportQuick', 'onQuickCopy', 'onQuickSaveTable', 'onQuickRecipeRun', 'onQuickRecipeSave', 'checkTableRecipeHealth',
      'highlightQuickTable', 'endQuickHighlight', 'resetQuick', 'bindQuickEvents',
    ];
    const missing = API.filter((n) => typeof P[n] !== 'function');
    check(missing.length === 0, 'funkcje modułu quickStep są zdefiniowane', missing.join(', '));
    assertEqual(P.els.quickCard.style.display, '', 'karta widoczna od razu na zatwierdzonej domenie (bez konfiguracji pól)');
    // v0.1.45: „Szybkie” ma własną zakładkę (zamiast stać nad krokiem 1).
    const quickPanel = P.els.quickCard.closest('[role="tabpanel"]');
    assertTrue(!!quickPanel && quickPanel.id === 'ion-panel-quick', 'karta w zakładce „⚡ Szybkie” (osobny panel, nie nad krokiem 1)');
    assertTrue(!!W.document.querySelector('#ion-tab-quick[role="tab"][aria-controls="ion-panel-quick"]'), 'zakładka „⚡ Szybkie” wskazuje swój panel');
    assertTrue(!P.els.btnQxEmails.disabled && !P.els.btnQxTables.disabled, 'przyciski ekstraktorów aktywne');
    assertEqual(P.els.btnQxEmails.textContent, '📧 E-maile', 'napisy z shared/strings.js');
  }

  {
    P.els.btnQxEmails.dispatchEvent(new W.Event('click'));
    await sleep(40);
    const r = P.state.quick.result;
    assertTrue(!!r && r.kind === 'emails', 'kliknięcie „📧 E-maile” daje wynik');
    const emails = r.sets[0].rows.map((x) => x['E-mail']);
    assertTrue(emails.includes('biuro@firma.pl') && emails.includes('cien@firma.pl') && !emails.includes('jan@firma.pl'), 'adresy z prawdziwej strony (mailto, shadow DOM), bez obfuskacji');
    assertTrue(/Znaleziono 6 e-maili/.test(P.els.qxStatus.textContent), `licznik w panelu („${P.els.qxStatus.textContent}”)`);
    assertEqual(P.els.qxResult.style.display, '', 'podgląd wyniku widoczny');
    assertEqual(P.els.qxPreview.querySelectorAll('tbody tr').length, 6, 'tabela podglądu z wierszami');
    assertTrue(P.els.btnQxEmails.classList.contains('ion-qx-active'), 'aktywny ekstraktor wyróżniony');
    assertEqual(sentOf('ionscrape/quick-extract')[0].msg.options.obfuscated, false, 'opcja obfuskacji domyślnie wyłączona');

    P.els.qxEmailObfuscation.checked = true;
    await P.onQuickRun('emails');
    assertTrue(P.state.quick.result.sets[0].rows.some((x) => x['E-mail'] === 'jan@firma.pl'), 'przełącznik obfuskacji działa');
  }

  {
    const captured = [];
    const Ex = W.IonScrape.Export;
    const orig = { csv: Ex.exportCsv, json: Ex.exportJson, xlsx: Ex.exportXlsx, md: Ex.exportMarkdown };
    Ex.exportCsv = (rows, cols, name) => captured.push({ f: 'csv', rows, cols, name });
    Ex.exportJson = (rows, name) => captured.push({ f: 'json', rows, name });
    Ex.exportXlsx = (rows, cols, name) => captured.push({ f: 'xlsx', rows, cols, name });
    Ex.exportMarkdown = (rows, cols, name) => captured.push({ f: 'md', rows, cols, name });
    P.els.btnQxExportCsv.dispatchEvent(new W.Event('click'));
    P.els.btnQxExportJson.dispatchEvent(new W.Event('click'));
    P.els.btnQxExportXlsx.dispatchEvent(new W.Event('click'));
    P.els.btnQxExportMd.dispatchEvent(new W.Event('click'));
    assertDeepEqual(captured.map((c) => c.f), ['csv', 'json', 'xlsx', 'md'], 'eksport CSV/JSON/XLSX/MD tą samą ścieżką co reszta (shared/export)');
    assertDeepEqual(captured[0].cols, ['E-mail', 'Źródło', 'Wystąpień', 'Kontekst'], 'kolumny eksportu');
    assertEqual(captured[0].name, 'przyklad-test-e-maile', 'nazwa pliku: host + rodzaj');
    assertEqual(captured[1].rows.length, P.state.quick.result.sets[0].rows.length, 'eksport zawiera WSZYSTKIE wiersze, nie tylko podgląd');
    Object.assign(Ex, { exportCsv: orig.csv, exportJson: orig.json, exportXlsx: orig.xlsx, exportMarkdown: orig.md });

    let copied = null;
    const navDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async (txt) => { copied = txt; } } } });
    try {
      await P.onQuickCopy();
    } finally {
      if (navDesc) Object.defineProperty(globalThis, 'navigator', navDesc);
      else delete globalThis.navigator;
    }
    assertTrue(!!copied && copied.startsWith('E-mail\tŹródło\tWystąpień\tKontekst\n'), '„Kopiuj do schowka” — TSV z nagłówkiem');
    assertTrue(/Skopiowano/.test(P.els.qxStatus.textContent), 'komunikat po skopiowaniu');
  }

  suite('panel — telefony, linki z filtrem, obrazy, zakres „wskazany element”');
  {
    await P.onQuickRun('phones');
    assertEqual(P.state.quick.result.sets[0].rows.length, 4, 'telefony z prawdziwej strony');
    assertTrue(/odrzucono liczb niebędących telefonem: \d+/.test(P.els.qxStatus.textContent), 'licznik odrzuconych liczb');

    P.els.qxLinksScope.value = 'external';
    await P.onQuickRun('links');
    const rows = P.state.quick.result.sets[0].rows;
    assertTrue(rows.length > 0 && rows.every((x) => x.Typ === 'zewnętrzny'), 'filtr „tylko zewnętrzne” przekazany do strony');
    P.els.qxLinksScope.value = 'all';

    P.els.qxImagesCss.checked = true;
    await P.onQuickRun('images');
    assertTrue(P.state.quick.result.sets[0].rows.some((x) => /bg\.jpg$/.test(x.URL)), 'opcja „tła CSS” przekazana');
    P.els.qxImagesCss.checked = false;

    // Zakres: wskazany element (istniejący mechanizm wyboru elementu).
    P.els.qxScopeElement.checked = true;
    P.els.qxScopeElement.dispatchEvent(new W.Event('change'));
    const before = sentOf('ionscrape/quick-extract').length;
    await P.onQuickRun('emails');
    assertEqual(sentOf('ionscrape/quick-extract').length, before, 'zakres „element” bez wskazania — nic nie jest wysyłane');
    assertTrue(/nie wskazano/.test(P.els.qxStatus.textContent), 'podpowiedź, żeby wskazać element');
    const pr = P.onQuickPickScope();
    await sleep(20);
    assertTrue(P.els.btnQxPickScope.disabled, 'w trakcie wskazywania przycisk jest zablokowany');
    page.clickOn(page.doc.querySelector('#footer p'));
    await pr;
    assertEqual(P.state.quick.scope, 'element', 'po wskazaniu zakres = element');
    assertTrue(P.els.qxScopeLabel.textContent.includes('<p'), 'etykieta wskazanego elementu');
    await P.onQuickRun('emails');
    assertDeepEqual(P.state.quick.result.sets[0].rows.map((x) => x['E-mail']), ['stopka@firma.pl'], 'wynik tylko z wskazanego elementu');
    P.els.qxScopePage.checked = true;
    P.els.qxScopePage.dispatchEvent(new W.Event('change'));
    assertEqual(P.state.quick.scope, 'page', 'powrót do „cała strona”');
  }

  suite('panel — tryb tabeli: lista, podświetlenie, wybór, eksport wielu tabel');
  {
    P.els.btnQxTables.dispatchEvent(new W.Event('click'));
    await sleep(40);
    const q = P.state.quick;
    assertTrue(q.tables.length >= 6, `wykryte tabele na liście (${q.tables.length})`);
    assertEqual(P.els.qxTables.style.display, '', 'lista tabel widoczna');
    const items = P.els.qxTablesList.querySelectorAll('.ion-qx-table');
    assertEqual(items.length, q.tables.length, 'każda tabela ma pozycję z licznikami');
    assertTrue(items[0].textContent.includes('Cennik') && items[0].textContent.includes('3 wiersze × 2 kolumny'), 'podpis i liczba wierszy/kolumn');
    assertTrue(P.els.qxTablesList.textContent.includes('zagnieżdżona') && P.els.qxTablesList.textContent.includes('role ARIA'), 'oznaczenia: zagnieżdżona, ARIA');

    mock.sentToTab.length = 0;
    items[1].dispatchEvent(new W.Event('mouseenter'));
    const hl = sentOf('ionscrape/set-list-highlight');
    assertTrue(hl.length === 1 && hl[0].msg.list.itemSelector === q.tables[1].selector, 'najechanie podświetla tabelę na stronie (istniejący mechanizm podświetlania)');
    await sleep(10);
    assertTrue(!!page.doc.getElementById('ionscrape-list-layer'), 'na stronie pojawiła się warstwa podświetlenia');
    items[1].dispatchEvent(new W.Event('mouseleave'));
    assertTrue(sentOf('ionscrape/set-list-highlight').some((m) => m.msg.list === null), 'zjechanie chowa podświetlenie tabeli');

    const cbs = P.els.qxTablesList.querySelectorAll('.qx-table-check');
    const iT1 = q.tables.findIndex((x) => x.selector === '#t1');
    const iT2 = q.tables.findIndex((x) => x.selector === '#t2');
    const t2Name = `Tabela ${q.tables[iT2].index}`;
    for (const i of [iT1, iT2]) {
      cbs[i].checked = true;
      cbs[i].dispatchEvent(new W.Event('change'));
    }
    P.els.btnQxTablesExtract.dispatchEvent(new W.Event('click'));
    await sleep(40);
    const r = P.state.quick.result;
    assertEqual(r.sets.length, 2, 'wyciągnięto 2 zaznaczone tabele (osobno, bez mieszania wierszy)');
    assertEqual(P.els.qxTableSwitchRow.style.display, '', 'przełącznik podglądu tabel przy kilku tabelach');
    P.els.qxTableSwitch.value = '1';
    P.els.qxTableSwitch.dispatchEvent(new W.Event('change'));
    assertTrue(P.els.qxPreview.textContent.includes('Północ'), 'podgląd drugiej tabeli');
    assertEqual(P.els.qxExportHint.style.display, '', 'opis zasad eksportu wielu tabel');
    assertEqual(P.els.qxSaveTableRow.style.display, 'none', 'zapis przepisu tabeli tylko dla jednej tabeli');

    const names = [];
    const xl = W.XLSX;
    const origAppend = xl.utils.book_append_sheet;
    xl.utils.book_append_sheet = (wb, ws, name) => names.push(name);
    const downloads = [];
    const Ex = W.IonScrape.Export;
    const origDl = Ex.downloadBlob;
    Ex.downloadBlob = (blob, name) => downloads.push({ blob, name });
    P.exportQuick('xlsx');
    assertDeepEqual(names, ['Cennik', t2Name], 'XLSX: jeden plik, osobny arkusz na tabelę (nazwa z <caption> albo „Tabela N”)');
    assertDeepEqual(downloads.map((d) => d.name), ['przyklad-test-tabele.xlsx'], 'XLSX: jeden plik');
    downloads.length = 0;
    P.exportQuick('csv');
    assertDeepEqual(
      downloads.map((d) => d.name),
      ['przyklad-test-tabele-1-cennik.csv', `przyklad-test-tabele-2-tabela-${q.tables[iT2].index}.csv`],
      'CSV: osobny plik na tabelę'
    );
    downloads.length = 0;
    P.exportQuick('md');
    assertEqual(downloads.length, 1, 'MD: jeden plik z sekcjami');
    const mdText = await downloads[0].blob.text();
    assertTrue(mdText.includes('## Cennik') && mdText.includes(`## ${t2Name}`) && mdText.includes('| Region | Sprzedaż | Sprzedaż_2 |'), 'MD: sekcja i tabela GFM na każdą tabelę');
    downloads.length = 0;
    P.exportQuick('json');
    assertEqual(downloads.length, 2, 'JSON: osobny plik na tabelę');
    const json = JSON.parse(await downloads[0].blob.text());
    assertEqual(json[0].Produkt, 'Buty sportowe', 'JSON zawiera wiersze tabeli');
    xl.utils.book_append_sheet = origAppend;
    Ex.downloadBlob = origDl;
  }

  {
    // Wskazanie tabeli kliknięciem dodaje/zaznacza ją na liście.
    const pr = P.onQuickPickTable();
    await sleep(20);
    page.clickOn(page.doc.querySelector('#aria [role=cell]'));
    await pr;
    assertTrue(P.state.quick.selected.has('#aria'), 'tabela wskazana kliknięciem jest zaznaczona');
  }

  suite('panel — tryb tabeli jako przepis (zapis, wczytanie, uruchomienie, lista URL-i)');
  {
    const q = P.state.quick;
    q.selected = new Set(['#t2']);
    P.els.qxTablesKeepLinks.checked = false;
    await P.onQuickExtractTables();
    assertEqual(P.els.qxSaveTableRow.style.display, '', 'jedna tabela → można zapisać przepis');
    P.els.qxSaveTableName.value = 'Sprzedaż regionów';
    await P.onQuickSaveTable();
    const saved = mock.storage.local.ionscrape_recipes['przyklad.test'].find((x) => x.name === 'Sprzedaż regionów');
    assertTrue(!!saved, 'przepis tabeli zapisany per domena');
    assertEqual(saved.source, 'table', 'typ źródła „table”');
    assertEqual(saved.table.selector, '#t2', 'selektor tabeli w przepisie');
    assertEqual(saved.schemaVersion, 10, 'przepis ma schemat v10');
    assertEqual(saved.startUrl, 'https://przyklad.test/lista', 'adres startowy (harmonogram, „Uruchom w tle”)');
    assertTrue(mock.sentToRuntime.some((m) => m.type === 'ionscrape/schedules-changed'), 'panel prosi o przeliczenie harmonogramu');
    assertTrue(P.state.recipe.source !== 'table', 'zapis przepisu tabeli NIE nadpisuje bieżącej konfiguracji listy');

    W.document.getElementById('recipe-select').value = saved.id;
    await P.onLoadRecipe();
    await sleep(30);
    assertEqual(P.state.recipe.source, 'table', 'wczytany przepis tabeli');
    assertEqual(P.els.qxRecipeBox.style.display, '', 'ramka wczytanego przepisu tabeli w karcie');
    assertTrue(P.els.qxRecipeLabel.textContent.includes('Sprzedaż regionów'), 'nazwa przepisu');
    assertTrue(P.els.recipeHealth.textContent.includes('2 wiersze'), `recheck przepisu tabeli („${P.els.recipeHealth.textContent}”)`);
    assertEqual(P.els.fieldsCard.style.display, 'none', 'kroki listy/pól ukryte dla przepisu tabeli');
    const res = await P.onQuickRecipeRun();
    assertEqual(res.sets[0].rows.length, 2, '„Wyciągnij teraz” z przepisu tabeli');
    assertTrue(P.RecipeSchema.isRunnable(P.state.recipe), 'przepis tabeli jest uruchamialny (partia/harmonogram)');
    P.els.btnQxRecipeBatch.dispatchEvent(new W.Event('click'));
    assertEqual(P.els.batchCard.style.display, '', 'przepis tabeli można uruchomić na liście URL-i');
    P.renderBatchForm();
    assertEqual(P.els.batchCard.style.display, '', 'karta partii nie chowa się dla przepisu tabeli');
    assertEqual(P.buildRecipeForRun().list.itemSelector, '#t2', 'do service workera trafia selektor tabeli');
    P.els.qxTablesSkipHidden.checked = false;
    await P.onQuickRecipeSave();
    const resaved = mock.storage.local.ionscrape_recipes['przyklad.test'].find((x) => x.id === saved.id);
    assertEqual(resaved.table.skipHidden, false, '„Zapisz zmiany przepisu” zapisuje opcje tabeli');
    P.els.qxTablesSkipHidden.checked = true;
  }

  suite('panel — historia tylko na żądanie (source = extractor), reset');
  {
    const runsBefore = (mock.storage.local.ionscrape_history_index || []).length;
    await P.onQuickRun('phones');
    assertEqual((mock.storage.local.ionscrape_history_index || []).length, runsBefore, 'domyślnie wynik NIE trafia do historii');
    P.els.qxHistory.checked = true;
    await P.onQuickRun('phones');
    const idx = mock.storage.local.ionscrape_history_index || [];
    assertEqual(idx.length, runsBefore + 1, 'po zaznaczeniu — wpis w historii');
    assertEqual(idx[0].source, 'extractor', 'wpis z source = „extractor”');
    assertEqual(idx[0].rowCount, 4, 'liczba wierszy w historii');
    assertTrue(/historii/.test(P.els.qxStatus.textContent), 'komunikat o zapisie w historii');
    P.els.qxHistory.checked = false;

    await P.resetWorkspace({ clearStoredDraft: true });
    assertEqual(P.state.quick.result, null, '„Zacznij od nowa” czyści wynik szybkiego wyciągania');
    assertEqual(P.els.qxResult.style.display, 'none', 'podgląd schowany po resecie');
    assertEqual(P.els.qxRecipeBox.style.display, 'none', 'ramka przepisu tabeli schowana po resecie');
  }
  ctx.cleanup();
  page.w.close();

  suite('panel — ramki i brak zgody');
  {
    const top = loadPage('<p>Główna: glowna@firma.pl</p>');
    const frame = loadPage('<table id="w"><tr><th>K</th><th>L</th></tr><tr><td>v</td><td>w</td></tr></table><p>ramka@widget.pl</p>');
    const ctxF = await bootPopup({
      onTabMessage: router({ 0: top, 7: frame }),
      onExecuteScript: (opts) =>
        opts.func
          ? [
              { frameId: 0, result: { url: 'https://przyklad.test/lista', isTop: true, name: '' } },
              { frameId: 7, result: { url: 'https://przyklad.test/widget.html', isTop: false, name: 'w' } },
            ]
          : undefined,
    });
    const PF = ctxF.P;
    assertEqual(PF.els.qxFrameRow.style.display, '', 'wybór ramki w karcie, gdy strona ma ramki');
    assertEqual(PF.els.qxFrameSelect.options.length, 2, 'główna strona + ramka');
    await PF.onQuickRun('emails');
    assertDeepEqual(PF.state.quick.result.sets[0].rows.map((x) => x['E-mail']), ['glowna@firma.pl'], 'domyślnie: ramka główna');
    PF.els.qxFrameSelect.value = '7';
    PF.els.qxFrameSelect.dispatchEvent(new ctxF.window.Event('change'));
    await PF.onQuickRun('emails');
    assertDeepEqual(PF.state.quick.result.sets[0].rows.map((x) => x['E-mail']), ['ramka@widget.pl'], 'po wyborze ramki — wynik z ramki');
    assertTrue(ctxF.mock.sentToTab.filter((m) => m.msg.type === 'ionscrape/quick-extract').pop().frameId === 7, 'wiadomość adresowana do ramki (frameId)');
    await PF.onQuickRun('tables');
    assertDeepEqual(PF.state.quick.tables.map((x) => x.selector), ['#w'], 'tabele z wybranej ramki');
    ctxF.cleanup();
    top.w.close();
    frame.w.close();
  }
  {
    const overrides = { approved: false };
    const ctxN = await bootPopup(overrides);
    const PN = ctxN.P;
    assertEqual(PN.els.quickCard.style.display, '', 'karta widoczna także bez zgody (z wyjaśnieniem)');
    assertTrue(PN.els.btnQxEmails.disabled && PN.els.btnQxTables.disabled, 'bez zgody na domenę przyciski są wyłączone');
    assertTrue(/Brak zgody/.test(PN.els.qxStatus.textContent), 'komunikat o braku zgody');
    const before = ctxN.mock.sentToTab.length;
    await PN.onQuickRun('emails');
    assertEqual(ctxN.mock.sentToTab.length, before, 'bez aktualnej zgody nic nie jest wysyłane do strony');
    ctxN.cleanup();
  }
};
