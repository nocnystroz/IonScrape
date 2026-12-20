/*
 * IonScrape — edytor „🏷 Klasyfikacja regułami (lokalnie, bez AI)” w kroku 5
 * (v0.1.43, schemat przepisu v10: recipe.classify).
 *
 * Reguły „jeśli pole spełnia warunek → etykieta” (shared/classify.js):
 * kolejność reguł, AND/OR, pierwsza pasująca vs wszystkie, kolor wiersza w
 * podglądzie, opcjonalny tag dopisywany do adnotacji encji (przycisk —
 * nigdy automatycznie). Kolumna klasy powstaje wyłącznie na etapie
 * podglądu/eksportu (P.decorateExportRows) — wiersze zadania, diff i
 * deduplikacja jej nie widzą. Tekst z przepisu zawsze jako tekst (bez HTML).
 */
(function () {
  const P = window.IonPopup;
  const { state, els } = P;
  const t = (...a) => IonScrape.t(...a);
  const CL = () => IonScrape.Classify;

  const OP_KEYS = { contains: 'clOpContains', notContains: 'clOpNotContains', equals: 'clOpEquals', notEquals: 'clOpNotEquals', regex: 'clOpRegex', gt: 'clOpGt', gte: 'clOpGte', lt: 'clOpLt', lte: 'clOpLte', between: 'clOpBetween', empty: 'clOpEmpty', notEmpty: 'clOpNotEmpty', inList: 'clOpInList' };

  state.classFilter = null; // etykieta albo '' (bez klasy) albo null (wszystkie)

  P.cacheClassifyElements = function cacheClassifyElements() {
    Object.assign(els, {
      clDetails: P.qs('#cl-details'),
      clEnabled: P.qs('#cl-enabled'),
      clColumn: P.qs('#cl-column'),
      clMode: P.qs('#cl-mode'),
      clDefault: P.qs('#cl-default'),
      clRules: P.qs('#cl-rules'),
      btnClAdd: P.qs('#btn-cl-add'),
      btnClTags: P.qs('#btn-cl-tags'),
      clErrors: P.qs('#cl-errors'),
      clStatus: P.qs('#cl-status'),
    });
  };

  function cfg() {
    if (!state.recipe.classify || !Array.isArray(state.recipe.classify.rules)) state.recipe.classify = CL().emptyConfig();
    return state.recipe.classify;
  }

  function changed({ rerender = false } = {}) {
    const c = cfg();
    c.enabled = c.enabled && c.rules.length > 0;
    P.saveDraft();
    renderErrors();
    if (rerender) P.renderClassifyEditor();
    rerenderPreview();
  }

  function rerenderPreview() {
    const rows = state.job && state.job.finished && state.job.rows && state.job.rows.length ? state.job.rows : state.previewRows;
    if (rows && rows.length && P.renderPreviewTable) P.renderPreviewTable(rows, state.job && state.job.finished ? { job: state.job } : {});
  }

  function fieldNames() {
    const names = [];
    for (const f of [...(state.recipe.fields || []), ...((state.recipe.detail && state.recipe.detail.fields) || [])]) if (f && f.name && !names.includes(f.name)) names.push(f.name);
    const rows = (state.job && state.job.rows) || state.previewRows || [];
    for (const r of rows.slice(0, 20)) for (const k of Object.keys(r || {})) if (!k.startsWith('__') && !names.includes(k)) names.push(k);
    return names;
  }

  function opt(value, label, selected) {
    const o = document.createElement('option');
    o.value = value;
    o.textContent = label;
    if (selected) o.selected = true;
    return o;
  }

  function btn(label, cls, onClick) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `ion-btn secondary ion-ly-mini ${cls}`;
    b.textContent = label;
    b.addEventListener('click', onClick);
    return b;
  }

  function input(cls, value, onInput, { placeholder = '', width = '', type = 'text' } = {}) {
    const i = document.createElement('input');
    i.type = type;
    i.className = cls;
    i.value = value;
    if (placeholder) i.placeholder = placeholder;
    if (width) i.style.width = width;
    i.addEventListener(type === 'color' ? 'change' : 'input', () => onInput(i.value));
    return i;
  }

  function conditionRow(rule, c, ci) {
    const row = document.createElement('div');
    row.className = 'ion-field-row ion-cl-cond';
    const field = document.createElement('select');
    field.className = 'cl-c-field';
    field.appendChild(opt(CL().ANY_FIELD, t('clAnyField'), c.field === CL().ANY_FIELD));
    const names = fieldNames();
    if (c.field !== CL().ANY_FIELD && !names.includes(c.field)) names.push(c.field);
    for (const n of names) field.appendChild(opt(n, n, c.field === n));
    field.addEventListener('change', () => {
      c.field = field.value;
      changed();
    });
    const op = document.createElement('select');
    op.className = 'cl-c-op';
    for (const o of CL().OPS) op.appendChild(opt(o, t(OP_KEYS[o]), c.op === o));
    op.addEventListener('change', () => {
      c.op = op.value;
      changed({ rerender: true });
    });
    row.append(field, op);
    if (!CL().NO_VALUE_OPS.includes(c.op)) {
      if (c.op === 'inList') {
        const ta = document.createElement('textarea');
        ta.className = 'cl-c-value';
        ta.rows = 2;
        ta.value = c.value;
        ta.placeholder = t('clListPh');
        ta.addEventListener('input', () => {
          c.value = ta.value;
          changed();
        });
        row.appendChild(ta);
      } else row.appendChild(input('cl-c-value', c.value, (v) => ((c.value = v), changed()), { placeholder: t('clValuePh'), width: '110px' }));
      if (c.op === 'between') row.appendChild(input('cl-c-value2', c.value2, (v) => ((c.value2 = v), changed()), { placeholder: t('clValuePh'), width: '70px' }));
      if (!CL().NUMERIC_OPS.includes(c.op)) {
        const lab = document.createElement('label');
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.className = 'cl-c-icase';
        cb.checked = c.ignoreCase !== false;
        cb.addEventListener('change', () => {
          c.ignoreCase = cb.checked;
          changed();
        });
        const sp = document.createElement('span');
        sp.textContent = t('clIgnoreCase');
        lab.append(cb, sp);
        row.appendChild(lab);
      }
    }
    row.appendChild(
      btn('✕', 'danger cl-c-del', () => {
        rule.conditions.splice(ci, 1);
        if (!rule.conditions.length) rule.conditions.push(CL().emptyCondition());
        changed({ rerender: true });
      })
    );
    return row;
  }

  function ruleItem(rule, ri) {
    const c = cfg();
    const li = document.createElement('li');
    li.className = 'ion-cl-rule';
    li.dataset.id = rule.id;
    if (rule.enabled === false) li.classList.add('disabled');
    const head = document.createElement('div');
    head.className = 'ion-field-row';
    const en = document.createElement('input');
    en.type = 'checkbox';
    en.className = 'cl-r-enabled';
    en.checked = rule.enabled !== false;
    en.addEventListener('change', () => {
      rule.enabled = en.checked;
      changed({ rerender: true });
    });
    const label = input('cl-r-label', rule.label, (v) => ((rule.label = v), changed()), { placeholder: t('clRuleLabel'), width: '100px' });
    const colorIn = input('cl-r-color', rule.color || '#fde68a', (v) => ((rule.color = v), changed()), { type: 'color' });
    colorIn.title = t('clRuleColor');
    const combine = document.createElement('select');
    combine.className = 'cl-r-combine';
    combine.append(opt('and', t('clCombineAnd'), rule.combine !== 'or'), opt('or', t('clCombineOr'), rule.combine === 'or'));
    combine.addEventListener('change', () => {
      rule.combine = combine.value;
      changed();
    });
    const tag = input('cl-r-tag', rule.addTag || '', (v) => ((rule.addTag = v), changed()), { placeholder: t('clRuleTag'), width: '110px' });
    head.append(en, label, colorIn, combine, tag);
    head.append(
      btn('↑', 'cl-r-up', () => {
        if (ri > 0) [c.rules[ri - 1], c.rules[ri]] = [c.rules[ri], c.rules[ri - 1]];
        changed({ rerender: true });
      }),
      btn('↓', 'cl-r-down', () => {
        if (ri < c.rules.length - 1) [c.rules[ri + 1], c.rules[ri]] = [c.rules[ri], c.rules[ri + 1]];
        changed({ rerender: true });
      }),
      btn(t('clDel'), 'danger cl-r-del', () => {
        c.rules.splice(ri, 1);
        changed({ rerender: true });
      })
    );
    li.appendChild(head);
    rule.conditions.forEach((cond, ci) => li.appendChild(conditionRow(rule, cond, ci)));
    li.appendChild(
      btn(t('clAddCond'), 'cl-c-add', () => {
        if (rule.conditions.length < CL().LIMITS.conditions) rule.conditions.push(CL().emptyCondition());
        changed({ rerender: true });
      })
    );
    return li;
  }

  function renderErrors() {
    const problems = CL().validateConfig(CL().normalizeConfig({ ...cfg(), enabled: true }));
    els.clErrors.textContent = problems.map((p) => t('clErrAt', p.rule + 1, p.message)).join(' · ');
  }

  P.renderClassifyEditor = function renderClassifyEditor() {
    if (!els.clRules) return;
    const c = cfg();
    els.clEnabled.checked = !!c.enabled;
    els.clColumn.value = c.column || CL().DEFAULT_COLUMN;
    els.clMode.value = c.mode === 'all' ? 'all' : 'first';
    els.clDefault.value = c.defaultLabel || '';
    els.clRules.textContent = '';
    c.rules.forEach((r, i) => els.clRules.appendChild(ruleItem(r, i)));
    renderErrors();
  };

  // Podgląd: wynik klasyfikacji dla wierszy (albo null bez reguł).
  P.classifyRows = function classifyRows(rows) {
    if (!CL() || !CL().hasRules(state.recipe.classify)) return null;
    return CL().applyRows(rows, state.recipe.classify);
  };

  // Pasek liczników klas z filtrem (przyciski) — dane jako tekst.
  P.classifySummaryNode = function classifySummaryNode(cl, onFilter) {
    const box = document.createElement('div');
    box.className = 'ion-cl-summary';
    const lab = document.createElement('span');
    lab.textContent = t('clSummary');
    box.appendChild(lab);
    const add = (value, text, n) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `ion-cl-chip${state.classFilter === value ? ' active' : ''}`;
      b.dataset.filter = value === null ? '*' : value;
      b.textContent = n === undefined ? text : `${text}: ${n}`;
      b.addEventListener('click', () => onFilter(value));
      box.appendChild(b);
    };
    add(null, t('clFilterAll'));
    for (const [label, n] of Object.entries(cl.counts)) add(label, label, n);
    if (cl.unclassified) add('', t('clUnclassified'), cl.unclassified);
    return box;
  };

  // Tagi reguł → adnotacje encji (adres linku albo pole klucza) — lokalnie.
  P.onClassifyApplyTags = async function onClassifyApplyTags() {
    const rows = (state.job && state.job.rows) || [];
    const cl = P.classifyRows(rows);
    const AN = IonScrape.Annotations;
    const rowsTags = cl ? cl.results.map((r, i) => ({ row: rows[i], tags: r.tags })).filter((x) => x.tags.length) : [];
    if (!rowsTags.length) {
      els.clStatus.textContent = t('clApplyTagsNone');
      return null;
    }
    const d = await AN.Store.load();
    const res = AN.applyTagsToEntities(d.annotations, d.tags, rowsTags, AN.contextFromRecipe(state.recipe, state.hostname), d.opts);
    if (res.error) {
      els.clStatus.textContent = `⚠️ ${res.error}`;
      return res;
    }
    const saved = await AN.Store.saveItems(res.items);
    if (!saved.ok) {
      els.clStatus.textContent = `⚠️ ${saved.error}`;
      return saved;
    }
    await AN.Store.saveTags(res.tags);
    els.clStatus.textContent = t('clApplyTagsDone', res.added, res.skipped);
    if (P.refreshLayer) await P.refreshLayer({ refreshTab: true });
    return res;
  };

  P.bindClassifyEvents = function bindClassifyEvents() {
    els.clEnabled.addEventListener('change', () => {
      const c = cfg();
      if (els.clEnabled.checked && !c.rules.length) c.rules.push(CL().emptyRule());
      c.enabled = els.clEnabled.checked;
      changed({ rerender: true });
    });
    els.clColumn.addEventListener('input', () => {
      cfg().column = els.clColumn.value;
      changed();
    });
    els.clMode.addEventListener('change', () => {
      cfg().mode = els.clMode.value;
      changed();
    });
    els.clDefault.addEventListener('input', () => {
      cfg().defaultLabel = els.clDefault.value;
      changed();
    });
    els.btnClAdd.addEventListener('click', () => {
      const c = cfg();
      if (c.rules.length >= CL().LIMITS.rules) return;
      c.rules.push(CL().emptyRule());
      c.enabled = true;
      changed({ rerender: true });
    });
    els.btnClTags.addEventListener('click', P.onClassifyApplyTags);
  };
})();
