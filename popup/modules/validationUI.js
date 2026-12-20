/*
 * IonScrape — UI walidacji wyniku (v0.1.39): reguły per pole (krok 2),
 * progi przebiegu (krok 2, sekcja „🛡 Walidacja i alerty przebiegu”) i
 * podgląd „co by się nie zgadzało” w tabeli wyników (krok 5): wiersze
 * z naruszeniami wyróżnione i filtrowalne, przed eksportem.
 *
 * Logika reguł: shared/validation.js (ta sama w service workerze).
 * Walidacja NIE zmienia danych ani kolumn eksportu (poza opcjonalną
 * kolumną techniczną __walidacja, liczoną w tle).
 */
(function () {
  const P = window.IonPopup;
  const { state } = P;
  const V = IonScrape.Validation;
  const t = (k, ...a) => IonScrape.t(k, ...a);
  const esc = (s) => P.escapeHtml(s == null ? '' : String(s));

  function countRules(rules) {
    const r = V.normalizeFieldRules(rules);
    let n = 0;
    if (r.required) n++;
    if (r.pattern) n++;
    if (r.min !== '' || r.max !== '') n++;
    if (r.allowed.length) n++;
    if (r.minLength !== null || r.maxLength !== null) n++;
    if (r.unique) n++;
    if (r.maxChangePct !== null) n++;
    if (r.shouldChange) n++;
    if (r.maxEmptyPct !== null || r.maxInvalidPct !== null) n++;
    return n;
  }

  const numVal = (v) => (v === null || v === undefined ? '' : esc(v));

  // ---------- Reguły pola ----------

  P.validationRowMarkup = function validationRowMarkup() {
    return `
      <details class="ion-snippet-details field-validation-details" style="flex-basis:100%;">
        <summary class="field-validation-summary"></summary>
        <div class="ion-muted">${esc(t('valFieldHint'))}</div>
        <div class="field-validation-body"></div>
      </details>`;
  };

  function fieldBodyMarkup(r) {
    return `
      <div class="ion-field-row">
        <label><input type="checkbox" data-val="required"${r.required ? ' checked' : ''} /> ${esc(t('valRequired'))}</label>
        <label><input type="checkbox" data-val="unique"${r.unique ? ' checked' : ''} /> ${esc(t('valUnique'))}</label>
      </div>
      <div class="ion-field-row">
        <label style="flex:1 1 100%;">${esc(t('valPattern'))} <input type="text" data-val="pattern" spellcheck="false" maxlength="${V.LIMITS.pattern}" value="${esc(r.pattern)}" placeholder="${esc(t('valPatternPlaceholder'))}" style="width:100%;" /></label>
        <label><input type="checkbox" data-val="ignoreCase"${r.ignoreCase ? ' checked' : ''} /> ${esc(t('valIgnoreCase'))}</label>
        <span class="field-validation-pattern-error ion-error-text"></span>
      </div>
      <div class="ion-field-row" title="${esc(t('valRangeHint'))}">
        <label>${esc(t('valMin'))} <input type="text" data-val="min" value="${esc(r.min)}" style="width:86px;" /></label>
        <label>${esc(t('valMax'))} <input type="text" data-val="max" value="${esc(r.max)}" style="width:86px;" /></label>
        <label>${esc(t('valMinLength'))} <input type="number" min="0" data-val="minLength" value="${numVal(r.minLength)}" style="width:56px;" /></label>
        <label>${esc(t('valMaxLength'))} <input type="number" min="0" data-val="maxLength" value="${numVal(r.maxLength)}" style="width:56px;" /></label>
      </div>
      <div class="ion-field-row">
        <label style="flex:1 1 100%;">${esc(t('valAllowed'))}<textarea data-val="allowed" rows="2" style="width:100%;">${esc(r.allowed.join('\n'))}</textarea></label>
      </div>
      <div class="ion-field-row" title="${esc(t('valMaxChangeHint'))}">
        <label>${esc(t('valMaxChange'))} <input type="number" min="0" data-val="maxChangePct" value="${numVal(r.maxChangePct)}" style="width:60px;" /></label>
        <label><input type="checkbox" data-val="shouldChange"${r.shouldChange ? ' checked' : ''} /> ${esc(t('valShouldChange'))}</label>
      </div>
      <div class="ion-field-row">
        <label>${esc(t('valFieldMaxEmpty'))} <input type="number" min="0" max="100" data-val="maxEmptyPct" value="${numVal(r.maxEmptyPct)}" style="width:52px;" /></label>
        <label>${esc(t('valFieldMaxInvalid'))} <input type="number" min="0" max="100" data-val="maxInvalidPct" value="${numVal(r.maxInvalidPct)}" style="width:52px;" /></label>
      </div>`;
  }

  P.wireValidationRow = function wireValidationRow(li, field, onChange) {
    field.validation = V.normalizeFieldRules(field.validation);
    const details = li.querySelector('.field-validation-details');
    if (!details) return;
    const body = details.querySelector('.field-validation-body');
    const summary = details.querySelector('.field-validation-summary');
    body.innerHTML = fieldBodyMarkup(field.validation);
    const errEl = body.querySelector('.field-validation-pattern-error');
    const refresh = () => {
      const n = countRules(field.validation);
      summary.textContent = n ? t('valFieldSummary', IonScrape.plural('cntRule', n)) : t('valFieldSummaryNone');
      const c = V.checkPattern(field.validation.pattern);
      errEl.textContent = c.ok ? '' : t('valPatternError', c.error);
    };
    const update = () => {
      const raw = {};
      for (const el of body.querySelectorAll('[data-val]')) {
        const k = el.dataset.val;
        raw[k] = el.type === 'checkbox' ? el.checked : el.value;
      }
      field.validation = V.normalizeFieldRules(raw);
      refresh();
      if (onChange) onChange();
    };
    for (const el of body.querySelectorAll('[data-val]')) el.addEventListener(el.type === 'checkbox' ? 'change' : 'input', update);
    refresh();
  };

  // ---------- Progi przebiegu (przepis) ----------

  P.renderRecipeValidation = function renderRecipeValidation() {
    const slot = P.qs('#validation-recipe-slot');
    if (!slot || !state.recipe) return;
    const c = (state.recipe.validation = V.normalizeRecipeConfig(state.recipe.validation));
    const prev = slot.querySelector('details');
    const wasOpen = !!(prev && prev.open);
    slot.innerHTML = `
      <details class="ion-snippet-details" id="validation-recipe-details"${wasOpen ? ' open' : ''}>
        <summary>${esc(t('valRecipeTitle'))}</summary>
        <div class="ion-muted">${esc(t('valRecipeHint'))}</div>
        <label><input type="checkbox" data-rv="pageGuard"${c.pageGuard ? ' checked' : ''} /> ${esc(t('valPageGuard'))}</label>
        <label><input type="checkbox" data-rv="stopBatchOnBlock"${c.stopBatchOnBlock ? ' checked' : ''} /> ${esc(t('valStopBatch'))}</label>
        <div class="ion-field-row">
          <label>${esc(t('valMinRows'))} <input type="number" min="0" data-rv="minRows" value="${numVal(c.minRows)}" style="width:60px;" /></label>
          <label>${esc(t('valMaxDrop'))} <input type="number" min="0" max="100" data-rv="maxRowDropPct" value="${numVal(c.maxRowDropPct)}" style="width:52px;" /></label>
        </div>
        <div class="ion-field-row">
          <label>${esc(t('valMaxEmpty'))} <input type="number" min="0" max="100" data-rv="maxEmptyPct" value="${numVal(c.maxEmptyPct)}" placeholder="30" style="width:52px;" /></label>
          <label>${esc(t('valMaxInvalid'))} <input type="number" min="0" max="100" data-rv="maxInvalidPct" value="${numVal(c.maxInvalidPct)}" style="width:52px;" /></label>
          <label>${esc(t('valStreak'))} <input type="number" min="2" max="50" data-rv="streakRuns" value="${numVal(c.streakRuns)}" style="width:46px;" /></label>
        </div>
        <label><input type="checkbox" data-rv="markColumn"${c.markColumn ? ' checked' : ''} /> ${esc(t('valMarkColumn'))}</label>
      </details>`;
    const update = () => {
      const raw = {};
      for (const el of slot.querySelectorAll('[data-rv]')) {
        const k = el.dataset.rv;
        raw[k] = el.type === 'checkbox' ? el.checked : el.value === '' ? null : el.value;
      }
      state.recipe.validation = V.normalizeRecipeConfig(raw);
      P.saveDraft();
      P.schedulePreview();
    };
    for (const el of slot.querySelectorAll('[data-rv]')) el.addEventListener(el.type === 'checkbox' ? 'change' : 'input', update);
  };

  // ---------- Podgląd „co by się nie zgadzało” ----------

  // Stan poprzedniego przebiegu (wartości dla reguły „zmiana”) — tylko do
  // podglądu PRZED uruchomieniem; po przebiegu alerty liczy service worker.
  P.loadValidationPrev = async function loadValidationPrev() {
    state.validationPrev = null;
    if (!state.recipe || !state.recipe.id || !IonScrape.DataAlerts) return;
    const st = await IonScrape.DataAlerts.getState(state.recipe.id);
    if (st && (st.signature || '') === (P.buildRecipeForRun().fieldsSignature || '')) state.validationPrev = st.values || null;
  };

  // Zwraca { result, issues: Map } albo null (brak modułu).
  P.validatePreviewRows = function validatePreviewRows(rows, { usePrev = true } = {}) {
    if (!V || !rows || !rows.length) return null;
    const recipe = P.buildRecipeForRun();
    const result = V.validateRows(rows, recipe, { prevValues: usePrev ? state.validationPrev : null });
    return { result, issues: V.issuesByIndex(result), recipe };
  };

  function hasAnyRules(recipe) {
    return (recipe.fields || []).some((f) => f.validation && V.hasFieldRules(f.validation)) || ((recipe.detail && recipe.detail.fields) || []).some((f) => f.validation && V.hasFieldRules(f.validation));
  }

  // HTML podsumowania nad tabelą (pusty, gdy nie ma reguł ani alertów —
  // podgląd bez walidacji wygląda jak dawniej).
  P.validationSummaryMarkup = function validationSummaryMarkup(v, jobValidation) {
    const parts = [];
    if (jobValidation && jobValidation.verdict === 'rejected') parts.push(`<div class="ion-validation-verdict ion-error-text">${esc(t('valVerdictRejected'))}</div>`);
    if (v && (hasAnyRules(v.recipe) || v.result.invalidRows)) {
      if (!v.result.invalidRows) parts.push(`<div class="ion-validation-ok">${esc(t('valSummaryOk', IonScrape.plural('cntRow', v.result.total)))}</div>`);
      else {
        const byField = Object.entries(v.result.fields)
          .filter(([, st]) => st.invalid)
          .map(([name, st]) => `${name}: ${Object.entries(st.byRule).map(([r, n]) => `${V.RULE_LABELS[r] || r} ${n}`).join(', ')}`)
          .join('; ');
        parts.push(`<div class="ion-validation-bad">${esc(t('valSummaryBad', v.result.invalidRows, v.result.total, byField))}</div>`);
        parts.push(`<label class="ion-validation-filter"><input type="checkbox" id="validation-only-invalid"${state.validationOnlyInvalid ? ' checked' : ''} /> ${esc(t('valOnlyInvalid'))}</label>`);
      }
    }
    if (jobValidation && jobValidation.messages && jobValidation.messages.length) {
      parts.push(`<div class="ion-validation-alerts"><strong>${esc(t('valRunAlerts'))}</strong><ul>${jobValidation.messages.map((m) => `<li>${esc(m)}</li>`).join('')}</ul></div>`);
    }
    return parts.length ? `<div class="ion-validation-summary">${parts.join('')}</div>` : '';
  };
})();
