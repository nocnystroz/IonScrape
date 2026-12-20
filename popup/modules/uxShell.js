/*
 * IonScrape — „powłoka” panelu (v0.1.45, UX): nawigacja i stan interfejsu
 * NAD istniejącymi kartami kroków. Nie zmienia logiki modułów ani przepisu —
 * czyta `state` i obserwuje DOM, a akcje wykonuje przez oryginalne przyciski.
 *
 *  - zakładki trybów pracy (Lista / Szybkie / Strona / Narzędzia) z obsługą
 *    klawiatury (strzałki, Home/End) i kropką „zmiany w ukrytej zakładce”,
 *  - zwijane karty (przycisk w nagłówku, aria-expanded) ze znacznikiem stanu
 *    kroku („✓ 3 pola”, „wyłączone”) liczonym z `state.recipe`,
 *  - widok prosty / pełny (prosty chowa elementy z atrybutem data-ion-adv)
 *    + ostrzeżenie, gdy przepis używa ukrytej funkcji,
 *  - ekran „Zacznij tutaj”, stany puste (brak zgody na domenę),
 *  - przypięty pasek akcji (Uruchom / Zatrzymaj / CSV / Pokaż wyniki),
 *  - powiadomienia (toasty) z akcją „Cofnij” — P.toast(),
 *  - ton statusów (✅/⚠️/❌ → data-tone) — kolor zawsze z ikoną i tekstem.
 *
 * Stan UI (nie przepisu!) w chrome.storage.local pod osobnym kluczem
 * UI_KEY z wersją: widok, zwinięte karty (globalnie) i ostatnia zakładka
 * per karta przeglądarki (ograniczone do TAB_MEMORY ostatnich kart).
 */
