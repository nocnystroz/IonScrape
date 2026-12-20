/*
 * Test "smoke" panelu narzędzia: ładuje PRAWDZIWY popup.html wraz ze wszystkimi
 * modułami do jsdom, na zamockowanym API Chrome, i sprawdza że aplikacja
 * startuje oraz że interakcje z UI poprawnie zmieniają stan.
 *
 * Nie zastępuje testu w prawdziwej przeglądarce, ale wyłapuje to, czego nie
 * wykryje sprawdzenie składni: literówki w nazwach funkcji między modułami,
 * brakujące elementy DOM, zerwane referencje po refaktoryzacji.
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const { suite, assertEqual, assertDeepEqual, assertTrue, check } = require('./helpers');
const { makeI18n } = require('./i18nMock');

const ROOT = path.join(__dirname, '..');

// Minimalna atrapa API Chrome — tylko to, czego popup faktycznie używa.
function makeChromeMock(overrides = {}) {
  const sentToTab = [];
  const storage = {
    local: { ionscrape_privacy_accepted: true, ...(overrides.initialLocalStorage || {}) },
    session: {},
  };
  const tabsById = overrides.tabsById || null;
  const zoom = { factor: 1 };
  const messageListeners = [];
  const tabsOnRemovedListeners = [];
  const tabsOnUpdatedListeners = [];
  let nextCreatedTabId = 100;
  const createdTabs = {};
  const sentToRuntime = [];
  let activeTabId = tabsById ? Number(Object.keys(tabsById)[0]) : 1;
  const currentTab = () =>
    tabsById ? tabsById[activeTabId] : { id: 1, url: 'https://przyklad.test/lista' };

  return {
    sentToTab,
    sentToRuntime,
    storage,
    messageListeners,
    setActiveTab: (id) => { activeTabId = id; },
    zoom,
    tabsOnRemovedListeners,
    createdTabs,
    fireTabRemoved: (tabId) => { for (const fn of tabsOnRemovedListeners) fn(tabId); },
    api: {
      // chrome.i18n z PRAWDZIWYCH plików _locales (overrides.lang: 'pl' | 'en').
      i18n: makeI18n(overrides.lang || 'pl'),
      runtime: {
        onMessage: { addListener: (fn) => messageListeners.push(fn) },
        lastError: null,
        getManifest: () => ({ version: '0.0.0-test' }),
        getURL: (p) => `chrome-extension://test/${p}`,
        // Wiadomości do service workera (TASK_START itp.) — odpowiedź sterowana
        // z testu przez overrides.onRuntimeMessage (może być async).
        sendMessage: (msg, cb) => {
          sentToRuntime.push(msg);
          const responder = overrides.onRuntimeMessage || (() => undefined);
          Promise.resolve(responder(msg)).then((res) => cb && cb(res));
        },
      },
      tabs: {
        get: async (id) => {
          if (tabsById) {
            if (!tabsById[id]) throw new Error('brak karty');
            return tabsById[id];
          }
          return { id, url: 'https://przyklad.test/lista' };
        },
        query: async () => [currentTab()],
        // Zwraca świeży id i NATYCHMIAST (async) symuluje zakończenie
        // ładowania — bez tego waitForTabComplete() czekałby realnie do
        // swojego 15-sekundowego timeoutu, bo mock nigdy sam z siebie nie
        // "kończy ładowania" żadnej karty.
        create: async (opts) => {
          const id = nextCreatedTabId++;
          createdTabs[id] = { id, url: opts && opts.url, active: !!(opts && opts.active) };
          // setTimeout (makrotaska), NIE Promise.resolve().then() (mikrotaska):
          // ta ostatnia kończyłaby się PRZED tym, jak wywołujący zdąży
          // zarejestrować listener w waitForTabComplete (który rejestruje się
          // synchronicznie zaraz po odebraniu {id} z tego await) — listener
          // przegapiałby zdarzenie i realnie czekał do pełnego,
          // 15-sekundowego timeoutu. Zaobserwowane: testy spowolniały z <1s
          // do ~49s, mimo że wszystkie przechodziły.
          setTimeout(() => {
            for (const fn of [...tabsOnUpdatedListeners]) fn(id, { status: 'complete' }, createdTabs[id]);
          }, 0);
          return { id };
        },
        remove: async (id) => { delete createdTabs[id]; },
        // Przeładowanie karty: „loading”, potem „complete” (podsłuch „od początku”).
        reload: async (id) => {
          if (overrides.onReload) overrides.onReload(id);
          setTimeout(() => {
            for (const fn of [...tabsOnUpdatedListeners]) fn(id, { status: 'loading' });
            setTimeout(() => {
              for (const fn of [...tabsOnUpdatedListeners]) fn(id, { status: 'complete' });
            }, 5);
          }, 0);
        },
        // Sygnatura jak w Chrome: (tabId, message, options?, callback).
        sendMessage: (tabId, msg, opts, cb) => {
          if (typeof opts === 'function') {
            cb = opts;
            opts = {};
          }
          sentToTab.push({ tabId, msg, frameId: (opts && opts.frameId) || 0 });
          const responder = overrides.onTabMessage || (() => ({ ok: true }));
          const res = responder(msg, tabId, (opts && opts.frameId) || 0);
          if (cb) Promise.resolve(res).then((r) => cb(r));
        },
        onUpdated: {
          addListener: (fn) => tabsOnUpdatedListeners.push(fn),
          removeListener: (fn) => {
            const i = tabsOnUpdatedListeners.indexOf(fn);
            if (i >= 0) tabsOnUpdatedListeners.splice(i, 1);
          },
        },
        onRemoved: { addListener: (fn) => { tabsOnRemovedListeners.push(fn); } },
        setZoom: async (tabId, factor) => { zoom.factor = factor; },
        getZoom: async () => zoom.factor,
      },
      scripting: {
        insertCSS: async () => {},
        executeScript: async (opts) => (overrides.onExecuteScript ? overrides.onExecuteScript(opts) : undefined),
      },
      permissions: {
        contains: (perms, cb) => cb(overrides.approved !== false),
        request: (perms, cb) => cb(true),
        remove: (perms, cb) => cb(true),
        getAll: (cb) => cb({ origins: [] }),
        onAdded: { addListener() {} },
        onRemoved: { addListener() {} },
      },
      storage: {
        local: {
          get: (keys, cb) => cb(storage.local),
          set: (obj, cb) => { Object.assign(storage.local, obj); cb && cb(); },
          remove: (keys, cb) => cb && cb(),
        },
        session: {
          get: (keys, cb) => cb(storage.session),
          set: async (obj) => { Object.assign(storage.session, obj); },
          remove: async () => {},
        },
        onChanged: { addListener() {} },
      },
      downloads: { download: () => {} },
      windows: { create: async () => ({ id: 1, tabs: [{ id: 2 }] }), get: async () => ({}), update: async () => {}, onRemoved: { addListener() {} } },
      action: { onClicked: { addListener() {} } },
      sidePanel: { setPanelBehavior: async () => {}, open: async () => {} },
    },
  };
}

// Ładuje popup.html i wszystkie jego skrypty (poza ciężką biblioteką XLSX)
// w kolejności zadeklarowanej w HTML — czyli dokładnie tak, jak zrobi to
// przeglądarka.
async function bootPopup(overrides) {
  const html = fs.readFileSync(path.join(ROOT, 'popup/popup.html'), 'utf8');
  // Bez ?tabId= — czyli tak, jak działa panel boczny: sam ustala kartę
  // docelową jako aktualnie aktywną.
  const dom = new JSDOM(html, {
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    url: (overrides && overrides.url) || 'chrome-extension://test/popup/popup.html',
  });
  const { window } = dom;
  const mock = makeChromeMock(overrides || {});
  window.chrome = mock.api;

  const scriptPaths = [...window.document.querySelectorAll('script')]
    .map((s) => s.getAttribute('src'))
    .filter((src) => src && !src.includes('xlsx.full.min.js'));

  // Atrapa XLSX (prawdziwa biblioteka to ~900 KB, nieistotna dla tego testu).
  window.XLSX = { utils: { json_to_sheet: () => ({}), book_new: () => ({}), book_append_sheet: () => {} }, write: () => new ArrayBuffer(0) };

  // Skrypty wtyczki odwołują się do globalnych identyfikatorów (`window`,
  // `document`, `chrome`, a moduły popupu także do `IonScrape`/`IonLayout`,
  // które wcześniejsze skrypty dopisały do `window`). W przeglądarce
  // rozwiązują się one przez obiekt globalny, więc tutaj też musimy wystawić
  // je na obiekt globalny procesu — inaczej dostalibyśmy ReferenceError.
  const injected = ['window', 'document', 'chrome', 'XLSX', 'location', 'URLSearchParams', 'Event', 'MutationObserver', 'CSS'];
  const saved = {};
  for (const name of injected) saved[name] = globalThis[name];
  globalThis.window = window;
  globalThis.document = window.document;
  globalThis.chrome = mock.api;
  globalThis.XLSX = window.XLSX;
  globalThis.location = window.location;
  globalThis.URLSearchParams = window.URLSearchParams;
  globalThis.Event = window.Event;
  globalThis.MutationObserver = window.MutationObserver;
  globalThis.CSS = window.CSS || { escape: (s) => String(s) };

  for (const src of scriptPaths) {
    const code = fs.readFileSync(path.resolve(path.join(ROOT, 'popup'), src), 'utf8');
    // Zwendorowane biblioteki (Turndown, Readability) deklarują globalne
    // `var` na najwyższym poziomie — w przeglądarce stają się one
    // właściwościami `window`. window.eval jsdom wykonuje kod w kontekście
    // okna, więc odtwarza dokładnie to zachowanie (new Function zamknąłby
    // je w zasięgu funkcji).
    if (src.includes('/lib/')) {
      window.eval(code);
      continue;
    }
    // Po każdym skrypcie przenosimy świeżo utworzone przestrzenie nazw na
    // obiekt globalny, żeby kolejne skrypty widziały je "gołym" nazwiskiem.
    new Function(code)();
    for (const ns of ['IonScrape', 'IonLayout', 'IonPopup']) {
      if (window[ns]) globalThis[ns] = window[ns];
    }
  }

  // NIE odpalamy ręcznie 'DOMContentLoaded' — jsdom robi to samo, dokładnie
  // raz, w trakcie parsowania dokumentu (potwierdzone eksperymentalnie).
  // Ręczny dispatch + naturalne odpalenie jsdom razem powodowały PODWÓJNĄ
  // inicjalizację aplikacji (dwa równoległe drzewa DOM w jednym dokumencie:
  // jedno od dispatcha ręcznego, drugie od natywnego, oba złapane przez ten
  // sam listener zarejestrowany synchronicznie w pętli ładowania skryptów
  // powyżej — synchroniczna pętla gwarantuje rejestrację PRZED jakimkolwiek
  // yield, więc żadne odpalenie nie mogło zostać przegapione). Było to
  // niegroźne dla większości asercji (zawsze operowały na tym samym,
  // "drugim" zestawie elementów, bo P.els jest nadpisywane przy każdej
  // inicjalizacji), ale ujawniło się jako fałszywy brak zniknięcia bramki
  // prywatności — osierocone PIERWSZE drzewo nigdy nie było czyszczone przez
  // startApp() wywołane na DRUGIM mainSlot. Samo czekanie wystarcza, bo
  // natywne odpalenie kończy się w praktyce w ciągu pojedynczych ms.
  await new Promise((r) => setTimeout(r, 80));

  // Globalne zostają zainstalowane, dopóki test ich używa (kod modułów woła
  // `document` przy każdej interakcji) — sprzątamy dopiero przez cleanup().
  const cleanup = () => {
    for (const name of [...injected, 'IonScrape', 'IonLayout', 'IonPopup']) {
      if (saved[name] === undefined) delete globalThis[name];
      else globalThis[name] = saved[name];
    }
  };
  // Symuluje to, co robi background.js przy przełączeniu aktywnej karty.
  const switchToTab = async (tabId) => {
    mock.setActiveTab(tabId);
    for (const fn of mock.messageListeners) {
      fn({ type: window.IonScrape.MSG.SET_TARGET_TAB, tabId });
    }
    await new Promise((r) => setTimeout(r, 60));
  };

  return { dom, window, mock, P: window.IonPopup, cleanup, switchToTab };
}

module.exports = async function run() {
  suite('popup — start aplikacji i spójność modułów');

  let ctx;
  try {
    ctx = await bootPopup();
    check(true, 'aplikacja startuje bez wyjątku');
  } catch (err) {
    check(false, 'aplikacja startuje bez wyjątku', err.message);
    return;
  }

  const { window, P } = ctx;

  // Wszystkie funkcje, które popup.js i moduły wołają nawzajem przez IonPopup.
  const EXPECTED_API = [
    'emptyRecipe', 'normalizeRecipe', 'saveDraft', 'sendToTab', 'sendToSpecificTab',
    'ensureContentInjected', 'ensureContentInjectedOnTab', 'waitForTabComplete',
    'listSelectorValue', 'fieldSelectorValue', 'paginationSelectorValue',
    'buildRecipeForRun', 'cloneRecipeForSave', 'setPicking', 'clearPicking',
    'loadRecipes', 'renderRecipeBar', 'onLoadRecipe', 'checkRecipeHealth', 'onDeleteRecipe', 'onSaveRecipe',
    'onPickContainer', 'onAutoDetect', 'renderAutoDetectResults', 'applyContainerResult',
    'renderListSummary', 'recountListMatches',
    'onPickField', 'applyFieldResult', 'renderFieldsList',
    'onPickPagination', 'applyPaginationResult', 'renderPaginationSelectorRow',
    'renderDetailCardVisibility', 'renderDetailFieldsList', 'onAddDetailField',
    'onCloseDetailPreview', 'renderDetailRunOptions', 'bindDetailEvents',
    'bindPaginationEvents', 'renderPaginationOptions', 'renderPatternPreview', 'onSuggestPattern',
    'refreshFrames', 'renderFrameSelect', 'onFrameChange',
    'onRerunRecipe', 'mountScheduleForm', 'renderScheduleForm', 'sendToBackground', 'onPauseResume',
    'schedulePreview', 'renderPreviewTable', 'onRun', 'renderRunStatus', 'onStop',
    'refreshListHighlight', 'resetWorkspace', 'previewListHighlight', 'endPreviewListHighlight',
    'setPageZoom', 'readPageZoom',
    'checkExistingJob', 'exportRows', 'renderAll',
    'transformRowMarkup', 'wireTransformRow', 'defaultTransform',
    'renderMarkdownCard', 'resetMarkdown', 'onMarkdownPickElement', 'onMarkdownPage',
    'onMarkdownDownload', 'onMarkdownCopy', 'copyTextToClipboard', 'onOpenInJina', 'bindMarkdownEvents',
    'loadForTab', 'renderCaptureCard', 'renderCaptureFrameSelect', 'runShot', 'runPrint',
    'onShotPage', 'onShotPick', 'onShotFrame', 'onPrintPage', 'onPrintPick', 'onPrintFrame', 'onCaptureCancel',
    'handleCaptureAction', 'resumePendingCapture', 'consumePendingCapture', 'bindCaptureEvents',
    'readBatchSettings', 'syncRecipeUrlList', 'renderBatchForm', 'onBatchOpen', 'onBatchLoadFile', 'onBatchFileChosen',
    'checkBatchList', 'requestBatchConsent', 'onBatchStart', 'onBatchPauseResume', 'onBatchCancel', 'onBatchRetry',
    'renderBatchButtons', 'renderBatchTable', 'refreshBatchItems', 'checkExistingBatch', 'resetBatch', 'exportBatchRows',
    'bindBatchEvents',
  ];
  const missing = EXPECTED_API.filter((name) => typeof P[name] !== 'function');
  check(missing.length === 0, 'wszystkie funkcje współdzielone między modułami są zdefiniowane', missing.join(', '));

  // Każdy element z cache musi faktycznie istnieć w popup.html — literówka
  // w selektorze dawałaby tu null i wysypywała UI dopiero w trakcie użycia.
  const nullEls = Object.keys(P.els).filter((k) => !P.els[k]);
  check(nullEls.length === 0, 'wszystkie elementy DOM z cache istnieją w popup.html', nullEls.join(', '));

  assertTrue(P.state.domainApproved, 'zatwierdzona domena jest rozpoznana przy starcie');
  assertEqual(P.state.hostname, 'przyklad.test', 'nazwa hosta karty docelowej jest odczytana');

  suite('popup — interakcje z UI zmieniają stan przepisu');

  {
    // Wybór kontenera listy odsłania kolejne kroki.
    P.applyContainerResult({ itemSelector: 'li.p', itemSelectorXPath: '//li', matchCount: 7, snippetHtml: '' });
    assertEqual(P.state.recipe.list.itemSelector, 'li.p', 'wybór kontenera zapisuje selektor');
    assertEqual(P.els.fieldsCard.style.display, '', 'wybór kontenera odsłania krok "pola"');
    assertTrue(P.els.listMatchCount.textContent.includes('7'), 'liczba dopasowań jest pokazana');
  }

  {
    P.applyFieldResult({ selector: 'span.t', selectorXPath: './/span', snippetHtml: '' });
    assertEqual(P.state.recipe.fields.length, 1, 'dodanie pola trafia do przepisu');
    assertEqual(P.els.fieldsList.children.length, 1, 'dodane pole jest wyrenderowane na liście');

    // Zmiana nazwy pola w UI musi zmienić stan.
    const nameInput = P.els.fieldsList.querySelector('.field-name');
    nameInput.value = 'tytul';
    nameInput.dispatchEvent(new window.Event('input'));
    assertEqual(P.state.recipe.fields[0].name, 'tytul', 'edycja nazwy pola aktualizuje przepis');

    // Przełącznik CSS/XPath.
    P.els.fieldsList.querySelector('.field-toggle-xpath').dispatchEvent(new window.Event('click'));
    assertEqual(P.state.recipe.fields[0].selectorType, 'xpath', 'przełącznik CSS/XPath działa');
    assertEqual(P.els.fieldsList.querySelector('.field-selector').value, './/span', 'pole selektora pokazuje wariant XPath');
  }

  {
    // Krok "dane z podstron" pojawia się dopiero, gdy istnieje pole typu href.
    assertEqual(P.els.detailCard.style.display, 'none', 'krok "dane z podstron" ukryty bez pola z linkiem');
    P.state.recipe.fields[0].attribute = 'href';
    P.renderDetailCardVisibility();
    assertEqual(P.els.detailCard.style.display, '', 'krok "dane z podstron" pojawia się po dodaniu pola href');
    assertEqual(P.state.recipe.detail.linkFieldName, 'tytul', 'pole z linkiem jest wybrane automatycznie');
  }

  {
    // Deduplikacja: checkbox musi realnie zmieniać przepis (wcześniej była
    // martwym kodem bez UI).
    P.els.dedupeEnabled.checked = false;
    P.els.dedupeEnabled.dispatchEvent(new window.Event('change'));
    assertEqual(P.state.recipe.dedupe.enabled, false, 'checkbox deduplikacji zmienia przepis');
  }

  {
    // Limity paginacji muszą być przycinane do dozwolonego zakresu.
    P.els.paginationMax.value = '99999';
    P.els.paginationMax.dispatchEvent(new window.Event('input'));
    assertEqual(P.state.recipe.pagination.maxPages, 300, 'zbyt duży limit stron jest przycinany');
  }

  {
    // buildRecipeForRun spłaszcza selektory do aktywnego wariantu.
    P.state.recipe.fields[0].selectorType = 'css';
    const forRun = P.buildRecipeForRun();
    assertEqual(forRun.fields[0].selector, 'span.t', 'przepis do uruchomienia zawiera aktywny selektor');
    assertTrue(forRun.fields[0].selectorXPath === undefined, 'przepis do uruchomienia nie zawiera nieaktywnego wariantu');

    // cloneRecipeForSave zachowuje OBA warianty (regresja: ginął nieaktywny).
    const forSave = P.cloneRecipeForSave();
    assertEqual(forSave.fields[0].selector, 'span.t', 'zapis przepisu zachowuje selektor CSS');
    assertEqual(forSave.fields[0].selectorXPath, './/span', 'zapis przepisu zachowuje też wariant XPath');
  }

  suite('popup — eksport');

  {
    // Regresja: kolumny brane tylko z pierwszego wiersza gubiły pola obecne
    // wyłącznie w dalszych wierszach (np. dociągnięte z podstrony).
    const captured = [];
    window.IonScrape.Export.exportCsv = (rows, cols) => captured.push(cols);
    P.state.job = { jobId: 'x', rows: [{ a: '1' }, { a: '2', zPodstrony: 'X' }] };
    P.exportRows('csv');
    assertTrue(
      captured[0] && captured[0].includes('zPodstrony'),
      'eksport uwzględnia kolumny występujące dopiero w dalszych wierszach'
    );
  }

  ctx.cleanup();

  // ---------- Panel boczny: podążanie za aktywną kartą ----------

  suite('popup (panel boczny) — przełączanie kart');

  {
    const tabs = {
      1: { id: 1, url: 'https://pierwsza.test/lista' },
      2: { id: 2, url: 'https://druga.test/inna' },
    };
    const ctx2 = await bootPopup({ tabsById: tabs });
    const P2 = ctx2.P;

    assertEqual(P2.state.hostname, 'pierwsza.test', 'panel startuje na aktywnej karcie');

    // Zbuduj przepis na pierwszej karcie…
    P2.applyContainerResult({ itemSelector: 'li.a', itemSelectorXPath: '//li', matchCount: 3, snippetHtml: '' });
    P2.applyFieldResult({ selector: 'span', selectorXPath: './/span', snippetHtml: '' });
    assertEqual(P2.state.recipe.fields.length, 1, 'przepis zbudowany na pierwszej karcie');

    // …a potem przełącz kartę tak, jak zrobi to background.js.
    await ctx2.switchToTab(2);
    assertEqual(P2.state.hostname, 'druga.test', 'panel podąża za nową aktywną kartą');
    assertEqual(
      P2.state.recipe.fields.length,
      0,
      'przepis poprzedniej karty NIE przenosi się na nową (brak wycieku między stronami)'
    );
    assertEqual(P2.state.recipe.list, null, 'kontener listy jest zresetowany po zmianie karty');

    ctx2.cleanup();
  }

  // ---------- Strona, której adresu jeszcze nie wolno nam odczytać ----------

  suite('popup — brak dostępu do adresu karty');

  {
    // Chrome ukrywa tab.url, dopóki nie mamy host permission ani świeżego
    // grantu activeTab. To NIE znaczy "strona niewspierana" — użytkownik ma
    // po prostu kliknąć ikonę. Regresja: pokazywaliśmy tu mylący komunikat
    // "Ta strona (np. chrome://, Web Store) nie obsługuje scrapowania".
    const ctx3 = await bootPopup({ tabsById: { 1: { id: 1 } } }); // brak pola url
    const banner = ctx3.P.els.domainBanner.textContent;
    assertTrue(
      banner.includes('Kliknij ikonę IonScrape'),
      'brak dostępu do adresu prosi o kliknięcie ikony, zamiast twierdzić że strona jest niewspierana'
    );
    assertTrue(!banner.includes('nie obsługuje scrapowania'), 'nie pokazuje mylącego komunikatu o niewspieranej stronie');
    ctx3.cleanup();
  }

  {
    // Strona faktycznie niewspierana (chrome://) nadal ma swój komunikat.
    const ctx4 = await bootPopup({ tabsById: { 1: { id: 1, url: 'chrome://extensions' } } });
    assertTrue(
      ctx4.P.els.domainBanner.textContent.includes('nie obsługuje scrapowania'),
      'chrome:// nadal jest rozpoznawane jako strona niewspierana'
    );
    ctx4.cleanup();
  }

  // ---------- Weryfikacja pola na kolejnych elementach listy ----------

  suite('popup — weryfikacja selektora na kolejnych elementach');

  {
    // Odpowiedzi content scriptu na VERIFY_FIELD sterujemy z testu.
    let verifyResponse = null;
    const ctxV = await bootPopup({
      onTabMessage: (msg) => {
        if (msg.type === 'ionscrape/verify-field') return verifyResponse;
        if (msg.type === 'ionscrape/count-matches') return { count: 5 };
        return { ok: true, rows: [] };
      },
    });
    const PV = ctxV.P;

    PV.applyContainerResult({ itemSelector: 'li.p', itemSelectorXPath: '//li', matchCount: 5, snippetHtml: '' });
    PV.applyFieldResult({ selector: 'span.a', selectorXPath: './/span', snippetHtml: '' });

    const row = PV.els.fieldsList.querySelector('.ion-field-row');
    const verifyBtn = row.querySelector('.field-verify');
    const verifyStatus = row.querySelector('.field-verify-status');

    assertTrue(verifyBtn && verifyBtn.style.display !== 'none', 'przycisk weryfikacji jest widoczny, gdy lista ma >1 element');
    assertTrue(verifyBtn.textContent.includes('1/3'), 'przycisk pokazuje postęp weryfikacji (1/3)');

    // Przypadek 1: selektor potwierdzony na kolejnym elemencie bez zmian.
    verifyResponse = { verified: true, generalized: false, selectorType: 'css', selector: 'span.a', snippetHtml: '' };
    verifyBtn.onclick();
    await new Promise((r) => setTimeout(r, 40));

    assertEqual(PV.state.recipe.fields[0].verifiedUpTo, 2, 'potwierdzenie zwiększa licznik zweryfikowanych elementów');
    assertEqual(PV.state.recipe.fields[0].verifyStatus, 'ok', 'status pola to "potwierdzone"');
    assertTrue(verifyStatus.textContent.includes('Potwierdzone elementy: 2'), 'UI pokazuje potwierdzenie');
    assertEqual(PV.state.recipe.fields[0].selector, 'span.a', 'potwierdzony selektor pozostaje bez zmian');

    // Przypadek 2: selektor NIE generalizuje się — mechanizm go uogólnia.
    verifyResponse = {
      verified: true,
      generalized: true,
      selectorType: 'css',
      selector: 'span:nth-of-type(2)',
      snippetHtml: '',
    };
    row.querySelector('.field-verify').onclick();
    await new Promise((r) => setTimeout(r, 40));

    assertEqual(
      PV.state.recipe.fields[0].selector,
      'span:nth-of-type(2)',
      'selektor jest UOGÓLNIONY, gdy pierwotny nie pasował do kolejnego elementu'
    );
    assertEqual(PV.state.recipe.fields[0].verifiedUpTo, 3, 'licznik rośnie po drugiej weryfikacji');
    assertEqual(
      row.querySelector('.field-selector').value,
      'span:nth-of-type(2)',
      'pole edycji selektora pokazuje nową, uogólnioną wartość'
    );

    // Po osiągnięciu limitu próbek przycisk znika.
    assertEqual(row.querySelector('.field-verify').style.display, 'none', 'po 3 potwierdzeniach przycisk weryfikacji znika');

    // Przypadek 3: kliknięcie tego samego elementu co źródłowy.
    PV.state.recipe.fields[0].verifiedUpTo = 1;
    PV.renderFieldsList();
    const row2 = PV.els.fieldsList.querySelector('.ion-field-row');
    verifyResponse = { sameAsOriginal: true };
    row2.querySelector('.field-verify').onclick();
    await new Promise((r) => setTimeout(r, 40));
    assertTrue(
      row2.querySelector('.field-verify-status').textContent.includes('ten sam element'),
      'kliknięcie tego samego elementu daje czytelny komunikat zamiast fałszywego potwierdzenia'
    );
    assertEqual(PV.state.recipe.fields[0].verifiedUpTo, 1, 'kliknięcie tego samego elementu NIE zwiększa licznika');

    ctxV.cleanup();
  }

  // ---------- Trwałe podświetlenie wybranej listy ----------

  suite('popup — podświetlenie wybranej listy na stronie');

  {
    const highlightCalls = [];
    const ctxH = await bootPopup({
      onTabMessage: (msg) => {
        if (msg.type === 'ionscrape/set-list-highlight') {
          highlightCalls.push(msg.list);
          return { shown: msg.list ? 3 : 0 };
        }
        if (msg.type === 'ionscrape/count-matches') return { count: 3 };
        return { ok: true, rows: [] };
      },
    });
    const PH = ctxH.P;

    PH.applyContainerResult({ itemSelector: 'li.p', itemSelectorXPath: '//li', matchCount: 3, snippetHtml: '' });
    await new Promise((r) => setTimeout(r, 20));
    assertTrue(
      highlightCalls.length > 0 && highlightCalls.at(-1) && highlightCalls.at(-1).itemSelector === 'li.p',
      'wybranie listy włącza jej podświetlenie na stronie'
    );

    // Wyłączenie checkboxem musi zgasić podświetlenie.
    PH.els.highlightList.checked = false;
    PH.els.highlightList.dispatchEvent(new ctxH.window.Event('change'));
    await new Promise((r) => setTimeout(r, 20));
    assertEqual(highlightCalls.at(-1), null, 'odznaczenie opcji gasi podświetlenie');

    // Ponowne włączenie przywraca je.
    PH.els.highlightList.checked = true;
    PH.els.highlightList.dispatchEvent(new ctxH.window.Event('change'));
    await new Promise((r) => setTimeout(r, 20));
    assertTrue(highlightCalls.at(-1) && highlightCalls.at(-1).itemSelector === 'li.p', 'ponowne zaznaczenie przywraca podświetlenie');

    // Reset musi je zgasić (inaczej ramki zostałyby na stronie po wyczyszczeniu).
    PH.els.btnReset.dispatchEvent(new ctxH.window.Event('click'));
    await new Promise((r) => setTimeout(r, 40));
    assertEqual(highlightCalls.at(-1), null, '"Zacznij od nowa" gasi podświetlenie na stronie');

    ctxH.cleanup();
  }

  // ---------- Podgląd kandydata z auto-wykrywania + zoom ----------

  suite('popup — podgląd kandydata z auto-wykrywania na żywo');

  {
    const highlightCalls = [];
    const candidates = [
      { itemSelector: 'div.card', matchCount: 12, sampleText: 'Produkt A' },
      { itemSelector: 'li.row', matchCount: 4, sampleText: 'Wiersz 1' },
    ];
    const ctxA = await bootPopup({
      onTabMessage: (msg) => {
        if (msg.type === 'ionscrape/set-list-highlight') {
          highlightCalls.push(msg.list ? msg.list.itemSelector : null);
          return { shown: 1 };
        }
        if (msg.type === 'ionscrape/auto-detect-lists') return { candidates };
        if (msg.type === 'ionscrape/count-matches') return { count: 12 };
        return { ok: true, rows: [] };
      },
    });
    const PA = ctxA.P;

    await PA.onAutoDetect();
    const buttons = PA.els.autoDetectResults.querySelectorAll('.ion-auto-detect-candidate');
    assertEqual(buttons.length, 2, 'auto-wykrywanie pokazuje listę kandydatów');

    // Najechanie na kandydata podświetla go na stronie przed kliknięciem.
    buttons[1].dispatchEvent(new ctxA.window.Event('mouseenter'));
    await new Promise((r) => setTimeout(r, 20));
    assertEqual(highlightCalls.at(-1), 'li.row', 'najechanie na kandydata podświetla WŁAŚNIE JEGO na stronie');

    buttons[0].dispatchEvent(new ctxA.window.Event('mouseenter'));
    await new Promise((r) => setTimeout(r, 20));
    assertEqual(highlightCalls.at(-1), 'div.card', 'najechanie na innego kandydata przełącza podświetlenie');

    // Zjechanie myszą przywraca stan faktycznie wybrany (tu: brak listy).
    buttons[0].dispatchEvent(new ctxA.window.Event('mouseleave'));
    await new Promise((r) => setTimeout(r, 20));
    assertEqual(highlightCalls.at(-1), null, 'zjechanie myszą przywraca podświetlenie faktycznego wyboru');

    // Kliknięcie wybiera kandydata i podświetla go już na stałe.
    buttons[0].dispatchEvent(new ctxA.window.Event('click'));
    await new Promise((r) => setTimeout(r, 30));
    assertEqual(PA.state.recipe.list.itemSelector, 'div.card', 'kliknięcie kandydata ustawia go jako kontener listy');
    assertEqual(highlightCalls.at(-1), 'div.card', 'po wyborze podświetlenie zostaje na wybranej liście');

    ctxA.cleanup();
  }

  suite('popup — suwak powiększenia strony');

  {
    const ctxZ = await bootPopup();
    const PZ = ctxZ.P;

    assertEqual(PZ.els.zoomValue.textContent, '100%', 'suwak startuje ze rzeczywistym powiększeniem karty');

    PZ.els.zoomSlider.value = '150';
    PZ.els.zoomSlider.dispatchEvent(new ctxZ.window.Event('input'));
    await new Promise((r) => setTimeout(r, 20));
    assertEqual(ctxZ.mock.zoom.factor, 1.5, 'przesunięcie suwaka zmienia powiększenie karty');
    assertEqual(PZ.els.zoomValue.textContent, '150%', 'etykieta pokazuje aktualną wartość');

    PZ.els.btnZoomReset.dispatchEvent(new ctxZ.window.Event('click'));
    await new Promise((r) => setTimeout(r, 20));
    assertEqual(ctxZ.mock.zoom.factor, 1, 'przycisk ⟲ przywraca 100%');

    // Wartości spoza zakresu muszą być przycięte, nie przekazane wprost.
    await PZ.setPageZoom(9999);
    assertEqual(ctxZ.mock.zoom.factor, 2, 'zbyt duże powiększenie jest przycinane do maksimum');
    await PZ.setPageZoom(1);
    assertEqual(ctxZ.mock.zoom.factor, 0.25, 'zbyt małe powiększenie jest przycinane do minimum');

    ctxZ.cleanup();
  }

  // ---------- Przycisk "Zacznij od nowa" ----------

  suite('popup — reset konfiguracji');

  {
    const ctx5 = await bootPopup();
    const P5 = ctx5.P;

    P5.applyContainerResult({ itemSelector: 'li.x', itemSelectorXPath: '//li', matchCount: 5, snippetHtml: '' });
    P5.applyFieldResult({ selector: 'span', selectorXPath: './/span', snippetHtml: '' });
    P5.state.job = { jobId: 'j1', rows: [{ a: '1' }], status: 'done' };
    const recipeIdBefore = P5.state.recipe.id;

    P5.els.btnReset.dispatchEvent(new ctx5.window.Event('click'));
    await new Promise((r) => setTimeout(r, 30));

    assertEqual(P5.state.recipe.list, null, 'reset czyści kontener listy');
    assertEqual(P5.state.recipe.fields.length, 0, 'reset czyści pola');
    assertEqual(P5.state.job, null, 'reset czyści wyniki poprzedniego uruchomienia');
    assertTrue(P5.state.recipe.id !== recipeIdBefore, 'reset tworzy nowy przepis (nowe id)');
    assertEqual(P5.els.exportRow.style.display, 'none', 'reset ukrywa przyciski eksportu');
    assertEqual(P5.els.previewWrap.innerHTML, '', 'reset czyści podgląd wyników');

    ctx5.cleanup();
  }

  // ---------- Bramka akceptacji zasad prywatności ----------

  suite('popup — bramka akceptacji zasad prywatności');

  {
    const ctxG = await bootPopup({ initialLocalStorage: { ionscrape_privacy_accepted: false } });
    const doc = ctxG.window.document;

    const gate = doc.querySelector('.ion-privacy-gate');
    assertTrue(!!gate, 'bez wcześniejszej akceptacji pokazuje się bramka zamiast głównego UI');
    assertTrue(!doc.querySelector('#list-card'), 'główne UI nie jest zamontowane, dopóki zasady nie zostaną zaakceptowane');
    assertTrue(gate.textContent.includes('lokalnie'), 'bramka wyjaśnia zasadę działania w 100% lokalnie');
    assertTrue(gate.textContent.includes('domena'), 'bramka wspomina o zgodzie per domena');

    const acceptBtn = doc.querySelector('#btn-privacy-accept');
    assertTrue(!!acceptBtn, 'przycisk akceptacji jest obecny');

    acceptBtn.dispatchEvent(new ctxG.window.Event('click'));
    await new Promise((r) => setTimeout(r, 60));

    assertEqual(ctxG.mock.storage.local.ionscrape_privacy_accepted, true, 'kliknięcie akceptacji trwale zapisuje zgodę');
    assertTrue(!doc.querySelector('.ion-privacy-gate'), 'po akceptacji bramka znika');
    assertTrue(!!doc.querySelector('#list-card'), 'po akceptacji montuje się główne UI');

    ctxG.cleanup();
  }

  {
    // Druga wizyta: akceptacja już zapisana -> bramka w ogóle się nie pojawia.
    const ctxG2 = await bootPopup({ initialLocalStorage: { ionscrape_privacy_accepted: true } });
    assertTrue(
      !ctxG2.window.document.querySelector('.ion-privacy-gate'),
      'przy wcześniej zapisanej akceptacji bramka nie pojawia się ponownie'
    );
    assertTrue(!!ctxG2.window.document.querySelector('#list-card'), 'główne UI startuje od razu');
    ctxG2.cleanup();
  }

  // ---------- Status zadania w tle (TASK_UPDATE z service workera) ----------

  suite('popup — panel tylko pokazuje postęp zadania w tle');

  {
    const ctxN = await bootPopup();
    const PN = ctxN.P;
    PN.state.job = { jobId: 't-1', status: 'running', rowCount: 0, pagesDone: 0, finished: false };
    PN.renderRunButtons();
    const send = (task) => {
      for (const fn of ctxN.mock.messageListeners) fn({ type: 'ionscrape/task-update', task });
    };
    send({ id: 't-1', status: 'running', phase: 'list', rowCount: 12, pagesDone: 3, message: 'Strona 3: +4 nowych wierszy.' });
    await new Promise((r) => setTimeout(r, 20));
    assertTrue(PN.els.runStatus.textContent.includes('12 rekordów'), 'status pokazuje liczbę rekordów z service workera');
    assertTrue(PN.els.runStatus.textContent.includes('stron: 3'), 'status pokazuje liczbę stron');
    assertEqual(PN.els.btnPause.style.display, '', 'w trakcie zadania widoczny przycisk „Wstrzymaj”');

    send({ id: 'inne-zadanie', status: 'done', rowCount: 99, pagesDone: 9 });
    await new Promise((r) => setTimeout(r, 20));
    assertTrue(!PN.els.runStatus.textContent.includes('99'), 'aktualizacje innych zadań są ignorowane');

    send({ id: 't-1', status: 'paused', phase: 'list', rowCount: 12, pagesDone: 3, message: 'Wstrzymano.' });
    await new Promise((r) => setTimeout(r, 20));
    assertEqual(PN.els.btnPause.textContent, '▶️ Wznów', 'po pauzie przycisk zmienia się na „Wznów”');

    ctxN.mock.storage.local['ionscrape_task_rows_t-1'] = [{ a: '1' }];
    send({
      id: 't-1',
      status: 'blocked',
      phase: 'finished',
      rowCount: 1,
      pagesDone: 1,
      message: 'Brak zgody na domenę przyklad.test (uprawnienie wygasło lub zostało cofnięte).',
    });
    await new Promise((r) => setTimeout(r, 30));
    assertTrue(PN.els.runStatus.textContent.includes('Brak zgody na domenę'), 'zatrzymanie z powodu zgody: jasny komunikat w panelu');
    assertEqual(PN.els.btnRun.style.display, '', 'po zakończeniu wraca przycisk „Rozpocznij”');
    assertEqual(PN.els.exportRow.style.display, '', 'zebrane dane można wyeksportować mimo zatrzymania');
    ctxN.cleanup();
  }

  // ---------- Podgląd podstrony NIE może przełączać kontekstu panelu ----------
  //
  // Regresja: "Dodaj pole z podstrony" otwiera nową AKTYWNĄ kartę (użytkownik
  // musi na niej kliknąć element) — ale sama aktywacja tej karty wyzwalała
  // normalne "podążanie za aktywną kartą" panelu (background.js wysyła
  // SET_TARGET_TAB na tabs.onActivated), które PRZEŁĄCZAŁO CAŁY KONTEKST
  // panelu na tę nową, pustą stronę: resetowało przepis, chowało już
  // skonfigurowaną listę/pola i pokazywało od nowa "Krok 1: Wskaż listę".

  suite('popup — podgląd podstrony nie przełącza kontekstu panelu');

  {
    const ctxD = await bootPopup({
      onTabMessage: (msg) => {
        if (msg.type === 'ionscrape/preview-request') {
          return { rows: [{ link: 'https://przyklad.test/artykul/1' }] };
        }
        if (msg.type === 'ionscrape/start-pick-field') {
          return { selector: '.opis', selectorXPath: './/div', snippetHtml: '' };
        }
        return { ok: true };
      },
    });
    const PD = ctxD.P;

    PD.applyContainerResult({ itemSelector: 'li.p', itemSelectorXPath: '//li', matchCount: 3, snippetHtml: '' });
    PD.applyFieldResult({ selector: 'a', selectorXPath: './/a', snippetHtml: '', suggestedAttribute: 'href' });
    PD.state.recipe.fields[0].name = 'link';
    PD.renderDetailCardVisibility();

    assertEqual(PD.state.ignoreTabSwitch, false, 'domyślnie panel śledzi aktywną kartę');

    await PD.onAddDetailField();

    assertEqual(PD.state.ignoreTabSwitch, true, 'w trakcie podglądu podstrony śledzenie aktywnej karty jest zablokowane');
    assertEqual(PD.state.recipe.detail.fields.length, 1, 'pole z podstrony zostało dodane do przepisu');
    assertTrue(!!PD.state.detailPreviewTabId, 'zapamiętano id karty podglądu');

    const hostnameBefore = PD.state.hostname;
    const recipeBefore = PD.state.recipe;

    // To DOKŁADNIE symuluje to, co robi background.js po aktywacji nowej
    // karty (tabs.onActivated -> SET_TARGET_TAB) — musi zostać zignorowane.
    await ctxD.switchToTab(PD.state.detailPreviewTabId);

    assertEqual(PD.state.hostname, hostnameBefore, 'przełączenie na kartę podglądu NIE zmienia hosta panelu');
    assertTrue(PD.state.recipe === recipeBefore, 'przełączenie na kartę podglądu NIE resetuje przepisu panelu (ten sam obiekt)');
    assertEqual(PD.state.recipe.detail.fields.length, 1, 'pole dodane z podstrony przetrwało przełączenie karty');

    await PD.onCloseDetailPreview();
    assertEqual(PD.state.ignoreTabSwitch, false, 'zamknięcie podglądu odblokowuje śledzenie aktywnej karty');

    await ctxD.switchToTab(777);
    assertEqual(PD.state.tab.id, 777, 'po zamknięciu podglądu panel znów normalnie śledzi przełączanie kart');

    ctxD.cleanup();
  }

  {
    // Zabezpieczenie: użytkownik zamyka kartę podglądu RĘCZNIE (przyciskiem
    // karty przeglądarki), nie naszym "Zamknij podgląd" — bez osobnej
    // obsługi tabs.onRemoved flaga zostałaby zablokowana NA ZAWSZE.
    const ctxD2 = await bootPopup({
      onTabMessage: (msg) => {
        if (msg.type === 'ionscrape/preview-request') return { rows: [{ pole1: 'https://przyklad.test/artykul/1' }] };
        if (msg.type === 'ionscrape/start-pick-field') return { selector: '.opis', selectorXPath: './/div', snippetHtml: '' };
        return { ok: true };
      },
    });
    const PD2 = ctxD2.P;
    PD2.applyContainerResult({ itemSelector: 'li.p', itemSelectorXPath: '//li', matchCount: 3, snippetHtml: '' });
    PD2.applyFieldResult({ selector: 'a', selectorXPath: './/a', snippetHtml: '', suggestedAttribute: 'href' });

    await PD2.onAddDetailField();
    assertEqual(PD2.state.ignoreTabSwitch, true, 'flaga ustawiona po otwarciu podglądu');

    ctxD2.mock.fireTabRemoved(PD2.state.detailPreviewTabId);

    assertEqual(
      PD2.state.ignoreTabSwitch,
      false,
      'ręczne zamknięcie karty podglądu też odblokowuje śledzenie (bez tego zostałoby zablokowane na zawsze)'
    );
    assertEqual(PD2.state.detailPreviewTabId, null, 'referencja do zamkniętej karty jest czyszczona');

    ctxD2.cleanup();
  }

  // ---------- Czyszczenie/transformacja dla pól z podstron ----------

  suite('popup — czyszczenie/transformacja działa też dla pól z podstron');

  {
    const ctxT = await bootPopup({
      onTabMessage: (msg) => {
        if (msg.type === 'ionscrape/preview-request') return { rows: [{ pole1: 'https://przyklad.test/artykul/1' }] };
        if (msg.type === 'ionscrape/start-pick-field') return { selector: '.opis', selectorXPath: './/div', snippetHtml: '' };
        return { ok: true };
      },
    });
    const PT = ctxT.P;
    PT.applyContainerResult({ itemSelector: 'li.p', itemSelectorXPath: '//li', matchCount: 3, snippetHtml: '' });
    PT.applyFieldResult({ selector: 'a', selectorXPath: './/a', snippetHtml: '', suggestedAttribute: 'href' });

    await PT.onAddDetailField();
    assertEqual(PT.state.recipe.detail.fields.length, 1, 'pole z podstrony dodane');
    assertTrue(!!PT.state.recipe.detail.fields[0].transform, 'nowe pole z podstrony ma domyślny obiekt transform');

    const row = PT.els.detailFieldsList.querySelector('.ion-field-row');
    assertTrue(!!row.querySelector('.field-trim'), 'wiersz pola z podstrony ma checkbox "przytnij białe znaki"');
    assertTrue(!!row.querySelector('.field-strip-html'), 'wiersz pola z podstrony ma checkbox "usuń HTML"');
    assertTrue(!!row.querySelector('.field-find'), 'wiersz pola z podstrony ma pole "znajdź"');

    // Zaznaczenie checkboxa musi realnie zapisać się w stanie przepisu.
    const trimCb = row.querySelector('.field-trim');
    trimCb.checked = true;
    trimCb.dispatchEvent(new ctxT.window.Event('change'));
    assertEqual(PT.state.recipe.detail.fields[0].transform.trim, true, 'zaznaczenie "przytnij białe znaki" zapisuje się w polu z podstrony');

    const findInput = row.querySelector('.field-find');
    const replaceInput = row.querySelector('.field-replace');
    findInput.value = 'zł';
    findInput.dispatchEvent(new ctxT.window.Event('input'));
    replaceInput.value = 'PLN';
    replaceInput.dispatchEvent(new ctxT.window.Event('input'));
    assertEqual(
      PT.state.recipe.detail.fields[0].transform.findReplace.find,
      'zł',
      'find&replace dla pola z podstrony zapisuje się w stanie'
    );

    ctxT.cleanup();
  }

  // ---------- Uruchomienie = zadanie w service workerze ----------
  //
  // Od v0.1.33 dociąganie podstron (i cała paginacja) wykonuje service
  // worker — end-to-end testują to tests/taskRunner.test.js. Tu sprawdzamy
  // kontrakt panelu: co wysyła i kiedy pokazuje eksport.

  suite('popup — „Rozpocznij” wysyła zadanie do service workera');

  {
    let started = null;
    const ctxP = await bootPopup({
      onRuntimeMessage: (msg) => {
        if (msg.type === 'ionscrape/task-start') {
          started = msg.spec;
          return { task: { id: 'task-xyz', status: 'running', phase: 'list', rowCount: 0, pagesDone: 0, message: 'Uruchomiono.' } };
        }
        return undefined;
      },
    });
    const PP = ctxP.P;
    PP.applyContainerResult({ itemSelector: 'li.p', itemSelectorXPath: '//li', matchCount: 3, snippetHtml: '' });
    PP.applyFieldResult({ selector: 'a', selectorXPath: './/a', snippetHtml: '', suggestedAttribute: 'href' });
    PP.state.recipe.fields[0].name = 'link';
    PP.state.recipe.detail = {
      ...PP.state.recipe.detail,
      enabled: true,
      linkFieldName: 'link',
      concurrency: 2,
      fields: [{ name: 'opis', selector: 'article', selectorType: 'css', attribute: 'text', transform: PP.defaultTransform() }],
    };
    await PP.onRun();
    assertTrue(!!started, 'panel wysłał TASK_START do service workera');
    assertEqual(started.tabId, 1, 'zadanie celuje w kartę docelową panelu');
    assertEqual(started.startUrl, 'https://przyklad.test/lista', 'adres startowy = adres karty');
    assertEqual(started.recipe.detail.fields[0].name, 'opis', 'konfiguracja podstron jedzie razem z zadaniem');
    assertEqual(started.recipe.detail.concurrency, 2, 'ustawienia współbieżności podstron trafiają do workera');
    assertTrue(!ctxP.mock.sentToTab.some((m) => m.msg.type === 'ionscrape/run-extraction'), 'panel NIE uruchamia już pętli w content scripcie');
    assertEqual(PP.state.job.jobId, 'task-xyz', 'panel śledzi id zadania w tle');
    assertEqual(PP.els.btnStop.style.display, '', 'widoczny „Anuluj”');
    ctxP.cleanup();
  }

  suite('popup — eksport ukryty w trakcie zadania (także podczas podstron), widoczny po');

  {
    const ctxE = await bootPopup({
      onRuntimeMessage: (msg) =>
        msg.type === 'ionscrape/task-start'
          ? { task: { id: 'task-e', status: 'running', phase: 'list', rowCount: 0, pagesDone: 0 } }
          : undefined,
    });
    const PE = ctxE.P;
    PE.applyContainerResult({ itemSelector: 'li.p', itemSelectorXPath: '//li', matchCount: 1, snippetHtml: '' });
    PE.applyFieldResult({ selector: 'a', selectorXPath: './/a', snippetHtml: '', suggestedAttribute: 'href' });
    await PE.onRun();
    const send = (task) => {
      for (const fn of ctxE.mock.messageListeners) fn({ type: 'ionscrape/task-update', task });
    };
    send({ id: 'task-e', status: 'running', phase: 'detail', rowCount: 2, pagesDone: 1, detailDone: 1, detailTotal: 2 });
    await new Promise((r) => setTimeout(r, 30));
    assertEqual(PE.els.exportRow.style.display, 'none', 'w trakcie dociągania podstron eksport jest UKRYTY (regresja z v0.1.32)');
    assertTrue(PE.els.runStatus.textContent.includes('podstrony: 1/2'), 'status pokazuje postęp podstron');

    ctxE.mock.storage.local['ionscrape_task_rows_task-e'] = [
      { link: 'https://przyklad.test/a1', opis: 'A' },
      { link: 'https://przyklad.test/a2', opis: 'B' },
    ];
    send({ id: 'task-e', status: 'done', phase: 'finished', rowCount: 2, pagesDone: 1, detailDone: 2, detailTotal: 2, message: 'Zakończono.' });
    await new Promise((r) => setTimeout(r, 40));
    assertEqual(PE.els.exportRow.style.display, '', 'eksport pojawia się dopiero po statusie końcowym');
    assertEqual(PE.state.job.rows.length, 2, 'wiersze wczytane z chrome.storage (zapisane przez service worker)');
    assertEqual(PE.state.job.rows[1].opis, 'B', 'wiersze są w pełni wzbogacone');
    ctxE.cleanup();
  }

  {
    // Ponowne otwarcie panelu w trakcie/po zadaniu: stan odczytany ze storage.
    const ctxR = await bootPopup({
      initialLocalStorage: {
        'ionscrape_task_t-old': { id: 't-old', status: 'done', phase: 'finished', rowCount: 1, pagesDone: 4, message: 'Zakończono.', cursor: {} },
        'ionscrape_task_rows_t-old': [{ x: '1' }],
      },
    });
    ctxR.mock.storage.session['ionscrape_active_job_1'] = 't-old';
    await ctxR.P.checkExistingJob();
    assertTrue(ctxR.P.els.runStatus.textContent.includes('stron: 4'), 'po ponownym otwarciu panel pokazuje wynik zadania z tła');
    assertEqual(ctxR.P.els.exportRow.style.display, '', 'i od razu pozwala go wyeksportować');
    ctxR.cleanup();
  }

  // ---------- Paginacja: nowe tryby w UI ----------

  suite('popup — paginacja: tryby „href” i „wzorzec URL” w UI');

  {
    const ctxU = await bootPopup({ url: 'chrome-extension://test/popup/popup.html' });
    const PU = ctxU.P;
    const doc = ctxU.window.document;
    PU.applyContainerResult({ itemSelector: 'li.p', itemSelectorXPath: '//li', matchCount: 3, snippetHtml: '' });
    PU.applyFieldResult({ selector: 'span', selectorXPath: './/span', snippetHtml: '' });
    PU.els.paginationEnabled.checked = true;
    PU.els.paginationEnabled.dispatchEvent(new ctxU.window.Event('change'));

    const radio = (v) => doc.querySelector(`input[name="pagination-mode"][value="${v}"]`);
    radio('url-pattern').checked = true;
    radio('url-pattern').dispatchEvent(new ctxU.window.Event('change'));
    assertEqual(PU.state.recipe.pagination.mode, 'url-pattern', 'wybór trybu „wzorzec URL” zapisuje się w przepisie');
    assertEqual(PU.els.paginationPatternRow.style.display, '', 'pola wzorca są widoczne');
    assertEqual(PU.els.paginationNextRow.style.display, 'none', 'przycisk „wskaż Następna” ukryty w trybie wzorca');
    assertEqual(PU.state.recipe.pagination.urlPattern.pattern, 'https://przyklad.test/lista?page={n}', 'wzorzec zaproponowany z bieżącego adresu');

    PU.els.paginationPatternInput.value = 'https://przyklad.test/lista?p={n}';
    PU.els.paginationPatternInput.dispatchEvent(new ctxU.window.Event('input'));
    PU.els.paginationPatternFrom.value = '2';
    PU.els.paginationPatternFrom.dispatchEvent(new ctxU.window.Event('input'));
    PU.els.paginationPatternStep.value = '3';
    PU.els.paginationPatternStep.dispatchEvent(new ctxU.window.Event('input'));
    assertTrue(
      PU.els.paginationPatternPreview.textContent.includes('?p=2 → https://przyklad.test/lista?p=5'),
      `podgląd kolejnych adresów („${PU.els.paginationPatternPreview.textContent}”)`
    );
    const run = PU.buildRecipeForRun();
    assertEqual(run.pagination.urlPattern.from, 2, 'wzorzec (od) trafia do przepisu uruchomieniowego');
    assertEqual(run.pagination.selector, null, 'tryb wzorca nie wymaga selektora przycisku');

    PU.els.paginationPatternInput.value = 'https://przyklad.test/lista';
    PU.els.paginationPatternInput.dispatchEvent(new ctxU.window.Event('input'));
    assertTrue(PU.els.paginationPatternPreview.textContent.includes('{n}'), 'wzorzec bez {n} pokazuje czytelny błąd');

    radio('next-href').checked = true;
    radio('next-href').dispatchEvent(new ctxU.window.Event('change'));
    PU.applyPaginationResult({ selector: 'a.next', selectorXPath: '//a', preview: 'Dalej', snippetHtml: '' });
    assertEqual(PU.els.paginationNextRow.style.display, '', 'tryb „href”: można wskazać przycisk');
    assertEqual(PU.buildRecipeForRun().pagination.selector, 'a.next', 'tryb „href” przekazuje selektor przycisku');
    ctxU.cleanup();
  }

  // ---------- Ramki (iframe) ----------

  suite('popup — wybór ramki (iframe)');

  {
    const ctxF = await bootPopup({
      onExecuteScript: (opts) =>
        opts.func
          ? [
              { frameId: 0, result: { url: 'https://przyklad.test/lista', isTop: true, name: '' } },
              { frameId: 7, result: { url: 'https://przyklad.test/widget/lista.html?x=1', isTop: false, name: 'katalog' } },
            ]
          : undefined,
    });
    const PF = ctxF.P;
    assertEqual(PF.els.frameRow.style.display, '', 'gdy strona ma ramki, panel pokazuje wybór ramki');
    assertEqual(PF.els.frameSelect.options.length, 2, 'lista ramek: główna + iframe');
    PF.els.frameSelect.value = '7';
    PF.els.frameSelect.dispatchEvent(new ctxF.window.Event('change'));
    await new Promise((r) => setTimeout(r, 30));
    assertEqual(PF.state.frameId, 7, 'wybrana ramka staje się celem');
    assertEqual(PF.state.recipe.frame.key, 'https://przyklad.test/widget/lista.html', 'przepis zapamiętuje OPIS ramki (origin+ścieżka), nie frameId');
    ctxF.mock.sentToTab.length = 0;
    await PF.sendToTab({ type: 'ionscrape/ping' });
    assertEqual(ctxF.mock.sentToTab[0].frameId, 7, 'wiadomości trafiają do wybranej ramki (frameId)');
    assertEqual(PF.buildRecipeForRun().frame.name, 'katalog', 'opis ramki jedzie z przepisem do service workera');
    ctxF.cleanup();
  }

  // ---------- Harmonogram + diff przy zapisie przepisu ----------

  suite('popup — zapis przepisu z harmonogramem i trybem diff');

  {
    const ctxS = await bootPopup();
    const PS = ctxS.P;
    PS.applyContainerResult({ itemSelector: 'li.p', itemSelectorXPath: '//li', matchCount: 3, snippetHtml: '' });
    PS.applyFieldResult({ selector: 'span', selectorXPath: './/span', snippetHtml: '' });
    const form = PS.scheduleFormRoot;
    assertTrue(!!form, 'formularz harmonogramu jest zamontowany w panelu');
    form.querySelector('.sf-enabled').checked = true;
    form.querySelector('.sf-every').value = '6';
    form.querySelector('.sf-unit').value = 'hours';
    form.querySelector('.sf-window-start').value = '08:00';
    form.querySelector('.sf-window-end').value = '20:00';
    form.querySelector('.sf-diff-enabled').checked = true;
    form.querySelector('.sf-diff-keys').value = 'pole1';
    PS.els.recipeNameInput.value = 'Codzienny listing';
    await PS.onSaveRecipe();
    const saved = ctxS.mock.storage.local.ionscrape_recipes['przyklad.test'][0];
    assertEqual(saved.schedule.enabled, true, 'harmonogram zapisany w przepisie');
    assertEqual(saved.schedule.every, 6, 'odstęp zapisany');
    assertEqual(saved.schedule.windowStart, '08:00', 'okno godzinowe zapisane');
    assertEqual(saved.diff.keyFields[0], 'pole1', 'klucz diff zapisany');
    assertEqual(saved.startUrl, 'https://przyklad.test/lista', 'przepis pamięta adres startowy (potrzebny harmonogramowi)');
    assertEqual(saved.schemaVersion, 10, 'przepis ma wersję schematu (v10: warstwa nad stroną)');
    assertTrue(ctxS.mock.sentToRuntime.some((m) => m.type === 'ionscrape/schedules-changed'), 'panel prosi service worker o przeliczenie alarmów');
    ctxS.cleanup();
  }

  suite('popup — eksport MD i napisy z jednego miejsca');

  {
    const ctxM = await bootPopup();
    const PM = ctxM.P;
    const W = ctxM.window;
    const unfilled = [...W.document.querySelectorAll('[data-str]')].filter((el) => !el.textContent.trim());
    assertEqual(unfilled.length, 0, 'wszystkie elementy z data-str mają napis z shared/strings.js');
    assertEqual(PM.els.btnExportMd.textContent, 'MD', 'przycisk „MD” obok pozostałych przycisków eksportu');
    assertEqual(PM.els.btnExportMd.parentElement, PM.els.btnExportCsv.parentElement, 'przycisk MD jest w tym samym wierszu eksportu');

    const captured = [];
    W.IonScrape.Export.exportMarkdown = (rows, cols, name) => captured.push({ rows, cols, name });
    PM.state.job = { jobId: 'x', rows: [{ a: '1' }, { a: '2', b: 'z' }] };
    PM.els.btnExportMd.dispatchEvent(new W.Event('click'));
    assertTrue(captured.length === 1 && captured[0].cols.join() === 'a,b', 'kliknięcie MD eksportuje wiersze z sumą kolumn');
    ctxM.cleanup();
  }

  suite('popup — zapis strony/elementu jako Markdown');

  {
    const LONG = 'Właściwa treść artykułu do zapisania. '.repeat(15);
    const PAGE_SNAPSHOT = {
      mode: 'page',
      title: 'Zażółć artykuł',
      url: 'https://przyklad.test/lista',
      removed: 3,
      html: `<html><head><title>Zażółć artykuł</title></head><body><article><h1>Zażółć artykuł</h1><p>${LONG}</p><p><a href="https://przyklad.test/x">link</a></p><p>${LONG}</p></article></body></html>`,
    };
    const ELEMENT_SNAPSHOT = { mode: 'element', title: 'Strona', url: 'https://przyklad.test/lista', removed: 0, html: '<div><h2>Karta</h2><p>Opis</p></div>' };
    const overrides = {
      onTabMessage: (msg) => {
        if (msg.type === 'ionscrape/get-page-html') return PAGE_SNAPSHOT;
        if (msg.type === 'ionscrape/pick-element-html') return ELEMENT_SNAPSHOT;
        return { ok: true };
      },
    };
    const ctxK = await bootPopup(overrides);
    const PK = ctxK.P;
    const W = ctxK.window;
    assertEqual(PK.els.markdownCard.style.display, '', 'karta „Markdown” widoczna na zatwierdzonej domenie');
    assertTrue(PK.els.mdClean.checked, 'przełącznik „Usuń popupy i elementy poboczne” domyślnie włączony');

    await PK.onMarkdownPage();
    const sent = ctxK.mock.sentToTab.filter((m) => m.msg.type === 'ionscrape/get-page-html');
    assertTrue(sent.length === 1 && sent[0].msg.clean === true, 'tryb strony prosi content script o migawkę (z czyszczeniem)');
    assertEqual(PK.els.mdResult.style.display, '', 'wynik konwersji jest pokazany');
    assertTrue(PK.els.mdPreview.textContent.startsWith('# Zażółć artykuł'), 'podgląd Markdown (Readability + Turndown w panelu)');
    assertTrue(PK.state.markdown.text.includes('[link](https://przyklad.test/x)'), 'linki w wyniku są absolutne');
    assertTrue(PK.els.mdStatus.textContent.includes('3'), 'status pokazuje liczbę usuniętych elementów pobocznych');

    const downloads = [];
    W.IonScrape.Export.downloadBlob = (blob, name) => downloads.push(name);
    PK.els.btnMdDownload.dispatchEvent(new W.Event('click'));
    assertEqual(downloads[0], 'zazolc-artykul.md', 'pobranie pliku .md z nazwą z tytułu strony');

    let copied = null;
    const navDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { clipboard: { writeText: async (txt) => { copied = txt; } } },
    });
    try {
      await PK.onMarkdownCopy();
    } finally {
      if (navDesc) Object.defineProperty(globalThis, 'navigator', navDesc);
      else delete globalThis.navigator;
    }
    assertEqual(copied, PK.state.markdown.text, '„Kopiuj do schowka” kopiuje cały Markdown');

    PK.els.mdClean.checked = false;
    await PK.onMarkdownPickElement();
    const pick = ctxK.mock.sentToTab.filter((m) => m.msg.type === 'ionscrape/pick-element-html');
    assertTrue(pick.length === 1 && pick[0].msg.clean === false, 'tryb elementu używa wyboru elementu; przełącznik wyłączony → clean:false');
    assertTrue(PK.state.markdown.text.includes('## Karta'), 'tryb elementu: samo Turndown na wskazanym elemencie');
    assertTrue(!PK.els.btnMdPick.disabled, 'po wskazaniu przycisk wraca do stanu normalnego');

    // Zgoda cofnięta w międzyczasie (np. w Ustawieniach) → nic nie jest wysyłane do strony.
    overrides.approved = false;
    const countBefore = ctxK.mock.sentToTab.length;
    await PK.onMarkdownPage();
    assertEqual(ctxK.mock.sentToTab.length, countBefore, 'bez aktualnej zgody na domenę migawka nie jest pobierana');
    assertTrue(PK.els.mdStatus.textContent.includes('Brak zgody'), 'komunikat o braku zgody');

    await PK.resetWorkspace({ clearStoredDraft: true });
    assertEqual(PK.state.markdown, null, '„Zacznij od nowa” czyści wynik Markdown');
    ctxK.cleanup();
  }

  {
    // Domena niezatwierdzona: karta widoczna (r.jina.ai), ale konwersja wyłączona.
    const ctxN = await bootPopup({ approved: false });
    const PN = ctxN.P;
    assertEqual(PN.els.markdownCard.style.display, '', 'karta widoczna także bez zgody (przycisk r.jina.ai)');
    assertTrue(PN.els.btnMdPage.disabled && PN.els.btnMdPick.disabled, 'bez zgody na domenę przyciski Markdown są wyłączone');
    ctxN.cleanup();
  }

  suite('popup — „Otwórz w r.jina.ai” tylko na żądanie');

  {
    const ctxJ = await bootPopup();
    const PJ = ctxJ.P;
    const W = ctxJ.window;
    const jinaTabs = () => Object.values(ctxJ.mock.createdTabs).filter((tb) => String(tb.url).startsWith('https://r.jina.ai/'));
    assertEqual(jinaTabs().length, 0, 'start panelu NIE otwiera r.jina.ai (nic nie jest wysyłane automatycznie)');
    assertTrue(PJ.els.btnOpenJina.title.includes('zewnętrznej usługi Jina'), 'przycisk ma podpowiedź o zewnętrznej usłudze');
    assertTrue(W.document.getElementById('jina-hint').textContent.includes('nie działa dla stron za logowaniem'), 'podpowiedź widoczna przy przycisku');
    PJ.els.btnOpenJina.dispatchEvent(new W.Event('click'));
    await new Promise((r) => setTimeout(r, 20));
    const opened = jinaTabs();
    assertEqual(opened.length, 1, 'kliknięcie otwiera dokładnie jedną kartę');
    assertEqual(opened[0] && opened[0].url, 'https://r.jina.ai/https://przyklad.test/lista', 'adres: https://r.jina.ai/<pełny URL strony>');
    assertTrue(!ctxJ.mock.sentToRuntime.some((m) => /jina/i.test(JSON.stringify(m))), 'service worker nie bierze udziału (zwykła karta)');
    ctxJ.cleanup();
  }

  {
    const ctxU = await bootPopup();
    ctxU.P.state.tab = { id: 999, url: 'chrome://extensions' };
    ctxU.mock.api.tabs.get = async (id) => ({ id, url: 'chrome://extensions' });
    await ctxU.P.onOpenInJina();
    assertEqual(Object.values(ctxU.mock.createdTabs).filter((tb) => /jina/.test(tb.url)).length, 0, 'strony bez adresu http(s) nie są wysyłane do Jiny');
    ctxU.cleanup();
  }

  // ---------------- Zrzuty ekranu i druk ----------------
  //
  // captureVisibleTab, <canvas> i prawdziwy druk nie istnieją w jsdom —
  // P.captureEnv i odpowiedzi content scriptu są atrapami. Sprawdzamy
  // przepływ panelu: zgody, komunikaty, kolejność kroków, pobieranie.

  const SHOT_GEO = {
    title: 'Zażółć stronę',
    canScroll: true,
    preload: true,
    fullClip: true,
    topInnerWidth: 1000,
    clip: { x: 0, y: 0, w: 1000, h: 2500 },
    view: { x: 0, y: 0, w: 1000, h: 1000 },
    viewOffset: { x: 0, y: 0 },
  };

  function captureOverrides(extra = {}) {
    return {
      onTabMessage: (msg, tabId, frameId) => {
        if (extra.onTabMessage) {
          const r = extra.onTabMessage(msg, tabId, frameId);
          if (r !== undefined) return r === null ? undefined : r;
        }
        if (msg.type === 'ionscrape/ping') return frameId === 0 ? { ok: true } : undefined;
        if (msg.type === 'ionscrape/shot-prepare') return SHOT_GEO;
        if (msg.type === 'ionscrape/shot-preload') return { reason: 'stable', contentW: 1000, contentH: 2500 };
        if (msg.type === 'ionscrape/shot-scroll') return { x: 0, y: Math.min(msg.y, 1500) };
        if (msg.type === 'ionscrape/shot-finish') return { ok: true, restored: true };
        if (msg.type === 'ionscrape/print-run') return { ok: true };
        if (msg.type === 'ionscrape/shot-pick') return { ok: true, tag: 'div' };
        return { ok: true };
      },
      ...(extra.base || {}),
    };
  }

  function fakeEnv(P, opts = {}) {
    const log = { captures: 0, saved: [], canvases: 0 };
    P.captureEnv = {
      limits: { minIntervalMs: 0, retryBaseMs: 0, settleMs: 0 },
      captureVisible: async () => {
        log.captures++;
        if (opts.captureError) throw new Error(opts.captureError);
        return 'data:image/png;base64,AAAA';
      },
      decode: async () => ({ width: 2000, height: 2000 }),
      createCanvas: () => {
        log.canvases++;
        return { getContext: () => ({ drawImage() {} }), toBlob: async () => ({ fake: true }) };
      },
      save: (blob, name) => log.saved.push(name),
    };
    return log;
  }

  const sentTypes = (ctx, type, frameId) =>
    ctx.mock.sentToTab.filter((m) => m.msg.type === type && (frameId === undefined || m.frameId === frameId));

  suite('popup — karta „Zrzuty ekranu i druk”');

  {
    const ctxC = await bootPopup(captureOverrides());
    const PC = ctxC.P;
    const W = ctxC.window;
    assertEqual(PC.els.captureCard.style.display, '', 'karta widoczna na zatwierdzonej domenie');
    const unfilled = [...PC.els.captureCard.querySelectorAll('[data-str]')].filter((el) => !el.textContent.trim());
    assertEqual(unfilled.length, 0, 'wszystkie napisy karty pochodzą z shared/strings.js');
    assertTrue(/systemowe okno drukowania Chrome/.test(PC.els.capPrintWarning.textContent), 'ostrzeżenie: druk pokazuje systemowe okno Chrome');
    assertTrue(!PC.els.btnShotPage.disabled && !PC.els.btnPrintPage.disabled, 'przyciski aktywne przy zgodzie na domenę');
    assertEqual(PC.els.capFrameRow.style.display, 'none', 'bez ramek na stronie wiersz „Ramka” ukryty');

    const log = fakeEnv(PC);
    PC.els.btnShotPage.dispatchEvent(new W.Event('click'));
    await new Promise((r) => setTimeout(r, 120));
    assertEqual(log.captures, 3, '„Zrzut całej strony”: 3 kadry dla strony 2500 px');
    assertDeepEqual(log.saved, ['zazolc-strone.png'], 'plik PNG z nazwą z tytułu strony (pobieranie przez panel)');
    assertEqual(sentTypes(ctxC, 'ionscrape/shot-preload').length, 1, 'najpierw doładowanie treści (infinite scroll)');
    assertEqual(sentTypes(ctxC, 'ionscrape/shot-scroll').length, 3, 'przewijanie kadr po kadrze');
    assertEqual(sentTypes(ctxC, 'ionscrape/shot-finish').length, 1, 'na końcu przywrócenie strony (finish)');
    assertTrue(/Zapisano: zazolc-strone\.png/.test(PC.els.capStatus.textContent), 'status z nazwą pliku');
    assertTrue(!PC.state.capture.busy && PC.els.btnCapCancel.style.display === 'none', 'po zakończeniu przycisk „Przerwij” znika');

    // Brak grantu activeTab (np. po przeładowaniu strony).
    fakeEnv(PC, { captureError: "Either the '<all_urls>' or 'activeTab' permission is required." });
    const finishBefore = sentTypes(ctxC, 'ionscrape/shot-finish').length;
    await PC.runShot({ frameId: 0, kind: 'page' });
    assertTrue(/kliknij ikonę lub użyj menu PPM/.test(PC.els.capStatus.textContent), 'brak activeTab → jasny komunikat, co kliknąć');
    assertEqual(sentTypes(ctxC, 'ionscrape/shot-finish').length, finishBefore + 1, 'po błędzie strona i tak jest przywracana');

    // Karta nieaktywna (np. tryb pełnej karty).
    const origGet = ctxC.mock.api.tabs.get;
    ctxC.mock.api.tabs.get = async (id) => ({ id, url: 'https://przyklad.test/lista', active: false });
    const prepBefore = sentTypes(ctxC, 'ionscrape/shot-prepare').length;
    await PC.runShot({ frameId: 0, kind: 'page' });
    assertTrue(/aktywnej, widocznej karty/.test(PC.els.capStatus.textContent), 'karta nieaktywna → komunikat zamiast zrzutu innej karty');
    assertEqual(sentTypes(ctxC, 'ionscrape/shot-prepare').length, prepBefore, 'nic nie jest wysyłane do strony');
    ctxC.mock.api.tabs.get = origGet;

    // Druk całej strony.
    await PC.onPrintPage();
    const pr = sentTypes(ctxC, 'ionscrape/print-run', 0);
    assertTrue(pr.length === 1 && pr[0].msg.target === 'page' && pr[0].msg.preload === true, '„Drukuj całą stronę”: polecenie do ramki głównej, z doładowaniem');
    assertTrue(/przywrócono oryginalny wygląd/.test(PC.els.capStatus.textContent), 'status po zamknięciu okna druku');

    // Zrzut elementu: wybór elementu na stronie, potem zrzut celu „picked”.
    await PC.onShotPick();
    assertEqual(sentTypes(ctxC, 'ionscrape/shot-pick', 0).length, 1, '„Zrzut elementu”: tryb wskazywania na stronie');
    assertEqual(sentTypes(ctxC, 'ionscrape/shot-prepare').slice(-1)[0].msg.target, 'picked', 'zrzut wskazanego elementu');

    // Zgoda cofnięta w międzyczasie → nic nie trafia na stronę.
    ctxC.mock.api.permissions.contains = (p, cb) => cb(false);
    const countBefore = ctxC.mock.sentToTab.length;
    await PC.runShot({ frameId: 0, kind: 'page' });
    assertEqual(ctxC.mock.sentToTab.length, countBefore, 'bez aktualnej zgody na domenę nic nie jest wysyłane do strony');
    assertTrue(/Brak zgody/.test(PC.els.capStatus.textContent), 'komunikat o braku zgody');
    ctxC.cleanup();
  }

  suite('popup — ramki: cross-origin bez zgody (zrzut pikselowy, druk z komunikatem)');

  {
    const ctxF = await bootPopup(
      captureOverrides({
        onTabMessage: (msg, tabId, frameId) => {
          if (msg.type === 'ionscrape/frame-locate') {
            return { found: true, box: { x: 0, y: 100, w: 400, h: 300 }, viewport: { x: 0, y: 0, w: 1000, h: 800 }, innerWidth: 1000, title: 'Strona z ramką' };
          }
          if (frameId === 3) return null; // brak content scriptu w obcej ramce
          return undefined;
        },
      })
    );
    const PF = ctxF.P;
    ctxF.mock.api.permissions.contains = (p, cb) => cb(!p.origins.some((o) => o.includes('obca.test')));
    const log = fakeEnv(PF);
    const action = (kind) => ({ id: `${kind}-${Math.random()}`, kind, tabId: 1, frameId: 3, frameUrl: 'https://obca.test/widget', at: Date.now() });

    await PF.handleCaptureAction(action('print-element'));
    assertEqual(sentTypes(ctxF, 'ionscrape/print-run').length, 0, 'druk obcej ramki bez zgody: NIC nie jest wstrzykiwane ani drukowane');
    assertTrue(/obca\.test/.test(PF.els.capStatus.textContent) && /nie wstrzyknie/.test(PF.els.capStatus.textContent), 'jasny komunikat o braku zgody na domenę ramki');
    assertEqual(PF.els.capConsent.style.display, '', 'przycisk „Zezwól na domenę ramki”');
    assertTrue(PF.els.btnCapFrameConsent.textContent.includes('obca.test'), 'przycisk wskazuje domenę ramki');
    assertEqual(ctxF.mock.sentToTab.filter((m) => m.frameId === 3 && m.msg.type !== 'ionscrape/ping').length, 0, 'do ramki trafił co najwyżej ping');

    await PF.handleCaptureAction(action('shot-element'));
    const loc = sentTypes(ctxF, 'ionscrape/frame-locate', 0);
    assertTrue(loc.length === 1 && loc[0].msg.token === null && loc[0].msg.url === 'https://obca.test/widget', 'ramka bez skryptu szukana w stronie głównej po adresie (info.frameUrl)');
    assertEqual(log.captures, 1, 'zrzut obcej ramki metodą pikselową: jeden kadr (widoczna część)');
    assertEqual(log.saved.length, 1, 'plik zapisany');
    assertTrue(/tylko jej widoczną część/.test(PF.els.capStatus.textContent), 'komunikat: bez zgody tylko widoczna część ramki');
    assertEqual(sentTypes(ctxF, 'ionscrape/shot-finish', 0).length, 1, 'po zrzucie ramki strona główna przywrócona (ukryte fixed)');
    ctxF.cleanup();
  }

  suite('popup — akcje z menu kontekstowego (idempotentnie)');

  {
    const ctxA = await bootPopup(captureOverrides());
    const PA = ctxA.P;
    const log = fakeEnv(PA);
    const act = { id: 'shot-page:1:0:1', kind: 'shot-page', tabId: 1, frameId: 0, at: Date.now() };
    for (const fn of ctxA.mock.messageListeners) fn({ type: 'ionscrape/capture-action', action: act });
    for (const fn of ctxA.mock.messageListeners) fn({ type: 'ionscrape/capture-action', action: act });
    await new Promise((r) => setTimeout(r, 150));
    await PA.handleCaptureAction(act);
    assertEqual(sentTypes(ctxA, 'ionscrape/shot-prepare').length, 1, 'ta sama akcja (wiadomość ×2 + storage) wykonana dokładnie raz');
    assertEqual(log.saved.length, 1, 'jeden plik');
    await PA.handleCaptureAction({ ...act, id: 'stara', at: Date.now() - 5 * 60000 });
    assertEqual(sentTypes(ctxA, 'ionscrape/shot-prepare').length, 1, 'przeterminowana akcja (np. sprzed uśpienia) jest ignorowana');
    await PA.handleCaptureAction({ id: 'ctx-1', kind: 'shot-element', tabId: 1, frameId: 0, at: Date.now() });
    assertEqual(sentTypes(ctxA, 'ionscrape/shot-prepare').slice(-1)[0].msg.target, 'context', '„Zrzut tego elementu” w ramce głównej → cel kliknięty prawym');
    ctxA.cleanup();
  }

  {
    // Panel otwarty przez menu: akcja czeka w storage.session.
    const ctxS = await bootPopup({
      ...captureOverrides(),
      approved: false,
    });
    const PS = ctxS.P;
    fakeEnv(PS);
    await PS.handleCaptureAction({ id: 'p1', kind: 'print-page', tabId: 1, frameId: 0, at: Date.now() });
    assertTrue(/czeka na zgodę/.test(PS.els.capStatus.textContent), 'domena bez zgody: akcja z menu czeka, z komunikatem');
    assertEqual(sentTypes(ctxS, 'ionscrape/print-run').length, 0, 'bez zgody nic nie jest drukowane');
    assertTrue(PS.els.btnPrintPage.disabled, 'przyciski karty wyłączone bez zgody');
    ctxS.mock.api.permissions.contains = (p, cb) => cb(true);
    PS.state.domainApproved = true;
    await PS.resumePendingCapture();
    assertEqual(sentTypes(ctxS, 'ionscrape/print-run').length, 1, 'po „Zezwól” akcja z menu wykonuje się automatycznie');
    ctxS.cleanup();
  }

  {
    const KEY = 'ionscrape_capture_pending';
    const ctxP = await bootPopup({
      ...captureOverrides(),
      initialLocalStorage: {},
    });
    const PP = ctxP.P;
    fakeEnv(PP);
    ctxP.mock.storage.session[KEY] = { id: 'z-menu', kind: 'print-page', tabId: 1, frameId: 0, at: Date.now() };
    await PP.consumePendingCapture();
    assertEqual(sentTypes(ctxP, 'ionscrape/print-run').length, 1, 'akcja ze storage.session wykonana po otwarciu panelu');
    await PP.consumePendingCapture();
    assertEqual(sentTypes(ctxP, 'ionscrape/print-run').length, 1, 'ponowny odczyt tej samej akcji niczego nie powtarza');
    ctxP.cleanup();
  }

  // ---------- „Wiele URL-i naraz” ----------

  suite('popup — „Wiele URL-i”: lista, podgląd, JEDNO okno zgody, start partii');
  {
    let batchSpec = null;
    let retryMsg = null;
    const ctxB = await bootPopup({
      onRuntimeMessage: (msg) => {
        if (msg.type === 'ionscrape/batch-start') {
          batchSpec = msg.spec;
          return { task: { id: 'batch-1', kind: 'batch', status: 'running', rowCount: 0, batch: { total: 3, done: 0, ok: 0, error: 0, blocked: 0, skipped: 0 } } };
        }
        if (msg.type === 'ionscrape/batch-retry') {
          retryMsg = msg;
          return { task: { id: 'batch-1', kind: 'batch', status: 'queued', rowCount: 2, batch: { total: 3, done: 2, ok: 2, error: 0, blocked: 0, skipped: 0 } } };
        }
        return undefined;
      },
    });
    const PB = ctxB.P;
    const W = ctxB.window;
    const granted = new Set(['https://przyklad.test/*']);
    const requests = [];
    ctxB.mock.api.permissions.contains = (p, cb) => cb(p.origins.every((o) => granted.has(o)));
    ctxB.mock.api.permissions.request = (p, cb) => {
      requests.push(p.origins.slice());
      p.origins.forEach((o) => granted.add(o));
      cb(true);
    };
    assertEqual(PB.els.batchCard.style.display, 'none', 'karta „Wiele URL-i” ukryta, dopóki nie ma przepisu');
    PB.applyContainerResult({ itemSelector: 'li.p', itemSelectorXPath: '//li', matchCount: 3, snippetHtml: '' });
    PB.applyFieldResult({ selector: 'span', selectorXPath: './/span', snippetHtml: '' });
    PB.els.btnBatchOpen.dispatchEvent(new W.Event('click'));
    assertEqual(PB.els.batchCard.style.display, '', '„Uruchom na liście URL-i” odsłania kartę partii');
    assertTrue(PB.els.batchUrls.placeholder.includes('https://'), 'podpowiedź w polu z shared/strings.js');

    PB.els.batchUrls.value = [
      'https://przyklad.test/a',
      '# komentarz',
      '',
      'https://sklep.test/b',
      'https://sklep.test/b#dup',
      'ftp://zly.test/x',
      'https://hurt.test/c',
    ].join('\n');
    await PB.checkBatchList();
    const prev = PB.els.batchPreview.textContent;
    assertTrue(prev.includes('Poprawnych: 3') && prev.includes('odrzuconych: 1') && prev.includes('duplikatów: 1') && prev.includes('domen: 3'), `podgląd z licznikami („${prev.slice(0, 120)}”)`);
    assertTrue(/ftp/.test(prev) && /tylko http\/https/.test(prev), 'podgląd pokazuje powód odrzucenia');
    assertEqual(PB.els.batchPreview.querySelectorAll('.ion-batch-domains li').length, 3, 'lista domen w podglądie');
    assertTrue(/zgoda ✅/.test(PB.els.batchPreview.querySelector('[data-origin="https://przyklad.test/*"]').textContent), 'domena z zgodą oznaczona');
    assertTrue(/Start poprosi/.test(PB.els.batchPreview.querySelector('[data-origin="https://sklep.test/*"]').textContent), 'domena bez zgody oznaczona');

    PB.els.batchConcurrency.value = '3';
    PB.els.batchDelay.value = '2500';
    PB.els.batchDedupeScope.value = 'per-url';
    const pending = PB.onBatchStart();
    // Zgoda MUSI być wywołana synchronicznie w handlerze kliknięcia (gest).
    assertEqual(requests.length, 1, 'JEDNO wywołanie chrome.permissions.request — synchronicznie, w geście kliknięcia');
    assertDeepEqual((requests[0] || []).slice().sort(), ['https://hurt.test/*', 'https://sklep.test/*'], 'okno zgody obejmuje WSZYSTKIE brakujące domeny listy (i tylko je)');
    await pending;
    assertTrue(!!batchSpec, 'panel wysłał BATCH_START do service workera');
    assertDeepEqual(batchSpec.urls, ['https://przyklad.test/a', 'https://sklep.test/b', 'https://hurt.test/c'], 'do partii trafiają tylko poprawne, unikalne adresy');
    assertEqual(batchSpec.settings.concurrency, 3, 'ustawienia partii z formularza (współbieżność)');
    assertEqual(batchSpec.settings.delayMs, 2500, 'ustawienia partii z formularza (odstęp)');
    assertEqual(batchSpec.settings.dedupeScope, 'per-url', 'zakres deduplikacji z formularza');
    assertEqual(batchSpec.recipe.list.itemSelector, 'li.p', 'ten sam przepis co na stronie wzorcowej');
    assertTrue(/Zgoda udzielona \(domeny: 2\)/.test(PB.els.batchConsentStatus.textContent), 'komunikat o udzielonej zgodzie');
    assertTrue(!!ctxB.mock.storage.local.ionscrape_domains['sklep.test'], 'nowe domeny trafiły do whitelisty');
    assertEqual(PB.els.btnBatchPause.style.display, '', 'w trakcie partii widać „Wstrzymaj”');
    assertEqual(PB.els.btnBatchStart.style.display, 'none', 'w trakcie partii „Start” ukryty');

    // Koniec partii: tabela statusów, eksport, ponowienie nieudanych.
    ctxB.mock.storage.local['ionscrape_task_batch-1'] = {
      id: 'batch-1',
      kind: 'batch',
      status: 'done',
      phase: 'finished',
      rowCount: 2,
      updatedAt: 5,
      cursor: {},
      items: [
        { url: 'https://przyklad.test/a', status: 'ok', rows: 2, pages: 1, message: 'Zebrano bieżącą stronę.' },
        { url: 'https://sklep.test/b', status: 'blocked', rows: 0, pages: 0, message: 'Brak zgody na domenę sklep.test' },
        { url: 'https://hurt.test/c', status: 'error', rows: 0, pages: 0, message: 'Strona nie załadowała się' },
      ],
    };
    ctxB.mock.storage.local['ionscrape_task_rows_batch-1'] = [
      { __zrodlo: 'https://przyklad.test/a', pole1: 'X' },
      { __zrodlo: 'https://przyklad.test/a', pole1: 'Y' },
    ];
    for (const fn of ctxB.mock.messageListeners) {
      fn({ type: 'ionscrape/task-update', task: { id: 'batch-1', kind: 'batch', status: 'done', rowCount: 2, batch: { total: 3, done: 3, ok: 1, error: 1, blocked: 1, skipped: 0 } } });
    }
    await new Promise((r) => setTimeout(r, 40));
    const trs = PB.els.batchTableWrap.querySelectorAll('tbody tr');
    assertEqual(trs.length, 3, 'tabela statusów: wiersz na każdy URL');
    assertDeepEqual([...trs].map((tr) => tr.querySelector('.ion-batch-status').textContent), ['ok', 'zablokowany', 'błąd'], 'statusy per URL po polsku');
    assertTrue(/URL-e: (1|3)\/3/.test(PB.els.batchProgress.textContent) && /zablokowane: 1/.test(PB.els.batchProgress.textContent), `postęp X z N + liczniki („${PB.els.batchProgress.textContent}”)`);
    assertEqual(PB.els.batchExportRow.style.display, '', 'eksport partii widoczny po zakończeniu');
    assertEqual(PB.els.btnBatchRetry.style.display, '', '„Ponów nieudane” widoczne, gdy są błędy/zablokowane');

    const exported = [];
    const origCsv = W.IonScrape.Export.exportCsv;
    W.IonScrape.Export.exportCsv = (rows, cols, name) => exported.push({ rows, cols, name });
    PB.els.btnBatchExportCsv.dispatchEvent(new W.Event('click'));
    assertDeepEqual(exported[0].cols, ['URL źródłowy', 'pole1'], 'eksport: kolumna „URL źródłowy” (przełącznik domyślnie włączony)');
    PB.els.batchIncludeSource.checked = false;
    PB.els.btnBatchExportCsv.dispatchEvent(new W.Event('click'));
    assertDeepEqual(exported[1].cols, ['pole1'], 'eksport: przełącznik wyłączony → bez kolumny źródła');
    W.IonScrape.Export.exportCsv = origCsv;
    const md = PB.exportBatchRows('md');
    assertTrue(md && md.rows.length === 2, 'eksport MD/XLSX/JSON tą samą ścieżką');

    granted.delete('https://sklep.test/*');
    requests.length = 0;
    const retrying = PB.onBatchRetry();
    assertEqual(requests.length, 1, 'ponowienie: jedno okno zgody dla domen zablokowanych adresów');
    assertDeepEqual(requests[0], ['https://sklep.test/*'], 'okno zgody tylko dla zablokowanych domen');
    await retrying;
    assertEqual(retryMsg && retryMsg.taskId, 'batch-1', 'BATCH_RETRY wysłane do service workera');
    ctxB.cleanup();
  }

  suite('popup — „Wiele URL-i”: walidacja przed startem, plik, zapis listy w przepisie');
  {
    const sent = [];
    const ctxV = await bootPopup({ onRuntimeMessage: (msg) => { sent.push(msg.type); return undefined; } });
    const PV = ctxV.P;
    const requests = [];
    ctxV.mock.api.permissions.request = (p, cb) => { requests.push(p.origins); cb(true); };
    await PV.onBatchStart();
    assertTrue(/Najpierw skonfiguruj przepis/.test(PV.els.batchConsentStatus.textContent), 'bez przepisu partia się nie uruchamia');
    PV.applyContainerResult({ itemSelector: 'li.p', itemSelectorXPath: '//li', matchCount: 3, snippetHtml: '' });
    PV.applyFieldResult({ selector: 'span', selectorXPath: './/span', snippetHtml: '' });
    PV.els.batchUrls.value = 'ftp://x\nbez-schematu';
    await PV.onBatchStart();
    assertTrue(/żadnego poprawnego/.test(PV.els.batchConsentStatus.textContent), 'lista bez poprawnych adresów → komunikat');
    PV.state.recipe.pagination.enabled = true;
    PV.state.recipe.pagination.mode = 'url-pattern';
    PV.state.recipe.pagination.urlPattern.pattern = 'https://przyklad.test/?p={n}';
    PV.els.batchUrls.value = 'https://przyklad.test/a';
    await PV.onBatchStart();
    assertTrue(/wzorzec adresu/.test(PV.els.batchConsentStatus.textContent), 'paginacja „wzorzec URL” zablokowana dla partii');
    assertEqual(requests.length, 0, 'przy błędach walidacji nie ma okna zgody');
    assertTrue(!sent.includes('ionscrape/batch-start'), 'przy błędach walidacji nic nie jest wysyłane');
    PV.state.recipe.pagination.enabled = false;

    // Wczytanie pliku CSV (pierwsza kolumna, nagłówek pomijany).
    Object.defineProperty(PV.els.batchFile, 'files', {
      configurable: true,
      value: [{ name: 'adresy.csv', size: 80, text: async () => 'url;nazwa\nhttps://przyklad.test/1;A\nhttps://przyklad.test/2;B\n' }],
    });
    await PV.onBatchFileChosen();
    assertEqual(PV.state.batchFormat, 'csv', 'plik .csv → format CSV');
    assertTrue(PV.els.batchPreview.textContent.includes('Poprawnych: 2') && PV.els.batchPreview.textContent.includes('nagłówek'), 'z CSV: 2 adresy, nagłówek pominięty');
    Object.defineProperty(PV.els.batchFile, 'files', { configurable: true, value: [{ name: 'duzy.txt', size: 3 * 1024 * 1024, text: async () => '' }] });
    await PV.onBatchFileChosen();
    assertTrue(/za duży/.test(PV.els.batchPreview.textContent), 'za duży plik odrzucony');

    // Zapis listy w przepisie (harmonogram uruchomi całą listę).
    PV.els.batchSaveInRecipe.checked = true;
    PV.els.batchSaveInRecipe.dispatchEvent(new ctxV.window.Event('change'));
    PV.els.recipeNameInput.value = 'Lista sklepów';
    await PV.onSaveRecipe();
    const saved = ctxV.mock.storage.local.ionscrape_recipes['przyklad.test'].find((r) => r.name === 'Lista sklepów');
    assertEqual(saved.schemaVersion, 10, 'zapisany przepis ma aktualny schemat (v10)');
    assertEqual(saved.urlList.enabled, true, 'lista URL-i włączona w przepisie');
    assertDeepEqual(saved.urlList.urls, ['https://przyklad.test/1', 'https://przyklad.test/2'], 'lista URL-i zapisana w przepisie');

    // Wczytanie przepisu z listą wypełnia kartę.
    await PV.resetWorkspace();
    PV.state.recipes = ctxV.mock.storage.local.ionscrape_recipes['przyklad.test'];
    PV.renderRecipeBar();
    ctxV.window.document.getElementById('recipe-select').value = saved.id;
    await PV.onLoadRecipe();
    await new Promise((r) => setTimeout(r, 20));
    assertEqual(PV.els.batchCard.style.display, '', 'wczytany przepis z listą od razu pokazuje kartę partii');
    assertEqual(PV.els.batchUrls.value, 'https://przyklad.test/1\nhttps://przyklad.test/2', 'pole listy wypełnione z przepisu');
    assertEqual(PV.els.batchSaveInRecipe.checked, true, 'przełącznik „zapamiętaj listę” odtworzony');
    ctxV.cleanup();
  }

  {
    // Ponowne otwarcie panelu: ostatnia partia z tej karty wraca z tabelą.
    const ctxR = await bootPopup({
      initialLocalStorage: {
        'ionscrape_task_b-old': { id: 'b-old', kind: 'batch', status: 'running', rowCount: 0, cursor: {}, items: [{ url: 'https://przyklad.test/1', status: 'running', rows: 0, pages: 0 }] },
      },
    });
    ctxR.mock.storage.session['ionscrape_active_batch_1'] = 'b-old';
    await ctxR.P.checkExistingBatch();
    assertEqual(ctxR.P.els.batchCard.style.display, '', 'po ponownym otwarciu panelu karta partii wraca');
    assertEqual(ctxR.P.els.batchTableWrap.querySelectorAll('tbody tr').length, 1, 'tabela statusów odtworzona ze storage');
    assertEqual(ctxR.P.els.btnBatchCancel.style.display, '', 'trwającą partię można anulować');
    ctxR.cleanup();
  }
};

// Wspólny rozruch panelu dla innych plików testów (np. tests/quickPanel.test.js).
module.exports.bootPopup = bootPopup;
