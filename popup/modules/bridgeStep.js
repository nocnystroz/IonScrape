/*
 * IonScrape — „Eksport mostkowy” w panelu (v0.1.41):
 *  (1) „🧩 Eksportuj jako skrypt…” — szkielet skryptu z przepisu
 *      (shared/codegen/*): podgląd w <pre> (textContent — nic nie jest
 *      interpretowane jako HTML), pobranie pliku (download.js), schowek;
 *  (2) „🪝 Webhook” w kroku 5 — konfiguracja per przepis, zgoda Chrome na
 *      JEDEN origin (wyłącznie z gestu: chrome.permissions.request jest
 *      pierwszym wywołaniem asynchronicznym w handlerze kliknięcia), ręczna
 *      wysyłka z podglądem „co zostanie wysłane”, testowy ping, przełącznik
 *      wysyłki automatycznej z ostrzeżeniem.
 *
 * Wartość własnego nagłówka: pole typu password, zapis do osobnego klucza
 * storage (shared/webhook.js → setSecret), nigdy do przepisu/szkicu,
 * nigdy wyświetlana z powrotem (tylko znacznik „zapisana”).
 */
(function () {
  const P = window.IonPopup;
  const { state, els } = P;
  const t = (k, ...a) => IonScrape.t(k, ...a);
  const W = () => IonScrape.Webhook;
  const CG = () => IonScrape.Codegen;

  function version() {
    try {
      return chrome.runtime.getManifest().version || '';
    } catch {
      return '';
    }
  }

  // ======================= Eksport jako skrypt =======================

  state.cg = { recipe: null, result: null, label: '' };

  // Źródło: przepis wybrany w pasku przepisów, a bez wyboru — bieżąca konfiguracja.
  function sourceRecipe() {
    const sel = document.getElementById('recipe-select');
    const id = sel && sel.value;
    const saved = id ? (state.recipes || []).find((r) => r.id === id) : null;
    if (saved) return { recipe: saved, label: t('cgSourceSelected', saved.name || t('ppUnnamed')) };
    const cur = state.recipe ? JSON.parse(JSON.stringify(state.recipe)) : null;
    if (cur && !cur.startUrl && state.tab && state.tab.url) cur.startUrl = state.tab.url;
    return { recipe: cur, label: t('cgSourceCurrent') };
  }

  P.openScriptExport = function openScriptExport() {
    const src = sourceRecipe();
    state.cg = { recipe: src.recipe, result: null, label: src.label };
    els.cgBox.style.display = '';
    els.cgSource.textContent = src.label;
    els.cgTarget.textContent = '';
    const targets = src.recipe ? CG().availableTargets(src.recipe) : [];
    for (const id of targets) {
      const o = document.createElement('option');
      o.value = id;
      o.textContent = CG().TARGETS[id].label;
      els.cgTarget.appendChild(o);
    }
    els.cgPreview.style.display = 'none';
    els.cgPreview.textContent = '';
    els.cgNotes.textContent = '';
    els.btnCgDownload.disabled = true;
    els.btnCgCopy.disabled = true;
    els.cgStatus.textContent = IonScrape.RecipeSchema.isRunnable(src.recipe) ? '' : t('cgNoRecipe');
    return targets;
  };

  P.onCgGenerate = function onCgGenerate() {
    const recipe = state.cg.recipe;
    if (!recipe || !IonScrape.RecipeSchema.isRunnable(recipe)) {
      els.cgStatus.textContent = t('cgNoRecipe');
      return null;
    }
    const target = els.cgTarget.value;
    const res = CG().generate(recipe, target, { version: version(), hostname: state.hostname || '' });
    state.cg.result = res.ok ? res : null;
    if (!res.ok) {
      els.cgStatus.textContent = t('cgError', res.error);
      return res;
    }
    // Podgląd: WYŁĄCZNIE textContent (kod może zawierać „<script>” z danych przepisu).
    els.cgPreview.textContent = res.code;
    els.cgPreview.style.display = '';
    els.cgNotes.textContent = '';
    const addList = (title, items) => {
      if (!items.length) return;
      const h = document.createElement('div');
      h.textContent = title;
      const ul = document.createElement('ul');
      for (const it of items) {
        const li = document.createElement('li');
        li.textContent = it;
        ul.appendChild(li);
      }
      els.cgNotes.append(h, ul);
    };
    addList(t('cgNotes'), res.notes || []);
    addList(t('cgUnsupported'), res.unsupported || []);
    if (target === 'runner-json') addList(t('cgNotes'), [t('cgRunnerDoc')]);
    els.btnCgDownload.disabled = false;
    els.btnCgCopy.disabled = false;
    els.cgStatus.textContent = t('cgGenerated', res.filename, IonScrape.plural('cntChar', res.code.length));
    return res;
  };

  P.onCgDownload = function onCgDownload() {
    const res = state.cg.result;
    if (!res) return null;
    const blob = new Blob([res.code], { type: `${res.mime};charset=utf-8` });
    IonScrape.Export.downloadBlob(blob, res.filename);
    els.cgStatus.textContent = t('cgDownloaded', res.filename);
    return res.filename;
  };

  P.onCgCopy = async function onCgCopy() {
    const res = state.cg.result;
    if (!res) return false;
    const ok = await P.copyTextToClipboard(res.code);
    els.cgStatus.textContent = t(ok ? 'cgCopied' : 'cgCopyFailed');
    return ok;
  };

  // ============================ Webhook ============================

  function cfg() {
    return W().normalizeConfig(state.recipe && state.recipe.webhook);
  }

  function readForm() {
    return {
      enabled: els.whEnabled.checked,
      url: els.whUrl.value.trim(),
      headerName: els.whHeaderName.value.trim(),
      headerValue: els.whHeaderValue.value,
      mode: els.whAuto.checked ? 'auto' : 'manual',
      batchSize: els.whBatchSize.value,
    };
  }

  // Wiersze do webhooka: klasyfikacja regułami (kopie, v0.1.43) — NIGDY
  // kolumny adnotacji (Tagi/Notatka/Ocena są wyłącznie lokalne).
  function jobRows() {
    const rows = (state.job && state.job.rows) || [];
    return IonScrape.Classify ? IonScrape.Classify.applyRows(rows, state.recipe.classify).rows : rows;
  }

  function renderPreview() {
    const c = cfg();
    const rows = jobRows();
    if (!c.url) {
      els.whPreview.textContent = '';
    } else if (!rows.length) {
      els.whPreview.textContent = t('whPreviewNone');
    } else {
      const d = W().describe(c, rows);
      els.whPreview.textContent = d.error ? t('whInvalid', d.error) : t('whPreview', IonScrape.plural('cntRow', d.rows), IonScrape.plural('cntColumn', d.columns), IonScrape.plural('cntBatch', d.batches), d.address, d.headerName ? t('whPreviewHeader', d.headerName) : '');
    }
    els.btnWhSend.disabled = !(c.enabled && c.url && rows.length);
    els.btnWhPing.disabled = !c.url;
  }

  P.renderWebhookForm = async function renderWebhookForm() {
    if (!els.whDetails || !state.recipe) return;
    const c = cfg();
    els.whEnabled.checked = c.enabled;
    els.whUrl.value = c.url;
    els.whHeaderName.value = c.headerName;
    els.whHeaderValue.value = '';
    els.whBatchSize.value = String(c.batchSize);
    els.whAuto.checked = c.mode === 'auto';
    els.whImported.style.display = state.recipe.importedAt && !c.url ? '' : 'none';
    renderPreview();
    const saved = c.headerName && c.url ? await W().hasSecret(state.recipe.id, c.url) : false;
    els.whHeaderSaved.style.display = saved ? '' : 'none';
  };

  // Zapis w przepisie z pamięci przepisów (jeśli przepis jest już zapisany).
  async function persistToStoredRecipe() {
    const stored = (state.recipes || []).find((r) => r.id === state.recipe.id);
    if (!stored || !state.hostname) return false;
    const all = await IonScrape.Storage.getAllRecipes();
    const list = all[state.hostname] || [];
    const idx = list.findIndex((r) => r.id === state.recipe.id);
    if (idx < 0) return false;
    list[idx].webhook = JSON.parse(JSON.stringify(state.recipe.webhook));
    list[idx].updatedAt = Date.now();
    await IonScrape.Storage.set(IonScrape.Storage.KEYS.RECIPES, all);
    stored.webhook = JSON.parse(JSON.stringify(state.recipe.webhook));
    return true;
  }

  function setStatus(text) {
    els.whStatus.textContent = text;
  }

  P.onWebhookSave = async function onWebhookSave() {
    const f = readForm();
    // Walidacja SYNCHRONICZNIE — prośba o zgodę musi być pierwszym await (gest użytkownika).
    const v = W().validateUrl(f.url);
    if (!v.ok) return setStatus(t('whInvalid', v.error)), false;
    const hnErr = W().validateHeaderName(f.headerName);
    if (hnErr) return setStatus(t('whInvalid', hnErr)), false;
    const hvErr = W().validateHeaderValue(f.headerValue);
    if (hvErr) return setStatus(t('whInvalid', hvErr)), false;
    let granted = true;
    if (f.enabled) granted = await P.Permissions.request([v.origin]);
    state.recipe.webhook = W().normalizeConfig({ ...f, url: v.url, configuredAt: Date.now() });
    if (!f.headerName) await W().removeSecret(state.recipe.id);
    else if (f.headerValue) await W().setSecret(state.recipe.id, v.url, f.headerValue);
    els.whHeaderValue.value = '';
    P.saveDraft();
    const stored = await persistToStoredRecipe();
    if (stored) P.sendToBackground({ type: P.MSG.SCHEDULES_CHANGED });
    await P.renderWebhookForm();
    setStatus(granted ? t('whSaved', stored ? t('whSavedStored') : state.recipe.webhook.mode === 'auto' ? t('whSavedDraft') : '') : t('whNoPermission'));
    return granted;
  };

  function runMeta() {
    const job = state.job || {};
    return {
      recipeId: state.recipe.id,
      recipeName: state.recipe.name || '',
      hostname: state.hostname || '',
      url: (state.tab && state.tab.url) || state.recipe.startUrl || '',
      status: job.status || 'done',
      source: 'manual',
      finishedAt: Date.now(),
    };
  }

  async function doSend(trigger) {
    const c = cfg();
    const v = W().validateUrl(c.url);
    if (!v.ok) return setStatus(t('whInvalid', v.error)), null;
    // Zgoda na ten jeden origin — PIERWSZE wywołanie asynchroniczne (gest kliknięcia).
    const granted = await P.Permissions.request([v.origin]);
    if (!granted) return setStatus(t('whNoPermission')), { status: 'skipped', reason: 'no-permission' };
    setStatus(t('whSending'));
    const secret = c.headerName ? await W().getSecret(state.recipe.id, c.url) : '';
    const res = await W().send({
      config: c,
      secret,
      rows: jobRows(),
      meta: runMeta(),
      trigger,
      version: version(),
      hasPermission: (origin) => P.Permissions.contains([origin]),
    });
    setStatus(W().describeResult(res));
    if (trigger === 'manual' && state.job && state.job.historyId) await IonScrape.History.setWebhookResult(state.job.historyId, res);
    return res;
  }

  P.onWebhookSend = function onWebhookSend() {
    return doSend('manual');
  };

  P.onWebhookPing = function onWebhookPing() {
    return doSend('test');
  };

  P.onWebhookRemove = async function onWebhookRemove() {
    state.recipe.webhook = W().emptyConfig();
    await W().removeSecret(state.recipe.id);
    P.saveDraft();
    await persistToStoredRecipe();
    await P.renderWebhookForm();
    setStatus(t('whRemoved'));
  };

  // ======================= Podpięcie =======================

  P.cacheBridgeElements = function cacheBridgeElements() {
    const q = (s) => document.querySelector(s);
    Object.assign(els, {
      cgBox: q('#cg-box'),
      cgSource: q('#cg-source'),
      cgTarget: q('#cg-target'),
      btnCgGenerate: q('#btn-cg-generate'),
      btnCgDownload: q('#btn-cg-download'),
      btnCgCopy: q('#btn-cg-copy'),
      btnCgClose: q('#btn-cg-close'),
      cgStatus: q('#cg-status'),
      cgNotes: q('#cg-notes'),
      cgPreview: q('#cg-preview'),
      whDetails: q('#wh-details'),
      whImported: q('#wh-imported'),
      whEnabled: q('#wh-enabled'),
      whUrl: q('#wh-url'),
      whHeaderName: q('#wh-header-name'),
      whHeaderValue: q('#wh-header-value'),
      whHeaderSaved: q('#wh-header-saved'),
      whBatchSize: q('#wh-batch-size'),
      whAuto: q('#wh-auto'),
      btnWhSave: q('#btn-wh-save'),
      btnWhSend: q('#btn-wh-send'),
      btnWhPing: q('#btn-wh-ping'),
      btnWhRemove: q('#btn-wh-remove'),
      whPreview: q('#wh-preview'),
      whStatus: q('#wh-status'),
    });
  };

  P.bindBridgeEvents = function bindBridgeEvents() {
    els.btnCgGenerate.addEventListener('click', P.onCgGenerate);
    els.btnCgDownload.addEventListener('click', P.onCgDownload);
    els.btnCgCopy.addEventListener('click', P.onCgCopy);
    els.btnCgClose.addEventListener('click', () => {
      els.cgBox.style.display = 'none';
    });
    els.btnWhSave.addEventListener('click', P.onWebhookSave);
    els.btnWhSend.addEventListener('click', P.onWebhookSend);
    els.btnWhPing.addEventListener('click', P.onWebhookPing);
    els.btnWhRemove.addEventListener('click', P.onWebhookRemove);
  };
})();
