/*
 * IonScrape — trwałe alerty o danych i stan walidacji przepisu (v0.1.39).
 *
 * Układ w chrome.storage.local (budżet jak historia — BEZ unlimitedStorage):
 *   ionscrape_alerts               -> Alert[] (najnowsze pierwsze, maks. MAX_ALERTS)
 *   ionscrape_valstate_<recipeId>  -> stan walidacji (shared/validation.js,
 *                                     maks. MAX_STATE_BYTES; większy traci
 *                                     zapamiętane wartości reguły „zmiana”)
 *
 * Alert: { id, code, severity: 'warn'|'error', message, recipeId, recipeName,
 *          hostname, historyId, source, firstAt, lastAt, count, isNew, dismissed }
 * Ten sam aktywny (nieodrzucony) alert przepisu o tym samym kodzie NIE jest
 * dublowany — rośnie licznik `count` i `lastAt`.
 *
 * Badge na ikonie (chrome.action.setBadgeText — bez nowych uprawnień) =
 * liczba aktywnych alertów; liczony od nowa przy każdej zmianie i przy
 * starcie service workera, więc działa także po jego uśpieniu.
 * Powiadomienia systemowe (uprawnienie `notifications`) celowo NIE są
 * używane — patrz README (minimalne uprawnienia).
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};

  const ALERTS_KEY = 'ionscrape_alerts';
  const STATE_PREFIX = 'ionscrape_valstate_';
  const MAX_ALERTS = 200;
  const MAX_STATE_BYTES = 256 * 1024;
  const BADGE_COLORS = { error: '#c62828', warn: '#ef6c00' };

  function S() {
    return global.IonScrape.Storage;
  }

  const t = (k, ...a) => (global.IonScrape && global.IonScrape.t ? global.IonScrape.t(k, ...a) : k);

  function byteSize(v) {
    const json = JSON.stringify(v);
    return typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(json).length : json.length * 2;
  }

  async function listAlerts() {
    return S().get(ALERTS_KEY, []);
  }

  function activeAlerts(list) {
    return (list || []).filter((a) => !a.dismissed);
  }

  // Dopisuje alerty przebiegu. ctx: { recipeId, recipeName, hostname, historyId, source }.
  async function addAlerts(alerts, ctx = {}, now = Date.now()) {
    if (!alerts || !alerts.length) return listAlerts();
    const list = await listAlerts();
    for (const a of alerts) {
      const existing = list.find((x) => !x.dismissed && x.code === a.code && x.recipeId === (ctx.recipeId || null));
      if (existing) {
        existing.count = (existing.count || 1) + 1;
        existing.lastAt = now;
        existing.message = String(a.message).slice(0, 400);
        existing.severity = a.severity === 'error' || existing.severity === 'error' ? 'error' : 'warn';
        existing.historyId = ctx.historyId || existing.historyId || null;
        continue;
      }
      list.unshift({
        id: S().genId(),
        code: String(a.code).slice(0, 120),
        severity: a.severity === 'error' ? 'error' : 'warn',
        message: String(a.message).slice(0, 400),
        recipeId: ctx.recipeId || null,
        recipeName: ctx.recipeName || '',
        hostname: ctx.hostname || '',
        historyId: ctx.historyId || null,
        source: ctx.source || '',
        firstAt: now,
        lastAt: now,
        count: 1,
        isNew: !!a.isNew,
        dismissed: false,
      });
    }
    // Limit: najpierw wypadają odrzucone, potem najstarsze.
    let trimmed = list;
    if (trimmed.length > MAX_ALERTS) {
      const active = trimmed.filter((a) => !a.dismissed);
      const dismissed = trimmed.filter((a) => a.dismissed);
      trimmed = active.concat(dismissed).slice(0, MAX_ALERTS).sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0));
    }
    await S().set(ALERTS_KEY, trimmed);
    return trimmed;
  }

  async function dismiss(id) {
    const list = await listAlerts();
    for (const a of list) if (a.id === id) a.dismissed = true;
    await S().set(ALERTS_KEY, list);
    return list;
  }

  // „Cofnij” odrzucenia alertu (Ustawienia, v0.1.46): przywraca dokładnie
  // zapamiętany rekord (to samo id) w miejscu bieżącego.
  async function restoreAlert(record) {
    if (!record || !record.id) return { ok: false, error: 'bad-record' };
    const list = await listAlerts();
    const i = list.findIndex((a) => a.id === record.id);
    if (i < 0) return { ok: false, error: 'missing' };
    list[i] = record;
    await S().set(ALERTS_KEY, list);
    return { ok: true };
  }

  async function dismissAll() {
    const list = await listAlerts();
    for (const a of list) a.dismissed = true;
    await S().set(ALERTS_KEY, list);
    return list;
  }

  async function clearAll() {
    await S().set(ALERTS_KEY, []);
  }

  async function activeCount() {
    return activeAlerts(await listAlerts()).length;
  }

  // Badge na ikonie wtyczki: liczba aktywnych alertów (pusto, gdy brak).
  async function updateBadge(chromeApi = global.chrome) {
    const action = chromeApi && chromeApi.action;
    if (!action || typeof action.setBadgeText !== 'function') return null;
    const active = activeAlerts(await listAlerts());
    const n = active.length;
    const text = n ? (n > 99 ? '99+' : String(n)) : '';
    try {
      await action.setBadgeText({ text });
      if (n && typeof action.setBadgeBackgroundColor === 'function') {
        await action.setBadgeBackgroundColor({ color: active.some((a) => a.severity === 'error') ? BADGE_COLORS.error : BADGE_COLORS.warn });
      }
      if (typeof action.setTitle === 'function') {
        await action.setTitle({ title: n ? t('opBadgeAlerts', n) : t('extActionTitle') });
      }
    } catch {
      /* np. brak ikony w kontekście testowym */
    }
    return text;
  }

  // ---- Stan walidacji przepisu ----

  async function getState(recipeId) {
    if (!recipeId) return null;
    return S().get(STATE_PREFIX + recipeId, null);
  }

  async function saveState(recipeId, state) {
    if (!recipeId || !state) return null;
    let s = state;
    if (byteSize(s) > MAX_STATE_BYTES) s = { ...s, values: {}, valuesDropped: true };
    await S().set(STATE_PREFIX + recipeId, s);
    return s;
  }

  async function clearState(recipeId) {
    if (recipeId) await S().removeKeys([STATE_PREFIX + recipeId]);
  }

  global.IonScrape.DataAlerts = {
    ALERTS_KEY,
    STATE_PREFIX,
    MAX_ALERTS,
    MAX_STATE_BYTES,
    listAlerts,
    activeAlerts,
    addAlerts,
    dismiss,
    restoreAlert,
    dismissAll,
    clearAll,
    activeCount,
    updateBadge,
    getState,
    saveState,
    clearState,
  };
})(typeof window !== 'undefined' ? window : self);
