/*
 * IonScrape — Ustawienia: lista alertów danych (z odrzucaniem) i migawki
 * diagnostyczne HTML (przegląd, pobranie, usunięcie, budżet). v0.1.39.
 *
 * Dane: shared/dataAlerts.js i shared/diagSnapshots.js (chrome.storage.local).
 * Po odrzuceniu alertu strona prosi service worker o odświeżenie badge
 * (ALERTS_CHANGED); badge da się też ustawić stąd bezpośrednio.
 */
(function () {
  const A = IonScrape.DataAlerts;
  const D = IonScrape.DiagSnapshots;
  const t = (k, ...a) => IonScrape.t(k, ...a);

  function escapeHtml(str) {
    return String(str ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function formatDate(ts) {
    return ts ? new Date(ts).toLocaleString(IonScrape.dateLocale()) : '—';
  }

  function notifyBackground() {
    try {
      chrome.runtime.sendMessage({ type: IonScrape.MSG.ALERTS_CHANGED }, () => void chrome.runtime.lastError);
    } catch {
      /* service worker uśpiony — badge odświeży się przy następnym przebiegu */
    }
    // Strona rozszerzenia też ma chrome.action — ustawiamy od razu.
    return A.updateBadge(chrome);
  }

  // ---------- Alerty ----------

  async function renderAlerts() {
    const container = document.getElementById('alerts-list');
    if (!container) return;
    const showDismissed = !!(document.getElementById('alerts-show-dismissed') || {}).checked;
    const all = await A.listAlerts();
    const list = showDismissed ? all : A.activeAlerts(all);
    if (!list.length) {
      container.innerHTML = `<div class="ion-empty-state">${escapeHtml(t('alertsEmpty'))}</div>`;
      return;
    }
    container.innerHTML = '';
    for (const a of list) {
      const row = document.createElement('div');
      row.className = `ion-alert-row ion-alert-${a.severity}${a.dismissed ? ' ion-alert-dismissed' : ''}`;
      row.dataset.alertId = a.id;
      row.innerHTML = `
        <div class="ion-task-main">
          <strong>${a.severity === 'error' ? '⛔' : '⚠️'} ${escapeHtml(a.recipeName || a.hostname || t('opUnnamed'))}</strong>
          ${a.count > 1 ? `<span class="ion-badge">${escapeHtml(t('alertsCount', a.count))}</span>` : ''}
          ${a.isNew ? `<span class="ion-badge">${escapeHtml(t('alertsNew'))}</span>` : ''}
          <span class="ion-muted">${formatDate(a.lastAt)}</span>
          <div class="ion-wrap-anywhere ion-alert-message">${escapeHtml(a.message)}</div>
          <div class="ion-muted">${escapeHtml(a.code)}</div>
        </div>
        <div class="ion-task-actions">
          ${a.dismissed ? '' : `<button class="ion-btn secondary btn-alert-dismiss" type="button">${escapeHtml(t('alertsDismiss'))}</button>`}
        </div>`;
      const btn = row.querySelector('.btn-alert-dismiss');
      if (btn) btn.addEventListener('click', () => dismissOne(a));
      container.appendChild(row);
    }
  }

  // Odrzucenie alertu z „Cofnij” (v0.1.46): wraca ten sam rekord (to samo id).
  async function dismissOne(alert) {
    const original = JSON.parse(JSON.stringify(alert));
    await A.dismiss(alert.id);
    await notifyBackground();
    await renderAlerts();
    return window.IonLayout.undoToast(
      t('alertsDismissed', original.recipeName || original.hostname || t('opUnnamed')),
      async () => {
        const res = await A.restoreAlert(original);
        await notifyBackground();
        await renderAlerts();
        return res.ok ? res : { ok: false, error: t('opUndoFailed') };
      },
      { restoredMessage: t('alertsRestored') }
    );
  }

  // Usunięcie migawki z „Cofnij”: ten sam wpis i HTML (to samo id).
  async function deleteSnapshot(id) {
    const snap = await D.get(id);
    if (!snap) return null;
    await D.remove(id);
    await renderSnapshots();
    return window.IonLayout.undoToast(
      t('snapDeleted', snap.meta.recipeName || snap.meta.title || t('opUnnamed')),
      async () => {
        const res = await D.restore(snap);
        await renderSnapshots();
        return res.ok ? res : { ok: false, error: t('opUndoFailed') };
      },
      { restoredMessage: t('snapRestored') }
    );
  }

  async function dismissAll() {
    await A.dismissAll();
    await notifyBackground();
    await renderAlerts();
  }

  // ---------- Migawki ----------

  async function renderSnapshotSettings() {
    const s = await D.getSettings();
    const el = (id) => document.getElementById(id);
    if (!el('snap-enabled')) return;
    el('snap-enabled').checked = s.snapshots;
    el('snap-max-count').value = s.maxCount;
    el('snap-max-kb').value = Math.round(s.maxBytesPerSnapshot / 1024);
    el('snap-total-kb').value = Math.round(s.totalBytes / 1024);
    // Walidacja inline (options.js → IonLayout.Validate): wartości z renderu.
    if (window.IonOptionsValidation) window.IonOptionsValidation.refresh();
  }

  async function saveSnapshotSettings() {
    const el = (id) => document.getElementById(id);
    await D.saveSettings({
      snapshots: el('snap-enabled').checked,
      maxCount: el('snap-max-count').value,
      maxBytesPerSnapshot: (parseInt(el('snap-max-kb').value, 10) || 200) * 1024,
      totalBytes: (parseInt(el('snap-total-kb').value, 10) || 1024) * 1024,
    });
    await renderSnapshotSettings();
    await renderSnapshots();
  }

  async function renderSnapshots() {
    const container = document.getElementById('snapshots-list');
    if (!container) return;
    const [list, settings, usage] = [await D.list(), await D.getSettings(), await D.usage()];
    const usageEl = document.getElementById('snapshots-usage');
    if (usageEl) usageEl.textContent = t('snapUsage', usage.count, Math.round(usage.bytes / 1024), Math.round(settings.totalBytes / 1024));
    if (!list.length) {
      container.innerHTML = `<div class="ion-empty-state">${escapeHtml(t('snapEmpty'))}</div>`;
      return;
    }
    container.innerHTML = '';
    for (const m of list) {
      const row = document.createElement('div');
      row.className = 'ion-snapshot-row';
      row.dataset.snapshotId = m.id;
      row.innerHTML = `
        <div class="ion-task-main">
          <strong>${escapeHtml(m.recipeName || m.title || t('opUnnamed'))}</strong>
          <span class="ion-muted">${formatDate(m.at)} · ${Math.round((m.bytes || 0) / 1024)} KB${m.truncated ? ` · ${escapeHtml(t('snapTruncated'))}` : ''}</span>
          <div class="ion-muted ion-wrap-anywhere">${escapeHtml(m.url)}</div>
          <div class="ion-wrap-anywhere">${escapeHtml(m.reason)}</div>
        </div>
        <div class="ion-task-actions">
          <button class="ion-btn secondary btn-snap-download" type="button">${escapeHtml(t('snapDownload'))}</button>
          <button class="ion-btn danger btn-snap-delete" type="button">${escapeHtml(t('snapDelete'))}</button>
        </div>`;
      row.querySelector('.btn-snap-download').addEventListener('click', () => downloadSnapshot(m.id));
      row.querySelector('.btn-snap-delete').addEventListener('click', () => deleteSnapshot(m.id));
      container.appendChild(row);
    }
  }

  async function downloadSnapshot(id) {
    const snap = await D.get(id);
    if (!snap) return;
    const date = new Date(snap.meta.at || Date.now()).toISOString().slice(0, 16).replace(/[:T]/g, '-');
    const name = `ionscrape-migawka-${IonScrape.Export.safeFilenamePart(snap.meta.recipeName || snap.meta.title)}-${date}.html`;
    // Migawka nie zawiera skryptów (usunięte w content scripcie) — to statyczny dokument do wglądu.
    IonScrape.Export.downloadBlob(new Blob([snap.html], { type: 'text/html;charset=utf-8' }), name);
  }

  async function clearSnapshots() {
    await D.clearAll();
    await renderSnapshots();
  }

  document.addEventListener('DOMContentLoaded', () => {
    // options.js wstawia szablon w DOMContentLoaded — czekamy na następny takt.
    setTimeout(async () => {
      const on = (id, ev, fn) => {
        const el = document.getElementById(id);
        if (el) el.addEventListener(ev, fn);
      };
      on('btn-alerts-dismiss-all', 'click', dismissAll);
      on('alerts-show-dismissed', 'change', renderAlerts);
      on('btn-snap-save', 'click', saveSnapshotSettings);
      const snapClear = document.getElementById('btn-snap-clear');
      // Zbiorczo: potwierdzenie bez „Cofnij” — wprost „nieodwracalne”.
      if (snapClear && window.IonLayout && IonLayout.confirmClick) IonLayout.confirmClick(snapClear, clearSnapshots, { confirmLabel: t('opConfirmIrreversible') });
      else on('btn-snap-clear', 'click', clearSnapshots);
      await renderAlerts();
      await renderSnapshotSettings();
      await renderSnapshots();
    }, 0);
    chrome.runtime.onMessage.addListener((message) => {
      if (message && message.type === IonScrape.MSG.TASK_UPDATE && message.task && IonScrape.Tasks.FINAL.includes(message.task.status)) {
        renderAlerts();
        renderSnapshots();
      }
    });
  });

  window.IonOptionsAlerts = { renderAlerts, renderSnapshots, renderSnapshotSettings, saveSnapshotSettings, downloadSnapshot, dismissAll, dismissOne, deleteSnapshot, clearSnapshots };
})();
