/*
 * IonScrape — krok 5: podgląd na żywo, uruchomienie/zatrzymanie ekstrakcji
 * i eksport wyników.
 */
(function () {
  const P = window.IonPopup;
  const { MSG, Storage, state, els } = P;

  const PREVIEW_DEBOUNCE_MS = 300;
  const PREVIEW_ROWS = 20;

  // ---------- Podgląd na żywo ----------

  let previewTimer = null;

  P.schedulePreview = function schedulePreview() {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(runPreview, PREVIEW_DEBOUNCE_MS);
  };

  async function runPreview() {
    if (!state.recipe.list || !state.recipe.fields.length) return;
    const res = await P.sendToTab({ type: MSG.PREVIEW_REQUEST, recipe: P.buildRecipeForRun() });
    if (res && res.rows) P.renderPreviewTable(res.rows);
  }

  P.renderPreviewTable = function renderPreviewTable(rows) {
    if (!rows.length) {
      els.previewWrap.innerHTML = '<div class="ion-muted">Brak danych do podglądu.</div>';
      return;
    }
    const cols = Object.keys(rows[0]);
    const head = cols.map((c) => `<th>${P.escapeHtml(c)}</th>`).join('');
    const body = rows
      .map(
        (row) =>
          `<tr>${cols
            .map((c) => {
              const v = String(row[c] ?? '');
              return `<td title="${P.escapeAttr(v)}">${P.escapeHtml(v)}</td>`;
            })
            .join('')}</tr>`
      )
      .join('');
    els.previewWrap.innerHTML = `<table class="ion-preview-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
  };

  // ---------- Postęp zgłaszany przez content script ----------

  function onExtractionMessage(message) {
    if (!state.job || message.jobId !== state.job.jobId) return;
    if (message.type === MSG.EXTRACTION_PROGRESS) {
      state.job.pagesDone = message.pagesDone;
      state.job.rowCount = message.rowCount;
      P.renderRunStatus();
    } else if (message.type === MSG.EXTRACTION_DONE) {
      state.job.status = message.status;
      state.job.rowCount = message.rowCount;
      // Job "osierocony" przez prawdziwą nawigację strony (np. paginacja
      // klikająca zwykły <a href>, nie SPA) — patrz recoverOrphanedJob w
      // background.js. Bez tego komunikatu wygląda jak samowolne
      // zatrzymanie, mylące użytkownika, który niczego nie kliknął.
      state.job.interruptedByNavigation = !!message.interruptedByNavigation;
      finishRun();
    }
  }

  chrome.runtime.onMessage.addListener((message) => {
    if (message && (message.type === MSG.EXTRACTION_PROGRESS || message.type === MSG.EXTRACTION_DONE)) {
      onExtractionMessage(message);
    }
  });

  // ---------- Uruchomienie / zatrzymanie ----------

  P.onRun = async function onRun() {
    if (!state.recipe.list || !state.recipe.fields.length) return;
    const jobId = Storage.genId();
    state.job = { jobId, status: 'running', rowCount: 0, pagesDone: 0 };
    state.detailStopRequested = false;
    await Storage.setActiveJob(state.tab.id, jobId);
    els.btnRun.style.display = 'none';
    els.btnStop.style.display = '';
    els.btnStop.disabled = false;
    els.exportRow.style.display = 'none';
    els.saveRecipeRow.style.display = 'none';
    P.renderRunStatus();
    await P.sendToTab({ type: MSG.RUN_EXTRACTION, recipe: P.buildRecipeForRun(), jobId });
  };

  P.renderRunStatus = function renderRunStatus() {
    if (!state.job) return;
    const labels = {
      running: 'Trwa scrapowanie…',
      stopping: 'Zatrzymywanie… (może potrwać do sekundy)',
      done: 'Zakończono ✅',
      stopped: 'Zatrzymano ⏹',
      error: 'Błąd ⚠️',
    };
    let label = labels[state.job.status] || '';
    if (state.job.interruptedByNavigation) {
      // "Następna" spowodowała pełne przeładowanie strony (nie płynną
      // aktualizację SPA), co przerwało zbieranie w połowie — wyjaśniamy to
      // wprost, żeby nie wyglądało na samowolne zatrzymanie.
      label = '⚠️ Przerwano — paginacja spowodowała przeładowanie strony (nie da się kontynuować w tym trybie).';
    }
    els.runStatus.textContent = `${label} Zebrano ${state.job.rowCount || 0} rekordów (kroków: ${
      state.job.pagesDone || 0
    }).`;
  };

  P.onStop = async function onStop() {
    if (!state.job) return;
    // Zatrzymanie musi działać także w trakcie dociągania podstron — to
    // osobna pętla w panelu, nie w content scripcie.
    state.detailStopRequested = true;
    if (state.job.status !== 'running') return;
    // Feedback natychmiast — silnik w content scripcie zatrzyma się w ciągu
    // ~150ms (patrz waitForCondition w paginator.js), ale bez tego komunikat
    // "Zakończono/Zatrzymano" przyszedłby dopiero po EXTRACTION_DONE.
    state.job.status = 'stopping';
    els.btnStop.disabled = true;
    P.renderRunStatus();
    await P.sendToTab({ type: MSG.STOP_EXTRACTION, jobId: state.job.jobId });
  };

  async function finishRun() {
    els.btnRun.style.display = '';
    els.btnStop.style.display = 'none';
    els.btnStop.disabled = false;
    P.renderRunStatus();

    const snapshot = await Storage.getJob(state.job.jobId);
    if (snapshot && snapshot.rows) {
      state.job.rows = snapshot.rows;
      P.renderPreviewTable(snapshot.rows.slice(0, PREVIEW_ROWS));
    }
    await Storage.clearActiveJob(state.tab.id);

    const hasRows = state.job.rows && state.job.rows.length;
    const willEnrich = hasRows && state.recipe.detail && state.recipe.detail.enabled && !state.detailStopRequested;

    // KLUCZOWE: przyciski eksportu/zapisu przepisu pokazujemy dopiero PO
    // zakończeniu dociągania podstron, nie od razu po podstawowej
    // ekstrakcji. Wcześniej pojawiały się natychmiast — jeśli użytkownik
    // kliknął eksport W TRAKCIE dociągania (ten etap potrafi trwać długo,
    // jedna nawigacja na wiersz), łapał wiersze W POŁOWIE wzbogacania:
    // pierwsze (już przetworzone w pętli) miały dane z podstrony, kolejne
    // jeszcze nie — bez żadnego ostrzeżenia, że dociąganie wciąż trwa.
    if (!willEnrich) {
      if (hasRows) {
        els.exportRow.style.display = '';
        els.saveRecipeRow.style.display = '';
      }
      return;
    }

    // Na czas dociągania podstron przywracamy przycisk Zatrzymaj — ten etap
    // potrafi trwać długo (jedna nawigacja na wiersz).
    els.btnRun.style.display = 'none';
    els.btnStop.style.display = '';
    els.btnStop.disabled = false;
    await P.runDetailEnrichment();
    els.btnRun.style.display = '';
    els.btnStop.style.display = 'none';
    P.renderPreviewTable(state.job.rows.slice(0, PREVIEW_ROWS));
    els.exportRow.style.display = '';
    els.saveRecipeRow.style.display = '';
  }

  // Po ponownym otwarciu panelu: pokaż job, który mógł się wykonywać
  // (albo zakończyć) gdy panel był zamknięty.
  P.checkExistingJob = async function checkExistingJob() {
    const jobId = await Storage.getActiveJobId(state.tab.id);
    if (!jobId) return;
    const snapshot = await Storage.getJob(jobId);
    if (!snapshot) return;

    state.job = {
      jobId,
      status: snapshot.status,
      rowCount: (snapshot.rows || []).length,
      pagesDone: snapshot.pagesDone,
      rows: snapshot.rows,
    };
    els.runCard.style.display = '';
    if (snapshot.status === 'running') {
      els.btnRun.style.display = 'none';
      els.btnStop.style.display = '';
      els.btnStop.disabled = false;
    }
    P.renderRunStatus();
    if (snapshot.rows && snapshot.rows.length) {
      P.renderPreviewTable(snapshot.rows.slice(0, PREVIEW_ROWS));
      if (snapshot.status !== 'running') {
        els.exportRow.style.display = '';
        els.saveRecipeRow.style.display = '';
      }
    }
  };

  // ---------- Eksport ----------

  P.exportRows = function exportRows(format) {
    if (!state.job || !state.job.rows || !state.job.rows.length) return;
    const rows = state.job.rows;
    const filename = state.recipe.name || state.hostname || 'ionscrape';
    // Kolumny bierzemy jako sumę kluczy ze WSZYSTKICH wierszy, nie tylko z
    // pierwszego — inaczej pole obecne dopiero w dalszych wierszach (np.
    // dociągnięte z podstrony, albo atrybut istniejący tylko czasem)
    // zniknęłoby z eksportu.
    const cols = [];
    const seen = new Set();
    for (const row of rows) {
      for (const key of Object.keys(row)) {
        if (!seen.has(key)) {
          seen.add(key);
          cols.push(key);
        }
      }
    }
    if (format === 'csv') IonScrape.Export.exportCsv(rows, cols, filename);
    else if (format === 'json') IonScrape.Export.exportJson(rows, filename);
    else if (format === 'xlsx') IonScrape.Export.exportXlsx(rows, cols, filename);
  };
})();
