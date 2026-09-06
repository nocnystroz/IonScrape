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
const { suite, assertEqual, assertTrue, check } = require('./helpers');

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
  let activeTabId = tabsById ? Number(Object.keys(tabsById)[0]) : 1;
  const currentTab = () =>
    tabsById ? tabsById[activeTabId] : { id: 1, url: 'https://przyklad.test/lista' };

  return {
    sentToTab,
    storage,
    messageListeners,
    setActiveTab: (id) => { activeTabId = id; },
    zoom,
    tabsOnRemovedListeners,
    createdTabs,
    fireTabRemoved: (tabId) => { for (const fn of tabsOnRemovedListeners) fn(tabId); },
    api: {
      runtime: {
        onMessage: { addListener: (fn) => messageListeners.push(fn) },
        lastError: null,
        getManifest: () => ({ version: '0.0.0-test' }),
        getURL: (p) => `chrome-extension://test/${p}`,
        sendMessage: (msg, cb) => cb && cb(),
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
        sendMessage: (tabId, msg, cb) => {
          sentToTab.push({ tabId, msg });
          const responder = overrides.onTabMessage || (() => ({ ok: true }));
          const res = responder(msg, tabId);
          if (cb) cb(res);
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
      scripting: { insertCSS: async () => {}, executeScript: async () => {} },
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
    'onCloseDetailPreview', 'runDetailEnrichment',
    'schedulePreview', 'renderPreviewTable', 'onRun', 'renderRunStatus', 'onStop',
    'refreshListHighlight', 'resetWorkspace', 'previewListHighlight', 'endPreviewListHighlight',
    'setPageZoom', 'readPageZoom',
    'checkExistingJob', 'exportRows', 'renderAll',
    'transformRowMarkup', 'wireTransformRow', 'defaultTransform',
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
    assertTrue(verifyStatus.textContent.includes('Potwierdzono na 2'), 'UI pokazuje potwierdzenie');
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

  // ---------- Komunikat o przerwaniu przez nawigację ----------

  suite('popup — komunikat gdy job przerwany przez nawigację strony');

  {
    const ctxN = await bootPopup();
    const PN = ctxN.P;
    PN.state.job = { jobId: 'j-nav', status: 'running', rowCount: 5, pagesDone: 2 };

    // Zasymuluj wiadomość EXTRACTION_DONE z flagą interruptedByNavigation —
    // dokładnie taką, jaką wysyła background.js (recoverOrphanedJob).
    for (const fn of ctxN.mock.messageListeners) {
      fn({
        type: 'ionscrape/extraction-done',
        jobId: 'j-nav',
        rowCount: 5,
        status: 'stopped',
        interruptedByNavigation: true,
      });
    }
    await new Promise((r) => setTimeout(r, 30));

    assertTrue(
      PN.els.runStatus.textContent.includes('przeładowanie strony'),
      'status wyjaśnia, że paginacja spowodowała przeładowanie strony, a nie że użytkownik zatrzymał ręcznie'
    );
    assertTrue(PN.els.runStatus.textContent.includes('5'), 'status nadal pokazuje liczbę zebranych rekordów mimo przerwania');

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

  // ---------- Dociąganie podstron obejmuje WSZYSTKIE strony paginacji ----------
  //
  // Pytanie użytkownika: "czy przy pobieraniu z paginacji da się też pobrać
  // rzeczy z podstron?" Ten test dowodzi END-TO-END (przez prawdziwy
  // onRun -> EXTRACTION_DONE -> finishRun -> runDetailEnrichment), że TAK:
  // enrichment działa na PEŁNYM zbiorze wierszy zebranym przez paginator
  // (tu: 3 wiersze "z 2 stron"), nie tylko na pierwszej stronie/wierszu.

  suite('popup — dociąganie podstron obejmuje wszystkie strony z paginacji');

  {
    let detailFetchCount = 0;
    const detailDescriptions = { 'https://przyklad.test/a1': 'Opis A', 'https://przyklad.test/a2': 'Opis B', 'https://przyklad.test/a3': 'Opis C' };
    let lastCreatedUrl = null;

    const ctxP = await bootPopup({
      onTabMessage: (msg, tabId) => {
        if (msg.type === 'ionscrape/preview-request' && msg.recipe && msg.recipe.list && msg.recipe.list.itemSelector === ':root') {
          // To jest fetchDetailFields — jedno wywołanie na wiersz. Odpowiedź
          // dobieramy po URL-u karty, którą sami przed chwilą utworzyliśmy
          // (createdTabs), żeby udowodnić że KAŻDY wiersz dostaje WŁASNE dane
          // z WŁAŚCIWEJ podstrony, a nie te same dane powielone.
          detailFetchCount++;
          const url = ctxP.mock.createdTabs[tabId] && ctxP.mock.createdTabs[tabId].url;
          return { rows: [{ opis: detailDescriptions[url] || '???' }] };
        }
        return { ok: true };
      },
    });
    const PP = ctxP.P;

    PP.applyContainerResult({ itemSelector: 'li.p', itemSelectorXPath: '//li', matchCount: 3, snippetHtml: '' });
    PP.applyFieldResult({ selector: 'a', selectorXPath: './/a', snippetHtml: '', suggestedAttribute: 'href' });
    PP.state.recipe.fields[0].name = 'link';
    PP.state.recipe.detail = {
      enabled: true,
      linkFieldName: 'link',
      fields: [{ name: 'opis', selector: 'article', selectorType: 'css', attribute: 'text', transform: PP.defaultTransform() }],
    };

    await PP.onRun();
    const jobId = PP.state.job.jobId;

    // Zasiej WYNIK PAGINACJI: 3 wiersze zebrane z 2 "stron" — dokładnie to,
    // co realnie zapisałby content script po zakończeniu Paginator.run().
    ctxP.mock.storage.local['ionscrape_job_' + jobId] = {
      status: 'done',
      pagesDone: 2,
      rows: [
        { link: 'https://przyklad.test/a1' },
        { link: 'https://przyklad.test/a2' },
        { link: 'https://przyklad.test/a3' },
      ],
    };

    for (const fn of ctxP.mock.messageListeners) {
      fn({ type: 'ionscrape/extraction-done', jobId, rowCount: 3, status: 'done' });
    }
    await new Promise((r) => setTimeout(r, 300));

    assertEqual(detailFetchCount, 3, 'dociągnięto podstronę dla KAŻDEGO z 3 wierszy (obu stron paginacji), nie tylko pierwszego');
    assertEqual(PP.state.job.rows[0].opis, 'Opis A', 'wiersz z 1. strony dostał WŁASNY opis z podstrony');
    assertEqual(PP.state.job.rows[1].opis, 'Opis B', 'wiersz z 2. strony dostał WŁASNY opis z podstrony');
    assertEqual(PP.state.job.rows[2].opis, 'Opis C', 'trzeci wiersz też poprawnie dociągnięty');
    assertTrue(PP.els.runStatus.textContent.includes('z danymi z podstron'), 'status końcowy potwierdza dociągnięcie danych z podstron');

    ctxP.cleanup();
  }

  // ---------- Regresja: eksport widoczny za wcześnie w trakcie dociągania ----------
  //
  // Zgłoszenie: "eksport XLSX nie zawierał wszystkich rekordów, tylko z
  // pierwszej podstrony". Przyczyna: przyciski eksportu pojawiały się
  // natychmiast po podstawowej ekstrakcji, PRZED zakończeniem dociągania
  // podstron — kliknięcie eksportu w tym oknie łapało wiersze W POŁOWIE
  // wzbogacania (późniejsze jeszcze nieprzetworzone).

  suite('popup — eksport ukryty podczas dociągania podstron, widoczny dopiero po');

  {
    // Sterowalne opóźnienie każdego "dociągnięcia podstrony", żeby móc
    // sprawdzić stan przycisków W TRAKCIE trwania enrichmentu, nie tylko na
    // starcie i na końcu.
    let releaseFetch = null;
    const fetchGate = new Promise((resolve) => { releaseFetch = resolve; });

    const ctxE = await bootPopup({
      onTabMessage: async (msg) => {
        if (msg.type === 'ionscrape/preview-request' && msg.recipe && msg.recipe.list && msg.recipe.list.itemSelector === ':root') {
          await fetchGate; // trzymaj "w locie", dopóki test nie zwolni
          return { rows: [{ opis: 'X' }] };
        }
        return { ok: true };
      },
    });
    const PE = ctxE.P;

    PE.applyContainerResult({ itemSelector: 'li.p', itemSelectorXPath: '//li', matchCount: 1, snippetHtml: '' });
    PE.applyFieldResult({ selector: 'a', selectorXPath: './/a', snippetHtml: '', suggestedAttribute: 'href' });
    PE.state.recipe.fields[0].name = 'link';
    PE.state.recipe.detail = {
      enabled: true,
      linkFieldName: 'link',
      fields: [{ name: 'opis', selector: 'article', selectorType: 'css', attribute: 'text', transform: PE.defaultTransform() }],
    };

    await PE.onRun();
    const jobId = PE.state.job.jobId;
    ctxE.mock.storage.local['ionscrape_job_' + jobId] = {
      status: 'done',
      pagesDone: 1,
      rows: [{ link: 'https://przyklad.test/a1' }],
    };
    for (const fn of ctxE.mock.messageListeners) {
      fn({ type: 'ionscrape/extraction-done', jobId, rowCount: 1, status: 'done' });
    }

    // Odczekaj chwilę — enrichment WYSTARTOWAŁ, ale utknął na fetchGate.
    await new Promise((r) => setTimeout(r, 100));
    assertEqual(
      PE.els.exportRow.style.display,
      'none',
      'przyciski eksportu SĄ UKRYTE w trakcie dociągania podstron (regresja: pojawiały się za wcześnie)'
    );
    assertEqual(PE.els.saveRecipeRow.style.display, 'none', 'przycisk zapisu przepisu też ukryty w trakcie dociągania');

    // Zwolnij "w locie" wywołanie, pozwól enrichmentowi dokończyć.
    releaseFetch();
    await new Promise((r) => setTimeout(r, 150));

    assertEqual(PE.els.exportRow.style.display, '', 'przyciski eksportu pojawiają się DOPIERO po zakończeniu dociągania podstron');
    assertEqual(PE.state.job.rows[0].opis, 'X', 'do tego momentu wiersz jest już w pełni wzbogacony');

    ctxE.cleanup();
  }
};