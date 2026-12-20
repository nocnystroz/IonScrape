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

  P.applyFieldResult = function applyFieldResult(res) {
    state.recipe.fields.push({
      id: Storage.genId(),
      name: t('ppDefaultFieldName', state.recipe.fields.length + 1),
      selector: res.selector,
      selectorXPath: res.selectorXPath,
      selectorType: 'css',
      attribute: res.suggestedAttribute || 'text',
      customAttribute: '',
      snippetHtml: res.snippetHtml || '',
      verifiedUpTo: 1,
      verifyStatus: null,
      verifyWarning: null,
      transform: P.defaultTransform(),
      kind: 'selector',
      // Pole wskazane na obrazku od razu dostaje typ „obraz” (adres absolutny, srcset).
      type: res.suggestedAttribute === 'src' ? 'image' : 'text',
      typeOptions: {},
      onError: 'empty',
      relative: { mode: 'none', label: '', offset: 1 },
    });
    P.renderFieldsList();
    P.schedulePreview();
    P.saveDraft();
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
      <button class="ion-btn secondary field-toggle-xpath" type="button" title="${P.escapeAttr(t('ppToggleXpathTitle'))}">${field.selectorType.toUpperCase()}</button>
      <button class="ion-btn danger field-remove ion-icon-btn" type="button" aria-label="${P.escapeAttr(IonScrape.t('ppFieldRemoveAria', field.name))}" title="${P.escapeAttr(IonScrape.t('ppFieldRemoveAria', field.name))}">✕</button>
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
      ${P.validationRowMarkup()}`;
  }

  // ---------- Pole „ze struktury” (v0.1.40) ----------
  //
  // Selektor = ścieżka w danych strukturalnych (shared/structuredData.js).
  // Typy, czyszczenie i walidacja — te same widżety co dla pól CSS/XPath.
  function structRowMarkup(field) {
    return `
      <input type="text" class="field-name" value="${P.escapeAttr(field.name)}" aria-label="${P.escapeAttr(IonScrape.t('ppFieldNameAria'))}" />
      <span class="ion-qx-badge ion-sd-badge" data-str-title="sdFieldPathTitle">${P.escapeHtml(IonScrape.t('sdFieldBadge'))}</span>
      <button class="ion-btn danger field-remove ion-icon-btn" type="button" aria-label="${P.escapeAttr(IonScrape.t('ppFieldRemoveAria', field.name))}" title="${P.escapeAttr(IonScrape.t('ppFieldRemoveAria', field.name))}">✕</button>
      <input type="text" class="field-selector ion-selector-input" style="flex-basis:100%;" spellcheck="false" aria-label="${P.escapeAttr(IonScrape.t('ppFieldSelectorAria'))}" title="${P.escapeAttr(IonScrape.t('sdFieldPathTitle'))}" value="${P.escapeAttr(field.selector || '')}" />
      <div class="ion-field-verify-row" style="flex-basis:100%; display:flex; align-items:center; gap:6px;">
        <button class="ion-btn secondary field-verify" type="button">${P.escapeHtml(IonScrape.t('sdVerifyButton'))}</button>
        <span class="field-verify-status ion-muted ion-wrap-anywhere"></span>
      </div>
      ${P.transformRowMarkup()}
      ${P.typeRowMarkup()}
      ${P.validationRowMarkup()}`;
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
