/*
 * IonScrape — wspólny widok importu/eksportu przepisów (panel przepisów
 * i strona Ustawień). Logika walidacji i scalania: shared/recipeTransfer.js.
 *
 * Napisy: shared/strings.js (klucze rt*). Wszystko lokalnie — plik jest
 * czytany w przeglądarce, a eksport zapisywany przez chrome.downloads.
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};

  function t(key, ...subs) {
    return global.IonScrape.t(key, ...subs);
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function readFileText(file) {
    const RT = global.IonScrape.RecipeTransfer;
    if (!file) return Promise.reject(new Error(t('rtErrorNoFile')));
    if (file.size > RT.MAX_BYTES) return Promise.reject(new Error(t('rtErrorTooLarge', Math.round(RT.MAX_BYTES / 1024 / 1024))));
    if (typeof file.text === 'function') return file.text();
    return new Promise((resolve, reject) => {
      const reader = new (global.FileReader || FileReader)();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(reader.error);
      reader.readAsText(file);
    });
  }

  // Zapisuje plik .json z wybranymi przepisami. Zwraca nazwę pliku.
  function exportEntries(entries, { now = Date.now() } = {}) {
    const RT = global.IonScrape.RecipeTransfer;
    const ID = global.IonScrape.ImageDownload;
    let version = '';
    try {
      version = chrome.runtime.getManifest().version;
    } catch {
      /* brak manifestu w testach */
    }
    const data = RT.buildExport(entries, { now, generator: `IonScrape ${version}`.trim() });
    const base = (ID ? ID.slug(RT.exportFilename(entries, now), 80) : t('opRtFileBase')) || t('opRtFileBase');
    const filename = `${base}.json`;
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
    global.IonScrape.Export.downloadBlob(blob, filename);
    return filename;
  }

  function conflictText(c) {
    if (!c) return t('rtNoConflict');
    return c.type === 'id' ? t('rtConflictId', c.existingName || c.existingId) : t('rtConflictName', c.existingName);
  }

  // Podgląd importu z wyborem decyzji per przepis. onApply(decisions).
  function renderPreview(container, parsed, { onApply, onCancel } = {}) {
    container.innerHTML = '';
    container.style.display = '';
    if (!parsed.ok) {
      container.innerHTML = `<div class="ion-error-text rt-error">⚠️ ${escapeHtml(parsed.error)}</div>`;
      return;
    }
    const conflicts = parsed.items.filter((i) => i.conflict).length;
    const wrap = document.createElement('div');
    wrap.className = 'ion-rt-preview';
    wrap.innerHTML = `
      <div class="rt-summary">${escapeHtml(t('rtSummary', IonScrape.plural('cntRecipe', parsed.items.length), conflicts, parsed.rejected.length))}</div>
      <div class="ion-muted rt-safety">${escapeHtml(t('rtSafetyNote'))}</div>
      <ul class="rt-items"></ul>
      ${parsed.rejected.length ? `<details class="rt-rejected"><summary>${escapeHtml(t('rtRejectedTitle', parsed.rejected.length))}</summary><ul>${parsed.rejected.map((r) => `<li>#${r.index + 1}: ${escapeHtml(r.reason)}</li>`).join('')}</ul></details>` : ''}
      ${(parsed.warnings || []).length ? `<ul class="rt-warnings ion-muted">${parsed.warnings.map((w) => `<li>⚠️ ${escapeHtml(w.message)}</li>`).join('')}</ul>` : ''}
      <div class="ion-field-row">
        <button class="ion-btn rt-apply" type="button">${escapeHtml(t('rtApplyButton'))}</button>
        <button class="ion-btn secondary rt-cancel" type="button">${escapeHtml(t('rtCancelButton'))}</button>
      </div>`;
    const ul = wrap.querySelector('.rt-items');
    for (const item of parsed.items) {
      const li = document.createElement('li');
      li.className = 'rt-item';
      li.dataset.index = String(item.index);
      const opts = item.conflict
        ? [['skip', t('rtDecisionSkip')], ['overwrite', t('rtDecisionOverwrite')], ['keepBoth', t('rtDecisionKeepBoth')]]
        : [['import', t('rtDecisionImport')], ['skip', t('rtDecisionSkip')]];
      li.innerHTML = `
        <span class="rt-name"><strong>${escapeHtml(item.recipe.name)}</strong> <span class="ion-muted">· ${escapeHtml(item.hostname)}</span></span>
        <span class="rt-conflict ${item.conflict ? 'ion-error-text' : 'ion-muted'}">${escapeHtml(conflictText(item.conflict))}</span>
        <select class="rt-decision">${opts.map(([v, l]) => `<option value="${v}">${escapeHtml(l)}</option>`).join('')}</select>`;
      ul.appendChild(li);
    }
    wrap.querySelector('.rt-apply').addEventListener('click', () => {
      const decisions = {};
      for (const li of ul.querySelectorAll('.rt-item')) decisions[li.dataset.index] = li.querySelector('.rt-decision').value;
      if (onApply) onApply(decisions);
    });
    wrap.querySelector('.rt-cancel').addEventListener('click', () => {
      container.innerHTML = '';
      if (onCancel) onCancel();
    });
    container.appendChild(wrap);
  }

  // Pełny przepływ importu: plik → walidacja → podgląd → zapis.
  // Zwraca Promise rozwiązywany po zapisie (wynik applyImport) albo null.
  async function importFromFile(file, container, { onDone } = {}) {
    const RT = global.IonScrape.RecipeTransfer;
    const Storage = global.IonScrape.Storage;
    let text;
    try {
      text = await readFileText(file);
    } catch (err) {
      renderPreview(container, { ok: false, error: (err && err.message) || String(err), items: [], rejected: [] });
      return null;
    }
    const existing = await Storage.getAllRecipes();
    const parsed = RT.parseImport(text, { existing });
    if (!parsed.ok) {
      renderPreview(container, parsed);
      return null;
    }
    return new Promise((resolve) => {
      renderPreview(container, parsed, {
        onCancel: () => resolve(null),
        onApply: async (decisions) => {
          const current = await Storage.getAllRecipes();
          const result = RT.applyImport(current, parsed, decisions);
          await Storage.set(Storage.KEYS.RECIPES, result.all);
          // Nadpisany przepis: stara linia bazowa diff nie pasuje do nowej konfiguracji.
          if (global.IonScrape.History) {
            for (const it of result.imported) if (it.replacedId) await global.IonScrape.History.clearBaseline(it.replacedId);
          }
          // Nadpisany przepis traci też zapisaną wartość nagłówka webhooka —
          // import nie przenosi webhooka i nie może „odziedziczyć” sekretu.
          if (global.IonScrape.Webhook) {
            for (const it of result.imported) if (it.replacedId) await global.IonScrape.Webhook.removeSecret(it.replacedId);
          }
          container.innerHTML = `<div class="ion-muted rt-done">${escapeHtml(t('rtDone', result.imported.length, result.skipped))}</div>`;
          if (onDone) await onDone(result);
          resolve(result);
        },
      });
    });
  }

  global.IonScrape.RecipeTransferView = { readFileText, exportEntries, renderPreview, importFromFile };
})(typeof window !== 'undefined' ? window : self);
