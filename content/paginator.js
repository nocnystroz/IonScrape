/*
 * IonScrape — silnik paginacji: click-next oraz infinite-scroll.
 *
 * Dwa sposoby użycia:
 *  1) run() — autonomiczna pętla w content scripcie (historyczny tryb,
 *     działa tylko dopóki strona się nie przeładuje);
 *  2) API KROKOWE (inspectNext / clickNextStep / scrollStep) — pojedyncze,
 *     krótkie kroki wywoływane przez service worker (background/taskRunner.js),
 *     który trzyma stan zadania w chrome.storage. Dzięki temu zbieranie
 *     przeżywa PRAWDZIWĄ nawigację ("Następna" jako zwykły <a href>),
 *     tryb "podążaj za href" i wzorzec URL z licznikiem.
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};

  const HARD_MAX_PAGES = 300;
  const HARD_MAX_ITER = 300;
  const DEFAULT_DELAY_MS = 800;
  const DEFAULT_STEP_TIMEOUT_MS = 4000;

  const STOP_POLL_MS = 150;

  // Jak delay(ms), ale sprawdza shouldStop() co STOP_POLL_MS i kończy się
  // wcześniej, jeśli użytkownik kliknął "Zatrzymaj" — bez tego przerwanie
  // czekałoby do końca pełnego opóźnienia/timeoutu bieżącego kroku.
  function interruptibleWait(ms, shouldStop) {
    return new Promise((resolve) => {
      const deadline = Date.now() + ms;
      const tick = () => {
        if (shouldStop && shouldStop()) return resolve(false);
        const remaining = deadline - Date.now();
        if (remaining <= 0) return resolve(true);
        setTimeout(tick, Math.min(STOP_POLL_MS, remaining));
      };
      tick();
    });
  }

  function delay(ms, shouldStop) {
    return interruptibleWait(ms, shouldStop);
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
      return global.IonScrape.Selector.querySelectorDeep(pagination.selector, document);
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

  // Czeka, aż `hasChanged()` zwróci true (nowe dane doszły), maksymalnie
  // timeoutMs. shouldStop jest odpytywane co STOP_POLL_MS — kliknięcie
  // "Zatrzymaj" przerywa oczekiwanie niemal od razu, zamiast czekać do
  // pełnego timeoutu (do 4s domyślnie).
  //
  // KLUCZOWE: warunek jest sprawdzany NATYCHMIAST przy wejściu, jeszcze przed
  // podłączeniem MutationObserver. Powód: tę funkcję wołamy dopiero PO
  // kliknięciu "Następna"/scrollu, a wiele stron aktualizuje DOM
  // synchronicznie w handlerze kliknięcia (np. "Pokaż więcej" renderujące
  // dane już pobrane wcześniej). Wtedy mutacja następuje ZANIM observer
  // zdąży się podłączyć — sam observer nigdy by nie wystrzelił, funkcja
  // czekałaby do timeoutu i zwróciła false, a paginacja kończyłaby się po
  // pierwszej stronie. Dodatkowy polling jest siatką bezpieczeństwa na
  // zmiany, których observer na <body> nie widzi (np. w innym poddrzewie).
  function waitForCondition(hasChanged, timeoutMs, shouldStop) {
    return new Promise((resolve) => {
      if (hasChanged()) return resolve(true);

      let done = false;
      const finish = (result) => {
        if (done) return;
        done = true;
        obs.disconnect();
        clearTimeout(timer);
        clearInterval(poll);
        resolve(result);
      };
      const check = () => {
        if (hasChanged()) finish(true);
        else if (shouldStop && shouldStop()) finish(false);
      };
      const obs = new MutationObserver(check);
      obs.observe(document.body, { childList: true, subtree: true });
      const timer = setTimeout(() => finish(false), timeoutMs);
      const poll = setInterval(check, STOP_POLL_MS);
    });
  }

  // "Odcisk" aktualnej listy: liczba elementów + tekst pierwszego i
  // ostatniego. Sama liczba nie wystarcza: klasyczna paginacja AJAX
  // PODMIENIA 20 elementów na 20 innych — liczba się nie zmienia, a strona
  // jak najbardziej tak.
  function listSignature(list) {
    const items = global.IonScrape.Extractor.resolveList({ list });
    const text = (el) => (el ? (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 200) : '');
    return `${items.length}|${text(items[0])}|${text(items[items.length - 1])}`;
  }

  function waitForListChange(list, beforeSignature, timeoutMs, shouldStop) {
    return waitForCondition(() => listSignature(list) !== beforeSignature, timeoutMs, shouldStop);
  }

  function waitForHeightChange(beforeHeight, timeoutMs, shouldStop) {
    return waitForCondition(
      () => document.documentElement.scrollHeight !== beforeHeight,
      timeoutMs,
      shouldStop
    );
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

      const before = listSignature(recipe.list);
      nextEl.click();
      const changed = await waitForListChange(recipe.list, before, stepTimeoutMs, shouldStop);
      if (!changed || shouldStop()) break;
      await delay(delayMs, shouldStop);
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
      const grew = await waitForHeightChange(lastHeight, stepTimeoutMs, shouldStop);
      if (!grew || shouldStop()) break;
      lastHeight = document.documentElement.scrollHeight;
      iter++;
      await delay(delayMs, shouldStop);
    }
    onPage(global.IonScrape.Extractor.extractCurrentPage(recipe), iter);
    return iter;
  }

  // Punkt wejścia: wybiera tryb, dedupikuje wiersze między krokami przez
  // fingerprint z recipe.dedupe.keyFields, i raportuje przez onProgress.
  async function run(recipe, { onProgress, shouldStop }) {
    const seen = new Set();
    const allRows = [];

    // Deduplikacja jest domyślnie WŁĄCZONA dla paginacji typu "klikaj
    // Następna". Powód: bardzo częsty wariant tej paginacji to przycisk
    // "Pokaż więcej", który DOPISUJE kolejne elementy do tej samej listy
    // zamiast podmieniać stronę. Ponieważ po każdym kroku odczytujemy CAŁĄ
    // aktualną listę (extractCurrentPage), bez deduplikacji wiersze z
    // wcześniejszych kroków byłyby zbierane w kółko — przy 10 krokach
    // pierwsza porcja trafiłaby do wyniku 10 razy. Użytkownik może to
    // wyłączyć w UI, jeśli faktycznie potrzebuje duplikatów.
    const paginationMode = (recipe.pagination && recipe.pagination.mode) || 'click-next';
    const dedupeEnabled =
      recipe.dedupe && recipe.dedupe.enabled !== undefined
        ? recipe.dedupe.enabled
        : paginationMode === 'click-next';
    const keyFields = (recipe.dedupe && recipe.dedupe.keyFields) || [];

    const collect = (rows, stepIndex) => {
      let added = 0;
      for (const row of rows) {
        if (dedupeEnabled) {
          const fp = global.IonScrape.Extractor.rowFingerprint(row, keyFields);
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

  // ---------------- API krokowe (sterowane z service workera) ----------------

  // Odnośnik "rel=next" jako fallback dla trybu "podążaj za href", gdy
  // użytkownik nie wskazał przycisku — wiele stron (i większość CMS-ów)
  // publikuje go w <head> właśnie dla robotów.
  function findRelNext() {
    return document.querySelector('link[rel~="next"][href], a[rel~="next"][href]');
  }

  // Opis elementu "Następna": czy istnieje, czy jest nieaktywny i dokąd
  // prowadzi (absolutny href — właściwość DOM rozwiązuje adresy względne).
  function inspectNext(pagination) {
    let el = resolvePaginationElement(pagination);
    let source = 'selector';
    if (!el && pagination && (pagination.mode === 'next-href' || !pagination.selector)) {
      el = findRelNext();
      source = 'rel-next';
    }
    if (!el) return { found: false, disabled: true, href: null, source: null };
    const link = el.closest && el.closest('a[href], area[href]');
    const holder = el.hasAttribute && el.hasAttribute('href') ? el : link;
    let href = holder ? holder.href || holder.getAttribute('href') : null;
    if (href && /^\s*javascript:/i.test(href)) href = null;
    if (href && holder && holder.getAttribute('href') === '#') href = null;
    return {
      found: true,
      disabled: source === 'selector' ? isDisabled(el) : false,
      href: href || null,
      text: (el.textContent || '').trim().slice(0, 40),
      source,
    };
  }

  // Jeden krok "kliknij Następna i poczekaj na zmianę listy". Jeśli klik
  // spowoduje przeładowanie strony, ten kontekst JS zginie i odpowiedź nie
  // dotrze — service worker rozpozna to jako nawigację i będzie
  // kontynuował na nowej stronie.
  async function clickNextStep(recipe, shouldStop = () => false) {
    const p = recipe.pagination || {};
    const nextEl = resolvePaginationElement(p);
    if (!nextEl || isDisabled(nextEl)) return { changed: false, reason: 'no-next' };
    const before = listSignature(recipe.list);
    nextEl.click();
    const changed = await waitForListChange(recipe.list, before, p.stepTimeoutMs || DEFAULT_STEP_TIMEOUT_MS, shouldStop);
    return { changed, reason: changed ? null : 'no-change' };
  }

  async function scrollStep(recipe, shouldStop = () => false) {
    const p = recipe.pagination || {};
    const before = document.documentElement.scrollHeight;
    window.scrollTo(0, before);
    const changed = await waitForHeightChange(before, p.stepTimeoutMs || DEFAULT_STEP_TIMEOUT_MS, shouldStop);
    return { changed, reason: changed ? null : 'no-growth' };
  }

  // waitForCondition/delay wykorzystuje też doładowanie treści przed
  // zrzutem ekranu i drukiem (content/screenshot.js).
  global.IonScrape.Paginator = { run, inspectNext, clickNextStep, scrollStep, listSignature, resolvePaginationElement, isDisabled, waitForCondition, delay };
})(window);