(function () {
  const P = window.IonPopup;
  const { state, els } = P;
  // Referencje łapane przy ładowaniu: opóźnione odświeżenie może przyjść,
  // gdy strona jest już zamykana (albo w testach — po sprzątnięciu globali).
  const IS = window.IonScrape;
  const doc = window.document;
  const t = (k, ...a) => IS.t(k, ...a);
  const N = (base, n) => IS.plural(base, n);

  const UI_KEY = 'ionscrape_ui_v1';
  const UI_VERSION = 1;
  const TABS = ['list', 'quick', 'page', 'tools'];
  const TAB_MEMORY = 40;
  const REFRESH_MS = 60;

  const ui = { v: UI_VERSION, mode: null, tabs: {}, collapsed: {} };
  let root = null;
  let activeTab = 'list';
  let lastTabId = null;
  let refreshTimer = null;
  let persistTimer = null;
  let runCardVisible = true;
  // Przy starcie i po zmianie karty moduły wypełniają statusy hurtem — to nie
  // są „nowe zdarzenia”, więc przez chwilę nie stawiamy kropek przy zakładkach.
  let quietUntil = 0;
  const QUIET_MS = 1500;
  const S = {}; // elementy powłoki

  P.UI_STATE_KEY = UI_KEY;
  P.uiState = ui;

  // ---------- Zapis stanu UI ----------

  function loadUi() {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get([UI_KEY], (res) => {
          void (chrome.runtime && chrome.runtime.lastError);
          const v = res && res[UI_KEY];
          if (v && v.v === UI_VERSION) {
            ui.mode = v.mode === 'simple' || v.mode === 'full' ? v.mode : null;
            ui.tabs = v.tabs && typeof v.tabs === 'object' ? v.tabs : {};
            ui.collapsed = v.collapsed && typeof v.collapsed === 'object' ? v.collapsed : {};
          }
          resolve();
        });
      } catch {
        resolve();
      }
    });
  }

  function persist() {
    clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
      const ids = Object.keys(ui.tabs);
      if (ids.length > TAB_MEMORY) for (const id of ids.slice(0, ids.length - TAB_MEMORY)) delete ui.tabs[id];
      try {
        chrome.storage.local.set({ [UI_KEY]: { v: UI_VERSION, mode: ui.mode, tabs: ui.tabs, collapsed: ui.collapsed } }, () => {
          void (chrome.runtime && chrome.runtime.lastError);
        });
      } catch {
        /* panel zamknięty */
      }
    }, 150);
  }

  // ---------- Zakładki ----------

  function tabButtons() {
    return TABS.map((n) => S.tabs.querySelector(`[data-tab="${n}"]`)).filter(Boolean);
  }

  function tabAvailable(name) {
    return !(name === 'tools' && ui.mode === 'simple');
  }

  P.activateTab = function activateTab(name, { focus = false, remember = true } = {}) {
    if (!TABS.includes(name)) name = 'list';
    if (!tabAvailable(name)) setMode('full');
    activeTab = name;
    for (const btn of tabButtons()) {
      const on = btn.dataset.tab === name;
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
      btn.tabIndex = on ? 0 : -1;
      btn.classList.toggle('active', on);
      if (on) {
        const dot = btn.querySelector('.ion-tab-dot');
        if (dot) dot.hidden = true;
        if (focus) btn.focus();
      }
    }
    for (const n of TABS) {
      const panel = root.querySelector(`#ion-panel-${n}`);
      if (panel) panel.hidden = n !== name;
    }
    if (remember && state.tab) {
      delete ui.tabs[state.tab.id];
      ui.tabs[state.tab.id] = name;
      persist();
    }
    scheduleRefresh();
  };

  P.getActiveTab = () => activeTab;

  function onTabKey(e) {
    const btns = tabButtons().filter((b) => b.offsetParent !== null || !b.closest('[hidden]'));
    const visible = btns.filter((b) => tabAvailable(b.dataset.tab));
    const i = visible.findIndex((b) => b.dataset.tab === activeTab);
    let next = null;
    if (e.key === 'ArrowRight') next = visible[(i + 1) % visible.length];
    else if (e.key === 'ArrowLeft') next = visible[(i - 1 + visible.length) % visible.length];
    else if (e.key === 'Home') next = visible[0];
    else if (e.key === 'End') next = visible[visible.length - 1];
    if (!next) return;
    e.preventDefault();
    P.activateTab(next.dataset.tab, { focus: true });
  }

  function markTabUpdated(name) {
    if (!name || name === activeTab) return;
    const btn = S.tabs.querySelector(`[data-tab="${name}"]`);
    const dot = btn && btn.querySelector('.ion-tab-dot');
    if (dot && dot.hidden) {
      dot.hidden = false;
      dot.title = t('ppTabUpdated');
    }
  }

  // ---------- Widok prosty / pełny ----------

  function setMode(mode, { remember = true } = {}) {
    ui.mode = mode === 'simple' ? 'simple' : 'full';
    doc.body.classList.toggle('ion-simple', ui.mode === 'simple');
    if (S.modeSimple) S.modeSimple.checked = ui.mode === 'simple';
    if (S.modeFull) S.modeFull.checked = ui.mode === 'full';
    if (ui.mode === 'simple' && activeTab === 'tools') P.activateTab('list');
    if (remember) persist();
    scheduleRefresh();
  }
  P.setUiMode = setMode;

  // Funkcje przepisu, których elementy sterujące widok prosty chowa.
  P.advancedFeaturesInUse = function advancedFeaturesInUse(recipe = state.recipe) {
    const out = [];
    if (!recipe) return out;
    const a = recipe.automation;
    if (a && (a.enabled || (a.steps && a.steps.length))) out.push(t('ppFeatAutomation'));
    if (recipe.webhook && recipe.webhook.enabled) out.push(t('ppFeatWebhook'));
    if (recipe.classify && recipe.classify.enabled) out.push(t('ppFeatClassify'));
    if ((recipe.fields || []).some((f) => f.kind === 'computed')) out.push(t('ppFeatComputed'));
    if (recipe.schedule && recipe.schedule.enabled) out.push(t('ppFeatSchedule'));
    return out;
  };

  // ---------- Zwijane karty ze znacznikiem stanu ----------

  function enhanceCards() {
    for (const card of root.querySelectorAll('.ion-tabpanel > .ion-card')) {
      const header = [...card.children].find((c) => c.classList.contains('ion-card-header'));
      if (!header || header.dataset.enhanced) continue;
      header.dataset.enhanced = '1';
      const body = doc.createElement('div');
      body.className = 'ion-card-body';
      body.id = `${card.id}-body`;
      while (header.nextSibling) body.appendChild(header.nextSibling);
      card.appendChild(body);

      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'ion-card-toggle';
      btn.setAttribute('aria-controls', body.id);
      btn.setAttribute('aria-expanded', 'true');
      const title = header.querySelector('strong');
      if (title) btn.appendChild(title);
      const chip = doc.createElement('span');
      chip.className = 'ion-chip';
      chip.hidden = true;
      btn.appendChild(chip);
      const chev = doc.createElement('span');
      chev.className = 'ion-chevron';
      chev.setAttribute('aria-hidden', 'true');
      btn.appendChild(chev);
      header.appendChild(btn);
      btn.addEventListener('click', () => setCollapsed(card, btn.getAttribute('aria-expanded') === 'true'));
      if (ui.collapsed[card.id]) setCollapsed(card, true, { remember: false });
    }
  }

  function setCollapsed(card, collapsed, { remember = true } = {}) {
    const btn = card.querySelector('.ion-card-toggle');
    const body = card.querySelector(':scope > .ion-card-body') || card.querySelector('.ion-card-body');
    if (!btn || !body) return;
    btn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    body.hidden = collapsed;
    card.classList.toggle('ion-collapsed', collapsed);
    if (remember) {
      if (collapsed) ui.collapsed[card.id] = true;
      else delete ui.collapsed[card.id];
      persist();
    }
  }
  P.setCardCollapsed = (id, collapsed) => {
    const card = root && root.querySelector(`#${id}`);
    if (card) setCollapsed(card, collapsed);
  };

  function setChip(cardId, text, tone) {
    const card = root.querySelector(`#${cardId}`);
    const chip = card && card.querySelector('.ion-card-toggle .ion-chip');
    if (!chip) return;
    if ((card.dataset.state || '') !== (text ? tone : '')) {
      if (text) card.dataset.state = tone;
      else delete card.dataset.state;
    }
    if (!text) {
      if (!chip.hidden) chip.hidden = true;
      return;
    }
    if (chip.hidden) chip.hidden = false;
    if (chip.textContent !== text) chip.textContent = text;
    if (chip.dataset.tone !== tone) chip.dataset.tone = tone;
  }

  function jobFinished(job) {
    return !!(job && (job.finished || (P.Tasks && P.Tasks.FINAL && P.Tasks.FINAL.includes(job.status))));
  }

  function refreshChips() {
    const r = state.recipe || {};
    const l = r.list;
    if (l) setChip('list-card', `✓ ${typeof l.matchCount === 'number' ? N('cntItem', l.matchCount) : ''}`.trim(), 'done');
    else setChip('list-card', t('ppChipNone'), 'todo');
    const nf = (r.fields || []).length;
    setChip('fields-card', nf ? `✓ ${N('cntField', nf)}` : t('ppChipNoFields'), nf ? 'done' : 'todo');
    setChip('pagination-card', r.pagination && r.pagination.enabled ? t('ppChipOn') : t('ppChipOff'), r.pagination && r.pagination.enabled ? 'done' : 'off');
    setChip('detail-card', r.detail && r.detail.enabled ? t('ppChipOn') : t('ppChipOff'), r.detail && r.detail.enabled ? 'done' : 'off');
    const job = state.job;
    if (job && !jobFinished(job)) setChip('run-card', t('ppChipRunning'), 'busy');
    else if (job) setChip('run-card', `✓ ${N('cntRow', job.rowCount || (job.rows ? job.rows.length : 0))}`, 'done');
    else setChip('run-card', t('ppChipNotRun'), 'off');
    const a = r.automation;
    setChip('auto-card', a && a.enabled ? t('ppChipActive') : '', 'done');
  }

  // ---------- Stany: start, puste panele, ostrzeżenie o funkcjach ----------

  function setHidden(el, hidden) {
    if (el && el.hidden !== hidden) el.hidden = hidden;
  }

  function visibleCards(panel) {
    const simple = ui.mode === 'simple';
    return [...panel.children].filter(
      (c) => c.classList.contains('ion-card') && c.style.display !== 'none' && !(simple && c.hasAttribute('data-ion-adv'))
    );
  }

  function refreshStates() {
    const approved = !!state.domainApproved;
    doc.body.classList.toggle('ion-no-access', !approved);
    // Brak strony docelowej (strona wewnętrzna, brak dostępu do adresu karty)
    // — zakładki i widok nie mają czego pokazać; wyjaśnia to baner u góry.
    doc.body.classList.toggle('ion-no-target', !state.origin);
    const noList = !state.recipe || !state.recipe.list;
    setHidden(S.start, !(approved && noList));
    setHidden(S.startLinks, !(approved && noList));
    if (els.btnAutoDetect) els.btnAutoDetect.classList.toggle('secondary', !noList);
    if (els.listCard) els.listCard.classList.toggle('ion-no-list', approved && noList);

    for (const n of TABS) {
      const panel = root.querySelector(`#ion-panel-${n}`);
      if (!panel) continue;
      const empty = panel.querySelector('[data-ion-empty]');
      setHidden(empty, !(state.origin && !approved && visibleCards(panel).length === 0));
    }

    const feats = ui.mode === 'simple' ? P.advancedFeaturesInUse() : [];
    setHidden(S.advNote, !feats.length);
    if (feats.length) {
      const text = t('ppAdvancedInUse', feats.join(', '));
      if (S.advNoteText.textContent !== text) S.advNoteText.textContent = text;
    }
  }

  // Ton statusu z pierwszego znaku (✅/⚠️/❌) — zawsze obok ikony i tekstu.
  function refreshTones() {
    for (const el of root.querySelectorAll('[role="status"], [role="alert"]')) {
      if (el === S.toasts) continue;
      const s = (el.textContent || '').trim();
      const tone = !s ? '' : /^(❌|⛔)/.test(s) ? 'error' : /^⚠/.test(s) ? 'warn' : /^(✅|💾)/.test(s) ? 'ok' : '';
      if ((el.dataset.tone || '') !== tone) {
        if (tone) el.dataset.tone = tone;
        else delete el.dataset.tone;
      }
    }
  }

  // ---------- Przypięty pasek akcji ----------

  function shownByStyle(el) {
    return !!el && el.style.display !== 'none';
  }

  function refreshActionBar() {
    if (!S.bar) return;
    const runShown = els.runCard && shownByStyle(els.runCard) && activeTab === 'list';
    const show = !!(runShown && !runCardVisible);
    setHidden(S.bar, !show);
    if (!show) return;
    setHidden(S.barRun, !(shownByStyle(els.btnRun) && !els.btnRun.disabled));
    setHidden(S.barStop, !shownByStyle(els.btnStop));
    setHidden(S.barExport, !shownByStyle(els.exportRow));
    const chip = root.querySelector('#run-card .ion-chip');
    const text = chip && !chip.hidden ? chip.textContent : '';
    if (S.barStatus.textContent !== text) S.barStatus.textContent = text;
  }

  function watchRunCard() {
    if (typeof IntersectionObserver !== 'function' || !els.runCard) return;
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) runCardVisible = e.isIntersecting;
      refreshActionBar();
    });
    io.observe(els.runCard);
  }

  // ---------- Powiadomienia ----------

  // P.toast('tekst', { tone: 'ok'|'info'|'warn'|'error', actionLabel, onAction, timeout })
  P.toast = function toast(message, { tone = 'ok', actionLabel = '', onAction = null, timeout = 7000 } = {}) {
    if (!S.toasts) return null;
    const node = doc.createElement('div');
    node.className = 'ion-toast';
    node.dataset.tone = tone;
    if (tone === 'error') node.setAttribute('role', 'alert');
    const icon = doc.createElement('span');
    icon.className = 'ion-toast-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = { ok: '✓', info: 'ℹ', warn: '!', error: '✕' }[tone] || 'ℹ';
    const text = doc.createElement('span');
    text.className = 'ion-toast-text';
    text.textContent = message;
    node.append(icon, text);
    let timer = null;
    const close = () => {
      clearTimeout(timer);
      node.remove();
    };
    if (actionLabel && onAction) {
      const act = doc.createElement('button');
      act.type = 'button';
      act.className = 'ion-toast-action';
      act.textContent = actionLabel;
      act.addEventListener('click', async () => {
        close();
        await onAction();
      });
      node.appendChild(act);
    }
    const x = doc.createElement('button');
    x.type = 'button';
    x.className = 'ion-toast-close';
    x.setAttribute('aria-label', t('ppToastClose'));
    x.textContent = '×';
    x.addEventListener('click', close);
    node.appendChild(x);
    S.toasts.appendChild(node);
    // Nie znikaj spod kursora/fokusu — inaczej „Cofnij” ucieka spod ręki.
    const arm = () => {
      clearTimeout(timer);
      if (timeout > 0) timer = setTimeout(close, timeout);
    };
    node.addEventListener('mouseenter', () => clearTimeout(timer));
    node.addEventListener('focusin', () => clearTimeout(timer));
    node.addEventListener('mouseleave', arm);
    node.addEventListener('focusout', arm);
    arm();
    while (S.toasts.children.length > 3) S.toasts.firstElementChild.remove();
    return { node, close };
  };

  // „Zacznij od nowa” z możliwością cofnięcia (przywraca konfigurację; wyniki
  // trzeba zebrać ponownie — zadanie w tle i tak jest już zakończone/odpięte).
  P.onResetWithUndo = async function onResetWithUndo() {
    const r = state.recipe;
    const meaningful = r && (r.list || (r.fields && r.fields.length) || r.source === 'table' || r.source === 'endpoint');
    const snapshot = meaningful ? JSON.parse(JSON.stringify(r)) : null;
    await P.resetWorkspace({ clearStoredDraft: true });
    if (!snapshot) return;
    P.toast(t('ppResetDone'), {
      tone: 'info',
      actionLabel: t('ppToastUndo'),
      onAction: async () => {
        state.recipe = P.normalizeRecipe(snapshot);
        P.saveDraft();
        P.renderAll();
        if (P.schedulePreview) P.schedulePreview();
        if (P.refreshListHighlight) P.refreshListHighlight();
        P.toast(t('ppResetUndone'), { tone: 'ok', timeout: 4000 });
      },
    });
  };

  // ---------- Odświeżanie (obserwator DOM, z opóźnieniem) ----------

  function scheduleRefresh() {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(refreshNow, REFRESH_MS);
  }

  function refreshNow() {
    if (!root || !root.isConnected) return;
    if (state.tab && state.tab.id !== lastTabId) {
      lastTabId = state.tab.id;
      quietUntil = Date.now() + QUIET_MS;
      const remembered = ui.tabs[state.tab.id];
      if (remembered && remembered !== activeTab && tabAvailable(remembered)) P.activateTab(remembered, { remember: false });
    }
    refreshChips();
    refreshStates();
    refreshTones();
    refreshActionBar();
  }
  P.refreshShell = refreshNow;

  function observe() {
    const mo = new MutationObserver((records) => {
      for (const rec of records) {
        const target = rec.target.nodeType === 1 ? rec.target : rec.target.parentElement;
        if (!target) continue;
        // Karta „Wiele URL-i” otwierana z innej zakładki (np. ⚡ Szybkie → partia).
        if (rec.type === 'attributes' && target === els.batchCard && rec.oldValue && /display:\s*none/.test(rec.oldValue) && target.style.display !== 'none') {
          if (activeTab !== 'list') P.activateTab('list');
        }
        // Wyniki auto-wykrywania: przy obsłudze klawiaturą fokus przechodzi
        // na pierwszego kandydata (Enter wybiera, Tab przechodzi dalej).
        if (rec.type === 'childList' && target === els.autoDetectResults && doc.activeElement === els.btnAutoDetect) {
          const first = target.querySelector('button, [tabindex]');
          if (first && typeof first.focus === 'function') first.focus();
        }
        // Kandydat wybrany (lista wyników zniknęła razem z fokusem) → fokus
        // na następny krok: „Dodaj pole”.
        if (rec.type === 'childList' && target === els.autoDetectResults && !target.children.length && rec.removedNodes.length) {
          const lost = !doc.activeElement || doc.activeElement === doc.body;
          if (lost && els.btnPickField && els.fieldsCard && els.fieldsCard.style.display !== 'none') els.btnPickField.focus();
        }
        // Nowy komunikat w niewidocznej zakładce → kropka przy jej nazwie.
        const status = target.closest && target.closest('[role="status"], [role="alert"]');
        if (status && status !== S.toasts && rec.type !== 'attributes' && Date.now() > quietUntil) {
          const panel = status.closest('.ion-tabpanel');
          if (panel && panel.hidden && (status.textContent || '').trim()) markTabUpdated(panel.id.replace('ion-panel-', ''));
        }
      }
      scheduleRefresh();
    });
    mo.observe(root, { subtree: true, childList: true, characterData: true, attributes: true, attributeOldValue: true, attributeFilter: ['style', 'disabled'] });
  }

  // Akcje, które prowadzą do karty w innej zakładce.
  function wrapCrossTabActions() {
    const wrap = (name, tab) => {
      const orig = P[name];
      if (typeof orig !== 'function' || orig.__ionShell) return;
      const wrapped = function (...args) {
        P.activateTab(tab);
        return orig.apply(this, args);
      };
      wrapped.__ionShell = true;
      P[name] = wrapped;
    };
    wrap('onBatchOpen', 'list');
    wrap('openStructPicker', 'tools');
    wrap('handleCaptureAction', 'page');
  }

  // ---------- Montaż ----------

  P.mountShell = async function mountShell(mainSlot) {
    root = mainSlot;
    quietUntil = Date.now() + QUIET_MS;
    await loadUi();
    Object.assign(S, {
      tabs: root.querySelector('#ion-tabs'),
      start: root.querySelector('#ion-start'),
      startLinks: root.querySelector('#ion-start-links'),
      advNote: root.querySelector('#ion-adv-note'),
      advNoteText: root.querySelector('#ion-adv-note-text'),
      modeSimple: root.querySelector('#ion-mode-simple'),
      modeFull: root.querySelector('#ion-mode-full'),
      bar: root.querySelector('#ion-actionbar'),
      barStatus: root.querySelector('#ion-actionbar-status'),
      barRun: root.querySelector('#btn-bar-run'),
      barStop: root.querySelector('#btn-bar-stop'),
      barExport: root.querySelector('#btn-bar-export'),
      barResults: root.querySelector('#btn-bar-results'),
      toasts: root.querySelector('#ion-toasts'),
    });
    if (!S.tabs) return;

    enhanceCards();
    // Przełącznik widoku w nagłówku panelu (oszczędza wiersz w wąskim panelu).
    const modeSwitch = root.querySelector('#ion-mode-switch');
    const header = doc.querySelector('.ion-header');
    if (modeSwitch && header) {
      header.insertBefore(modeSwitch, header.querySelector('.ion-fullscreen-btn'));
      modeSwitch.classList.add('ion-mode-in-header');
    }

    for (const btn of tabButtons()) btn.addEventListener('click', () => P.activateTab(btn.dataset.tab));
    S.tabs.addEventListener('keydown', onTabKey);
    for (const b of root.querySelectorAll('[data-ion-goto]')) b.addEventListener('click', () => P.activateTab(b.dataset.ionGoto, { focus: true }));

    S.modeSimple.addEventListener('change', () => S.modeSimple.checked && setMode('simple'));
    S.modeFull.addEventListener('change', () => S.modeFull.checked && setMode('full'));
    root.querySelector('#btn-ion-adv-show').addEventListener('click', () => setMode('full'));

    S.barRun.addEventListener('click', () => els.btnRun && els.btnRun.click());
    S.barStop.addEventListener('click', () => els.btnStop && els.btnStop.click());
    S.barExport.addEventListener('click', () => els.btnExportCsv && els.btnExportCsv.click());
    S.barResults.addEventListener('click', () => {
      setCollapsed(els.runCard, false);
      if (els.runCard.scrollIntoView) els.runCard.scrollIntoView({ block: 'start' });
      const toggle = els.runCard.querySelector('.ion-card-toggle');
      if (toggle) toggle.focus();
    });

    // Domyślny widok: nowy użytkownik (bez zapisanych przepisów) — prosty;
    // ktoś, kto już ma przepisy — pełny (nie chowamy mu znanych funkcji).
    if (!ui.mode) {
      let hasRecipes = false;
      try {
        const all = await P.Storage.getAllRecipes();
        hasRecipes = Object.values(all || {}).some((list) => Array.isArray(list) && list.length);
      } catch {
        /* brak storage — zostaje prosty */
      }
      setMode(hasRecipes ? 'full' : 'simple');
    } else setMode(ui.mode, { remember: false });

    P.activateTab('list', { remember: false });
    wrapCrossTabActions();
    observe();
    watchRunCard();
    refreshNow();
  };
})();
