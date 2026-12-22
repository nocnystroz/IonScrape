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
 *
 * Od v0.1.47 badge niesie też stan ZADAŃ W TLE (ionscrape_run_signal) —
 * reguła pierwszeństwa (badgeState, jedno miejsce, test):
 *   1) aktywne alerty danych → liczba alertów (jak dotąd; ważniejsze, bo
 *      trwałe do odrzucenia),
 *   2) trwa zadanie w tle (nie-podrzędne: bez przebiegów URL-i partii) → „…”,
 *   3) zakończone, jeszcze nie obejrzane → „✓” (zakończone/zatrzymane) albo
 *      „✕” (błąd / blokada / odrzucone), tytuł ikony: przepis + liczba wierszy,
 *   4) nic → pusty badge i domyślny tytuł.
 * Znacznik 3) gaśnie po otwarciu panelu (MSG.RUN_BADGE_SEEN). setBadgeText
 * / setTitle nie wymagają żadnych uprawnień.
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};

  const ALERTS_KEY = 'ionscrape_alerts';
  const STATE_PREFIX = 'ionscrape_valstate_';
  const MAX_ALERTS = 200;
  const MAX_STATE_BYTES = 256 * 1024;
  const BADGE_COLORS = { error: '#c62828', warn: '#ef6c00', running: '#546e7a', done: '#2e7d32', failed: '#6d4c41' };
  const RUN_SIGNAL_KEY = 'ionscrape_run_signal';
  const RUN_OK = ['done', 'stopped'];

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

  // ---- Znacznik zakończenia zadania w tle (v0.1.47) ----

  // Zapisywany przez taskRunner po zakończeniu zadania nadrzędnego.
  async function noteRunFinished(task, rowCount, now = Date.now()) {
    if (!task || task.parentId) return null;
    const sig = {
      state: RUN_OK.includes(task.status) ? 'done' : 'failed',
      status: task.status,
      rows: Math.max(0, rowCount || 0),
      name: String(task.recipeName || task.hostname || '').slice(0, 80),
      taskId: task.id || null,
      at: now,
    };
    await S().set(RUN_SIGNAL_KEY, sig);
    return sig;
  }

  async function getRunSignal() {
    return S().get(RUN_SIGNAL_KEY, null);
  }

  // Panel otwarty → znacznik obejrzany (alerty zostają bez zmian).
  async function clearRunSignal() {
    const had = await getRunSignal();
    if (had) await S().removeKeys([RUN_SIGNAL_KEY]);
    return !!had;
  }

  async function runningCount() {
    const T = global.IonScrape && global.IonScrape.Tasks;
    if (!T || typeof T.listTasks !== 'function') return 0;
    try {
      return (await T.listTasks()).filter((task) => T.isActive(task) && !task.parentId).length;
    } catch {
      return 0;
    }
  }

  // Reguła pierwszeństwa badge (czysta funkcja — patrz komentarz na górze).
  function badgeState({ alerts = [], running = 0, signal = null } = {}) {
    const n = alerts.length;
    if (n) {
      return { kind: 'alerts', text: n > 99 ? '99+' : String(n), color: alerts.some((a) => a.severity === 'error') ? BADGE_COLORS.error : BADGE_COLORS.warn, title: t('opBadgeAlerts', n) };
    }
    if (running > 0) return { kind: 'running', text: '…', color: BADGE_COLORS.running, title: t('bdgRunning', running) };
    if (signal && signal.state) {
      const IS = global.IonScrape || {};
      const rows = IS.plural ? IS.plural('cntRow', signal.rows || 0) : String(signal.rows || 0);
      const name = signal.name || t('extName');
      if (signal.state === 'done') return { kind: 'done', text: '✓', color: BADGE_COLORS.done, title: t('bdgDone', name, rows) };
      return { kind: 'failed', text: '✕', color: BADGE_COLORS.failed, title: t('bdgFailed', name, rows) };
    }
    return { kind: 'none', text: '', color: null, title: t('extActionTitle') };
  }

  // Badge na ikonie wtyczki: alerty danych, potem stan zadań w tle.
  async function updateBadge(chromeApi = global.chrome) {
    const action = chromeApi && chromeApi.action;
    if (!action || typeof action.setBadgeText !== 'function') return null;
    let st;
    try {
      const active = activeAlerts(await listAlerts());
      st = badgeState({ alerts: active, running: active.length ? 0 : await runningCount(), signal: active.length ? null : await getRunSignal() });
    } catch {
      return null; // środowisko zamykane (np. worker w trakcie wyładowania)
    }
    try {
      await action.setBadgeText({ text: st.text });
      if (st.color && typeof action.setBadgeBackgroundColor === 'function') {
        await action.setBadgeBackgroundColor({ color: st.color });
      }
      if (typeof action.setTitle === 'function') {
        await action.setTitle({ title: st.title });
      }
    } catch {
      /* np. brak ikony w kontekście testowym */
    }
    return st.text;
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
    badgeState,
    RUN_SIGNAL_KEY,
    BADGE_COLORS,
    noteRunFinished,
    getRunSignal,
    clearRunSignal,
    runningCount,
    getState,
    saveState,
    clearState,
  };
})(typeof window !== 'undefined' ? window : self);
