/*
 * IonScrape — orkiestracja zadań scrapowania W TLE (service worker MV3).
 *
 * Całe zadanie — zbieranie listy z paginacją (także przez prawdziwą
 * nawigację) ORAZ etap "Dane z podstron" — wykonuje service worker, więc NIE
 * wymaga otwartego panelu. Panel i strona ustawień tylko pokazują postęp
 * (TASK_UPDATE) i wysyłają polecenia (TASK_CONTROL: pauza/wznów/anuluj).
 *
 * Odporność na uśpienie workera MV3:
 *  - stan zadania i wiersze żyją w chrome.storage.local (shared/tasks.js),
 *    zapisywane jako checkpoint PO KAŻDYM kroku (jedna strona listy albo
 *    jedna paczka podstron) jednym wywołaniem storage.set;
 *  - kroki są idempotentne: krok przerwany w połowie (worker zabity) jest
 *    po prostu powtarzany od ostatniego checkpointu — strona jest
 *    ekstrahowana ponownie, a deduplikacja odrzuca powtórki;
 *  - chrome.alarms ("ionscrape-keepalive", co 30 s) budzi workera i
 *    wznawia zadania, których pętla zginęła razem z poprzednią instancją;
 *    alarm jest usuwany, gdy nie ma już nic do zrobienia.
 *
 * Prywatność: przed KAŻDYM wstrzyknięciem i każdą nawigacją sprawdzamy
 * chrome.permissions.contains dla domeny docelowej. Jeśli zgoda wygasła lub
 * została cofnięta, zadanie zatrzymuje się ze statusem "blocked" i jasnym
 * komunikatem — nigdy nie wstrzykujemy niczego "po cichu" i nigdy nie prosimy
 * o uprawnienie z tła (to wymaga gestu użytkownika w panelu).
 *
 * Partia „Wiele URL-i naraz” (kind 'batch', od v0.1.36): jedno zadanie-rodzic
 * z listą items[] i statusem per URL. Każdy URL to osobny START — zwykłe
 * zadanie-dziecko (kind 'child') z własną kartą w tle, paginacją z przepisu,
 * ponowieniami z backoffem i sprawdzeniem zgody (także po przekierowaniu).
 * Rodzic jest JEDYNYM zapisującym stan partii: co batchPollMs uzgadnia
 * stan dzieci (reconcileBatch), zbiera wiersze zakończonych dzieci (kolumna
 * __zrodlo), startuje kolejne URL-e z limitem współbieżności i odstępem.
 * URL z domeny bez zgody dostaje status "blocked" BEZ otwierania karty.
 * Id dziecka jest deterministyczne (partia + indeks + numer próby), a status
 * URL-a i jego wiersze trafiają do partii w JEDNYM checkpoincie — po
 * uśpieniu workera nic nie jest zbierane podwójnie ani gubione.
 *
 * Przepis „endpoint JSON” (od v0.1.40): jeden hak na początku listStep —
 * cały krok w background/endpointRunner.js (żądanie wykonuje content script
 * karty tej samej domeny, nie worker).
 *
 * Walidacja wyniku (od v0.1.39): haki w listStep/fetchDetail/finalize/
 * reconcileBatch, cała logika w background/runValidation.js i
 * shared/validation.js. Strona odrzucona przez strażnika (logowanie,
 * CAPTCHA, blokada, błąd…) nie daje wierszy, zatrzymuje paginację, a
 * przebieg bez żadnej zaakceptowanej strony kończy się statusem "rejected"
 * i — jak "blocked" — nie przesuwa linii bazowej diff.
 *
 * Automatyzacja kliknięć (od v0.1.42): faza 'automation' PRZED 'list' —
 * jeden hak w pętli zadania (runTask), bramka przy starcie (startTask/
 * startBatch: automatyzacja musi być potwierdzona) i metadane w historii.
 * Cała logika: background/automationRunner.js + shared/automation.js
 * (wykonanie kroku: content/automation.js). Pole wrażliwe / CAPTCHA przy
 * ręcznym uruchomieniu = pauza „czekam na użytkownika” (status 'paused').
 *
 * Żadnej komunikacji sieciowej poza zwykłym otwieraniem stron w kartach —
 * z JEDNYM wyjątkiem (v0.1.41): wysyłka wyników na webhook użytkownika,
 * wyłącznie przy jawnie włączonym trybie automatycznym i istniejącej zgodzie
 * na origin webhooka (background/webhookRunner.js, shared/webhook.js).
 */
