/*
 * IonScrape — harmonogram zapisanych przepisów (chrome.alarms) oraz ręczne
 * "uruchom ponownie przepis". Każde uruchomienie to zwykłe zadanie w tle
 * (background/taskRunner.js) na NOWEJ, nieaktywnej karcie otwieranej pod
 * adresem startowym przepisu (recipe.startUrl) i zamykanej po zakończeniu.
 *
 * Zasady:
 *  - jedno aktywne zadanie na przepis — jeśli poprzednie jeszcze trwa,
 *    kolejne wywołanie harmonogramu jest pomijane (i odnotowane w przepisie);
 *  - termin następnego uruchomienia (schedule.nextRunAt) jest trwały, więc
 *    restart przeglądarki/workera nie przesuwa go w nieskończoność;
 *  - termin przegapiony (przeglądarka była zamknięta) jest nadrabiany RAZ,
 *    tuż po starcie, z poszanowaniem okna godzinowego;
 *  - brak zgody na domenę => zadanie od razu kończy się statusem "blocked"
 *    z wpisem w historii (nic nie jest otwierane ani wstrzykiwane);
 *  - przepis z włączoną listą URL-i (recipe.urlList, schemat v3) uruchamia
 *    PARTIĘ (TaskRunner.startBatch) — URL-e z domen bez zgody dostają status
 *    "blocked" (z tła nie da się poprosić o zgodę), reszta partii działa.
 */
(function (global) {
  const IS = global.IonScrape;
  // Napisy UI (shared/strings.js) — leniwie, w chwili użycia.
  const t = (k, ...a) => (global.IonScrape && global.IonScrape.t ? global.IonScrape.t(k, ...a) : k);

  const CATCH_UP_DELAY_MS = 60 * 1000;

  function usesUrlList(recipe) {
    return !!(recipe && recipe.urlList && recipe.urlList.enabled && (recipe.urlList.urls || []).length);
  }

  async function findRecipe(recipeId, hostname) {
    const all = await IS.Storage.getAllRecipes();
    const hosts = hostname ? [hostname] : Object.keys(all);
    for (const h of hosts) {
      const recipe = (all[h] || []).find((r) => r.id === recipeId);
      if (recipe) return { hostname: h, recipe };
    }
    return null;
  }

  async function saveSchedule(hostname, recipeId, schedule) {
    const all = await IS.Storage.getAllRecipes();
    const list = all[hostname] || [];
    const recipe = list.find((r) => r.id === recipeId);
    if (!recipe) return;
    recipe.schedule = schedule;
    await IS.Storage.set(IS.Storage.KEYS.RECIPES, all);
  }

  async function getAlarms() {
    if (!chrome.alarms) return [];
    try {
      return (await chrome.alarms.getAll()) || [];
    } catch {
      return [];
    }
  }

  // Ustala alarmy dla wszystkich przepisów z włączonym harmonogramem i
  // usuwa alarmy przepisów usuniętych/wyłączonych. Idempotentne.
  async function syncAll(now = Date.now()) {
    if (!chrome.alarms) return [];
    const all = await IS.Storage.getAllRecipes();
    const wanted = new Map();
    for (const [hostname, list] of Object.entries(all)) {
      for (const recipe of list || []) {
        const s = IS.Schedule.normalize(recipe.schedule);
        if (!s.enabled || !(recipe.startUrl || usesUrlList(recipe))) continue;
        let when = s.nextRunAt;
        if (!when) when = IS.Schedule.computeNextRun(s, now);
        else if (when < now) when = IS.Schedule.nextWindowStart(s, now + CATCH_UP_DELAY_MS);
        if (when !== s.nextRunAt) await saveSchedule(hostname, recipe.id, { ...s, nextRunAt: when });
        wanted.set(IS.Schedule.alarmName(recipe.id), when);
      }
    }
    const existing = await getAlarms();
    for (const a of existing) {
      if (a.name.startsWith(IS.Schedule.ALARM_PREFIX) && !wanted.has(a.name)) await chrome.alarms.clear(a.name);
    }
    for (const [name, when] of wanted) {
      const ex = existing.find((a) => a.name === name);
      if (!ex || Math.abs((ex.scheduledTime || 0) - when) > 1000) await chrome.alarms.create(name, { when });
    }
    return [...wanted.entries()].map(([name, when]) => ({ name, when }));
  }

  async function startForRecipe(found, source) {
    const { hostname, recipe } = found;
    if (usesUrlList(recipe)) {
      const run = IS.RecipeSchema.toRunRecipe(recipe);
      return IS.TaskRunner.startBatch({
        recipe: run,
        urls: run.urlList.urls,
        settings: run.urlList.settings,
        recipeId: recipe.id,
        recipeName: recipe.name,
        source,
      });
    }
    if (!recipe.startUrl) {
      return { error: t('bgNoSavedStartUrl') };
    }
    return IS.TaskRunner.startTask({
      recipe: IS.RecipeSchema.toRunRecipe(recipe),
      startUrl: recipe.startUrl,
      recipeId: recipe.id,
      recipeName: recipe.name,
      hostname,
      source,
    });
  }

  async function hasActiveTask(recipeId) {
    const tasks = await IS.Tasks.listTasks();
    return tasks.some((t) => t.recipeId === recipeId && IS.Tasks.isActive(t));
  }

  // Zwraca true, jeśli alarm należał do harmonogramu (obsłużony).
  async function onAlarm(name, now = Date.now()) {
    const recipeId = IS.Schedule.recipeIdFromAlarm(name);
    if (!recipeId) return false;
    const found = await findRecipe(recipeId);
    if (!found) {
      await chrome.alarms.clear(name);
      return true;
    }
    const s = IS.Schedule.normalize(found.recipe.schedule);
    if (!s.enabled) {
      await chrome.alarms.clear(name);
      return true;
    }
    if (!IS.Schedule.isInWindow(s, now)) {
      const when = IS.Schedule.nextWindowStart(s, now);
      await saveSchedule(found.hostname, recipeId, { ...s, nextRunAt: when });
      await chrome.alarms.create(name, { when });
      return true;
    }
    let lastResult;
    if (await hasActiveTask(recipeId)) {
      lastResult = t('bgSchedSkippedRunning');
    } else {
      const res = await startForRecipe(found, 'schedule');
      lastResult = res.error ? t('bgSchedError', res.error) : t('bgSchedStarted');
    }
    const next = { ...s, lastRunAt: now, lastResult };
    next.nextRunAt = IS.Schedule.computeNextRun(next, now);
    await saveSchedule(found.hostname, recipeId, next);
    await chrome.alarms.create(name, { when: next.nextRunAt });
    return true;
  }

  // Ręczne "uruchom ponownie przepis" (panel albo Ustawienia).
  async function runRecipeNow(hostname, recipeId) {
    const found = await findRecipe(recipeId, hostname);
    if (!found) return { error: t('bgRecipeNotFound') };
    if (await hasActiveTask(recipeId)) return { error: t('bgRecipeAlreadyRunning') };
    return startForRecipe(found, 'rerun');
  }

  IS.Scheduler = { syncAll, onAlarm, runRecipeNow, findRecipe, usesUrlList };
})(typeof window !== 'undefined' ? window : self);
