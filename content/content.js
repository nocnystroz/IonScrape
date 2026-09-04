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

  function findSampleItem(listConfig) {
    const rows = Extractor.resolveList({ list: listConfig, fields: [] });
    return rows[0] || null;
  }

  function handlePickContainer(sendResponse) {
    Overlay.start('container', {}, (el, mode, cancelled) => {
      Overlay.stop();
      if (cancelled || !el) {
        sendResponse({ cancelled: true });
        return;
      }
      const { itemEl, matches } = ListDetector.inferContainer(el);
      const itemSelector = Selector.getCssSelector(itemEl);
      const itemSelectorXPath = Selector.getXPath(itemEl);
      sendResponse({
        itemSelector,
        itemSelectorXPath,
        matchCount: matches.length,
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
      if (sampleItem) {
        sendResponse({
          selector: Selector.getScopedCssSelector(sampleItem, el),
          selectorXPath: Selector.getScopedXPath(sampleItem, el),
          previewValue: Selector.extractValue(el, 'text'),
        });
      } else {
        sendResponse({
          selector: Selector.getCssSelector(el),
          selectorXPath: Selector.getXPath(el),
          previewValue: Selector.extractValue(el, 'text'),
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
      });
    });
    return true;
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
    const saveSnapshot = (status) => {
      const snapshot = {
        tabId: null,
        recipeId: recipe.id,
        status,
        pagesDone: currentJob.pagesDone,
        rows: currentJob.rows,
        startedAt: currentJob.startedAt,
      };
      IonScrape.Storage.saveJobSnapshot(jobId, snapshot);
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
    saveSnapshot(currentJob.status);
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
      default:
        return false;
    }
  });
})();
