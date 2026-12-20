/*
 * IonScrape — przepis „endpoint JSON” w tle (service worker, v0.1.40).
 *
 * Wydzielone z background/taskRunner.js (runner ma już ~1500 linii): tu jest
 * cały krok listy dla źródła 'endpoint', a runner woła go jednym hakiem na
 * początku listStep i przekazuje swoje narzędzia (helpers). Checkpointy,
 * pauza/anulowanie, ponowienia z backoffem, deduplikacja, pola obliczane,
 * walidacja, diff, historia i harmonogram działają tak samo jak dla list DOM.
 *
 * Bezpieczeństwo i uprzejmość wobec serwisu:
 *  - żądanie wykonuje content script NA KARCIE STRONY (fetch z sesją
 *    użytkownika, ta sama domena), nigdy service worker z cudzym originem;
 *  - przed KAŻDYM żądaniem: zgoda na domenę karty i endpointu (brak zgody =
 *    status „zablokowany”, bez żadnego fetch), endpoint w tym samym originie;
 *  - odstęp między żądaniami min. 500 ms (domyślnie 1000 ms), maks. 100
 *    stron, stop na pustej tablicy / braku nowych wierszy / braku kursora /
 *    pętli adresów; HTTP 401/403/429 zatrzymuje przebieg (bez obchodzenia).
 */
(function (global) {
  const IS = global.IonScrape;
  // Napisy UI (shared/strings.js) — leniwie, w chwili użycia.
  const t = (k, ...a) => (global.IonScrape && global.IonScrape.t ? global.IonScrape.t(k, ...a) : k);

  function ES() {
    return IS.EndpointSource;
  }

  // h: { TaskError, ensureTab, getTab, assertPermission, resolveFrameId,
  //      ensureInjected, sendToFrame, mergeRows, applyComputedForPage,
  //      finishList, interruptibleSleep, broadcast, redirectBlockedMessage }
  async function listStep(task, rows, h) {
    const recipe = task.recipe;
    const cfg = ES().normalizeConfig(recipe.endpoint);
    const c = task.cursor;
    c.endpoint = c.endpoint || { pageIndex: 0, cursor: null, visited: [] };
    const ep = c.endpoint;

    await h.ensureTab(task, 'none');
    const tab = await h.getTab(task.tabId);
    if (!tab) throw h.TaskError(t('bgTaskTabGone'), { code: 'tab-closed' });
    if (!tab.url) throw h.TaskError(h.redirectBlockedMessage(c.url || task.startUrl), { fatal: true, code: 'permission' });
    await h.assertPermission(tab.url);

    const invalid = ES().validate(cfg, tab.url);
    if (invalid) throw h.TaskError(invalid, { fatal: true, code: 'endpoint' });
    const url = ES().buildUrl(cfg, ep.pageIndex, ep.cursor);
    // Zgoda sprawdzana także dla samego adresu endpointu (ten sam origin, ale
    // jawnie — zanim cokolwiek zostanie wysłane).
    await h.assertPermission(url);

    const frameId = await h.resolveFrameId(task);
    await h.ensureInjected(task.tabId, frameId);
    task.message = t('bgEpRequest', ep.pageIndex + 1, url);
    h.broadcast(task);
    const res = await h.sendToFrame(task.tabId, frameId, { type: IS.MSG.ENDPOINT_PAGE, recipe, url });
    if (!res) throw h.TaskError(t('bgEpNoResponse', ep.pageIndex + 1));
    if (!res.ok) {
      if ([401, 403].includes(res.status)) {
        throw h.TaskError(t('bgEpDenied', res.status), { fatal: true, code: 'http' });
      }
      if (res.status === 429) {
        throw h.TaskError(t('bgEpRateLimited'), { fatal: true, code: 'http' });
      }
      if (res.status >= 400 && res.status < 500) throw h.TaskError(t('bgEpHttpError', res.status), { fatal: true, code: 'http' });
      throw h.TaskError(t('bgEpFetchFailed', res.error || t('bgUnknownError')));
    }

    const pageRows = h.applyComputedForPage(task, res.rows || [], url, ep.pageIndex + 1, rows.length);
    const merged = h.mergeRows(rows, pageRows, recipe, 'endpoint');
    rows = merged.rows;
    ep.visited = [...(ep.visited || []), url].slice(-200);
    task.pagesDone = ep.pageIndex + 1;
    task.lastPageNewRows = merged.added;
    const dedupe = !!(recipe.dedupe ? recipe.dedupe.enabled !== false : true);
    const d = ES().decideNext(cfg, { pageIndex: ep.pageIndex, recordCount: res.recordCount || 0, added: merged.added, dedupe, cursor: res.cursor, visited: ep.visited });
    if (d.stop) {
      h.finishList(task, rows, t('bgEpStopRecords', d.stop, rows.length));
      await IS.Tasks.checkpoint(task, rows);
      h.broadcast(task);
      return rows;
    }
    ep.pageIndex += 1;
    ep.cursor = d.next.cursor;
    task.message = t('bgEpPageNewRows', ep.pageIndex, merged.added);
    await IS.Tasks.checkpoint(task, rows);
    h.broadcast(task);
    await h.interruptibleSleep(Math.max(500, cfg.paging.delayMs), task.id);
    return rows;
  }

  IS.EndpointRunner = { listStep };
})(typeof window !== 'undefined' ? window : self);
