/*
 * IonScrape — automatyzacja kliknięć W TLE (service worker, v0.1.42).
 *
 * Integracja z background/taskRunner.js przez HAKI (bez przebudowy runnera):
 *  - nowa faza zadania 'automation' PRZED 'list' (initialPhase); pętla
 *    zadania woła step() — JEDNA akcja (krok albo warunek) na wywołanie,
 *    checkpoint po każdej, więc pauza/anulowanie/uśpienie workera działają
 *    jak dla paginacji, a nawigacja w trakcie sekwencji to po prostu kolejny
 *    krok (stary content script ginie, kursor jest w chrome.storage),
 *  - gate() przy starcie zadania/partii: automatyzacja musi być
 *    POTWIERDZONA przez użytkownika (podpis kroków) i poprawna,
 *  - historyMeta() do wpisu w historii (kroki ok/pominięte/błędy, czas).
 *
 * Wznowienie po przerwaniu: przed wysłaniem kroku do strony zapisujemy
 * znacznik inFlight. Jeśli worker zginie w trakcie, wznowiona pętla NIE
 * powtarza kroków, które mogły już zadziałać (klik, klawisz, zaznaczenie —
 * ochrona przed podwójnym kliknięciem/zakupem): krok jest oznaczany
 * ostrzeżeniem i sekwencja idzie dalej. Kroki idempotentne (wpisanie
 * wartości, wybór z listy, przewinięcie, czekanie) są powtarzane. Dodatkowo
 * content script pamięta klucze wykonanych kroków w danym dokumencie.
 *
 * Bezpieczeństwo:
 *  - przed KAŻDYM krokiem: zgoda na domenę bieżącej strony; krok „przejdź
 *    do” na domenę bez zgody = zadanie 'blocked' bez nawigacji i bez
 *    wstrzyknięcia; z tła nigdy nie prosimy o zgodę,
 *  - CAPTCHA/wyzwanie/blokada (content/pageGuard.js) = stop ('rejected')
 *    albo — tylko przy ręcznym uruchomieniu i opcji „czekaj” — pauza do
 *    ręcznego wznowienia; nic nie jest obchodzone,
 *  - pole wrażliwe: ręczne uruchomienie = pauza „wprowadź ręcznie”;
 *    harmonogram/partia = zatrzymanie (nikt nie może wpisać danych),
 *  - limity z shared/automation.js (czas, akcje, kliknięcia, iteracje)
 *    i STAŁY odstęp między krokami (bez losowego jittera).
 *
 * Nagrywanie (sesja w chrome.storage.session — przeżywa nawigację i
 * uśpienie workera): panel → AUTO_REC_START; content script każdej
 * załadowanej strony tej karty pyta AUTO_REC_QUERY i wznawia nagrywanie;
 * kroki (już bez wartości pól wrażliwych) przychodzą AUTO_REC_EVENT.
 *
 * Baner „Stop” na stronie (v0.1.46): pushBanner() przy każdym rozgłoszeniu
 * stanu zadania wysyła AUTO_BANNER do ramki głównej karty zadania; nowy
 * content script po nawigacji pyta AUTO_BANNER_QUERY. Przycisk banera
 * wysyła ISTNIEJĄCE TASK_CONTROL 'cancel' / AUTO_REC_STOP — ze strony
 * przyjmowane tylko dla zadania/nagrywania własnej karty (controlFromPage).
 */
