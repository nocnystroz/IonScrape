/*
 * IonScrape — karta „🤖 Automatyzacja” w panelu (v0.1.42).
 *
 *  - NAGRYWANIE: „⏺ Nagrywaj” → service worker zakłada sesję (storage.session)
 *    i włącza obserwację zdarzeń w content scripcie karty; sesja przeżywa
 *    przejście na inną stronę. „⏹ Zakończ” dopisuje nagrane kroki do przepisu.
 *  - EDYTOR: dodawanie (typ albo „ze wskazania” elementu), edycja parametrów,
 *    kolejność ↑↓, duplikowanie, usuwanie, włączanie/wyłączanie, podgląd
 *    selektora (🔍), „Wykonaj ten krok” (▶) i „Wykonaj do tego kroku” (⏭).
 *    Wszystko renderowane przez DOM API/textContent (nic z przepisu nie trafia
 *    do innerHTML).
 *  - ODTWARZANIE: zadanie w tle (source 'automation') — postęp, log, pauza,
 *    przerwanie; pierwsze uruchomienie nowej/zmienionej/zaimportowanej
 *    sekwencji wymaga potwierdzenia z listą kroków („Ten przepis wykona N
 *    kroków na stronie X”). Włączenie automatyzacji w przepisie z importu
 *    też wymaga przejrzenia listy kroków.
 */
