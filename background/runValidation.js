/*
 * IonScrape — walidacja przebiegów W TLE (service worker), v0.1.39.
 *
 * Wydzielone z background/taskRunner.js, żeby runner nie puchł: tutaj są
 * wszystkie „haki” walidacji, a czysta logika reguł i progów żyje w
 * shared/validation.js (ta sama, której używa panel).
 *
 *  - onListPage: wynik strażnika strony (content/pageGuard.js) dla każdej
 *    strony listy. Strona odrzucona (logowanie/CAPTCHA/blokada/błąd/…) →
 *    jej wiersze NIE trafiają do wyników (ani do diff/linii bazowej),
 *    paginacja się zatrzymuje (nie męczymy serwisu); strona podejrzana →
 *    wiersze zostają, przebieg dostaje alert. Opcjonalna migawka HTML.
 *  - detailRejection: to samo dla podstron (ekran logowania zamiast
 *    podstrony = błąd tego wiersza w __detailError, nie dane).
 *  - beforeFinalize: reguły pól + progi przebiegu + regresja względem
 *    stanu poprzedniego przebiegu; status „rejected”, gdy żadna strona nie
 *    została zaakceptowana; czy przebieg może przesunąć linię bazową.
 *  - afterRun: zapis stanu walidacji (tylko przebieg zaakceptowany),
 *    alerty w storage + badge na ikonie. Wszystko trwałe w
 *    chrome.storage.local, więc działa po uśpieniu workera i bez panelu.
 *  - onChildFinished: partia URL-i — wynik strażnika per URL, status
 *    „odrzucony” i (opcja) zatrzymanie kolejnych adresów z tej domeny po
 *    wykryciu blokady/CAPTCHA.
 */
