/*
 * IonScrape — trwała kolejka zadań scrapowania wykonywanych w tle przez
 * service worker (background/taskRunner.js).
 *
 * Stan zadania żyje WYŁĄCZNIE w chrome.storage.local, nigdy tylko w pamięci
 * content scriptu ani service workera — dzięki temu zadanie przeżywa
 * przeładowanie strony (paginacja przez nawigację), uśpienie workera MV3
 * i zamknięcie panelu.
 *
 * Układ:
 *   ionscrape_tasks_index       -> string[] (id zadań, w kolejności utworzenia)
 *   ionscrape_task_<id>         -> Task (metadane + kursory/checkpointy)
 *   ionscrape_task_rows_<id>    -> Row[] (zebrane wiersze)
 *
 * Rodzaje zadań (task.kind):
 *   'single' (domyślny) — jeden adres startowy, paginacja, podstrony,
 *   'batch'  — partia „Wiele URL-i naraz”: lista items[] (status per URL),
 *              wiersze wszystkich URL-i z kolumną __zrodlo,
 *   'child'  — przebieg JEDNEGO URL-a partii (parentId = id partii); zwykłe
 *              zadanie, ale bez własnego wpisu w historii — jego wiersze
 *              zbiera partia, po czym zadanie-dziecko jest usuwane.
 *
 * Panel i strona ustawień tylko CZYTAJĄ te klucze (i wysyłają polecenia
 * TASK_CONTROL); zapisuje wyłącznie service worker.
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};

  const INDEX_KEY = 'ionscrape_tasks_index';
  const TASK_PREFIX = 'ionscrape_task_';
  const ROWS_PREFIX = 'ionscrape_task_rows_';
  const KEEP_FINISHED = 10;

  const t = (k, ...a) => (global.IonScrape && global.IonScrape.t ? global.IonScrape.t(k, ...a) : k);
  // Licznik z odmianą („5 rekordów”) — IonScrape.plural z shared/strings.js.
  const NP = (b, n) => (global.IonScrape && global.IonScrape.plural ? global.IonScrape.plural(b, n) : String(n));

  // Mapa kod → etykieta z napisem pobieranym w chwili odczytu (getter), żeby
  // zachować API `Tasks.STATUS_LABELS[kod]` i tłumaczyć dopiero przy użyciu.
  function lazyLabels(keys) {
    const out = {};
    for (const [code, key] of Object.entries(keys)) {
      Object.defineProperty(out, code, { enumerable: true, get: () => t(key) });
    }
    return out;
  }

  // Wartości kodów (klucze) zostają — tłumaczone są tylko etykiety.
  const STATUS_LABELS = lazyLabels({
    queued: 'opStQueued',
    running: 'opStRunning',
    paused: 'opStPaused',
    done: 'opStDone',
    stopped: 'opStStopped',
    error: 'opStError',
    blocked: 'opStBlocked',
    // v0.1.39: strażnik strony odrzucił wszystkie strony (logowanie, CAPTCHA,
    // blokada, strona błędu…) — wiersze nie trafiły do wyników ani do diff.
    rejected: 'opStRejected',
  });
  const PHASE_BATCH = 'batch';
  const PHASE_LABELS = lazyLabels({
    automation: 'opPhAutomation',
    list: 'opPhList',
    detail: 'opPhDetail',
    finalize: 'opPhFinalize',
    finished: 'opPhFinished',
    [PHASE_BATCH]: 'opPhBatch',
  });
  // Status pojedynczego URL-a w partii.
  const ITEM_STATUS_LABELS = lazyLabels({
    pending: 'opItPending',
    running: 'opItRunning',
    ok: 'opItOk',
    error: 'opItError',
    blocked: 'opItBlocked',
    skipped: 'opItSkipped',
    rejected: 'opItRejected',
  });
  const ITEM_FINAL = ['ok', 'error', 'blocked', 'skipped', 'rejected'];
  const ACTIVE = ['queued', 'running', 'paused'];
  const FINAL = ['done', 'stopped', 'error', 'blocked', 'rejected'];

  function S() {
    return global.IonScrape.Storage;
  }

  function isActive(task) {
    return !!task && ACTIVE.includes(task.status);
  }

  function isFinal(task) {
    return !!task && FINAL.includes(task.status);
  }

  async function listIds() {
    return S().get(INDEX_KEY, []);
  }

  async function getTask(id) {
    return S().get(TASK_PREFIX + id, null);
  }

  async function getRows(id) {
    return S().get(ROWS_PREFIX + id, []);
  }

  async function saveTask(task) {
    task.updatedAt = Date.now();
    await S().set(TASK_PREFIX + task.id, task);
    return task;
  }

  // Checkpoint: stan + wiersze w JEDNYM zapisie.
  async function checkpoint(task, rows, { rowCount } = {}) {
    task.updatedAt = Date.now();
    task.rowCount = rowCount != null ? rowCount : (rows || []).length;
    await S().setMany({ [TASK_PREFIX + task.id]: task, [ROWS_PREFIX + task.id]: rows || [] });
    return task;
  }

  async function createTask(fields) {
    const id = fields.id || S().genId();
    const now = Date.now();
    const task = {
      id,
      status: 'queued',
      phase: 'list',
      source: 'manual',
      recipe: null,
      recipeId: null,
      recipeName: '',
      hostname: '',
      startUrl: '',
      tabId: null,
      ownsTab: false,
      frame: null,
      cursor: { pageIndex: 0, url: fields.startUrl || '', needsLoad: false, visited: [] },
      detailCursor: { index: 0, total: 0 },
      openDetailTabs: [],
      pagesDone: 0,
      rowCount: 0,
      detailDone: 0,
      message: t('opTaskWaiting'),
      error: null,
      listStopReason: null,
      attempt: 0,
      resumeCount: 0,
      historyId: null,
      createdAt: now,
      startedAt: null,
      finishedAt: null,
      updatedAt: now,
      ...fields,
    };
    task.id = id;
    const ids = await listIds();
    ids.push(id);
    await S().setMany({ [INDEX_KEY]: ids, [TASK_PREFIX + id]: task, [ROWS_PREFIX + id]: [] });
    return task;
  }

  async function listTasks() {
    const ids = await listIds();
    const tasks = [];
    for (const id of ids) {
      const t = await getTask(id);
      if (t) tasks.push(t);
    }
    return tasks;
  }

  async function removeTask(id) {
    const ids = await listIds();
    await S().set(INDEX_KEY, ids.filter((x) => x !== id));
    await S().removeKeys([TASK_PREFIX + id, ROWS_PREFIX + id]);
  }

  // Zostawia `keep` najnowszych ZAKOŃCZONYCH zadań (ich wiersze są potrzebne
  // panelowi do eksportu); trwała kopia i tak trafia do historii.
  async function pruneFinished(keep = KEEP_FINISHED) {
    const tasks = await listTasks();
    // Zadania-dzieci partii usuwa sama partia (po zebraniu ich wierszy).
    const finished = tasks.filter((t) => isFinal(t) && !t.parentId).sort((a, b) => (b.finishedAt || 0) - (a.finishedAt || 0));
    for (const t of finished.slice(keep)) await removeTask(t.id);
  }

  // Liczniki partii (bez listy adresów — ta jest w pełnym zadaniu w storage).
  function batchCounts(task) {
    const items = (task && task.items) || [];
    const c = { total: items.length, done: 0, pending: 0, running: 0, ok: 0, error: 0, blocked: 0, skipped: 0, rejected: 0 };
    for (const it of items) {
      if (it.status in c) c[it.status]++;
      if (ITEM_FINAL.includes(it.status)) c.done++;
    }
    return c;
  }

  // Lekki opis zadania do wiadomości TASK_UPDATE i do list w UI (bez wierszy).
  function summarize(task) {
    if (!task) return null;
    return {
      id: task.id,
      status: task.status,
      phase: task.phase,
      source: task.source,
      recipeId: task.recipeId,
      recipeName: task.recipeName,
      hostname: task.hostname,
      tabId: task.tabId,
      pagesDone: task.pagesDone,
      rowCount: task.rowCount,
      detailDone: task.detailDone,
      detailTotal: task.detailCursor ? task.detailCursor.total : 0,
      message: task.message,
      error: task.error,
      currentUrl: task.cursor ? task.cursor.url : '',
      historyId: task.historyId,
      diffSummary: task.diffSummary || null,
      // Walidacja (v0.1.39): werdykt i liczba alertów — bez listy wierszy.
      validation: task.validationSummary || null,
      // Wynik automatycznej wysyłki na webhook (v0.1.41) — bez nagłówka i treści odpowiedzi.
      webhook: task.webhookResult || null,
      kind: task.kind || 'single',
      parentId: task.parentId || null,
      batch: task.kind === 'batch' ? batchCounts(task) : null,
      // Automatyzacja (v0.1.42): postęp sekwencji i ostatnie wpisy logu.
      automation: automationProgress(task),
      createdAt: task.createdAt,
      startedAt: task.startedAt,
      finishedAt: task.finishedAt,
      updatedAt: task.updatedAt,
    };
  }

  function automationProgress(task) {
    const c = task && task.autoCursor;
    if (!c) return null;
    const AU = global.IonScrape.Automation;
    const steps = (task.recipe && task.recipe.automation && task.recipe.automation.steps) || [];
    const total = AU ? AU.countSteps(steps) : 0;
    const last = c.log[c.log.length - 1] || null;
    return {
      total,
      current: last && last.n ? last.n : 0,
      counts: { ...c.counts },
      actions: c.actions,
      clicks: c.clicks,
      activeMs: Math.round(c.activeMs || 0),
      inputIndex: c.inputIndex,
      inputs: ((task.recipe && task.recipe.automation && task.recipe.automation.inputs && task.recipe.automation.inputs.values) || []).length,
      awaitUser: c.awaitUser ? { reason: c.awaitUser.reason, message: c.awaitUser.message } : null,
      done: !!c.done,
      log: c.log.slice(-15),
    };
  }

  function describe(summary) {
    if (!summary) return '';
    const label = STATUS_LABELS[summary.status] || summary.status;
    if (summary.batch) {
      const b = summary.batch;
      let text = t('opDescBatch', label, b.done, b.total, b.ok, b.error, b.blocked, b.skipped, b.rejected ? t('opDescBatchRejected', b.rejected) : '', NP('cntRecord', summary.rowCount || 0));
      if (summary.message) text += ` ${summary.message}`;
      return text;
    }
    const parts = [label];
    if (summary.status === 'running' && summary.phase) parts.push(`(${PHASE_LABELS[summary.phase] || summary.phase})`);
    const detail = summary.detailTotal ? t('opDescDetail', summary.detailDone || 0, summary.detailTotal) : '';
    let text = t('opDescSingle', parts.join(' '), NP('cntRecord', summary.rowCount || 0), summary.pagesDone || 0, detail);
    if (summary.message) text += ` ${summary.message}`;
    return text;
  }

  global.IonScrape.Tasks = {
    INDEX_KEY,
    TASK_PREFIX,
    ROWS_PREFIX,
    STATUS_LABELS,
    PHASE_LABELS,
    ITEM_STATUS_LABELS,
    ITEM_FINAL,
    batchCounts,
    ACTIVE,
    FINAL,
    isActive,
    isFinal,
    createTask,
    getTask,
    getRows,
    saveTask,
    checkpoint,
    listTasks,
    removeTask,
    pruneFinished,
    summarize,
    describe,
  };
})(typeof window !== 'undefined' ? window : self);
