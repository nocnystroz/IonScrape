/*
 * IonScrape — prośba o ocenę w Chrome Web Store: stan i warunki pokazania.
 *
 * Wszystko lokalnie (chrome.storage.local), bez telemetrii i bez nowych
 * uprawnień. Pasek rysuje popup/modules/ratingBar.js (tylko po udanej akcji),
 * stały link „Oceń” — stopka w shared/layout.js.
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};

  // ID wtyczki w Chrome Web Store (32 litery a–p). Puste = brak linku i paska.
  const STORE_ID = 'aempmmkbemkjaebhlckaeagcabnjdpaj';

  const KEY = 'ionscrape_rating';
  const DAY_MS = 24 * 60 * 60 * 1000;
  const MIN_AGE_MS = 7 * DAY_MS;
  const MIN_DAYS = 5;
  const SNOOZE_MS = 30 * DAY_MS;

  const listeners = [];

  const api = {
    KEY,
    MIN_AGE_MS,
    MIN_DAYS,
    SNOOZE_MS,
    storeId: STORE_ID,
  };

  api.reviewUrl = () => (/^[a-p]{32}$/.test(api.storeId) ? `https://chromewebstore.google.com/detail/${api.storeId}/reviews` : '');

  api.get = () =>
    new Promise((resolve) => {
      chrome.storage.local.get([KEY], (res) => resolve((res && res[KEY]) || {}));
    });

  function save(value) {
    return new Promise((resolve) => {
      chrome.storage.local.set({ [KEY]: value }, () => resolve(value));
    });
  }

  // Dzień kalendarzowy w czasie lokalnym użytkownika.
  function dayKey(now) {
    const d = new Date(now);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  // Odnotowuje użycie: datę pierwszego i do MIN_DAYS różnych dni (więcej
  // nie potrzeba, więc nie zbieramy historii aktywności).
  api.recordUse = async (now = Date.now()) => {
    const s = await api.get();
    const days = Array.isArray(s.days) ? s.days : [];
    const day = dayKey(now);
    const addDay = days.length < MIN_DAYS && !days.includes(day);
    if (s.firstUseAt && !addDay) return s;
    return save({ ...s, firstUseAt: s.firstUseAt || now, days: addDay ? [...days, day] : days });
  };

  api.isEligible = (s, now = Date.now()) =>
    !!(s && !s.done && s.firstUseAt && now - s.firstUseAt >= MIN_AGE_MS && (s.days || []).length >= MIN_DAYS && !(now < s.snoozeUntil));

  async function change(patch) {
    for (const fn of listeners) fn(); // najpierw chowamy pasek, potem zapis
    await save({ ...(await api.get()), ...patch });
  }

  // „✕” i „Zgłoś błąd”: pasek wraca po 30 dniach.
  api.snooze = (now = Date.now()) => change({ snoozeUntil: now + SNOOZE_MS });
  // „Oceń” (pasek albo stopka): na stałe.
  api.disable = () => change({ done: true });

  api.onDismiss = (fn) => listeners.push(fn);

  global.IonScrape.Rating = api;
})(window);
