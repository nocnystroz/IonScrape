/*
 * IonScrape — krok 4: dane z podstron (opcjonalnie) — KONFIGURACJA.
 *
 * Dla każdego elementu listy wtyczka może wejść w jego link i dociągnąć
 * dodatkowe pola z podstrony. Sam etap wykonuje od v0.1.33 service worker
 * (background/taskRunner.js, faza "detail") — z ograniczeniem
 * współbieżności, odstępem między żądaniami i ponowieniami z backoffem —
 * więc NIE wymaga otwartego panelu. Tutaj zostaje tylko konfiguracja i
 * karta podglądu do wskazania pól na przykładowej podstronie.
 */
(function () {
  const P = window.IonPopup;
  const { MSG, Storage, state, els } = P;

  const TAB_LOAD_TIMEOUT_MS = 15000;
  const t = (k, ...a) => IonScrape.t(k, ...a);

  // Jeśli użytkownik zamknie kartę podglądu podstrony RĘCZNIE (przyciskiem
  // karty w przeglądarce, nie naszym "Zamknij podgląd") — bez tego
  // state.ignoreTabSwitch zostałby zablokowany na "true" na zawsze,
  // przez co panel przestałby reagować na jakiekolwiek przełączanie kart.
  chrome.tabs.onRemoved.addListener((tabId) => {
    if (tabId === state.detailPreviewTabId) {
      state.detailPreviewTabId = null;
      state.ignoreTabSwitch = false;
    }
  });

  P.renderDetailCardVisibility = function renderDetailCardVisibility() {
    // Link do podstrony: pole z atrybutem href albo pole „ze struktury” typu URL (v0.1.40).
    const hrefFields =
      state.recipe.source === 'endpoint' ? [] : state.recipe.fields.filter((f) => f.attribute === 'href' || (f.selectorType === 'struct' && f.type === 'url'));
    els.detailCard.style.display = hrefFields.length ? '' : 'none';
    if (!hrefFields.length) return;

    const currentValue = state.recipe.detail.linkFieldName;
    els.detailLinkField.innerHTML = hrefFields
      .map((f) => `<option value="${P.escapeAttr(f.name)}">${P.escapeHtml(f.name)}</option>`)
      .join('');
    if (currentValue && hrefFields.some((f) => f.name === currentValue)) {
      els.detailLinkField.value = currentValue;
    } else {
      state.recipe.detail.linkFieldName = hrefFields[0].name;
      els.detailLinkField.value = hrefFields[0].name;
    }

    els.detailEnabled.checked = !!state.recipe.detail.enabled;
    els.detailOptions.style.display = state.recipe.detail.enabled ? '' : 'none';
    P.renderDetailFieldsList();
    P.renderDetailRunOptions();
  };

  P.renderDetailFieldsList = function renderDetailFieldsList() {
    els.detailFieldsList.innerHTML = '';
    state.recipe.detail.fields.forEach((field, idx) => {
      const li = document.createElement('li');
      li.className = 'ion-field-row';
      li.innerHTML = `
        <input type="text" class="detail-field-name" value="${P.escapeAttr(field.name)}" aria-label="${P.escapeAttr(IonScrape.t('ppFieldNameAria'))}" />
        <code class="ion-muted">${P.escapeHtml(field.selector)}</code>
        <button class="ion-btn danger detail-field-remove ion-icon-btn" type="button" aria-label="${P.escapeAttr(IonScrape.t('ppFieldRemoveAria', field.name))}" title="${P.escapeAttr(IonScrape.t('ppFieldRemoveAria', field.name))}">✕</button>
        ${P.transformRowMarkup()}
        ${P.typeRowMarkup()}`;
      P.wireTransformRow(li, field, () => P.saveDraft());
      // Typy działają tak samo dla pól z podstron (ten sam moduł w content scripcie).
      P.wireTypeRow(li, field, () => P.saveDraft());
      li.querySelector('.detail-field-name').addEventListener('input', (e) => {
        field.name = P.sanitizeNameInput(e.target.value);
        if (field.name !== e.target.value) e.target.value = field.name;
        P.saveDraft();
      });
      li.querySelector('.detail-field-remove').addEventListener('click', () => {
        state.recipe.detail.fields.splice(idx, 1);
        P.renderDetailFieldsList();
        P.saveDraft();
      });
      els.detailFieldsList.appendChild(li);
    });
  };

  // Zwraca origin, jeśli domena linku jest zatwierdzona; w przeciwnym razie
  // null — nigdy nie wstrzykujemy niczego na niezatwierdzoną domenę.
  async function approvedOriginFor(url) {
    const origin = P.Permissions.originFromUrl(url);
    if (!origin) return null;
    return (await P.Permissions.isApproved(origin)) ? origin : null;
  }

  // Utrzymuje jedną tymczasową kartę z przykładową podstroną, żeby dodać do
  // niej kilka pól bez otwierania nowej karty za każdym razem.
  async function ensureDetailPreviewTab() {
    if (state.detailPreviewTabId) {
      try {
        await chrome.tabs.get(state.detailPreviewTabId);
        return state.detailPreviewTabId;
      } catch {
        state.detailPreviewTabId = null;
      }
    }

    const preview = await P.sendToTab({ type: MSG.PREVIEW_REQUEST, recipe: P.buildRecipeForRun() });
    const link = preview && preview.rows && preview.rows[0] && preview.rows[0][state.recipe.detail.linkFieldName];
    if (!link) {
      els.detailStatus.textContent = t('ppDetailNoLink');
      return null;
    }

    if (!(await approvedOriginFor(link))) {
      let hostname = link;
      try {
        hostname = new URL(link).hostname;
      } catch {
        /* zostaw surowy link w komunikacie */
      }
      els.detailStatus.textContent = t('ppDetailNotApproved', hostname);
      return null;
    }

    // Ta karta STAJE SIĘ aktywną kartą przeglądarki (musi — użytkownik ma
    // na niej kliknąć element), co samo w sobie wyzwoliłoby normalne
    // "podążanie za aktywną kartą" panelu i przełączyłoby cały jego kontekst
    // na tę nową, pustą stronę. Blokujemy to na czas trwania podglądu.
    state.ignoreTabSwitch = true;
    const tab = await chrome.tabs.create({ url: link, active: true });
    state.detailPreviewTabId = tab.id;
    await P.waitForTabComplete(tab.id, TAB_LOAD_TIMEOUT_MS);
    await P.ensureContentInjectedOnTab(tab.id);
    return tab.id;
  }

  P.onAddDetailField = async function onAddDetailField() {
    els.detailStatus.textContent = '';
    const tabId = await ensureDetailPreviewTab();
    if (!tabId) return;

    els.btnAddDetailField.disabled = true;
    els.btnAddDetailField.textContent = t('ppDetailPicking');
    const res = await P.sendToSpecificTab(tabId, { type: MSG.START_PICK_FIELD, list: null });
    els.btnAddDetailField.disabled = false;
    els.btnAddDetailField.textContent = t('ppAddDetailField');

    if (!res || res.cancelled) return;
    state.recipe.detail.fields.push({
      name: t('ppDefaultDetailFieldName', state.recipe.detail.fields.length + 1),
      selector: res.selector,
      selectorType: 'css',
      attribute: res.suggestedAttribute || 'text',
      transform: P.defaultTransform(),
      type: res.suggestedAttribute === 'src' ? 'image' : 'text',
      typeOptions: {},
      onError: 'empty',
    });
    P.renderDetailFieldsList();
    P.saveDraft();
  };

  // Pole z danych strukturalnych PODSTRONY (JSON-LD/microdata/OpenGraph…):
  // wpisana ścieżka, bez otwierania karty podglądu (v0.1.40).
  P.onAddDetailStructField = function onAddDetailStructField() {
    const raw = (els.detailStructPath.value || '').trim();
    const p = IonScrape.StructData.parsePath(raw);
    if (!raw || !p.ok) {
      els.detailStatus.textContent = t('sdVerifyInvalid', p.error || '');
      return null;
    }
    const field = {
      name: P.sanitizeNameInput(t('ppDefaultDetailFieldName', state.recipe.detail.fields.length + 1)),
      selector: IonScrape.StructData.normalizePath(raw),
      selectorType: 'struct',
      attribute: 'text',
      transform: P.defaultTransform(),
      type: 'text',
      typeOptions: {},
      onError: 'empty',
    };
    state.recipe.detail.fields.push(field);
    els.detailStructPath.value = '';
    P.renderDetailFieldsList();
    P.saveDraft();
    return field;
  };

  P.onCloseDetailPreview = async function onCloseDetailPreview() {
    if (state.detailPreviewTabId) {
      await chrome.tabs.remove(state.detailPreviewTabId).catch(() => {});
      state.detailPreviewTabId = null;
    }
    state.ignoreTabSwitch = false;
    els.detailStatus.textContent = t('ppDetailPreviewClosed');
  };

  // Ustawienia wykonania etapu w tle (współbieżność / odstęp / ponowienia).
  P.renderDetailRunOptions = function renderDetailRunOptions() {
    const d = state.recipe.detail;
    els.detailConcurrency.value = d.concurrency;
    els.detailDelay.value = d.delayMs;
    els.detailRetries.value = d.maxRetries;
  };

  P.bindDetailEvents = function bindDetailEvents() {
    const L = P.RecipeSchema.DETAIL_LIMITS;
    const bind = (el, key) =>
      el.addEventListener('input', () => {
        const [min, max, def] = L[key];
        state.recipe.detail[key] = P.clampInt(el.value, min, max, def);
        P.saveDraft();
      });
    bind(els.detailConcurrency, 'concurrency');
    bind(els.detailDelay, 'delayMs');
    bind(els.detailRetries, 'maxRetries');
    if (els.btnAddDetailStruct) els.btnAddDetailStruct.addEventListener('click', P.onAddDetailStructField);
  };
})();