(function (global) {
  const IS = global.IonScrape;
  // Napisy UI (shared/strings.js). Nazwa T, nie t — w pliku są zmienne
  // lokalne `t` (karta) i `t0` (czas).
  const T = (k, ...a) => (global.IonScrape && global.IonScrape.t ? global.IonScrape.t(k, ...a) : k);
  const A = () => IS.Automation;
  const REC_KEY = 'ionscrape_auto_rec';
  const INTERACTIVE_SOURCES = ['manual', 'automation'];
  const LOG_TAIL = 30;

  function isActive(recipe) {
    return !!(recipe && recipe.automation && recipe.automation.enabled && (recipe.automation.steps || []).length && A());
  }

  function initialPhase(recipe) {
    return isActive(recipe) ? 'automation' : 'list';
  }

  // Zwraca komunikat błędu (nie wolno uruchomić) albo null.
  function gate(recipe) {
    if (!isActive(recipe)) return null;
    const a = recipe.automation;
    if (!a.confirmed) {
      return T('bgAutoNotConfirmed');
    }
    const v = A().validate({ ...a, enabled: true });
    if (!v.ok) return T('bgAutoHasErrors', v.errors.slice(0, 3).join(' '));
    const extractable = IS.RecipeSchema.isExtractable(recipe);
    if (!extractable && (a.runBefore === 'extract' || A().hasExtractStep(a.steps))) {
      return T('bgAutoNeedsFields');
    }
    return null;
  }

  function interactive(task) {
    return !task.parentId && INTERACTIVE_SOURCES.includes(task.source);
  }

  function needsUser(task) {
    return !!(task && task.phase === 'automation' && task.autoCursor && task.autoCursor.awaitUser);
  }

  function hostOf(url) {
    try {
      return new URL(url).hostname;
    } catch {
      return String(url || '');
    }
  }

  function summary(task) {
    const c = task.autoCursor;
    if (!c) return null;
    const a = (task.recipe && task.recipe.automation) || {};
    return {
      stepsOk: c.counts.ok,
      stepsSkipped: c.counts.skipped,
      stepsFailed: c.counts.failed,
      warnings: c.counts.warn,
      actions: c.actions,
      clicks: c.clicks,
      durationMs: Math.round(c.activeMs),
      runBefore: a.runBefore || 'extract',
      inputs: ((a.inputs && a.inputs.values) || []).length,
      completed: !!c.done,
      log: c.log.slice(-LOG_TAIL).map((l) => ({ n: l.n || null, type: l.type || '', status: l.status || '', message: String(l.message || '').slice(0, 200) })),
    };
  }

  function historyMeta(task) {
    return task && task.autoCursor ? summary(task) : null;
  }

  // ---------- Kontekst wykonania ----------

  function ctxFor(task) {
    const prog = task.recipe.automation;
    const cur = task.autoCursor || (task.autoCursor = A().createCursor());
    const nums = A().numbering(prog.steps);
    const values = (prog.inputs && prog.inputs.values) || [];
    const vars = () =>
      A().templateVars({ iteration: A().currentIteration(cur), value: values[cur.inputIndex] || '', name: (prog.inputs && prog.inputs.name) || 'wartosc', now: task.startedAt || task.createdAt || Date.now() });
    return { prog, cur, nums, values, vars };
  }

  function stepLabel(ctx, step) {
    return T('bgAutoStepLabel', ctx.nums.map[step.id] || '?', ctx.nums.total, A().TYPE_LABELS[step.type] || step.type);
  }

  function log(ctx, step, status, message) {
    A().addLog(ctx.cur, { n: step ? ctx.nums.map[step.id] : null, type: step ? step.type : '', status, message, input: ctx.cur.inputIndex });
  }

  async function save(task, rows, h, message) {
    if (message) task.message = message;
    await IS.Tasks.checkpoint(task, rows);
    h.broadcast(task);
  }

  async function pauseBetween(task, ctx, h) {
    const ms = ctx.prog.stepDelayMs || A().LIMITS.stepDelayMs[2];
    const t0 = Date.now();
    await h.interruptibleSleep(ms, task.id);
    A().addTime(ctx.cur, Date.now() - t0);
  }

  async function stepFrameId(task, step, h) {
    if (!step.frame) return 0;
    const id = IS.Frames.pick(step.frame, await h.listFrames(task.tabId));
    return id === null ? null : id;
  }

  // Po nawigacji: strona załadowana, adres widoczny (inaczej przekierowanie
  // na domenę bez zgody), zgoda na domenę docelową.
  async function afterNavigation(task, ctx, h) {
    try {
      await h.waitForTabComplete(task.tabId, h.config.tabLoadTimeoutMs);
    } catch (err) {
      const t = await h.getTab(task.tabId);
      if (!t || t.status !== 'complete') throw err;
    }
    const tab = await h.getTab(task.tabId);
    if (!tab) throw h.TaskError(T('bgAutoTabClosedDuring'), { fatal: true, code: 'tab-closed' });
    if (!tab.url) throw h.TaskError(h.redirectBlockedMessage(task.cursor.url || task.startUrl), { fatal: true, code: 'permission' });
    await h.assertPermission(tab.url);
    task.cursor.url = tab.url;
    // Nawigacja „należy” do akcji, która właśnie się kończy (afterExec doda 1).
    ctx.cur.lastNavAction = ctx.cur.actions + 1;
    return tab;
  }

  function navBlockedMessage(label, url) {
    return T('bgAutoNavBlocked', label, hostOf(url));
  }

  // Czeka na zdarzenie „loading” karty (nawigacja) do timeoutMs.
  function waitForLoading(tabId, timeoutMs) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (v) => {
        if (done) return;
        done = true;
        chrome.tabs.onUpdated.removeListener(listener);
        clearTimeout(timer);
        resolve(v);
      };
      const listener = (id, info) => {
        if (id === tabId && info && info.status === 'loading') finish(true);
      };
      chrome.tabs.onUpdated.addListener(listener);
      const timer = setTimeout(() => finish(false), Math.max(0, timeoutMs));
    });
  }

  // ---------- Wynik kroku ----------

  // Błąd kroku: ponowienia (retry kroku + 2 przy onError 'retry'), potem
  // krok opcjonalny = pominięty, onError 'skip' = błąd i dalej, 'stop' = koniec.
  async function onFailure(task, rows, ctx, step, res, h) {
    const label = stepLabel(ctx, step);
    const cur = ctx.cur;
    cur.attempt = (cur.attempt || 0) + 1;
    const maxRetry = (step.retry || 0) + (ctx.prog.onError === 'retry' ? 2 : 0);
    if (cur.attempt <= maxRetry) {
      log(ctx, step, 'retry', T('bgAutoRetryLog', label, res.message, cur.attempt, maxRetry));
      await save(task, rows, h, T('bgAutoRetrying', label, res.message, cur.attempt, maxRetry));
      await pauseBetween(task, ctx, h);
      return null;
    }
    if (step.optional) return { status: 'skipped', message: T('bgAutoSkippedOptional', label, res.message) };
    if (ctx.prog.onError === 'skip') return { status: 'failed', message: T('bgAutoFailedSkip', label, res.message) };
    throw h.TaskError(T('bgAutoFailedStop', label, res.message), { fatal: true, code: 'automation' });
  }

  function onCaptcha(task, ctx, step, res, h) {
    if (interactive(task) && ctx.prog.onCaptcha === 'wait') {
      ctx.cur.awaitUser = { reason: 'captcha', stepId: step ? step.id : null, message: T('bgAutoCaptchaWait', res.message) };
      log(ctx, step, 'wait', res.message);
      return true;
    }
    throw h.TaskError(T('bgAutoCaptchaStop', res.message), { fatal: true, code: 'captcha' });
  }

  async function finishStep(task, rows, ctx, step, outcome, t0, h) {
    A().afterExec(ctx.cur, step, { status: outcome.status, ms: Date.now() - t0 });
    log(ctx, step, outcome.status, outcome.message);
    if (ctx.cur.clicks > ctx.prog.maxClicks) {
      throw h.TaskError(T('bgAutoClickLimit', ctx.prog.maxClicks), { fatal: true, code: 'automation' });
    }
    if (task.autoUntil && task.autoUntil === step.id) ctx.cur.untilReached = true;
    if (ctx.prog.stepByStep && interactive(task) && !ctx.cur.untilReached) {
      ctx.cur.awaitUser = { reason: 'stepByStep', stepId: step.id, message: T('bgAutoStepByStep', outcome.message) };
    }
    await save(task, rows, h, outcome.message);
    if (!ctx.cur.awaitUser) await pauseBetween(task, ctx, h);
  }

  // ---------- Zbieranie w trakcie sekwencji ----------

  async function extractHere(task, rows, ctx, h) {
    const recipe = task.recipe;
    const frameId = await h.resolveFrameId(task);
    await h.ensureInjected(task.tabId, frameId);
    const guardOpts = await IS.RunValidation.pageRequestOpts(task);
    const res = await h.sendToFrame(task.tabId, frameId, { type: IS.MSG.EXTRACT_PAGE, recipe, ...guardOpts });
    if (!res || res.error) throw h.TaskError(res && res.error ? T('bgAutoExtractFailedError', res.error) : T('bgAutoExtractFailed'));
    const pageUrl = res.url || task.cursor.url;
    const pageNumber = (task.pagesDone || 0) + 1;
    const guard = await IS.RunValidation.onListPage(task, res, { pageUrl, pageNumber });
    task.pagesDone = pageNumber;
    if (guard.stop) return { rows, added: 0, note: guard.stop };
    const pageRows = h.applyComputedForPage(task, guard.rows, pageUrl, pageNumber, rows.length);
    if (ctx.values.length) for (const r of pageRows) r.__wejscie = ctx.values[ctx.cur.inputIndex] || '';
    const merged = h.mergeRows(rows, pageRows, recipe, 'none');
    return { rows: merged.rows, added: merged.added, note: '' };
  }

  // ---------- Koniec sekwencji ----------

  async function endSequence(task, rows, ctx, h) {
    const { prog, cur, values } = ctx;
    const implicit = prog.runBefore === 'extract' && values.length > 0 && !A().hasExtractStep(prog.steps);
    if (implicit && !cur.implicitDone && !cur.untilReached) {
      const r = await extractHere(task, rows, ctx, h);
      cur.implicitDone = true;
      log(ctx, null, 'ok', `${T('bgAutoValueExtracted', values[cur.inputIndex], r.added)}${r.note ? ` ${r.note}` : ''}`);
      await save(task, r.rows, h, T('bgAutoValueRows', cur.inputIndex + 1, values.length, r.added));
      return r.rows;
    }
    cur.implicitDone = false;
    if (!cur.untilReached && values.length && A().nextInput(cur, values.length)) {
      // Następna wartość z listy wejściowej — sekwencja od adresu startowego.
      if (!(await h.hasPermission(task.startUrl))) throw h.TaskError(navBlockedMessage(T('bgAutoBackToStart'), task.startUrl), { fatal: true, code: 'permission' });
      log(ctx, null, 'ok', T('bgAutoValueReturn', cur.inputIndex + 1, values.length, values[cur.inputIndex]));
      await h.navigate(task.tabId, task.startUrl);
      await afterNavigation(task, ctx, h);
      await save(task, rows, h, T('bgAutoValueProgress', cur.inputIndex + 1, values.length));
      return rows;
    }
    cur.done = true;
    const c = cur.counts;
    const secs = Math.round(cur.activeMs / 1000);
    const msg = c.warn ? T('bgAutoDoneWarn', c.ok, c.skipped, c.failed, c.warn, secs) : T('bgAutoDone', c.ok, c.skipped, c.failed, secs);
    task.autoSummary = summary(task);
    if (prog.runBefore === 'only' || task.autoUntil) {
      task.phase = 'finalize';
      task.listStopReason = msg;
      task.message = msg;
    } else if (A().hasExtractStep(prog.steps) || values.length) {
      h.finishList(task, rows, msg);
    } else {
      // Zbieranie przepisem od BIEŻĄCEJ strony (po filtrach/kliknięciach).
      const tab = await h.getTab(task.tabId);
      const mode = h.effectiveMode(task.recipe.pagination);
      if (mode === 'url-pattern' && task.autoListCursor) task.cursor = { ...task.autoListCursor, needsLoad: true };
      else task.cursor = { pageIndex: 0, url: (tab && tab.url) || task.cursor.url, needsLoad: false, visited: [] };
      task.origin = IS.Permissions.originFromUrl(task.cursor.url) || task.origin;
      task.phase = 'list';
      task.message = T('bgAutoGoToList', msg);
    }
    await save(task, rows, h);
    return rows;
  }

  // ---------- Jedna akcja ----------

  async function step(task, rows, h) {
    const ctx = ctxFor(task);
    const { prog, cur } = ctx;

    // (1) Wznowienie po pauzie „czekam na użytkownika”.
    if (cur.awaitUser) {
      const w = cur.awaitUser;
      cur.awaitUser = null;
      const st = w.stepId ? A().findStep(prog.steps, w.stepId) : null;
      if (w.reason === 'sensitive' && st) {
        A().afterExec(cur, st, { status: 'ok', ms: 0 });
        log(ctx, st, 'ok', T('bgAutoManualInput', stepLabel(ctx, st)));
      } else if (w.reason === 'captcha') log(ctx, st, 'ok', T('bgAutoResumedCaptcha'));
      await save(task, rows, h, T('bgAutoResumed'));
    }

    // (2) Przerwanie w trakcie kroku (worker zginął) — patrz komentarz na górze.
    if (cur.inFlight) {
      const f = cur.inFlight;
      cur.inFlight = null;
      const st = A().findStep(prog.steps, f.stepId);
      if (st && A().UNSAFE_REPEAT.includes(st.type)) {
        A().afterExec(cur, st, { status: 'warn', ms: 0 });
        log(ctx, st, 'warn', T('bgAutoInterrupted', stepLabel(ctx, st)));
        await save(task, rows, h);
        return rows;
      }
    }

    // (3) Karta i zgoda na bieżącą stronę.
    if (task.tabId != null && !(await h.getTab(task.tabId)) && cur.actions > 0) {
      throw h.TaskError(T('bgAutoTabClosed'), { fatal: true, code: 'tab-closed' });
    }
    await h.ensureTab(task, 'none');
    const tab = await h.getTab(task.tabId);
    if (!tab) throw h.TaskError(T('bgTaskTabGone'), { code: 'tab-closed' });
    if (!tab.url) throw h.TaskError(h.redirectBlockedMessage(task.cursor.url || task.startUrl), { fatal: true, code: 'permission' });
    await h.assertPermission(tab.url);
    task.cursor.url = tab.url;

    if (cur.untilReached) return endSequence(task, rows, ctx, h);
    const action = A().nextAction(prog, cur);
    if (action.kind === 'fatal') throw h.TaskError(T('bgAutoStopped', action.message), { fatal: true, code: 'automation' });
    if (action.kind === 'limit') {
      cur.counts.warn++;
      log(ctx, action.step, 'warn', `${stepLabel(ctx, action.step)}: ${action.message}`);
      await save(task, rows, h, action.message);
      return rows;
    }
    if (action.kind === 'end') return endSequence(task, rows, ctx, h);

    const s = action.step;
    const label = stepLabel(ctx, s);
    const t0 = Date.now();

    if (action.kind === 'cond') {
      const frameId = await stepFrameId(task, s, h);
      if (frameId === null) throw h.TaskError(T('bgAutoFrameNotFound', label));
      await h.ensureInjected(task.tabId, frameId);
      const res = await h.sendToFrame(task.tabId, frameId, { type: IS.MSG.AUTO_COND, step: s, vars: ctx.vars(), guard: true }, 8000);
      if (!res) throw h.TaskError(T('bgAutoCondNoResponse', label));
      if (res.status === 'captcha') {
        onCaptcha(task, ctx, s, res, h);
        await save(task, rows, h, cur.awaitUser ? cur.awaitUser.message : res.message);
        return rows;
      }
      if (res.status !== 'ok') throw h.TaskError(T('bgAutoCondStopped', label, res.message || T('bgAutoCondError')), { fatal: true, code: 'automation' });
      A().applyCond(prog, cur, action, !!res.value, Date.now() - t0);
      const what =
        s.type === 'loop'
          ? res.value
            ? action.phase === 'enter'
              ? T('bgAutoLoopEnter')
              : T('bgAutoLoopNext')
            : T('bgAutoLoopEnd')
          : res.value
            ? T('bgAutoCondTrue')
            : T('bgAutoCondFalse');
      log(ctx, s, 'ok', `${label}: ${what}.`);
      await save(task, rows, h, `${label}: ${what}.`);
      return rows;
    }

    // ---- exec ----
    let outcome = null;
    if (s.type === 'navigate') {
      const r = A().resolveNavigateUrl(s.url, tab.url, ctx.vars());
      if (!r.ok) outcome = await onFailure(task, rows, ctx, s, { message: r.error }, h);
      else {
        if (!(await h.hasPermission(r.url))) throw h.TaskError(navBlockedMessage(label, r.url), { fatal: true, code: 'permission' });
        await save(task, rows, h, T('bgAutoOpening', label, r.url));
        await h.navigate(task.tabId, r.url);
        await afterNavigation(task, ctx, h);
        outcome = { status: 'ok', message: T('bgAutoOpened', label, r.url) };
      }
    } else if (s.type === 'waitForNavigation') {
      if (cur.lastNavAction != null && cur.lastNavAction === cur.actions) outcome = { status: 'ok', message: T('bgAutoAlreadyLoaded', label) };
      else {
        const nav = await waitForLoading(task.tabId, s.timeoutMs);
        if (nav) {
          await afterNavigation(task, ctx, h);
          outcome = { status: 'ok', message: T('bgAutoLoaded', label, task.cursor.url) };
        } else outcome = await onFailure(task, rows, ctx, s, { message: T('bgAutoNoReload', Math.round(s.timeoutMs / 1000)) }, h);
      }
    } else if (s.type === 'wait' && s.mode === 'time') {
      const ms = Math.min(s.ms || 0, A().LIMITS.waitMs[1]);
      await h.interruptibleSleep(ms, task.id);
      outcome = { status: 'ok', message: T('bgAutoWaited', label, ms) };
    } else if (s.type === 'wait' && s.mode === 'url') {
      const start = tab.url;
      const deadline = Date.now() + s.timeoutMs;
      let hit = false;
      while (Date.now() < deadline) {
        const t = await h.getTab(task.tabId);
        if (t && t.url && (s.value ? t.url.includes(s.value) : t.url !== start)) {
          hit = true;
          break;
        }
        if (!(await h.interruptibleSleep(150, task.id))) break;
      }
      if (hit) {
        await afterNavigation(task, ctx, h);
        outcome = { status: 'ok', message: T('bgAutoUrlChanged', label, task.cursor.url) };
      } else outcome = await onFailure(task, rows, ctx, s, { message: T('bgAutoUrlNoChange', Math.round(s.timeoutMs / 1000)) }, h);
    } else if (s.type === 'extract') {
      const r = await extractHere(task, rows, ctx, h);
      rows = r.rows;
      outcome = { status: r.note ? 'warn' : 'ok', message: `${T('bgAutoExtractRows', label, r.added, rows.length)}${r.note ? ` ${r.note}` : ''}` };
    } else {
      // Krok na elemencie strony — wykonuje content script.
      const frameId = await stepFrameId(task, s, h);
      let res;
      let navigated = false;
      if (frameId === null) res = { status: 'error', code: 'frame', message: T('bgAutoFrameNotFoundShort') };
      else {
        await h.ensureInjected(task.tabId, frameId);
        const key = `${task.id}:${s.id}:${cur.inputIndex}:${A().currentIteration(cur)}:${cur.actions}`;
        cur.inFlight = { stepId: s.id, key, at: Date.now() };
        await save(task, rows, h, `${label}…`);
        const listener = (id, info) => {
          if (id === task.tabId && info && info.status === 'loading') navigated = true;
        };
        chrome.tabs.onUpdated.addListener(listener);
        try {
          res = await h.sendToFrame(task.tabId, frameId, { type: IS.MSG.AUTO_STEP, step: s, vars: ctx.vars(), highlight: !!prog.highlight, key, label: `${ctx.nums.map[s.id]}. ${A().TYPE_LABELS[s.type]}`, guard: true }, (s.timeoutMs || 10000) + 5000);
          // Klik/klawisz mógł uruchomić nawigację — krótka chwila na jej start
          // (dla „po kliknięciu poczekaj na załadowanie” — do timeoutu kroku).
          if (['click', 'press'].includes(s.type) && !navigated) {
            if (s.waitNav && res && res.status === 'ok') navigated = await waitForLoading(task.tabId, s.timeoutMs);
            else await h.interruptibleSleep(300, task.id);
          }
        } finally {
          chrome.tabs.onUpdated.removeListener(listener);
        }
        cur.inFlight = null;
        if (!res && navigated) res = { status: 'ok', note: T('bgAutoReloadedNote') };
        if (navigated) await afterNavigation(task, ctx, h);
        if (!res) throw h.TaskError(T('bgAutoNoResponse', label));
      }
      if (res.status === 'ok') {
        if (s.type === 'click' && s.waitNav && !navigated) outcome = { status: 'warn', message: T('bgAutoClickNoReload', label) };
        else {
          const key = res.note ? (navigated ? 'bgAutoStepOkNoteReloaded' : 'bgAutoStepOkNote') : navigated ? 'bgAutoStepOkReloaded' : 'bgAutoStepOk';
          outcome = { status: 'ok', message: T(key, label, res.note) };
        }
      } else if (res.status === 'needsUser') {
        if (!interactive(task)) {
          throw h.TaskError(T('bgAutoBackgroundCannot', label, res.message), { fatal: true, code: 'automation' });
        }
        cur.awaitUser = { reason: 'sensitive', stepId: s.id, message: `${label}: ${res.message.replace(T('bgAutoQuotedContinue'), T('bgAutoQuotedResume'))}` };
        log(ctx, s, 'wait', cur.awaitUser.message);
        await save(task, rows, h, cur.awaitUser.message);
        return rows;
      } else if (res.status === 'captcha') {
        onCaptcha(task, ctx, s, res, h);
        await save(task, rows, h, cur.awaitUser ? cur.awaitUser.message : res.message);
        return rows;
      } else outcome = await onFailure(task, rows, ctx, s, res, h);
    }
    if (!outcome) return rows; // ponowienie — ten sam krok w następnym wywołaniu
    await finishStep(task, rows, ctx, s, outcome, t0, h);
    return rows;
  }

  // ---------- Nagrywanie (sesja w chrome.storage.session) ----------

  async function getRec() {
    if (!chrome.storage || !chrome.storage.session) return null;
    const res = await chrome.storage.session.get(REC_KEY);
    return (res && res[REC_KEY]) || null;
  }

  async function setRec(rec) {
    await chrome.storage.session.set({ [REC_KEY]: rec });
    try {
      chrome.runtime.sendMessage({ type: IS.MSG.AUTO_REC_UPDATE, rec }, () => void chrome.runtime.lastError);
    } catch {
      /* panel zamknięty */
    }
    return rec;
  }

  function sendToTabAllFrames(tabId, msg) {
    return new Promise((resolve) => {
      try {
        chrome.tabs.sendMessage(tabId, msg, (res) => {
          void chrome.runtime.lastError;
          resolve(res || null);
        });
      } catch {
        resolve(null);
      }
    });
  }

  let H = null; // narzędzia runnera (bind)

  async function recStart(tabId) {
    let tab = null;
    try {
      tab = await chrome.tabs.get(tabId);
    } catch {
      tab = null;
    }
    if (!tab || !tab.url) return { error: T('bgRecNoTab') };
    const origin = IS.Permissions.originFromUrl(tab.url);
    if (!origin || !(await IS.Permissions.isApproved(origin))) return { error: T('bgRecNoPermission', hostOf(tab.url)) };
    const rec = { tabId, active: true, startedAt: Date.now(), steps: [], lastClickAt: 0, note: '' };
    await setRec(rec);
    if (H) await H.ensureInjected(tabId, 0);
    await sendToTabAllFrames(tabId, { type: IS.MSG.AUTO_REC_START, count: 0 });
    return { rec };
  }

  // Nadawca = content script strony (baner „Stop”), a nie panel/Ustawienia
  // (strony wtyczki mają adres chrome-extension://…, nawet otwarte w karcie).
  function fromPage(sender) {
    if (!sender || !sender.tab || sender.tab.id == null) return false;
    let base = '';
    try {
      base = chrome.runtime.getURL('');
    } catch {
      base = '';
    }
    return !(base && String(sender.url || '').startsWith(base));
  }

  async function recStop(sender) {
    const rec = await getRec();
    if (!rec) return { rec: null };
    const page = fromPage(sender);
    // Baner na stronie może zakończyć WYŁĄCZNIE nagrywanie swojej karty (ramka główna).
    if (page && (!rec.active || sender.tab.id !== rec.tabId || sender.frameId)) return { ignored: true };
    rec.active = false;
    // Zakończone ze strony: kroki dopisze do przepisu panel (AUTO_REC_GET z ack).
    rec.pendingPanel = page;
    await setRec(rec);
    await sendToTabAllFrames(rec.tabId, { type: IS.MSG.AUTO_REC_STOP });
    return { rec };
  }

  async function recEvent(message, sender) {
    const rec = await getRec();
    if (!rec || !rec.active || !sender || !sender.tab || sender.tab.id !== rec.tabId) return { ignored: true };
    const s = A().normalizeStep(message.step);
    if (!s || !['click', 'type', 'select', 'check', 'uncheck', 'press'].includes(s.type)) return { ignored: true };
    const last = rec.steps[rec.steps.length - 1];
    if (message.op === 'replaceLast' && last && last.type === 'type' && s.type === 'type' && last.selector === s.selector) {
      rec.steps[rec.steps.length - 1] = { ...s, id: last.id };
    } else {
      if (rec.steps.length >= A().LIMITS.maxSteps) {
        rec.note = T('bgRecLimit', A().LIMITS.maxSteps);
        await setRec(rec);
        return { ignored: true, limit: true };
      }
      rec.steps.push(s);
    }
    if (s.type === 'click') rec.lastClickAt = Date.now();
    await setRec(rec);
    return { ok: true, count: rec.steps.length };
  }

  async function recQuery(sender) {
    const rec = await getRec();
    const active = !!(rec && rec.active && sender && sender.tab && sender.tab.id === rec.tabId);
    return { active, count: active ? rec.steps.length : 0 };
  }

  // Nawigacja nagrywanej karty: klik tuż przed „loading” = krok z
  // „poczekaj na załadowanie”; strona bez zgody = nagrywanie wstrzymane.
  async function onTabUpdated(tabId, info, tab) {
    const rec = await getRec();
    if (!rec || !rec.active || rec.tabId !== tabId || !info) return;
    if (info.status === 'loading') {
      const last = rec.steps[rec.steps.length - 1];
      if (last && last.type === 'click' && Date.now() - rec.lastClickAt < 2500 && !last.waitNav) {
        last.waitNav = true;
        await setRec(rec);
      }
    } else if (info.status === 'complete') {
      const note = tab && tab.url ? '' : T('bgRecPageNoPermission');
      if (note !== rec.note) {
        rec.note = note;
        await setRec(rec);
      }
    }
  }

  // ---------- Baner „Stop” na stronie (v0.1.46, content/runBanner.js) ----------

  // Stan banera dla zadania (null = brak banera): aktywne zadanie z
  // automatyzacją na znanej karcie. Zadanie-dziecko partii zatrzymuje całą partię.
  function bannerState(task) {
    if (!task || task.tabId == null || task.kind === 'batch' || !IS.Tasks.isActive(task) || !isActive(task.recipe)) return null;
    const steps = task.recipe.automation.steps || [];
    const nums = A().numbering(steps);
    const c = task.autoCursor;
    let current = 0;
    if (c && c.inFlight && nums.map[c.inFlight.stepId]) current = nums.map[c.inFlight.stepId];
    else if (c && c.log && c.log.length) current = c.log[c.log.length - 1].n || 0;
    return {
      kind: 'task',
      taskId: task.parentId || task.id,
      recipeName: String(task.recipeName || task.recipe.name || '').slice(0, 120),
      current,
      total: nums.total,
      status: task.status,
      phase: task.phase,
    };
  }

  const bannerSent = new Map(); // tabId → podpis ostatnio wysłanego stanu
  const bannerTab = new Map(); // taskId → karta z banerem

  function sendBanner(tabId, state) {
    const sig = JSON.stringify(state);
    if (bannerSent.get(tabId) === sig) return;
    if (state) bannerSent.set(tabId, sig);
    else bannerSent.delete(tabId);
    try {
      chrome.tabs.sendMessage(tabId, { type: IS.MSG.AUTO_BANNER, state }, { frameId: 0 }, () => void chrome.runtime.lastError);
    } catch {
      /* karta zamknięta */
    }
  }

  // Wołane przy każdym rozgłoszeniu stanu zadania (taskRunner.broadcast).
  function pushBanner(task) {
    if (!task || !task.id) return;
    const state = bannerState(task);
    const prev = bannerTab.get(task.id);
    if (prev != null && prev !== task.tabId) sendBanner(prev, null);
    if (state) bannerTab.set(task.id, task.tabId);
    else bannerTab.delete(task.id);
    if (task.tabId == null) return;
    // Koniec/błąd/anulowanie: chowamy baner także po restarcie workera (puste mapy).
    if (!state && prev == null && !bannerSent.has(task.tabId) && !isActive(task.recipe)) return;
    sendBanner(task.tabId, state);
  }

  async function bannerQuery(sender) {
    if (!fromPage(sender) || sender.frameId) return { state: null };
    const tabId = sender.tab.id;
    const task = (await IS.Tasks.listTasks()).find((t) => t.tabId === tabId && bannerState(t));
    const state = task ? bannerState(task) : null;
    if (state) bannerSent.set(tabId, JSON.stringify(state));
    return { state };
  }

  // TASK_CONTROL ze strony (przycisk banera): tylko 'cancel', tylko ramka
  // główna i tylko zadanie prowadzone NA KARCIE nadawcy (albo partia, której
  // dziecko działa na tej karcie). Panel i Ustawienia idą zwykłą ścieżką.
  async function controlFromPage(message, sender) {
    const denied = { error: T('bgAutoBannerDenied') };
    if (!fromPage(sender) || sender.frameId || !message || message.action !== 'cancel' || !message.taskId) return denied;
    const task = await IS.Tasks.getTask(message.taskId);
    if (!task || !IS.Tasks.isActive(task)) return denied;
    const tabId = sender.tab.id;
    let owns = !!bannerState(task) && task.tabId === tabId;
    if (!owns && task.kind === 'batch') {
      owns = (await IS.Tasks.listTasks()).some((c) => c.parentId === task.id && c.tabId === tabId && bannerState(c));
    }
    if (!owns) return denied;
    return IS.TaskRunner.control(task.id, 'cancel');
  }

  async function handleMessage(message, sender) {
    const M = IS.MSG;
    switch (message.type) {
      case M.AUTO_REC_START:
        // Nagrywanie uruchamia wyłącznie panel.
        if (fromPage(sender)) return { error: T('bgAutoBannerDenied') };
        return recStart(message.tabId);
      case M.AUTO_REC_STOP:
        return recStop(sender);
      case M.AUTO_REC_EVENT:
        return recEvent(message, sender);
      case M.AUTO_REC_QUERY:
        return recQuery(sender);
      case M.AUTO_REC_GET: {
        if (fromPage(sender)) return { error: T('bgAutoBannerDenied') };
        const rec = await getRec();
        // Panel potwierdza przejęcie kroków nagrania zakończonego ze strony
        // (dokładnie jeden odbiorca dopisuje je do przepisu).
        if (message.ack && rec && rec.pendingPanel) {
          rec.pendingPanel = false;
          await setRec(rec);
          return { rec, acked: true };
        }
        return { rec };
      }
      case M.AUTO_BANNER_QUERY:
        return bannerQuery(sender);
      default:
        return { error: T('bgAutoUnknownCommand') };
    }
  }

  function bind(helpers) {
    H = helpers;
  }

  IS.AutomationRunner = { REC_KEY, isActive, initialPhase, gate, interactive, needsUser, step, historyMeta, summary, handleMessage, onTabUpdated, getRec, bind, fromPage, bannerState, pushBanner, controlFromPage };
})(typeof window !== 'undefined' ? window : self);
