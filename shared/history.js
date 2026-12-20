/*
 * IonScrape — historia przebiegów (każde uruchomienie przepisu: ręczne,
 * "uruchom ponownie" i z harmonogramu).
 *
 * Układ w chrome.storage.local:
 *   ionscrape_history_index        -> HistoryRecord[] (najnowsze pierwsze, BEZ wierszy)
 *   ionscrape_history_rows_<id>    -> Row[] (limitowana kopia danych przebiegu)
 *   ionscrape_baseline_<recipeId>  -> linia bazowa trybu diff (patrz shared/diff.js)
 *   ionscrape_settings             -> { history: {...retencja/limity} }
 *
 * Limity: chrome.storage.local ma (bez uprawnienia "unlimitedStorage")
 * ok. 10 MB na całe rozszerzenie (Chrome 114+, wcześniej 5 MB). Zamiast
 * prosić o unlimitedStorage, historia trzyma się budżetu: maks. liczba
 * przebiegów, maks. wiek, maks. wierszy i bajtów na przebieg oraz łączny
 * budżet bajtów — najstarsze wpisy są usuwane jako pierwsze. Przebieg
 * większy niż limit zapisuje się jako PRZYCIĘTA kopia (truncated=true);
 * metadane (liczba wierszy, status, diff) zawsze są kompletne.
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};

  // v1 → v2 (v0.1.39): wynik walidacji (record.validation) i migawki
  // diagnostyczne (record.snapshotIds). Stare wpisy dostają null/[] przy
  // odczycie (migrateRecord) — nic nie jest przepisywane w storage.
  const RECORD_SCHEMA_VERSION = 2;
  const INDEX_KEY = 'ionscrape_history_index';
  const ROWS_PREFIX = 'ionscrape_history_rows_';
  const BASELINE_PREFIX = 'ionscrape_baseline_';
  const SETTINGS_KEY = 'ionscrape_settings';

  const DEFAULT_SETTINGS = {
    maxRuns: 50,
    maxAgeDays: 30,
    maxRowsPerRun: 2000,
    maxBytesPerRun: 1024 * 1024,
    totalBytes: 5 * 1024 * 1024,
  };
  const LIMITS = {
    maxRuns: [1, 500],
    maxAgeDays: [1, 365],
    maxRowsPerRun: [0, 50000],
    maxBytesPerRun: [16 * 1024, 4 * 1024 * 1024],
    totalBytes: [256 * 1024, 8 * 1024 * 1024],
  };

  function S() {
    return global.IonScrape.Storage;
  }

  function byteSize(value) {
    const json = JSON.stringify(value);
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(json).length;
    return json.length * 2;
  }

  function clampSettings(raw) {
    const out = { ...DEFAULT_SETTINGS };
    for (const [k, [min, max]] of Object.entries(LIMITS)) {
      const n = parseInt(raw && raw[k], 10);
      if (!Number.isNaN(n)) out[k] = Math.min(max, Math.max(min, n));
    }
    return out;
  }

  async function getSettings() {
    const all = await S().get(SETTINGS_KEY, {});
    return clampSettings(all.history || {});
  }

  async function saveSettings(partial) {
    const all = await S().get(SETTINGS_KEY, {});
    all.history = clampSettings({ ...(all.history || {}), ...(partial || {}) });
    await S().set(SETTINGS_KEY, all);
    await prune();
    return all.history;
  }

  function migrateRecord(meta) {
    if (!meta || typeof meta !== 'object') return meta;
    const v = parseInt(meta.schemaVersion, 10) || 1;
    if (v < 2) {
      if (meta.validation === undefined) meta.validation = null;
      if (meta.snapshotIds === undefined) meta.snapshotIds = [];
    }
    return meta;
  }

  async function listRuns() {
    const index = await S().get(INDEX_KEY, []);
    return index.map(migrateRecord);
  }

  // Przycina wiersze do limitu liczby i rozmiaru. Zwraca { rows, truncated, bytes }.
  function limitRows(rows, settings) {
    let kept = (rows || []).slice(0, settings.maxRowsPerRun);
    let bytes = byteSize(kept);
    if (bytes > settings.maxBytesPerRun && kept.length) {
      // Szacujemy średni rozmiar wiersza i tniemy proporcjonalnie, potem
      // dopasowujemy w pętli (zwykle 1–2 iteracje).
      let target = Math.max(0, Math.floor((kept.length * settings.maxBytesPerRun) / bytes) - 1);
      kept = kept.slice(0, target);
      bytes = byteSize(kept);
      while (bytes > settings.maxBytesPerRun && kept.length) {
        target = Math.floor(kept.length * 0.9);
        kept = kept.slice(0, target);
        bytes = byteSize(kept);
      }
    }
    return { rows: kept, truncated: kept.length < (rows || []).length, bytes };
  }

  // record: { recipeId, recipeName, hostname, url, startedAt, finishedAt,
  //           status, rowCount, pagesDone, source, message, diff, taskId,
  //           kind?, batch? }
  // batch (partia „Wiele URL-i”): { urlCount, ok, error, blocked, skipped,
  //   includeSource, dedupeScope, failed: [{ url, status, message }] (maks. 20) }
  // images (automatyczne pobieranie obrazów): { folder, ok, failed, skipped,
  //   duplicates, failures: [{ url, error }] (maks. 20) }
  // — metadane są małe (bez pełnej listy adresów), więc indeks historii
  // nie puchnie; budżet bajtów liczy się jak dotąd z kopii wierszy.
  async function addRun(record, rows) {
    const settings = await getSettings();
    const limited = limitRows(rows, settings);
    const id = record.id || S().genId();
    const meta = {
      schemaVersion: RECORD_SCHEMA_VERSION,
      id,
      recipeId: record.recipeId || null,
      recipeName: record.recipeName || '',
      hostname: record.hostname || '',
      url: record.url || '',
      startedAt: record.startedAt || null,
      finishedAt: record.finishedAt || Date.now(),
      durationMs: record.startedAt ? (record.finishedAt || Date.now()) - record.startedAt : null,
      status: record.status || 'done',
      source: record.source || 'manual',
      message: record.message || '',
      rowCount: record.rowCount != null ? record.rowCount : (rows || []).length,
      pagesDone: record.pagesDone || 0,
      storedRowCount: limited.rows.length,
      storedBytes: limited.bytes,
      truncated: limited.truncated,
      columns: collectColumns(limited.rows),
      diff: record.diff || null,
      taskId: record.taskId || null,
      kind: record.kind || 'single',
      batch: record.batch || null,
      // Raport pobierania obrazów (v0.1.38): liczniki + do 20 błędów — bez danych plików.
      images: record.images || null,
      // Walidacja wyniku (v0.1.39, shared/validation.js → summarize):
      // { verdict, invalidRows, totalRows, fields, alerts, pages, perUrl? }.
      validation: record.validation || null,
      snapshotIds: Array.isArray(record.snapshotIds) ? record.snapshotIds.slice(0, 10) : [],
      // Wynik wysyłki na webhook (v0.1.41) — patrz setWebhookResult().
      webhook: record.webhook ? webhookMeta(record.webhook) : null,
      // Automatyzacja kliknięć (v0.1.42): liczniki kroków, czas, krótki log — bez wartości wpisywanych.
      automation: record.automation ? automationMeta(record.automation) : null,
    };
    const index = await listRuns();
    index.unshift(meta);
    await S().setMany({ [INDEX_KEY]: index, [ROWS_PREFIX + id]: limited.rows });
    await prune();
    return meta;
  }

  function automationMeta(a) {
    const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
    return {
      stepsOk: n(a.stepsOk),
      stepsSkipped: n(a.stepsSkipped),
      stepsFailed: n(a.stepsFailed),
      warnings: n(a.warnings),
      clicks: n(a.clicks),
      durationMs: n(a.durationMs),
      runBefore: a.runBefore === 'only' ? 'only' : 'extract',
      inputs: n(a.inputs),
      completed: !!a.completed,
      log: (Array.isArray(a.log) ? a.log : []).slice(-30).map((l) => ({ n: l.n || null, type: String(l.type || '').slice(0, 20), status: String(l.status || '').slice(0, 10), message: String(l.message || '').slice(0, 200) })),
    };
  }

  // Wynik wysyłki na webhook w historii: TYLKO status, kod HTTP, liczba
  // paczek/wierszy, origin i krótki komunikat wtyczki — bez treści
  // odpowiedzi serwera, bez pełnego adresu (może zawierać tokeny) i bez
  // nagłówków.
  function webhookMeta(r) {
    const s = r && typeof r === 'object' ? r : {};
    const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
    return {
      status: ['ok', 'partial', 'error', 'skipped', 'sending'].includes(s.status) ? s.status : 'error',
      reason: s.reason ? String(s.reason).slice(0, 40) : null,
      httpStatus: s.httpStatus ? n(s.httpStatus) : null,
      batches: n(s.batches),
      batchesOk: n(s.batchesOk),
      rowsSent: n(s.rowsSent),
      origin: String(s.origin || '').slice(0, 300),
      trigger: ['manual', 'auto', 'test'].includes(s.trigger) ? s.trigger : 'manual',
      at: n(s.at) || Date.now(),
      message: String(s.message || '').slice(0, 300),
    };
  }

  async function setWebhookResult(id, result) {
    if (!id) return null;
    const index = await listRuns();
    const meta = index.find((r) => r.id === id);
    if (!meta) return null;
    meta.webhook = webhookMeta(result);
    await S().set(INDEX_KEY, index);
    return meta.webhook;
  }

  function collectColumns(rows) {
    const cols = [];
    const seen = new Set();
    for (const row of rows || []) {
      for (const key of Object.keys(row)) {
        if (!seen.has(key)) {
          seen.add(key);
          cols.push(key);
        }
      }
    }
    return cols;
  }

  async function getRun(id) {
    const index = await listRuns();
    const meta = index.find((r) => r.id === id) || null;
    if (!meta) return null;
    const rows = await S().get(ROWS_PREFIX + id, []);
    return { meta, rows };
  }

  async function deleteRun(id) {
    const index = await listRuns();
    await S().set(INDEX_KEY, index.filter((r) => r.id !== id));
    await S().removeKeys([ROWS_PREFIX + id]);
  }

  // „Cofnij” usunięcia przebiegu (Ustawienia, v0.1.46): ten sam wpis
  // (to samo id, metadane i zapisane wiersze) na swoim miejscu w indeksie
  // (kolejność od najnowszego). Bez ponownego przycinania wierszy.
  async function restoreRun(run) {
    const meta = run && run.meta;
    if (!meta || !meta.id) return { ok: false, error: 'bad-record' };
    const index = await listRuns();
    if (index.some((r) => r.id === meta.id)) return { ok: false, error: 'exists' };
    let at = index.findIndex((r) => (r.finishedAt || 0) < (meta.finishedAt || 0));
    if (at < 0) at = index.length;
    index.splice(at, 0, meta);
    await S().setMany({ [INDEX_KEY]: index, [ROWS_PREFIX + meta.id]: run.rows || [] });
    return { ok: true };
  }

  async function clearAll() {
    const index = await listRuns();
    await S().removeKeys(index.map((r) => ROWS_PREFIX + r.id));
    await S().set(INDEX_KEY, []);
  }

  // Retencja: wiek -> liczba przebiegów -> łączny budżet bajtów (najstarsze
  // usuwane jako pierwsze). Zwraca liczbę usuniętych wpisów.
  async function prune(now = Date.now()) {
    const settings = await getSettings();
    const index = await listRuns();
    const maxAgeMs = settings.maxAgeDays * 24 * 60 * 60 * 1000;
    const keep = [];
    const drop = [];
    let total = 0;
    for (const meta of index) {
      const tooOld = now - (meta.finishedAt || 0) > maxAgeMs;
      const tooMany = keep.length >= settings.maxRuns;
      const overBudget = total + (meta.storedBytes || 0) > settings.totalBytes;
      if (tooOld || tooMany || overBudget) drop.push(meta);
      else {
        keep.push(meta);
        total += meta.storedBytes || 0;
      }
    }
    if (drop.length) {
      await S().set(INDEX_KEY, keep);
      await S().removeKeys(drop.map((m) => ROWS_PREFIX + m.id));
    }
    return drop.length;
  }

  async function latestRunForRecipe(recipeId) {
    const index = await listRuns();
    return index.find((r) => r.recipeId === recipeId) || null;
  }

  // ---- Linia bazowa trybu diff (per przepis) ----

  async function getBaseline(recipeId) {
    return S().get(BASELINE_PREFIX + recipeId, null);
  }

  async function saveBaseline(recipeId, baseline) {
    await S().set(BASELINE_PREFIX + recipeId, baseline);
  }

  async function clearBaseline(recipeId) {
    await S().removeKeys([BASELINE_PREFIX + recipeId]);
  }

  global.IonScrape.History = {
    RECORD_SCHEMA_VERSION,
    migrateRecord,
    INDEX_KEY,
    ROWS_PREFIX,
    DEFAULT_SETTINGS,
    LIMITS,
    byteSize,
    limitRows,
    getSettings,
    saveSettings,
    addRun,
    listRuns,
    getRun,
    deleteRun,
    restoreRun,
    clearAll,
    prune,
    latestRunForRecipe,
    webhookMeta,
    setWebhookResult,
    getBaseline,
    saveBaseline,
    clearBaseline,
  };
})(typeof window !== 'undefined' ? window : self);
