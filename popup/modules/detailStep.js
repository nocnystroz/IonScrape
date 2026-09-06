/*
 * IonScrape — krok 4: dane z podstron (opcjonalnie).
 *
 * Dla każdego elementu listy wtyczka może wejść w jego link i dociągnąć
 * dodatkowe pola z podstrony. To CELOWO osobny etap, uruchamiany z panelu
 * po zakończeniu podstawowej ekstrakcji: wymaga chrome.tabs, niedostępnego
 * w content scriptach. Wymaga też, żeby panel pozostał otwarty przez cały
 * czas jego trwania.
 */
(function () {
  const P = window.IonPopup;
  const { MSG, Storage, state, els } = P;

  const TAB_LOAD_TIMEOUT_MS = 15000;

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
    const hrefFields = state.recipe.fields.filter((f) => f.attribute === 'href');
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
  };

  P.renderDetailFieldsList = function renderDetailFieldsList() {
    els.detailFieldsList.innerHTML = '';
    state.recipe.detail.fields.forEach((field, idx) => {
      const li = document.createElement('li');
      li.className = 'ion-field-row';
      li.innerHTML = `
        <input type="text" class="detail-field-name" value="${P.escapeAttr(field.name)}" />
        <code class="ion-muted">${P.escapeHtml(field.selector)}</code>
        <button class="ion-btn danger detail-field-remove" type="button">✕</button>
        ${P.transformRowMarkup()}`;
      P.wireTransformRow(li, field, () => P.saveDraft());
      li.querySelector('.detail-field-name').addEventListener('input', (e) => {
        field.name = e.target.value;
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
    return (await P.Permissions.contains([origin])) ? origin : null;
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
      els.detailStatus.textContent =
        'Brak przykładowego linku — upewnij się, że pole z linkiem ma wartość na pierwszym elemencie listy.';
      return null;
    }

    if (!(await approvedOriginFor(link))) {
      let hostname = link;
      try {
        hostname = new URL(link).hostname;
      } catch {
        /* zostaw surowy link w komunikacie */
      }
      els.detailStatus.textContent = `Podstrona (${hostname}) nie jest zatwierdzona. Otwórz ją ręcznie, zatwierdź w IonScrape, i spróbuj ponownie.`;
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
    els.btnAddDetailField.textContent = 'Kliknij element na podstronie… (Esc = anuluj)';
    const res = await P.sendToSpecificTab(tabId, { type: MSG.START_PICK_FIELD, list: null });
    els.btnAddDetailField.disabled = false;
    els.btnAddDetailField.textContent = '➕ Dodaj pole z podstrony';

    if (!res || res.cancelled) return;
    state.recipe.detail.fields.push({
      name: 'podstrona' + (state.recipe.detail.fields.length + 1),
      selector: res.selector,
      selectorType: 'css',
      attribute: res.suggestedAttribute || 'text',
      transform: P.defaultTransform(),
    });
    P.renderDetailFieldsList();
    P.saveDraft();
  };

  P.onCloseDetailPreview = async function onCloseDetailPreview() {
    if (state.detailPreviewTabId) {
      await chrome.tabs.remove(state.detailPreviewTabId).catch(() => {});
      state.detailPreviewTabId = null;
    }
    state.ignoreTabSwitch = false;
    els.detailStatus.textContent = 'Podgląd podstrony zamknięty.';
  };

  // Otwiera podstronę w tle, wyciąga z niej pola i zamyka kartę.
  // Całą podstronę traktujemy jako "listę jednoelementową" (itemSelector
  // ':root'), więc możemy użyć tego samego silnika ekstrakcji co dla list.
  async function fetchDetailFields(url, fields) {
    let tab;
    try {
      if (!(await approvedOriginFor(url))) return { __detailError: 'domena niezatwierdzona' };
      tab = await chrome.tabs.create({ url, active: false });
      await P.waitForTabComplete(tab.id, TAB_LOAD_TIMEOUT_MS);
      if (!(await P.ensureContentInjectedOnTab(tab.id))) return {};
      const res = await P.sendToSpecificTab(tab.id, {
        type: MSG.PREVIEW_REQUEST,
        recipe: { list: { itemSelector: ':root', selectorType: 'css' }, fields },
      });
      return (res && res.rows && res.rows[0]) || {};
    } finally {
      if (tab) chrome.tabs.remove(tab.id).catch(() => {});
    }
  }

  P.runDetailEnrichment = async function runDetailEnrichment() {
    const detail = state.recipe.detail;
    if (!detail || !detail.enabled || !detail.fields.length) return;
    if (!state.job || !state.job.rows || !state.job.rows.length) return;

    const rows = state.job.rows;
    // Zapewnij, że KAŻDY wiersz ma z góry wszystkie klucze pól z podstrony
    // (choćby puste) — eksport bierze nazwy kolumn z pierwszego wiersza,
    // więc bez tego kolumny mogłyby zniknąć, gdyby akurat pierwszy wiersz
    // nie zdołał się wzbogacić.
    for (const row of rows) {
      for (const f of detail.fields) if (!(f.name in row)) row[f.name] = '';
    }

    for (let i = 0; i < rows.length; i++) {
      if (state.detailStopRequested) break;
      els.runStatus.textContent = `Pobieranie danych z podstron (${i + 1}/${rows.length})…`;
      const link = rows[i][detail.linkFieldName];
      if (link) {
        try {
          Object.assign(rows[i], await fetchDetailFields(link, detail.fields));
        } catch (err) {
          rows[i].__detailError = String(err);
        }
      }
      P.renderPreviewTable(rows.slice(0, 20));
    }

    await Storage.saveJobSnapshot(state.job.jobId, {
      status: state.job.status,
      recipeId: state.recipe.id,
      pagesDone: state.job.pagesDone,
      rows,
    });
    els.runStatus.textContent = `Zakończono ✅ (z danymi z podstron). Zebrano ${rows.length} rekordów.`;
  };
})();
