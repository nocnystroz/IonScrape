/*
 * IonScrape — logika strony ustawień: Whitelist Manager, zapisane przepisy
 * (z harmonogramem, trybem diff i "uruchom teraz"), zadania w tle oraz
 * historia przebiegów (przegląd, eksport, usuwanie, retencja).
 *
 * Strona tylko CZYTA stan zadań/historii z chrome.storage i wysyła
 * polecenia do service workera — samo scrapowanie odbywa się w tle.
 */
(function () {
  const Storage = IonScrape.Storage;
  const Permissions = IonScrape.Permissions;
  const MSG = IonScrape.MSG;
  const Tasks = IonScrape.Tasks;
  const History = IonScrape.History;

  const t = (k, ...a) => IonScrape.t(k, ...a);
  // Etykiety źródła uruchomienia (kody → klucze napisów; tłumaczone w chwili użycia).
  const SOURCE_KEYS = {
    manual: 'opSrcManual',
    rerun: 'opSrcRerun',
    schedule: 'opSrcSchedule',
    batch: 'opSrcBatch',
    extractor: 'historySourceExtractor',
    automation: 'historySourceAutomation',
  };
  function sourceLabel(source) {
    return SOURCE_KEYS[source] ? t(SOURCE_KEYS[source]) : source;
  }
  const MAX_TASKS_SHOWN = 15;

  // Spis sekcji (v0.1.45): Ustawienia mają 9 kart — linki-kotwice na górze
  // (przyklejone przy przewijaniu w trybie pełnej karty). Sekcje dostają
  // nagłówki h2 dla czytników ekranu (nawigacja po nagłówkach).
  function buildSectionNav(mainSlot) {
    const nav = document.createElement('nav');
    nav.className = 'ion-opt-nav';
    nav.setAttribute('aria-label', t('opNavLabel'));
    let i = 0;
    for (const card of mainSlot.querySelectorAll(':scope > .ion-card')) {
      const title = card.querySelector('.ion-section-title');
      if (!title) continue;
      i++;
      if (!card.id) card.id = `opt-section-${i}`;
      title.setAttribute('role', 'heading');
      title.setAttribute('aria-level', '2');
      const a = document.createElement('a');
      a.href = `#${card.id}`;
      a.textContent = title.textContent.split(' — ')[0].replace(/\s*\(.*\)\s*$/, '');
      nav.appendChild(a);
    }
    mainSlot.insertBefore(nav, mainSlot.firstChild);
  }

  function revealHashSection() {
    const id = decodeURIComponent(String(location.hash || '').replace(/^#/, ''));
    if (!id || !/^[a-z0-9-]+$/i.test(id)) return null;
    const card = document.getElementById(id);
    if (!card || !card.classList.contains('ion-card')) return null;
    if (typeof card.scrollIntoView === 'function') card.scrollIntoView({ block: 'start' });
    const title = card.querySelector('.ion-section-title');
    if (title) {
      title.setAttribute('tabindex', '-1');
      if (typeof title.focus === 'function') title.focus();
    }
    return card;
  }

  document.addEventListener('DOMContentLoaded', async () => {
    // brand: logo ion301 w nagłówku Ustawień (lokalny plik assets/, v0.1.47).
    const mainSlot = IonLayout.init({ title: t('opPageTitle'), brand: true });
    const tpl = document.getElementById('app-template');
    mainSlot.appendChild(tpl.content.cloneNode(true));

    document.getElementById('btn-add-domain').addEventListener('click', onAddDomain);
    document.getElementById('new-domain-input').addEventListener('keydown', (e) => {
      // Enter = kliknięcie przycisku (ta sama blokada walidacji co mysz).
      if (e.key === 'Enter') document.getElementById('btn-add-domain').click();
    });
    document.getElementById('btn-save-retention').addEventListener('click', onSaveRetention);
    // Operacje zbiorcze: potwierdzenie bez „Cofnij” — wprost „nieodwracalne”.
    IonLayout.confirmClick(document.getElementById('btn-clear-history'), onClearHistory, { confirmLabel: t('opConfirmIrreversible') });
    document.getElementById('btn-wipe-all').addEventListener('click', onWipeAll);
    // Cały dokument: <title>, nagłówek, treść szablonu i <html lang>.
    IonScrape.applyStrings(document);
    buildSectionNav(mainSlot);
    // Link głęboki z panelu (v0.1.47: options.html#history-card itd.) —
    // treść powstaje z szablonu PO załadowaniu, więc przewijamy sami.
    revealHashSection();
    window.addEventListener('hashchange', revealHashSection);
    window.IonOptionsValidation = mountValidation(mainSlot);
    // Import/eksport przepisów (shared/recipeTransfer.js + recipeTransferView.js)
    document.getElementById('btn-export-all-recipes').addEventListener('click', () => exportRecipes(false));
    document.getElementById('btn-export-selected-recipes').addEventListener('click', () => exportRecipes(true));
    document.getElementById('btn-import-recipes').addEventListener('click', () => document.getElementById('recipes-import-file').click());
    document.getElementById('recipes-import-file').addEventListener('change', (e) => importRecipes(e.target));

    // Postęp zadań na żywo (rozgłaszany przez service worker).
    chrome.runtime.onMessage.addListener((message) => {
      if (!message || message.type !== MSG.TASK_UPDATE) return;
      scheduleTasksRender();
      if (message.task && Tasks.FINAL.includes(message.task.status)) {
        renderHistory();
        renderRecipes();
      }
    });

    await renderDomains();
    await renderBroadAccess();
    await renderTasks();
    await renderRecipes();
    await renderWebhooks();
    // „🧩 Warstwa nad stroną” (v0.1.43) — options/annotationsView.js.
    if (window.IonAnnotationsView) {
      window.IonAnnotationsView.bind();
      await window.IonAnnotationsView.render();
    }
    await renderRetention();
    await renderHistory();
  });

  // Walidacja inline (v0.1.46): limity z shared/history.js i shared/diagSnapshots.js,
  // adres domeny przez Permissions.originsForHostname — bez własnych reguł.
  function mountValidation(mainSlot) {
    const HL = History.LIMITS;
    const DL = IonScrape.DiagSnapshots.LIMITS;
    const V = IonLayout.Validate;
    const kb = { scale: 1024, unit: t('unitKb') };
    const $ = (id) => document.getElementById(id);
    return V.form(mainSlot, {
      fields: [
        ['#ret-max-runs', V.fromLimits(HL.maxRuns)],
        ['#ret-max-age', V.fromLimits(HL.maxAgeDays, { unit: t('unitDays') })],
        ['#ret-max-rows', V.fromLimits(HL.maxRowsPerRun)],
        ['#snap-max-count', V.fromLimits(DL.maxCount)],
        ['#snap-max-kb', V.fromLimits(DL.maxBytesPerSnapshot, kb)],
        ['#snap-total-kb', V.fromLimits(DL.totalBytes, kb)],
        ['#new-domain-input', { kind: 'text', check: (raw) => (raw && !Permissions.originsForHostname(raw).length ? t('opDomainInvalid') : null) }],
        ...IonScrape.ScheduleForm.validationFields(),
      ],
      actions: [
        { el: $('btn-save-retention'), scope: [$('ret-max-runs').closest('.ion-field-row')] },
        { el: $('btn-snap-save'), scope: [$('snap-max-count').closest('.ion-field-row')] },
        { el: $('btn-add-domain'), scope: [$('new-domain-input').closest('.ion-add-domain-row')] },
      ],
    });
  }

  function escapeHtml(str) {
    return String(str ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function formatDate(ts) {
    return ts ? new Date(ts).toLocaleString(IonScrape.uiLang && IonScrape.uiLang() === 'en' ? 'en-US' : 'pl-PL') : '—';
  }

  function sendToBackground(message) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(message, (res) => {
          void chrome.runtime.lastError;
          resolve(res || null);
        });
      } catch {
        resolve(null);
      }
    });
  }

  // ---------- Domeny (whitelist) ----------

  // Webhooki (v0.1.41, webhooksView.js) — zmiana odświeża też whitelistę (znaczek „webhook”).
  async function renderWebhooks() {
    if (!window.IonWebhooksView) return [];
    return window.IonWebhooksView.render({ onChange: renderDomains });
  }

  // Opcjonalny tryb „Zezwól na wszystkie strony” (v0.1.48, shared/broadAccess.js):
  // status, włączenie z potwierdzeniem i cofnięcie (tylko szerokie wzorce).
  async function renderBroadAccess() {
    const slot = document.getElementById('broad-access-slot');
    if (!slot || !IonScrape.BroadAccess) return;
    await IonScrape.BroadAccess.mountSettings(slot, { onChange: renderDomains });
  }

  async function renderDomains() {
    const container = document.getElementById('domains-list');
    const domains = await Storage.getDomains();
    const webhookHosts = window.IonWebhooksView ? await window.IonWebhooksView.webhookHostnames() : new Set();
    // Decyzja (c), v0.1.48: whitelist pokazuje tylko KONKRETNE domeny.
    // Szeroki wzorzec („*”, np. z wersji sprzed filtra w workerze) nie jest
    // domeną — jego status pokazuje osobny blok „Dostęp do wszystkich stron”.
    const entries = Object.entries(domains).filter(([hostname]) => !String(hostname).includes('*'));
    if (!entries.length) {
      container.innerHTML = `<div class="ion-empty-state">${escapeHtml(t('opDomainsEmpty'))}</div>`;
      return;
    }
    container.innerHTML = '';
    for (const [hostname, info] of entries) {
      const row = document.createElement('div');
      row.className = 'ion-domain-row';
      row.innerHTML = `
        <span>${escapeHtml(hostname)}<span class="ion-badge ${info.active ? 'active' : 'inactive'}">${escapeHtml(info.active ? t('opDomainActive') : t('opDomainRevoked'))}</span>${webhookHosts.has(hostname) ? `<span class="ion-badge webhook" title="${escapeHtml(t('opWebhookBadgeTitle'))}">${escapeHtml(IonScrape.t('whDomainBadge'))}</span>` : ''}</span>
        <button class="ion-btn danger btn-remove-domain" type="button">${escapeHtml(t('opDomainRemove'))}</button>
      `;
      IonLayout.confirmClick(row.querySelector('.btn-remove-domain'), () => onRemoveDomain(hostname, info.origin));
      container.appendChild(row);
    }
  }

  async function onAddDomain() {
    const input = document.getElementById('new-domain-input');
    const errorEl = document.getElementById('add-domain-error');
    errorEl.textContent = '';
    const hostname = input.value.trim();
    if (!hostname) return;
    const origins = Permissions.originsForHostname(hostname);
    if (!origins.length) {
      errorEl.textContent = t('opDomainInvalid');
      return;
    }
    // Wywołanie bezpośrednio w handlerze kliknięcia — zachowuje user-gesture
    // wymagany przez chrome.permissions.request.
    const granted = await Permissions.request(origins);
    if (!granted) return;
    const clean = hostname.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    await Storage.addDomain(clean, origins[0]);
    input.value = '';
    await renderDomains();
  }

  async function onRemoveDomain(hostname, origin) {
    await Permissions.remove([origin]);
    // Spróbuj usunąć też wariant http/https drugiego protokołu, jeśli istnieje.
    const alt = origin.startsWith('https://') ? origin.replace('https://', 'http://') : origin.replace('http://', 'https://');
    await Permissions.remove([alt]);
    await Storage.deactivateDomain(hostname);
    await renderDomains();
  }

  // ---------- Zadania w tle ----------

  let tasksTimer = null;
  function scheduleTasksRender() {
    clearTimeout(tasksTimer);
    tasksTimer = setTimeout(renderTasks, 200);
  }

  async function renderTasks() {
    const container = document.getElementById('tasks-list');
    if (!container) return;
    // Zadania-dzieci partii (pojedyncze URL-e) pokazuje sama partia.
    const tasks = (await Tasks.listTasks()).filter((t) => !t.parentId).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).slice(0, MAX_TASKS_SHOWN);
    if (!tasks.length) {
      container.innerHTML = `<div class="ion-empty-state">${escapeHtml(t('opTasksEmpty'))}</div>`;
      return;
    }
    container.innerHTML = '';
    for (const task of tasks) {
      const summary = Tasks.summarize(task);
      const row = document.createElement('div');
      row.className = 'ion-task-row';
      row.dataset.taskId = task.id;
      const active = Tasks.isActive(task);
      row.innerHTML = `
        <div class="ion-task-main">
          <strong>${escapeHtml(task.recipeName || task.hostname || t('opUnnamed'))}</strong>
          <span class="ion-badge ion-status-${escapeHtml(task.status)}">${escapeHtml(Tasks.STATUS_LABELS[task.status] || task.status)}</span>
          <span class="ion-muted">${escapeHtml(sourceLabel(task.source))} · ${formatDate(task.createdAt)}</span>
          <div class="ion-muted ion-wrap-anywhere">${escapeHtml(Tasks.describe(summary))}</div>
        </div>
        <div class="ion-task-actions">
          ${task.status === 'running' || task.status === 'queued' ? `<button class="ion-btn secondary btn-task-pause" type="button">${escapeHtml(t('opTaskPause'))}</button>` : ''}
          ${task.status === 'paused' ? `<button class="ion-btn secondary btn-task-resume" type="button">${escapeHtml(t('opTaskResume'))}</button>` : ''}
          ${active ? `<button class="ion-btn danger btn-task-cancel" type="button">${escapeHtml(t('opTaskCancel'))}</button>` : ''}
        </div>`;
      const bind = (sel, action) => {
        const btn = row.querySelector(sel);
        if (btn)
          btn.addEventListener('click', async () => {
            btn.disabled = true;
            await sendToBackground({ type: MSG.TASK_CONTROL, taskId: task.id, action });
            await renderTasks();
          });
      };
      bind('.btn-task-pause', 'pause');
      bind('.btn-task-resume', 'resume');
      bind('.btn-task-cancel', 'cancel');
      container.appendChild(row);
    }
  }

  // ---------- Przepisy ----------

  async function renderRecipes() {
    const container = document.getElementById('recipes-list');
    const all = await Storage.getAllRecipes();
    const domains = Object.keys(all).filter((d) => (all[d] || []).length);
    if (!domains.length) {
      container.innerHTML = `<div class="ion-empty-state">${escapeHtml(t('opRecipesEmpty'))}</div>`;
      return;
    }
    container.innerHTML = '';
    for (const hostname of domains) {
      const group = document.createElement('div');
      group.className = 'ion-recipe-domain-group';
      group.innerHTML = `<h4>${escapeHtml(hostname)}</h4>`;
      for (const raw of all[hostname]) {
        const recipe = IonScrape.RecipeSchema.normalize(JSON.parse(JSON.stringify(raw)));
        const row = document.createElement('div');
        row.className = 'ion-recipe-row ion-recipe-row-wrap';
        row.dataset.recipeId = recipe.id;
        const extras = [];
        if (recipe.pagination && recipe.pagination.enabled) extras.push(t('opExtraPagination'));
        if (recipe.detail && recipe.detail.enabled) extras.push(t('opExtraDetail'));
        if (recipe.diff && recipe.diff.enabled) extras.push(t('opExtraDiff'));
        if (recipe.automation && (recipe.automation.steps || []).length) {
          const n = IonScrape.Automation ? IonScrape.Automation.countSteps(recipe.automation.steps) : recipe.automation.steps.length;
          extras.push(t(recipe.automation.enabled ? 'opExtraAutomation' : 'opExtraAutomationOff', IonScrape.plural('cntStep', n)));
        }
        const withList = !!(recipe.urlList && recipe.urlList.enabled && recipe.urlList.urls.length);
        if (withList) extras.push(t('recipeExtraUrlList', recipe.urlList.urls.length));
        const runnable = !!recipe.startUrl || withList;
        row.innerHTML = `
          <label class="ion-rt-select" title="${escapeHtml(t('rtExportSelectTitle'))}"><input type="checkbox" class="recipe-export-cb" value="${escapeHtml(recipe.id)}" /></label>
          <span>${escapeHtml(recipe.name || t('opUnnamed'))} — ${recipe.source === 'table' ? escapeHtml(t('recipeExtraTable')) : escapeHtml(IonScrape.plural('cntField', recipe.fields.length))}${extras.length ? ', ' + escapeHtml(extras.join(', ')) : ''}
            <span class="ion-muted"> · ⏱ ${escapeHtml(IonScrape.Schedule.describe(recipe.schedule))}</span></span>
          <span class="ion-recipe-actions">
            <button class="ion-btn secondary btn-run-recipe" type="button" ${runnable ? '' : `disabled title="${escapeHtml(t('opRunNoStartUrl'))}"`}>${escapeHtml(t('opRunNow'))}</button>
            <button class="ion-btn secondary btn-edit-schedule" type="button">${escapeHtml(t('opEditSchedule'))}</button>
            <button class="ion-btn danger btn-remove-recipe" type="button">${escapeHtml(t('opRemove'))}</button>
          </span>
          <div class="ion-schedule-slot" style="display:none; flex-basis:100%;"></div>
        `;
        row.querySelector('.btn-remove-recipe').addEventListener('click', () => onDeleteRecipe(hostname, recipe.id));
        row.querySelector('.btn-run-recipe').addEventListener('click', async () => {
          const res = await sendToBackground({ type: MSG.RECIPE_RUN_NOW, hostname, recipeId: recipe.id });
          const status = document.getElementById('recipes-status');
          status.textContent = !res || res.error ? `⚠️ ${(res && res.error) || t('opNoSwResponse')}` : t('opRunStarted', recipe.name);
          await renderTasks();
        });
        row.querySelector('.btn-edit-schedule').addEventListener('click', () => toggleScheduleEditor(row, hostname, recipe));
        group.appendChild(row);
      }
      container.appendChild(group);
    }
  }

  // Usunięcie przepisu z „Cofnij” (v0.1.46, okno IonLayout.UNDO_MS): wraca
  // ten sam obiekt (to samo id) na tę samą pozycję i jego linia bazowa diff.
  // Wartość nagłówka webhooka jest usuwana celowo i NIE wraca (komunikat to mówi).
  async function onDeleteRecipe(hostname, recipeId) {
    const all = await Storage.getAllRecipes();
    const list = all[hostname] || [];
    const index = list.findIndex((r) => r.id === recipeId);
    if (index < 0) return null;
    const original = list[index];
    const baseline = await History.getBaseline(recipeId);
    const secrets = await Storage.get(Storage.KEYS.WEBHOOK_SECRETS, {});
    const hadSecret = !!(secrets && Object.prototype.hasOwnProperty.call(secrets, recipeId));
    await Storage.deleteRecipe(hostname, recipeId);
    await History.clearBaseline(recipeId);
    await sendToBackground({ type: MSG.SCHEDULES_CHANGED });
    await renderRecipes();
    await renderWebhooks();
    const name = original.name || t('opUnnamed');
    return IonLayout.undoToast(
      hadSecret ? t('opRecipeDeletedSecret', name) : t('ppRecipeDeleted', name),
      async () => {
        const res = await Storage.restoreRecipe(hostname, original, index);
        if (!res.ok) return { ok: false, error: t('opUndoFailed') };
        if (baseline) await History.saveBaseline(recipeId, baseline);
        await sendToBackground({ type: MSG.SCHEDULES_CHANGED });
        await renderRecipes();
        await renderWebhooks();
        return res;
      },
      { restoredMessage: hadSecret ? t('opRecipeRestoredNoSecret', name) : t('ppRecipeRestored', name) }
    );
  }

  function toggleScheduleEditor(row, hostname, recipe) {
    const slot = row.querySelector('.ion-schedule-slot');
    if (slot.style.display !== 'none') {
      slot.style.display = 'none';
      slot.innerHTML = '';
      return;
    }
    slot.style.display = '';
    const form = IonScrape.ScheduleForm.mount(slot, recipe);
    const save = document.createElement('button');
    save.type = 'button';
    save.className = 'ion-btn btn-save-schedule';
    save.textContent = t('opScheduleSave');
    save.addEventListener('click', async () => {
      const { schedule, diff } = IonScrape.ScheduleForm.read(form, recipe);
      const list = await Storage.getRecipesForDomain(hostname);
      const stored = list.find((r) => r.id === recipe.id);
      if (!stored) return;
      stored.schedule = schedule;
      stored.diff = diff;
      await Storage.saveRecipe(hostname, stored);
      await sendToBackground({ type: MSG.SCHEDULES_CHANGED });
      document.getElementById('recipes-status').textContent = t('opScheduleSaved', IonScrape.Schedule.describe(schedule));
      await renderRecipes();
    });
    slot.appendChild(save);
    // Walidacja inline „co ile” (blokada zapisu z powodem) — IonLayout.Validate.
    IonLayout.Validate.form(slot, { fields: IonScrape.ScheduleForm.validationFields(), actions: [{ el: save, scope: [slot] }] });
  }

  // ---------- Import/eksport przepisów ----------

  async function exportRecipes(onlySelected) {
    const status = document.getElementById('recipes-status');
    const all = await Storage.getAllRecipes();
    const ids = onlySelected ? [...document.querySelectorAll('.recipe-export-cb:checked')].map((cb) => cb.value) : null;
    if (onlySelected && !ids.length) {
      status.textContent = t('rtNothingSelected');
      return null;
    }
    const entries = IonScrape.RecipeTransfer.entriesFromStore(all, ids);
    if (!entries.length) {
      status.textContent = t('rtNoRecipes');
      return null;
    }
    const filename = IonScrape.RecipeTransferView.exportEntries(entries);
    status.textContent = t('rtExported', IonScrape.plural('cntRecipe', entries.length), filename);
    return filename;
  }

  async function importRecipes(input) {
    const file = input && input.files && input.files[0];
    if (!file) return null;
    const slot = document.getElementById('recipes-import-slot');
    const res = await IonScrape.RecipeTransferView.importFromFile(file, slot, {
      onDone: async () => {
        await sendToBackground({ type: MSG.SCHEDULES_CHANGED });
        await renderRecipes();
        await renderWebhooks();
      },
    });
    input.value = '';
    return res;
  }

  // ---------- Historia przebiegów ----------

  async function renderRetention() {
    const s = await History.getSettings();
    document.getElementById('ret-max-runs').value = s.maxRuns;
    document.getElementById('ret-max-age').value = s.maxAgeDays;
    document.getElementById('ret-max-rows').value = s.maxRowsPerRun;
    refreshValidation();
  }

  // Wartości wpisane programowo (render) — odśwież komunikaty walidacji.
  function refreshValidation() {
    if (window.IonOptionsValidation) window.IonOptionsValidation.refresh();
  }

  async function onSaveRetention() {
    await History.saveSettings({
      maxRuns: document.getElementById('ret-max-runs').value,
      maxAgeDays: document.getElementById('ret-max-age').value,
      maxRowsPerRun: document.getElementById('ret-max-rows').value,
    });
    await renderRetention();
    await renderHistory();
  }

  // „🧹 Wyczyść wszystkie dane wtyczki”: potwierdzenie, a samo czyszczenie
  // robi service worker (zatrzymuje zadania i harmonogram, czyści
  // chrome.storage.local/session, cofa zgody na domeny i adresy webhooków).
  async function onWipeAll() {
    const status = document.getElementById('wipe-status');
    if (!window.confirm(t('opWipeConfirm'))) return;
    status.textContent = t('opWipeWorking');
    const res = await new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ type: MSG.WIPE_ALL }, (r) => resolve(chrome.runtime.lastError ? { error: chrome.runtime.lastError.message } : r || {}));
      } catch (e) {
        resolve({ error: String((e && e.message) || e) });
      }
    });
    if (!res || !res.ok) {
      status.textContent = t('opWipeFailed', (res && res.error) || '?');
      return;
    }
    status.textContent = t('opWipeDone', res.tasksStopped || 0, res.originsRevoked || 0);
    for (const fn of [renderDomains, renderTasks, renderRecipes, renderHistory, renderRetention, renderWebhooks]) {
      try {
        await fn();
      } catch {
        /* sekcja odświeży się przy następnym otwarciu Ustawień */
      }
    }
  }

  async function onClearHistory() {
    await History.clearAll();
    await renderHistory();
  }

  function diffText(diff) {
    if (!diff) return '';
    if (!diff.hasBaseline && diff.baselineReset) return ' · ' + t('opDiffBaselineReset');
    if (!diff.hasBaseline) return ' · ' + t('opDiffFirst');
    return ' · ' + t('opDiffCounts', diff.added, diff.changed, diff.removed);
  }

  // Wynik walidacji przebiegu (v0.1.39, historia v2).
  const VERDICT_KEYS = { ok: 'opVerdictOk', alert: 'opVerdictAlert', partial: 'opVerdictPartial', rejected: 'opVerdictRejected' };
  function validationText(v, snapshotIds) {
    const parts = [VERDICT_KEYS[v.verdict] ? t(VERDICT_KEYS[v.verdict]) : v.verdict];
    if (v.invalidRows) parts.push(t('opInvalidRows', v.invalidRows, v.totalRows));
    if (v.pages && v.pages.rejected) parts.push(t('historyRejected', v.pages.rejected));
    if (snapshotIds && snapshotIds.length) parts.push(t('historySnapshots', snapshotIds.length));
    const msgs = (v.alerts || []).slice(0, 3).map((a) => a.message);
    return t('historyValidation', parts.join(', ')) + (msgs.length ? ` — ${msgs.join(' | ')}` : '');
  }

  function batchText(b) {
    return t('historyBatchMeta', IonScrape.plural('cntUrl', b.urlCount), b.ok, b.error, b.blocked, b.skipped) + (b.rejected ? ' · ' + t('opBatchRejected', b.rejected) : '');
  }

  async function renderUsage() {
    const el = document.getElementById('history-usage');
    if (!el) return;
    const runs = await History.listRuns();
    const settings = await History.getSettings();
    const bytes = runs.reduce((sum, r) => sum + (r.storedBytes || 0), 0);
    let text = t('opUsage', (bytes / 1024).toFixed(0), (settings.totalBytes / 1024 / 1024).toFixed(0));
    if (chrome.storage.local.getBytesInUse) {
      try {
        const total = await chrome.storage.local.getBytesInUse(null);
        if (typeof total === 'number') text += ' ' + t('opUsageTotal', (total / 1024 / 1024).toFixed(2));
      } catch {
        /* starsze przeglądarki */
      }
    }
    el.textContent = text;
  }

  async function renderHistory() {
    const container = document.getElementById('history-list');
    if (!container) return;
    const runs = await History.listRuns();
    await renderUsage();
    if (!runs.length) {
      container.innerHTML = `<div class="ion-empty-state">${escapeHtml(t('opHistoryEmpty'))}</div>`;
      return;
    }
    container.innerHTML = '';
    for (const run of runs) {
      const row = document.createElement('div');
      row.className = 'ion-history-row';
      row.dataset.runId = run.id;
      const stored = run.truncated ? ` (${t('opStoredTruncated', run.storedRowCount)})` : '';
      row.innerHTML = `
        <div class="ion-task-main">
          <strong>${escapeHtml(run.recipeName || run.hostname || t('opUnnamed'))}</strong>
          <span class="ion-badge ion-status-${escapeHtml(run.status)}">${escapeHtml(Tasks.STATUS_LABELS[run.status] || run.status)}</span>
          <span class="ion-muted">${formatDate(run.finishedAt)} · ${escapeHtml(sourceLabel(run.source))}</span>
          <div class="ion-muted ion-wrap-anywhere">${escapeHtml(run.url)}</div>
          <div class="ion-muted">${escapeHtml(t('opHistoryRowsLine', IonScrape.plural('cntRow', run.rowCount || 0), stored, run.pagesDone || 0, diffText(run.diff)))}</div>
          ${run.batch ? `<div class="ion-muted ion-history-batch">${escapeHtml(batchText(run.batch))}</div>` : ''}
          ${run.images ? `<div class="ion-muted ion-history-images">${escapeHtml(t('opHistoryImages', run.images.ok, run.images.failed, run.images.skipped, run.images.folder))}</div>` : ''}
          ${run.message ? `<div class="ion-muted ion-wrap-anywhere">${escapeHtml(run.message)}</div>` : ''}
          ${run.automation ? `<div class="ion-muted ion-history-automation">${escapeHtml(t('historyAutomation', run.automation.stepsOk, run.automation.stepsSkipped, run.automation.stepsFailed, Math.round((run.automation.durationMs || 0) / 1000)))}</div>` : ''}
          ${run.webhook && IonScrape.Webhook ? `<div class="ion-muted ion-history-webhook ion-wrap-anywhere">${escapeHtml(IonScrape.Webhook.describeResult(run.webhook))}</div>` : ''}
          ${run.validation ? `<div class="ion-history-validation ion-wrap-anywhere${run.validation.verdict === 'ok' ? ' ion-muted' : ' ion-validation-bad'}">${escapeHtml(validationText(run.validation, run.snapshotIds))}</div>` : ''}
        </div>
        <div class="ion-task-actions">
          <button class="ion-btn secondary btn-history-csv" type="button" ${run.storedRowCount ? '' : 'disabled'}>CSV</button>
          <button class="ion-btn secondary btn-history-json" type="button" ${run.storedRowCount ? '' : 'disabled'}>JSON</button>
          <button class="ion-btn danger btn-history-delete" type="button">${escapeHtml(t('opRemove'))}</button>
        </div>`;
      row.querySelector('.btn-history-csv').addEventListener('click', () => exportRun(run.id, 'csv'));
      row.querySelector('.btn-history-json').addEventListener('click', () => exportRun(run.id, 'json'));
      row.querySelector('.btn-history-delete').addEventListener('click', () => onDeleteRun(run.id));
      container.appendChild(row);
    }
  }

  // Usunięcie przebiegu z „Cofnij”: ten sam wpis (id, metadane, wiersze).
  async function onDeleteRun(id) {
    const saved = await History.getRun(id);
    if (!saved) return null;
    await History.deleteRun(id);
    await renderHistory();
    const name = saved.meta.recipeName || saved.meta.hostname || t('opUnnamed');
    return IonLayout.undoToast(
      t('opRunDeleted', name),
      async () => {
        const res = await History.restoreRun(saved);
        await renderHistory();
        return res.ok ? res : { ok: false, error: t('opUndoFailed') };
      },
      { restoredMessage: t('opRunRestored', name) }
    );
  }

  async function exportRun(id, format) {
    const run = await History.getRun(id);
    if (!run || !run.rows.length) return;
    const date = new Date(run.meta.finishedAt || Date.now()).toISOString().slice(0, 16).replace(/[:T]/g, '-');
    const name = `${run.meta.recipeName || run.meta.hostname || 'ionscrape'}-${date}`;
    // Partia: kolumna techniczna __zrodlo → „URL źródłowy” (albo pominięta,
    // jeśli tak ustawiono w partii) — shared/export/columns.js.
    const includeSource = !run.meta.batch || run.meta.batch.includeSource !== false;
    // Klasyfikacja regułami przepisu (v0.1.43) — kolumna tylko w pliku.
    let rows = run.rows;
    if (IonScrape.Classify && run.meta.recipeId) {
      const all = await Storage.getAllRecipes();
      const recipe = Object.values(all || {}).flat().find((r) => r && r.id === run.meta.recipeId);
      if (recipe) rows = IonScrape.Classify.applyRows(rows, recipe.classify).rows;
    }
    const prepared = IonScrape.Export.prepareRows(rows, { includeSource });
    if (format === 'csv') IonScrape.Export.exportCsv(prepared.rows, prepared.columns, name);
    else IonScrape.Export.exportJson(prepared.rows, name);
  }

  // Do testów (smoke test strony ustawień).
  window.IonOptions = { renderWebhooks, renderDomains, validationText, renderTasks, renderRecipes, renderHistory, renderRetention, exportRun, exportRecipes, importRecipes, onDeleteRecipe, onDeleteRun };
})();
