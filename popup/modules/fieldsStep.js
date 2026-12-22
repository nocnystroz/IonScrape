/*
 * IonScrape — krok 2: pola do zebrania z każdego elementu listy.
 * Wskazywanie, edycja selektora, transformacje wartości i weryfikacja
 * selektora na innym elemencie listy ("wrapper induction"), typy pól,
 * selektor względny i pola obliczane (UI: modules/fieldTypesUI.js),
 * reguły walidacji i progi alertów (UI: modules/validationUI.js).
 */
(function () {
  const P = window.IonPopup;
  const { MSG, Storage, state, els } = P;
  const t = (k, ...a) => IonScrape.t(k, ...a);
  // Referencja łapana przy ładowaniu: odpowiedź content scriptu może przyjść
  // po zamknięciu panelu (albo w testach — po sprzątnięciu globali).
  const IS = window.IonScrape;
  const ts = (k, ...a) => IS.t(k, ...a);

  // Ile instancji listy maksymalnie warto potwierdzić ręcznie
  // (oryginał + 2 kolejne).
  const MAX_VERIFY_SAMPLES = 3;

  P.onPickField = async function onPickField() {
    if (!state.recipe.list) return;
    // Lista „ze struktury” nie ma elementów do klikania — pola wybiera się z drzewa.
    if (state.recipe.list.selectorType === 'struct') return P.openStructPicker && P.openStructPicker();
    P.setPicking('field', els.btnPickField);
    const res = await P.sendToTab({ type: MSG.START_PICK_FIELD, list: state.recipe.list });
    P.clearPicking(els.btnPickField);
    if (!res || res.cancelled) return;
    P.applyFieldResult(res);
  };

  // Nowe pole z selektorem (wskazane na stronie albo z autopropozycji).
  function newSelectorField({ name, selector, selectorXPath, attribute, snippetHtml }) {
    return {
      id: Storage.genId(),
      name,
      selector,
      selectorXPath: selectorXPath || null,
      selectorType: 'css',
      attribute: attribute || 'text',
      customAttribute: '',
      snippetHtml: snippetHtml || '',
      verifiedUpTo: 1,
      verifyStatus: null,
      verifyWarning: null,
      transform: P.defaultTransform(),
      kind: 'selector',
      // Pole wskazane na obrazku od razu dostaje typ „obraz” (adres absolutny, srcset).
      type: attribute === 'src' ? 'image' : 'text',
      typeOptions: {},
      onError: 'empty',
      relative: { mode: 'none', label: '', offset: 1 },
    };
  }

  P.applyFieldResult = function applyFieldResult(res) {
    state.recipe.fields.push(
      newSelectorField({
        name: t('ppDefaultFieldName', state.recipe.fields.length + 1),
        selector: res.selector,
        selectorXPath: res.selectorXPath,
        attribute: res.suggestedAttribute || 'text',
        snippetHtml: res.snippetHtml,
      })
    );
    P.renderFieldsList();
    P.schedulePreview();
    P.saveDraft();
  };

  // ---------- Autopropozycja kolumn (v0.1.47, „Pierwszy sukces”) ----------
  //
  // Po wyborze listy content script analizuje kilka pierwszych pozycji
  // (MSG.SUGGEST_FIELDS), a shared/fieldSuggest.js nadaje role i nazwy.
  // Propozycje to TYLKO lista z polami wyboru — do przepisu trafia dopiero
  // to, co użytkownik zatwierdzi przyciskiem „Dodaj zaznaczone”.

  function suggestEls() {
    return {
      box: P.qs('#field-suggest'),
      list: P.qs('#field-suggest-list'),
      add: P.qs('#btn-suggest-add'),
      status: P.qs('#field-suggest-status'),
    };
  }

  P.hideFieldSuggest = function hideFieldSuggest({ clearStatus = true } = {}) {
    state.fieldSuggest = null;
    const s = suggestEls();
    if (s.box) s.box.hidden = true;
    if (s.list) s.list.innerHTML = '';
    if (clearStatus && s.status) s.status.textContent = '';
  };

  function refreshSuggestCount() {
    const s = suggestEls();
    if (!s.add || !state.fieldSuggest) return;
    const n = state.fieldSuggest.filter((x) => x.checked).length;
    s.add.textContent = ts('fsAddSelectedN', IS.plural('cntColumn', n));
    s.add.disabled = n === 0;
  }

  P.renderFieldSuggest = function renderFieldSuggest() {
    const s = suggestEls();
    if (!s.box) return;
    const items = state.fieldSuggest || [];
    if (!items.length) {
      s.box.hidden = true;
      s.list.innerHTML = '';
      return;
    }
    s.list.innerHTML = items
      .map(
        (it, i) => `
        <li class="ion-field-suggest-item" data-idx="${i}">
          <label class="ion-field-suggest-pick"><input type="checkbox" class="fs-check"${it.checked ? ' checked' : ''} aria-label="${P.escapeAttr(ts('fsPickAria', it.name))}" /></label>
          <input type="text" class="fs-name" value="${P.escapeAttr(it.name)}" aria-label="${P.escapeAttr(ts('ppFieldNameAria'))}" />
          <span class="ion-qx-badge fs-kind">${P.escapeHtml(ts(IS.FieldSuggest.NAME_KEYS[it.role] || 'fsNameText'))}</span>
          <span class="fs-preview ion-muted ion-wrap-anywhere" title="${P.escapeAttr(it.preview.join(' · '))}">${P.escapeHtml(it.preview.join(' · ') || ts('ppNoText'))}</span>
          <span class="fs-coverage ion-muted" title="${P.escapeAttr(ts('fsCoverageTitle'))}">${P.escapeHtml(ts('fsCoverage', it.coverage.filled, it.coverage.total))}</span>
        </li>`
      )
      .join('');
    s.list.querySelectorAll('.ion-field-suggest-item').forEach((li) => {
      const it = items[Number(li.dataset.idx)];
      li.querySelector('.fs-check').addEventListener('change', (e) => {
        it.checked = e.target.checked;
        refreshSuggestCount();
      });
      li.querySelector('.fs-name').addEventListener('input', (e) => {
        it.name = P.sanitizeNameInput ? P.sanitizeNameInput(e.target.value) : e.target.value;
      });
    });
    s.box.hidden = false;
    refreshSuggestCount();
  };

  P.suggestFields = async function suggestFields({ manual = false } = {}) {
    const list = state.recipe.list;
    const s = suggestEls();
    if (!list || list.selectorType === 'struct' || !IonScrape.FieldSuggest) return [];
    if (s.status && manual) s.status.textContent = t('fsWorking');
    const res = await P.sendToTab({ type: MSG.SUGGEST_FIELDS, list });
    // Lista mogła się zmienić w międzyczasie (inny kandydat, „Zacznij od nowa”)
    // albo panel został zamknięty.
    if (state.recipe.list !== list || !s.box || !s.box.isConnected) return [];
    const raw = (res && Array.isArray(res.candidates) && res.candidates) || [];
    state.fieldSuggest = IS.FieldSuggest.build(raw, { existing: state.recipe.fields });
    P.renderFieldSuggest();
    if (s.status) {
      if (state.fieldSuggest.length) s.status.textContent = '';
      else if (manual || (res && Array.isArray(res.candidates))) s.status.textContent = ts('fsNone');
    }
    return state.fieldSuggest;
  };

  P.onAddSuggestedFields = function onAddSuggestedFields() {
    const items = (state.fieldSuggest || []).filter((x) => x.checked);
    const s = suggestEls();
    if (!items.length) {
      if (s.status) s.status.textContent = t('fsNothingSelected');
      return 0;
    }
    const taken = new Set(state.recipe.fields.map((f) => String(f.name).toLowerCase()));
    for (const it of items) {
      let name = String(it.name || '').trim() || t('ppDefaultFieldName', state.recipe.fields.length + 1);
      for (let n = 2; taken.has(name.toLowerCase()); n++) name = t('fsNameNumbered', String(it.name || '').trim() || name, n);
      taken.add(name.toLowerCase());
      state.recipe.fields.push(newSelectorField({ name, selector: it.selector, selectorXPath: it.selectorXPath, attribute: it.attribute }));
    }
    P.hideFieldSuggest({ clearStatus: false });
    P.renderFieldsList();
    P.schedulePreview();
    P.saveDraft();
    if (s.status) s.status.textContent = `✅ ${t('fsAdded', IonScrape.plural('cntColumn', items.length))}`;
    if (P.toast) P.toast(t('fsAdded', IonScrape.plural('cntColumn', items.length)), { tone: 'ok', timeout: 4000 });
    return items.length;
  };

  P.bindFieldSuggestEvents = function bindFieldSuggestEvents() {
    const add = P.qs('#btn-suggest-add');
    const dismiss = P.qs('#btn-suggest-dismiss');
    const again = P.qs('#btn-suggest-fields');
    if (add) add.addEventListener('click', P.onAddSuggestedFields);
    if (dismiss) dismiss.addEventListener('click', () => P.hideFieldSuggest());
    if (again) again.addEventListener('click', () => P.suggestFields({ manual: true }));
  };

  function renderFieldTransformRow(li, field) {
    P.wireTransformRow(li, field, () => {
      P.schedulePreview();
      P.saveDraft();
    });
  }

  function renderFieldVerifyRow(li, field) {
    field.verifiedUpTo = field.verifiedUpTo || 1; // wstecznie kompatybilne ze starszymi przepisami
    const btn = li.querySelector('.field-verify');
    const status = li.querySelector('.field-verify-status');
    const listCount = (state.recipe.list && state.recipe.list.matchCount) || 0;
    const maxSamples = Math.min(MAX_VERIFY_SAMPLES, listCount);

    if (field.verifiedUpTo >= maxSamples) {
      btn.style.display = 'none';
    } else {
      btn.style.display = '';
      btn.textContent = t('ppVerifyButtonProgress', field.verifiedUpTo, maxSamples);
    }

    if (field.verifyStatus === 'ok') {
      status.textContent = t('ppVerifyOk', field.verifiedUpTo);
      status.style.color = '';
    } else if (field.verifyStatus === 'warn') {
      status.textContent = `⚠️ ${field.verifyWarning || t('ppVerifyWarnDefault')}`;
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
    btn.textContent = t('ppVerifyPicking');
    const res = await P.sendToTab({
      type: MSG.VERIFY_FIELD,
      list,
      field: { selector: field.selector, selectorXPath: field.selectorXPath, selectorType: field.selectorType },
    });
    btn.disabled = false;
    btn.textContent = originalText;

    if (!res || res.cancelled) return;
    if (res.error === 'not-enough-items') {
      status.textContent = t('ppVerifyNotEnough', res.available);
      btn.style.display = 'none';
      return;
    }
    if (res.sameAsOriginal) {
      status.textContent = t('ppVerifySame');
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

    li.querySelector('.field-selector').value = P.fieldSelectorValue(field);
    renderFieldVerifyRow(li, field);
    P.schedulePreview();
    P.saveDraft();
  }

  function fieldRowMarkup(field) {
    const esc = P.escapeHtml;
    return `
      <input type="text" class="field-name" value="${P.escapeAttr(field.name)}" aria-label="${P.escapeAttr(IonScrape.t('ppFieldNameAria'))}" />
      <select class="field-attr" aria-label="${P.escapeAttr(IonScrape.t('ppFieldAttrAria'))}">
        <option value="text">${esc(t('ppAttrText'))}</option>
        <option value="href">${esc(t('ppAttrHref'))}</option>
        <option value="src">${esc(t('ppAttrSrc'))}</option>
        <option value="image">${esc(t('ppAttrImage'))}</option>
        <option value="html">${esc(t('ppAttrHtml'))}</option>
        <option value="custom">${esc(t('ppAttrCustom'))}</option>
      </select>
      <input type="text" class="field-custom-attr" aria-label="${P.escapeAttr(IonScrape.t('ppFieldCustomAttrAria'))}" placeholder="${P.escapeAttr(t('ppAttrCustomPh'))}" style="display:none; width:70px;" />
      <button class="ion-btn danger field-remove ion-icon-btn" type="button" aria-label="${P.escapeAttr(IonScrape.t('ppFieldRemoveAria', field.name))}" title="${P.escapeAttr(IonScrape.t('ppFieldRemoveAria', field.name))}">✕</button>
      ${valuePreviewMarkup()}
      <div class="ion-field-adv" data-ion-adv>
      <button class="ion-btn secondary field-toggle-xpath" type="button" title="${P.escapeAttr(t('ppToggleXpathTitle'))}">${field.selectorType.toUpperCase()}</button>
      <input type="text" class="field-selector ion-selector-input" style="flex-basis:100%;" spellcheck="false" aria-label="${P.escapeAttr(IonScrape.t('ppFieldSelectorAria'))}" value="${P.escapeAttr(P.fieldSelectorValue(field))}" />
      <div class="ion-field-verify-row" style="flex-basis:100%; display:flex; align-items:center; gap:6px;">
        <button class="ion-btn secondary field-verify" type="button">${esc(t('ppVerifyButton'))}</button>
        <span class="field-verify-status ion-muted"></span>
      </div>
      ${P.relativeRowMarkup()}
      <details class="ion-snippet-details field-snippet-details" style="flex-basis:100%; display:${field.snippetHtml ? '' : 'none'};">
        <summary>${esc(t('ppSnippetSummary'))}</summary>
        <pre class="ion-code-snippet"><code class="field-snippet-code">${field.snippetHtml || ''}</code></pre>
      </details>
      ${P.transformRowMarkup()}
      ${P.typeRowMarkup()}
      ${P.validationRowMarkup()}
      </div>`;
  }

  // Podgląd wartości pola z pierwszego wiersza podglądu (widoczny także w
  // widoku prostym — v0.1.47). Wypełnia go P.renderFieldValuePreviews().
  function valuePreviewMarkup() {
    return `<span class="field-value-preview ion-muted ion-wrap-anywhere" title="${P.escapeAttr(t('ppFieldPreviewTitle'))}"></span>`;
  }

  P.renderFieldValuePreviews = function renderFieldValuePreviews() {
    const row = (state.previewRows && state.previewRows[0]) || null;
    for (const li of els.fieldsList ? els.fieldsList.querySelectorAll('li.ion-field-row') : []) {
      const span = li.querySelector('.field-value-preview');
      if (!span) continue;
      const field = state.recipe.fields.find((f) => f.id === li.dataset.fieldId);
      const v = row && field ? row[field.name] : undefined;
      const text = v === undefined ? '' : v === null || v === '' ? t('ppFieldPreviewEmpty') : String(v).replace(/\s+/g, ' ').slice(0, 80);
      if (span.textContent !== text) span.textContent = text;
    }
  };

  // ---------- Pole „ze struktury” (v0.1.40) ----------
  //
  // Selektor = ścieżka w danych strukturalnych (shared/structuredData.js).
  // Typy, czyszczenie i walidacja — te same widżety co dla pól CSS/XPath.
  function structRowMarkup(field) {
    return `
      <input type="text" class="field-name" value="${P.escapeAttr(field.name)}" aria-label="${P.escapeAttr(IonScrape.t('ppFieldNameAria'))}" />
      <span class="ion-qx-badge ion-sd-badge" data-str-title="sdFieldPathTitle">${P.escapeHtml(IonScrape.t('sdFieldBadge'))}</span>
      <button class="ion-btn danger field-remove ion-icon-btn" type="button" aria-label="${P.escapeAttr(IonScrape.t('ppFieldRemoveAria', field.name))}" title="${P.escapeAttr(IonScrape.t('ppFieldRemoveAria', field.name))}">✕</button>
      ${valuePreviewMarkup()}
      <div class="ion-field-adv" data-ion-adv>
      <input type="text" class="field-selector ion-selector-input" style="flex-basis:100%;" spellcheck="false" aria-label="${P.escapeAttr(IonScrape.t('ppFieldSelectorAria'))}" title="${P.escapeAttr(IonScrape.t('sdFieldPathTitle'))}" value="${P.escapeAttr(field.selector || '')}" />
      <div class="ion-field-verify-row" style="flex-basis:100%; display:flex; align-items:center; gap:6px;">
        <button class="ion-btn secondary field-verify" type="button">${P.escapeHtml(IonScrape.t('sdVerifyButton'))}</button>
        <span class="field-verify-status ion-muted ion-wrap-anywhere"></span>
      </div>
      ${P.transformRowMarkup()}
      ${P.typeRowMarkup()}
      ${P.validationRowMarkup()}
      </div>`;
  }

  function verifyValuesText(values) {
    return (values || []).map((v) => (v === null || v === undefined || v === '' ? IonScrape.t('sdVerifyEmpty') : String(v).slice(0, 40))).join(' · ');
  }

  P.verifyStructField = async function verifyStructField(field, status) {
    const res = await P.sendToTab({ type: MSG.STRUCT_VERIFY, list: P.buildRecipeForRun().list, field: { selector: field.selector, selectorType: 'struct' } });
    if (!res) return null;
    let text;
    let bad = false;
    if (res.error === 'invalid-path') {
      text = t('sdVerifyInvalid', res.message || '');
      bad = true;
    } else if (res.error) {
      text = t('qxErrorFailed', res.error);
      bad = true;
    } else if (res.single) {
      text = t('sdVerifySingle', verifyValuesText(res.values));
      bad = !res.verified;
    } else if (res.absolute) text = t('sdVerifyAbsolute', verifyValuesText(res.values.slice(0, 1)));
    else {
      text = t(res.verified ? 'sdVerifyOk' : 'sdVerifyWarn', res.filled, res.available, verifyValuesText(res.values));
      bad = !res.verified;
    }
    field.verifyStatus = bad ? 'warn' : 'ok';
    field.verifyWarning = text;
    if (status) {
      status.textContent = text;
      status.style.color = bad ? 'var(--ion-danger)' : '';
    }
    return res;
  };

  function renderStructRow(li, field, changed) {
    li.classList.add('ion-field-struct');
    li.innerHTML = structRowMarkup(field);
    IonScrape.applyStrings(li);
    renderFieldTransformRow(li, field);
    P.wireTypeRow(li, field, changed);
    P.wireValidationRow(li, field, changed);
    wireNameAndRemove(li, field);
    const status = li.querySelector('.field-verify-status');
    if (field.verifyWarning) {
      status.textContent = field.verifyWarning;
      status.style.color = field.verifyStatus === 'warn' ? 'var(--ion-danger)' : '';
    }
    li.querySelector('.field-verify').addEventListener('click', () => P.verifyStructField(field, status));
    li.querySelector('.field-selector').addEventListener('input', (e) => {
      field.selector = e.target.value;
      field.verifyStatus = null;
      field.verifyWarning = null;
      P.schedulePreview();
      P.saveDraft();
    });
  }

  P.renderFieldsList = function renderFieldsList() {
    els.fieldsList.innerHTML = '';
    const changed = () => {
      P.schedulePreview();
      P.saveDraft();
      P.renderComputedPreviews();
    };
    state.recipe.fields.forEach((field) => {
      const li = document.createElement('li');
      li.className = 'ion-field-row';
      if (!field.id) field.id = Storage.genId();
      li.dataset.fieldId = field.id;

      // Pole obliczane: bez selektora i weryfikacji — operacja + typ + czyszczenie.
      if (field.kind === 'computed') {
        li.classList.add('ion-field-computed');
        li.innerHTML = P.computedRowMarkup(field) + P.validationRowMarkup();
        P.wireComputedRow(li, field, changed);
        P.wireValidationRow(li, field, changed);
        wireNameAndRemove(li, field);
        els.fieldsList.appendChild(li);
        return;
      }

      if (field.selectorType === 'struct') {
        renderStructRow(li, field, changed);
        els.fieldsList.appendChild(li);
        return;
      }

      li.innerHTML = fieldRowMarkup(field);

      renderFieldVerifyRow(li, field);
      renderFieldTransformRow(li, field);
      P.wireTypeRow(li, field, changed);
      P.wireRelativeRow(li, field, changed);
      P.wireValidationRow(li, field, changed);

      const attrSelect = li.querySelector('.field-attr');
      const customAttrInput = li.querySelector('.field-custom-attr');
      const isKnownAttr = ['text', 'href', 'src', 'image', 'html'].includes(field.attribute);
      attrSelect.value = isKnownAttr ? field.attribute : 'custom';
      if (!isKnownAttr) {
        customAttrInput.style.display = '';
        customAttrInput.value = field.attribute;
      }

      wireNameAndRemove(li, field);
      attrSelect.addEventListener('change', (e) => {
        const v = e.target.value;
        if (v === 'custom') {
          customAttrInput.style.display = '';
          field.attribute = customAttrInput.value || 'data-';
        } else {
          customAttrInput.style.display = 'none';
          field.attribute = v;
        }
        P.schedulePreview();
        P.saveDraft();
        // Zmiana atrybutu na href/inny decyduje o dostępności kroku
        // "dane z podstron", więc trzeba przeliczyć jego widoczność.
        P.renderDetailCardVisibility();
      });
      customAttrInput.addEventListener('input', (e) => {
        field.attribute = e.target.value;
        P.schedulePreview();
        P.saveDraft();
      });
      li.querySelector('.field-toggle-xpath').addEventListener('click', (e) => {
        field.selectorType = field.selectorType === 'css' ? 'xpath' : 'css';
        e.target.textContent = field.selectorType.toUpperCase();
        li.querySelector('.field-selector').value = P.fieldSelectorValue(field);
        P.schedulePreview();
        P.saveDraft();
      });
      li.querySelector('.field-selector').addEventListener('input', (e) => {
        if (field.selectorType === 'xpath') field.selectorXPath = e.target.value;
        else field.selector = e.target.value;
        P.schedulePreview();
        P.saveDraft();
      });
      els.fieldsList.appendChild(li);
    });
    P.renderDetailCardVisibility();
    P.renderComputedPreviews();
    if (P.renderRecipeValidation) P.renderRecipeValidation();
    P.renderFieldValuePreviews();
    // Zapis przepisu przed przebiegiem (v0.1.47): wiersz zapisu, gdy jest co zebrać.
    if (P.renderSaveRecipeRow) P.renderSaveRecipeRow();
  };

  // Nazwa pola (bez zarezerwowanego „__”) i usuwanie — wspólne dla pól z
  // selektorem i obliczanych.
  function wireNameAndRemove(li, field) {
    const nameInput = li.querySelector('.field-name');
    nameInput.addEventListener('input', (e) => {
      const clean = P.sanitizeNameInput(e.target.value);
      if (clean !== e.target.value) {
        e.target.value = clean;
        e.target.title = IonScrape.t('fieldNameReserved');
      }
      field.name = clean;
      P.schedulePreview();
      P.saveDraft();
    });
    li.querySelector('.field-remove').addEventListener('click', () => {
      state.recipe.fields = state.recipe.fields.filter((f) => f.id !== field.id);
      P.renderFieldsList();
      P.schedulePreview();
      P.saveDraft();
    });
  }
})();