(function (global) {
  const IS = global.IonScrape;
  // Napisy UI (shared/strings.js) — leniwie, w chwili użycia.
  const t = (k, ...a) => (global.IonScrape && global.IonScrape.t ? global.IonScrape.t(k, ...a) : k);
  const deps = { sendToFrame: null, getTab: null, hasPermission: null };
  const MAX_TASK_SNAPSHOTS = 10;
  const SNAPSHOT_TIMEOUT_MS = 4000;

  function V() {
    return IS.Validation;
  }

  function cfgOf(task) {
    return V().normalizeRecipeConfig(task && task.recipe && task.recipe.validation);
  }

  function hostnameOf(url) {
    try {
      return new URL(url).hostname;
    } catch {
      return '';
    }
  }

  // Opcje wiadomości EXTRACT_PAGE: strażnik strony i (opcjonalnie) migawka.
  async function pageRequestOpts(task) {
    const cfg = cfgOf(task);
    if (!cfg.pageGuard) return { guard: false };
    const diag = IS.DiagSnapshots ? await IS.DiagSnapshots.getSettings() : { snapshots: false };
    return { guard: true, snapshot: !!diag.snapshots, snapshotBytes: diag.maxBytesPerSnapshot };
  }

  async function saveSnapshot(task, snap, reason, category) {
    if (!snap || !IS.DiagSnapshots) return null;
    if ((task.snapshotIds || []).length >= MAX_TASK_SNAPSHOTS) return null;
    const meta = await IS.DiagSnapshots.save(snap, {
      reason,
      category,
      recipeId: task.recipeId,
      recipeName: task.recipeName,
      taskId: task.id,
    });
    if (meta) task.snapshotIds = [...(task.snapshotIds || []), meta.id];
    return meta;
  }

  // Zwraca { rows, stop } — `rows` to wiersze ZAAKCEPTOWANE z tej strony,
  // `stop` (tekst) = zatrzymaj paginację z tym powodem.
  async function onListPage(task, res, { pageUrl, pageNumber }) {
    const rows = (res && res.rows) || [];
    const d = V().pageDecision(res && res.page, task.recipe && task.recipe.validation);
    if (!d.reject && !d.suspect) {
      if (res && res.page) task.pages = V().recordPage(task.pages || V().emptyPages(), d, { url: pageUrl, rows: rows.length });
      return { rows, stop: null };
    }
    task.pages = V().recordPage(task.pages || V().emptyPages(), d, { url: pageUrl, rows: rows.length });
    if (res.snapshot) await saveSnapshot(task, res.snapshot, `${d.label}: ${d.reason}`, d.category);
    if (!d.suspect) {
      return {
        rows: [],
        stop: t('bgPageRejected', pageNumber, d.label, d.reason, rows.length),
      };
    }
    task.message = t('bgPageSuspect', pageNumber, d.label, d.reason);
    return { rows, stop: null };
  }

  // Podstrona: zwraca tekst błędu (wiersz dostaje __detailError) albo null.
  function detailRejection(task, res) {
    const d = V().pageDecision(res && res.page, task.recipe && task.recipe.validation);
    // „Pusta strona” podstrony to zwykle krótki opis — nie odrzucamy jej.
    if (!d.reject || d.category === 'empty') return null;
    return t('bgDetailRejected', d.label, d.reason);
  }

  async function requestEndSnapshot(task, reason, rowCount) {
    if (!IS.DiagSnapshots || task.tabId == null || !deps.sendToFrame) return null;
    if ((task.snapshotIds || []).length) return null; // już jest migawka z tego przebiegu
    const diag = await IS.DiagSnapshots.getSettings();
    if (!diag.snapshots) return null;
    try {
      const tab = deps.getTab ? await deps.getTab(task.tabId) : null;
      if (!tab || !tab.url || (deps.hasPermission && !(await deps.hasPermission(tab.url)))) return null;
      const res = await deps.sendToFrame(task.tabId, 0, { type: IS.MSG.DIAG_SNAPSHOT, snapshotBytes: diag.maxBytesPerSnapshot, rowCount }, SNAPSHOT_TIMEOUT_MS);
      if (!res || !res.snapshot) return null;
      return saveSnapshot(task, res.snapshot, reason, res.page ? res.page.category : null);
    } catch {
      return null;
    }
  }

  // Strony partii = suma wyników strażnika jej URL-i (item.guard).
  function batchPages(task) {
    let pages = V().emptyPages();
    for (const it of task.items || []) if (it.guard) pages = V().mergePages(pages, it.guard);
    return pages;
  }

  function perUrlSummary(task, rows, result) {
    if (task.kind !== 'batch') return null;
    const col = '__zrodlo';
    const invalid = new Map();
    for (const r of result.rowIssues) {
      const url = rows[r.index] && rows[r.index][col];
      if (url) invalid.set(url, (invalid.get(url) || 0) + 1);
    }
    const out = [];
    for (const it of task.items || []) {
      const bad = invalid.get(it.url) || 0;
      if (!bad && it.status !== 'rejected' && !(it.guard && it.guard.suspect)) continue;
      out.push({
        url: String(it.url).slice(0, 500),
        status: it.status,
        rows: it.rows || 0,
        invalidRows: bad,
        reason: it.validation ? String(it.validation.reason || '').slice(0, 200) : '',
      });
      if (out.length >= 20) break;
    }
    return out;
  }

  // Wywoływane NA POCZĄTKU finalize (przed zamknięciem kart). Zwraca
  // { status, rows, summary, evaluation, blocksBaseline, prevState }.
  async function beforeFinalize(task, rows, status) {
    const out = { status, rows, summary: null, evaluation: null, blocksBaseline: false, result: null };
    if (!task || !task.recipe || !V()) return out;
    const pages = task.kind === 'batch' ? batchPages(task) : task.pages || null;
    if (task.kind === 'batch') task.pages = pages;
    const rejectedAll = !!pages && pages.rejected > 0 && !rows.length;
    if (status === 'done' && rejectedAll) out.status = 'rejected';
    out.blocksBaseline = out.status !== 'done' || !!(pages && pages.rejected);
    // Zadanie-dziecko partii: tylko status (dane waliduje partia zbiorczo).
    if (task.parentId) return out;
    if (!['done', 'rejected'].includes(out.status)) {
      if (out.status === 'error') await requestEndSnapshot(task, t('bgSnapRunError', task.error || task.message || '').slice(0, 300), rows.length);
      return out;
    }
    const prevState = task.recipeId && IS.DataAlerts ? await IS.DataAlerts.getState(task.recipeId) : null;
    const signature = task.recipe.fieldsSignature || '';
    const prevUsable = prevState && (prevState.signature || '') === signature ? prevState : null;
    const result = V().validateRows(rows, task.recipe, { prevValues: prevUsable && prevUsable.values });
    const evaluation = V().evaluateRun({ rows, recipe: task.recipe, result, prevState, pages, signature });
    out.result = result;
    out.evaluation = evaluation;
    out.summary = V().summarize(result, evaluation, pages);
    const perUrl = perUrlSummary(task, rows, result);
    if (perUrl) out.summary.perUrl = perUrl;
    if (cfgOf(task).markColumn && result.invalidRows) out.rows = V().annotateRows(rows, result);
    task.validationSummary = {
      verdict: evaluation.verdict,
      alerts: evaluation.alerts.length,
      errors: evaluation.alerts.filter((a) => a.severity === 'error').length,
      invalidRows: result.invalidRows,
      messages: evaluation.alerts.slice(0, 5).map((a) => a.message),
    };
    if (evaluation.alerts.length && !pages?.rejected) {
      await requestEndSnapshot(task, t('bgSnapDataAlert', evaluation.alerts[0].message).slice(0, 300), rows.length);
    }
    return out;
  }

  // Po zapisie historii: stan walidacji (tylko przebieg zaakceptowany),
  // alerty i badge. `historyId` łączy alert z wpisem w historii.
  async function afterRun(task, status, pre, historyId) {
    if (!IS.DataAlerts || !task || task.parentId) return;
    const ctx = { recipeId: task.recipeId, recipeName: task.recipeName, hostname: task.hostname, historyId, source: task.source };
    let alerts = [];
    if (pre && pre.evaluation) {
      alerts = pre.evaluation.alerts;
      if (status === 'done' && !pre.blocksBaseline && task.recipeId) await IS.DataAlerts.saveState(task.recipeId, pre.evaluation.nextState);
    } else if (status === 'error') {
      alerts = [{ code: 'run-error', severity: 'error', message: t('bgAlertRunError', String(task.error || task.message || '').slice(0, 250)) }];
    } else if (status === 'blocked') {
      alerts = [{ code: 'run-blocked', severity: 'error', message: t('bgAlertRunBlocked', String(task.error || task.message || '').slice(0, 250)) }];
    }
    // Ręczny przebieg z panelu bez zapisanego przepisu też może mieć alerty —
    // panel pokazuje je od razu; do listy trafiają wszystkie poza anulowanymi.
    if (status !== 'stopped' && alerts.length) await IS.DataAlerts.addAlerts(alerts, ctx);
    await IS.DataAlerts.updateBadge();
  }

  // Partia: zadanie-dziecko zakończone. Mutuje item (i ewentualnie inne
  // pozycje partii). Zwraca liczbę pominiętych adresów (zatrzymanie po blokadzie).
  function onChildFinished(batch, item, child) {
    item.guard = child.pages || null;
    const first = child.pages && (child.pages.reasons || [])[0];
    item.validation = first ? { category: first.category, level: first.level, reason: first.reason } : null;
    if (child.status !== 'rejected') return 0;
    const label = V().PAGE_LABELS[first && first.category] || t('bgPageNoData');
    item.message = first ? t('bgItemRejectedReason', label, first.reason) : t('bgItemRejected', label);
    const cfg = cfgOf(batch);
    const blockCat = child.pages && child.pages.blockCategory;
    if (!cfg.stopBatchOnBlock || !blockCat) return 0;
    const host = hostnameOf(item.url);
    let skipped = 0;
    for (const it of batch.items || []) {
      if (it.status !== 'pending' || hostnameOf(it.url) !== host) continue;
      it.status = 'skipped';
      it.message = t('bgItemSkippedBlockedHost', host, V().PAGE_LABELS[blockCat], item.url);
      it.finishedAt = Date.now();
      skipped++;
    }
    return skipped;
  }

  function bind(d) {
    Object.assign(deps, d || {});
  }

  IS.RunValidation = { bind, pageRequestOpts, onListPage, detailRejection, beforeFinalize, afterRun, onChildFinished, batchPages };
})(typeof window !== 'undefined' ? window : self);
