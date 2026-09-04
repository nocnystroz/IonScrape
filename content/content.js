/*
 * IonScrape — punkt wejścia content scriptu. Wstrzykiwany dynamicznie przez
 * chrome.scripting.executeScript wyłącznie po zatwierdzeniu domeny przez
 * użytkownika (patrz background/background.js i popup/popup.js).
 * Łączy overlay + selectorEngine + listDetector + extractor + paginator
 * i obsługuje wiadomości z popupu.
 */
(function () {
  if (window.__ionscrapeInjected) {
    // Skrypt już działa na tej stronie (np. popup otwarty ponownie) —
    // nie inicjalizujemy niczego drugi raz, tylko odpowiadamy na wiadomości
    // przez już zarejestrowany listener poniżej.
    return;
  }
  window.__ionscrapeInjected = true;

  const MSG = IonScrape.MSG;
  const Overlay = IonScrape.Overlay;
  const Selector = IonScrape.Selector;
  const ListDetector = IonScrape.ListDetector;
  const Extractor = IonScrape.Extractor;
  const Paginator = IonScrape.Paginator;

  // Stan bieżącego joba ekstrakcji — pozwala popupowi (po ponownym otwarciu)
  // dowiedzieć się, czy coś się jeszcze wykonuje na tej karcie.
  let currentJob = null; // { jobId, status: 'running'|'done'|'stopped', rows, pagesDone }
  let stopRequested = false;

  // Zapamiętujemy ostatni element kliknięty PPM, żeby menu kontekstowe
  // ("IonScrape: ustaw jako...") mogło go użyć bez trybu overlay/klik LPM.
  let lastContextMenuTarget = null;
  document.addEventListener(
    'contextmenu',
    (e) => {
      lastContextMenuTarget = e.target;
    },
    true
  );

  function findSampleItem(listConfig) {
    const rows = Extractor.resolveList({ list: listConfig, fields: [] });
    return rows[0] || null;
  }

  // Liczy selektor kontenera i WALIDUJE, że faktycznie pasuje do całej
  // wykrytej listy (matches.length), a nie tylko do klikniętego elementu —
  // to jest zabezpieczenie przed sytuacją, gdzie strona nadaje unikalne id
  // każdej instancji i naiwny selektor złapałby tylko jeden element (patrz
  // komentarz w selectorEngine.js przy getCssSelector). Zwraca faktyczną,
  // zweryfikowaną liczbę dopasowań, nie ślepo matches.length.
  function resolveContainerSelector(itemEl, matches) {
    let itemSelector = Selector.getCssSelector(itemEl);
    itemSelector = Selector.ensureRepeatableSelector(itemSelector, itemEl, matches.length);
    let matchCount;
    try {
      matchCount = document.querySelectorAll(itemSelector).length;
    } catch {
      matchCount = matches.length;
    }
    return { itemSelector, matchCount };
  }

  function handlePickContainer(sendResponse) {
    Overlay.start('container', {}, (el, mode, cancelled) => {
      Overlay.stop();
      if (cancelled || !el) {
        sendResponse({ cancelled: true });
        return;
      }
      const { itemEl, matches } = ListDetector.inferContainer(el);
      const { itemSelector, matchCount } = resolveContainerSelector(itemEl, matches);
      const itemSelectorXPath = Selector.getXPath(itemEl);
      sendResponse({
        itemSelector,
        itemSelectorXPath,
        matchCount,
        snippetHtml: Selector.buildHighlightedSnippet(itemEl),
      });
    });
    return true;
  }

  function handlePickField(message, sendResponse) {
    const listConfig = message.list;
    const sampleItem = listConfig && listConfig.itemSelector ? findSampleItem(listConfig) : null;
    Overlay.start('field', { scopeEl: sampleItem || undefined }, (el, mode, cancelled) => {
      Overlay.stop();
      if (cancelled || !el) {
        sendResponse({ cancelled: true });
        return;
      }
      const snippetHtml = Selector.buildHighlightedSnippet(el);
      if (sampleItem) {
        sendResponse({
          selector: Selector.getScopedCssSelector(sampleItem, el),
          selectorXPath: Selector.getScopedXPath(sampleItem, el),
          previewValue: Selector.extractValue(el, 'text'),
          snippetHtml,
        });
      } else {
        sendResponse({
          selector: Selector.getCssSelector(el),
          selectorXPath: Selector.getXPath(el),
          previewValue: Selector.extractValue(el, 'text'),
          snippetHtml,
        });
      }
    });
    return true;
  }

  function handlePickPagination(sendResponse) {
    Overlay.start('pagination', {}, (el, mode, cancelled) => {
      Overlay.stop();
      if (cancelled || !el) {
        sendResponse({ cancelled: true });
        return;
      }
      sendResponse({
        selector: Selector.getCssSelector(el),
        selectorXPath: Selector.getXPath(el),
        preview: (el.textContent || '').trim().slice(0, 40),
        snippetHtml: Selector.buildHighlightedSnippet(el),
      });
    });
    return true;
  }

  // Odpowiednik handlePick* (kontener/pole/paginacja), ale bez overlaya —
  // używa elementu ostatnio klikniętego PPM (menu kontekstowe strony).
  function handleApplyContextPick(message, sendResponse) {
    const el = lastContextMenuTarget;
    if (!el || !document.contains(el)) {
      sendResponse({ error: 'no-target' });
      return;
    }

    if (message.kind === 'container') {
      const { itemEl, matches } = ListDetector.inferContainer(el);
      const { itemSelector, matchCount } = resolveContainerSelector(itemEl, matches);
      sendResponse({
        kind: 'container',
        itemSelector,
        itemSelectorXPath: Selector.getXPath(itemEl),
        matchCount,
        snippetHtml: Selector.buildHighlightedSnippet(itemEl),
      });
      return;
    }

    if (message.kind === 'pagination') {
      sendResponse({
        kind: 'pagination',
        selector: Selector.getCssSelector(el),
        selectorXPath: Selector.getXPath(el),
        preview: (el.textContent || '').trim().slice(0, 40),
        snippetHtml: Selector.buildHighlightedSnippet(el),
      });
      return;
    }

    if (message.kind === 'field') {
      const list = message.list;
      let containerEl = null;
      if (list && list.itemSelector && list.selectorType !== 'xpath') {
        try {
          containerEl = el.closest(list.itemSelector);
        } catch {
          containerEl = null;
        }
      }
      if (!containerEl && list && list.itemSelector) {
        containerEl = findSampleItem(list);
      }

      if (containerEl) {
        sendResponse({
          kind: 'field',
          selector: Selector.getScopedCssSelector(containerEl, el),
          selectorXPath: Selector.getScopedXPath(containerEl, el),
          previewValue: Selector.extractValue(el, 'text'),
          snippetHtml: Selector.buildHighlightedSnippet(el),
        });
        return;
      }

      // Brak istniejącego kontenera listy w szkicu — bootstrapujemy go z
      // tego samego elementu, tak jak przy kliknięciu "Wskaż listę".
      const { itemEl, matches } = ListDetector.inferContainer(el);
      const resolved = resolveContainerSelector(itemEl, matches);
      sendResponse({
        kind: 'field-and-container',
        itemSelector: resolved.itemSelector,
        itemSelectorXPath: Selector.getXPath(itemEl),
        matchCount: resolved.matchCount,
        snippetHtml: Selector.buildHighlightedSnippet(itemEl),
        selector: Selector.getScopedCssSelector(itemEl, el),
        selectorXPath: Selector.getScopedXPath(itemEl, el),
        previewValue: Selector.extractValue(el, 'text'),
        fieldSnippetHtml: Selector.buildHighlightedSnippet(el),
      });
      return;
    }

    sendResponse({ error: 'unknown-kind' });
  }

  // Przelicza liczbę dopasowań dla ręcznie poprawionego selektora kontenera
  // listy (np. gdy użytkownik edytuje selektor bo strona jest dynamiczna).
  function handleCountMatches(message, sendResponse) {
    try {
      const count = Extractor.resolveList({ list: message.list, fields: [] }).length;
      sendResponse({ count });
    } catch (err) {
      sendResponse({ count: 0, error: String(err) });
    }
  }

  function handlePreview(message, sendResponse) {
    try {
      const rows = Extractor.extractCurrentPage(message.recipe).slice(0, 5);
      sendResponse({ rows });
    } catch (err) {
      sendResponse({ rows: [], error: String(err) });
    }
  }

  async function handleRunExtraction(message, sendResponse) {
    const { recipe, jobId } = message;
    stopRequested = false;
    currentJob = { jobId, status: 'running', rows: [], pagesDone: 0 };
    sendResponse({ started: true, jobId });

    let lastSaveAt = 0;
    // Zwraca Promise — kluczowe dla ostatniego zapisu przed EXTRACTION_DONE
    // (patrz niżej): bez await'owania go popup mógł odpytać storage o wynik
    // ZANIM zapis faktycznie się zakończył, i po kliknięciu "Zatrzymaj"
    // dostawał pustą/nieaktualną migawkę zamiast zebranych danych.
    const saveSnapshot = (status) => {
      const snapshot = {
        tabId: null,
        recipeId: recipe.id,
        status,
        pagesDone: currentJob.pagesDone,
        rows: currentJob.rows,
        startedAt: currentJob.startedAt,
      };
      return IonScrape.Storage.saveJobSnapshot(jobId, snapshot);
    };
    currentJob.startedAt = Date.now();

    try {
      await Paginator.run(recipe, {
        shouldStop: () => stopRequested,
        onProgress: ({ rows, stepIndex }) => {
          currentJob.rows = rows;
          currentJob.pagesDone = stepIndex + 1;
          chrome.runtime.sendMessage(
            { type: MSG.EXTRACTION_PROGRESS, jobId, rowCount: rows.length, pagesDone: currentJob.pagesDone },
            () => void chrome.runtime.lastError
          );
          const now = Date.now();
          if (now - lastSaveAt > 1000) {
            lastSaveAt = now;
            saveSnapshot('running');
          }
        },
      });
      currentJob.status = stopRequested ? 'stopped' : 'done';
    } catch (err) {
      currentJob.status = 'error';
      currentJob.error = String(err);
    }
    await saveSnapshot(currentJob.status);
    chrome.runtime.sendMessage(
      { type: MSG.EXTRACTION_DONE, jobId, rowCount: currentJob.rows.length, status: currentJob.status },
      () => void chrome.runtime.lastError
    );
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || !message.type) return false;
    switch (message.type) {
      case MSG.PING:
        sendResponse({ ok: true });
        return false;
      case MSG.START_PICK_CONTAINER:
        return handlePickContainer(sendResponse);
      case MSG.START_PICK_FIELD:
        return handlePickField(message, sendResponse);
      case MSG.START_PICK_PAGINATION:
        return handlePickPagination(sendResponse);
      case MSG.STOP_PICK:
        Overlay.stop();
        sendResponse({ ok: true });
        return false;
      case MSG.PREVIEW_REQUEST:
        handlePreview(message, sendResponse);
        return false;
      case MSG.RUN_EXTRACTION:
        handleRunExtraction(message, sendResponse);
        return true;
      case MSG.STOP_EXTRACTION:
        stopRequested = true;
        sendResponse({ ok: true });
        return false;
      case MSG.GET_ACTIVE_JOB:
        sendResponse({ job: currentJob });
        return false;
      case MSG.APPLY_CONTEXT_PICK:
        handleApplyContextPick(message, sendResponse);
        return false;
      case MSG.COUNT_MATCHES:
        handleCountMatches(message, sendResponse);
        return false;
      default:
        return false;
    }
  });
})();
