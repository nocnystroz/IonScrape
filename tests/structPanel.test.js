/*
 * Panel — karta „🧬 Dane strukturalne i podsłuch JSON” (v0.1.40) w
 * PRAWDZIWYM popup.html: wiadomości trafiają do PRAWDZIWEGO content scriptu
 * strony w jsdom, a executeScript({ func, args, world: 'MAIN' }) wykonuje
 * funkcję hooka na tej stronie dokładnie jak Chrome (tekst funkcji + JSON).
 */
const { suite, assertEqual, assertDeepEqual, assertTrue, check } = require('./helpers');
const { bootPopup } = require('./popup.test');
const { loadFullPage, PAGE } = require('./structuredData.test');
const { PAGE_NET } = require('./netHook.test');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function click(W, el) {
  el.dispatchEvent(new W.Event('click', { bubbles: true }));
}

// Klik w klucz drzewa (rozwija rodziców po drodze, jeśli trzeba).
function clickKey(W, tree, keys) {
  let scope = tree;
  for (let i = 0; i < keys.length; i++) {
    const node = [...scope.querySelectorAll(':scope > .jt-root > .jt-node, :scope > .jt-node, :scope > .jt-children > .jt-node')].find(
      (n) => n.querySelector(':scope > .jt-line > .jt-key').textContent === keys[i]
    );
    if (!node) return false;
    if (i === keys.length - 1) {
      click(W, node.querySelector(':scope > .jt-line > .jt-key'));
      return true;
    }
    const kids = node.querySelector(':scope > .jt-children');
    if (kids && kids.hidden) click(W, node.querySelector(':scope > .jt-line > .jt-toggle'));
    scope = node;
  }
  return false;
}

