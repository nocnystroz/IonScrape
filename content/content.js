/*
 * IonScrape — punkt wejścia content scriptu. Wstrzykiwany dynamicznie przez
 * chrome.scripting.executeScript wyłącznie po zatwierdzeniu domeny przez
 * użytkownika (patrz background/background.js i popup/popup.js).
 * Łączy overlay + selectorEngine + listDetector + extractor + paginator
 * i obsługuje wiadomości z popupu.
 */
(function () {
  // Chrome NIE podmienia kodu już wstrzykniętego na otwartej karcie samym
  // przeładowaniem wtyczki w chrome://extensions — trzeba odświeżyć samą
  // stronę (F5). Ten log/ostrzeżenie ułatwia zdiagnozowanie sytuacji, gdy
  // coś "przestaje działać" po aktualizacji wtyczki, choć kod jest już
  // poprawiony — to prawie zawsze oznacza, że karta wciąż ma starą wersję.
  const CONTENT_VERSION = (chrome.runtime.getManifest && chrome.runtime.getManifest().version) || 'dev';

  if (window.__ionscrapeInjected) {
    if (window.__ionscrapeInjectedVersion !== CONTENT_VERSION) {
      console.warn(
        `IonScrape: ta karta wciąż używa STAREJ wersji content scriptu (v${window.__ionscrapeInjectedVersion}), ` +
        `a wtyczka jest już w wersji v${CONTENT_VERSION}. Odśwież tę kartę (F5/Ctrl+R), żeby użyć aktualnego kodu.`
      );
    }
    // Skrypt już działa na tej stronie (np. popup otwarty ponownie) —
    // nie inicjalizujemy niczego drugi raz, tylko odpowiadamy na wiadomości
    // przez już zarejestrowany listener poniżej.
    return;
  }
  window.__ionscrapeInjected = true;
  window.__ionscrapeInjectedVersion = CONTENT_VERSION;
  console.log(`IonScrape: content script v${CONTENT_VERSION} załadowany na tej karcie.`);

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

  // Automatyczne wykrywanie kandydatów na listę: szuka rodziców, którzy mają
  // co najmniej 3 dzieci o tej samej "sygnaturze" (tag + stabilne klasy) —
  // to samo kryterium co ListDetector.inferContainer, ale zamiast czekać na
  // klik użytkownika, przeszukuje cały dokument z góry i zwraca ranking
  // kandydatów do wyboru.
  function handleAutoDetectLists(sendResponse) {
    const seenItems = new Set();
    const candidates = [];
    const allEls = document.querySelectorAll('body *');
    for (const parent of allEls) {
      const children = [...parent.children];
      if (children.length < 3) continue;
      const groups = new Map();
      for (const child of children) {
        const sig = ListDetector.classSignature(child);
        if (!groups.has(sig)) groups.set(sig, []);
        groups.get(sig).push(child);
      }
      for (const group of groups.values()) {
        if (group.length < 3 || group.length > 400) continue;
        const itemEl = group[0];
        if (seenItems.has(itemEl)) continue;
        seenItems.add(itemEl);
        candidates.push({ itemEl, matches: group });
      }
    }

    // Ranking: więcej dopasowań = lepiej; lekki bonus dla elementów z
    // wewnętrzną strukturą (prawdopodobnie "karty", nie pojedyncze słowa/linki).
    candidates.sort((a, b) => {
      const scoreA = a.matches.length + (a.itemEl.children.length > 0 ? 5 : 0);
      const scoreB = b.matches.length + (b.itemEl.children.length > 0 ? 5 : 0);
      return scoreB - scoreA;
    });

    const result = [];
    const seenSelectors = new Set();
    for (const { itemEl, matches } of candidates) {
      if (result.length >= 6) break;
      const { itemSelector, matchCount } = resolveContainerSelector(itemEl, matches);
      if (seenSelectors.has(itemSelector)) continue;
      seenSelectors.add(itemSelector);
      result.push({
        itemSelector,
        itemSelectorXPath: Selector.getXPath(itemEl),
        matchCount,
        sampleText: (itemEl.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 70),
        snippetHtml: Selector.buildHighlightedSnippet(itemEl, 200),
      });
    }
    sendResponse({ candidates: result });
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

  // Sugeruje atrybut na podstawie tego, CO faktycznie zostało kliknięte —
  // bez tego kliknięcie linku/obrazka domyślnie dawało atrybut "text", co
  // łatwo przeoczyć (a dla linków dodatkowo blokowało odkrycie kroku "Dane
  // z podstron", bo ten wymaga pola z atrybutem href).
  function suggestAttributeFor(el) {
    const tag = el.tagName;
    if ((tag === 'A' || tag === 'AREA') && el.hasAttribute('href')) return 'href';
    if (tag === 'IMG' && el.hasAttribute('src')) return 'src';
    return 'text';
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
      const suggestedAttribute = suggestAttributeFor(el);
      if (containerEl) {
        sendResponse({
          selector: Selector.getScopedCssSelector(containerEl, el),
          selectorXPath: Selector.getScopedXPath(containerEl, el),
          previewValue: Selector.extractValue(el, 'text'),
          suggestedAttribute,
          snippetHtml,
        });
      } else {
        sendResponse({
          selector: Selector.getCssSelector(el),
          selectorXPath: Selector.getXPath(el),
          previewValue: Selector.extractValue(el, 'text'),
          suggestedAttribute,
          snippetHtml,
        });
      }
    });
    return true;
  }

  // Weryfikuje selektor pola na KOLEJNYM elemencie listy — "wrapper
  // induction": jeśli selektor policzony z pierwszej instancji działa też
  // tutaj, mamy dodatkowe potwierdzenie że jest niezawodny; jeśli nie (np.
  // pierwszy element miał dodatkową odznakę zmieniającą klasy), próbujemy
  // uogólnić na czysto pozycyjny wariant (getScopedPositionalCss) i
  // sprawdzamy, czy TEN działa w obu instancjach.
  //
  // Tak jak w handlePickField: NIE zapamiętujemy z góry konkretnego węzła
  // DOM na czas oczekiwania na klik użytkownika (listMatch, sprawdzane na
  // bieżąco) — inaczej przerysowanie strony w międzyczasie sprawiłoby, że
  // podświetlenie i przechwytywanie kliknięć przestałyby działać, dokładnie
  // jak wcześniej w handlePickField.
  function handleVerifyField(message, sendResponse) {
    const { list, field } = message;
    const preCheckItems = Extractor.resolveList({ list, fields: [] });
    if (preCheckItems.length < 2) {
      sendResponse({ error: 'not-enough-items', available: preCheckItems.length });
      return;
    }

    Overlay.start('field', { listMatch: list }, (el2, mode, cancelled, container2) => {
      Overlay.stop();
      if (cancelled || !el2) {
        sendResponse({ cancelled: true });
        return;
      }

      // Świeże odczytanie listy DOKŁADNIE w momencie przetwarzania kliknięcia
      // (nie wcześniej) — container1 musi pochodzić z tego samego "zrzutu"
      // DOM co container2, inaczej porównanie węzłów byłoby niemiarodajne.
      const items = Extractor.resolveList({ list, fields: [] });
      const container1 = items[0];
      if (!container1) {
        sendResponse({ error: 'not-enough-items', available: 0 });
        return;
      }
      if (container2 === container1) {
        sendResponse({ sameAsOriginal: true });
        return;
      }

      if (field.selectorType === 'xpath') {
        // Generator XPath jest już czysto pozycyjny (patrz selectorEngine.js) —
        // jeśli mimo to nie generalizuje, budujemy nowy wprost z klikniętego
        // elementu, żeby przynajmniej zawsze coś zwrócić.
        const resolved = Extractor.resolveFieldElement(container2, field);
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
        matched = container2.querySelector(field.selector);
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
        positionalMatch = container2.querySelector(positional);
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
      case MSG.SET_LIST_HIGHLIGHT:
        // message.list === null => schowaj podświetlenie
        sendResponse({ shown: Overlay.showListHighlight(message.list) });
        return false;
      case MSG.AUTO_DETECT_LISTS:
        handleAutoDetectLists(sendResponse);
        return false;
      default:
        return false;
    }
  });
})();
