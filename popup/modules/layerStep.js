/*
 * IonScrape — karta „🧩 Warstwa nad stroną” w panelu (v0.1.43).
 *
 *  - przełączniki nakładki i reguł ukrywania dla bieżącej domeny,
 *  - oznaczanie domeny / strony / wskazanego linku lub elementu (tagi ze
 *    słownika + nowe, notatka, ocena 1–5, własny kolor) — encja po
 *    adresie linku albo po wartości pola klucza przepisu, element (selektor
 *    + kotwica tekstowa) tylko jako rozwiązanie awaryjne,
 *  - reguły ukrywania (po selektorze, po tekście/regexie w elemencie listy,
 *    po tagu adnotacji; ukryj / przyciemnij / zwiń), test i licznik,
 *  - kolumny adnotacji w eksporcie (Tagi / Notatka / Ocena, domyślnie
 *    wyłączone) — P.decorateExportRows, wołane WYŁĄCZNIE przy zapisie pliku.
 *
 * Panel zapisuje dane przez IonScrape.Annotations.Store (chrome.storage.local);
 * content script (content/pageLayer.js) tylko je czyta i odświeża się po
 * LAYER_REFRESH albo zmianie storage. Wszystko lokalnie, bez AI.
 */
(function () {
  const P = window.IonPopup;
  const { MSG, state, els } = P;
  const t = (...a) => IonScrape.t(...a);
  const AN = () => IonScrape.Annotations;

  state.layer = { data: null, status: null, edit: null, pick: null, revealAll: false };

  P.cacheLayerElements = function cacheLayerElements() {
    const q = (s) => P.qs(s);
    Object.assign(els, {
      layerCard: q('#layer-card'),
      lyOverlay: q('#ly-overlay'),
      lyHide: q('#ly-hide'),
      lyGlobalNote: q('#ly-global-note'),
      lyStatus: q('#ly-status'),
      btnLyDomain: q('#btn-ly-domain'),
      btnLyPage: q('#btn-ly-page'),
      btnLyPick: q('#btn-ly-pick'),
      lyEditor: q('#ly-editor'),
      lyEdScope: q('#ly-ed-scope'),
      lyEdExisting: q('#ly-ed-existing'),
      lyEdTags: q('#ly-ed-tags'),
      lyEdNewTag: q('#ly-ed-newtag'),
      btnLyEdAddTag: q('#btn-ly-ed-addtag'),
      lyEdNote: q('#ly-ed-note'),
      lyEdRating: q('#ly-ed-rating'),
      lyEdColorOn: q('#ly-ed-color-on'),
      lyEdColor: q('#ly-ed-color'),
      btnLyEdSave: q('#btn-ly-ed-save'),
      btnLyEdDelete: q('#btn-ly-ed-delete'),
      btnLyEdCancel: q('#btn-ly-ed-cancel'),
      lyEdStatus: q('#ly-ed-status'),
      lyPageList: q('#ly-page-list'),
      btnLyPickHide: q('#btn-ly-pick-hide'),
      btnLyReveal: q('#btn-ly-reveal'),
      lyRKind: q('#ly-r-kind'),
      lyRMode: q('#ly-r-mode'),
      lyRSelectorRow: q('#ly-r-selector-row'),
      lyRSelector: q('#ly-r-selector'),
      lyRSelectorType: q('#ly-r-selector-type'),
      lyRRepeat: q('#ly-r-repeat'),
      lyRItemRow: q('#ly-r-item-row'),
      lyRItem: q('#ly-r-item'),
      btnLyRUseList: q('#btn-ly-r-use-list'),
      lyRTextRow: q('#ly-r-text-row'),
      lyRText: q('#ly-r-text'),
      lyRRegex: q('#ly-r-regex'),
      lyRIcase: q('#ly-r-icase'),
      lyRTagRow: q('#ly-r-tag-row'),
      lyRTag: q('#ly-r-tag'),
      lyRScope: q('#ly-r-scope'),
      lyRPath: q('#ly-r-path'),
      lyRLabel: q('#ly-r-label'),
      btnLyRTest: q('#btn-ly-r-test'),
      btnLyRAdd: q('#btn-ly-r-add'),
      lyRStatus: q('#ly-r-status'),
      lyRules: q('#ly-rules'),
      lySkipHidden: q('#ly-skip-hidden'),
      lyExTags: q('#ly-ex-tags'),
      lyExNote: q('#ly-ex-note'),
      lyExRating: q('#ly-ex-rating'),
    });
  };

  function data() {
    return state.layer.data;
  }

  function opts() {
    return (data() && data().opts) || { stripWww: true };
  }

  P.loadLayerData = async function loadLayerData() {
    state.layer.data = await AN().Store.load();
    return state.layer.data;
  };

  // Dane + stan nakładki na karcie (po wczytaniu karty i po każdej zmianie).
  P.refreshLayer = async function refreshLayer({ refreshTab = false } = {}) {
    try {
      await P.loadLayerData();
      if (refreshTab && state.domainApproved && state.tab) await P.sendToTab({ type: MSG.LAYER_REFRESH });
      await refreshStatus();
      P.renderLayerCard();
    } catch (err) {
      // Warstwa jest dodatkiem — jej błąd nie może zablokować reszty panelu.
      console.warn('IonScrape: warstwa nad stroną —', err);
    }
  };

  P.resetLayer = function resetLayer() {
    state.layer.edit = null;
    state.layer.pick = null;
    state.layer.status = null;
    state.layer.revealAll = false;
    if (els.lyEditor) els.lyEditor.style.display = 'none';
    if (els.lyRRepeat) els.lyRRepeat.style.display = 'none';
  };

  async function refreshStatus() {
    if (!state.domainApproved || !state.tab) {
      state.layer.status = null;
      return;
    }
    state.layer.status = await P.sendToTab({ type: MSG.LAYER_STATUS });
  }

  function isHttp() {
    return !!(state.tab && /^https?:\/\//i.test(state.tab.url || ''));
  }

  // ---------- Render ----------

  P.renderLayerCard = function renderLayerCard() {
    if (!els.layerCard) return;
    if (!isHttp() || !state.domainApproved) {
      els.layerCard.style.display = 'none';
      return;
    }
    els.layerCard.style.display = '';
    const d = data();
    if (!d) return;
    const ds = AN().domainSettings(d.settings, state.hostname);
    els.lyOverlay.checked = ds.overlayDomain;
    els.lyHide.checked = ds.hideDomain;
    els.lyGlobalNote.style.display = d.settings.overlay && d.settings.hide ? 'none' : '';
    const s = state.layer.status;
    if (!s || !s.ok || !Array.isArray(s.pageAnnotations)) els.lyStatus.textContent = t('lyStatusNoContent');
    else els.lyStatus.textContent = t('lyStatus', s.pageAnnotations.length, s.badges, s.hidden) + (s.throttled ? t('lyStatusThrottled') : '');
    els.btnLyReveal.textContent = state.layer.revealAll ? t('lyRevealOff') : t('lyRevealAll');
    renderPageList();
    renderRuleForm();
    renderRules();
    renderExportCols();
    P.renderLayerRecipeOptions();
  };

  P.renderLayerRecipeOptions = function renderLayerRecipeOptions() {
    if (!els.lySkipHidden) return;
    const l = state.recipe && state.recipe.layer;
    els.lySkipHidden.checked = !!(l && l.skipHidden);
  };

  function renderExportCols() {
    const d = data();
    if (!d || !els.lyExTags) return;
    els.lyExTags.checked = !!d.settings.exportColumns.tags;
    els.lyExNote.checked = !!d.settings.exportColumns.note;
    els.lyExRating.checked = !!d.settings.exportColumns.rating;
  }

  function li(text, actions) {
    const item = document.createElement('li');
    const span = document.createElement('span');
    span.className = 'ion-ly-desc';
    span.textContent = text;
    item.appendChild(span);
    for (const a of actions || []) item.appendChild(a);
    return item;
  }

  function button(label, cls, onClick, title) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `ion-btn secondary ion-ly-mini ${cls || ''}`;
    b.textContent = label;
    if (title) b.title = title;
    b.addEventListener('click', onClick);
    return b;
  }

  function annLabel(a) {
    const parts = [];
    if (a.tags.length) parts.push(a.tags.join(', '));
    if (a.rating) parts.push('★'.repeat(a.rating));
    if (a.note) parts.push(`📝 ${a.note.slice(0, 60)}${a.note.length > 60 ? '…' : ''}`);
    return `${t({ domain: 'lyScopeDomain', page: 'lyScopePage', entity: 'lyScopeEntity', element: 'lyScopeElement' }[a.scope])}: ${parts.join(' · ')}`;
  }

  function renderPageList() {
    const d = data();
    els.lyPageList.textContent = '';
    const list = d && state.tab ? AN().forPage(d.annotations, state.tab.url, opts()) : [];
    if (!list.length) {
      const e = document.createElement('li');
      e.className = 'ion-muted';
      e.textContent = t('lyPageListEmpty');
      els.lyPageList.appendChild(e);
      return;
    }
    for (const a of list) {
      const item = li(annLabel(a), [button(t('lyEdit'), '', () => openEditor([candidateFromAnnotation(a)]))]);
      item.dataset.id = a.id;
      item.style.borderLeftColor = a.color || (a.tags[0] ? AN().tagColor(d.tags, a.tags[0]) : AN().DEFAULT_COLOR);
      els.lyPageList.appendChild(item);
    }
  }

  function renderRuleForm() {
    const kind = els.lyRKind.value;
    els.lyRSelectorRow.style.display = kind === 'selector' ? '' : 'none';
    els.lyRItemRow.style.display = kind === 'selector' ? 'none' : '';
    els.lyRTextRow.style.display = kind === 'text' ? '' : 'none';
    els.lyRTagRow.style.display = kind === 'tag' ? '' : 'none';
    els.lyRPath.style.display = els.lyRScope.value === 'path' ? '' : 'none';
    const d = data();
    const cur = els.lyRTag.value;
    els.lyRTag.textContent = '';
    for (const tg of (d && d.tags) || []) {
      const o = document.createElement('option');
      o.value = tg.name;
      o.textContent = tg.name;
      els.lyRTag.appendChild(o);
    }
    if (cur) els.lyRTag.value = cur;
    els.btnLyRUseList.disabled = !(state.recipe && state.recipe.list && state.recipe.list.itemSelector && state.recipe.list.selectorType !== 'struct');
  }

  function hostRules() {
    const d = data();
    if (!d) return [];
    const h = AN().normalizeHost(state.hostname, opts());
    return d.rules.filter((r) => AN().normalizeHost(r.host, opts()) === h);
  }

  function renderRules() {
    els.lyRules.textContent = '';
    const rules = hostRules();
    if (!rules.length) {
      const e = document.createElement('li');
      e.className = 'ion-muted';
      e.textContent = t('lyRulesEmpty');
      els.lyRules.appendChild(e);
      return;
    }
    const s = state.layer.status;
    for (const r of rules) {
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = r.enabled;
      cb.className = 'ly-rule-enabled';
      cb.addEventListener('change', async () => {
        await AN().Store.setRuleEnabled(r.id, cb.checked);
        await P.refreshLayer({ refreshTab: true });
      });
      const count = s && s.byRule && s.byRule[r.id] !== undefined ? ` · ${t('lyRuleCount', s.byRule[r.id])}` : '';
      const err = s && s.ruleErrors && s.ruleErrors[r.id] ? ` ⚠️ ${s.ruleErrors[r.id]}` : '';
      const item = li(`${AN().describeRule(r)}${count}${err}`, [
        button(t('lyOptDelete'), 'danger ly-rule-del', async () => {
          await AN().Store.deleteRule(r.id);
          await P.refreshLayer({ refreshTab: true });
        }),
      ]);
      item.insertBefore(cb, item.firstChild);
      item.dataset.id = r.id;
      if (!r.enabled) item.classList.add('disabled');
      els.lyRules.appendChild(item);
    }
  }

  // ---------- Edytor adnotacji ----------

  function candidateFromAnnotation(a) {
    return { scope: a.scope, target: JSON.parse(JSON.stringify(a.target)), label: AN().describeTarget(a) };
  }

  function candidatesFromPick(p) {
    const out = [];
    if (p.link && AN().isHttpUrl(p.link)) out.push({ scope: 'entity', target: { url: p.link }, label: t('lyCandLink', p.link) });
    if (p.keyValue) out.push({ scope: 'entity', target: { host: p.host || state.hostname, value: p.keyValue, field: p.keyField || '', locator: p.locator || null }, label: t('lyCandValue', p.keyField || '', p.keyValue) });
    if (p.selector) out.push({ scope: 'element', target: { url: p.pageUrl || state.tab.url, selector: p.selector, selectorType: 'css', anchor: p.anchor || '' }, label: t('lyCandElement', `${p.selector}${p.anchor ? ` „${p.anchor.slice(0, 40)}”` : ''}`) });
    return out;
  }

  function existingFor(c) {
    const d = data();
    if (!d) return null;
    const key = AN().keyOf(c.scope, c.target, opts());
    return d.annotations.find((a) => a.key === key) || null;
  }

  function openEditor(candidates) {
    state.layer.edit = { candidates, index: 0, tags: [], existing: null };
    els.lyEdScope.textContent = '';
    candidates.forEach((c, i) => {
      const o = document.createElement('option');
      o.value = String(i);
      o.textContent = c.label;
      els.lyEdScope.appendChild(o);
    });
    els.lyEditor.style.display = '';
    els.lyEdStatus.textContent = '';
    selectCandidate(0);
  }

  function selectCandidate(i) {
    const ed = state.layer.edit;
    ed.index = i;
    const ex = existingFor(ed.candidates[i]);
    ed.existing = ex;
    ed.tags = ex ? ex.tags.slice() : [];
    els.lyEdExisting.style.display = ex ? '' : 'none';
    els.lyEdNote.value = ex ? ex.note : '';
    els.lyEdRating.value = String(ex ? ex.rating : 0);
    els.lyEdColorOn.checked = !!(ex && ex.color);
    els.lyEdColor.value = (ex && ex.color) || AN().DEFAULT_COLOR;
    els.btnLyEdDelete.disabled = !ex;
    renderEditorTags();
  }

  function renderEditorTags() {
    const ed = state.layer.edit;
    const d = data();
    els.lyEdTags.textContent = '';
    const names = [...(d ? d.tags.map((x) => x.name) : [])];
    for (const n of ed.tags) if (!names.some((x) => x.toLowerCase() === n.toLowerCase())) names.push(n);
    for (const n of names) {
      const lab = document.createElement('label');
      lab.className = 'ion-ly-tag';
      lab.style.borderColor = AN().tagColor(d ? d.tags : [], n);
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.value = n;
      cb.checked = ed.tags.some((x) => x.toLowerCase() === n.toLowerCase());
      cb.addEventListener('change', () => {
        if (cb.checked) ed.tags.push(n);
        else ed.tags = ed.tags.filter((x) => x.toLowerCase() !== n.toLowerCase());
      });
      const sp = document.createElement('span');
      sp.textContent = n;
      lab.append(cb, sp);
      els.lyEdTags.appendChild(lab);
    }
  }

  function closeEditor() {
    state.layer.edit = null;
    els.lyEditor.style.display = 'none';
  }

  P.onLayerSaveAnnotation = async function onLayerSaveAnnotation() {
    const ed = state.layer.edit;
    if (!ed) return null;
    const c = ed.candidates[ed.index];
    const raw = {
      id: ed.existing ? ed.existing.id : undefined,
      scope: c.scope,
      target: c.target,
      tags: ed.tags,
      note: els.lyEdNote.value,
      rating: parseInt(els.lyEdRating.value, 10) || 0,
      color: els.lyEdColorOn.checked ? els.lyEdColor.value : '',
      createdAt: ed.existing ? ed.existing.createdAt : undefined,
    };
    const res = await AN().Store.saveAnnotation(raw);
    if (!res.ok) {
      els.lyEdStatus.textContent = `⚠️ ${res.error}`;
      return res;
    }
    els.lyEdStatus.textContent = res.removed || !res.annotation ? t('lyEdRemoved') : t('lyEdSaved');
    await P.refreshLayer({ refreshTab: true });
    if (state.layer.edit) selectCandidate(ed.index);
    return res;
  };

  P.onLayerDeleteAnnotation = async function onLayerDeleteAnnotation() {
    const ed = state.layer.edit;
    if (!ed || !ed.existing) return;
    await AN().Store.deleteAnnotation(ed.existing.id);
    els.lyEdStatus.textContent = t('lyEdRemoved');
    await P.refreshLayer({ refreshTab: true });
    if (state.layer.edit) selectCandidate(ed.index);
  };

  // Pole klucza przepisu (dla encji „po wartości”): pierwsze pole klucza
  // diff/deduplikacji, które jest zwykłym polem z selektorem.
  function keyRecipe() {
    const r = state.recipe;
    if (!r || !r.list || !r.list.itemSelector || r.list.selectorType === 'struct') return null;
    const keys = [...((r.diff && r.diff.keyFields) || []), ...((r.dedupe && r.dedupe.keyFields) || [])];
    const f = (r.fields || []).find((x) => keys.includes(x.name) && x.kind !== 'computed' && x.selectorType !== 'struct');
    if (!f) return null;
    return { list: { itemSelector: P.listSelectorValue(), selectorType: r.list.selectorType || 'css' }, field: IonScrape.RecipeSchema.runField(f) };
  }

  async function pick() {
    const res = await P.sendToTab({ type: MSG.LAYER_PICK, keyRecipe: keyRecipe() });
    if (!res || res.cancelled) return { cancelled: true };
    return res;
  }

  P.onLayerPickAnnotate = async function onLayerPickAnnotate() {
    P.setPicking('layer', els.btnLyPick);
    let res;
    try {
      res = await pick();
    } finally {
      P.clearPicking(els.btnLyPick);
    }
    if (!res || res.cancelled || res.error) {
      els.lyStatus.textContent = res && res.error ? `⚠️ ${res.error}` : t('lyPickCancelled');
      return res;
    }
    state.layer.pick = res;
    const cands = candidatesFromPick(res);
    if (cands.length) openEditor(cands);
    return res;
  };

  P.onLayerPickHide = async function onLayerPickHide() {
    P.setPicking('layer', els.btnLyPickHide);
    let res;
    try {
      res = await pick();
    } finally {
      P.clearPicking(els.btnLyPickHide);
    }
    if (!res || res.cancelled || res.error) {
      els.lyRStatus.textContent = res && res.error ? `⚠️ ${res.error}` : t('lyPickCancelled');
      return res;
    }
    els.lyRKind.value = els.lyRKind.value === 'selector' ? 'selector' : els.lyRKind.value;
    els.lyRSelector.value = res.selector;
    els.lyRSelectorType.value = 'css';
    els.lyRRepeat.textContent = '';
    if (res.repeat && res.repeat.selector) {
      if (!els.lyRItem.value) els.lyRItem.value = res.repeat.selector;
      const only = document.createElement('button');
      only.type = 'button';
      only.className = 'ion-btn secondary ion-ly-mini';
      only.textContent = t('lyRuleOnlyThis');
      only.addEventListener('click', () => (els.lyRSelector.value = res.selector));
      const all = document.createElement('button');
      all.type = 'button';
      all.className = 'ion-btn secondary ion-ly-mini ly-r-use-repeat';
      all.textContent = t('lyRuleRepeat', res.repeat.count);
      all.title = res.repeat.selector;
      all.addEventListener('click', () => {
        els.lyRSelector.value = res.repeat.selector;
        els.lyRItem.value = res.repeat.selector;
      });
      els.lyRRepeat.append(only, all);
      els.lyRRepeat.style.display = '';
    } else els.lyRRepeat.style.display = 'none';
    renderRuleForm();
    return res;
  };

  // ---------- Reguły ukrywania ----------

  function ruleFromForm() {
    const kind = els.lyRKind.value;
    return {
      host: state.hostname,
      path: els.lyRScope.value === 'path' ? els.lyRPath.value.trim() : '',
      kind,
      selector: els.lyRSelector.value.trim(),
      selectorType: els.lyRSelectorType.value,
      itemSelector: els.lyRItem.value.trim(),
      itemSelectorType: state.recipe && state.recipe.list && state.recipe.list.selectorType === 'xpath' && els.lyRItem.value.trim() === P.listSelectorValue() ? 'xpath' : 'css',
      text: els.lyRText.value,
      isRegex: els.lyRRegex.checked,
      ignoreCase: els.lyRIcase.checked,
      tag: els.lyRTag.value,
      mode: els.lyRMode.value,
      label: els.lyRLabel.value,
      enabled: true,
    };
  }

  P.onLayerTestRule = async function onLayerTestRule() {
    const raw = ruleFromForm();
    const { errors } = AN().normalizeHideRule(raw);
    if (errors.length) {
      els.lyRStatus.textContent = `⚠️ ${errors.join(' ')}`;
      return { ok: false, errors };
    }
    const res = await P.sendToTab({ type: MSG.LAYER_TEST_RULE, rule: raw });
    els.lyRStatus.textContent = res && res.ok ? t('lyRuleTestResult', res.count) : `⚠️ ${((res && res.errors) || [t('lyStatusNoContent')]).join(' ')}`;
    return res;
  };

  P.onLayerAddRule = async function onLayerAddRule() {
    const res = await AN().Store.saveRule(ruleFromForm());
    if (!res.ok) {
      els.lyRStatus.textContent = `⚠️ ${res.error}`;
      return res;
    }
    els.lyRStatus.textContent = t('lyRuleAdded');
    els.lyRRepeat.style.display = 'none';
    await P.refreshLayer({ refreshTab: true });
    return res;
  };

  P.onLayerReveal = async function onLayerReveal() {
    state.layer.revealAll = !state.layer.revealAll;
    state.layer.status = await P.sendToTab({ type: MSG.LAYER_REVEAL, show: state.layer.revealAll });
    P.renderLayerCard();
  };

  // ---------- Eksport: kolumny adnotacji + klasyfikacja ----------

  // Wiersze do ZAPISU PLIKU: klasyfikacja regułami (shared/classify.js) i
  // — gdy włączone — kolumny Tagi/Notatka/Ocena. Zwraca KOPIE; wiersze
  // zadania (state.job.rows), historia, diff i deduplikacja ich nie widzą.
  // Nie jest wołane dla webhooka (tam tylko klasyfikacja, bez adnotacji).
  P.decorateExportRows = function decorateExportRows(rows) {
    let out = IonScrape.Classify ? IonScrape.Classify.applyRows(rows || [], state.recipe.classify).rows : rows || [];
    const d = data();
    if (d && AN()) {
      const ctx = { ...AN().contextFromRecipe(state.recipe, state.hostname), columns: d.settings.exportColumns, opts: d.opts };
      out = AN().attachColumns(out, d.annotations, ctx).rows;
    }
    return out;
  };

  async function saveExportCols() {
    const next = await AN().Store.saveSettings({ exportColumns: { tags: els.lyExTags.checked, note: els.lyExNote.checked, rating: els.lyExRating.checked } });
    if (state.layer.data) state.layer.data.settings = next;
  }

  // ---------- Zdarzenia ----------

  P.bindLayerEvents = function bindLayerEvents() {
    els.lyOverlay.addEventListener('change', async () => {
      await AN().Store.setDomain(state.hostname, { overlay: els.lyOverlay.checked });
      await P.refreshLayer({ refreshTab: true });
    });
    els.lyHide.addEventListener('change', async () => {
      await AN().Store.setDomain(state.hostname, { hide: els.lyHide.checked });
      await P.refreshLayer({ refreshTab: true });
    });
    els.btnLyDomain.addEventListener('click', () => openEditor([{ scope: 'domain', target: { host: state.hostname }, label: t('lyCandDomain', state.hostname) }]));
    els.btnLyPage.addEventListener('click', () => openEditor([{ scope: 'page', target: { url: state.tab.url }, label: t('lyCandPage', state.tab.url) }]));
    els.btnLyPick.addEventListener('click', P.onLayerPickAnnotate);
    els.lyEdScope.addEventListener('change', () => selectCandidate(parseInt(els.lyEdScope.value, 10) || 0));
    els.btnLyEdAddTag.addEventListener('click', () => {
      const ed = state.layer.edit;
      const n = AN().normalizeTagName(els.lyEdNewTag.value);
      if (!ed || !n) return;
      if (!ed.tags.some((x) => x.toLowerCase() === n.toLowerCase())) ed.tags.push(n);
      els.lyEdNewTag.value = '';
      renderEditorTags();
    });
    els.btnLyEdSave.addEventListener('click', P.onLayerSaveAnnotation);
    els.btnLyEdDelete.addEventListener('click', P.onLayerDeleteAnnotation);
    els.btnLyEdCancel.addEventListener('click', closeEditor);
    els.btnLyPickHide.addEventListener('click', P.onLayerPickHide);
    els.btnLyReveal.addEventListener('click', P.onLayerReveal);
    for (const el of [els.lyRKind, els.lyRScope]) el.addEventListener('change', renderRuleForm);
    els.btnLyRUseList.addEventListener('click', () => {
      if (state.recipe && state.recipe.list) els.lyRItem.value = P.listSelectorValue();
    });
    els.btnLyRTest.addEventListener('click', P.onLayerTestRule);
    els.btnLyRAdd.addEventListener('click', P.onLayerAddRule);
    els.lySkipHidden.addEventListener('change', () => {
      state.recipe.layer = { ...(state.recipe.layer || {}), skipHidden: els.lySkipHidden.checked };
      P.saveDraft();
    });
    for (const el of [els.lyExTags, els.lyExNote, els.lyExRating]) el.addEventListener('change', saveExportCols);
  };
})();
