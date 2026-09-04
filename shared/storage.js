/*
 * IonScrape — wrapper Promise-owy nad chrome.storage.local.
 * Jedyne miejsce, gdzie żyją dane: whitelist domen, zapisane przepisy (recipes)
 * i migawki trwających zadań (jobs). Nic stąd nie opuszcza przeglądarki.
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};

  const KEYS = {
    DOMAINS: 'ionscrape_domains',
    RECIPES: 'ionscrape_recipes',
    JOB_PREFIX: 'ionscrape_job_',
  };

  function get(key, fallback) {
    return new Promise((resolve) => {
      chrome.storage.local.get([key], (res) => resolve(res[key] !== undefined ? res[key] : fallback));
    });
  }

  function set(key, value) {
    return new Promise((resolve) => {
      chrome.storage.local.set({ [key]: value }, () => resolve());
    });
  }

  // ---- Domeny (whitelist) ----
  // shape: { [hostname]: { origin, grantedAt, active } }

  async function getDomains() {
    return get(KEYS.DOMAINS, {});
  }

  async function addDomain(hostname, origin) {
    const domains = await getDomains();
    domains[hostname] = { origin, grantedAt: Date.now(), active: true };
    await set(KEYS.DOMAINS, domains);
    return domains;
  }

  async function deactivateDomain(hostname) {
    const domains = await getDomains();
    if (domains[hostname]) domains[hostname].active = false;
    await set(KEYS.DOMAINS, domains);
    return domains;
  }

  async function removeDomainRecord(hostname) {
    const domains = await getDomains();
    delete domains[hostname];
    await set(KEYS.DOMAINS, domains);
    return domains;
  }

  // ---- Przepisy (recipes) ----
  // shape: { [hostname]: RecipeObject[] }

  async function getAllRecipes() {
    return get(KEYS.RECIPES, {});
  }

  async function getRecipesForDomain(hostname) {
    const all = await getAllRecipes();
    return all[hostname] || [];
  }

  async function saveRecipe(hostname, recipe) {
    const all = await getAllRecipes();
    const list = all[hostname] || [];
    const idx = list.findIndex((r) => r.id === recipe.id);
    recipe.updatedAt = Date.now();
    if (idx >= 0) list[idx] = recipe;
    else {
      recipe.createdAt = recipe.createdAt || Date.now();
      list.push(recipe);
    }
    all[hostname] = list;
    await set(KEYS.RECIPES, all);
    return recipe;
  }

  async function deleteRecipe(hostname, recipeId) {
    const all = await getAllRecipes();
    all[hostname] = (all[hostname] || []).filter((r) => r.id !== recipeId);
    await set(KEYS.RECIPES, all);
  }

  // ---- Joby (postęp długich ekstrakcji z paginacją) ----
  // shape per job: { tabId, recipeId, status, pagesDone, rows, startedAt, updatedAt }

  function jobKey(jobId) {
    return KEYS.JOB_PREFIX + jobId;
  }

  async function getJob(jobId) {
    return get(jobKey(jobId), null);
  }

  async function saveJobSnapshot(jobId, snapshot) {
    snapshot.updatedAt = Date.now();
    await set(jobKey(jobId), snapshot);
  }

  async function clearJob(jobId) {
    return new Promise((resolve) => {
      chrome.storage.local.remove([jobKey(jobId)], () => resolve());
    });
  }

  function genId() {
    return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  }

  // ---- Rejestr aktywnych jobów per karta (efemeryczny, chrome.storage.session) ----
  // Pozwala popupowi po ponownym otwarciu odnaleźć trwający/ostatni job na
  // bieżącej karcie, nawet jeśli popup w międzyczasie się zamknął.

  function activeJobKey(tabId) {
    return 'ionscrape_active_job_' + tabId;
  }

  async function setActiveJob(tabId, jobId) {
    if (!chrome.storage.session) return;
    await chrome.storage.session.set({ [activeJobKey(tabId)]: jobId });
  }

  async function getActiveJobId(tabId) {
    if (!chrome.storage.session) return null;
    return new Promise((resolve) => {
      chrome.storage.session.get([activeJobKey(tabId)], (res) => resolve(res[activeJobKey(tabId)] || null));
    });
  }

  async function clearActiveJob(tabId) {
    if (!chrome.storage.session) return;
    await chrome.storage.session.remove([activeJobKey(tabId)]);
  }

  // ---- Szkic przepisu w trakcie edycji, per karta (chrome.storage.session) ----
  // Pozwala oknu narzędzia przetrwać zamknięcie/otwarcie (albo przełączenie
  // celu) bez utraty tego, co użytkownik już wybrał na stronie.

  function draftKey(tabId) {
    return 'ionscrape_draft_' + tabId;
  }

  async function getDraft(tabId) {
    if (!chrome.storage.session) return null;
    return new Promise((resolve) => {
      chrome.storage.session.get([draftKey(tabId)], (res) => resolve(res[draftKey(tabId)] || null));
    });
  }

  async function saveDraft(tabId, recipe) {
    if (!chrome.storage.session) return;
    await chrome.storage.session.set({ [draftKey(tabId)]: recipe });
  }

  async function clearDraft(tabId) {
    if (!chrome.storage.session) return;
    await chrome.storage.session.remove([draftKey(tabId)]);
  }

  // ---- Wynik akcji z menu kontekstowego strony (PPM na elemencie), per karta ----
  // Most między background.js (obsługa chrome.contextMenus) a oknem narzędzia,
  // odporny na race'y: okno narzędzia sprawdza tę wartość zarówno przy starcie,
  // jak i reaguje na live zmiany przez chrome.storage.onChanged.

  function ctxPickKey(tabId) {
    return 'ionscrape_ctx_pick_' + tabId;
  }

  async function setContextPick(tabId, data) {
    if (!chrome.storage.session) return;
    await chrome.storage.session.set({ [ctxPickKey(tabId)]: { ...data, ts: Date.now() } });
  }

  async function getContextPick(tabId) {
    if (!chrome.storage.session) return null;
    return new Promise((resolve) => {
      chrome.storage.session.get([ctxPickKey(tabId)], (res) => resolve(res[ctxPickKey(tabId)] || null));
    });
  }

  async function clearContextPick(tabId) {
    if (!chrome.storage.session) return;
    await chrome.storage.session.remove([ctxPickKey(tabId)]);
  }

  global.IonScrape.Storage = {
    KEYS,
    getDomains,
    addDomain,
    deactivateDomain,
    removeDomainRecord,
    getAllRecipes,
    getRecipesForDomain,
    saveRecipe,
    deleteRecipe,
    getJob,
    saveJobSnapshot,
    clearJob,
    genId,
    setActiveJob,
    getActiveJobId,
    clearActiveJob,
    draftKey,
    getDraft,
    saveDraft,
    clearDraft,
    ctxPickKey,
    setContextPick,
    getContextPick,
    clearContextPick,
  };
})(typeof window !== 'undefined' ? window : self);
