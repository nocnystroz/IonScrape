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
    PRIVACY_ACCEPTED: 'ionscrape_privacy_accepted',
    // Wartości własnych nagłówków webhooków (shared/webhook.js) — osobno od
    // przepisów, żeby nigdy nie trafiły do eksportu, zadań ani historii.
    WEBHOOK_SECRETS: 'ionscrape_webhook_secrets',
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

  // Zapis wielu kluczy JEDNYM wywołaniem chrome.storage.local.set — używane
  // jako "checkpoint" zadania w tle (stan + wiersze zapisują się razem, więc
  // po uśpieniu service workera nigdy nie wznowimy z niespójnej pary).
  function setMany(obj) {
    return new Promise((resolve) => {
      chrome.storage.local.set(obj, () => resolve());
    });
  }

  function removeKeys(keys) {
    return new Promise((resolve) => {
      chrome.storage.local.remove(keys, () => resolve());
    });
  }

  // ---- Akceptacja zasad prywatności (jednorazowo, po instalacji) ----
  // Osobne od zgody na konkretną domenę (Permissions/addDomain) — to jest
  // ogólna informacja o tym, jak działa wtyczka (zero sieci, zgoda per
  // domena, dane tylko lokalnie), pokazywana raz przy pierwszym użyciu.

  async function isPrivacyAccepted() {
    return get(KEYS.PRIVACY_ACCEPTED, false);
  }

  async function setPrivacyAccepted() {
    await set(KEYS.PRIVACY_ACCEPTED, true);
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
    // Usunięty przepis = usunięta wartość nagłówka jego webhooka.
    const secrets = await get(KEYS.WEBHOOK_SECRETS, {});
    if (secrets && Object.prototype.hasOwnProperty.call(secrets, recipeId)) {
      delete secrets[recipeId];
      await set(KEYS.WEBHOOK_SECRETS, secrets);
    }
  }

  // „Cofnij” usunięcia (Ustawienia, v0.1.46): ten sam obiekt przepisu (to
  // samo id, te same znaczniki czasu) na tej samej pozycji listy. Nie
  // przywraca wartości nagłówka webhooka — deleteRecipe kasuje ją celowo.
  async function restoreRecipe(hostname, recipe, index) {
    if (!recipe || !recipe.id) return { ok: false, error: 'bad-record' };
    const all = await getAllRecipes();
    const list = all[hostname] || [];
    if (list.some((r) => r.id === recipe.id)) return { ok: false, error: 'exists' };
    const at = Math.max(0, Math.min(list.length, Number.isInteger(index) ? index : list.length));
    list.splice(at, 0, recipe);
    all[hostname] = list;
    await set(KEYS.RECIPES, all);
    return { ok: true };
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

  // ---- Ostatnia partia „Wiele URL-i” uruchomiona z panelu na danej karcie ----

  function activeBatchKey(tabId) {
    return 'ionscrape_active_batch_' + tabId;
  }

  async function setActiveBatch(tabId, taskId) {
    if (!chrome.storage.session) return;
    await chrome.storage.session.set({ [activeBatchKey(tabId)]: taskId });
  }

  async function getActiveBatchId(tabId) {
    if (!chrome.storage.session) return null;
    return new Promise((resolve) => {
      chrome.storage.session.get([activeBatchKey(tabId)], (res) => resolve(res[activeBatchKey(tabId)] || null));
    });
  }

  async function clearActiveBatch(tabId) {
    if (!chrome.storage.session) return;
    await chrome.storage.session.remove([activeBatchKey(tabId)]);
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

  global.IonScrape.Storage = {
    KEYS,
    get,
    set,
    setMany,
    removeKeys,
    isPrivacyAccepted,
    setPrivacyAccepted,
    getDomains,
    addDomain,
    deactivateDomain,
    removeDomainRecord,
    getAllRecipes,
    getRecipesForDomain,
    saveRecipe,
    deleteRecipe,
    restoreRecipe,
    getJob,
    saveJobSnapshot,
    clearJob,
    genId,
    setActiveJob,
    getActiveJobId,
    clearActiveJob,
    setActiveBatch,
    getActiveBatchId,
    clearActiveBatch,
    draftKey,
    getDraft,
    saveDraft,
    clearDraft,
  };
})(typeof window !== 'undefined' ? window : self);
