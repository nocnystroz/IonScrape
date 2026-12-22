/*
 * IonScrape — krok 6: „Wiele URL-i naraz”. Ten sam przepis (skonfigurowany
 * na stronie wzorcowej) uruchamiany osobno dla każdego adresu z listy.
 *
 * Panel tylko: parsuje i waliduje listę (shared/urlList.js), prosi o zgody
 * na WSZYSTKIE nowe domeny jednym oknem chrome.permissions.request (musi
 * to zrobić w geście użytkownika — service worker nie może), wysyła
 * BATCH_START do service workera i pokazuje postęp + tabelę statusów per
 * URL. Całą partię prowadzi background/taskRunner.js (działa bez panelu).
 */
(function () {
  const P = window.IonPopup;
  const { MSG, Storage, Permissions, state, els } = P;
  const t = (...a) => IonScrape.t(...a);
  const UL = IonScrape.UrlList;

  const TABLE_REFRESH_MS = 400;
  const MAX_REJECTED_SHOWN = 8;

  state.batch = null; // { taskId, status, summary, items, rows, finished }
  state.batchFormat = 'auto'; // 'csv' po wczytaniu pliku .csv
  state.batchParse = null;
  state.originGranted = {}; // origin -> true/false (pamięć podglądu zgód)

  function isFinal(status) {
    return P.Tasks.FINAL.includes(status);
  }

  // ---------- Ustawienia partii (formularz <-> przepis) ----------

  function readSettings() {
    return UL.normalizeSettings({
      concurrency: els.batchConcurrency.value,
      delayMs: els.batchDelay.value,
      maxRetries: els.batchRetries.value,
      limit: els.batchLimit.value,
      dedupeScope: els.batchDedupeScope.value,
      includeSourceColumn: els.batchIncludeSource.checked,
    });
  }
  P.readBatchSettings = readSettings;

  // Zapisuje listę i ustawienia w przepisie (szkic; trwały zapis robi
  // „💾 Zapisz przepis”). recipeSchema.normalize() ponownie je waliduje.
  function syncRecipeUrlList() {
    const parsed = state.batchParse;
    state.recipe.urlList = P.RecipeSchema.normalizeUrlList({
      enabled: els.batchSaveInRecipe.checked,
      urls: parsed ? parsed.urls : (state.recipe.urlList && state.recipe.urlList.urls) || [],
      settings: readSettings(),
    });
    P.saveDraft();
  }
  P.syncRecipeUrlList = syncRecipeUrlList;

  // Wypełnia kartę z przepisu (np. po wczytaniu zapisanego przepisu).
  P.renderBatchForm = function renderBatchForm() {
    if (!els.batchCard) return;
    // Lista z polami albo przepis typu „tabela HTML” (shared/recipeSchema.js).
    const hasRecipe = P.RecipeSchema.isRunnable(state.recipe);
    const ul = state.recipe.urlList || P.RecipeSchema.emptyUrlList();
    const s = UL.normalizeSettings(ul.settings);
    els.batchConcurrency.value = s.concurrency;
    els.batchDelay.value = s.delayMs;
    els.batchRetries.value = s.maxRetries;
    els.batchLimit.value = s.limit;
    els.batchDedupeScope.value = s.dedupeScope;
    els.batchIncludeSource.checked = s.includeSourceColumn;
    els.batchSaveInRecipe.checked = !!ul.enabled;
    if ((ul.urls || []).length && !els.batchUrls.value.trim()) {
      els.batchUrls.value = ul.urls.join('\n');
      state.batchFormat = 'auto';
      P.checkBatchList();
    }
    if (ul.enabled && hasRecipe) els.batchCard.style.display = '';
    if (!hasRecipe && !state.batch) els.batchCard.style.display = 'none';
  };

  P.onBatchOpen = function onBatchOpen() {
    els.batchCard.style.display = '';
    P.renderBatchForm();
    if (els.batchCard.scrollIntoView) els.batchCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  // ---------- Lista: plik, walidacja, podgląd ----------

  P.onBatchLoadFile = function onBatchLoadFile() {
    els.batchFile.value = '';
    els.batchFile.click();
  };

  P.onBatchFileChosen = async function onBatchFileChosen() {
    const file = els.batchFile.files && els.batchFile.files[0];
    if (!file) return;
    if (file.size > UL.MAX_FILE_BYTES) {
      els.batchPreview.textContent = t('batchErrorFileTooLarge', (file.size / 1024 / 1024).toFixed(1));
      return;
    }
    let text;
    try {
      text = typeof file.text === 'function' ? await file.text() : await readAsText(file);
    } catch (err) {
      els.batchPreview.textContent = t('batchErrorFileRead', (err && err.message) || err);
      return;
    }
    els.batchUrls.value = text;
    state.batchFormat = UL.formatForFile(file.name);
    await P.checkBatchList();
    els.batchConsentStatus.textContent = t('batchFileLoaded', file.name, state.batchFormat === 'csv' ? 'CSV' : 'TXT');
  };

  function readAsText(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(reader.error);
      reader.readAsText(file);
    });
  }

  function parseNow() {
    state.batchParse = UL.parseList(els.batchUrls.value, { format: state.batchFormat, limit: els.batchLimit.value });
    return state.batchParse;
  }

  // Parsowanie + podgląd + sprawdzenie zgód (bez proszenia o nie).
  P.checkBatchList = async function checkBatchList() {
    const parsed = parseNow();
    renderPreview(parsed);
    for (const { origin } of parsed.origins) {
      state.originGranted[origin] = await Permissions.contains([origin]);
    }
    renderPreview(parsed);
    syncRecipeUrlList();
    return parsed;
  };

  function renderPreview(parsed) {
    const esc = P.escapeHtml;
    if (!parsed || (!parsed.urls.length && !parsed.rejectedCount && !parsed.duplicates)) {
      els.batchPreview.textContent = t('batchPreviewEmpty');
      return;
    }
    const parts = [];
    parts.push(
      `<div><strong>${esc(t('batchPreviewSummary', parsed.urls.length, parsed.rejectedCount, parsed.duplicates, parsed.origins.length))}</strong></div>`
    );
    parts.push(`<div>${esc(t('batchPreviewSkipped', parsed.blank, parsed.comments, parsed.header ? t('batchPreviewHeader') : ''))}</div>`);
    if (parsed.overLimit) parts.push(`<div>${esc(t('batchPreviewOverLimit', parsed.limit, parsed.overLimit))}</div>`);
    if (parsed.rejected.length) {
      const shown = parsed.rejected.slice(0, MAX_REJECTED_SHOWN);
      const li = shown.map((r) => `<li>${r.line}: <code>${esc(r.value)}</code> — ${esc(r.reason)}</li>`).join('');
      const more = parsed.rejectedCount - shown.length;
      parts.push(
        `<div>${esc(t('batchPreviewRejectedTitle'))}</div><ul class="ion-batch-preview-list ion-batch-rejected">${li}${
          more > 0 ? `<li>${esc(t('batchPreviewRejectedMore', more))}</li>` : ''
        }</ul>`
      );
    }
    if (parsed.origins.length) {
      const li = parsed.origins
        .map(({ origin, count }) => {
          const g = state.originGranted[origin];
          const label = g === true ? t('batchDomainGranted') : g === false ? t('batchDomainMissing') : '…';
          return `<li data-origin="${P.escapeAttr(origin)}">${esc(Permissions.hostnameFromOrigin(origin))} (${esc(
            origin.split(':')[0]
          )}) — ${esc(IonScrape.plural('cntUrl', count))} — ${esc(label)}</li>`;
        })
        .join('');
      parts.push(`<div>${esc(t('batchPreviewDomainsTitle'))}</div><ul class="ion-batch-preview-list ion-batch-domains">${li}</ul>`);
    }
    els.batchPreview.innerHTML = parts.join('');
  }

  // Domeny listy, o których NIE wiemy, że mają zgodę (sprawdzone wcześniej
  // w podglądzie). Liczone synchronicznie — wołane w geście kliknięcia.
  function missingOrigins(origins) {
    return origins.map((o) => o.origin).filter((o) => state.originGranted[o] !== true);
  }

  // JEDNO okno zgody dla wszystkich brakujących domen. Musi być wywołane
  // bezpośrednio w handlerze kliknięcia, PRZED jakimkolwiek await —
  // chrome.permissions.request wymaga gestu użytkownika.
  function requestConsent(origins) {
    const missing = missingOrigins(origins);
    if (!missing.length) return Promise.resolve({ asked: 0, granted: true, missing });
    els.batchConsentStatus.textContent = t('batchConsentAsking', missing.length);
    return Permissions.request(missing).then(async (granted) => {
      if (granted) {
        for (const o of missing) {
          state.originGranted[o] = true;
          await Storage.addDomain(Permissions.hostnameFromOrigin(o), o);
        }
        els.batchConsentStatus.textContent = t('batchConsentGranted', missing.length);
      } else {
        for (const o of missing) state.originGranted[o] = await Permissions.contains([o]);
        const still = missing.filter((o) => !state.originGranted[o]).length;
        els.batchConsentStatus.textContent = still ? t('batchConsentDenied', still) : t('batchConsentGranted', missing.length);
      }
      return { asked: missing.length, granted, missing };
    });
  }
  P.requestBatchConsent = requestConsent;

  // ---------- Start / pauza / anulowanie / ponowienie ----------

  P.onBatchStart = function onBatchStart() {
    // Synchronicznie: walidacja i prośba o zgodę (gest użytkownika!).
    if (!P.RecipeSchema.isRunnable(state.recipe)) {
      els.batchConsentStatus.textContent = t('batchErrorNoRecipe');
      return Promise.resolve();
    }
    const run = P.buildRecipeForRun();
    if (run.pagination.enabled && run.pagination.mode === 'url-pattern') {
      els.batchConsentStatus.textContent = t('batchErrorUrlPattern');
      return Promise.resolve();
    }
    const parsed = parseNow();
    renderPreview(parsed);
    if (!parsed.urls.length) {
      els.batchConsentStatus.textContent = t('batchErrorNoUrls');
      return Promise.resolve();
    }
    const consent = requestConsent(parsed.origins);
    return consent.then(async () => {
      renderPreview(parsed);
      syncRecipeUrlList();
      const settings = readSettings();
      const res = await P.sendToBackground({
        type: MSG.BATCH_START,
        spec: {
          recipe: run,
          urls: parsed.urls,
          settings,
          recipeId: state.recipe.id,
          recipeName: state.recipe.name,
          source: 'manual',
        },
      });
      if (!res || !res.task) {
        els.batchProgress.textContent = t('batchErrorStart', (res && res.error) || t('ppNoSwResponse'));
        return;
      }
      state.batch = { taskId: res.task.id, finished: false, rows: [], items: [] };
      if (state.tab) await Storage.setActiveBatch(state.tab.id, res.task.id);
      els.batchExportRow.style.display = 'none';
      applySummary(res.task);
      await refreshItems();
      if (isFinal(res.task.status)) await finishBatch();
      else if (!els.batchConsentStatus.textContent) els.batchConsentStatus.textContent = t('batchStarted');
    });
  };

  P.onBatchPauseResume = async function onBatchPauseResume() {
    if (!state.batch || isFinal(state.batch.status)) return;
    const action = state.batch.status === 'paused' ? 'resume' : 'pause';
    const res = await P.sendToBackground({ type: MSG.TASK_CONTROL, taskId: state.batch.taskId, action });
    if (res && res.task) applySummary(res.task);
  };

  P.onBatchCancel = async function onBatchCancel() {
    if (!state.batch || isFinal(state.batch.status)) return;
    els.btnBatchCancel.disabled = true;
    const res = await P.sendToBackground({ type: MSG.TASK_CONTROL, taskId: state.batch.taskId, action: 'cancel' });
    if (res && res.task) applySummary(res.task);
  };

  // „Ponów nieudane”: najpierw (w geście) zgoda na domeny zablokowanych
  // adresów, potem BATCH_RETRY.
  P.onBatchRetry = function onBatchRetry() {
    if (!state.batch || !isFinal(state.batch.status)) return Promise.resolve();
    const failed = (state.batch.items || []).filter((it) => ['error', 'blocked', 'skipped', 'rejected'].includes(it.status));
    if (!failed.length) {
      els.batchConsentStatus.textContent = t('batchRetryNone');
      return Promise.resolve();
    }
    const blockedOrigins = UL.collectOrigins(failed.filter((it) => it.status === 'blocked').map((it) => it.url));
    for (const { origin } of blockedOrigins) state.originGranted[origin] = false;
    return requestConsent(blockedOrigins).then(async () => {
      const res = await P.sendToBackground({ type: MSG.BATCH_RETRY, taskId: state.batch.taskId });
      if (!res || !res.task) {
        els.batchProgress.textContent = t('batchErrorStart', (res && res.error) || t('ppNoSwResponse'));
        return;
      }
      state.batch.finished = false;
      els.batchExportRow.style.display = 'none';
      applySummary(res.task);
      await refreshItems();
    });
  };

  // ---------- Postęp ----------

  function applySummary(summary) {
    if (!summary || !state.batch) return;
    state.batch.status = summary.status;
    state.batch.summary = summary;
    renderProgress();
    renderButtons();
  }

  function renderButtons() {
    const b = state.batch;
    const active = !!b && !isFinal(b.status) && !b.finished;
    els.btnBatchStart.style.display = active ? 'none' : '';
    els.btnBatchPause.style.display = active ? '' : 'none';
    els.btnBatchPause.textContent = b && b.status === 'paused' ? t('batchResumeButton') : t('batchPauseButton');
    els.btnBatchCancel.style.display = active ? '' : 'none';
    els.btnBatchCancel.disabled = false;
    const failed = b && (b.items || []).some((it) => ['error', 'blocked', 'skipped', 'rejected'].includes(it.status));
    els.btnBatchRetry.style.display = b && !active && failed ? '' : 'none';
  }
  P.renderBatchButtons = renderButtons;

  function renderProgress() {
    const s = state.batch && state.batch.summary;
    if (!s) return;
    const c = s.batch || { total: 0, done: 0, ok: 0, error: 0, blocked: 0, skipped: 0 };
    const label = P.Tasks.STATUS_LABELS[s.status] || s.status;
    els.batchProgress.textContent = `${label}: ${t('batchProgress', c.done, c.total, c.ok, c.error, c.blocked, c.skipped, s.rowCount || 0)}${
      s.message ? ` — ${s.message}` : ''
    }`;
    els.batchProgress.classList.toggle('ion-run-status-bad', ['blocked', 'error', 'rejected'].includes(s.status));
  }

  P.renderBatchTable = function renderBatchTable(items) {
    const esc = P.escapeHtml;
    if (!items || !items.length) {
      els.batchTableWrap.innerHTML = '';
      return;
    }
    const head = ['#', t('batchColUrl'), t('batchColStatus'), t('batchColRows'), t('batchColPages'), t('batchColMessage')]
      .map((h) => `<th>${esc(h)}</th>`)
      .join('');
    const body = items
      .map(
        (it, i) => `<tr data-status="${esc(it.status)}">
          <td>${i + 1}</td>
          <td title="${P.escapeAttr(it.url)}">${esc(it.url)}</td>
          <td class="ion-batch-status ion-batch-status-${esc(it.status)}">${esc(P.Tasks.ITEM_STATUS_LABELS[it.status] || it.status)}</td>
          <td>${it.rows || 0}</td>
          <td>${it.pages || 0}</td>
          <td title="${P.escapeAttr(it.message || '')}">${esc(it.message || '')}</td>
        </tr>`
      )
      .join('');
    els.batchTableWrap.innerHTML = `<table class="ion-preview-table ion-batch-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
  };

  async function refreshItems() {
    if (!state.batch) return;
    const task = await P.Tasks.getTask(state.batch.taskId);
    if (!task) return;
    state.batch.items = task.items || [];
    if (!state.batch.summary || state.batch.summary.updatedAt !== task.updatedAt) applySummary(P.Tasks.summarize(task));
    P.renderBatchTable(state.batch.items);
    renderButtons();
  }
  P.refreshBatchItems = refreshItems;

  let tableTimer = null;
  function scheduleTableRefresh() {
    if (tableTimer) return;
    tableTimer = setTimeout(async () => {
      tableTimer = null;
      await refreshItems();
    }, TABLE_REFRESH_MS);
  }

  chrome.runtime.onMessage.addListener((message) => {
    if (!message || message.type !== MSG.TASK_UPDATE || !message.task || !state.batch) return;
    if (message.task.id !== state.batch.taskId) return;
    applySummary(message.task);
    if (isFinal(message.task.status) && !state.batch.finished) finishBatch();
    else scheduleTableRefresh();
  });

  async function finishBatch() {
    if (!state.batch) return;
    state.batch.finished = true;
    state.batch.rows = (await P.Tasks.getRows(state.batch.taskId)) || [];
    await refreshItems();
    renderButtons();
    if (state.batch.rows.length) {
      els.batchExportRow.style.display = '';
      // Wynik partii można też zapisać jako przepis (z listą URL-i).
      if (els.saveRecipeRow) els.saveRecipeRow.style.display = '';
    }
  }

  // Po ponownym otwarciu panelu: ostatnia partia uruchomiona z tej karty.
  P.checkExistingBatch = async function checkExistingBatch() {
    if (!state.tab) return;
    const id = await Storage.getActiveBatchId(state.tab.id);
    if (!id) return;
    const task = await P.Tasks.getTask(id);
    if (!task || task.kind !== 'batch') return;
    state.batch = { taskId: id, finished: false, rows: [], items: task.items || [] };
    els.batchCard.style.display = '';
    applySummary(P.Tasks.summarize(task));
    P.renderBatchTable(state.batch.items);
    if (isFinal(task.status)) await finishBatch();
  };

  P.resetBatch = function resetBatch() {
    state.batch = null;
    state.batchParse = null;
    if (!els.batchCard) return;
    els.batchCard.style.display = 'none';
    els.batchUrls.value = '';
    els.batchPreview.textContent = '';
    els.batchProgress.textContent = '';
    els.batchConsentStatus.textContent = '';
    els.batchTableWrap.innerHTML = '';
    els.batchExportRow.style.display = 'none';
    renderButtons();
  };

  // ---------- Eksport ----------

  P.exportBatchRows = function exportBatchRows(format) {
    if (!state.batch || !state.batch.rows || !state.batch.rows.length) return null;
    // Klasyfikacja regułami + opcjonalne kolumny adnotacji (kopie wierszy, v0.1.43).
    const source = P.decorateExportRows ? P.decorateExportRows(state.batch.rows) : state.batch.rows;
    const { rows, columns } = IonScrape.Export.prepareRows(source, { includeSource: els.batchIncludeSource.checked });
    const filename = t('ppFileUrlList', state.recipe.name || 'ionscrape');
    if (format === 'csv') IonScrape.Export.exportCsv(rows, columns, filename);
    else if (format === 'json') IonScrape.Export.exportJson(rows, filename);
    else if (format === 'xlsx') IonScrape.Export.exportXlsx(rows, columns, filename, { columnTypes: IonScrape.FieldTypes.columnTypes(state.recipe) });
    else if (format === 'md') IonScrape.Export.exportMarkdown(rows, columns, filename);
    else if (format === 'jsonl') IonScrape.Export.exportJsonl(rows, filename);
    return { rows, columns };
  };

  // „Kopiuj (TSV)” wyniku partii (v0.1.47) — te same kolumny co plik.
  P.onCopyBatchTsv = function onCopyBatchTsv() {
    if (!state.batch || !state.batch.rows || !state.batch.rows.length) return P.copyRowsTsv(null, P.qs('#batch-export-status'));
    const source = P.decorateExportRows ? P.decorateExportRows(state.batch.rows) : state.batch.rows;
    return P.copyRowsTsv(IonScrape.Export.prepareRows(source, { includeSource: els.batchIncludeSource.checked }), P.qs('#batch-export-status'));
  };

  // ---------- Zdarzenia ----------

  P.bindBatchEvents = function bindBatchEvents() {
    els.btnBatchOpen.addEventListener('click', P.onBatchOpen);
    els.btnBatchLoadFile.addEventListener('click', P.onBatchLoadFile);
    els.batchFile.addEventListener('change', P.onBatchFileChosen);
    els.btnBatchCheck.addEventListener('click', P.checkBatchList);
    let timer = null;
    els.batchUrls.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        parseNow();
        renderPreview(state.batchParse);
        syncRecipeUrlList();
      }, 300);
    });
    for (const el of [els.batchConcurrency, els.batchDelay, els.batchRetries, els.batchLimit, els.batchDedupeScope, els.batchIncludeSource, els.batchSaveInRecipe]) {
      el.addEventListener('change', syncRecipeUrlList);
    }
    els.btnBatchStart.addEventListener('click', P.onBatchStart);
    els.btnBatchPause.addEventListener('click', P.onBatchPauseResume);
    els.btnBatchCancel.addEventListener('click', P.onBatchCancel);
    els.btnBatchRetry.addEventListener('click', P.onBatchRetry);
    els.btnBatchExportCsv.addEventListener('click', () => P.exportBatchRows('csv'));
    els.btnBatchExportJson.addEventListener('click', () => P.exportBatchRows('json'));
    els.btnBatchExportXlsx.addEventListener('click', () => P.exportBatchRows('xlsx'));
    els.btnBatchExportMd.addEventListener('click', () => P.exportBatchRows('md'));
    const jsonl = P.qs('#btn-batch-export-jsonl');
    const tsv = P.qs('#btn-batch-copy-tsv');
    if (jsonl) jsonl.addEventListener('click', () => P.exportBatchRows('jsonl'));
    if (tsv) tsv.addEventListener('click', P.onCopyBatchTsv);
  };
})();