module.exports = async function run() {
  suite('panel — dane strukturalne: wczytanie, bloki, drzewo (textContent), ścieżka → pole i lista');

  const page = loadFullPage(PAGE, 'https://przyklad.test/lista');
  page.w.eval(PAGE_NET);
  page.w.__routes['/api/items'] = {
    body: JSON.stringify({ items: [{ id: 1, name: 'UNIKALNA-A', cena: '12.50' }, { id: 2, name: 'UNIKALNA-B', cena: '7' }], next: null }),
    o: { headers: { 'Content-Type': 'application/json' } },
  };
  const scriptCalls = [];
  const ctx = await bootPopup({
    onTabMessage: (msg, tabId, frameId) => (frameId ? undefined : page.send(msg)),
    onExecuteScript: (opts) => {
      if (opts.files) return [{ frameId: 0 }];
      scriptCalls.push({ name: opts.func.name, world: opts.world || 'ISOLATED', injectImmediately: !!opts.injectImmediately, args: opts.args || [], target: opts.target });
      const result = page.w.eval(`(${opts.func.toString()})(${(opts.args || []).map((a) => JSON.stringify(a)).join(',')})`);
      return [{ frameId: 0, result }];
    },
  });
  const { P, window: W, mock } = ctx;
  const t = W.IonScrape.t;

  {
    const API = ['renderStructCard', 'onStructLoad', 'onStructPickScope', 'onStructAddField', 'onStructSetList', 'onStructPageRow', 'openStructPicker', 'onStructJsonAll', 'onStructJsonBlock', 'onStructCopy', 'exportStructFlat', 'onNetStart', 'onNetStop', 'refreshNetList', 'onNetSelect', 'exportNet', 'onNetJson', 'onNetCopy', 'onNetClear', 'onEpAddField', 'onEpAllFields', 'onEpPreview', 'onEpUse', 'onEpRun', 'resetStruct', 'bindStructEvents', 'cacheStructElements', 'verifyStructField', 'onAddDetailStructField'];
    const missing = API.filter((n) => typeof P[n] !== 'function');
    check(missing.length === 0, 'funkcje modułów structStep/fieldsStep/detailStep są zdefiniowane', missing.join(', '));
    assertEqual(P.els.structCard.style.display, '', 'karta widoczna na zatwierdzonej domenie');
    assertEqual(P.els.btnSdLoad.textContent, t('sdLoadButton'), 'napisy z shared/strings.js');
    assertTrue(!!W.document.querySelector('#fields-card #btn-sd-picker'), 'w kroku 2 jest „🧬 Z danych strukturalnych”');
  }

  {
    click(W, P.els.btnSdLoad);
    await sleep(60);
    const ds = P.state.sd.dataset;
    assertTrue(!!ds && ds.blocks.length >= 10, `wczytano bloki (${ds && ds.blocks.length})`);
    const rows = [...P.els.sdBlocks.querySelectorAll('.ion-sd-block')];
    assertEqual(rows.length, ds.blocks.length, 'lista bloków w panelu');
    assertTrue(rows.some((r) => /JSON-LD · Product/.test(r.textContent)) && rows.some((r) => /Meta\/OpenGraph/.test(r.textContent)), 'typ i źródło na liście');
    assertTrue(rows.some((r) => r.disabled && /błąd/.test(r.textContent)), 'blok z błędem parsowania widoczny i nieaktywny');
    assertTrue(/Bloki: \d+/.test(P.els.sdStatus.textContent) && /window\.__NUXT__/.test(P.els.sdStatus.textContent), `podsumowanie i informacja o pominiętym kodzie JS („${P.els.sdStatus.textContent.slice(0, 80)}…”)`);
    // Product (z opisem zawierającym HTML) — render przez textContent.
    click(W, rows.find((r) => /JSON-LD · Product/.test(r.textContent)));
    assertEqual(P.els.sdTree.querySelectorAll('img, script').length, 0, 'tekst „<img onerror>” ze strony NIE staje się elementem w panelu');
    assertTrue(P.els.sdTree.textContent.includes('<img src=x onerror=alert(1)>'), '… tylko tekstem');
    assertTrue(clickKey(W, P.els.sdTree, ['$', 'offers', '[0]', 'price']), 'klik w węzeł drzewa');
    assertEqual(P.els.sdPath.textContent, 'Product.offers[0].price', 'ścieżka generowana kliknięciem');
    assertEqual(P.els.sdValue.textContent, '1.234', 'podgląd wartości');
    P.els.sdSearch.value = 'Kubek';
    P.els.sdSearch.dispatchEvent(new W.Event('input'));
    await sleep(260);
    assertTrue(/Wyniki: \d+/.test(P.els.sdTree.textContent), 'wyszukiwanie w drzewie');
    click(W, P.els.sdTree.querySelector('.jt-search-hit'));
    assertEqual(P.els.sdPath.textContent, 'Product.name', 'wynik wyszukiwania → ścieżka');
    P.els.sdSearch.value = '';
    P.els.sdSearch.dispatchEvent(new W.Event('input'));
    await sleep(260);

    click(W, P.els.btnSdAddField);
    const f = P.state.recipe.fields[0];
    assertDeepEqual([f.selectorType, f.selector, f.name, P.state.recipe.list.itemSelector], ['struct', 'Product.name', 'name', '@page'], 'pole „ze struktury” dodane; bez listy → „cała strona = jeden wiersz”');
    assertEqual(P.els.fieldsCard.style.display, '', 'krok 2 widoczny');
    const li = P.els.fieldsList.querySelector('li.ion-field-struct');
    assertTrue(!!li && li.querySelector('.field-selector').value === 'Product.name' && !li.querySelector('.field-toggle-xpath'), 'wiersz pola ze ścieżką (bez przełącznika CSS/XPath)');
    assertTrue(!!li.querySelector('.field-type'), 'typy pola dostępne także dla pola ze struktury');
    P.schedulePreview();
    await sleep(420);
    assertEqual(P.state.previewRows && P.state.previewRows[0].name, 'Kubek ceramiczny', 'podgląd na żywo z danych strukturalnych');
    click(W, li.querySelector('.field-verify'));
    await sleep(40);
    assertTrue(/Cała strona/.test(li.querySelector('.field-verify-status').textContent), 'weryfikacja pola (lista @page)');
  }

  suite('panel — lista ze struktury (wiersz = element tablicy) i ścieżki względne');
  {
    const itemList = [...P.els.sdBlocks.querySelectorAll('.ion-sd-block')].find((r) => /ItemList/.test(r.textContent));
    click(W, itemList);
    clickKey(W, P.els.sdTree, ['$', 'itemListElement']);
    assertEqual(P.els.sdPath.textContent, 'ItemList.itemListElement', 'węzeł tablicy');
    assertTrue(!P.els.btnSdSetList.disabled, '„Ustaw jako listę” aktywne dla tablicy');
    await P.onStructSetList();
    assertDeepEqual([P.state.recipe.list.selectorType, P.state.recipe.list.itemSelector, P.state.recipe.list.matchCount], ['struct', 'ItemList.itemListElement[]', 3], 'lista ze struktury ustawiona');
    assertEqual(P.els.listSummary.textContent, t('sdListSummary'), 'opis listy w kroku 1');
    assertTrue(P.els.btnListToggleXpath.disabled, 'przełącznik CSS/XPath wyłączony dla listy ze struktury');
    await P.onStructLoad();
    assertEqual(P.state.sd.active, 'item', 'po wczytaniu: pierwszy element listy (ścieżki względne)');
    clickKey(W, P.els.sdTree, ['$', 'item', 'name']);
    assertEqual(P.els.sdPath.textContent, 'item.name', 'ścieżka WZGLĘDNA do elementu');
    P.onStructAddField();
    const rel = P.state.recipe.fields[P.state.recipe.fields.length - 1];
    assertEqual(rel.selector, 'item.name', 'pole względne dodane');
    const li = [...P.els.fieldsList.querySelectorAll('li.ion-field-struct')].pop();
    await P.verifyStructField(rel, li.querySelector('.field-verify-status'));
    assertTrue(/3\/3/.test(li.querySelector('.field-verify-status').textContent), `weryfikacja na kolejnych elementach („${li.querySelector('.field-verify-status').textContent}”)`);
    P.schedulePreview();
    await sleep(420);
    assertDeepEqual(P.state.previewRows.map((r) => r[rel.name]), ['Kubek A', 'Kubek B', 'Kubek C'], 'podgląd: wiersz na element listy');
    const highlights = mock.sentToTab.filter((m) => m.msg.type === 'ionscrape/set-list-highlight').slice(-1)[0];
    assertEqual(highlights.msg.list, null, 'lista ze struktury nie jest podświetlana na stronie (brak elementów DOM)');
    // Przycisk w kroku 2 otwiera wybór z drzewa zamiast klikania na stronie.
    const before = mock.sentToTab.filter((m) => m.msg.type === 'ionscrape/start-pick-field').length;
    await P.onPickField();
    assertEqual(mock.sentToTab.filter((m) => m.msg.type === 'ionscrape/start-pick-field').length, before, '„Dodaj pole” przy liście ze struktury nie uruchamia wskazywania na stronie');
  }

  suite('panel — zrzut i eksport danych strukturalnych (.json, schowek, CSV/XLSX/JSON/MD)');
  {
    const Ex = W.IonScrape.Export;
    const captured = [];
    const orig = { blob: Ex.downloadBlob, csv: Ex.exportCsv, xlsx: Ex.exportXlsx, json: Ex.exportJson, md: Ex.exportMarkdown };
    Ex.downloadBlob = (blob, name) => captured.push({ f: 'blob', name, size: blob.size });
    Ex.exportCsv = (rows, cols, name) => captured.push({ f: 'csv', rows, cols, name });
    Ex.exportXlsx = (rows, cols, name) => captured.push({ f: 'xlsx', rows, cols, name });
    Ex.exportJson = (rows, name) => captured.push({ f: 'json', rows, name });
    Ex.exportMarkdown = (rows, cols, name) => captured.push({ f: 'md', rows, cols, name });
    click(W, P.els.btnSdJsonAll);
    click(W, [...P.els.sdBlocks.querySelectorAll('.ion-sd-block')].find((r) => /Meta/.test(r.textContent)));
    click(W, P.els.btnSdJsonBlock);
    click(W, P.els.btnSdExportCsv);
    click(W, P.els.btnSdExportXlsx);
    click(W, P.els.btnSdExportJson);
    click(W, P.els.btnSdExportMd);
    Object.assign(Ex, { downloadBlob: orig.blob, exportCsv: orig.csv, exportXlsx: orig.xlsx, exportJson: orig.json, exportMarkdown: orig.md });
    assertDeepEqual(captured.map((c) => c.f), ['blob', 'blob', 'csv', 'xlsx', 'json', 'md'], 'pobranie .json (całość, blok) i eksport spłaszczony tą samą ścieżką');
    assertTrue(/\.json$/.test(captured[0].name) && captured[0].size > captured[1].size, 'cały zestaw większy niż pojedynczy blok');
    assertDeepEqual(captured[2].cols.slice(0, 2), ['Typ', 'Źródło'], 'kolumny Typ/Źródło');
    let copied = null;
    const navDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async (x) => { copied = x; } } } });
    try {
      await P.onStructCopy();
    } finally {
      if (navDesc) Object.defineProperty(globalThis, 'navigator', navDesc);
      else delete globalThis.navigator;
    }
    assertTrue(!!copied && JSON.parse(copied)['og:title'] === 'Kubek ceramiczny', 'kopiowanie JSON bloku do schowka');
  }

  suite('panel — 🎧 podsłuch JSON: wstrzyknięcie MAIN world, lista, filtr, grupowanie, drzewo, cURL');
  {
    click(W, P.els.btnNetStart);
    await sleep(80);
    const hook = scriptCalls.find((c) => c.name === 'mainWorldHook');
    assertTrue(!!hook, 'executeScript z func: mainWorldHook (bez eval tekstu)');
    assertDeepEqual([hook.world, hook.injectImmediately, hook.target.frameIds], ['MAIN', true, [0]], 'world: MAIN, injectImmediately, wybrana ramka');
    assertTrue(W.IonScrape.NetHook.TOKEN_RE.test(hook.args[0]), 'jednorazowy token w argumentach');
    const armMsg = mock.sentToTab.find((m) => m.msg.type === 'ionscrape/net-arm');
    assertEqual(armMsg.msg.token, hook.args[0], 'content script uzbrojony TYM SAMYM tokenem przed wstrzyknięciem');
    assertTrue(P.state.sd.net.active && P.els.btnNetStop.style.display === '', 'stan „aktywny”, przycisk „Zatrzymaj”');
    assertTrue(!W.document.body.innerHTML.includes(hook.args[0]), 'token nie jest wyświetlany w panelu');

    await page.w.eval(`fetch('/api/items?page=1', { headers: { Authorization: 'Bearer PANEL-SEKRET' } }).then(r => r.json())`);
    await page.w.eval(`fetch('/api/items?page=2').then(r => r.json())`);
    await sleep(20);
    await P.refreshNetList();
    assertEqual(P.state.sd.net.entries.length, 2, 'lista przechwyconych odpowiedzi');
    assertTrue(/GET 200 \/api\/items\?page=2/.test(P.els.netList.textContent) && /\{2\}/.test(P.els.netList.textContent), 'wiersz: metoda, status, URL skrócony, liczba kluczy');
    assertTrue(/Podsłuch aktywny/.test(P.els.netStatus.textContent), 'status podsłuchu');
    P.els.netFilter.value = 'UNIKALNA-B';
    await P.refreshNetList();
    assertEqual(P.state.sd.net.entries.length, 2, 'filtr po treści odpowiedzi');
    P.els.netFilter.value = 'nie-ma-takiego';
    await P.refreshNetList();
    assertTrue(P.state.sd.net.entries.length === 0 && P.els.netList.textContent === t('netEmpty'), 'filtr bez trafień');
    P.els.netFilter.value = '';
    P.els.netGroup.checked = true;
    await P.refreshNetList();
    const groups = P.els.netList.querySelectorAll('details.ion-net-group');
    assertTrue(groups.length === 1 && /GET https:\/\/przyklad\.test\/api\/items — 2 odpowiedzi/.test(groups[0].textContent), 'grupowanie po szablonie URL (bez zapytania)');
    P.els.netGroup.checked = false;
    await P.refreshNetList();

    await P.onNetSelect(P.state.sd.net.entries[0].id);
    assertEqual(P.els.netDetail.style.display, '', 'szczegóły odpowiedzi');
    assertTrue(clickKey(W, P.els.netTree, ['$', 'items', '[0]', 'name']), 'klik w drzewie odpowiedzi');
    assertEqual(P.els.netPath.textContent, 'items[0].name', 'ścieżka w odpowiedzi');
    assertEqual(P.els.epRecords.value, 'items[]', 'wykryta ścieżka rekordów');
    assertEqual(P.els.epUrl.value, 'https://przyklad.test/api/items?page={n}', 'szablon adresu z wykrytym parametrem strony');
    assertEqual(P.els.epMode.value, 'page', 'tryb stronicowania „page”');

    let copied = null;
    const navDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async (x) => { copied = x; } } } });
    try {
      await P.onNetCopy('curl');
    } finally {
      if (navDesc) Object.defineProperty(globalThis, 'navigator', navDesc);
      else delete globalThis.navigator;
    }
    assertTrue(/^curl 'https:\/\/przyklad\.test\/api\/items\?page=1'/.test(copied) && !/Authorization|Bearer|PANEL-SEKRET/.test(copied), 'cURL bez nagłówków autoryzacyjnych');

    const Ex = W.IonScrape.Export;
    const origCsv = Ex.exportCsv;
    let csv = null;
    Ex.exportCsv = (rows, cols) => (csv = { rows, cols });
    click(W, P.els.btnNetExportCsv);
    Ex.exportCsv = origCsv;
    assertDeepEqual(csv && [csv.cols, csv.rows.length], [['id', 'name', 'cena'], 2], 'eksport spłaszczonej tablicy rekordów do CSV');
  }

  suite('panel — endpoint JSON jako źródło przepisu (pola z rekordu, podgląd, użycie)');
  {
    const f1 = P.onEpAddField();
    assertDeepEqual(f1 && [f1.name, f1.path], ['name', 'name'], '„➕ Pole z rekordu”: ścieżka względna do rekordu');
    P.onEpAllFields();
    assertDeepEqual(P.state.sd.ep.fields.map((f) => f.path), ['name', 'id', 'cena'], '„Wszystkie pola rekordu” bez duplikatów');
    clickKey(W, P.els.netTree, ['$', 'next']);
    assertEqual(P.onEpAddField(), null, 'węzeł spoza rekordu odrzucony');
    assertTrue(/wewnątrz rekordu/.test(P.els.epStatus.textContent), 'komunikat');
    const fetchesBefore = page.w.__calls.length;
    const prev = await P.onEpPreview();
    assertTrue(!!prev && prev.ok && prev.recordCount === 2, 'podgląd: 1 żądanie endpointu z karty strony');
    assertEqual(page.w.__calls.length - fetchesBefore, 1, 'dokładnie jedno żądanie');
    assertTrue(/UNIKALNA-A/.test(P.els.epPreview.textContent) && P.els.epPreview.querySelectorAll('img,script').length === 0, 'tabela podglądu (textContent)');
    P.els.epUrl.value = 'https://inna.test/api?page={n}';
    assertEqual(P.onEpUse(), null, 'endpoint z innej domeny niż strona — odmowa');
    assertTrue(/tej samej domenie/.test(P.els.epStatus.textContent), 'komunikat o domenie');
    P.els.epUrl.value = 'https://przyklad.test/api/items?page={n}';
    P.els.epMaxPages.value = '3';
    const r = P.onEpUse();
    assertDeepEqual([r.source, r.endpoint.paging.mode, r.endpoint.paging.maxPages, r.fields.length, r.list.selectorType], ['endpoint', 'page', 3, 3, 'struct'], 'przepis „endpoint” wczytany jako bieżący');
    assertEqual(P.els.listSummary.textContent, t('sdEndpointListSummary'), 'krok 1 opisuje źródło endpoint');
    assertEqual(P.els.fieldsList.querySelectorAll('li.ion-field-struct').length, 3, 'pola endpointu w kroku 2 (typy/walidacja jak zwykłe pola)');
    const run = P.buildRecipeForRun();
    assertTrue(run.endpoint.url.includes('{n}') && run.fields.every((f) => f.selectorType === 'struct'), 'postać uruchomieniowa dla service workera');
    const saved = P.cloneRecipeForSave();
    assertTrue(!JSON.stringify(saved).includes('UNIKALNA'), 'zapisany przepis zawiera tylko adres/ścieżki — bez danych odpowiedzi');
    assertTrue(!JSON.stringify(mock.storage.local).includes('UNIKALNA') && !JSON.stringify(mock.storage.session).includes('UNIKALNA'), 'przechwycone odpowiedzi nie trafiają do chrome.storage');
  }

  suite('panel — zatrzymanie podsłuchu i „od początku” (przeładowanie)');
  {
    click(W, P.els.btnNetStop);
    await sleep(40);
    const stop = scriptCalls.find((c) => c.name === 'mainWorldStop');
    assertTrue(!!stop && stop.world === 'MAIN', 'stop: executeScript(mainWorldStop) w MAIN world');
    assertTrue(page.w.fetch === page.w.__nativeFetch, 'oryginalne fetch strony przywrócone');
    assertTrue(/przywrócono oryginalne/.test(P.els.netStatus.textContent), 'komunikat o przywróceniu');
    assertTrue(!P.state.sd.net.active && P.els.btnNetStart.style.display === '', 'stan „wyłączony”');

    let reloaded = 0;
    mock.api.tabs.reload = ((orig) => async (id) => {
      reloaded++;
      return orig(id);
    })(mock.api.tabs.reload);
    const calls0 = scriptCalls.length;
    const res = await P.onNetStart({ reload: true });
    assertTrue(!!res && reloaded === 1, 'przeładowanie karty');
    const early = scriptCalls.slice(calls0).find((c) => c.name === 'mainWorldHook');
    assertTrue(!!early && early.injectImmediately && early.world === 'MAIN', 'hook wstrzyknięty przy „loading” z injectImmediately');
    assertTrue(P.state.sd.net.active, 'podsłuch aktywny po przeładowaniu');
    await P.onNetStop();

    P.state.sd.frameId = 7;
    const fr = await P.onNetStart({ reload: true });
    assertTrue(fr === null && P.els.netStatus.textContent === t('netErrorFrameReload'), '„od początku” w ramce ≠ główna — odmowa z komunikatem');
    P.state.sd.frameId = null;
  }

  suite('panel — pole ze struktury podstrony (krok 4)');
  {
    P.state.recipe = P.normalizeRecipe({ list: { itemSelector: '#lista > li.it', selectorType: 'css' }, fields: [{ name: 'link', selector: 'url', selectorType: 'struct', type: 'url' }] });
    P.renderAll();
    assertEqual(P.els.detailCard.style.display, '', 'pole ze struktury typu URL może być linkiem do podstron');
    P.els.detailStructPath.value = 'Product.offers.price';
    const f = P.onAddDetailStructField();
    assertDeepEqual(f && [f.selectorType, f.selector], ['struct', 'Product.offers.price'], 'pole z danych strukturalnych podstrony');
    P.els.detailStructPath.value = 'x.__proto__';
    assertEqual(P.onAddDetailStructField(), null, 'niebezpieczna ścieżka odrzucona');
  }

  ctx.cleanup();
};