(function (global) {
  const IS = global.IonScrape;
  // Napisy UI (shared/strings.js). Nazwa T, nie t — w pliku jest wiele
  // zmiennych lokalnych `t` (karta, zadanie).
  const T = (k, ...a) => (global.IonScrape && global.IonScrape.t ? global.IonScrape.t(k, ...a) : k);
  // Licznik z odmianą („5 rekordów”) — IonScrape.plural z shared/strings.js.
  const NP = (b, n) => (global.IonScrape && global.IonScrape.plural ? global.IonScrape.plural(b, n) : String(n));

  const config = {
    contentFiles: [
      'shared/messaging.js',
      // Napisy UI (chrome.i18n + fallback PL) — jako pierwsze, bo korzystają z
      // nich moduły niżej (komunikaty na stronie, statusy, powody odrzuceń).
      'shared/strings.js',
      'shared/storage.js',
      'content/selectorEngine.js',
      'content/overlay.js',
      'content/listDetector.js',
      'shared/fieldTypes.js',
      'shared/structuredData.js',
      'content/structuredData.js',
      'content/extractor.js',
      'content/paginator.js',
      'content/pageCleaner.js',
      'content/htmlSnapshot.js',
      'content/pageGuard.js',
      'shared/automation.js',
      'content/automation.js',
      // Baner „Stop” na stronie podczas automatyzacji/nagrywania (v0.1.46).
      'content/runBanner.js',
      'shared/extractors.js',
      'content/quickExtract.js',
      'shared/screenshot.js',
      'content/screenshot.js',
      'content/print.js',
      'shared/endpointSource.js',
      'shared/netHook.js',
      'content/netCapture.js',
      // „Warstwa nad stroną” (v0.1.43): bezpieczne wyrażenia (walidacja),
      // logika adnotacji i nakładka — przed content.js, który ją uruchamia.
      'shared/validation.js',
      'shared/annotations.js',
      'content/pageLayer.js',
      'content/content.js',
    ],
    contentCss: 'content/contentStyles.css',
    tabLoadTimeoutMs: 20000,
    messageTimeoutMs: 45000,
    backoffBaseMs: 1500,
    backoffMaxMs: 30000,
    maxRetries: 2,
    maxConcurrentTasks: 2,
    keepaliveAlarm: 'ionscrape-keepalive',
    keepalivePeriodMinutes: 0.5,
    pingAttempts: 6,
    pingDelayMs: 150,
    hardMaxPages: 300,
    maxVisited: 500,
    sleepSliceMs: 100,
    batchPollMs: 250,
    imageTimeoutMs: 120000,
  };

  const NAV_MODES = ['next-href', 'url-pattern'];

  const loops = new Map(); // taskId -> Promise pętli w TEJ instancji workera
  const controlFlags = new Map(); // taskId -> 'pause' | 'cancel' | 'block'
  const blockMessages = new Map();
  const CTL_PREFIX = 'ionscrape_task_ctl_';
  const FLAG_PRIORITY = { pause: 1, cancel: 2, block: 3 };

  // Polecenie dla ŻYWEJ pętli: w pamięci (natychmiast) ORAZ w storage —
  // jeśli worker zginie, zanim pętla je odczyta, wznowiona pętla i tak je
  // wykona (zamiast "zapomnieć" o pauzie/anulowaniu). Silniejsze polecenie
  // (block > cancel > pause) nie jest nadpisywane słabszym.
  async function setControlFlag(id, flag, message) {
    const current = controlFlags.get(id);
    if (current && FLAG_PRIORITY[current] >= FLAG_PRIORITY[flag]) return;
    controlFlags.set(id, flag);
    if (message) blockMessages.set(id, message);
    await IS.Storage.set(CTL_PREFIX + id, { flag, message: message || null });
  }

  async function clearControlFlag(id) {
    controlFlags.delete(id);
    await IS.Storage.removeKeys([CTL_PREFIX + id]);
  }

  // ---------------- Drobne narzędzia ----------------

  function TaskError(message, { fatal = false, code = null } = {}) {
    const err = new Error(message);
    err.fatal = fatal;
    err.code = code;
    return err;
  }

  function hostnameOf(url) {
    try {
      return new URL(url).hostname;
    } catch {
      return String(url || '');
    }
  }

  function permissionMessage(url) {
    return T('bgPermissionMissing', hostnameOf(url));
  }

  function redirectBlockedMessage(url) {
    return T('bgRedirectBlocked', url);
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  // Sen przerywany poleceniem pauzy/anulowania (sprawdzane co sleepSliceMs).
  async function interruptibleSleep(ms, taskId) {
    const deadline = Date.now() + Math.max(0, ms || 0);
    while (Date.now() < deadline) {
      if (controlFlags.has(taskId)) return false;
      await sleep(Math.min(config.sleepSliceMs, deadline - Date.now()));
    }
    return !controlFlags.has(taskId);
  }

  function backoffDelay(attempt) {
    return Math.min(config.backoffMaxMs, config.backoffBaseMs * Math.pow(2, Math.max(0, attempt - 1)));
  }

  // Badge ikony (v0.1.47): „…” w trakcie, „✓”/„✕” po zakończeniu — alerty
  // danych mają pierwszeństwo (shared/dataAlerts.js → badgeState). Bez
  // nowych uprawnień; błąd badge nigdy nie przerywa zadania.
  function badgeChanged() {
    try {
      if (IS.DataAlerts && IS.DataAlerts.updateBadge) Promise.resolve(IS.DataAlerts.updateBadge()).catch(() => {});
    } catch {
      /* badge nieistotny */
    }
  }

  function broadcast(task) {
    try {
      chrome.runtime.sendMessage({ type: IS.MSG.TASK_UPDATE, task: IS.Tasks.summarize(task) }, () => void chrome.runtime.lastError);
    } catch {
      /* brak odbiorców (panel zamknięty) — to normalne */
    }
    // Baner „Stop” na karcie zadania z automatyzacją (v0.1.46).
    if (IS.AutomationRunner && IS.AutomationRunner.pushBanner) IS.AutomationRunner.pushBanner(task);
  }

  // v0.1.48 — decyzja (b): zadania w tle (harmonogram, partie, „uruchom
  // ponownie”, dane z podstron) działają tylko na domenach JAWNIE
  // zatwierdzonych. W opcjonalnym trybie „wszystkie strony” samo
  // permissions.contains zwraca true wszędzie, więc pytamy isApproved
  // (konkretna zgoda Chrome albo aktywny wpis whitelisty). Z tła nadal
  // nigdy nie prosimy o zgodę.
  async function hasPermission(url) {
    const origin = IS.Permissions.originFromUrl(url);
    if (!origin) return false;
    return IS.Permissions.isApproved(origin);
  }

  async function assertPermission(url) {
    if (!IS.Permissions.originFromUrl(url)) {
      throw TaskError(T('bgUnsupportedUrl', url), { fatal: true, code: 'unsupported' });
    }
    if (!(await hasPermission(url))) throw TaskError(permissionMessage(url), { fatal: true, code: 'permission' });
  }

  // ---------------- Karty, wiadomości, wstrzykiwanie ----------------

  function sendToFrame(tabId, frameId, message, timeoutMs) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (value) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(value);
      };
      const timer = setTimeout(() => finish(null), timeoutMs || config.messageTimeoutMs);
      try {
        chrome.tabs.sendMessage(tabId, message, { frameId: frameId || 0 }, (res) => {
          if (chrome.runtime.lastError) finish(null);
          else finish(res === undefined ? null : res);
        });
      } catch {
        finish(null);
      }
    });
  }

  // Czeka na status "complete" karty. requireEvent=true: ignoruje stan
  // bieżący i czeka na ZDARZENIE (po tabs.update stary dokument wciąż
  // raportuje "complete" przez chwilę).
  function waitForTabComplete(tabId, timeoutMs, { requireEvent = false } = {}) {
    let cancel;
    const promise = new Promise((resolve, reject) => {
      let done = false;
      const finish = (err) => {
        if (done) return;
        done = true;
        chrome.tabs.onUpdated.removeListener(listener);
        clearTimeout(timer);
        if (err) reject(err);
        else resolve();
      };
      const listener = (id, info) => {
        if (id === tabId && info && info.status === 'complete') finish();
      };
      chrome.tabs.onUpdated.addListener(listener);
      const timer = setTimeout(
        () => finish(TaskError(T('bgTabLoadTimeout', Math.round(timeoutMs / 1000)))),
        timeoutMs
      );
      cancel = () => finish();
      if (!requireEvent) {
        Promise.resolve()
          .then(() => chrome.tabs.get(tabId))
          .then((tab) => {
            if (tab && tab.status === 'complete') finish();
          })
          .catch(() => finish(TaskError(T('bgTabClosed'), { code: 'tab-closed' })));
      }
    });
    promise.cancel = cancel;
    return promise;
  }

  async function navigate(tabId, url) {
    const wait = waitForTabComplete(tabId, config.tabLoadTimeoutMs, { requireEvent: true });
    try {
      await chrome.tabs.update(tabId, { url });
    } catch (err) {
      wait.cancel();
      throw TaskError(T('bgOpenPageFailed', err.message || err), { code: 'tab-closed' });
    }
    await wait;
  }

  async function getTab(tabId) {
    if (tabId == null) return null;
    try {
      return await chrome.tabs.get(tabId);
    } catch {
      return null;
    }
  }

  async function ping(tabId, frameId) {
    const res = await sendToFrame(tabId, frameId, { type: IS.MSG.PING }, 1500);
    return !!(res && res.ok);
  }

  async function ensureInjected(tabId, frameId = 0) {
    if (await ping(tabId, frameId)) return;
    try {
      // allFrames: Chrome wstrzyknie skrypt tylko do ramek z domen, na
      // które użytkownik dał zgodę — pozostałe są pomijane. W trybie
      // „wszystkie strony” (v0.1.48) tylko ramki z domen jawnie zatwierdzonych.
      const target = await IS.Permissions.injectionTarget(tabId);
      await chrome.scripting.insertCSS({ target, files: [config.contentCss] });
      await chrome.scripting.executeScript({ target, files: config.contentFiles });
    } catch {
      try {
        await chrome.scripting.executeScript({ target: { tabId, frameIds: [frameId || 0] }, files: config.contentFiles });
      } catch (err) {
        throw TaskError(T('bgInjectFailed', err.message || err));
      }
    }
    for (let i = 0; i < config.pingAttempts; i++) {
      if (await ping(tabId, frameId)) return;
      await sleep(config.pingDelayMs);
    }
    throw TaskError(T('bgScriptNotResponding'));
  }

  async function listFrames(tabId) {
    try {
      const results = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: IS.Frames.probe });
      return IS.Permissions.filterFrames(IS.Frames.fromInjectionResults(results));
    } catch {
      return [];
    }
  }

  async function resolveFrameId(task) {
    const desc = task.recipe && task.recipe.frame;
    if (!desc) return 0;
    const id = IS.Frames.pick(desc, await listFrames(task.tabId));
    if (id === null) {
      throw TaskError(T('bgFrameNotFound', desc.url));
    }
    return id;
  }

  // Karta zadania: istniejąca (panel uruchomił na bieżącej karcie) albo nowa,
  // nieaktywna karta w tle (harmonogram, "uruchom ponownie", zamknięta karta).
  async function ensureTab(task, mode) {
    const existing = await getTab(task.tabId);
    if (existing) return existing;
    if (task.tabId != null && task.cursor.pageIndex > 0 && !NAV_MODES.includes(mode) && !task.cursor.arrivedByNavigation) {
      throw TaskError(T('bgTaskTabClosedAjax'), { fatal: true, code: 'tab-closed' });
    }
    const url = task.cursor.url || task.startUrl;
    await assertPermission(url);
    const tab = await chrome.tabs.create({ url, active: false });
    task.tabId = tab.id;
    task.ownsTab = true;
    task.cursor.needsLoad = false;
    await waitForTabComplete(tab.id, config.tabLoadTimeoutMs);
    return (await getTab(tab.id)) || tab;
  }

  // ---------------- Scalanie wierszy ----------------

  function effectiveMode(pagination) {
    if (!pagination || !pagination.enabled || pagination.mode === 'none') return 'none';
    return pagination.mode || 'click-next';
  }

  function dedupeEnabled(recipe, mode) {
    if (recipe.dedupe && recipe.dedupe.enabled !== undefined) return !!recipe.dedupe.enabled;
    return mode !== 'infinite-scroll';
  }

  // Klucz deduplikacji: pola z keyFields albo wszystkie pola DANYCH — bez
  // kolumn technicznych „__” (np. __bledy, __ctx) i bez pól obliczanych
  // o wartościach zmiennych (numer wiersza/strony, data bieżąca): przy
  // „Pokaż więcej”/infinite scroll ten sam wiersz dostaje wtedy inny numer
  // i deduplikacja przestałaby go rozpoznawać.
  function fingerprint(row, keyFields, ignore) {
    const keys =
      keyFields && keyFields.length ? keyFields : Object.keys(row).filter((k) => !k.startsWith('__') && !(ignore && ignore.includes(k)));
    return keys.map((k) => String(row[k] ?? '')).join('||');
  }

  function volatileFields(recipe) {
    return IS.Computed && recipe ? IS.Computed.volatileFields(recipe.fields) : [];
  }

  // ---------------- Pola obliczane (shared/computed.js) ----------------
  //
  // Liczone DWA razy, tym samym modułem co w panelu:
  //  1) na każdej stronie listy, PRZED deduplikacją — żeby klucz
  //     deduplikacji mógł korzystać z pól obliczanych (pola z podstron są
  //     wtedy jeszcze puste),
  //  2) w finalize — po dociągnięciu podstron i z ostatecznym numerem
  //     wiersza. Kontekst strony (numer, adres) wiersz niesie do tego czasu
  //     w kolumnie technicznej __ctx, usuwanej przed zapisem wyniku.
  // „Bieżąca data” = start zadania (ta sama dla wszystkich wierszy przebiegu).
  function hasComputed(recipe) {
    return !!(IS.Computed && recipe && IS.Computed.hasComputed(recipe.fields));
  }

  function computeCtx(task, row, rowNumber) {
    const c = (row && row.__ctx) || {};
    return { pageUrl: c.u || '', pageNumber: c.p || null, sourceUrl: task.startUrl, rowNumber, now: task.startedAt || task.createdAt };
  }

  function applyComputedForPage(task, pageRows, pageUrl, pageNumber, startIndex) {
    if (!hasComputed(task.recipe)) return pageRows;
    for (const r of pageRows) r.__ctx = { p: pageNumber, u: pageUrl };
    IS.Computed.applyRows(pageRows, task.recipe.fields, (row, i) => computeCtx(task, row, startIndex + i + 1));
    return pageRows;
  }

  function finalizeComputed(task, rows) {
    if (!hasComputed(task.recipe) || task.kind === 'batch') return;
    IS.Computed.applyRows(rows, task.recipe.fields, (row, i) => computeCtx(task, row, i + 1));
    for (const r of rows) delete r.__ctx;
  }

  function mergeRows(existing, incoming, recipe, mode) {
    const dedupe = dedupeEnabled(recipe, mode);
    if (mode === 'infinite-scroll' && !dedupe) {
      // Infinite scroll bez deduplikacji: każda ekstrakcja to PEŁNA bieżąca
      // lista, więc ją podmieniamy (tak jak dotąd: jedna ekstrakcja na końcu).
      return { rows: incoming.slice(), added: Math.max(0, incoming.length - existing.length) };
    }
    if (!dedupe) return { rows: existing.concat(incoming), added: incoming.length };
    const keyFields = (recipe.dedupe && recipe.dedupe.keyFields) || [];
    const ignore = volatileFields(recipe);
    const seen = new Set(existing.map((r) => fingerprint(r, keyFields, ignore)));
    const rows = existing.slice();
    let added = 0;
    for (const row of incoming) {
      const fp = fingerprint(row, keyFields, ignore);
      if (seen.has(fp)) continue;
      seen.add(fp);
      rows.push(row);
      added++;
    }
    return { rows, added };
  }

  // ---------------- Etap 1: lista + paginacja ----------------

  function finishList(task, rows, reason) {
    task.listStopReason = reason;
    const d = task.recipe.detail;
    if (d && d.enabled && d.linkFieldName && (d.fields || []).length && rows.length) {
      // Każdy wiersz dostaje z góry wszystkie kolumny z podstron (choćby
      // puste) — eksport bierze nazwy kolumn z wierszy.
      for (const row of rows) for (const f of d.fields) if (!(f.name in row)) row[f.name] = '';
      task.phase = 'detail';
      task.detailCursor = { index: 0, total: rows.length };
      task.message = T('bgGoToDetail', reason, rows.length);
    } else {
      task.phase = 'finalize';
      task.message = reason;
    }
  }

  // Narzędzia runnera dla kroku endpointu (background/endpointRunner.js).
  const endpointHelpers = {
    TaskError,
    ensureTab,
    getTab,
    assertPermission,
    resolveFrameId,
    ensureInjected,
    sendToFrame,
    mergeRows,
    applyComputedForPage,
    finishList,
    interruptibleSleep,
    broadcast,
    redirectBlockedMessage,
  };

  // Narzędzia runnera dla fazy automatyzacji (background/automationRunner.js).
  const automationHelpers = {
    config,
    TaskError,
    ensureTab,
    getTab,
    hasPermission,
    assertPermission,
    resolveFrameId,
    listFrames,
    ensureInjected,
    sendToFrame,
    navigate,
    waitForTabComplete,
    mergeRows,
    applyComputedForPage,
    finishList,
    interruptibleSleep,
    broadcast,
    redirectBlockedMessage,
    effectiveMode,
  };

  async function listStep(task, rows) {
    const recipe = task.recipe;
    // Przepis „endpoint JSON” (v0.1.40): osobny krok, ta sama pętla zadania.
    if (recipe.source === 'endpoint' && IS.EndpointRunner) return IS.EndpointRunner.listStep(task, rows, endpointHelpers);
    const p = recipe.pagination || {};
    const mode = effectiveMode(p);
    const c = task.cursor;
    const maxPages = Math.min(p.maxPages || 20, config.hardMaxPages);

    await ensureTab(task, mode);
    if (c.needsLoad) {
      await assertPermission(c.url);
      task.message = T('bgOpeningPage', c.pageIndex + 1, c.url);
      broadcast(task);
      await navigate(task.tabId, c.url);
      c.needsLoad = false;
      c.arrivedByNavigation = true;
    }
    const tab = await getTab(task.tabId);
    if (!tab) throw TaskError(T('bgTaskTabGoneLoading'), { code: 'tab-closed' });
    // Chrome nie pokazuje adresu karty (tab.url), gdy wtyczka nie ma zgody
    // na jej domenę — po ZAŁADOWANIU strony oznacza to przekierowanie na
    // domenę bez zgody. Zatrzymujemy się, zamiast próbować wstrzyknięcia.
    if (!tab.url) throw TaskError(redirectBlockedMessage(c.url), { fatal: true, code: 'permission' });
    const pageUrl = tab.url;
    // Także po przekierowaniu na inną domenę — bez zgody nic nie wstrzykujemy.
    await assertPermission(pageUrl);
    c.url = pageUrl;

    const norm = IS.UrlPattern.normalizeUrl(pageUrl);
    const visited = c.visited || (c.visited = []);
    if (c.pageIndex > 0 && c.arrivedByNavigation && visited.includes(norm)) {
      finishList(task, rows, T('bgLoopVisited', pageUrl));
      await IS.Tasks.checkpoint(task, rows);
      broadcast(task);
      return rows;
    }

    const frameId = await resolveFrameId(task);
    await ensureInjected(task.tabId, frameId);
    const guardOpts = await IS.RunValidation.pageRequestOpts(task);
    const res = await sendToFrame(task.tabId, frameId, { type: IS.MSG.EXTRACT_PAGE, recipe, ...guardOpts });
    if (!res || res.error) throw TaskError(res && res.error ? T('bgReadPageFailedError', c.pageIndex + 1, res.error) : T('bgReadPageFailed', c.pageIndex + 1));

    // Strażnik strony (background/runValidation.js): wiersze ze strony
    // logowania/CAPTCHA/blokady/błędu są odrzucane i paginacja staje.
    const guard = await IS.RunValidation.onListPage(task, res, { pageUrl, pageNumber: c.pageIndex + 1 });
    if (guard.stop) {
      if (!visited.includes(norm)) visited.push(norm);
      task.pagesDone = c.pageIndex + 1;
      finishList(task, rows, guard.stop);
      await IS.Tasks.checkpoint(task, rows);
      broadcast(task);
      return rows;
    }
    const pageRows = applyComputedForPage(task, guard.rows, pageUrl, c.pageIndex + 1, rows.length);
    const merged = mergeRows(rows, pageRows, recipe, mode);
    rows = merged.rows;
    if (!visited.includes(norm)) visited.push(norm);
    if (visited.length > config.maxVisited) visited.splice(0, visited.length - config.maxVisited);
    task.pagesDone = c.pageIndex + 1;
    task.lastPageNewRows = merged.added;
    const grace = !!c.resumeGrace;
    c.resumeGrace = false;

    let stop = null;
    const dedupe = dedupeEnabled(recipe, mode);
    if (mode === 'none') stop = T('bgStopCurrentPage');
    else if (c.pageIndex + 1 >= maxPages) stop = T('bgStopMaxPages', maxPages);
    else if (
      c.pageIndex > 0 &&
      !grace &&
      mode !== 'infinite-scroll' &&
      ((res.rows || []).length === 0 || (dedupe && merged.added === 0))
    ) {
      stop = T('bgStopNoNewRows', c.pageIndex + 1);
    }

    let next = null; // { url, needsLoad } albo 'click' / 'scroll'
    if (!stop) {
      if (mode === 'next-href') {
        const n = res.next || {};
        if (!n.found || n.disabled) stop = T('bgStopNoNextLink');
        else if (!n.href) stop = T('bgStopNextNoHref');
        else if (visited.includes(IS.UrlPattern.normalizeUrl(n.href))) {
          stop = T('bgStopNextLoop');
        } else next = { url: n.href };
      } else if (mode === 'url-pattern') {
        const cfg = IS.UrlPattern.normalizeConfig(p.urlPattern);
        const num = IS.UrlPattern.pageNumberAt(cfg, c.pageIndex + 1);
        if (!IS.UrlPattern.isWithinRange(cfg, num)) stop = T('bgStopLastPageNumber', cfg.to);
        else {
          const url = IS.UrlPattern.buildPageUrl(cfg.pattern, num);
          if (visited.includes(IS.UrlPattern.normalizeUrl(url))) stop = T('bgStopSameUrlLoop');
          else next = { url };
        }
      } else if (mode === 'click-next') {
        const n = res.next || {};
        if (!n.found || n.disabled) stop = T('bgStopNoNextButton');
        else next = 'click';
      } else if (mode === 'infinite-scroll') next = 'scroll';
    }

    if (stop) {
      finishList(task, rows, stop);
      await IS.Tasks.checkpoint(task, rows);
      broadcast(task);
      return rows;
    }

    // Checkpoint PRZED przejściem dalej: zebrane wiersze są już bezpieczne.
    task.message = T('bgPageNewRows', c.pageIndex + 1, merged.added);
    if (next && next.url) {
      c.pageIndex += 1;
      c.url = next.url;
      c.needsLoad = true;
      await IS.Tasks.checkpoint(task, rows);
      broadcast(task);
      await interruptibleSleep(p.delayMs, task.id);
      return rows;
    }

    await IS.Tasks.checkpoint(task, rows);
    broadcast(task);
    await interruptibleSleep(p.delayMs, task.id);
    if (controlFlags.has(task.id)) return rows;

    if (next === 'scroll') {
      const r = await sendToFrame(task.tabId, frameId, { type: IS.MSG.PAGINATION_STEP, recipe, action: 'scroll' }, (p.stepTimeoutMs || 4000) + 10000);
      if (r && r.changed) {
        c.pageIndex += 1;
      } else {
        finishList(task, rows, T('bgStopScrollEnded'));
        // Ostatnia, pełna ekstrakcja po ostatnim przewinięciu (bez niej
        // infinite scroll bez deduplikacji gubiłby ostatnią porcję).
        const last = await sendToFrame(task.tabId, frameId, { type: IS.MSG.EXTRACT_PAGE, recipe });
        if (last && last.rows) rows = mergeRows(rows, applyComputedForPage(task, last.rows, c.url, c.pageIndex + 1, rows.length), recipe, mode).rows;
      }
      await IS.Tasks.checkpoint(task, rows);
      broadcast(task);
      return rows;
    }

    // click-next: klik może zaktualizować listę w miejscu (AJAX) ALBO
    // spowodować prawdziwą nawigację — wtedy content script ginie razem ze
    // starą stroną, odpowiedź nie dociera, a my kontynuujemy na nowej stronie.
    let navigated = false;
    const navListener = (id, info) => {
      if (id === task.tabId && info && info.status === 'loading') navigated = true;
    };
    chrome.tabs.onUpdated.addListener(navListener);
    const loadWait = waitForTabComplete(task.tabId, (p.stepTimeoutMs || 4000) + config.tabLoadTimeoutMs, { requireEvent: true });
    loadWait.catch(() => {});
    let r;
    try {
      r = await sendToFrame(task.tabId, frameId, { type: IS.MSG.PAGINATION_STEP, recipe, action: 'click' }, (p.stepTimeoutMs || 4000) + 10000);
    } finally {
      chrome.tabs.onUpdated.removeListener(navListener);
    }
    // Odpowiedź dotarła = content script przeżył klik = aktualizacja w miejscu.
    if (r && r.changed) {
      loadWait.cancel();
      c.pageIndex += 1;
      c.arrivedByNavigation = false;
    } else if (navigated || r === null) {
      try {
        await loadWait;
      } catch {
        const t = await getTab(task.tabId);
        if (!t || t.status !== 'complete') throw TaskError(T('bgNextNotLoaded'));
      }
      const t = await getTab(task.tabId);
      c.pageIndex += 1;
      c.url = (t && t.url) || c.url;
      c.needsLoad = false;
      c.arrivedByNavigation = true;
      task.navigationFollowed = true;
      task.message = T('bgNextReloaded');
    } else {
      loadWait.cancel();
      finishList(task, rows, T('bgStopNextNoChange'));
    }
    await IS.Tasks.checkpoint(task, rows);
    broadcast(task);
    return rows;
  }

  // ---------------- Etap 2: dane z podstron ----------------

  async function fetchDetail(task, url, fields) {
    const origin = IS.Permissions.originFromUrl(url);
    if (!origin) return { __detailError: T('bgDetailUnsupported') };
    if (!(await IS.Permissions.isApproved(origin))) {
      // Domena GŁÓWNA zadania straciła zgodę w trakcie — zatrzymujemy całe
      // zadanie. Inna, nigdy niezatwierdzona domena — błąd tylko tego wiersza.
      if (origin === task.origin) throw TaskError(permissionMessage(url), { fatal: true, code: 'permission' });
      return { __detailError: T('bgDetailNotApproved') };
    }
    let tabId = null;
    try {
      const tab = await chrome.tabs.create({ url, active: false });
      tabId = tab.id;
      task.openDetailTabs = [...(task.openDetailTabs || []), tabId];
      await IS.Tasks.saveTask(task);
      await waitForTabComplete(tabId, config.tabLoadTimeoutMs);
      const loaded = await getTab(tabId);
      const finalUrl = loaded && loaded.url;
      if (!finalUrl || !(await hasPermission(finalUrl))) return { __detailError: T('bgDetailRedirect') };
      await ensureInjected(tabId, 0);
      const res = await sendToFrame(tabId, 0, {
        type: IS.MSG.PREVIEW_REQUEST,
        recipe: { list: { itemSelector: ':root', selectorType: 'css' }, fields },
        guard: IS.Validation.normalizeRecipeConfig(task.recipe.validation).pageGuard,
      });
      if (!res || !res.rows) throw TaskError(T('bgDetailNoResponse'));
      // Ekran logowania/CAPTCHA zamiast podstrony: błąd wiersza, nie dane.
      const rejected = IS.RunValidation.detailRejection(task, res);
      if (rejected) return { __detailError: rejected };
      return res.rows[0] || {};
    } finally {
      if (tabId != null) {
        Promise.resolve()
          .then(() => chrome.tabs.remove(tabId))
          .catch(() => {});
        task.openDetailTabs = (task.openDetailTabs || []).filter((x) => x !== tabId);
      }
    }
  }

  async function fetchDetailWithRetry(task, url, detail) {
    if (!url) return {};
    const max = detail.maxRetries != null ? detail.maxRetries : config.maxRetries;
    let lastErr = null;
    for (let attempt = 0; attempt <= max; attempt++) {
      try {
        return await fetchDetail(task, url, detail.fields);
      } catch (err) {
        if (err.fatal) throw err;
        lastErr = err;
        if (attempt < max) {
          if (!(await interruptibleSleep(backoffDelay(attempt + 1), task.id))) break;
        }
      }
    }
    return { __detailError: String((lastErr && lastErr.message) || lastErr || T('bgUnknownError')) };
  }

  async function detailStep(task, rows) {
    const d = task.recipe.detail;
    const c = task.detailCursor;
    if (c.index >= rows.length) {
      task.phase = 'finalize';
      await IS.Tasks.checkpoint(task, rows);
      return rows;
    }
    const conc = Math.min(4, Math.max(1, parseInt(d.concurrency, 10) || 1));
    const batch = [];
    for (let i = c.index; i < Math.min(rows.length, c.index + conc); i++) batch.push(i);
    task.message = T('bgDetailProgress', `${batch[0] + 1}${batch.length > 1 ? `–${batch[batch.length - 1] + 1}` : ''}`, rows.length);
    broadcast(task);

    const results = await Promise.all(batch.map((i) => fetchDetailWithRetry(task, rows[i][d.linkFieldName], d)));
    // Scalenie z łączeniem __bledy (błędy typów z listy + z podstrony).
    batch.forEach((i, k) => IS.FieldTypes.mergeDetailInto(rows[i], results[k]));
    c.index += batch.length;
    task.detailDone = c.index;
    if (c.index >= rows.length) task.phase = 'finalize';
    await IS.Tasks.checkpoint(task, rows);
    broadcast(task);
    if (task.phase === 'detail') await interruptibleSleep(d.delayMs, task.id);
    return rows;
  }

  // ---------------- Finalizacja: diff, historia, sprzątanie ----------------

  async function closeTabs(task) {
    for (const id of task.openDetailTabs || []) {
      await Promise.resolve()
        .then(() => chrome.tabs.remove(id))
        .catch(() => {});
    }
    task.openDetailTabs = [];
    if (task.ownsTab && task.tabId != null) {
      await Promise.resolve()
        .then(() => chrome.tabs.remove(task.tabId))
        .catch(() => {});
    }
  }

  function defaultMessage(task, status) {
    if (status === 'done') {
      const base = task.listStopReason || T('bgDone');
      return task.recipe.detail && task.recipe.detail.enabled && task.detailDone ? T('bgDoneWithDetail', base) : base;
    }
    if (status === 'stopped') return T('bgStoppedKept');
    if (status === 'rejected') return task.listStopReason || T('bgRejectedDefault');
    return '';
  }

  async function finalize(task, rows, status, message) {
    controlFlags.delete(task.id);
    await IS.Storage.removeKeys([CTL_PREFIX + task.id]);
    finalizeComputed(task, rows);
    // Walidacja wyniku PRZED zamknięciem kart (migawka diagnostyczna z
    // karty zadania, jeśli włączona) — background/runValidation.js.
    if (status === 'error' || status === 'blocked') task.error = message || task.error;
    let pre = { status, rows, summary: null, evaluation: null, blocksBaseline: status !== 'done' };
    // Przebieg zakończony W TRAKCIE automatyzacji albo „tylko automatyzacja”
    // nie zbierał danych — bez walidacji wyniku i alertów (byłyby fałszywe).
    const skipValidation = task.phase === 'automation' || IS.RecipeSchema.automationOnly(task.recipe);
    if (task.autoCursor && IS.AutomationRunner) task.autoSummary = IS.AutomationRunner.summary(task);
    try {
      if (!skipValidation) pre = await IS.RunValidation.beforeFinalize(task, rows, status);
    } catch (err) {
      console.debug('IonScrape: walidacja przebiegu nie powiodła się:', err && err.message);
    }
    status = pre.status;
    rows = pre.rows;
    await closeTabs(task);
    let outRows = rows;
    let diffMeta = null;
    task.diffSummary = null;
    task.imagesSummary = null;
    const diffCfg = task.recipe && task.recipe.diff;
    const isChild = !!task.parentId;
    // Diff po wartościach ZNORMALIZOWANYCH; zmiana typów/pól obliczanych
    // (sygnatura) unieważnia linię bazową jak zmiana pól klucza.
    const diffOpts = { signature: (task.recipe && task.recipe.fieldsSignature) || '', ignore: volatileFields(task.recipe) };
    // Przebieg „odrzucony” (strażnik strony) nie liczy diffu — wyglądałby
    // jak usunięcie wszystkich wierszy — i nie przesuwa linii bazowej.
    if (!isChild && diffCfg && diffCfg.enabled && task.recipeId && status !== 'blocked' && status !== 'rejected') {
      const baseline = await IS.History.getBaseline(task.recipeId);
      const d = IS.Diff.computeDiff(baseline, rows, diffCfg.keyFields, diffOpts);
      outRows = d.rows;
      diffMeta = {
        hasBaseline: d.hasBaseline,
        baselineAt: d.baselineAt,
        keyFields: d.keyFields,
        added: d.added,
        changed: d.changed,
        removed: d.removed,
        unchanged: d.unchanged,
        removedKeys: d.removedKeys.slice(0, 100),
        baselineReset: !!d.baselineReset,
      };
      // Linię bazową przesuwamy TYLKO po pełnym, udanym przebiegu — inaczej
      // anulowany/przerwany przebieg oznaczyłby resztę danych jako "usunięte".
      // Tak samo przy odrzuconych stronach (walidacja): ich wiersze nie są w wyniku.
      if (status === 'done' && !pre.blocksBaseline) await IS.History.saveBaseline(task.recipeId, IS.Diff.buildBaseline(rows, diffCfg.keyFields, Date.now(), diffOpts));
      task.diffSummary = IS.Diff.summarize(d);
    }
    // Automatyczne pobranie obrazów po udanym przebiegu (opcja przepisu).
    // W wierszach zostają tylko adresy i (opcjonalnie) lokalne nazwy plików.
    if (!isChild && status === 'done' && task.recipe && task.recipe.images && task.recipe.images.auto && outRows.length) {
      const res = await downloadImages(task, outRows);
      if (res) {
        outRows = res.rows;
        task.imagesSummary = res.summary;
        task.imagesReport = res.report;
      }
    }
    task.status = status;
    task.phase = 'finished';
    task.finishedAt = Date.now();
    task.error = status === 'error' || status === 'blocked' ? message : null;
    task.message = [message || defaultMessage(task, status), task.diffSummary, task.imagesSummary].filter(Boolean).join(' ');
    if (isChild) {
      // Przebieg jednego URL-a partii: bez własnego wpisu w historii — jego
      // wiersze zbiera partia (reconcileBatch), która potem usuwa to zadanie.
      await IS.Tasks.checkpoint(task, outRows, { rowCount: rows.length });
      broadcast(task);
      return task;
    }
    const batchMeta = task.kind === 'batch' ? batchHistoryMeta(task) : null;
    if (batchMeta) task.pagesDone = (task.items || []).reduce((sum, it) => sum + (it.pages || 0), 0);
    try {
      const meta = await IS.History.addRun(
        {
          recipeId: task.recipeId,
          recipeName: task.recipeName,
          hostname: task.hostname,
          url: batchMeta ? T('bgBatchHistoryUrl', batchMeta.urlCount, task.startUrl) : task.startUrl,
          startedAt: task.startedAt || task.createdAt,
          finishedAt: task.finishedAt,
          status,
          rowCount: rows.length,
          pagesDone: task.pagesDone,
          source: task.source,
          message: task.message,
          diff: diffMeta,
          images: task.imagesReport || null,
          validation: pre.summary,
          snapshotIds: task.snapshotIds || [],
          taskId: task.id,
          kind: task.kind || 'single',
          batch: batchMeta,
          // Automatyzacja (v0.1.42): kroki ok/pominięte/błędy, czas, ostatnie wpisy logu.
          automation: task.autoSummary || null,
        },
        outRows
      );
      task.historyId = meta.id;
    } catch (err) {
      console.debug('IonScrape: nie udało się zapisać historii przebiegu:', err && err.message);
    }
    try {
      if (!skipValidation) await IS.RunValidation.afterRun(task, status, pre, task.historyId);
    } catch (err) {
      console.debug('IonScrape: nie udało się zapisać alertów:', err && err.message);
    }
    await IS.Tasks.checkpoint(task, outRows, { rowCount: rows.length });
    broadcast(task);
    try {
      if (IS.DataAlerts && IS.DataAlerts.noteRunFinished) await IS.DataAlerts.noteRunFinished(task, rows.length);
    } catch {
      /* znacznik na ikonie nieistotny */
    }
    badgeChanged();
    // Webhook (v0.1.41, background/webhookRunner.js): tylko po „done”, tylko
    // przy jawnie włączonym trybie automatycznym i istniejącej zgodzie na
    // origin (z tła nigdy nie prosimy o zgodę). PO checkpoincie — przerwanie
    // workera w trakcie wysyłki nie powtórzy przebiegu.
    try {
      if (IS.WebhookRunner && (await IS.WebhookRunner.afterRun(task, status, outRows, task.historyId))) {
        await IS.Tasks.saveTask(task);
        broadcast(task);
      }
    } catch (err) {
      console.debug('IonScrape: wysyłka na webhook nie powiodła się:', err && err.message);
    }
    await IS.Tasks.pruneFinished();
    return task;
  }

  // Kolejka pobrań obrazów (shared/imageDownload.js) przez chrome.downloads.
  async function downloadImages(task, rows) {
    const ID = IS.ImageDownload;
    if (!ID || !chrome.downloads || typeof chrome.downloads.download !== 'function') return null;
    const cfg = ID.normalizeConfig(task.recipe.images);
    const columns = ID.imageColumns(task.recipe, cfg);
    if (!columns.length) return null;
    const plan = ID.plan(rows, cfg, { recipeName: task.recipeName || task.recipe.name, now: task.startedAt || Date.now(), columns });
    if (!plan.items.length && !plan.skipped.length) return null;
    task.message = T('bgDownloadingImages', plan.items.length);
    broadcast(task);
    const result = await ID.run(plan, {
      download: ID.chromeDownloader(chrome, { maxBytes: cfg.maxMb * 1024 * 1024, timeoutMs: config.imageTimeoutMs }),
      concurrency: cfg.concurrency,
      delayMs: cfg.delayMs,
    });
    return {
      rows: cfg.addColumn ? ID.withFileColumns(rows, plan, result) : rows,
      summary: ID.summarize(result),
      report: {
        folder: plan.folder,
        ok: result.ok.length,
        failed: result.failed.length,
        skipped: result.skipped.length,
        duplicates: result.duplicates,
        failures: result.failed.slice(0, 20).map((f) => ({ url: f.url, error: String(f.error).slice(0, 200) })),
      },
    };
  }

  // ---------------- Pętla zadania ----------------

  async function runTask(id, { resumed = false } = {}) {
    let task = await IS.Tasks.getTask(id);
    if (!task || task.status !== 'running') return;
    let rows = await IS.Tasks.getRows(id);
    // Polecenie zapisane przez poprzednią instancję workera (zginęła, zanim
    // pętla zdążyła je wykonać).
    const pending = await IS.Storage.get(CTL_PREFIX + id, null);
    if (pending && pending.flag && !controlFlags.has(id)) {
      controlFlags.set(id, pending.flag);
      if (pending.message) blockMessages.set(id, pending.message);
    }
    if (resumed) {
      task.resumeCount = (task.resumeCount || 0) + 1;
      task.cursor.resumeGrace = true;
      task.message = T('bgResumedCheckpoint');
      // Karty podstron osierocone przez poprzednią instancję workera.
      for (const tabId of task.openDetailTabs || []) {
        await Promise.resolve()
          .then(() => chrome.tabs.remove(tabId))
          .catch(() => {});
      }
      task.openDetailTabs = [];
      await IS.Tasks.saveTask(task);
      broadcast(task);
    }

    for (;;) {
      const flag = controlFlags.get(id);
      if (flag) {
        await clearControlFlag(id);
        if (flag === 'pause') {
          task.status = 'paused';
          task.message = T('bgPaused');
          await IS.Tasks.checkpoint(task, rows);
          broadcast(task);
          return;
        }
        if (flag === 'block') return finalize(task, rows, 'blocked', blockMessages.get(id) || permissionMessage(task.startUrl));
        return finalize(task, rows, 'stopped', null);
      }
      try {
        if (task.phase === 'automation') {
          rows = await IS.AutomationRunner.step(task, rows, automationHelpers);
          task.attempt = 0;
          // Pole wrażliwe / CAPTCHA („czekaj”) / tryb krok po kroku — pauza do „Wznów”.
          if (IS.AutomationRunner.needsUser(task)) {
            task.status = 'paused';
            task.message = task.autoCursor.awaitUser.message;
            await IS.Tasks.checkpoint(task, rows);
            broadcast(task);
            return;
          }
          continue;
        }
        if (task.phase === 'list') rows = await listStep(task, rows);
        else if (task.phase === 'detail') rows = await detailStep(task, rows);
        else return finalize(task, rows, 'done', null);
        task.attempt = 0;
      } catch (err) {
        if (err.fatal) return finalize(task, rows, err.code === 'permission' ? 'blocked' : err.code === 'captcha' ? 'rejected' : 'error', err.message);
        task.attempt = (task.attempt || 0) + 1;
        const maxRetries = task.maxRetries != null ? task.maxRetries : config.maxRetries;
        if (task.attempt > maxRetries) {
          return finalize(task, rows, 'error', T('bgRetriesExhausted', err.message, maxRetries));
        }
        const wait = backoffDelay(task.attempt);
        task.message = T('bgRetrying', err.message, task.attempt, maxRetries, Math.max(1, Math.round(wait / 1000)));
        await IS.Tasks.checkpoint(task, rows);
        broadcast(task);
        await interruptibleSleep(wait, id);
      }
    }
  }

  async function runAny(id, opts) {
    const t = await IS.Tasks.getTask(id);
    if (t && t.kind === 'batch') return runBatch(id, opts);
    return runTask(id, opts);
  }

  function launch(id, opts) {
    const p = runAny(id, opts)
      .catch(async (err) => {
        console.debug('IonScrape: zadanie przerwane wyjątkiem:', err && err.message);
        const task = await IS.Tasks.getTask(id);
        if (task && !IS.Tasks.isFinal(task)) {
          await finalize(task, await IS.Tasks.getRows(id), 'error', T('bgUnexpectedError', err && err.message));
        }
      })
      .finally(() => {
        // Tylko własny wpis — po pauzie i szybkim "Wznów" mogła już ruszyć
        // nowa pętla tego samego zadania.
        if (loops.get(id) === p) loops.delete(id);
        pump();
      });
    loops.set(id, p);
    return p;
  }

  // ---------------- Kolejka ----------------

  let pumpChain = Promise.resolve();

  async function doPump() {
    const tasks = await IS.Tasks.listTasks();
    // (1) zadania "running" bez żywej pętli = worker został uśpiony/zabity
    //     w trakcie — wznawiamy od checkpointu.
    for (const t of tasks) {
      if (t.status === 'running' && !loops.has(t.id)) launch(t.id, { resumed: true });
    }
    // (2) kolejka FIFO z limitem współbieżności. Zadania-dzieci partii nie
    //     wliczają się do limitu globalnego — ich liczbę (1–4) pilnuje sama
    //     partia, która zajmuje jedno miejsce w limicie.
    let running = tasks.filter((t) => t.status === 'running' && !t.parentId).length;
    const queued = tasks.filter((t) => t.status === 'queued').sort((a, b) => a.createdAt - b.createdAt);
    for (const t of queued) {
      if (!t.parentId && running >= config.maxConcurrentTasks) continue;
      if (loops.has(t.id)) continue; // poprzednia pętla jeszcze się kończy — następny pump

      const wasStarted = !!t.wasStarted;
      t.status = 'running';
      t.wasStarted = true;
      t.startedAt = t.startedAt || Date.now();
      t.message = wasStarted ? T('bgResuming') : T('bgStarted');
      await IS.Tasks.saveTask(t);
      broadcast(t);
      launch(t.id, { resumed: wasStarted });
      if (!t.parentId) running++;
    }
    if (tasks.some((t) => t.status === 'running' || t.status === 'queued')) await ensureKeepalive();
    else await clearKeepalive();
  }

  function pump() {
    pumpChain = pumpChain.then(doPump).catch((err) => console.debug('IonScrape: błąd kolejki zadań:', err && err.message));
    return pumpChain;
  }

  async function ensureKeepalive() {
    if (!chrome.alarms) return;
    try {
      await chrome.alarms.create(config.keepaliveAlarm, { periodInMinutes: config.keepalivePeriodMinutes });
    } catch {
      /* ignoruj */
    }
  }

  async function clearKeepalive() {
    if (!chrome.alarms) return;
    try {
      await chrome.alarms.clear(config.keepaliveAlarm);
    } catch {
      /* ignoruj */
    }
  }

  // ---------------- Partia „Wiele URL-i naraz” ----------------

  const SOURCE_COLUMN = '__zrodlo';
  const CHILD_TO_ITEM = { done: 'ok', error: 'error', blocked: 'blocked', stopped: 'skipped', rejected: 'rejected' };

  function batchBlockedMessage(url) {
    return T('bgBatchBlocked', hostnameOf(url));
  }

  function childIdFor(batch, index, attempt) {
    return `${batch.id}-u${index}-a${attempt}`;
  }

  // Klucz deduplikacji GLOBALNEJ (cała partia): pola z keyFields przepisu
  // albo wszystkie pola DANYCH — bez kolumn technicznych „__” (inaczej
  // __zrodlo różniłoby każdy wiersz i dedupe między URL-ami nie działałby).
  function batchFingerprint(row, keyFields, ignore) {
    const keys =
      keyFields && keyFields.length ? keyFields : Object.keys(row).filter((k) => !k.startsWith('__') && !(ignore && ignore.includes(k))).sort();
    return keys.map((k) => `${k}=${String(row[k] ?? '')}`).join('||');
  }

  function mergeBatchRows(existing, incoming, url, batch) {
    const recipe = batch.recipe;
    const tagged = (incoming || []).map((r) => ({ [SOURCE_COLUMN]: url, ...r }));
    const dedupe = dedupeEnabled(recipe, effectiveMode(recipe.pagination));
    if (!dedupe || (batch.settings && batch.settings.dedupeScope === 'per-url')) {
      // per URL: duplikaty w obrębie URL-a odrzuciło już zadanie-dziecko.
      return { rows: existing.concat(tagged), added: tagged.length };
    }
    const keyFields = (recipe.dedupe && recipe.dedupe.keyFields) || [];
    const ignore = volatileFields(recipe);
    const seen = new Set(existing.map((r) => batchFingerprint(r, keyFields, ignore)));
    const rows = existing.slice();
    let added = 0;
    for (const row of tagged) {
      const fp = batchFingerprint(row, keyFields, ignore);
      if (seen.has(fp)) continue;
      seen.add(fp);
      rows.push(row);
      added++;
    }
    return { rows, added };
  }

  function batchHistoryMeta(batch) {
    const c = IS.Tasks.batchCounts(batch);
    return {
      urlCount: c.total,
      ok: c.ok,
      error: c.error,
      blocked: c.blocked,
      skipped: c.skipped,
      rejected: c.rejected,
      includeSource: !batch.settings || batch.settings.includeSourceColumn !== false,
      dedupeScope: (batch.settings && batch.settings.dedupeScope) || 'global',
      failed: (batch.items || [])
        .filter((it) => it.status !== 'ok')
        .slice(0, 20)
        .map((it) => ({ url: it.url, status: it.status, message: String(it.message || '').slice(0, 200) })),
    };
  }

  async function createChild(batch, item) {
    if (await IS.Tasks.getTask(item.childId)) return; // już istnieje (wznowienie)
    await IS.Tasks.createTask({
      id: item.childId,
      kind: 'child',
      parentId: batch.id,
      recipe: batch.recipe,
      recipeId: batch.recipeId,
      recipeName: batch.recipeName,
      hostname: hostnameOf(item.url),
      startUrl: item.url,
      origin: IS.Permissions.originFromUrl(item.url),
      tabId: null,
      source: 'batch',
      phase: IS.AutomationRunner ? IS.AutomationRunner.initialPhase(batch.recipe) : 'list',
      maxRetries: batch.settings ? batch.settings.maxRetries : config.maxRetries,
      cursor: { pageIndex: 0, url: item.url, needsLoad: false, visited: [] },
    });
  }

  // Jeden krok uzgadniania stanu partii. Zwraca { rows, changed, progress,
  // toRemove, toCreate }. NIE zapisuje — zapis robi pętla (jeden checkpoint).
  async function reconcileBatch(batch, rows, mode) {
    const items = batch.items;
    const settings = batch.settings;
    const out = { changed: false, progress: false, toRemove: [], toCreate: [] };
    let active = 0;
    for (const item of items) {
      if (item.status !== 'running') continue;
      const child = item.childId ? await IS.Tasks.getTask(item.childId) : null;
      if (!child) {
        if (mode) {
          item.status = 'skipped';
          item.message = T('bgItemCancelledBeforeStart');
          out.changed = true;
        } else {
          // Checkpoint zapisał "running", ale worker zginął przed utworzeniem
          // dziecka — tworzymy je teraz (to samo, deterministyczne id).
          out.toCreate.push(item);
          active++;
        }
        continue;
      }
      if (IS.Tasks.isFinal(child) && !loops.has(child.id)) {
        const childRows = await IS.Tasks.getRows(child.id);
        const merged = mergeBatchRows(rows, childRows, item.url, batch);
        rows = merged.rows;
        item.rows = childRows.length;
        item.added = merged.added;
        item.pages = child.pagesDone || 0;
        item.finishedAt = Date.now();
        item.status = CHILD_TO_ITEM[child.status] || 'error';
        item.message =
          child.status === 'stopped'
            ? T('bgItemCancelledKept', childRows.length)
            : child.status === 'done' && !childRows.length
              ? T('bgItemDoneEmpty')
              : child.message || '';
        // Wynik strażnika strony per URL; po blokadzie/CAPTCHA (opcja) —
        // kolejne adresy z tej domeny są pomijane.
        IS.RunValidation.onChildFinished(batch, item, child);
        out.toRemove.push(child.id);
        out.changed = true;
        continue;
      }
      active++;
      if (item.rows !== child.rowCount || item.pages !== child.pagesDone || item.message !== child.message) {
        item.rows = child.rowCount || 0;
        item.pages = child.pagesDone || 0;
        item.message = child.message || '';
        out.progress = true;
      }
    }
    if (!mode) {
      for (const item of items) {
        if (item.status !== 'pending') continue;
        if (active >= settings.concurrency) break;
        // Zgoda sprawdzana PRZED każdym URL-em: bez niej nie powstaje ani
        // karta, ani zadanie-dziecko.
        if (!(await hasPermission(item.url))) {
          item.status = 'blocked';
          item.message = batchBlockedMessage(item.url);
          item.finishedAt = Date.now();
          out.changed = true;
          continue;
        }
        if (Date.now() - (batch.lastStartAt || 0) < settings.delayMs) break;
        item.attempts = (item.attempts || 0) + 1;
        item.childId = childIdFor(batch, items.indexOf(item), item.attempts);
        item.status = 'running';
        item.startedAt = Date.now();
        item.message = T('bgItemStarting');
        batch.lastStartAt = item.startedAt;
        out.toCreate.push(item);
        out.changed = true;
        active++;
      }
    }
    out.rows = rows;
    out.active = active;
    return out;
  }

  function batchFinalStatus(batch, mode) {
    if (mode === 'cancel') return 'stopped';
    if (mode === 'block') return 'blocked';
    const c = IS.Tasks.batchCounts(batch);
    if (c.total && c.blocked === c.total) return 'blocked';
    if (!c.ok && c.error) return 'error';
    if (!c.ok && c.rejected) return 'rejected';
    return 'done';
  }

  function batchFinalMessage(batch, status) {
    const c = IS.Tasks.batchCounts(batch);
    const head = status === 'stopped' ? T('bgBatchHeadStopped') : T('bgBatchHeadDone');
    return c.rejected
      ? T('bgBatchCountsRejected', head, c.ok, c.error, c.blocked, c.skipped, c.rejected, c.total)
      : T('bgBatchCounts', head, c.ok, c.error, c.blocked, c.skipped, c.total);
  }

  async function runBatch(id, { resumed = false } = {}) {
    let batch = await IS.Tasks.getTask(id);
    if (!batch || batch.status !== 'running') return;
    let rows = await IS.Tasks.getRows(id);
    const pending = await IS.Storage.get(CTL_PREFIX + id, null);
    if (pending && pending.flag && !controlFlags.has(id)) {
      controlFlags.set(id, pending.flag);
      if (pending.message) blockMessages.set(id, pending.message);
    }
    if (resumed) {
      batch.resumeCount = (batch.resumeCount || 0) + 1;
      batch.message = T('bgBatchResumed');
      await IS.Tasks.saveTask(batch);
      broadcast(batch);
    }
    // Sprzątanie: dzieci URL-i już rozliczonych (worker zginął między
    // checkpointem partii a usunięciem dziecka).
    for (const item of batch.items) {
      if (IS.Tasks.ITEM_FINAL.includes(item.status) && item.childId && (await IS.Tasks.getTask(item.childId))) {
        await IS.Tasks.removeTask(item.childId);
      }
    }
    // Po pauzie: wznów wstrzymane dzieci (chyba że czeka anulowanie).
    if (!controlFlags.has(id)) {
      for (const item of batch.items) {
        if (item.status !== 'running' || !item.childId) continue;
        const child = await IS.Tasks.getTask(item.childId);
        if (child && child.status === 'paused') await control(child.id, 'resume');
      }
    }

    let mode = null; // 'pause' | 'cancel' | 'block' — polecenie w trakcie wykonywania
    for (;;) {
      const flag = controlFlags.get(id);
      if (flag && flag !== mode && !(mode && FLAG_PRIORITY[mode] >= FLAG_PRIORITY[flag])) {
        mode = flag;
        await clearControlFlag(id);
        const childAction = mode === 'pause' ? 'pause' : 'cancel';
        for (const item of batch.items) {
          if (item.status === 'running' && item.childId && (await IS.Tasks.getTask(item.childId))) await control(item.childId, childAction);
          if (mode !== 'pause' && item.status === 'pending') {
            item.status = 'skipped';
            item.message = mode === 'block' ? blockMessages.get(id) || T('bgBatchStopped') : T('bgItemSkippedCancelled');
          }
        }
        batch.message = mode === 'pause' ? T('bgBatchPausing') : T('bgCancelling');
        await IS.Tasks.checkpoint(batch, rows);
        broadcast(batch);
      }

      const r = await reconcileBatch(batch, rows, mode);
      rows = r.rows;
      if (r.changed) await IS.Tasks.checkpoint(batch, rows);
      else if (r.progress) await IS.Tasks.saveTask(batch);
      if (r.changed || r.progress) broadcast(batch);
      // Dopiero PO checkpoincie: usunięcie rozliczonych dzieci i start nowych.
      for (const cid of r.toRemove) await IS.Tasks.removeTask(cid);
      for (const item of r.toCreate) await createChild(batch, item);
      if (r.toCreate.length) await pump();

      if (mode === 'pause') {
        let settled = true;
        for (const item of batch.items) {
          if (item.status !== 'running') continue;
          const child = item.childId ? await IS.Tasks.getTask(item.childId) : null;
          if (child && (child.status !== 'paused' || loops.has(child.id))) settled = false;
        }
        if (settled) {
          batch.status = 'paused';
          batch.message = T('bgBatchPaused');
          await IS.Tasks.checkpoint(batch, rows);
          broadcast(batch);
          return;
        }
      } else if (batch.items.every((it) => IS.Tasks.ITEM_FINAL.includes(it.status))) {
        const status = batchFinalStatus(batch, mode);
        const message = mode === 'block' ? blockMessages.get(id) || batchFinalMessage(batch, status) : batchFinalMessage(batch, status);
        return finalize(batch, rows, status, message);
      }
      await sleep(config.batchPollMs);
    }
  }

  // spec: { recipe (postać uruchomieniowa), urls: string[], settings,
  //         recipeId?, recipeName?, hostname?, source }
  async function startBatch(spec) {
    const recipe = spec && spec.recipe;
    if (!IS.RecipeSchema.isRunnable(recipe)) {
      return { error: T('bgRecipeNotRunnable') };
    }
    if (recipe.source === 'endpoint') {
      return { error: T('bgBatchEndpoint') };
    }
    // Automatyzacja (v0.1.42): te same kroki dla każdego adresu — po potwierdzeniu.
    const autoError = IS.AutomationRunner ? IS.AutomationRunner.gate(recipe) : null;
    if (autoError) return { error: autoError };
    if (effectiveMode(recipe.pagination) === 'url-pattern') {
      return { error: T('bgBatchUrlPattern') };
    }
    const settings = IS.UrlList.normalizeSettings(spec.settings);
    const urls = IS.UrlList.sanitizeUrls(spec.urls || [], settings.limit);
    if (!urls.length) return { error: T('bgBatchNoUrls') };
    const items = urls.map((url) => ({
      url,
      origin: IS.Permissions.originFromUrl(url),
      status: 'pending',
      attempts: 0,
      childId: null,
      rows: 0,
      pages: 0,
      message: '',
    }));
    const domains = new Set(items.map((it) => hostnameOf(it.url)));
    const task = await IS.Tasks.createTask({
      kind: 'batch',
      phase: 'batch',
      recipe,
      recipeId: spec.recipeId || recipe.id || null,
      recipeName: spec.recipeName || recipe.name || '',
      hostname: spec.hostname || (domains.size === 1 ? [...domains][0] : NP('cntSite', domains.size)),
      startUrl: urls[0],
      origin: null,
      tabId: null,
      source: spec.source || 'manual',
      items,
      settings,
      lastStartAt: 0,
      message: T('bgBatchQueued', NP('cntUrl', urls.length)),
      cursor: { pageIndex: 0, url: urls[0], needsLoad: false, visited: [] },
    });
    broadcast(task);
    badgeChanged();
    await pump();
    return { task: (await IS.Tasks.getTask(task.id)) || task };
  }

  // „Ponów nieudane”: URL-e ze statusem błąd / zablokowany / pominięty wracają
  // do kolejki (ich dotychczasowe częściowe wiersze są usuwane, żeby się nie
  // zdublowały). Działa na zakończonej partii.
  async function retryBatch(taskId, { statuses = ['error', 'blocked', 'skipped', 'rejected'] } = {}) {
    const batch = await IS.Tasks.getTask(taskId);
    if (!batch || batch.kind !== 'batch') return { error: T('bgNoSuchBatch') };
    if (IS.Tasks.isActive(batch)) return { error: T('bgBatchStillRunning') };
    const retry = batch.items.filter((it) => statuses.includes(it.status));
    if (!retry.length) return { error: T('bgNoFailedUrls') };
    const urls = new Set(retry.map((it) => it.url));
    const rows = (await IS.Tasks.getRows(taskId)).filter((r) => !urls.has(r[SOURCE_COLUMN]));
    for (const it of retry) {
      it.status = 'pending';
      it.childId = null;
      it.rows = 0;
      it.pages = 0;
      it.guard = null;
      it.validation = null;
      it.message = T('bgItemRetry');
    }
    batch.status = 'queued';
    batch.phase = 'batch';
    batch.wasStarted = false;
    batch.finishedAt = null;
    batch.error = null;
    batch.historyId = null;
    batch.retryRound = (batch.retryRound || 0) + 1;
    batch.message = T('bgBatchRetrying', retry.length);
    await IS.Tasks.checkpoint(batch, rows);
    broadcast(batch);
    badgeChanged();
    await pump();
    return { task: (await IS.Tasks.getTask(taskId)) || batch };
  }

  // ---------------- API publiczne ----------------

  // spec: { recipe (postać uruchomieniowa), startUrl, tabId?, recipeId?,
  //         recipeName?, hostname?, source: 'manual'|'rerun'|'schedule' }
  async function startTask(spec) {
    const recipe = spec && spec.recipe;
    if (!IS.RecipeSchema.isRunnable(recipe)) {
      return { error: T('bgRecipeNotRunnable') };
    }
    // Automatyzacja (v0.1.42): bez potwierdzenia użytkownika — nie startujemy.
    const autoError = IS.AutomationRunner ? IS.AutomationRunner.gate(recipe) : null;
    if (autoError) return { error: autoError };
    const autoPhase = IS.AutomationRunner ? IS.AutomationRunner.initialPhase(recipe) : 'list';
    const startUrl = spec.startUrl;
    if (!IS.Permissions.originFromUrl(startUrl)) return { error: T('bgNoStartUrl') };
    if (spec.tabId != null) {
      const busy = (await IS.Tasks.listTasks()).find((t) => t.tabId === spec.tabId && IS.Tasks.isActive(t));
      if (busy) return { error: T('bgTabBusy'), task: busy };
    }
    const p = recipe.pagination || {};
    const mode = effectiveMode(p);
    let firstUrl = startUrl;
    let needsLoad = false;
    if (mode === 'url-pattern') {
      const cfg = IS.UrlPattern.normalizeConfig(p.urlPattern);
      const err = IS.UrlPattern.validatePattern(cfg.pattern);
      if (err) return { error: err };
      firstUrl = IS.UrlPattern.buildPageUrl(cfg.pattern, cfg.from);
      needsLoad = spec.tabId != null;
    }
    const listCursor = { pageIndex: 0, url: firstUrl, needsLoad, visited: [] };
    const isAuto = autoPhase === 'automation';
    // „Wykonaj do tego kroku” (panel): tylko gdy taki krok istnieje.
    const until = isAuto && spec.automationUntil && IS.Automation.findStep(recipe.automation.steps, spec.automationUntil) ? spec.automationUntil : null;
    const task = await IS.Tasks.createTask({
      recipe,
      recipeId: spec.recipeId || recipe.id || null,
      recipeName: spec.recipeName || recipe.name || '',
      hostname: spec.hostname || hostnameOf(startUrl),
      startUrl,
      origin: IS.Permissions.originFromUrl(isAuto ? startUrl : firstUrl),
      tabId: spec.tabId != null ? spec.tabId : null,
      source: spec.source || 'manual',
      phase: autoPhase,
      // Automatyzacja startuje na adresie startowym; kursor listy (np. wzorzec URL) czeka.
      cursor: isAuto ? { pageIndex: 0, url: startUrl, needsLoad: false, visited: [] } : listCursor,
      autoListCursor: isAuto ? listCursor : null,
      autoUntil: until,
    });
    if (spec.tabId != null && IS.Storage.setActiveJob) await IS.Storage.setActiveJob(spec.tabId, task.id);
    // Brak zgody już na starcie (np. harmonogram po cofnięciu dostępu):
    // nie otwieramy żadnej karty, tylko zapisujemy jasny powód w historii.
    if (!(await hasPermission(isAuto ? startUrl : firstUrl))) {
      await finalize(task, [], 'blocked', permissionMessage(isAuto ? startUrl : firstUrl));
      return { task };
    }
    // Endpoint JSON: zgoda także na domenę endpointu — bez niej żadnego żądania.
    if (recipe.source === 'endpoint' && IS.EndpointSource) {
      const epUrl = IS.EndpointSource.buildUrl(recipe.endpoint, 0, null);
      if (!(await hasPermission(epUrl))) {
        await finalize(task, [], 'blocked', permissionMessage(epUrl));
        return { task };
      }
    }
    broadcast(task);
    badgeChanged();
    await pump();
    return { task: (await IS.Tasks.getTask(task.id)) || task };
  }

  async function control(taskId, action) {
    const task = await IS.Tasks.getTask(taskId);
    if (!task) return { error: T('bgNoSuchTask') };
    const live = loops.has(taskId);
    const abortContent = () => {
      if (task.tabId != null) sendToFrame(task.tabId, 0, { type: IS.MSG.STOP_EXTRACTION }, 1000);
    };
    if (action === 'pause') {
      if (task.status === 'running' && live) {
        await setControlFlag(taskId, 'pause');
        abortContent();
        task.message = T('bgPausing');
        broadcast(task);
      } else if (task.status === 'queued' || task.status === 'running') {
        task.status = 'paused';
        task.message = T('bgPausedShort');
        await IS.Tasks.saveTask(task);
        broadcast(task);
      }
    } else if (action === 'resume') {
      if (task.status === 'paused') {
        task.status = 'queued';
        task.message = T('bgResumedQueued');
        await IS.Tasks.saveTask(task);
        broadcast(task);
        await pump();
      }
    } else if (action === 'cancel' && task.kind === 'batch' && !live && IS.Tasks.isActive(task)) {
      // Partia bez żywej pętli (w kolejce / wstrzymana): anulowanie wykonuje
      // pętla partii — anuluje dzieci i zbiera ich częściowe wiersze.
      await setControlFlag(taskId, 'cancel');
      task.status = 'running';
      task.message = T('bgCancelling');
      await IS.Tasks.saveTask(task);
      broadcast(task);
      launch(taskId, { resumed: false });
    } else if (action === 'cancel') {
      if (task.status === 'running' && live) {
        await setControlFlag(taskId, 'cancel');
        abortContent();
        task.message = T('bgCancelling');
        broadcast(task);
      } else if (IS.Tasks.isActive(task)) {
        await finalize(task, await IS.Tasks.getRows(taskId), 'stopped', null);
        await pump();
      }
    } else {
      return { error: T('bgUnknownCommand', action) };
    }
    return { task: (await IS.Tasks.getTask(taskId)) || task };
  }

  // Cofnięcie zgody na domenę (chrome://extensions albo Ustawienia) w
  // trakcie zadania — zatrzymujemy je od razu z jasnym komunikatem.
  async function onPermissionsRemoved(origins) {
    if (!origins || !origins.length) return;
    const removed = new Set(origins);
    for (const t of await IS.Tasks.listTasks()) {
      if (!IS.Tasks.isActive(t) || !removed.has(t.origin)) continue;
      const msg = permissionMessage(t.startUrl);
      if (loops.has(t.id)) {
        await setControlFlag(t.id, 'block', msg);
      } else {
        await finalize(t, await IS.Tasks.getRows(t.id), 'blocked', msg);
      }
    }
    await pump();
  }

  function isLoopActive(id) {
    return loops.has(id);
  }

  // Do testów: czeka, aż wszystkie pętle w tej instancji się zakończą.
  async function idle() {
    for (let i = 0; i < 1000 && loops.size; i++) await Promise.all([...loops.values()]);
    await pumpChain;
  }

  // Walidacja (background/runValidation.js) potrzebuje kanału do karty
  // zadania tylko po migawkę diagnostyczną na końcu przebiegu.
  IS.RunValidation.bind({ sendToFrame, getTab, hasPermission });
  if (IS.AutomationRunner) IS.AutomationRunner.bind(automationHelpers);

  IS.TaskRunner = {
    config,
    startTask,
    startBatch,
    retryBatch,
    control,
    pump,
    resumeAll: pump,
    onPermissionsRemoved,
    isLoopActive,
    idle,
    // eksport pomocniczy (testy jednostkowe)
    _internal: { mergeRows, backoffDelay, effectiveMode, fingerprint, mergeBatchRows, batchFingerprint },
  };
})(typeof window !== 'undefined' ? window : self);