(function () {
  const P = window.IonPopup;
  const { state, els, MSG } = P;
  const t = (k, ...a) => IonScrape.t(k, ...a);
  const A = () => IonScrape.Automation;

  state.au = { taskId: null, rec: null, pending: null, confirmMode: null, open: new Set(), lastSummary: null, picking: false };

  function cfg() {
    if (!state.recipe.automation || !Array.isArray(state.recipe.automation.steps)) state.recipe.automation = A().emptyConfig();
    return state.recipe.automation;
  }

  function el(tag, attrs, text) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === 'class') e.className = v;
      else if (k === 'dataset') Object.assign(e.dataset, v);
      else if (v !== undefined && v !== null) e.setAttribute(k, v);
    }
    if (text !== undefined) e.textContent = text;
    return e;
  }

  function needsReview(c) {
    const imp = Number(state.recipe.importedAt);
    return Number.isFinite(imp) && imp > 0 && (!c.reviewedAt || c.reviewedAt < imp);
  }

  // Zmiana konfiguracji: normalizacja (limity, pola wrażliwe), szkic, render.
  function commit({ render = true } = {}) {
    const imported = state.recipe.importedAt;
    state.recipe.automation = A().normalizeConfig(cfg(), { importedAt: imported });
    P.saveDraft();
    if (render) P.renderAutoEditor();
  }

  // ---------- Elementy ----------

  P.cacheAutoElements = function cacheAutoElements() {
    Object.assign(els, {
      autoCard: P.qs('#auto-card'),
      auImportNote: P.qs('#au-import-note'),
      auEnabled: P.qs('#au-enabled'),
      auRunBefore: P.qs('#au-run-before'),
      btnAuRecord: P.qs('#btn-au-record'),
      btnAuRecordStop: P.qs('#btn-au-record-stop'),
      auAddType: P.qs('#au-add-type'),
      btnAuAdd: P.qs('#btn-au-add'),
      btnAuAddPick: P.qs('#btn-au-add-pick'),
      auRecStatus: P.qs('#au-rec-status'),
      auEmpty: P.qs('#au-empty'),
      auSteps: P.qs('#au-steps'),
      auValidation: P.qs('#au-validation'),
      auOnError: P.qs('#au-on-error'),
      auOnCaptcha: P.qs('#au-on-captcha'),
      auDelay: P.qs('#au-delay'),
      auMaxTotal: P.qs('#au-max-total'),
      auMaxClicks: P.qs('#au-max-clicks'),
      auHighlight: P.qs('#au-highlight'),
      auStepByStep: P.qs('#au-step-by-step'),
      auConfirmFirst: P.qs('#au-confirm-first'),
      auInputsName: P.qs('#au-inputs-name'),
      auInputsFile: P.qs('#au-inputs-file'),
      auInputs: P.qs('#au-inputs'),
      btnAuRun: P.qs('#btn-au-run'),
      btnAuPause: P.qs('#btn-au-pause'),
      btnAuStop: P.qs('#btn-au-stop'),
      auConfirm: P.qs('#au-confirm'),
      auConfirmText: P.qs('#au-confirm-text'),
      auConfirmList: P.qs('#au-confirm-list'),
      btnAuConfirm: P.qs('#btn-au-confirm'),
      btnAuConfirmStep: P.qs('#btn-au-confirm-step'),
      btnAuConfirmCancel: P.qs('#btn-au-confirm-cancel'),
      auProgress: P.qs('#au-progress'),
      auStatus: P.qs('#au-status'),
      auLog: P.qs('#au-log'),
    });
    if (els.auAddType && !els.auAddType.options.length) {
      for (const type of A().STEP_TYPES) els.auAddType.appendChild(el('option', { value: type }, A().TYPE_LABELS[type]));
    }
  };

  // ---------- Render ----------

  P.renderAutoCard = function renderAutoCard() {
    if (!els.autoCard) return;
    const ok = !!(state.domainApproved && state.tab && /^https?:/i.test(state.tab.url || ''));
    els.autoCard.style.display = ok ? '' : 'none';
    if (ok) {
      P.renderAutoEditor();
      P.syncRecordingState();
    }
  };

  function fillSettings(c) {
    els.auEnabled.checked = !!c.enabled;
    els.auRunBefore.value = c.runBefore;
    els.auOnError.value = c.onError;
    els.auOnCaptcha.value = c.onCaptcha;
    els.auDelay.value = String(c.stepDelayMs);
    els.auMaxTotal.value = String(Math.round(c.maxTotalMs / 60000));
    els.auMaxClicks.value = String(c.maxClicks);
    els.auHighlight.checked = !!c.highlight;
    els.auStepByStep.checked = !!c.stepByStep;
    els.auConfirmFirst.checked = c.confirmFirstRun !== false;
    els.auInputsName.value = c.inputs.name;
    if (document.activeElement !== els.auInputs) els.auInputs.value = c.inputs.values.join('\n');
  }

  P.renderAutoEditor = function renderAutoEditor() {
    if (!els.autoCard || !els.auSteps) return;
    const c = cfg();
    fillSettings(c);
    els.auImportNote.style.display = c.steps.length && needsReview(c) ? '' : 'none';
    els.auEmpty.style.display = c.steps.length ? 'none' : '';
    els.auSteps.textContent = '';
    const nums = A().numbering(c.steps).map;
    renderList(c.steps, els.auSteps, nums);
    renderValidation();
  };

  function renderValidation() {
    const c = cfg();
    const v = A().validate(c);
    els.auValidation.textContent = '';
    if (!c.steps.length) return v;
    for (const e of v.errors) els.auValidation.appendChild(el('div', { class: 'ion-au-errors' }, `⚠️ ${e}`));
    for (const w of v.warnings) els.auValidation.appendChild(el('div', {}, `ℹ️ ${w}`));
    return v;
  }

  // Definicje pól edytora per typ kroku: [klucz, rodzaj, etykieta, opcje].
  function fieldSpecs(s) {
    const AU = A();
    const target = [
      ['selector', 'text', 'auFieldSelector'],
      ['text', 'text', 'auFieldText'],
    ];
    const common = [
      ['description', 'text', 'auFieldDescription'],
      ['optional', 'checkbox', 'auFieldOptional'],
      ['retry', 'number', 'auFieldRetry'],
      ['timeoutMs', 'number', 'auFieldTimeout'],
    ];
    const by = {
      click: [...target, ['waitNav', 'checkbox', 'auFieldWaitNav']],
      hover: target,
      type: [...target, ['value', 'text', 'auFieldValue'], ['clear', 'checkbox', 'auFieldClear'], ['sensitive', 'checkbox', 'auFieldSensitive']],
      select: [...target, ['by', 'select', 'auFieldBy', AU.SELECT_BY], ['value', 'text', 'auFieldValue']],
      check: target,
      uncheck: target,
      press: [['key', 'select', 'auFieldKey', AU.KEYS], ...target],
      scroll: [['mode', 'select', 'auFieldMode', AU.SCROLL_MODES], ['px', 'number', 'auFieldPx'], ...target],
      wait: [['mode', 'select', 'auFieldMode', AU.WAIT_MODES], ['ms', 'number', 'auFieldMs'], ['value', 'text', 'auFieldValue'], ['selector', 'text', 'auFieldSelector']],
      navigate: [['url', 'text', 'auFieldUrl']],
      waitForNavigation: [],
      extract: [],
      loop: [['mode', 'select', 'auFieldMode', AU.LOOP_MODES], ['count', 'number', 'auFieldCount'], ['maxIterations', 'number', 'auFieldMaxIter'], ['maxMs', 'number', 'auFieldMaxMs'], ...target],
      if: [['cond', 'select', 'auFieldCond', AU.IF_CONDS], ['value', 'text', 'auFieldValue'], ...target],
      comment: [['description', 'text', 'auFieldDescription']],
    };
    return s.type === 'comment' ? by.comment : [...(by[s.type] || []), ...common];
  }

  function fieldControl(s, [key, kind, label, options]) {
    const wrap = el('label', {});
    wrap.appendChild(el('span', {}, t(label)));
    let input;
    if (kind === 'checkbox') {
      input = el('input', { type: 'checkbox' });
      input.checked = !!s[key];
      wrap.insertBefore(input, wrap.firstChild);
    } else if (kind === 'select') {
      input = el('select', {});
      for (const o of options) input.appendChild(el('option', { value: o }, o));
      input.value = s[key];
      wrap.appendChild(input);
    } else {
      input = el('input', { type: kind === 'number' ? 'number' : 'text' });
      input.value = s[key] == null ? '' : String(s[key]);
      if (kind === 'number') input.style.width = '72px';
      wrap.appendChild(input);
    }
    input.className = `au-f-${key}`;
    if (key === 'value' && s.type === 'type' && s.sensitive) {
      input.disabled = true;
      input.value = '';
      input.placeholder = t('auSensitiveNote');
    }
    input.addEventListener('change', () => {
      if (kind === 'checkbox') s[key] = input.checked;
      else if (kind === 'number') s[key] = input.value === '' ? undefined : Number(input.value);
      else s[key] = input.value;
      if (key === 'sensitive' && s.sensitive) s.value = '';
      if (key === 'sensitive') s.manual = !!s.sensitive;
      state.au.open.add(s.id);
      commit();
    });
    return wrap;
  }

  function stepButton(label, title, cls, fn) {
    const b = el('button', { type: 'button', class: cls, title: t(title) }, label);
    b.addEventListener('click', fn);
    return b;
  }

  function renderList(list, container, nums) {
    list.forEach((s) => container.appendChild(renderStep(s, nums)));
  }

  function renderStep(s, nums) {
    const li = el('li', { class: `ion-au-step${s.enabled === false ? ' disabled' : ''}`, dataset: { id: s.id } });
    const head = el('div', { class: 'ion-au-step-head' });
    head.appendChild(el('span', { class: 'ion-au-num' }, `${nums[s.id]}.`));
    const en = el('input', { type: 'checkbox', class: 'au-step-enabled', title: t('auFieldEnabled') });
    en.checked = s.enabled !== false;
    en.addEventListener('change', () => {
      s.enabled = en.checked;
      commit();
    });
    head.appendChild(en);
    head.appendChild(el('span', { class: 'ion-au-desc' }, (s.description && s.type !== 'comment' ? `${s.description} — ` : '') + A().describeStep(s)));
    head.appendChild(stepButton('↑', 'auBtnUp', 'au-up', () => move(s.id, -1)));
    head.appendChild(stepButton('↓', 'auBtnDown', 'au-down', () => move(s.id, 1)));
    head.appendChild(stepButton('⧉', 'auBtnDup', 'au-dup', () => duplicate(s.id)));
    head.appendChild(stepButton('✕', 'auBtnDel', 'au-del', () => remove(s.id)));
    if (s.selector || s.text) head.appendChild(stepButton('🔍', 'auBtnShow', 'au-show', () => P.onAutoHighlight(s.id)));
    head.appendChild(stepButton('▶', 'auBtnRunOne', 'au-run-one', () => P.onAutoRunOne(s.id)));
    head.appendChild(stepButton('⏭', 'auBtnRunTo', 'au-run-to', () => P.onAutoRun({ until: s.id })));
    li.appendChild(head);
    const det = el('details', { class: 'ion-au-edit' });
    if (state.au.open.has(s.id)) det.open = true;
    det.addEventListener('toggle', () => (det.open ? state.au.open.add(s.id) : state.au.open.delete(s.id)));
    det.appendChild(el('summary', {}, t('auEdit')));
    for (const spec of fieldSpecs(s)) det.appendChild(fieldControl(s, spec));
    if (!['navigate', 'waitForNavigation', 'extract', 'comment'].includes(s.type)) {
      det.appendChild(stepButton(t('auPickForStep'), 'auAddPickTitle', 'au-pick', () => P.onAutoPick(s.id)));
    }
    li.appendChild(det);
    if (s.type === 'loop' || s.type === 'if') {
      if (s.type === 'if') li.appendChild(el('div', { class: 'ion-au-branch' }, t('auBranchThen')));
      const ol = el('ol', { class: 'ion-au-children' });
      renderList(s.steps || [], ol, nums);
      li.appendChild(ol);
      li.appendChild(stepButton(t('auChildAdd'), 'auAdd', 'au-child-add', () => addStep(els.auAddType.value, s.id, 'steps')));
      if (s.type === 'if') {
        li.appendChild(el('div', { class: 'ion-au-branch' }, t('auBranchElse')));
        const ol2 = el('ol', { class: 'ion-au-children' });
        renderList(s.elseSteps || [], ol2, nums);
        li.appendChild(ol2);
        li.appendChild(stepButton(t('auElseAdd'), 'auAdd', 'au-else-add', () => addStep(els.auAddType.value, s.id, 'elseSteps')));
      }
    }
    return li;
  }

  // ---------- Operacje na liście kroków ----------

  function locate(list, id) {
    for (let i = 0; i < list.length; i++) {
      if (list[i].id === id) return { list, index: i };
      for (const key of ['steps', 'elseSteps']) {
        if (Array.isArray(list[i][key])) {
          const r = locate(list[i][key], id);
          if (r) return r;
        }
      }
    }
    return null;
  }

  function move(id, dir) {
    const r = locate(cfg().steps, id);
    if (!r) return;
    const j = r.index + dir;
    if (j < 0 || j >= r.list.length) return;
    [r.list[r.index], r.list[j]] = [r.list[j], r.list[r.index]];
    commit();
  }

  function stripIds(s) {
    const c = JSON.parse(JSON.stringify(s));
    A().walk([c], (x) => delete x.id);
    return c;
  }

  function duplicate(id) {
    const r = locate(cfg().steps, id);
    if (!r) return;
    r.list.splice(r.index + 1, 0, stripIds(r.list[r.index]));
    commit();
  }

  function remove(id) {
    const r = locate(cfg().steps, id);
    if (!r) return;
    r.list.splice(r.index, 1);
    commit();
  }

  function addStep(type, parentId = null, branch = 'steps', extra = null) {
    const step = A().newStep(type, extra || {});
    if (!step) return null;
    if (parentId) {
      const parent = A().findStep(cfg().steps, parentId);
      if (!parent) return null;
      parent[branch] = parent[branch] || [];
      parent[branch].push(step);
    } else cfg().steps.push(step);
    state.au.open.add(step.id);
    commit();
    return step;
  }
  P.addAutoStep = addStep;

  // Typ kroku dobrany do wskazanego elementu.
  function stepFromPick(info) {
    const base = { selector: info.selector, selectorType: 'css', text: info.text || '', frame: info.frame || null };
    if (info.tag === 'select') return { type: 'select', ...base, text: '', by: 'value', value: (info.options && info.options[0] && info.options[0].value) || '' };
    if (['checkbox', 'radio'].includes(info.inputType)) return { type: 'check', ...base };
    if (info.textEntry) return { type: 'type', ...base, text: '', value: '', sensitive: !!info.sensitive, manual: !!info.sensitive };
    return { type: 'click', ...base };
  }

  async function pickElement() {
    if (state.au.picking) return null;
    state.au.picking = true;
    setStatus(t('auPickWaiting'));
    try {
      const res = await P.sendToTab({ type: MSG.AUTO_PICK });
      if (!res || res.cancelled || !res.selector) {
        setStatus('');
        return null;
      }
      setStatus('');
      return res;
    } finally {
      state.au.picking = false;
    }
  }

  P.onAutoAddPick = async function onAutoAddPick() {
    const info = await pickElement();
    if (!info) return null;
    const raw = stepFromPick(info);
    return addStep(raw.type, null, 'steps', raw);
  };

  P.onAutoPick = async function onAutoPick(id) {
    const info = await pickElement();
    if (!info) return;
    const s = A().findStep(cfg().steps, id);
    if (!s) return;
    s.selector = info.selector;
    s.selectorType = 'css';
    s.text = s.type === 'type' || s.type === 'select' ? s.text : info.text || '';
    s.frame = info.frame || null;
    if (s.type === 'type' && info.sensitive) {
      s.sensitive = true;
      s.manual = true;
      s.value = '';
    }
    state.au.open.add(id);
    commit();
  };

  // ---------- Status / log ----------

  function setStatus(text, bad = false) {
    if (!els.auStatus) return;
    els.auStatus.textContent = text || '';
    els.auStatus.classList.toggle('ion-run-status-bad', !!bad);
  }

  function vars() {
    const c = cfg();
    return A().templateVars({ iteration: 1, value: c.inputs.values[0] || '', name: c.inputs.name });
  }

  P.onAutoHighlight = async function onAutoHighlight(id) {
    const s = A().findStep(cfg().steps, id);
    if (!s) return null;
    const res = await P.sendToTab({ type: MSG.AUTO_HIGHLIGHT, step: s });
    if (!res || !res.found) setStatus(res && res.error ? `⚠️ ${res.error}` : t('auHighlightNone'), true);
    else setStatus(t('auHighlightResult', res.count, res.visible ? '' : ` ${t('ppAuInvisible')}`));
    return res;
  };

  // „▶ Wykonaj ten krok” — pojedynczy krok bez sekwencji (gest użytkownika).
  P.onAutoRunOne = async function onAutoRunOne(id) {
    const s = A().findStep(cfg().steps, id);
    if (!s) return null;
    if (['loop', 'if', 'extract', 'waitForNavigation', 'comment'].includes(s.type)) {
      setStatus(t('auStepOnlyInRun'));
      return null;
    }
    if (s.type === 'navigate') {
      const r = A().resolveNavigateUrl(s.url, state.tab.url, vars());
      if (!r.ok) {
        setStatus(t('auStepFail', r.error), true);
        return null;
      }
      const origin = IonScrape.Permissions.originFromUrl(r.url);
      if (!origin || !(await IonScrape.Permissions.isApproved(origin))) {
        setStatus(t('auNavNoPermission', new URL(r.url).hostname), true);
        return { status: 'blocked' };
      }
      await chrome.tabs.update(state.tab.id, { url: r.url });
      setStatus(t('auStepOk', ` — ${r.url}`));
      return { status: 'ok' };
    }
    const res = await P.sendToTab({ type: MSG.AUTO_STEP, step: s, vars: vars(), highlight: cfg().highlight, guard: true });
    if (!res) setStatus(t('auStepFail', t('ppAuPageNoResponse')), true);
    else if (res.status === 'ok') setStatus(t('auStepOk', res.note ? ` (${res.note})` : ''));
    else if (res.status === 'needsUser') setStatus(t('auStepNeedsUser', res.message), true);
    else setStatus(t('auStepFail', res.message), true);
    return res;
  };

  // ---------- Potwierdzenie ----------

  function showConfirm(mode) {
    const c = cfg();
    const flat = [];
    const nums = A().numbering(c.steps).map;
    A().walk(c.steps, (s, depth) => {
      if (s.enabled !== false) flat.push(`${'  '.repeat(depth)}${nums[s.id]}. ${A().describeStep(s)}`);
    });
    state.au.confirmMode = mode;
    els.auConfirm.style.display = '';
    els.auConfirmText.textContent = t(mode === 'enable' ? 'auConfirmEnableText' : 'auConfirmText', IonScrape.plural('cntStep', flat.length), state.hostname || '');
    els.auConfirmList.textContent = '';
    for (const line of flat) els.auConfirmList.appendChild(el('li', {}, line));
    els.btnAuConfirm.textContent = t(mode === 'enable' ? 'auConfirmEnable' : 'auConfirmRun');
    els.btnAuConfirmStep.style.display = mode === 'enable' ? 'none' : '';
  }

  function hideConfirm() {
    els.auConfirm.style.display = 'none';
    state.au.confirmMode = null;
  }

  // Potwierdzenie trafia do szkicu i — jeśli przepis jest zapisany — do zapisu
  // (tylko sekcja automatyzacji), żeby harmonogram też widział potwierdzenie.
  async function persistAutomation() {
    P.saveDraft();
    const saved = (state.recipes || []).find((r) => r.id === state.recipe.id);
    if (!saved || !state.hostname) return;
    const all = await P.Storage.getRecipesForDomain(state.hostname);
    const rec = all.find((r) => r.id === state.recipe.id);
    if (!rec) return;
    rec.automation = JSON.parse(JSON.stringify(state.recipe.automation));
    await P.Storage.saveRecipe(state.hostname, rec);
    await P.loadRecipes();
  }

  P.onAutoConfirm = async function onAutoConfirm(stepByStep = false) {
    const c = cfg();
    const mode = state.au.confirmMode;
    hideConfirm();
    A().confirm(c);
    if (mode === 'enable') {
      c.enabled = true;
      commit();
      await persistAutomation();
      return null;
    }
    if (stepByStep) c.stepByStep = true;
    commit();
    await persistAutomation();
    const opts = state.au.pending || {};
    state.au.pending = null;
    return startTask(opts);
  };

  // ---------- Uruchomienie ----------

  P.onAutoRun = async function onAutoRun(opts = {}) {
    const c = cfg();
    if (!c.enabled) {
      setStatus(t('auNotEnabled'), true);
      return null;
    }
    const v = renderValidation();
    if (!v.ok) {
      setStatus(`${t('auInvalid')} ${v.errors.join(' ')}`, true);
      return null;
    }
    if (!A().isConfirmed(c)) {
      if (c.confirmFirstRun !== false) {
        state.au.pending = opts;
        showConfirm('run');
        return null;
      }
      A().confirm(c);
      commit({ render: false });
      await persistAutomation();
    }
    return startTask(opts);
  };

  async function startTask(opts) {
    setStatus(t('auStarting'));
    els.auLog.textContent = '';
    const recipe = P.buildRecipeForRun();
    const res = await P.sendToBackground({
      type: MSG.TASK_START,
      spec: {
        recipe,
        tabId: state.tab.id,
        startUrl: state.tab.url,
        recipeId: state.recipe.id,
        recipeName: state.recipe.name,
        hostname: state.hostname,
        source: 'automation',
        automationUntil: opts.until || null,
      },
    });
    if (!res || !res.task) {
      setStatus(t('auStartError', (res && res.error) || t('ppAuNoSwResponse')), true);
      return res;
    }
    state.au.taskId = res.task.id;
    applyTaskSummary(res.task);
    return res;
  }

  function isFinal(status) {
    return ['done', 'stopped', 'error', 'blocked', 'rejected'].includes(status);
  }

  function applyTaskSummary(sum) {
    state.au.lastSummary = sum;
    const a = sum.automation || { total: A().countSteps(cfg().steps), current: 0, counts: { ok: 0, skipped: 0, failed: 0, warn: 0 }, log: [] };
    const label = (P.Tasks.STATUS_LABELS[sum.status] || sum.status) + (sum.status === 'running' && sum.phase ? ` (${P.Tasks.PHASE_LABELS[sum.phase] || sum.phase})` : '');
    let text = t('auProgress', label, a.current || 0, a.total || 0, a.counts.ok, a.counts.skipped, a.counts.failed);
    if (a.awaitUser && sum.status === 'paused') text += ` ${t('auNeedsUser', a.awaitUser.message)}`;
    else if (sum.message) text += ` ${sum.message}`;
    if (isFinal(sum.status)) text += ` ${t('auFinished', IonScrape.plural('cntRow', sum.rowCount || 0))}`;
    setStatus(text, ['error', 'blocked', 'rejected'].includes(sum.status));
    els.auProgress.style.display = '';
    els.auProgress.max = Math.max(1, a.total || 1);
    els.auProgress.value = isFinal(sum.status) && sum.status === 'done' ? els.auProgress.max : Math.min(a.current || 0, els.auProgress.max);
    els.auLog.textContent = '';
    for (const l of a.log || []) {
      const icon = { ok: '✅', skipped: '⏭', failed: '❌', warn: '⚠️', retry: '🔁', wait: '✋' }[l.status] || '•';
      els.auLog.appendChild(el('li', { class: l.status === 'failed' ? 'err' : l.status === 'warn' || l.status === 'wait' ? 'warn' : '' }, `${icon} ${l.message}`));
    }
    const active = ['queued', 'running', 'paused'].includes(sum.status);
    els.btnAuRun.style.display = active ? 'none' : '';
    els.btnAuPause.style.display = active ? '' : 'none';
    els.btnAuStop.style.display = active ? '' : 'none';
    els.btnAuPause.textContent = sum.status === 'paused' ? t('auResume') : t('auPause');
    if (!active) state.au.taskId = isFinal(sum.status) ? state.au.taskId : null;
  }
  P.applyAutoTaskSummary = applyTaskSummary;

  P.onAutoPauseResume = async function onAutoPauseResume() {
    const sum = state.au.lastSummary;
    if (!state.au.taskId || !sum) return null;
    const action = sum.status === 'paused' ? 'resume' : 'pause';
    const res = await P.sendToBackground({ type: MSG.TASK_CONTROL, taskId: state.au.taskId, action });
    if (res && res.task) applyTaskSummary(res.task);
    return res;
  };

  P.onAutoStop = async function onAutoStop() {
    if (!state.au.taskId) return null;
    const res = await P.sendToBackground({ type: MSG.TASK_CONTROL, taskId: state.au.taskId, action: 'cancel' });
    if (res && res.task) applyTaskSummary(res.task);
    return res;
  };

  // ---------- Nagrywanie ----------

  function renderRec(rec) {
    state.au.rec = rec;
    const on = !!(rec && rec.active && state.tab && rec.tabId === state.tab.id);
    els.btnAuRecord.style.display = on ? 'none' : '';
    els.btnAuRecordStop.style.display = on ? '' : 'none';
    if (on) els.auRecStatus.textContent = t('auRecording', (rec.steps || []).length) + (rec.note ? ` ${rec.note}` : '');
  }

  P.syncRecordingState = async function syncRecordingState() {
    const res = await P.sendToBackground({ type: MSG.AUTO_REC_GET });
    if (res && res.rec) renderRec(res.rec);
    if (res && res.rec) await P.importPageStoppedRec(res.rec);
  };

  // Kroki nagrania → przepis (wspólne dla „Zakończ” w panelu i na banerze strony).
  function applyRecordedSteps(steps) {
    if (!steps.length) {
      els.auRecStatus.textContent = t('auRecordNone');
      return;
    }
    const c = cfg();
    for (const s of steps) c.steps.push(stripIds(s));
    // Nagranie to jawna akcja użytkownika w panelu — włącza automatyzację,
    // ale nowe kroki zmieniają podpis, więc pierwsze uruchomienie i tak
    // wymaga potwierdzenia z listą kroków.
    c.enabled = true;
    if (state.recipe.importedAt) c.reviewedAt = Date.now();
    commit();
    els.auRecStatus.textContent = t('auRecordAdded', steps.length);
  }

  // Nagrywanie zakończone przyciskiem banera NA STRONIE (v0.1.46): panel
  // przejmuje kroki dokładnie raz (potwierdzenie ack w service workerze).
  let importingRec = false;
  P.importPageStoppedRec = async function importPageStoppedRec(rec) {
    if (!rec || rec.active || !rec.pendingPanel || importingRec || !state.tab || rec.tabId !== state.tab.id || !state.recipe) return false;
    importingRec = true;
    try {
      const res = await P.sendToBackground({ type: MSG.AUTO_REC_GET, ack: true });
      if (!res || !res.acked || !res.rec) return false;
      applyRecordedSteps(res.rec.steps || []);
      return true;
    } finally {
      importingRec = false;
    }
  };

  P.onAutoRecordStart = async function onAutoRecordStart() {
    const res = await P.sendToBackground({ type: MSG.AUTO_REC_START, tabId: state.tab.id });
    if (!res || res.error || !res.rec) {
      els.auRecStatus.textContent = t('auRecordError', (res && res.error) || t('ppNoResponse'));
      return res;
    }
    renderRec(res.rec);
    return res;
  };

  P.onAutoRecordStop = async function onAutoRecordStop() {
    const res = await P.sendToBackground({ type: MSG.AUTO_REC_STOP });
    const steps = (res && res.rec && res.rec.steps) || [];
    renderRec(res && res.rec ? { ...res.rec, active: false } : null);
    applyRecordedSteps(steps);
    return res;
  };

  // ---------- Zdarzenia ----------

  function readNumber(input, fallback) {
    const n = parseInt(input.value, 10);
    return Number.isNaN(n) ? fallback : n;
  }

  P.bindAutoEvents = function bindAutoEvents() {
    if (!els.autoCard) return;
    els.auEnabled.addEventListener('change', () => {
      const c = cfg();
      if (els.auEnabled.checked && c.steps.length && needsReview(c)) {
        // Przepis z importu: włączenie dopiero po przejrzeniu listy kroków.
        els.auEnabled.checked = false;
        showConfirm('enable');
        return;
      }
      c.enabled = els.auEnabled.checked;
      commit();
    });
    const bindSetting = (input, fn) => input.addEventListener('change', () => {
      fn(cfg());
      commit();
    });
    bindSetting(els.auRunBefore, (c) => (c.runBefore = els.auRunBefore.value));
    bindSetting(els.auOnError, (c) => (c.onError = els.auOnError.value));
    bindSetting(els.auOnCaptcha, (c) => (c.onCaptcha = els.auOnCaptcha.value));
    bindSetting(els.auDelay, (c) => (c.stepDelayMs = readNumber(els.auDelay, c.stepDelayMs)));
    bindSetting(els.auMaxTotal, (c) => (c.maxTotalMs = readNumber(els.auMaxTotal, 10) * 60000));
    bindSetting(els.auMaxClicks, (c) => (c.maxClicks = readNumber(els.auMaxClicks, c.maxClicks)));
    bindSetting(els.auHighlight, (c) => (c.highlight = els.auHighlight.checked));
    bindSetting(els.auStepByStep, (c) => (c.stepByStep = els.auStepByStep.checked));
    bindSetting(els.auConfirmFirst, (c) => (c.confirmFirstRun = els.auConfirmFirst.checked));
    bindSetting(els.auInputsName, (c) => (c.inputs.name = els.auInputsName.value.trim()));
    bindSetting(els.auInputs, (c) => (c.inputs.values = els.auInputs.value.split(/\r?\n/)));
    els.auInputsFile.addEventListener('change', async () => {
      const f = els.auInputsFile.files && els.auInputsFile.files[0];
      if (!f) return;
      const text = await f.text();
      const c = cfg();
      c.inputs.values = text.split(/\r?\n/).map((l) => l.split(/[,;\t]/)[0]);
      commit();
      els.auRecStatus.textContent = t('auInputsLoaded', cfg().inputs.values.length);
      els.auInputsFile.value = '';
    });
    els.btnAuAdd.addEventListener('click', () => addStep(els.auAddType.value));
    els.btnAuAddPick.addEventListener('click', () => P.onAutoAddPick());
    els.btnAuRecord.addEventListener('click', () => P.onAutoRecordStart());
    els.btnAuRecordStop.addEventListener('click', () => P.onAutoRecordStop());
    els.btnAuRun.addEventListener('click', () => P.onAutoRun());
    els.btnAuPause.addEventListener('click', () => P.onAutoPauseResume());
    els.btnAuStop.addEventListener('click', () => P.onAutoStop());
    els.btnAuConfirm.addEventListener('click', () => P.onAutoConfirm(false));
    els.btnAuConfirmStep.addEventListener('click', () => P.onAutoConfirm(true));
    els.btnAuConfirmCancel.addEventListener('click', () => {
      hideConfirm();
      state.au.pending = null;
    });
    chrome.runtime.onMessage.addListener((message) => {
      if (!message) return;
      if (message.type === MSG.TASK_UPDATE && message.task && message.task.id === state.au.taskId) applyTaskSummary(message.task);
      if (message.type === MSG.AUTO_REC_UPDATE) {
        renderRec(message.rec);
        P.importPageStoppedRec(message.rec);
      }
    });
  };
})();
