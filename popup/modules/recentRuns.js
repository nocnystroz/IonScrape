/*
 * IonScrape — „Ostatnie przebiegi” w panelu i wejście do Ustawień (v0.1.47).
 *
 *  - zwijana sekcja w zakładce 📋 Lista: kilka ostatnich wpisów historii
 *    (shared/history.js — ta sama historia co w Ustawieniach) dla domeny
 *    bieżącej karty, z eksportem CSV / JSONL / „Kopiuj (TSV)”,
 *  - linki do Ustawień: pełna historia, zadania w tle, alerty, całość
 *    (IonLayout.openOptions — chrome.runtime.openOptionsPage albo karta
 *    z kotwicą; bez nowych uprawnień),
 *  - po otwarciu panelu: service worker gasi znacznik „zakończono” na
 *    ikonie (MSG.RUN_BADGE_SEEN — alerty danych zostają).
 */
(function () {
  const P = window.IonPopup;
  const { MSG, state } = P;
  const IS = window.IonScrape;
  const t = (k, ...a) => IS.t(k, ...a);
  const SHOWN = 5;

  P.openOptions = function openOptions(section = '') {
    return window.IonLayout && window.IonLayout.openOptions ? window.IonLayout.openOptions(section) : false;
  };

  function fmtDate(ts) {
    if (!ts) return '';
    try {
      return new Date(ts).toLocaleString(IS.uiLang && IS.uiLang() === 'en' ? 'en-GB' : 'pl-PL', { dateStyle: 'short', timeStyle: 'short' });
    } catch {
      return new Date(ts).toISOString().slice(0, 16).replace('T', ' ');
    }
  }

  async function runsForPanel() {
    if (!IS.History) return [];
    const all = (await IS.History.listRuns()) || [];
    const host = state.hostname;
    const mine = host ? all.filter((r) => r.hostname === host) : all;
    return mine.slice(0, SHOWN);
  }

  P.renderRecentRuns = async function renderRecentRuns() {
    const box = P.qs('#recent-runs');
    const list = P.qs('#recent-runs-list');
    if (!box || !list) return [];
    // Jak reszta zakładki: tylko na domenie ze zgodą (inaczej pusta zakładka
    // pokazuje wyjaśnienie „brak dostępu”).
    if (!state.domainApproved) {
      box.style.display = 'none';
      return [];
    }
    box.style.display = '';
    const runs = await runsForPanel();
    const count = P.qs('#recent-runs-count');
    if (count) count.textContent = runs.length ? `(${runs.length})` : '';
    if (!runs.length) {
      list.innerHTML = `<div class="ion-muted">${P.escapeHtml(t('rrEmpty'))}</div>`;
      return runs;
    }
    const label = (s) => (P.Tasks && P.Tasks.STATUS_LABELS && P.Tasks.STATUS_LABELS[s]) || s;
    list.innerHTML = runs
      .map(
        (r) => `
        <div class="ion-recent-run" data-run-id="${P.escapeAttr(r.id)}">
          <div class="rr-main">
            <strong>${P.escapeHtml(r.recipeName || r.hostname || t('ppUnnamed'))}</strong>
            <span class="ion-badge ion-status-${P.escapeAttr(r.status)}">${P.escapeHtml(label(r.status))}</span>
            <div class="ion-muted">${P.escapeHtml(t('rrLine', fmtDate(r.finishedAt), IS.plural('cntRow', r.rowCount || 0)))}</div>
          </div>
          <button type="button" class="ion-btn secondary rr-csv" ${r.storedRowCount ? '' : 'disabled'}>${P.escapeHtml(t('ppExportCsv'))}</button>
          <button type="button" class="ion-btn secondary rr-jsonl" ${r.storedRowCount ? '' : 'disabled'}>${P.escapeHtml(t('exportJsonlButton'))}</button>
          <button type="button" class="ion-btn secondary rr-tsv" ${r.storedRowCount ? '' : 'disabled'}>${P.escapeHtml(t('exportCopyTsv'))}</button>
        </div>`
      )
      .join('');
    for (const row of list.querySelectorAll('.ion-recent-run')) {
      const id = row.dataset.runId;
      row.querySelector('.rr-csv').addEventListener('click', () => P.exportRecentRun(id, 'csv'));
      row.querySelector('.rr-jsonl').addEventListener('click', () => P.exportRecentRun(id, 'jsonl'));
      row.querySelector('.rr-tsv').addEventListener('click', () => P.exportRecentRun(id, 'tsv'));
    }
    return runs;
  };

  // Eksport wpisu historii (te same kolumny co w Ustawieniach: prepareRows).
  P.exportRecentRun = async function exportRecentRun(id, format) {
    const run = IS.History ? await IS.History.getRun(id) : null;
    if (!run || !run.rows || !run.rows.length) return null;
    const includeSource = !run.meta.batch || run.meta.batch.includeSource !== false;
    const prepared = IS.Export.prepareRows(run.rows, { includeSource });
    const name = run.meta.recipeName || run.meta.hostname || 'ionscrape';
    if (format === 'tsv') return P.copyRowsTsv(prepared, P.qs('#export-status'));
    if (format === 'csv') IS.Export.exportCsv(prepared.rows, prepared.columns, name);
    else if (format === 'jsonl') IS.Export.exportJsonl(prepared.rows, name);
    return prepared;
  };

  P.bindRecentRuns = function bindRecentRuns() {
    for (const b of document.querySelectorAll('[data-ion-options]')) {
      b.addEventListener('click', () => P.openOptions(b.dataset.ionOptions || ''));
    }
    const box = P.qs('#recent-runs');
    if (box) box.addEventListener('toggle', () => box.open && P.renderRecentRuns());
    // Zakończony przebieg (z panelu albo w tle) → odśwież listę.
    chrome.runtime.onMessage.addListener((message) => {
      if (!message || message.type !== MSG.TASK_UPDATE || !message.task) return;
      if (P.Tasks && P.Tasks.FINAL && P.Tasks.FINAL.includes(message.task.status) && !message.task.parentId) {
        setTimeout(() => P.renderRecentRuns(), 50);
      }
    });
    // Panel otwarty = użytkownik widzi wynik: zgaś „✓” na ikonie (alerty zostają).
    P.sendToBackground({ type: MSG.RUN_BADGE_SEEN });
  };
})();
