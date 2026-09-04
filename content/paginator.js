/*
 * IonScrape — silnik paginacji: click-next oraz infinite-scroll.
 * Działa autonomicznie wewnątrz content scriptu (nie zależy od otwartego
 * popupu), z twardymi limitami bezpieczeństwa i możliwością przerwania.
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};

  const HARD_MAX_PAGES = 300;
  const HARD_MAX_ITER = 300;
  const DEFAULT_DELAY_MS = 800;
  const DEFAULT_STEP_TIMEOUT_MS = 4000;

  function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function resolvePaginationElement(pagination) {
    if (!pagination || !pagination.selector) return null;
    if (pagination.selectorType === 'xpath') {
      try {
        return global.IonScrape.Selector.resolveXPath(pagination.selector, document);
      } catch {
        return null;
      }
    }
    try {
      return document.querySelector(pagination.selector);
    } catch {
      return null;
    }
  }

  function isDisabled(el) {
    if (!el) return true;
    if (el.disabled) return true;
    if (el.getAttribute && el.getAttribute('aria-disabled') === 'true') return true;
    if (el.classList && (el.classList.contains('disabled') || el.classList.contains('is-disabled'))) return true;
    return false;
  }

  function waitForCountChange(itemSelector, itemSelectorType, beforeCount, timeoutMs) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (result) => {
        if (done) return;
        done = true;
        obs.disconnect();
        clearTimeout(timer);
        resolve(result);
      };
      const countNow = () =>
        global.IonScrape.Extractor.resolveList({ list: { itemSelector, selectorType: itemSelectorType } }).length;
      const obs = new MutationObserver(() => {
        if (countNow() !== beforeCount) finish(true);
      });
      obs.observe(document.body, { childList: true, subtree: true });
      const timer = setTimeout(() => finish(false), timeoutMs);
    });
  }

  function waitForHeightChange(beforeHeight, timeoutMs) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (result) => {
        if (done) return;
        done = true;
        obs.disconnect();
        clearTimeout(timer);
        resolve(result);
      };
      const obs = new MutationObserver(() => {
        if (document.documentElement.scrollHeight !== beforeHeight) finish(true);
      });
      obs.observe(document.body, { childList: true, subtree: true });
      const timer = setTimeout(() => finish(false), timeoutMs);
    });
  }

  // onPage(rows, pageIndex) wywoływane po każdej stronie/iteracji.
  // shouldStop() sprawdzane między krokami — pozwala przerwać z zewnątrz.
  async function runClickNext(recipe, onPage, shouldStop) {
    const p = recipe.pagination || {};
    const maxPages = Math.min(p.maxPages || 20, HARD_MAX_PAGES);
    const delayMs = p.delayMs || DEFAULT_DELAY_MS;
    const stepTimeoutMs = p.stepTimeoutMs || DEFAULT_STEP_TIMEOUT_MS;

    let page = 0;
    while (page < maxPages && !shouldStop()) {
      onPage(global.IonScrape.Extractor.extractCurrentPage(recipe), page);
      page++;
      if (shouldStop()) break;

      const nextEl = resolvePaginationElement(p);
      if (!nextEl || isDisabled(nextEl)) break;

      const before = global.IonScrape.Extractor.resolveList(recipe).length;
      nextEl.click();
      const changed = await waitForCountChange(recipe.list.itemSelector, recipe.list.selectorType, before, stepTimeoutMs);
      if (!changed) break;
      await delay(delayMs);
    }
    return page;
  }

  async function runInfiniteScroll(recipe, onPage, shouldStop) {
    const p = recipe.pagination || {};
    const maxIter = Math.min(p.maxPages || 30, HARD_MAX_ITER);
    const delayMs = p.delayMs || DEFAULT_DELAY_MS;
    const stepTimeoutMs = p.stepTimeoutMs || DEFAULT_STEP_TIMEOUT_MS;

    let iter = 0;
    let lastHeight = document.documentElement.scrollHeight;
    while (iter < maxIter && !shouldStop()) {
      window.scrollTo(0, document.documentElement.scrollHeight);
      const grew = await waitForHeightChange(lastHeight, stepTimeoutMs);
      if (!grew) break;
      lastHeight = document.documentElement.scrollHeight;
      iter++;
      await delay(delayMs);
    }
    onPage(global.IonScrape.Extractor.extractCurrentPage(recipe), iter);
    return iter;
  }

  // Punkt wejścia: wybiera tryb, dedupikuje wiersze między krokami przez
  // fingerprint z recipe.dedupe.keyFields, i raportuje przez onProgress.
  async function run(recipe, { onProgress, shouldStop }) {
    const seen = new Set();
    const allRows = [];
    const dedupeEnabled = recipe.dedupe && recipe.dedupe.enabled;

    const collect = (rows, stepIndex) => {
      let added = 0;
      for (const row of rows) {
        if (dedupeEnabled) {
          const fp = global.IonScrape.Extractor.rowFingerprint(row, recipe.dedupe.keyFields);
          if (seen.has(fp)) continue;
          seen.add(fp);
        }
        allRows.push(row);
        added++;
      }
      onProgress({ rows: allRows, newRows: added, stepIndex });
    };

    const pagination = recipe.pagination || {};
    if (!pagination.enabled || pagination.mode === 'none') {
      collect(global.IonScrape.Extractor.extractCurrentPage(recipe), 0);
      return allRows;
    }
    if (pagination.mode === 'infinite-scroll') {
      await runInfiniteScroll(recipe, collect, shouldStop);
    } else {
      await runClickNext(recipe, collect, shouldStop);
    }
    return allRows;
  }

  global.IonScrape.Paginator = { run };
})(window);
