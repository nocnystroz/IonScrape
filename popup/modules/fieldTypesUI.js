/*
 * IonScrape — UI typów pól, selektora względnego i pól obliczanych
 * (krok 2 „Pola” i pola z podstron w kroku 4).
 *
 * Logika wartości żyje w shared/fieldTypes.js i shared/computed.js — te
 * same moduły liczą wartości w service workerze, więc panel tylko
 * konfiguruje pola i pokazuje podgląd. Napisy: shared/strings.js.
 */
(function () {
  const P = window.IonPopup;
  const { state } = P;
  const FT = IonScrape.FieldTypes;
  const CP = IonScrape.Computed;
  const t = (k, ...a) => IonScrape.t(k, ...a);

  const TYPE_LABELS = {
    text: 'ftTypeText',
    number: 'ftTypeNumber',
    price: 'ftTypePrice',
    date: 'ftTypeDate',
    percent: 'ftTypePercent',
    boolean: 'ftTypeBoolean',
    url: 'ftTypeUrl',
    email: 'ftTypeEmail',
    phone: 'ftTypePhone',
    enum: 'ftTypeEnum',
    image: 'ftTypeImage',
  };
  const OP_LABELS = {
    template: 'cmpOpTemplate',
    join: 'cmpOpJoin',
    math: 'cmpOpMath',
    coalesce: 'cmpOpCoalesce',
    regex: 'cmpOpRegex',
    substring: 'cmpOpSubstring',
    case: 'cmpOpCase',
    copy: 'cmpOpCopy',
    const: 'cmpOpConst',
    context: 'cmpOpContext',
  };

  const esc = (s) => P.escapeHtml(s == null ? '' : s);
  const opt = (value, label, current) => `<option value="${esc(value)}"${String(current) === String(value) ? ' selected' : ''}>${esc(label)}</option>`;

  // Nazwa pola z pola tekstowego: bez zarezerwowanego prefiksu „__”.
  P.sanitizeNameInput = function sanitizeNameInput(value) {
    if (!value) return value;
    return FT.isSafeFieldName(value) ? value : FT.sanitizeFieldName(value);
  };

  // ---------- Typ pola ----------

  P.typeRowMarkup = function typeRowMarkup() {
    return `
      <details class="ion-snippet-details field-type-details" style="flex-basis:100%;">
        <summary class="field-type-summary"></summary>
        <div class="ion-muted ion-type-order">${esc(t('ftOrderHint'))}</div>
        <div class="ion-field-row">
          <label>${esc(t('ftTypeLabel'))} <select class="field-type">${FT.TYPES.map((x) => opt(x, t(TYPE_LABELS[x]), '')).join('')}</select></label>
          <label>${esc(t('ftOnErrorLabel'))} <select class="field-on-error">${opt('empty', t('ftOnErrorEmpty'), '')}${opt('raw', t('ftOnErrorRaw'), '')}</select></label>
        </div>
        <div class="field-type-options"></div>
      </details>`;
  };

  function localeSelect(o) {
    return `<label>${esc(t('ftLocaleLabel'))} <select data-opt="locale">${opt('auto', t('ftLocaleAuto'), o.locale)}${opt('pl', t('ftLocalePl'), o.locale)}${opt('en', t('ftLocaleEn'), o.locale)}</select></label>`;
  }
  function decimalsInput(o) {
    return `<label>${esc(t('ftDecimalsLabel'))} <input type="number" min="0" max="10" data-opt="decimals" value="${o.decimals == null ? '' : o.decimals}" style="width:46px;" /></label>`;
  }

  function typeOptionsMarkup(type, o) {
    switch (type) {
      case 'number':
        return `<div class="ion-field-row">${localeSelect(o)}${decimalsInput(o)}</div>`;
      case 'price':
        return `<div class="ion-field-row">${localeSelect(o)}
          <label>${esc(t('ftCurrencyModeLabel'))} <select data-opt="currencyMode">${opt('column', t('ftCurrencyColumn'), o.currencyMode)}${opt('suffix', t('ftCurrencySuffix'), o.currencyMode)}${opt('none', t('ftCurrencyNone'), o.currencyMode)}</select></label>
          <label>${esc(t('ftDefaultCurrencyLabel'))} <input type="text" data-opt="defaultCurrency" maxlength="3" value="${esc(o.defaultCurrency)}" placeholder="PLN" style="width:46px;" /></label>
          ${decimalsInput(o)}</div>`;
      case 'percent':
        return `<div class="ion-field-row">${localeSelect(o)}<label><input type="checkbox" data-opt="asFraction"${o.asFraction ? ' checked' : ''} /> ${esc(t('ftAsFraction'))}</label></div>`;
      case 'date': {
        const tz = o.timezone || 'local';
        const fixed = !['local', 'utc', 'none'].includes(tz);
        return `<div class="ion-field-row">
          <label>${esc(t('ftDateOrderLabel'))} <select data-opt="order">${opt('dmy', t('ftOrderDmy'), o.order)}${opt('mdy', t('ftOrderMdy'), o.order)}${opt('ymd', t('ftOrderYmd'), o.order)}</select></label>
          <label><input type="checkbox" data-opt="relative"${o.relative ? ' checked' : ''} /> ${esc(t('ftRelative'))}</label>
          <label>${esc(t('ftTimezoneLabel'))} <select class="field-tz-mode">${opt('local', t('ftTzLocal'), fixed ? '' : tz)}${opt('utc', t('ftTzUtc'), fixed ? '' : tz)}${opt('none', t('ftTzNone'), fixed ? '' : tz)}${opt('fixed', t('ftTzFixed'), fixed ? 'fixed' : '')}</select></label>
          <input type="text" class="field-tz-fixed" placeholder="${esc(t('ftTzFixedPlaceholder'))}" value="${fixed ? esc(tz) : ''}" style="width:64px;${fixed ? '' : 'display:none;'}" />
        </div>`;
      }
      case 'boolean':
        return `<div class="ion-field-row">
          <label style="flex:1 1 100%;">${esc(t('ftTrueLabel'))} <input type="text" data-opt="trueValues" value="${esc(o.trueValues)}" placeholder="${esc(t('ftBoolPlaceholder'))}" style="width:100%;" /></label>
          <label style="flex:1 1 100%;">${esc(t('ftFalseLabel'))} <input type="text" data-opt="falseValues" value="${esc(o.falseValues)}" placeholder="${esc(t('ftBoolPlaceholder'))}" style="width:100%;" /></label>
        </div>`;
      case 'enum':
        return `<div class="ion-field-row">
          <label style="flex:1 1 100%;">${esc(t('ftEnumMapLabel'))}<textarea data-opt="map" rows="3" style="width:100%;" placeholder="${esc(t('ppMapPh'))}">${esc((o.map || []).map((e) => `${e.from}=${e.to}`).join('\n'))}</textarea></label>
          <label>${esc(t('ftEnumUnmatched'))} <select data-opt="unmatched">${opt('error', t('ftEnumError'), o.unmatched)}${opt('keep', t('ftEnumKeep'), o.unmatched)}</select></label>
        </div>`;
      case 'url':
        return `<div class="ion-muted">${esc(t('ftHintUrl'))}</div>`;
      case 'email':
        return `<div class="ion-muted">${esc(t('ftHintEmail'))}</div>`;
      case 'phone':
        return `<div class="ion-muted">${esc(t('ftHintPhone'))}</div>`;
      case 'image':
        return `<div class="ion-muted">${esc(t('ftHintImage'))}</div>`;
      default:
        return `<div class="ion-muted">${esc(t('ftHintText'))}</div>`;
    }
  }

  P.wireTypeRow = function wireTypeRow(li, field, onChange) {
    field.type = FT.normalizeType(field.type);
    field.typeOptions = FT.normalizeTypeOptions(field.type, field.typeOptions);
    field.onError = field.onError === 'raw' ? 'raw' : 'empty';
    const typeSel = li.querySelector('.field-type');
    const errSel = li.querySelector('.field-on-error');
    const box = li.querySelector('.field-type-options');
    const summary = li.querySelector('.field-type-summary');
    typeSel.value = field.type;
    errSel.value = field.onError;

    const render = () => {
      summary.textContent = t('ftSummary', t(TYPE_LABELS[field.type]));
      box.innerHTML = typeOptionsMarkup(field.type, field.typeOptions);
      const update = () => {
        const raw = { ...field.typeOptions };
        for (const el of box.querySelectorAll('[data-opt]')) {
          const k = el.dataset.opt;
          if (el.type === 'checkbox') raw[k] = el.checked;
          else raw[k] = el.value;
        }
        const tzMode = box.querySelector('.field-tz-mode');
        if (tzMode) {
          const fixedInput = box.querySelector('.field-tz-fixed');
          fixedInput.style.display = tzMode.value === 'fixed' ? '' : 'none';
          raw.timezone = tzMode.value === 'fixed' ? fixedInput.value : tzMode.value;
        }
        field.typeOptions = FT.normalizeTypeOptions(field.type, raw);
        if (onChange) onChange();
      };
      for (const el of box.querySelectorAll('[data-opt], .field-tz-mode, .field-tz-fixed')) {
        el.addEventListener(el.tagName === 'SELECT' || el.type === 'checkbox' ? 'change' : 'input', update);
      }
    };
    render();
    typeSel.addEventListener('change', () => {
      field.type = FT.normalizeType(typeSel.value);
      field.typeOptions = FT.normalizeTypeOptions(field.type, {});
      render();
      if (onChange) onChange();
    });
    errSel.addEventListener('change', () => {
      field.onError = errSel.value === 'raw' ? 'raw' : 'empty';
      if (onChange) onChange();
    });
  };

  // ---------- Selektor względny ----------

  P.relativeRowMarkup = function relativeRowMarkup() {
    return `
      <div class="ion-field-row field-relative-row" style="flex-basis:100%;" title="${esc(t('relHint'))}">
        <label>${esc(t('relModeLabel'))} <select class="field-rel-mode">${opt('none', t('relModeNone'), '')}${opt('afterLabel', t('relModeAfterLabel'), '')}${opt('nextSibling', t('relModeNextSibling'), '')}</select></label>
        <input type="text" class="field-rel-label" aria-label="${esc(t('relLabelPlaceholder'))}" placeholder="${esc(t('relLabelPlaceholder'))}" style="flex:1 1 90px; display:none;" />
        <input type="number" class="field-rel-offset" min="-10" max="10" title="${esc(t('relOffsetTitle'))}" style="width:50px; display:none;" />
      </div>`;
  };

  P.wireRelativeRow = function wireRelativeRow(li, field, onChange) {
    field.relative = IonScrape.RecipeSchema.normalizeRelative(field.relative);
    const mode = li.querySelector('.field-rel-mode');
    const label = li.querySelector('.field-rel-label');
    const offset = li.querySelector('.field-rel-offset');
    mode.value = field.relative.mode;
    label.value = field.relative.label;
    offset.value = field.relative.offset;
    const show = () => {
      label.style.display = field.relative.mode === 'afterLabel' ? '' : 'none';
      offset.style.display = field.relative.mode === 'nextSibling' ? '' : 'none';
    };
    show();
    const update = () => {
      field.relative = IonScrape.RecipeSchema.normalizeRelative({ mode: mode.value, label: label.value, offset: offset.value });
      show();
      if (onChange) onChange();
    };
    mode.addEventListener('change', update);
    label.addEventListener('input', update);
    offset.addEventListener('input', update);
  };

  // ---------- Pola obliczane ----------

  function otherFieldNames(field) {
    const all = [...state.recipe.fields, ...((state.recipe.detail && state.recipe.detail.fields) || [])];
    return all.map((f) => f.name).filter((n) => n && n !== field.name);
  }

  function sourceSelect(field, c, key = 'source') {
    const names = otherFieldNames(field);
    const cur = c[key] || '';
    const list = names.includes(cur) || !cur ? names : [cur, ...names];
    return `<label>${esc(t('cmpSourceLabel'))} <select data-p="${key}">${opt('', '—', cur)}${list.map((n) => opt(n, n, cur)).join('')}</select></label>`;
  }

  function computeParamsMarkup(field) {
    const c = CP.normalizeCompute(field.compute);
    const fieldsHint = `<div class="ion-muted">${esc(otherFieldNames(field).map((n) => `{${n}}`).join(' '))}</div>`;
    switch (c.op) {
      case 'template':
        return `<input type="text" data-p="template" value="${esc(c.template)}" placeholder="${esc(t('cmpTemplatePlaceholder'))}" style="width:100%;" />${fieldsHint}`;
      case 'join':
        return `<input type="text" data-p="fields" value="${esc(c.fields.join(', '))}" placeholder="${esc(t('cmpFieldsPlaceholder'))}" style="width:100%;" />
          <div class="ion-field-row"><label>${esc(t('cmpSeparatorLabel'))} <input type="text" data-p="separator" value="${esc(c.separator)}" style="width:50px;" /></label>
          <label><input type="checkbox" data-p="skipEmpty"${c.skipEmpty ? ' checked' : ''} /> ${esc(t('cmpSkipEmpty'))}</label></div>${fieldsHint}`;
      case 'coalesce':
        return `<input type="text" data-p="fields" value="${esc(c.fields.join(', '))}" placeholder="${esc(t('cmpFieldsPlaceholder'))}" style="width:100%;" />${fieldsHint}`;
      case 'math':
        return `<div class="ion-field-row">
          <label>${esc(t('cmpALabel'))} <input type="text" data-p="a" value="${esc(c.a)}" placeholder="${esc(t('cmpOperandPlaceholder'))}" style="width:90px;" /></label>
          <select data-p="operator">${CP.MATH_OPS.map((o) => opt(o, o === 'round' ? t('ppCmpRoundOp') : o, c.operator)).join('')}</select>
          <label>${esc(t('cmpBLabel'))} <input type="text" data-p="b" value="${esc(c.b)}" placeholder="${esc(t('cmpOperandPlaceholder'))}" style="width:90px;" /></label>
          <label>${esc(t('cmpDecimalsLabel'))} <input type="number" min="0" max="10" data-p="decimals" value="${c.decimals == null ? '' : c.decimals}" style="width:46px;" /></label>
        </div>${fieldsHint}`;
      case 'regex':
        return `<div class="ion-field-row">${sourceSelect(field, c)}
          <input type="text" data-p="pattern" value="${esc(c.pattern)}" placeholder="${esc(t('cmpPatternPlaceholder'))}" maxlength="${CP.LIMITS.pattern}" style="flex:1 1 100px;" />
          <label>${esc(t('cmpGroupLabel'))} <input type="number" min="0" max="20" data-p="group" value="${c.group}" style="width:40px;" /></label>
          <label><input type="checkbox" data-p="ignoreCase"${c.ignoreCase ? ' checked' : ''} /> ${esc(t('cmpIgnoreCase'))}</label></div>`;
      case 'substring':
        return `<div class="ion-field-row">${sourceSelect(field, c)}
          <label>${esc(t('cmpStartLabel'))} <input type="number" data-p="start" value="${c.start}" style="width:56px;" /></label>
          <label>${esc(t('cmpLengthLabel'))} <input type="number" min="0" data-p="length" value="${c.length == null ? '' : c.length}" style="width:56px;" /></label></div>`;
      case 'case':
        return `<div class="ion-field-row">${sourceSelect(field, c)}
          <select data-p="mode">${opt('upper', t('cmpCaseUpper'), c.mode)}${opt('lower', t('cmpCaseLower'), c.mode)}${opt('title', t('cmpCaseTitle'), c.mode)}${opt('sentence', t('cmpCaseSentence'), c.mode)}</select></div>`;
      case 'copy':
        return `<div class="ion-field-row">${sourceSelect(field, c)}</div>`;
      case 'const':
        return `<input type="text" data-p="value" value="${esc(c.value)}" placeholder="${esc(t('cmpValuePlaceholder'))}" style="width:100%;" />`;
      case 'context':
        return `<select data-p="what">${[
          ['now', 'cmpContextNow'],
          ['today', 'cmpContextToday'],
          ['pageUrl', 'cmpContextPageUrl'],
          ['sourceUrl', 'cmpContextSourceUrl'],
          ['rowNumber', 'cmpContextRowNumber'],
          ['pageNumber', 'cmpContextPageNumber'],
        ]
          .map(([v, k]) => opt(v, t(k), c.what))
          .join('')}</select>`;
      default:
        return '';
    }
  }

  P.computedRowMarkup = function computedRowMarkup(field) {
    return `
      <input type="text" class="field-name" value="${P.escapeAttr(field.name)}" aria-label="${P.escapeAttr(IonScrape.t('ppFieldNameAria'))}" />
      <span class="ion-badge ion-badge-computed">${esc(t('cmpBadge'))}</span>
      <button class="ion-btn danger field-remove ion-icon-btn" type="button" aria-label="${P.escapeAttr(IonScrape.t('ppFieldRemoveAria', field.name))}" title="${P.escapeAttr(IonScrape.t('ppFieldRemoveAria', field.name))}">✕</button>
      <div class="ion-field-row" style="flex-basis:100%;">
        <label>${esc(t('cmpOpLabel'))} <select class="cmp-op">${CP.OPS.map((o) => opt(o, t(OP_LABELS[o]), '')).join('')}</select></label>
      </div>
      <div class="cmp-params" style="flex-basis:100%;"></div>
      <div class="cmp-warn ion-error-text" style="flex-basis:100%;"></div>
      <div class="cmp-preview ion-muted" style="flex-basis:100%;"></div>
      <div class="cmp-volatile ion-muted" style="flex-basis:100%; display:none;">${esc(t('cmpVolatileHint'))}</div>
      ${P.typeRowMarkup()}
      ${P.transformRowMarkup()}`;
  };

  P.wireComputedRow = function wireComputedRow(li, field, onChange) {
    field.compute = CP.normalizeCompute(field.compute);
    const opSel = li.querySelector('.cmp-op');
    const box = li.querySelector('.cmp-params');
    opSel.value = field.compute.op;
    const render = () => {
      box.innerHTML = computeParamsMarkup(field);
      const update = () => {
        const raw = { ...field.compute };
        for (const el of box.querySelectorAll('[data-p]')) {
          const k = el.dataset.p;
          if (el.type === 'checkbox') raw[k] = el.checked;
          else if (k === 'fields') raw[k] = el.value.split(',');
          else raw[k] = el.value;
        }
        field.compute = CP.normalizeCompute(raw);
        if (onChange) onChange();
      };
      for (const el of box.querySelectorAll('[data-p]')) {
        el.addEventListener(el.tagName === 'SELECT' || el.type === 'checkbox' ? 'change' : 'input', update);
      }
    };
    render();
    opSel.addEventListener('change', () => {
      field.compute = CP.normalizeCompute({ op: opSel.value });
      render();
      if (onChange) onChange();
    });
    P.wireTypeRow(li, field, onChange);
    P.wireTransformRow(li, field, onChange);
  };

  P.onAddComputedField = function onAddComputedField() {
    const n = state.recipe.fields.filter((f) => f.kind === 'computed').length + 1;
    state.recipe.fields.push({
      id: P.Storage.genId(),
      name: t('ppDefaultComputedName', n),
      kind: 'computed',
      selector: null,
      selectorXPath: null,
      selectorType: 'css',
      attribute: 'text',
      compute: { op: 'template', template: '' },
      type: 'text',
      typeOptions: {},
      onError: 'empty',
      transform: P.defaultTransform(),
    });
    P.renderFieldsList();
    P.schedulePreview();
    P.saveDraft();
  };

  // Podgląd każdego pola obliczanego na PIERWSZYM wierszu podglądu (bez
  // ponownego odpytywania strony — liczone lokalnie tym samym modułem).
  P.renderComputedPreviews = function renderComputedPreviews() {
    const els = P.els;
    if (!els.fieldsList) return;
    const recipe = P.buildRecipeForRun();
    const warnings = CP.validate(recipe.fields);
    const volatile = new Set(CP.volatileFields(recipe.fields));
    const base = state.previewRows && state.previewRows[0];
    let row = null;
    if (base) {
      row = { ...base };
      P.applyComputedPreview([row], recipe);
    }
    for (const li of els.fieldsList.querySelectorAll('.ion-field-row[data-field-id]')) {
      const field = state.recipe.fields.find((f) => f.id === li.dataset.fieldId);
      if (!field || field.kind !== 'computed') continue;
      const prev = li.querySelector('.cmp-preview');
      const warn = li.querySelector('.cmp-warn');
      const vol = li.querySelector('.cmp-volatile');
      if (vol) vol.style.display = volatile.has(field.name) ? '' : 'none';
      if (warn) warn.textContent = warnings.filter((w) => w.field === field.name).map((w) => t('cmpWarn', w.message)).join(' ');
      if (!prev) continue;
      if (!row) {
        prev.textContent = t('cmpPreviewNone');
        continue;
      }
      const errs = String(row[FT.ERRORS_COLUMN] || '')
        .split(' | ')
        .filter((p) => p.startsWith(field.name + ': '))
        .map((p) => p.slice(field.name.length + 2));
      const v = row[field.name];
      prev.textContent = errs.length ? t('cmpPreviewError', errs.join('; ')) : t('cmpPreview', v === '' || v == null ? t('cmpPreviewEmpty') : String(v));
    }
  };
})();
