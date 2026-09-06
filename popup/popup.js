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
    });

    // Jednorazowa bramka: zasady prywatności trzeba zaakceptować, zanim
    // wtyczka zacznie cokolwiek robić. To NIE jest formalny regulamin
    // (wtyczka nie ma kont ani usługi, więc nie ma czego regulować) — to
    // jasne przedstawienie, jak działa: zero sieci, zgoda per domena, dane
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
    cacheElements();
    bindStaticEvents();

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
    });

    if (pinnedTabId) {
      await loadForTab(pinnedTabId);
      return;
    }
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab) await loadForTab(tab.id);
    else renderUnsupportedPage();
  }

  function renderPrivacyGate(mainSlot, onAccept) {
    mainSlot.innerHTML = `
      <div class="ion-privacy-gate">
        <h2>Zanim zaczniesz</h2>
        <p>IonScrape działa w <strong>100% lokalnie</strong> — to informacja o zasadach, nie regulamin usługi (nie ma tu kont ani usługi, którą można by regulować):</p>
        <ul>
          <li>🔒 <strong>Zero komunikacji z jakimkolwiek serwerem.</strong> Cała logika, dane i eksporty działają wyłącznie w Twojej przeglądarce.</li>
          <li>🌐 <strong>Żadna domena nie ma domyślnego dostępu.</strong> Zanim wtyczka dotknie danej strony, musisz jawnie zezwolić przez natywne okno zgody Chrome — jedna domena na raz.</li>
          <li>💾 <strong>Dane żyją tylko lokalnie</strong> (<code>chrome.storage</code>) — zebrane rekordy, zapisane przepisy i whitelist domen nigdzie nie są wysyłane.</li>
          <li>↩️ <strong>Pełna kontrola.</strong> Dostęp do każdej domeny możesz cofnąć w dowolnej chwili w Ustawieniach wtyczki.</li>
        </ul>
        <p class="ion-muted">Szczegóły: sekcja „Prywatność i bezpieczeństwo” w README projektu.</p>
        <button id="btn-privacy-accept" class="ion-btn" type="button">Rozumiem i akceptuję</button>
      </div>`;
    mainSlot.querySelector('#btn-privacy-accept').addEventListener('click', async () => {
      await Storage.setPrivacyAccepted();
      onAccept();
    });
  }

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
      renderBanner('warn', 'Karta ze stroną docelową została zamknięta.');
      return;
    }
    state.tab = tab;

    // Brak `tab.url` NIE znaczy, że strona jest niewspierana — znaczy, że nie
    // mamy jeszcze prawa odczytać jej adresu. Chrome udostępnia URL tylko przy
    // host permission dla tej domeny albo przy świeżym grancie `activeTab`
    // (kliknięcie ikony). Przy przełączaniu kart panel nie dostaje takiego
    // grantu, więc dla domen jeszcze niezatwierdzonych trzeba poprosić
    // użytkownika o kliknięcie ikony.
    if (!tab || !tab.url) {
      renderBanner(
        'warn',
        'Kliknij ikonę IonScrape na pasku narzędzi, aby użyć wtyczki na tej stronie.<br />' +
          '<span class="ion-muted">Wtyczka celowo nie ma dostępu do adresów kart, dopóki jej o to nie poprosisz.</span>'
      );
      return;
    }

    state.origin = Permissions.originFromUrl(tab.url);
    if (!state.origin) return renderUnsupportedPage();

    state.hostname = new URL(tab.url).hostname;
    state.domainApproved = await Permissions.contains([state.origin]);
    renderDomainBanner();
    if (!state.domainApproved) return;

    await P.ensureContentInjected();
    await P.loadRecipes();

    const draft = await Storage.getDraft(state.tab.id);
    if (draft) {
      state.recipe = P.normalizeRecipe(draft);
      P.renderAll();
      P.schedulePreview();
      P.refreshListHighlight();
    }

    await P.checkExistingJob();
    await syncZoomSlider();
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
      paginationCard: P.qs('#pagination-card'),
      paginationEnabled: P.qs('#pagination-enabled'),
      paginationOptions: P.qs('#pagination-options'),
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
      runCard: P.qs('#run-card'),
      btnRun: P.qs('#btn-run'),
      btnStop: P.qs('#btn-stop'),
      runStatus: P.qs('#run-status'),
      previewWrap: P.qs('#preview-table-wrap'),
      exportRow: P.qs('#export-row'),
      btnExportCsv: P.qs('#btn-export-csv'),
      btnExportJson: P.qs('#btn-export-json'),
      btnExportXlsx: P.qs('#btn-export-xlsx'),
      saveRecipeRow: P.qs('#save-recipe-row'),
      recipeNameInput: P.qs('#recipe-name-input'),
      btnSaveRecipe: P.qs('#btn-save-recipe'),
    });
  }

  function bindStaticEvents() {
    // "Zacznij od nowa" — czyści konfigurację i zapisany szkic tej karty.
    // Zapisane przepisy zostają nietknięte (usuwa się je w Ustawieniach).
    els.btnReset.addEventListener('click', () => P.resetWorkspace({ clearStoredDraft: true }));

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

    // Krok 3: paginacja
    els.paginationEnabled.addEventListener('change', () => {
      state.recipe.pagination.enabled = els.paginationEnabled.checked;
      els.paginationOptions.style.display = state.recipe.pagination.enabled ? '' : 'none';
      P.saveDraft();
    });
    document.querySelectorAll('input[name="pagination-mode"]').forEach((radio) =>
      radio.addEventListener('change', (e) => {
        state.recipe.pagination.mode = e.target.value;
        els.btnPickPagination.style.display = e.target.value === 'click-next' ? '' : 'none';
        P.saveDraft();
      })
    );
    els.btnPickPagination.addEventListener('click', P.onPickPagination);
    els.paginationSelectorInput.addEventListener('input', () => {
      const p = state.recipe.pagination;
      if (p.selectorType === 'xpath') p.selectorXPath = els.paginationSelectorInput.value;
      else p.selector = els.paginationSelectorInput.value;
      P.saveDraft();
    });
    els.btnPaginationToggleXpath.addEventListener('click', () => {
      const p = state.recipe.pagination;
      p.selectorType = p.selectorType === 'css' ? 'xpath' : 'css';
      els.paginationSelectorInput.value = P.paginationSelectorValue();
      els.btnPaginationToggleXpath.textContent = p.selectorType.toUpperCase();
      P.saveDraft();
    });
    els.paginationMax.addEventListener('input', () => {
      state.recipe.pagination.maxPages = P.clampInt(els.paginationMax.value, 1, 300, 20);
      P.saveDraft();
    });
    els.paginationDelay.addEventListener('input', () => {
      state.recipe.pagination.delayMs = P.clampInt(els.paginationDelay.value, 0, 10000, 800);
      P.saveDraft();
    });
    els.paginationTimeout.addEventListener('input', () => {
      state.recipe.pagination.stepTimeoutMs = P.clampInt(els.paginationTimeout.value, 500, 30000, 4000);
      P.saveDraft();
    });
    els.dedupeEnabled.addEventListener('change', () => {
      state.recipe.dedupe.enabled = els.dedupeEnabled.checked;
      P.saveDraft();
    });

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

    // Krok 5: uruchomienie, eksport, zapis przepisu
    els.btnRun.addEventListener('click', P.onRun);
    els.btnStop.addEventListener('click', P.onStop);
    els.btnExportCsv.addEventListener('click', () => P.exportRows('csv'));
    els.btnExportJson.addEventListener('click', () => P.exportRows('json'));
    els.btnExportXlsx.addEventListener('click', () => P.exportRows('xlsx'));
    els.btnSaveRecipe.addEventListener('click', P.onSaveRecipe);
  }

  // ---------- Banner zgody na domenę ----------

  function renderBanner(kind, html) {
    els.domainBanner.innerHTML = `<div class="ion-banner ${kind}">${html}</div>`;
    els.listCard.style.display = 'none';
  }

  function renderUnsupportedPage() {
    renderBanner('warn', 'Ta strona (np. chrome://, Web Store) nie obsługuje scrapowania.');
  }

  function renderDomainBanner() {
    if (state.domainApproved) {
      els.domainBanner.innerHTML = `<div class="ion-banner ok">✅ Domena zatwierdzona: <strong>${P.escapeHtml(
        state.hostname
      )}</strong></div>`;
      els.listCard.style.display = '';
      return;
    }
    renderBanner(
      'warn',
      `<span>⚠️ Domena <strong>${P.escapeHtml(state.hostname)}</strong> nie jest jeszcze zatwierdzona.</span>
       <button id="btn-approve-domain" class="ion-btn" type="button">Zezwól</button>`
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
  }

  // ---------- Render pełnego stanu (np. po wczytaniu przepisu) ----------

  P.renderAll = function renderAll() {
    const hasList = !!state.recipe.list;
    P.renderListSummary();
    els.fieldsCard.style.display = hasList ? '' : 'none';
    els.paginationCard.style.display = hasList ? '' : 'none';
    els.runCard.style.display = hasList ? '' : 'none';
    P.renderFieldsList();

    const p = state.recipe.pagination;
    els.paginationEnabled.checked = !!p.enabled;
    els.paginationOptions.style.display = p.enabled ? '' : 'none';
    els.paginationMax.value = p.maxPages;
    els.paginationDelay.value = p.delayMs;
    els.paginationTimeout.value = p.stepTimeoutMs;
    els.dedupeEnabled.checked = state.recipe.dedupe.enabled !== false;
    document.querySelectorAll('input[name="pagination-mode"]').forEach((radio) => {
      radio.checked = radio.value === p.mode;
    });
    els.btnPickPagination.style.display = p.mode === 'click-next' ? '' : 'none';
    P.renderPaginationSelectorRow();
    els.highlightList.checked = state.highlightList !== false;
  };
})();
