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
    // listMatch = ograniczenie DYNAMICZNE ("dowolna aktualna instancja tej
    // listy"), sprawdzane na bieżąco przy każdym ruchu myszy/kliknięciu —
    // celowo NIE zapamiętujemy tu jednego konkretnego węzła DOM z góry: na
    // stronach, które w międzyczasie przerysowują swój DOM (typowe dla
    // React/Vue), stary zapamiętany element mógłby już nie istnieć, przez co
    // WSZYSTKO wyglądałoby jak "poza zasięgiem" (brak podświetlenia, klik
    // przechodziłby np. w link zamiast być przechwycony).
    const hasList = listConfig && listConfig.itemSelector;
    Overlay.start('field', { listMatch: hasList ? listConfig : null }, (el, mode, cancelled, containerEl) => {
      Overlay.stop();
      if (cancelled || !el) {
        sendResponse({ cancelled: true });
        return;
      }
      const snippetHtml = Selector.buildHighlightedSnippet(el);
      if (containerEl) {
        sendResponse({
          selector: Selector.getScopedCssSelector(containerEl, el),
          selectorXPath: Selector.getScopedXPath(containerEl, el),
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

  // Weryfikuje selektor pola na KOLEJNYM elemencie listy (np. 2. albo 3.) —
  // "wrapper induction": jeśli selektor policzony z pierwszej instancji
  // działa też tutaj, mamy dodatkowe potwierdzenie że jest niezawodny; jeśli
  // nie (np. pierwszy element miał dodatkową odznakę zmieniającą klasy),
  // próbujemy uogólnić na czysto pozycyjny wariant (getScopedPositionalCss)
  // i sprawdzamy, czy TEN działa w obu instancjach.
  function handleVerifyField(message, sendResponse) {
    const { list, field, sampleIndex } = message;
    const items = Extractor.resolveList({ list, fields: [] });
    if (items.length <= sampleIndex) {
      sendResponse({ error: 'not-enough-items', available: items.length });
      return;
    }
    const container1 = items[0];
    const container2Fixed = items[sampleIndex];

    Overlay.start('field', { scopeEl: container2Fixed }, (el2, mode, cancelled) => {
      Overlay.stop();
      if (cancelled || !el2) {
        sendResponse({ cancelled: true });
        return;
      }

      if (field.selectorType === 'xpath') {
        // Generator XPath jest już czysto pozycyjny (patrz selectorEngine.js) —
        // jeśli mimo to nie generalizuje, budujemy nowy wprost z klikniętego
        // elementu, żeby przynajmniej zawsze coś zwrócić.
        const resolved = Extractor.resolveFieldElement(container2Fixed, field);
        const verified = resolved === el2;
        const result = verified
          ? { selector: field.selector, selectorXPath: field.selectorXPath }
          : {
              selector: field.selector,
              selectorXPath: Selector.getScopedXPath(container1, Extractor.resolveFieldElement(container1, field) || el2),
            };
        sendResponse({
          verified,
          generalized: !verified,
          selectorType: 'xpath',
          ...result,
          previewValue: Selector.extractValue(el2, 'text'),
          snippetHtml: Selector.buildHighlightedSnippet(el2),
        });
        return;
      }

      // CSS: najpierw sprawdź, czy oryginalny selektor już działa tu też.
      let matched;
      try {
        matched = container2Fixed.querySelector(field.selector);
      } catch {
        matched = null;
      }
      if (matched) {
        sendResponse({
          verified: true,
          generalized: false,
          selectorType: 'css',
          selector: field.selector,
          selectorXPath: field.selectorXPath,
          previewValue: Selector.extractValue(el2, 'text'),
          snippetHtml: Selector.buildHighlightedSnippet(el2),
        });
        return;
      }

      // Nie zadziałał — spróbuj czysto pozycyjnego wariantu z PIERWSZEJ
      // instancji i sprawdź, czy poprawnie trafia w kliknięty element w
      // DRUGIEJ instancji.
      const el1 = Extractor.resolveFieldElement(container1, field) || el2;
      const positional = Selector.getScopedPositionalCss(container1, el1);
      let positionalMatch;
      try {
        positionalMatch = container2Fixed.querySelector(positional);
      } catch {
        positionalMatch = null;
      }
      const generalizedOk = positionalMatch === el2;
      sendResponse({
        verified: generalizedOk,
        generalized: generalizedOk,
        selectorType: 'css',
        selector: generalizedOk ? positional : field.selector,
        selectorXPath: field.selectorXPath,
        previewValue: Selector.extractValue(el2, 'text'),
        snippetHtml: Selector.buildHighlightedSnippet(el2),
        warning: generalizedOk ? null : 'Selektor nie pasuje jednoznacznie na tym elemencie — sprawdź ręcznie.',
      });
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
      case MSG.COUNT_MATCHES:
        handleCountMatches(message, sendResponse);
        return false;
      case MSG.VERIFY_FIELD:
        return handleVerifyField(message, sendResponse);
      default:
        return false;
    }
  });
})();
