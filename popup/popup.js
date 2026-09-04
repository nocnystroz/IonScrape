/*
 * IonScrape — logika popupu. Bez frameworka: obiekt `state` + funkcje
 * render*() wywoływane po każdej mutacji ("poor man's reactivity").
 */
(function () {
  const MSG = IonScrape.MSG;
  const Storage = IonScrape.Storage;
  const Permissions = IonScrape.Permissions;

  const CONTENT_FILES = [
    'shared/messaging.js',
    'shared/storage.js',
    'content/selectorEngine.js',
    'content/overlay.js',
    'content/listDetector.js',
    'content/extractor.js',
    'content/paginator.js',
    'content/content.js',
  ];

  const state = {
    tab: null,
    hostname: null,
    origin: null,
    domainApproved: false,
    contentReady: false,
    recipes: [],
    recipe: emptyRecipe(),
    picking: null, // 'container' | 'field' | 'pagination' | null
    job: null, // { jobId, status, rowCount, pagesDone, rows }
  };

  function emptyRecipe() {
    return {
      id: Storage.genId(),
      name: '',
      list: null, // { itemSelector, itemSelectorXPath, selectorType, matchCount }
      fields: [],
      pagination: { enabled: false, mode: 'click-next', selector: null, selectorType: 'css', maxPages: 20, delayMs: 800, stepTimeoutMs: 4000 },
      dedupe: { enabled: false, keyFields: [] },
    };
  }

  let els = {}; // cache elementów DOM po zamontowaniu template'u

  function qs(sel) {
    return document.querySelector(sel);
  }

  // ---------- Bootstrap ----------
  //
  // To okno jest teraz trwałym oknem narzędzia (chrome.windows.create),
  // otwieranym przez background.js po kliknięciu ikony — NIE jest już
  // anchorowanym default_popup, więc nie znika, gdy klikniesz na stronie
  // docelowej. "Karta docelowa" (ta, którą scrapujemy) jest przekazywana
  // jako ?tabId=... w URL, a nie ustalana przez "aktywną kartę" (bo tą
  // aktywną kartą, gdy to okno ma fokus, jest samo to okno).

  document.addEventListener('DOMContentLoaded', async () => {
    const mainSlot = IonLayout.init({ title: 'IonScrape' });
    const tpl = document.getElementById('app-template');
    mainSlot.appendChild(tpl.content.cloneNode(true));
    cacheElements();
    bindStaticEvents();

    // Gdy okno narzędzia jest już otwarte, background.js informuje je o nowym
    // celu (zamiast otwierać kolejne okno) — loadForTab() przy okazji sprawdzi
    // też, czy menu kontekstowe zostawiło dla tej karty gotowy wynik.
    chrome.runtime.onMessage.addListener((message) => {
      if (message && message.type === MSG.SET_TARGET_TAB) {
        loadForTab(message.tabId);
      }
    });

    const params = new URLSearchParams(location.search);
    const tabIdParam = params.get('tabId');
    const initialTabId = tabIdParam ? parseInt(tabIdParam, 10) : null;

    if (initialTabId) {
      await loadForTab(initialTabId);
    } else {
      // Uruchomiono bez parametru (np. otwarcie pliku wprost) — użyj aktywnej karty.
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab) await loadForTab(tab.id);
      else renderUnsupportedPage();
    }
  });

  async function loadForTab(tabId) {
    let tab;
    try {
      tab = await chrome.tabs.get(tabId);
    } catch {
      renderClosedTab();
      return;
    }
    state.tab = tab;
    if (!tab || !tab.url) {
      renderUnsupportedPage();
      return;
    }
    state.origin = Permissions.originFromUrl(tab.url);
    if (!state.origin) {
      renderUnsupportedPage();
      return;
    }
    state.hostname = new URL(tab.url).hostname;
    state.domainApproved = await Permissions.contains([state.origin]);
    renderDomainBanner();

    if (!state.domainApproved) return;

    await ensureContentInjected();
    await loadRecipes();

    const draft = await Storage.getDraft(state.tab.id);
    if (draft) {
      state.recipe = draft;
      renderAll();
      schedulePreview();
    }

    await checkExistingJob();
    await checkPendingContextPick();
  }

  function renderClosedTab() {
    els.domainBanner.innerHTML = '<div class="ion-banner warn">Karta ze stroną docelową została zamknięta.</div>';
    els.listCard.style.display = 'none';
  }

  function cacheElements() {
    els = {
      domainBanner: qs('#domain-banner'),
      recipeBar: qs('#recipe-bar'),
      listCard: qs('#list-card'),
      listSummary: qs('#list-summary'),
      listSelectorRow: qs('#list-selector-row'),
      listSelectorInput: qs('#list-selector-input'),
      btnListToggleXpath: qs('#btn-list-toggle-xpath'),
      listMatchCount: qs('#list-match-count'),
      listSnippetDetails: qs('#list-snippet-details'),
      listSnippetCode: qs('#list-snippet-code'),
      btnPickContainer: qs('#btn-pick-container'),
      fieldsCard: qs('#fields-card'),
      fieldsList: qs('#fields-list'),
      btnPickField: qs('#btn-pick-field'),
      paginationCard: qs('#pagination-card'),
      paginationEnabled: qs('#pagination-enabled'),
      paginationOptions: qs('#pagination-options'),
      btnPickPagination: qs('#btn-pick-pagination'),
      paginationNextSummary: qs('#pagination-next-summary'),
      paginationSelectorRow: qs('#pagination-selector-row'),
      paginationSelectorInput: qs('#pagination-selector-input'),
      btnPaginationToggleXpath: qs('#btn-pagination-toggle-xpath'),
      paginationSnippetDetails: qs('#pagination-snippet-details'),
      paginationSnippetCode: qs('#pagination-snippet-code'),
      paginationMax: qs('#pagination-max'),
      paginationDelay: qs('#pagination-delay'),
      paginationTimeout: qs('#pagination-timeout'),
      runCard: qs('#run-card'),
      btnRun: qs('#btn-run'),
      btnStop: qs('#btn-stop'),
      runStatus: qs('#run-status'),
      previewWrap: qs('#preview-table-wrap'),
      exportRow: qs('#export-row'),
      btnExportCsv: qs('#btn-export-csv'),
      btnExportJson: qs('#btn-export-json'),
      btnExportXlsx: qs('#btn-export-xlsx'),
      saveRecipeRow: qs('#save-recipe-row'),
      recipeNameInput: qs('#recipe-name-input'),
      btnSaveRecipe: qs('#btn-save-recipe'),
    };
  }

  // Wspólny helper: pokazuje/ukrywa <details> z podglądem HTML wskazanego
  // elementu (z <mark> podświetleniem id/class — patrz selectorEngine.js).
  // html jest już bezpiecznie zbudowane po stronie content scriptu
  // (escapeHtml + literalny <mark>), więc wstawienie przez innerHTML jest ok.
  function renderSnippet(detailsEl, codeEl, html) {
    if (!html) {
      detailsEl.style.display = 'none';
      codeEl.innerHTML = '';
      return;
    }
    detailsEl.style.display = '';
    codeEl.innerHTML = html;
  }

  function renderUnsupportedPage() {
    els.domainBanner.innerHTML =
      '<div class="ion-banner warn">Ta strona (np. chrome://, Web Store) nie obsługuje scrapowania.</div>';
    els.listCard.style.display = 'none';
  }

  // ---------- Banner zgody na domenę ----------

  function renderDomainBanner() {
    if (state.domainApproved) {
      els.domainBanner.innerHTML = `<div class="ion-banner ok">✅ Domena zatwierdzona: <strong>${escapeHtml(state.hostname)}</strong></div>`;
      els.listCard.style.display = '';
    } else {
      els.domainBanner.innerHTML = `
        <div class="ion-banner warn">
          <span>⚠️ Domena <strong>${escapeHtml(state.hostname)}</strong> nie jest jeszcze zatwierdzona.</span>
          <button id="btn-approve-domain" class="ion-btn" type="button">Zezwól</button>
        </div>`;
      els.listCard.style.display = 'none';
      document.getElementById('btn-approve-domain').addEventListener('click', onApproveDomain);
    }
  }

  async function onApproveDomain() {
    // chrome.permissions.request musi być wywołane bezpośrednio w reakcji na
    // gest użytkownika — nasz Permissions.request robi to synchronicznie
    // wewnątrz konstruktora Promise, więc user-gesture jest zachowany.
    const granted = await Permissions.request([state.origin]);
    if (!granted) return;
    await Storage.addDomain(state.hostname, state.origin);
    state.domainApproved = true;
    renderDomainBanner();
    await ensureContentInjected();
    await loadRecipes();
  }

  // ---------- Wstrzyknięcie content scriptu + handshake ----------

  async function ensureContentInjected() {
    try {
      await chrome.scripting.insertCSS({ target: { tabId: state.tab.id }, files: ['content/contentStyles.css'] });
      await chrome.scripting.executeScript({ target: { tabId: state.tab.id }, files: CONTENT_FILES });
    } catch (err) {
      console.warn('IonScrape: nie udało się wstrzyknąć content scriptu', err);
      return;
    }
    for (let i = 0; i < 5; i++) {
      const ok = await pingTab();
      if (ok) {
        state.contentReady = true;
        return;
      }
      await sleep(120);
    }
  }

  function pingTab() {
    return new Promise((resolve) => {
      IonScrape.sendToTab(state.tab.id, { type: MSG.PING }, (res) => resolve(!!(res && res.ok)));
    });
  }

  function sendToTab(message) {
    return new Promise((resolve) => {
      IonScrape.sendToTab(state.tab.id, message, (res) => resolve(res));
    });
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  // ---------- Przepisy (recipes) ----------

  async function loadRecipes() {
    state.recipes = await Storage.getRecipesForDomain(state.hostname);
    renderRecipeBar();
  }

  function renderRecipeBar() {
    if (!state.recipes.length) {
      els.recipeBar.innerHTML = '';
      return;
    }
    const options = state.recipes
      .map((r) => `<option value="${r.id}">${escapeHtml(r.name || '(bez nazwy)')}</option>`)
      .join('');
    els.recipeBar.innerHTML = `
      <div class="ion-recipe-bar">
        <select id="recipe-select"><option value="">— wczytaj zapisany przepis —</option>${options}</select>
        <button id="btn-load-recipe" class="ion-btn secondary" type="button">Wczytaj</button>
        <button id="btn-delete-recipe" class="ion-btn danger" type="button">Usuń</button>
      </div>`;
    document.getElementById('btn-load-recipe').addEventListener('click', onLoadRecipe);
    document.getElementById('btn-delete-recipe').addEventListener('click', onDeleteRecipe);
  }

  function onLoadRecipe() {
    const id = document.getElementById('recipe-select').value;
    if (!id) return;
    const recipe = state.recipes.find((r) => r.id === id);
    if (!recipe) return;
    state.recipe = JSON.parse(JSON.stringify(recipe));
    renderAll();
    schedulePreview();
    saveDraft();
  }

  async function onDeleteRecipe() {
    const id = document.getElementById('recipe-select').value;
    if (!id) return;
    await Storage.deleteRecipe(state.hostname, id);
    await loadRecipes();
  }

  // ---------- Krok 1: kontener listy ----------

  function bindStaticEvents() {
    els.btnPickContainer.addEventListener('click', onPickContainer);
    els.btnPickField.addEventListener('click', onPickField);

    let listSelectorTimer = null;
    els.listSelectorInput.addEventListener('input', () => {
      const l = state.recipe.list;
      if (!l) return;
      if (l.selectorType === 'xpath') l.itemSelectorXPath = els.listSelectorInput.value;
      else l.itemSelector = els.listSelectorInput.value;
      saveDraft();
      clearTimeout(listSelectorTimer);
      listSelectorTimer = setTimeout(async () => {
        await recountListMatches();
        schedulePreview();
      }, 300);
    });
    els.btnListToggleXpath.addEventListener('click', () => {
      const l = state.recipe.list;
      if (!l) return;
      l.selectorType = l.selectorType === 'css' ? 'xpath' : 'css';
      els.listSelectorInput.value = listSelectorValue();
      els.btnListToggleXpath.textContent = l.selectorType.toUpperCase();
      recountListMatches();
      schedulePreview();
      saveDraft();
    });
    els.paginationEnabled.addEventListener('change', () => {
      state.recipe.pagination.enabled = els.paginationEnabled.checked;
      els.paginationOptions.style.display = state.recipe.pagination.enabled ? '' : 'none';
      saveDraft();
    });
    document.querySelectorAll('input[name="pagination-mode"]').forEach((r) =>
      r.addEventListener('change', (e) => {
        state.recipe.pagination.mode = e.target.value;
        els.btnPickPagination.style.display = e.target.value === 'click-next' ? '' : 'none';
        saveDraft();
      })
    );
    els.btnPickPagination.addEventListener('click', onPickPagination);
    els.paginationSelectorInput.addEventListener('input', () => {
      const p = state.recipe.pagination;
      if (p.selectorType === 'xpath') p.selectorXPath = els.paginationSelectorInput.value;
      else p.selector = els.paginationSelectorInput.value;
      saveDraft();
    });
    els.btnPaginationToggleXpath.addEventListener('click', () => {
      const p = state.recipe.pagination;
      p.selectorType = p.selectorType === 'css' ? 'xpath' : 'css';
      els.paginationSelectorInput.value = paginationSelectorValue();
      els.btnPaginationToggleXpath.textContent = p.selectorType.toUpperCase();
      saveDraft();
    });
    els.paginationMax.addEventListener('input', () => {
      state.recipe.pagination.maxPages = clampInt(els.paginationMax.value, 1, 300, 20);
      saveDraft();
    });
    els.paginationDelay.addEventListener('input', () => {
      state.recipe.pagination.delayMs = clampInt(els.paginationDelay.value, 0, 10000, 800);
      saveDraft();
    });
    els.paginationTimeout.addEventListener('input', () => {
      state.recipe.pagination.stepTimeoutMs = clampInt(els.paginationTimeout.value, 500, 30000, 4000);
      saveDraft();
    });
    els.btnRun.addEventListener('click', onRun);
    els.btnStop.addEventListener('click', onStop);
    els.btnExportCsv.addEventListener('click', () => exportRows('csv'));
    els.btnExportJson.addEventListener('click', () => exportRows('json'));
    els.btnExportXlsx.addEventListener('click', () => exportRows('xlsx'));
    els.btnSaveRecipe.addEventListener('click', onSaveRecipe);
  }

  function clampInt(value, min, max, fallback) {
    const n = parseInt(value, 10);
    if (Number.isNaN(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  async function onPickContainer() {
    setPicking('container', els.btnPickContainer);
    const res = await sendToTab({ type: MSG.START_PICK_CONTAINER });
    clearPicking(els.btnPickContainer);
    if (!res || res.cancelled) return;
    applyContainerResult(res);
  }

  function applyContainerResult(res) {
    state.recipe.list = {
      itemSelector: res.itemSelector,
      itemSelectorXPath: res.itemSelectorXPath,
      selectorType: 'css',
      matchCount: res.matchCount,
      snippetHtml: res.snippetHtml || '',
    };
    renderListSummary();
    els.fieldsCard.style.display = '';
    els.paginationCard.style.display = '';
    els.runCard.style.display = '';
    saveDraft();
  }

  function saveDraft() {
    if (state.tab) Storage.saveDraft(state.tab.id, state.recipe);
  }

  function listSelectorValue() {
    const l = state.recipe.list;
    return l.selectorType === 'xpath' ? l.itemSelectorXPath : l.itemSelector;
  }

  function renderListSummary() {
    const l = state.recipe.list;
    if (!l) {
      els.listSummary.textContent = 'Nie wybrano jeszcze listy elementów do zebrania.';
      els.listSelectorRow.style.display = 'none';
      renderSnippet(els.listSnippetDetails, els.listSnippetCode, '');
      return;
    }
    els.listSummary.textContent = 'Kontener listy (możesz poprawić selektor ręcznie, np. gdy strona jest dynamiczna):';
    els.listSelectorRow.style.display = '';
    els.listSelectorInput.value = listSelectorValue();
    els.btnListToggleXpath.textContent = l.selectorType.toUpperCase();
    els.listMatchCount.textContent = `Dopasowań: ${l.matchCount}`;
    renderSnippet(els.listSnippetDetails, els.listSnippetCode, l.snippetHtml);
  }

  async function recountListMatches() {
    const l = state.recipe.list;
    if (!l) return;
    const res = await sendToTab({
      type: MSG.COUNT_MATCHES,
      list: { itemSelector: listSelectorValue(), selectorType: l.selectorType },
    });
    l.matchCount = res && !res.error ? res.count : 0;
    els.listMatchCount.textContent = res && res.error ? 'Nieprawidłowy selektor' : `Dopasowań: ${l.matchCount}`;
    els.listSelectorInput.classList.toggle('ion-selector-invalid', !!(res && res.error));
  }

  // ---------- Krok 2: pola ----------

  async function onPickField() {
    if (!state.recipe.list) return;
    setPicking('field', els.btnPickField);
    const res = await sendToTab({ type: MSG.START_PICK_FIELD, list: state.recipe.list });
    clearPicking(els.btnPickField);
    if (!res || res.cancelled) return;
    applyFieldResult(res);
  }

  function applyFieldResult(res) {
    const suggestedName = 'pole' + (state.recipe.fields.length + 1);
    state.recipe.fields.push({
      id: Storage.genId(),
      name: suggestedName,
      selector: res.selector,
      selectorXPath: res.selectorXPath,
      selectorType: 'css',
      attribute: 'text',
      customAttribute: '',
      snippetHtml: res.fieldSnippetHtml || res.snippetHtml || '',
      verifiedUpTo: 1,
      verifyStatus: null,
      verifyWarning: null,
    });
    renderFieldsList();
    schedulePreview();
    saveDraft();
  }

  // Ile instancji listy maksymalnie warto sprawdzić ręcznie (oryginał +
  // 2 kolejne = potwierdzenie na 2. i ew. 3. elemencie, jak prosił użytkownik).
  const MAX_VERIFY_SAMPLES = 3;

  function renderFieldVerifyRow(li, field) {
    field.verifiedUpTo = field.verifiedUpTo || 1; // wstecznie kompatybilne z przepisami zapisanymi przed tą funkcją
    const btn = li.querySelector('.field-verify');
    const status = li.querySelector('.field-verify-status');
    const listCount = (state.recipe.list && state.recipe.list.matchCount) || 0;
    const canVerifyMore = field.verifiedUpTo < Math.min(MAX_VERIFY_SAMPLES, listCount);

    if (!canVerifyMore) btn.style.display = 'none';
    else {
      btn.style.display = '';
      btn.textContent = `🔍 Zweryfikuj na ${field.verifiedUpTo + 1}. elemencie listy`;
    }

    if (field.verifyStatus === 'ok') {
      status.textContent = `✅ Potwierdzono na ${field.verifiedUpTo} elementach`;
      status.style.color = '';
    } else if (field.verifyStatus === 'warn') {
      status.textContent = `⚠️ ${field.verifyWarning || 'Selektor może nie pasować do wszystkich elementów — sprawdź ręcznie.'}`;
      status.style.color = 'var(--ion-danger)';
    } else {
      status.textContent = '';
    }

    btn.onclick = () => onVerifyField(li, field, btn, status);
  }

  async function onVerifyField(li, field, btn, status) {
    const list = state.recipe.list;
    if (!list) return;
    const originalText = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Kliknij to samo pole na wskazanym elemencie… (Esc = anuluj)';
    const res = await sendToTab({
      type: MSG.VERIFY_FIELD,
      list,
      field: { selector: field.selector, selectorXPath: field.selectorXPath, selectorType: field.selectorType },
      sampleIndex: field.verifiedUpTo,
    });
    btn.disabled = false;
    btn.textContent = originalText;

    if (!res || res.cancelled) return;
    if (res.error === 'not-enough-items') {
      status.textContent = `Lista ma tylko ${res.available} widocznych elementów — nie ma czego dalej sprawdzać.`;
      btn.style.display = 'none';
      return;
    }

    if (field.selectorType === 'css' && res.generalized) field.selector = res.selector;
    if (field.selectorType === 'xpath' && res.generalized) field.selectorXPath = res.selectorXPath;
    field.verifiedUpTo += 1;
    field.verifyStatus = res.verified ? 'ok' : 'warn';
    field.verifyWarning = res.warning || null;
    if (res.snippetHtml) {
      field.snippetHtml = res.snippetHtml;
      const details = li.querySelector('.field-snippet-details');
      details.style.display = '';
      details.querySelector('.field-snippet-code').innerHTML = res.snippetHtml;
    }

    li.querySelector('.field-selector').value = fieldSelectorValue(field);
    renderFieldVerifyRow(li, field);
    schedulePreview();
    saveDraft();
  }

  function renderFieldsList() {
    els.fieldsList.innerHTML = '';
    state.recipe.fields.forEach((field) => {
      const li = document.createElement('li');
      li.className = 'ion-field-row';
      li.dataset.fieldId = field.id;
      li.innerHTML = `
        <input type="text" class="field-name" value="${escapeAttr(field.name)}" />
        <select class="field-attr">
          <option value="text">Tekst</option>
          <option value="href">Link (href)</option>
          <option value="src">Obraz (src)</option>
          <option value="html">HTML</option>
          <option value="custom">Atrybut…</option>
        </select>
        <input type="text" class="field-custom-attr" placeholder="np. data-id" style="display:none; width:70px;" />
        <button class="ion-btn secondary field-toggle-xpath" type="button" title="Przełącz CSS/XPath">${field.selectorType.toUpperCase()}</button>
        <button class="ion-btn danger field-remove" type="button">✕</button>
        <input type="text" class="field-selector ion-selector-input" style="flex-basis:100%;" spellcheck="false" value="${escapeAttr(fieldSelectorValue(field))}" />
        <div class="ion-field-verify-row" style="flex-basis:100%; display:flex; align-items:center; gap:6px;">
          <button class="ion-btn secondary field-verify" type="button">🔍 Zweryfikuj na kolejnym elemencie</button>
          <span class="field-verify-status ion-muted"></span>
        </div>
        <details class="ion-snippet-details field-snippet-details" style="flex-basis:100%; display:${field.snippetHtml ? '' : 'none'};">
          <summary>Podgląd HTML ▾</summary>
          <pre class="ion-code-snippet"><code class="field-snippet-code">${field.snippetHtml || ''}</code></pre>
        </details>
      `;
      renderFieldVerifyRow(li, field);
      li.querySelector('.field-attr').value = ['text', 'href', 'src', 'html'].includes(field.attribute) ? field.attribute : 'custom';
      if (li.querySelector('.field-attr').value === 'custom') {
        li.querySelector('.field-custom-attr').style.display = '';
        li.querySelector('.field-custom-attr').value = field.attribute;
      }
      li.querySelector('.field-name').addEventListener('input', (e) => {
        field.name = e.target.value;
        schedulePreview();
        saveDraft();
      });
      li.querySelector('.field-attr').addEventListener('change', (e) => {
        const v = e.target.value;
        const customInput = li.querySelector('.field-custom-attr');
        if (v === 'custom') {
          customInput.style.display = '';
          field.attribute = customInput.value || 'data-';
        } else {
          customInput.style.display = 'none';
          field.attribute = v;
        }
        schedulePreview();
        saveDraft();
      });
      li.querySelector('.field-custom-attr').addEventListener('input', (e) => {
        field.attribute = e.target.value;
        schedulePreview();
        saveDraft();
      });
      li.querySelector('.field-toggle-xpath').addEventListener('click', (e) => {
        field.selectorType = field.selectorType === 'css' ? 'xpath' : 'css';
        e.target.textContent = field.selectorType.toUpperCase();
        li.querySelector('.field-selector').value = fieldSelectorValue(field);
        schedulePreview();
        saveDraft();
      });
      li.querySelector('.field-selector').addEventListener('input', (e) => {
        if (field.selectorType === 'xpath') field.selectorXPath = e.target.value;
        else field.selector = e.target.value;
        schedulePreview();
        saveDraft();
      });
      li.querySelector('.field-remove').addEventListener('click', () => {
        state.recipe.fields = state.recipe.fields.filter((f) => f.id !== field.id);
        renderFieldsList();
        schedulePreview();
        saveDraft();
      });
      els.fieldsList.appendChild(li);
    });
  }

  function fieldSelectorValue(field) {
    return field.selectorType === 'xpath' ? field.selectorXPath : field.selector;
  }

  // ---------- Krok 3: paginacja ----------

  async function onPickPagination() {
    setPicking('pagination', els.btnPickPagination);
    const res = await sendToTab({ type: MSG.START_PICK_PAGINATION });
    clearPicking(els.btnPickPagination);
    if (!res || res.cancelled) return;
    applyPaginationResult(res);
  }

  function paginationSelectorValue() {
    const p = state.recipe.pagination;
    return p.selectorType === 'xpath' ? p.selectorXPath : p.selector;
  }

  function applyPaginationResult(res) {
    const p = state.recipe.pagination;
    p.selector = res.selector;
    p.selectorXPath = res.selectorXPath;
    p.selectorType = 'css';
    p.snippetHtml = res.snippetHtml || '';
    els.paginationNextSummary.textContent = `Wybrano: „${res.preview}”`;
    renderPaginationSelectorRow();
    saveDraft();
  }

  function renderPaginationSelectorRow() {
    const p = state.recipe.pagination;
    if (!p.selector && !p.selectorXPath) {
      els.paginationSelectorRow.style.display = 'none';
      renderSnippet(els.paginationSnippetDetails, els.paginationSnippetCode, '');
      return;
    }
    els.paginationSelectorRow.style.display = '';
    els.paginationSelectorInput.value = paginationSelectorValue();
    els.btnPaginationToggleXpath.textContent = p.selectorType.toUpperCase();
    renderSnippet(els.paginationSnippetDetails, els.paginationSnippetCode, p.snippetHtml);
  }

  // ---------- Wyniki z menu kontekstowego strony (PPM na elemencie) ----------

  async function checkPendingContextPick() {
    const pending = await Storage.getContextPick(state.tab.id);
    if (!pending) return;
    applyContextPickResult(pending);
    await Storage.clearContextPick(state.tab.id);
  }

  function applyContextPickResult(res) {
    if (res.kind === 'container') {
      applyContainerResult(res);
    } else if (res.kind === 'pagination') {
      applyPaginationResult(res);
    } else if (res.kind === 'field') {
      applyFieldResult(res);
    } else if (res.kind === 'field-and-container') {
      applyContainerResult(res);
      applyFieldResult(res);
    }
  }

  // ---------- Podgląd na żywo ----------

  let previewTimer = null;
  function schedulePreview() {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(runPreview, 300);
  }

  async function runPreview() {
    if (!state.recipe.list || !state.recipe.fields.length) return;
    const recipeForPreview = buildRecipeForRun();
    const res = await sendToTab({ type: MSG.PREVIEW_REQUEST, recipe: recipeForPreview });
    if (res && res.rows) renderPreviewTable(res.rows);
  }

  function buildRecipeForRun() {
    return {
      id: state.recipe.id,
      name: state.recipe.name,
      list: state.recipe.list,
      fields: state.recipe.fields.map((f) => ({
        name: f.name,
        selector: fieldSelectorValue(f),
        selectorType: f.selectorType,
        attribute: f.attribute,
      })),
      pagination: {
        enabled: state.recipe.pagination.enabled,
        mode: state.recipe.pagination.mode,
        selector: state.recipe.pagination.mode === 'click-next'
          ? (state.recipe.pagination.selectorType === 'xpath' ? state.recipe.pagination.selectorXPath : state.recipe.pagination.selector)
          : null,
        selectorType: state.recipe.pagination.selectorType,
        maxPages: state.recipe.pagination.maxPages,
        delayMs: state.recipe.pagination.delayMs,
        stepTimeoutMs: state.recipe.pagination.stepTimeoutMs,
      },
      dedupe: state.recipe.dedupe,
    };
  }

  function renderPreviewTable(rows) {
    if (!rows.length) {
      els.previewWrap.innerHTML = '<div class="ion-muted">Brak danych do podglądu.</div>';
      return;
    }
    const cols = Object.keys(rows[0]);
    const head = cols.map((c) => `<th>${escapeHtml(c)}</th>`).join('');
    const body = rows
      .map((row) => `<tr>${cols.map((c) => `<td title="${escapeAttr(String(row[c] ?? ''))}">${escapeHtml(String(row[c] ?? ''))}</td>`).join('')}</tr>`)
      .join('');
    els.previewWrap.innerHTML = `<table class="ion-preview-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
  }

  // ---------- Krok 4: uruchomienie, postęp, eksport ----------

  function onExtractionMessage(message) {
    if (!state.job || message.jobId !== state.job.jobId) return;
    if (message.type === MSG.EXTRACTION_PROGRESS) {
      state.job.pagesDone = message.pagesDone;
      state.job.rowCount = message.rowCount;
      renderRunStatus();
    } else if (message.type === MSG.EXTRACTION_DONE) {
      state.job.status = message.status;
      state.job.rowCount = message.rowCount;
      finishRun();
    }
  }
  chrome.runtime.onMessage.addListener((message) => {
    if (message && (message.type === MSG.EXTRACTION_PROGRESS || message.type === MSG.EXTRACTION_DONE)) {
      onExtractionMessage(message);
    }
  });

  async function onRun() {
    if (!state.recipe.list || !state.recipe.fields.length) return;
    const jobId = Storage.genId();
    state.job = { jobId, status: 'running', rowCount: 0, pagesDone: 0 };
    await Storage.setActiveJob(state.tab.id, jobId);
    els.btnRun.style.display = 'none';
    els.btnStop.style.display = '';
    els.btnStop.disabled = false;
    els.exportRow.style.display = 'none';
    els.saveRecipeRow.style.display = 'none';
    renderRunStatus();
    await sendToTab({ type: MSG.RUN_EXTRACTION, recipe: buildRecipeForRun(), jobId });
  }

  function renderRunStatus() {
    if (!state.job) return;
    const labels = {
      running: 'Trwa scrapowanie…',
      stopping: 'Zatrzymywanie… (może potrwać do sekundy)',
      done: 'Zakończono ✅',
      stopped: 'Zatrzymano ⏹',
      error: 'Błąd ⚠️',
    };
    els.runStatus.textContent = `${labels[state.job.status] || ''} Zebrano ${state.job.rowCount || 0} rekordów (kroków: ${state.job.pagesDone || 0}).`;
  }

  async function onStop() {
    if (!state.job || state.job.status !== 'running') return;
    // Feedback natychmiast — silnik w content scripcie zatrzyma się w ciągu
    // ~150ms (patrz interruptibleWait w paginator.js), ale bez tego komunikat
    // "Zakończono/Zatrzymano" i tak przyjdzie dopiero po EXTRACTION_DONE.
    state.job.status = 'stopping';
    els.btnStop.disabled = true;
    renderRunStatus();
    await sendToTab({ type: MSG.STOP_EXTRACTION, jobId: state.job.jobId });
  }

  async function finishRun() {
    els.btnRun.style.display = '';
    els.btnStop.style.display = 'none';
    els.btnStop.disabled = false;
    renderRunStatus();
    const snapshot = await Storage.getJob(state.job.jobId);
    if (snapshot && snapshot.rows) {
      state.job.rows = snapshot.rows;
      renderPreviewTable(snapshot.rows.slice(0, 20));
    }
    if (state.job.rows && state.job.rows.length) {
      els.exportRow.style.display = '';
      els.saveRecipeRow.style.display = '';
    }
    await Storage.clearActiveJob(state.tab.id);
  }

  async function checkExistingJob() {
    const jobId = await Storage.getActiveJobId(state.tab.id);
    if (!jobId) return;
    const snapshot = await Storage.getJob(jobId);
    if (!snapshot) return;
    state.job = { jobId, status: snapshot.status, rowCount: (snapshot.rows || []).length, pagesDone: snapshot.pagesDone, rows: snapshot.rows };
    els.runCard.style.display = '';
    if (snapshot.status === 'running') {
      els.btnRun.style.display = 'none';
      els.btnStop.style.display = '';
      els.btnStop.disabled = false;
    }
    renderRunStatus();
    if (snapshot.rows && snapshot.rows.length) {
      renderPreviewTable(snapshot.rows.slice(0, 20));
      if (snapshot.status !== 'running') {
        els.exportRow.style.display = '';
        els.saveRecipeRow.style.display = '';
      }
    }
  }

  function exportRows(format) {
    if (!state.job || !state.job.rows || !state.job.rows.length) return;
    const filename = state.recipe.name || state.hostname || 'ionscrape';
    const cols = Object.keys(state.job.rows[0]);
    if (format === 'csv') IonScrape.Export.exportCsv(state.job.rows, cols, filename);
    else if (format === 'json') IonScrape.Export.exportJson(state.job.rows, filename);
    else if (format === 'xlsx') IonScrape.Export.exportXlsx(state.job.rows, cols, filename);
  }

  // Do zapisu na stałe (przepisy) używamy PEŁNEGO kształtu edycyjnego
  // (selector + selectorXPath + selectorType dla każdego pola/paginacji),
  // a nie spłaszczonego buildRecipeForRun() (który zachowuje tylko AKTYWNY
  // string selektora) — inaczej po wczytaniu przepisu drugi wariant
  // selektora (ten niewybrany w danym momencie) byłby bezpowrotnie utracony.
  function cloneRecipeForSave() {
    const clone = JSON.parse(JSON.stringify(state.recipe));
    delete clone.list?.snippetHtml;
    delete clone.pagination?.snippetHtml;
    (clone.fields || []).forEach((f) => delete f.snippetHtml);
    return clone;
  }

  async function onSaveRecipe() {
    const name = els.recipeNameInput.value.trim();
    if (!name) return;
    state.recipe.name = name;
    const toSave = cloneRecipeForSave();
    await Storage.saveRecipe(state.hostname, toSave);
    await loadRecipes();
    els.recipeNameInput.value = '';
  }

  // ---------- Render pełnego stanu (np. po wczytaniu przepisu) ----------

  function renderAll() {
    renderListSummary();
    els.fieldsCard.style.display = state.recipe.list ? '' : 'none';
    els.paginationCard.style.display = state.recipe.list ? '' : 'none';
    els.runCard.style.display = state.recipe.list ? '' : 'none';
    renderFieldsList();
    els.paginationEnabled.checked = !!state.recipe.pagination.enabled;
    els.paginationOptions.style.display = state.recipe.pagination.enabled ? '' : 'none';
    els.paginationMax.value = state.recipe.pagination.maxPages;
    els.paginationDelay.value = state.recipe.pagination.delayMs;
    els.paginationTimeout.value = state.recipe.pagination.stepTimeoutMs;
    document.querySelectorAll('input[name="pagination-mode"]').forEach((r) => {
      r.checked = r.value === state.recipe.pagination.mode;
    });
    els.btnPickPagination.style.display = state.recipe.pagination.mode === 'click-next' ? '' : 'none';
    renderPaginationSelectorRow();
  }

  // ---------- Utils ----------

  function setPicking(mode, btn) {
    state.picking = mode;
    btn.textContent = 'Kliknij element na stronie… (Esc = anuluj)';
    btn.disabled = true;
  }
  function clearPicking(btn) {
    state.picking = null;
    btn.disabled = false;
    btn.textContent = btn === els.btnPickContainer ? '🖱️ Wskaż listę na stronie'
      : btn === els.btnPickField ? '➕ Dodaj pole'
      : '🖱️ Wskaż przycisk „Następna”';
  }

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function escapeAttr(str) {
    return escapeHtml(str);
  }
})();
