/*
 * IonScrape — zapisane przepisy (recipes): lista, wczytywanie, usuwanie,
 * zapis (z harmonogramem i trybem diff), "uruchom ponownie w tle" oraz
 * szybki "recheck" po wczytaniu.
 */
(function () {
  const P = window.IonPopup;
  const { MSG, Storage, state, els } = P;
  const t = (k, ...a) => IonScrape.t(k, ...a);

  P.loadRecipes = async function loadRecipes() {
    // (pasek przepisów zawsze pokazuje też „Importuj…” — patrz renderRecipeBar)
    state.recipes = await Storage.getRecipesForDomain(state.hostname);
    P.renderRecipeBar();
    if (P.renderSaveRecipeRow) P.renderSaveRecipeRow();
  };

  // Wybrany przepis z paska albo — gdy nic nie wybrano — powód + fokus na
  // liście (v0.1.47: koniec cichych porażek „Wczytaj / Uruchom w tle / Usuń”).
  function selectedRecipeId() {
    const sel = document.getElementById('recipe-select');
    const id = sel && sel.value;
    if (id) return id;
    P.blockAction(t('ppRecipeSelectFirst'), { statusEl: els.recipeHealth, focusEl: sel });
    return null;
  }
  P.selectedRecipeId = selectedRecipeId;

  P.renderRecipeBar = function renderRecipeBar() {
    // Import/eksport przepisów do pliku (shared/recipeTransferView.js) — także
    // gdy dla tej domeny nie ma jeszcze żadnego przepisu (wtedy sam import).
    const transfer = `
        <button id="btn-export-recipes" class="ion-btn secondary" type="button" title="${P.escapeAttr(t('rtExportTitle'))}"${state.recipes.length ? '' : ' style="display:none;"'}>${P.escapeHtml(t('rtExportButton'))}</button>
        <button id="btn-import-recipes" class="ion-btn secondary" type="button" title="${P.escapeAttr(t('rtImportTitle'))}">${P.escapeHtml(t('rtImportButton'))}</button>
        <button id="btn-export-script" data-ion-adv class="ion-btn secondary" type="button" title="${P.escapeAttr(t('cgButtonTitle'))}">${P.escapeHtml(t('cgButton'))}</button>
        <input type="file" id="recipes-import-file" accept=".json,application/json" style="display:none;" />`;
    if (!state.recipes.length) {
      els.recipeBar.innerHTML = `<div class="ion-recipe-bar ion-recipe-bar-empty">${transfer}</div><div id="recipe-transfer-slot"></div>`;
    } else {
      const options = state.recipes
        .map((r) => `<option value="${r.id}">${P.escapeHtml(r.name || t('ppUnnamed'))}</option>`)
        .join('');
      els.recipeBar.innerHTML = `
      <div class="ion-recipe-bar">
        <select id="recipe-select"><option value="">${P.escapeHtml(t('ppRecipeSelectPh'))}</option>${options}</select>
        <button id="btn-load-recipe" class="ion-btn secondary" type="button">${P.escapeHtml(t('ppRecipeLoad'))}</button>
        <button id="btn-rerun-recipe" class="ion-btn secondary" type="button" title="${P.escapeAttr(t('ppRecipeRerunTitle'))}">${P.escapeHtml(t('ppRecipeRerun'))}</button>
        <button id="btn-delete-recipe" class="ion-btn danger" type="button">${P.escapeHtml(t('ppRecipeDelete'))}</button>
        ${transfer}
      </div>
      <div id="recipe-transfer-slot"></div>`;
      document.getElementById('btn-load-recipe').addEventListener('click', P.onLoadRecipe);
      document.getElementById('btn-rerun-recipe').addEventListener('click', P.onRerunRecipe);
      document.getElementById('btn-delete-recipe').addEventListener('click', P.onDeleteRecipe);
    }
    document.getElementById('btn-export-recipes').addEventListener('click', P.onExportRecipes);
    document.getElementById('btn-import-recipes').addEventListener('click', () => document.getElementById('recipes-import-file').click());
    document.getElementById('recipes-import-file').addEventListener('change', P.onImportRecipesFile);
    // „Eksportuj jako skrypt…” (modules/bridgeStep.js)
    document.getElementById('btn-export-script').addEventListener('click', () => P.openScriptExport && P.openScriptExport());
  };

  // Eksport: wybrany przepis albo — gdy nic nie wybrano — wszystkie przepisy tej domeny.
  P.onExportRecipes = function onExportRecipes() {
    const sel = document.getElementById('recipe-select');
    const id = sel && sel.value;
    const list = id ? state.recipes.filter((r) => r.id === id) : state.recipes;
    const slot = document.getElementById('recipe-transfer-slot');
    if (!list.length) {
      if (slot) slot.textContent = IonScrape.t('rtNoRecipes');
      return null;
    }
    const filename = IonScrape.RecipeTransferView.exportEntries(list.map((recipe) => ({ hostname: state.hostname, recipe })));
    if (slot) slot.textContent = IonScrape.t('rtExported', IonScrape.plural('cntRecipe', list.length), filename);
    return filename;
  };

  P.onImportRecipesFile = async function onImportRecipesFile(e) {
    const input = (e && e.target) || document.getElementById('recipes-import-file');
    const file = input.files && input.files[0];
    const slot = document.getElementById('recipe-transfer-slot');
    if (!file || !slot) return null;
    const result = await IonScrape.RecipeTransferView.importFromFile(file, slot, {
      onDone: async () => {
        P.sendToBackground({ type: MSG.SCHEDULES_CHANGED });
        const msg = slot.innerHTML;
        await P.loadRecipes();
        const again = document.getElementById('recipe-transfer-slot');
        if (again) again.innerHTML = msg;
      },
    });
    input.value = '';
    return result;
  };

  // "Uruchom ponownie przepis": zadanie w tle w NOWEJ karcie od adresu
  // startowego przepisu; postęp widać w Ustawieniach (Zadania w tle) i w
  // historii przebiegów.
  P.onRerunRecipe = async function onRerunRecipe() {
    const id = selectedRecipeId();
    if (!id) return;
    const res = await P.sendToBackground({ type: MSG.RECIPE_RUN_NOW, hostname: state.hostname, recipeId: id });
    if (!res || res.error || !res.task) {
      els.recipeHealth.textContent = `⚠️ ${(res && res.error) || t('ppRecipeRerunFailed')}`;
      return;
    }
    els.recipeHealth.textContent =
      res.task.status === 'blocked'
        ? `⚠️ ${res.task.message}`
        : t('ppRecipeRerunStarted');
    // U4 (v0.1.47): skrót do zadań w tle zamiast samego „zobacz w Ustawieniach”.
    if (res.task.status !== 'blocked' && P.toast) {
      P.toast(t('ppRecipeRerunStarted'), { tone: 'info', actionLabel: t('rrLinkTasks'), onAction: () => P.openOptions('tasks-card') });
    }
  };

  P.onLoadRecipe = async function onLoadRecipe() {
    const id = selectedRecipeId();
    if (!id) return;
    const recipe = state.recipes.find((r) => r.id === id);
    if (!recipe) return;
    const expectedCount = recipe.list && recipe.list.matchCount;
    state.recipe = P.normalizeRecipe(JSON.parse(JSON.stringify(recipe)));
    if (P.refreshFrames) await P.refreshFrames();
    P.renderAll();
    P.schedulePreview();
    P.saveDraft();
    P.refreshListHighlight();
    // Przepis typu „tabela HTML”: sprawdzamy, czy tabela nadal jest na stronie.
    if (state.recipe.source === 'table' && P.checkTableRecipeHealth) P.checkTableRecipeHealth();
    // Przepis „endpoint JSON” nie ma elementów na stronie — sprawdza go podgląd endpointu.
    else if (state.recipe.source !== 'endpoint') P.checkRecipeHealth(expectedCount);
  };

  // Szybki "recheck" zapisanego przepisu (odpowiedź na najczęściej zgłaszaną
  // słabość tego typu narzędzi — kruchość selektorów po zmianie strony):
  // porównuje aktualną liczbę dopasowań z tą zapisaną w przepisie i ostrzega,
  // jeśli wygląda na to, że strona się zmieniła.
  P.checkRecipeHealth = async function checkRecipeHealth(expectedCount) {
    if (!state.recipe.list) return;
    const res = await P.sendToTab({
      type: MSG.COUNT_MATCHES,
      list: { itemSelector: P.listSelectorValue(), selectorType: state.recipe.list.selectorType },
    });
    const count = res && !res.error ? res.count : 0;
    let message;
    if (count === 0) {
      message = t('ppHealthNone');
    } else if (expectedCount && Math.abs(count - expectedCount) / expectedCount > 0.4) {
      message = t('ppHealthChanged', expectedCount, count);
    } else {
      message = t('ppHealthOk', IonScrape.plural('cntMatch', count));
    }
    els.recipeHealth.textContent = message;
    els.recipeHealth.className = 'ion-muted' + (count === 0 ? ' ion-recipe-health-bad' : '');
  };

  // Usunięcie bez okna confirm(), ale z „Cofnij” w powiadomieniu (v0.1.45):
  // przywraca ten sam obiekt przepisu (to samo id). Wartość nagłówka webhooka
  // (osobny magazyn sekretów) jest usuwana razem z przepisem i nie wraca.
  P.onDeleteRecipe = async function onDeleteRecipe() {
    const id = selectedRecipeId();
    if (!id) return;
    const hostname = state.hostname;
    const removed = state.recipes.find((r) => r.id === id);
    await Storage.deleteRecipe(hostname, id);
    await P.loadRecipes();
    if (removed && P.toast) {
      const name = removed.name || t('ppUnnamed');
      P.toast(t('ppRecipeDeleted', name), {
        tone: 'info',
        actionLabel: t('ppToastUndo'),
        onAction: async () => {
          await Storage.saveRecipe(hostname, removed);
          if (state.hostname === hostname) await P.loadRecipes();
          P.sendToBackground({ type: MSG.SCHEDULES_CHANGED });
          P.toast(t('ppRecipeRestored', name), { tone: 'ok', timeout: 4000 });
        },
      });
    }
  };

  P.mountScheduleForm = function mountScheduleForm() {
    if (!els.recipeScheduleSlot) return;
    P.scheduleFormRoot = IonScrape.ScheduleForm.mount(els.recipeScheduleSlot, state.recipe);
  };

  P.renderScheduleForm = function renderScheduleForm() {
    if (P.scheduleFormRoot) IonScrape.ScheduleForm.fill(P.scheduleFormRoot, state.recipe);
  };

  // Zapis przepisu (F2, v0.1.47): możliwy przed przebiegiem; dla przepisu już
  // zapisanego „Zapisz zmiany” (to samo id) albo „Zapisz jako nowy” (nowe id,
  // harmonogram wyłączony — dwa przepisy nie startują same o tej samej porze).
  P.onSaveRecipe = async function onSaveRecipe({ asNew = false } = {}) {
    const typed = els.recipeNameInput.value.trim();
    const name = typed || (asNew ? '' : state.recipe.name);
    if (!name) {
      const msg = t(asNew ? 'ppSaveNeedsNewName' : 'ppSaveNeedsName');
      if (IonLayout.Validate) IonLayout.Validate.markField(els.recipeNameInput, msg);
      return P.blockAction(msg, { statusEl: els.recipeHealth, focusEl: els.recipeNameInput });
    }
    if (!P.RecipeSchema.isRunnable(state.recipe)) {
      return P.blockAction(t('ppSaveNeedsFields'), { statusEl: els.recipeHealth, focusEl: P.qs('#btn-suggest-fields') || els.btnPickField });
    }
    if (IonLayout.Validate) IonLayout.Validate.markField(els.recipeNameInput, null);
    state.recipe.name = name;
    if (P.scheduleFormRoot) {
      const { schedule, diff } = IonScrape.ScheduleForm.read(P.scheduleFormRoot, state.recipe);
      state.recipe.schedule = schedule;
      state.recipe.diff = diff;
    }
    if (asNew) {
      state.recipe.id = Storage.genId();
      if (state.recipe.schedule && state.recipe.schedule.enabled) {
        state.recipe.schedule = { ...state.recipe.schedule, enabled: false };
        if (P.renderScheduleForm) P.renderScheduleForm();
      }
    }
    const saved = P.cloneRecipeForSave();
    if (saved.schedule && saved.schedule.enabled && !saved.startUrl) {
      els.recipeHealth.textContent = t('ppScheduleNeedsUrl');
    }
    await Storage.saveRecipe(state.hostname, saved);
    state.recipe.startUrl = saved.startUrl;
    P.saveDraft();
    // Service worker przelicza alarmy harmonogramu (chrome.alarms).
    P.sendToBackground({ type: MSG.SCHEDULES_CHANGED });
    await P.loadRecipes();
    els.recipeNameInput.value = '';
    const notRun = !(state.job && state.job.rows && state.job.rows.length);
    els.recipeHealth.textContent = t('ppRecipeSaved', name, IonScrape.Schedule.describe(saved.schedule)) + (notRun ? ` ${t('ppRecipeSavedNotRun')}` : '');
    const sel = document.getElementById('recipe-select');
    if (sel) sel.value = saved.id;
    if (P.renderSaveRecipeRow) P.renderSaveRecipeRow();
    return saved;
  };
})();
