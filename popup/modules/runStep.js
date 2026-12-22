/*
 * IonScrape — krok 5: podgląd na żywo, uruchomienie zadania W TLE i eksport.
 *
 * Od v0.1.33 panel NIE wykonuje scrapowania: "Rozpocznij" wysyła TASK_START
 * do service workera (background/taskRunner.js), który prowadzi całe zadanie
 * — paginację (także przez przeładowania strony) i dane z podstron — nawet
 * po zamknięciu panelu. Panel tylko pokazuje postęp (TASK_UPDATE) i wysyła
 * polecenia pauzy/wznowienia/anulowania.
 */
(function () {
  const P = window.IonPopup;
  const { MSG, Storage, state, els } = P;

  const PREVIEW_DEBOUNCE_MS = 300;
  const PREVIEW_ROWS = 20; // podgląd na żywo (przed uruchomieniem)
  const RESULT_ROWS = 200; // wyniki przebiegu — limit renderu, eksport zawiera wszystko
  const t = (k, ...a) => IonScrape.t(k, ...a);

  // ---------- Podgląd na żywo ----------

  let previewTimer = null;

  P.schedulePreview = function schedulePreview() {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(runPreview, PREVIEW_DEBOUNCE_MS);
  };

  async function runPreview() {
    if (!state.recipe.list || !state.recipe.fields.length) return;
    const recipe = P.buildRecipeForRun();
    const res = await P.sendToTab({ type: MSG.PREVIEW_REQUEST, recipe });
    if (!res || !res.rows) return;
    // Pola obliczane: ten sam moduł (shared/computed.js) co w service workerze.
    P.applyComputedPreview(res.rows, recipe);
    state.previewRows = res.rows;
    if (P.loadValidationPrev && state.validationPrevFor !== state.recipe.id) {
      state.validationPrevFor = state.recipe.id;
      await P.loadValidationPrev();
    }
    P.renderPreviewTable(res.rows);
    if (P.renderComputedPreviews) P.renderComputedPreviews();
    if (P.renderFieldValuePreviews) P.renderFieldValuePreviews();
  }

  // Kontekst podglądu: bieżąca karta = strona 1, wiersze numerowane od 1.
  P.applyComputedPreview = function applyComputedPreview(rows, recipe) {
    const url = (state.tab && state.tab.url) || '';
    const now = Date.now();
    IonScrape.Computed.applyRows(rows, recipe.fields, (row, i) => ({ pageUrl: url, sourceUrl: url, pageNumber: 1, rowNumber: i + 1, now }));
    return rows;
  };

  // Walidacja (v0.1.39, modules/validationUI.js): wiersze łamiące reguły
  // dostają klasę ion-row-invalid i podpowiedź; filtr „tylko wiersze z
  // błędami”. Po zakończonym przebiegu (opts.job) — także alerty z tła.
  P.renderPreviewTable = function renderPreviewTable(rows, opts = {}) {
    if (!rows.length) {
      els.previewWrap.innerHTML =
        (opts.job && P.validationSummaryMarkup ? P.validationSummaryMarkup(null, opts.job.validation) : '') + `<div class="ion-muted">${P.escapeHtml(t('ppNoPreviewData'))}</div>`;
      return;
    }
    const v = P.validatePreviewRows ? P.validatePreviewRows(rows, { usePrev: !opts.job }) : null;
    const issues = v ? v.issues : new Map();
    // Klasyfikacja regułami (v0.1.43, lokalnie): kolumna klasy, kolor
    // wiersza i filtr po klasie — na KOPIACH wierszy, tylko do podglądu.
    const cl = P.classifyRows ? P.classifyRows(rows) : null;
    const display = cl ? cl.rows : rows;
    let shown = display.map((row, i) => [row, i]);
    if (state.validationOnlyInvalid && issues.size) shown = shown.filter(([, i]) => issues.has(i));
    if (cl && state.classFilter !== null && state.classFilter !== undefined) {
      shown = shown.filter(([, i]) => (state.classFilter === '' ? !cl.results[i].labels.length : cl.results[i].labels.includes(state.classFilter)));
    }
    const matching = shown.length;
    shown = shown.slice(0, opts.job ? RESULT_ROWS : PREVIEW_ROWS);
    const cols = IonScrape.Export.collectColumns(shown.map(([r]) => r));
    const head = cols.map((c) => `<th>${P.escapeHtml(c)}</th>`).join('');
    const body = shown
      .map(([row, i]) => {
        const iss = issues.get(i);
        const badFields = new Set((iss || []).map((x) => x.field));
        const color = cl && cl.results[i] && cl.results[i].colors[0];
        const styleAttr = color && /^#[0-9a-f]{6}$/i.test(color) ? ` style="background:${color}33;"` : '';
        const trAttr = (iss ? ` class="ion-row-invalid" title="${P.escapeAttr(IonScrape.t('valRowTitle', IonScrape.Validation.describeIssues(iss)))}"` : '') + styleAttr;
        return `<tr${trAttr}>${cols
            .map((c) => {
              const v = String(row[c] ?? '');
              const cls =
                (c === IonScrape.FieldTypes.ERRORS_COLUMN && v) || badFields.has(c) ? ' class="ion-cell-error"' : typeof row[c] === 'number' ? ' class="ion-cell-number"' : '';
              return `<td${cls} title="${P.escapeAttr(v)}">${P.escapeHtml(v)}</td>`;
            })
            .join('')}</tr>`;
      })
      .join('');
    const summary = P.validationSummaryMarkup ? P.validationSummaryMarkup(v, opts.job && opts.job.validation) : '';
    const note =
      matching > shown.length
        ? `<div class="ion-muted ion-preview-note">${P.escapeHtml(t('ppPreviewShowing', shown.length, IonScrape.plural('cntRow', matching)))}</div>`
        : '';
    els.previewWrap.innerHTML = `${summary}${note}<table class="ion-preview-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
    if (cl && P.classifySummaryNode) {
      const node = P.classifySummaryNode(cl, (value) => {
        state.classFilter = value;
        P.renderPreviewTable(rows, opts);
      });
      els.previewWrap.insertBefore(node, els.previewWrap.querySelector('.ion-preview-table'));
    }
    const filter = els.previewWrap.querySelector('#validation-only-invalid');
    if (filter) {
      filter.addEventListener('change', () => {
        state.validationOnlyInvalid = filter.checked;
        P.renderPreviewTable(rows, opts);
      });
    }
  };

  // ---------- Postęp zgłaszany przez service worker ----------

  function applySummary(summary) {
    if (!summary) return;
    state.job = {
      ...(state.job || {}),
      jobId: summary.id,
      status: summary.status,
      phase: summary.phase,
      rowCount: summary.rowCount,
      pagesDone: summary.pagesDone,
      detailDone: summary.detailDone,
      detailTotal: summary.detailTotal,
      message: summary.message,
      historyId: summary.historyId,
      validation: summary.validation || null,
    };
  }

  function isFinalStatus(status) {
    return P.Tasks.FINAL.includes(status);
  }

  chrome.runtime.onMessage.addListener((message) => {
    if (!message || message.type !== MSG.TASK_UPDATE || !message.task) return;
    if (!state.job || message.task.id !== state.job.jobId) return;
    const wasFinished = state.job.finished;
    applySummary(message.task);
    P.renderRunStatus();
    renderRunButtons();
    if (isFinalStatus(message.task.status) && !wasFinished) finishRun();
  });

  // ---------- Uruchomienie / pauza / anulowanie ----------

  function renderRunButtons() {
    const job = state.job;
    const active = !!job && !isFinalStatus(job.status) && !job.finished;
    els.btnRun.style.display = active ? 'none' : '';
    els.btnStop.style.display = active ? '' : 'none';
    els.btnStop.disabled = !!job && job.status === 'stopping';
    els.btnPause.style.display = active ? '' : 'none';
    els.btnPause.textContent = job && job.status === 'paused' ? t('ppResumeButton') : t('ppPauseButton');
  }
  P.renderRunButtons = renderRunButtons;

  // Koniec cichych porażek (v0.1.47): akcja, której nie da się wykonać, mówi
  // dlaczego — komunikat w statusie (role=status) + toast, fokus na naprawę.
  P.blockAction = function blockAction(message, { statusEl = null, focusEl = null } = {}) {
    if (statusEl) statusEl.textContent = `⚠️ ${message}`;
    if (P.toast) P.toast(message, { tone: 'warn', timeout: 6000 });
    if (focusEl && typeof focusEl.focus === 'function') focusEl.focus();
    return false;
  };

  P.onRun = async function onRun() {
    if (!state.recipe.list) return P.blockAction(t('ppRunNeedsList'), { statusEl: els.runStatus, focusEl: els.btnAutoDetect });
    if (!state.recipe.fields.length) {
      const suggest = P.qs('#btn-suggest-fields');
      return P.blockAction(t('ppRunNeedsFields'), { statusEl: els.runStatus, focusEl: suggest || els.btnPickField });
    }
    els.exportRow.style.display = 'none';
    if (els.exportStatus) els.exportStatus.textContent = '';
    els.runStatus.textContent = t('ppRunStarting');
    const res = await P.sendToBackground({
      type: MSG.TASK_START,
      spec: {
        recipe: P.buildRecipeForRun(),
        tabId: state.tab.id,
        startUrl: state.tab.url,
        recipeId: state.recipe.id,
        recipeName: state.recipe.name,
        hostname: state.hostname,
        source: 'manual',
      },
    });
    if (!res || !res.task) {
      state.job = null;
      els.runStatus.textContent = t('ppRunStartFailed', (res && res.error) || t('ppNoSwResponse'));
      renderRunButtons();
      return;
    }
    state.job = { finished: false };
    applySummary(res.task);
    P.renderRunStatus();
    renderRunButtons();
    if (isFinalStatus(res.task.status)) finishRun();
  };

  P.renderRunStatus = function renderRunStatus() {
    if (!state.job) return;
    if (state.job.status === 'stopping') {
      els.runStatus.textContent = t('ppRunCancelling');
      return;
    }
    els.runStatus.textContent = P.Tasks.describe({
      status: state.job.status,
      phase: state.job.phase,
      rowCount: state.job.rowCount,
      pagesDone: state.job.pagesDone,
      detailDone: state.job.detailDone,
      detailTotal: state.job.detailTotal,
      message: state.job.message,
    });
    els.runStatus.classList.toggle('ion-run-status-bad', ['blocked', 'error', 'rejected'].includes(state.job.status));
  };

  P.onStop = async function onStop() {
    if (!state.job || isFinalStatus(state.job.status)) return;
    const taskId = state.job.jobId;
    state.job.status = 'stopping';
    P.renderRunStatus();
    renderRunButtons();
    const res = await P.sendToBackground({ type: MSG.TASK_CONTROL, taskId, action: 'cancel' });
    if (res && res.task && state.job && state.job.jobId === taskId && isFinalStatus(res.task.status)) {
      applySummary(res.task);
      P.renderRunStatus();
      if (!state.job.finished) finishRun();
    }
  };

  P.onPauseResume = async function onPauseResume() {
    if (!state.job || isFinalStatus(state.job.status)) return;
    const action = state.job.status === 'paused' ? 'resume' : 'pause';
    const res = await P.sendToBackground({ type: MSG.TASK_CONTROL, taskId: state.job.jobId, action });
    if (res && res.task) applySummary(res.task);
    P.renderRunStatus();
    renderRunButtons();
  };

  // Zadanie zakończone (dowolny status końcowy): wczytaj wiersze z
  // chrome.storage i pokaż eksport. Eksport pojawia się dopiero tutaj — PO
  // dociągnięciu podstron — bo service worker zgłasza status końcowy dopiero
  // po zakończeniu CAŁEGO zadania (regresja z v0.1.32: eksport w połowie
  // wzbogacania).
  async function finishRun() {
    if (!state.job) return;
    state.job.finished = true;
    renderRunButtons();
    const rows = await P.Tasks.getRows(state.job.jobId);
    state.job.rows = rows || [];
    state.job.rowsWithFiles = null;
    if (state.job.rows.length || state.job.validation) P.renderPreviewTable(state.job.rows, { job: state.job });
    P.renderRunStatus();
    if (state.job.rows.length) {
      els.exportRow.style.display = '';
      els.saveRecipeRow.style.display = '';
      if (P.renderImagesCard) P.renderImagesCard();
    }
    P.renderSaveRecipeRow();
    // Webhook: podgląd „co zostanie wysłane” i przycisk ręcznej wysyłki.
    if (P.renderWebhookForm) P.renderWebhookForm();
  }

  // Po ponownym otwarciu panelu: pokaż zadanie, które mogło się wykonywać
  // (albo zakończyć) gdy panel był zamknięty.
  P.checkExistingJob = async function checkExistingJob() {
    const taskId = await Storage.getActiveJobId(state.tab.id);
    if (!taskId) return;
    const task = await P.Tasks.getTask(taskId);
    if (!task) return;
    state.job = { finished: false };
    applySummary(P.Tasks.summarize(task));
    els.runCard.style.display = '';
    P.renderRunStatus();
    renderRunButtons();
    if (isFinalStatus(task.status)) await finishRun();
  };

  // ---------- Eksport ----------

  P.exportRows = function exportRows(format) {
    if (!state.job || !state.job.rows || !state.job.rows.length) return;
    const filename = state.recipe.name || state.hostname || 'ionscrape';
    // Kolumny bierzemy jako sumę kluczy ze WSZYSTKICH wierszy, nie tylko z
    // pierwszego — inaczej pole obecne dopiero w dalszych wierszach (np.
    // dociągnięte z podstrony, albo atrybut istniejący tylko czasem)
    // zniknęłoby z eksportu (shared/export/columns.js).
    // Obrazy pobrane z panelu: kolumny „<pole> (plik)” z lokalną ścieżką (opcja).
    // Klasyfikacja regułami i (opcjonalnie) kolumny adnotacji Tagi/Notatka/
    // Ocena — dopisywane do KOPII wierszy tylko na potrzeby pliku (v0.1.43).
    const base = state.job.rowsWithFiles || state.job.rows;
    const source = P.decorateExportRows ? P.decorateExportRows(base) : base;
    const { rows, columns: cols } = IonScrape.Export.prepareRows(source, { includeSource: true });
    if (format === 'csv') IonScrape.Export.exportCsv(rows, cols, filename);
    else if (format === 'json') IonScrape.Export.exportJson(rows, filename);
    // XLSX: liczby i daty jako prawdziwe typy komórek (typy pól przepisu).
    else if (format === 'xlsx') IonScrape.Export.exportXlsx(rows, cols, filename, { columnTypes: IonScrape.FieldTypes.columnTypes(state.recipe) });
    else if (format === 'md') IonScrape.Export.exportMarkdown(rows, cols, filename);
    else if (format === 'jsonl') IonScrape.Export.exportJsonl(rows, filename);
    return { rows, columns: cols };
  };

  // „Kopiuj (TSV)” (v0.1.47): te same wiersze i kolumny co plik eksportu,
  // jako tekst rozdzielany tabulatorami — wkleja się wprost do Arkuszy
  // Google / Excela / LibreOffice (pierwszy wiersz = nagłówki).
  P.copyRowsTsv = async function copyRowsTsv(prepared, statusEl) {
    if (!prepared || !prepared.rows || !prepared.rows.length) {
      if (statusEl) statusEl.textContent = `⚠️ ${t('exportNothingToCopy')}`;
      return false;
    }
    const text = IonScrape.Extractors.rowsToTsv(prepared.rows, prepared.columns);
    const ok = await P.copyTextToClipboard(text);
    const msg = ok ? t('exportCopiedTsv', IonScrape.plural('cntRow', prepared.rows.length), IonScrape.plural('cntColumn', prepared.columns.length)) : t('qxStatusCopyFailed');
    if (statusEl) statusEl.textContent = ok ? `✅ ${msg}` : `⚠️ ${msg}`;
    if (P.toast) P.toast(msg, { tone: ok ? 'ok' : 'warn', timeout: 4000 });
    return ok;
  };

  P.prepareJobRows = function prepareJobRows() {
    if (!state.job || !state.job.rows || !state.job.rows.length) return null;
    const base = state.job.rowsWithFiles || state.job.rows;
    const source = P.decorateExportRows ? P.decorateExportRows(base) : base;
    return IonScrape.Export.prepareRows(source, { includeSource: true });
  };

  P.onCopyResultsTsv = function onCopyResultsTsv() {
    return P.copyRowsTsv(P.prepareJobRows(), els.exportStatus);
  };

  // ---------- Zapis przepisu przed przebiegiem (F2, v0.1.47) ----------
  //
  // Wiersz zapisu jest widoczny, gdy przepis ma co zebrać
  // (RecipeSchema.isExtractable) — nie dopiero po wynikach. Dla przepisu już
  // zapisanego (to samo id na liście przepisów domeny): „Zapisz zmiany” +
  // „Zapisz jako nowy”.
  P.isSavedRecipe = function isSavedRecipe() {
    return !!(state.recipe && state.recipe.id && (state.recipes || []).some((r) => r.id === state.recipe.id));
  };

  P.renderSaveRecipeRow = function renderSaveRecipeRow() {
    if (!els.saveRecipeRow) return;
    const extractable = !!(state.recipe && P.RecipeSchema && P.RecipeSchema.isExtractable(state.recipe) && state.recipe.source !== 'table');
    const hasRows = !!(state.job && state.job.rows && state.job.rows.length) || !!(state.batch && state.batch.rows && state.batch.rows.length);
    els.saveRecipeRow.style.display = extractable || hasRows ? '' : 'none';
    const saved = P.isSavedRecipe();
    if (els.btnSaveRecipe) {
      const label = t(saved ? 'ppSaveRecipeChanges' : 'ppSaveRecipe');
      if (els.btnSaveRecipe.textContent !== label) els.btnSaveRecipe.textContent = label;
    }
    if (els.btnSaveRecipeNew) els.btnSaveRecipeNew.style.display = saved ? '' : 'none';
  };
})();
