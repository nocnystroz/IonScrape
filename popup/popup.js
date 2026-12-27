/*
 * IonScrape — punkt wejścia panelu narzędzia: bootstrap, cache elementów DOM,
 * podpięcie zdarzeń i obsługa zgody na domenę.
 *
 * Logika poszczególnych kroków mieszka w popup/modules/* (wspólna przestrzeń
 * `window.IonPopup`). Ten plik ma pozostać cienki — nowe funkcje dodawaj do
 * odpowiedniego modułu kroku, a tutaj tylko je podłącz.
 */
(function () {
  const P = window.IonPopup;
  const { MSG, Storage, Permissions, state, els } = P;
  const t = (k, ...a) => IonScrape.t(k, ...a);
  const esc = (v) => P.escapeHtml(v);

  // Napisy z pogrubionymi fragmentami w szablonie (data-str-rich): klucz
  // zdania → fragmenty wstawiane jako <strong> w miejsce $1, $2…
  const RICH_STRINGS = {
    ppDetailHowto2: () => [{ tag: 'strong', text: t('ppDetailHowto2Button') }, { tag: 'strong', text: t('ppDetailHowto2Tab') }],
    ppDetailHowto5: () => [{ tag: 'strong', text: t('ppDetailHowto5Button') }],
  };

  function applyRichStrings(root) {
    for (const el of root.querySelectorAll('[data-str-rich]')) {
      const parts = RICH_STRINGS[el.dataset.strRich];
      el.innerHTML = P.richHtml(el.dataset.strRich, ...(parts ? parts() : []));
    }
  }

  // ---------- Bootstrap ----------
  //
  // To UI działa jako PANEL BOCZNY (Side Panel API) zadokowany w oknie
  // przeglądarki. W przeciwieństwie do anchorowanego default_popup panel nie
  // zamyka się przy kliknięciu na stronie, co jest warunkiem działania trybu
  // wskazywania elementów.
  //
  // Panel jest związany z OKNEM, nie z kartą, więc sam ustala kartę docelową
  // (aktywna karta) i podąża za nią: background.js przysyła SET_TARGET_TAB
  // przy przełączeniu karty i po nawigacji. Szkice są zapisywane per karta,
  // więc powrót do poprzedniej karty przywraca dotychczasowy postęp.
  //
  // Ten sam plik obsługuje też otwarcie w pełnej karcie (przycisk ⤢ w
  // nagłówku) — wtedy karta docelowa jest przekazana jako ?tabId=... i
  // celowo NIE zmienia się przy przełączaniu kart, bo pełna karta sama jest
  // kartą aktywną.

  const pinnedTabId = (() => {
    const raw = new URLSearchParams(location.search).get('tabId');
    return raw ? parseInt(raw, 10) : null;
  })();

  document.addEventListener('DOMContentLoaded', async () => {
    const mainSlot = IonLayout.init({
      title: 'IonScrape',
      // Przy otwieraniu w pełnej karcie przypinamy AKTUALNĄ kartę docelową —
      // inaczej nowo otwarta karta narzędzia stałaby się kartą aktywną
      // i narzędzie celowałoby samo w siebie.
      fullscreenSearch: () => (state.tab ? `?tabId=${state.tab.id}` : ''),
      // ⚙ w nagłówku: Ustawienia (historia, zadania w tle, alerty) — v0.1.47.
      settings: true,
    });
    // Napisy poza szablonem aplikacji (nagłówek/stopka/bramka) + <html lang>.
    IonScrape.applyStrings(document.body);

    // Jednorazowa bramka: zasady prywatności trzeba zaakceptować, zanim
    // wtyczka zacznie cokolwiek robić. To NIE jest formalny regulamin
    // (wtyczka nie ma kont ani usługi, więc nie ma czego regulować) — to
    // jasne przedstawienie, jak działa: zero sieci, zgoda per domena (opcjonalny
    // tryb „wszystkie strony” jest domyślnie wyłączony, v0.1.48), dane
    // tylko lokalnie. Niezależne od zgody na KONKRETNĄ domenę (banner niżej).
    if (await Storage.isPrivacyAccepted()) {
      startApp(mainSlot);
    } else {
      renderPrivacyGate(mainSlot, () => startApp(mainSlot));
    }
  });

  async function startApp(mainSlot) {
    mainSlot.innerHTML = '';
    mainSlot.appendChild(document.getElementById('app-template').content.cloneNode(true));
    IonScrape.applyStrings(mainSlot); // napisy z shared/strings.js (data-str)
    applyRichStrings(mainSlot);
    cacheElements();
    bindStaticEvents();
    P.mountScheduleForm();
    // Zakładki, zwijane karty, widok prosty/pełny, pasek akcji, toasty (v0.1.45).
    await P.mountShell(mainSlot);
    // Pasek z prośbą o ocenę — po mountShell, bo opakowuje P.toast.
    await P.mountRatingBar(mainSlot);
    // Walidacja inline pól liczbowych i formularzy (v0.1.46, IonLayout.Validate).
    if (P.mountInlineValidation) P.mountInlineValidation(mainSlot);

    chrome.runtime.onMessage.addListener((message) => {
      // W trybie przypiętym (pełna karta) ignorujemy zmiany aktywnej karty.
      // Ignorujemy też, gdy TO MY sami otworzyliśmy nową aktywną kartę do
      // podglądu podstrony (state.ignoreTabSwitch) — inaczej panel
      // przełączyłby cały swój kontekst na tę nową kartę i pokazywałby dla
      // niej świeży, pusty workflow "Wskaż listę", gubiąc konfigurację
      // oryginalnej strony (patrz detailStep.js).
      if (message && message.type === MSG.SET_TARGET_TAB && !pinnedTabId && !state.ignoreTabSwitch) {
        loadForTab(message.tabId);
      }
      // Akcja z menu kontekstowego (PPM) dla już otwartego panelu. Tryb
      // pełnej karty jej nie wykonuje — inaczej zrobiłyby to dwie instancje.
      if (message && message.type === MSG.CAPTURE_ACTION && !pinnedTabId) {
        P.handleCaptureAction(message.action);
      }
    });

    // Tryb „wszystkie strony” włączony/cofnięty gdziekolwiek (Ustawienia,
    // chrome://extensions): panel przelicza widok bieżącej karty (v0.1.48).
    const onPermChange = (perm) => {
      if (perm && (perm.origins || []).some((o) => Permissions.isBroadPattern(o))) P.reloadCurrentTab();
    };
    if (chrome.permissions && chrome.permissions.onAdded) chrome.permissions.onAdded.addListener(onPermChange);
    if (chrome.permissions && chrome.permissions.onRemoved) chrome.permissions.onRemoved.addListener(onPermChange);

    if (pinnedTabId) {
      await loadForTab(pinnedTabId);
      return;
    }
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab) await loadForTab(tab.id);
    else renderUnsupportedPage();
    // Panel otwarty z menu kontekstowego: akcja czeka w storage.session.
    await P.consumePendingCapture();
  }

  function renderPrivacyGate(mainSlot, onAccept) {
    // Treść bramki z _locales (tłumaczona precyzyjnie — to obietnice o prywatności).
    const strong = (text) => ({ tag: 'strong', text });
    mainSlot.innerHTML = `
      <div class="ion-privacy-gate">
        <h2>${esc(t('ppPrivTitle'))}</h2>
        <p>${P.richHtml('ppPrivIntro', strong(t('ppPrivLocal')))}</p>
        <ul>
          <li>${P.richHtml('ppPriv1', strong(t('ppPriv1Title')))}</li>
          <li>${P.richHtml('ppPriv2', strong(t('ppPriv2Title')))}</li>
          <li>${P.richHtml('ppPriv3', strong(t('ppPriv3Title')), { tag: 'code', text: 'chrome.storage' })}</li>
          <li>${P.richHtml('ppPriv4', strong(t('ppPriv4Title')))}</li>
        </ul>
        <p class="ion-muted">${esc(t('ppPrivDetails'))}</p>
        <button id="btn-privacy-accept" class="ion-btn" type="button">${esc(t('ppPrivAccept'))}</button>
      </div>`;
    mainSlot.querySelector('#btn-privacy-accept').addEventListener('click', async () => {
      await Storage.setPrivacyAccepted();
      onAccept();
    });
  }

  P.loadForTab = loadForTab;

  async function loadForTab(tabId) {
    // Przełączenie na inną kartę = inny cel: porzucamy stan poprzedniej karty,
    // żeby przepis jednej strony nie "wyciekł" na drugą. Szkic poprzedniej
    // karty ZOSTAJE w storage i wróci przy powrocie na nią.
    if (state.tab && state.tab.id !== tabId) {
      state.recipes = [];
      await P.resetWorkspace();
    }

    let tab;
    try {
      tab = await chrome.tabs.get(tabId);
    } catch {
      renderBanner('warn', esc(t('ppTabClosed')));
      return;
    }
    state.tab = tab;

    // Brak `tab.url` NIE znaczy, że strona jest niewspierana — znaczy, że nie
    // mamy jeszcze prawa odczytać jej adresu. Chrome udostępnia URL tylko przy
    // host permission dla tej domeny albo przy świeżym grancie `activeTab`
    // (kliknięcie ikony). Przy przełączaniu kart panel nie dostaje takiego
    // grantu, więc dla domen jeszcze niezatwierdzonych trzeba poprosić
    // użytkownika o kliknięcie ikony. Kliknięcie ikony (background.js →
    // action.onClicked) daje grant activeTab i wysyła panelowi
    // SET_TARGET_TAB, więc ten widok odświeża się sam (v0.1.48: baner mówi o
    // tym wprost i oferuje opcjonalny tryb „wszystkie strony”).
    if (!tab || !tab.url) {
      // W trybie „wszystkie strony” każda karta http(s) ma widoczny adres —
      // brak adresu znaczy wtedy stronę wewnętrzną/nieobsługiwaną.
      if (await Permissions.hasBroadAccess()) return renderUnsupportedPage();
      renderNoUrlAccessBanner();
      return;
    }

    state.origin = Permissions.originFromUrl(tab.url);
    if (!state.origin) return renderUnsupportedPage();

    state.hostname = new URL(tab.url).hostname;
    // isApproved, nie samo contains: w opcjonalnym trybie „wszystkie strony”
    // contains zwraca true wszędzie, a panel ma działać (wstrzykiwać skrypt,
    // pokazywać kroki) dopiero po JAWNYM włączeniu domeny (v0.1.48).
    state.domainApproved = await Permissions.isApproved(state.origin);
    state.broadAccess = await Permissions.hasBroadAccess();
    renderDomainBanner();
    if (!state.domainApproved) return;

    await P.ensureContentInjected();
    await P.loadRecipes();

    const draft = await Storage.getDraft(state.tab.id);
    if (draft) state.recipe = P.normalizeRecipe(draft);
    // Ramki (iframe) dostępne na tej karcie + dopasowanie ramki z przepisu.
    await P.refreshFrames();
    if (draft) {
      P.renderAll();
      P.schedulePreview();
      P.refreshListHighlight();
    }

    await P.checkExistingJob();
    await P.checkExistingBatch();
    await syncZoomSlider();
    // Warstwa nad stroną: adnotacje/reguły ze storage + stan nakładki na
    // karcie (na końcu — dodatek, nie blokuje reszty panelu).
    await P.refreshLayer();
    // „Ostatnie przebiegi” tej domeny (v0.1.47).
    await P.renderRecentRuns();
  }

  // Suwak ma pokazywać RZECZYWISTE powiększenie karty (użytkownik mógł je
  // zmienić sam, np. Ctrl+/-), a nie zawsze 100%.
  async function syncZoomSlider() {
    const percent = await P.readPageZoom();
    els.zoomSlider.value = String(percent);
    els.zoomValue.textContent = `${percent}%`;
  }

  function cacheElements() {
    // Object.assign, nie podmiana obiektu — moduły trzymają referencję do
    // `P.els` od momentu załadowania (patrz komentarz w core.js).
    Object.assign(els, {
      domainBanner: P.qs('#domain-banner'),
      recipeBar: P.qs('#recipe-bar'),
      recipeHealth: P.qs('#recipe-health'),
      btnReset: P.qs('#btn-reset'),
      zoomSlider: P.qs('#zoom-slider'),
      zoomValue: P.qs('#zoom-value'),
      btnZoomReset: P.qs('#btn-zoom-reset'),
      listCard: P.qs('#list-card'),
      frameRow: P.qs('#frame-row'),
      frameSelect: P.qs('#frame-select'),
      btnRefreshFrames: P.qs('#btn-refresh-frames'),
      frameStatus: P.qs('#frame-status'),
      listSummary: P.qs('#list-summary'),
      listSelectorRow: P.qs('#list-selector-row'),
      listSelectorInput: P.qs('#list-selector-input'),
      btnListToggleXpath: P.qs('#btn-list-toggle-xpath'),
      listMatchCount: P.qs('#list-match-count'),
      listSnippetDetails: P.qs('#list-snippet-details'),
      listSnippetCode: P.qs('#list-snippet-code'),
      btnPickContainer: P.qs('#btn-pick-container'),
      btnAutoDetect: P.qs('#btn-auto-detect'),
      highlightList: P.qs('#highlight-list'),
      autoDetectResults: P.qs('#auto-detect-results'),
      fieldsCard: P.qs('#fields-card'),
      fieldsList: P.qs('#fields-list'),
      btnPickField: P.qs('#btn-pick-field'),
      btnAddComputed: P.qs('#btn-add-computed'),
      imagesDetails: P.qs('#images-details'),
      imagesColumns: P.qs('#images-columns'),
      imagesFolder: P.qs('#images-folder'),
      imagesPattern: P.qs('#images-pattern'),
      imagesMaxFiles: P.qs('#images-max-files'),
      imagesMaxMb: P.qs('#images-max-mb'),
      imagesConcurrency: P.qs('#images-concurrency'),
      imagesDelay: P.qs('#images-delay'),
      imagesAddColumn: P.qs('#images-add-column'),
      imagesAuto: P.qs('#images-auto'),
      btnImagesDownload: P.qs('#btn-images-download'),
      imagesStatus: P.qs('#images-status'),
      paginationCard: P.qs('#pagination-card'),
      paginationEnabled: P.qs('#pagination-enabled'),
      paginationOptions: P.qs('#pagination-options'),
      paginationModeHint: P.qs('#pagination-mode-hint'),
      paginationNextRow: P.qs('#pagination-next-row'),
      paginationPatternRow: P.qs('#pagination-pattern-row'),
      paginationPatternInput: P.qs('#pagination-pattern-input'),
      btnPatternSuggest: P.qs('#btn-pattern-suggest'),
      paginationPatternFrom: P.qs('#pagination-pattern-from'),
      paginationPatternTo: P.qs('#pagination-pattern-to'),
      paginationPatternStep: P.qs('#pagination-pattern-step'),
      paginationPatternPreview: P.qs('#pagination-pattern-preview'),
      btnPickPagination: P.qs('#btn-pick-pagination'),
      paginationNextSummary: P.qs('#pagination-next-summary'),
      paginationSelectorRow: P.qs('#pagination-selector-row'),
      paginationSelectorInput: P.qs('#pagination-selector-input'),
      btnPaginationToggleXpath: P.qs('#btn-pagination-toggle-xpath'),
      paginationSnippetDetails: P.qs('#pagination-snippet-details'),
      paginationSnippetCode: P.qs('#pagination-snippet-code'),
      paginationMax: P.qs('#pagination-max'),
      paginationDelay: P.qs('#pagination-delay'),
      paginationTimeout: P.qs('#pagination-timeout'),
      dedupeEnabled: P.qs('#dedupe-enabled'),
      detailCard: P.qs('#detail-card'),
      detailEnabled: P.qs('#detail-enabled'),
      detailOptions: P.qs('#detail-options'),
      detailLinkField: P.qs('#detail-link-field'),
      detailFieldsList: P.qs('#detail-fields-list'),
      btnAddDetailField: P.qs('#btn-add-detail-field'),
      btnCloseDetailPreview: P.qs('#btn-close-detail-preview'),
      detailStatus: P.qs('#detail-status'),
      detailStructPath: P.qs('#detail-struct-path'),
      btnAddDetailStruct: P.qs('#btn-add-detail-struct'),
      detailConcurrency: P.qs('#detail-concurrency'),
      detailDelay: P.qs('#detail-delay'),
      detailRetries: P.qs('#detail-retries'),
      runCard: P.qs('#run-card'),
      btnRun: P.qs('#btn-run'),
      btnStop: P.qs('#btn-stop'),
      btnPause: P.qs('#btn-pause'),
      runStatus: P.qs('#run-status'),
      previewWrap: P.qs('#preview-table-wrap'),
      exportRow: P.qs('#export-row'),
      btnExportCsv: P.qs('#btn-export-csv'),
      btnExportJson: P.qs('#btn-export-json'),
      btnExportXlsx: P.qs('#btn-export-xlsx'),
      btnExportMd: P.qs('#btn-export-md'),
      saveRecipeRow: P.qs('#save-recipe-row'),
      recipeNameInput: P.qs('#recipe-name-input'),
      btnSaveRecipe: P.qs('#btn-save-recipe'),
      btnSaveRecipeNew: P.qs('#btn-save-recipe-new'),
      btnExportJsonl: P.qs('#btn-export-jsonl'),
      btnCopyTsv: P.qs('#btn-copy-tsv'),
      exportStatus: P.qs('#export-status'),
      recipeScheduleSlot: P.qs('#recipe-schedule-slot'),
      markdownCard: P.qs('#markdown-card'),
      mdClean: P.qs('#md-clean'),
      btnMdPick: P.qs('#btn-md-pick'),
      btnMdPage: P.qs('#btn-md-page'),
      mdStatus: P.qs('#md-status'),
      mdResult: P.qs('#md-result'),
      mdPreview: P.qs('#md-preview'),
      btnMdDownload: P.qs('#btn-md-download'),
      btnMdCopy: P.qs('#btn-md-copy'),
      btnOpenJina: P.qs('#btn-open-jina'),
      captureCard: P.qs('#capture-card'),
      btnShotPage: P.qs('#btn-shot-page'),
      btnShotPick: P.qs('#btn-shot-pick'),
      btnPrintPage: P.qs('#btn-print-page'),
      btnPrintPick: P.qs('#btn-print-pick'),
      capFrameRow: P.qs('#cap-frame-row'),
      capFrameSelect: P.qs('#cap-frame-select'),
      btnShotFrame: P.qs('#btn-shot-frame'),
      btnPrintFrame: P.qs('#btn-print-frame'),
      capPreload: P.qs('#cap-preload'),
      capMaxFrames: P.qs('#cap-max-frames'),
      capMaxHeight: P.qs('#cap-max-height'),
      capPause: P.qs('#cap-pause'),
      capPrintWarning: P.qs('#cap-print-warning'),
      btnCapCancel: P.qs('#btn-cap-cancel'),
      capStatus: P.qs('#cap-status'),
      capConsent: P.qs('#cap-consent'),
      btnCapFrameConsent: P.qs('#btn-cap-frame-consent'),
      btnBatchOpen: P.qs('#btn-batch-open'),
      batchCard: P.qs('#batch-card'),
      batchUrls: P.qs('#batch-urls'),
      btnBatchLoadFile: P.qs('#btn-batch-load-file'),
      batchFile: P.qs('#batch-file'),
      btnBatchCheck: P.qs('#btn-batch-check'),
      batchPreview: P.qs('#batch-preview'),
      batchConcurrency: P.qs('#batch-concurrency'),
      batchDelay: P.qs('#batch-delay'),
      batchRetries: P.qs('#batch-retries'),
      batchLimit: P.qs('#batch-limit'),
      batchDedupeScope: P.qs('#batch-dedupe-scope'),
      batchIncludeSource: P.qs('#batch-include-source'),
      batchSaveInRecipe: P.qs('#batch-save-in-recipe'),
      btnBatchStart: P.qs('#btn-batch-start'),
      btnBatchPause: P.qs('#btn-batch-pause'),
      btnBatchCancel: P.qs('#btn-batch-cancel'),
      btnBatchRetry: P.qs('#btn-batch-retry'),
      batchConsentStatus: P.qs('#batch-consent-status'),
      batchProgress: P.qs('#batch-progress'),
      batchTableWrap: P.qs('#batch-table-wrap'),
      batchExportRow: P.qs('#batch-export-row'),
      btnBatchExportCsv: P.qs('#btn-batch-export-csv'),
      btnBatchExportJson: P.qs('#btn-batch-export-json'),
      btnBatchExportXlsx: P.qs('#btn-batch-export-xlsx'),
      btnBatchExportMd: P.qs('#btn-batch-export-md'),
      quickCard: P.qs('#quick-card'),
      btnQxEmails: P.qs('#btn-qx-emails'),
      btnQxPhones: P.qs('#btn-qx-phones'),
      btnQxLinks: P.qs('#btn-qx-links'),
      btnQxImages: P.qs('#btn-qx-images'),
      btnQxTables: P.qs('#btn-qx-tables'),
      qxScopePage: P.qs('#qx-scope-page'),
      qxScopeElement: P.qs('#qx-scope-element'),
      btnQxPickScope: P.qs('#btn-qx-pick-scope'),
      qxScopeLabel: P.qs('#qx-scope-label'),
      qxFrameRow: P.qs('#qx-frame-row'),
      qxFrameSelect: P.qs('#qx-frame-select'),
      qxEmailObfuscation: P.qs('#qx-email-obfuscation'),
      qxLinksScope: P.qs('#qx-links-scope'),
      qxLinksSkipSpecial: P.qs('#qx-links-skip-special'),
      qxImagesSkipSmall: P.qs('#qx-images-skip-small'),
      qxImagesMin: P.qs('#qx-images-min'),
      qxImagesSkipData: P.qs('#qx-images-skip-data'),
      qxImagesCss: P.qs('#qx-images-css'),
      qxTablesHeader: P.qs('#qx-tables-header'),
      qxTablesKeepLinks: P.qs('#qx-tables-keep-links'),
      qxTablesSkipHidden: P.qs('#qx-tables-skip-hidden'),
      qxHistory: P.qs('#qx-history'),
      qxRecipeBox: P.qs('#qx-recipe-box'),
      qxRecipeLabel: P.qs('#qx-recipe-label'),
      btnQxRecipeRun: P.qs('#btn-qx-recipe-run'),
      btnQxRecipeBatch: P.qs('#btn-qx-recipe-batch'),
      btnQxRecipeSave: P.qs('#btn-qx-recipe-save'),
      qxStatus: P.qs('#qx-status'),
      qxTables: P.qs('#qx-tables'),
      btnQxPickTable: P.qs('#btn-qx-pick-table'),
      qxTablesAll: P.qs('#qx-tables-all'),
      qxTablesList: P.qs('#qx-tables-list'),
      btnQxTablesExtract: P.qs('#btn-qx-tables-extract'),
      qxResult: P.qs('#qx-result'),
      qxTableSwitchRow: P.qs('#qx-table-switch-row'),
      qxTableSwitch: P.qs('#qx-table-switch'),
      qxPreviewNote: P.qs('#qx-preview-note'),
      qxPreview: P.qs('#qx-preview'),
      btnQxExportCsv: P.qs('#btn-qx-export-csv'),
      btnQxExportJson: P.qs('#btn-qx-export-json'),
      btnQxExportXlsx: P.qs('#btn-qx-export-xlsx'),
      btnQxExportMd: P.qs('#btn-qx-export-md'),
      btnQxCopy: P.qs('#btn-qx-copy'),
      qxExportHint: P.qs('#qx-export-hint'),
      qxSaveTableRow: P.qs('#qx-save-table-row'),
      qxSaveTableName: P.qs('#qx-save-table-name'),
      btnQxSaveTable: P.qs('#btn-qx-save-table'),
    });
    // Karta „🧬 Dane strukturalne i podsłuch JSON” (modules/structStep.js).
    P.cacheStructElements();
    // „Eksport mostkowy”: skrypt z przepisu i webhook (modules/bridgeStep.js).
    P.cacheBridgeElements();
    // Karta „🤖 Automatyzacja” (modules/automationStep.js, v0.1.42).
    P.cacheAutoElements();
    // „🧩 Warstwa nad stroną” i klasyfikacja regułami (v0.1.43).
    P.cacheLayerElements();
    P.cacheClassifyElements();
  }

  function bindStaticEvents() {
    // "Zacznij od nowa" — czyści konfigurację i zapisany szkic tej karty.
    // Zapisane przepisy zostają nietknięte (usuwa się je w Ustawieniach).
    // Z powiadomieniem „Cofnij” (modules/uxShell.js).
    els.btnReset.addEventListener('click', () => P.onResetWithUndo());

    // Suwak powiększenia strony docelowej.
    els.zoomSlider.addEventListener('input', () => {
      const percent = parseInt(els.zoomSlider.value, 10);
      els.zoomValue.textContent = `${percent}%`;
      P.setPageZoom(percent);
    });
    els.btnZoomReset.addEventListener('click', () => {
      els.zoomSlider.value = '100';
      els.zoomValue.textContent = '100%';
      P.setPageZoom(100);
    });

    // Krok 1: kontener listy
    els.btnPickContainer.addEventListener('click', P.onPickContainer);
    els.highlightList.addEventListener('change', () => {
      state.highlightList = els.highlightList.checked;
      P.refreshListHighlight();
    });
    els.btnAutoDetect.addEventListener('click', P.onAutoDetect);
    els.frameSelect.addEventListener('change', P.onFrameChange);
    els.btnRefreshFrames.addEventListener('click', P.refreshFrames);

    let listSelectorTimer = null;
    els.listSelectorInput.addEventListener('input', () => {
      const l = state.recipe.list;
      if (!l) return;
      if (l.selectorType === 'xpath') l.itemSelectorXPath = els.listSelectorInput.value;
      else l.itemSelector = els.listSelectorInput.value;
      P.saveDraft();
      clearTimeout(listSelectorTimer);
      listSelectorTimer = setTimeout(async () => {
        await P.recountListMatches();
        P.schedulePreview();
      }, 300);
    });
    els.btnListToggleXpath.addEventListener('click', () => {
      const l = state.recipe.list;
      if (!l) return;
      l.selectorType = l.selectorType === 'css' ? 'xpath' : 'css';
      els.listSelectorInput.value = P.listSelectorValue();
      els.btnListToggleXpath.textContent = l.selectorType.toUpperCase();
      P.recountListMatches();
      P.schedulePreview();
      P.saveDraft();
    });

    // Krok 2: pola
    els.btnPickField.addEventListener('click', P.onPickField);
    // Autopropozycja kolumn (v0.1.47)
    P.bindFieldSuggestEvents();
    els.btnAddComputed.addEventListener('click', P.onAddComputedField);
    // Pobieranie obrazów z wyników (krok 5)
    P.bindImagesEvents();

    // Krok 3: paginacja (wszystkie tryby — patrz modules/paginationStep.js)
    P.bindPaginationEvents();

    // Krok 4: dane z podstron
    els.detailEnabled.addEventListener('change', () => {
      state.recipe.detail.enabled = els.detailEnabled.checked;
      els.detailOptions.style.display = state.recipe.detail.enabled ? '' : 'none';
      P.saveDraft();
    });
    els.detailLinkField.addEventListener('change', () => {
      state.recipe.detail.linkFieldName = els.detailLinkField.value || null;
      P.saveDraft();
    });
    els.btnAddDetailField.addEventListener('click', P.onAddDetailField);
    els.btnCloseDetailPreview.addEventListener('click', P.onCloseDetailPreview);
    P.bindDetailEvents();

    // Krok 5: uruchomienie, eksport, zapis przepisu
    els.btnRun.addEventListener('click', P.onRun);
    els.btnStop.addEventListener('click', P.onStop);
    els.btnPause.addEventListener('click', P.onPauseResume);
    els.btnExportCsv.addEventListener('click', () => P.exportRows('csv'));
    els.btnExportJson.addEventListener('click', () => P.exportRows('json'));
    els.btnExportXlsx.addEventListener('click', () => P.exportRows('xlsx'));
    els.btnExportMd.addEventListener('click', () => P.exportRows('md'));
    els.btnExportJsonl.addEventListener('click', () => P.exportRows('jsonl'));
    els.btnCopyTsv.addEventListener('click', P.onCopyResultsTsv);
    els.btnSaveRecipe.addEventListener('click', () => P.onSaveRecipe());
    els.btnSaveRecipeNew.addEventListener('click', () => P.onSaveRecipe({ asNew: true }));
    // Usunięcie komunikatu „podaj nazwę” po wpisaniu nazwy (U3).
    els.recipeNameInput.addEventListener('input', () => {
      if (els.recipeNameInput.value.trim() && IonLayout.Validate) IonLayout.Validate.markField(els.recipeNameInput, null);
    });

    // Krok 6: „Wiele URL-i naraz” (ten sam przepis na liście adresów)
    P.bindBatchEvents();

    // Zapis strony/elementu jako Markdown + „Otwórz w r.jina.ai”
    P.bindMarkdownEvents();

    // Zrzuty ekranu i druk/PDF (te same akcje co menu PPM)
    P.bindCaptureEvents();

    // „Szybkie wyciąganie” (ekstraktory jednym kliknięciem) i tryb tabeli
    P.bindQuickEvents();

    // Dane strukturalne, podsłuch JSON i endpoint jako źródło przepisu
    P.bindStructEvents();

    // Eksport jako skrypt i webhook (v0.1.41)
    P.bindBridgeEvents();

    // Automatyzacja kliknięć: nagrywanie, edytor, odtwarzanie (v0.1.42)
    P.bindAutoEvents();

    // Warstwa nad stroną (adnotacje, reguły ukrywania) i klasyfikacja regułami (v0.1.43)
    P.bindLayerEvents();
    P.bindClassifyEvents();

    // „Ostatnie przebiegi” i linki do Ustawień (v0.1.47, modules/recentRuns.js)
    P.bindRecentRuns();
  }

  // ---------- Banner zgody na domenę ----------

  function renderBanner(kind, html) {
    els.domainBanner.innerHTML = `<div class="ion-banner ${kind}">${html}</div>`;
    els.listCard.style.display = 'none';
    const recent = P.qs('#recent-runs');
    if (recent) recent.style.display = 'none';
    P.renderMarkdownCard();
    P.renderCaptureCard();
    P.renderQuickCard();
    P.renderStructCard();
    P.renderAutoCard();
    P.renderLayerCard();
  }

  function renderUnsupportedPage() {
    renderBanner('warn', esc(t('ppUnsupported')));
  }

  // Baner „brak dostępu do adresu karty” (v0.1.48): jeden jasny krok,
  // krótkie „dlaczego” i opcjonalny tryb „wszystkie strony”. Przycisk tylko
  // pokazuje potwierdzenie — prośba do Chrome pada dopiero w jego obsłudze
  // kliknięcia (shared/broadAccess.js).
  function renderNoUrlAccessBanner() {
    renderBanner(
      'warn',
      `<div class="ion-nourl-step"><strong>${esc(t('ppNoUrlAccess'))}</strong></div>
       <div class="ion-muted ion-nourl-why">${esc(t('ppNoUrlAccessWhy'))}</div>
       <div class="ion-muted ion-nourl-broad">${esc(t('ppNoUrlAccessBroadHint'))}</div>
       <div id="nourl-broad-offer"></div>`
    );
    const box = document.getElementById('nourl-broad-offer');
    if (box && IonScrape.BroadAccess) {
      IonScrape.BroadAccess.mountOffer(box, { onGranted: () => P.reloadCurrentTab() });
    }
  }

  // Ponowne wczytanie bieżącej karty (np. po włączeniu/cofnięciu trybu
  // „wszystkie strony”). Zbite w jedno wywołanie — zmiana zgody przychodzi
  // i z naszego przycisku, i ze zdarzenia permissions.onAdded/onRemoved.
  let reloadTimer = null;
  let reloadWaiters = [];
  P.reloadCurrentTab = function reloadCurrentTab() {
    return new Promise((resolve) => {
      reloadWaiters.push(resolve);
      clearTimeout(reloadTimer);
      reloadTimer = setTimeout(async () => {
        const waiters = reloadWaiters;
        reloadWaiters = [];
        try {
          let id = pinnedTabId || (state.tab && state.tab.id);
          if (!id) {
            const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
            id = tab && tab.id;
          }
          if (id) await loadForTab(id);
        } finally {
          for (const w of waiters) w();
        }
      }, 30);
    });
  };

  function renderDomainBanner() {
    if (state.domainApproved) {
      els.domainBanner.innerHTML = `<div class="ion-banner ok">${P.richHtml('ppDomainApproved', { tag: 'strong', text: state.hostname })}</div>`;
      els.listCard.style.display = '';
      P.renderMarkdownCard();
      P.renderCaptureCard();
      P.renderQuickCard();
      P.renderStructCard();
      P.renderAutoCard();
      P.renderLayerCard();
      return;
    }
    // W trybie „wszystkie strony” to samo kliknięcie włącza wtyczkę na tej
    // domenie bez okna Chrome (zgoda jest już objęta szerokim wzorcem) —
    // mówimy to wprost, żeby nikt nie szukał okna, które się nie pojawi.
    renderBanner(
      'warn',
      `<span>${P.richHtml('ppDomainNotApproved', { tag: 'strong', text: state.hostname })}</span>
       <button id="btn-approve-domain" class="ion-btn" type="button">${esc(t('ppApproveButton'))}</button>${
         state.broadAccess ? `<div class="ion-muted ion-approve-broad-note">${esc(t('ppApproveBroadNote'))}</div>` : ''
       }`
    );
    document.getElementById('btn-approve-domain').addEventListener('click', onApproveDomain);
  }

  async function onApproveDomain() {
    // chrome.permissions.request musi być wywołane bezpośrednio w reakcji na
    // gest użytkownika — Permissions.request robi to synchronicznie wewnątrz
    // konstruktora Promise, więc user-gesture jest zachowany.
    if (!(await Permissions.request([state.origin]))) return;
    await Storage.addDomain(state.hostname, state.origin);
    state.domainApproved = true;
    renderDomainBanner();
    await P.ensureContentInjected();
    await P.loadRecipes();
    await P.refreshFrames();
    // Akcja z menu PPM czekała na zgodę — wykonaj ją teraz.
    await P.resumePendingCapture();
    await P.refreshLayer();
    await P.renderRecentRuns();
  }

  // ---------- Render pełnego stanu (np. po wczytaniu przepisu) ----------

  P.renderAll = function renderAll() {
    const hasList = !!state.recipe.list;
    P.renderListSummary();
    els.fieldsCard.style.display = hasList ? '' : 'none';
    els.paginationCard.style.display = hasList ? '' : 'none';
    els.runCard.style.display = hasList ? '' : 'none';
    P.renderFieldsList();
    if (P.renderImagesCard) P.renderImagesCard();

    P.renderPaginationOptions();
    P.renderScheduleForm();
    if (P.renderBatchForm) P.renderBatchForm();
    if (P.renderFrameSelect) P.renderFrameSelect();
    if (P.renderQuickRecipeBox) P.renderQuickRecipeBox(); // wczytany przepis typu „tabela”
    if (P.renderWebhookForm) P.renderWebhookForm(); // webhook przepisu (krok 5)
    if (P.renderAutoEditor) P.renderAutoEditor(); // automatyzacja kliknięć (v0.1.42)
    if (P.renderClassifyEditor) P.renderClassifyEditor(); // klasyfikacja regułami (v0.1.43)
    if (P.renderLayerRecipeOptions) P.renderLayerRecipeOptions(); // „pomijaj ukryte regułą” (v0.1.43)
    if (P.renderSaveRecipeRow) P.renderSaveRecipeRow(); // zapis przed przebiegiem (v0.1.47)
    els.highlightList.checked = state.highlightList !== false;
  };
})();
