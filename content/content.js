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
  // Napisy UI (shared/strings.js jest wstrzykiwany przed tym plikiem).
  const t = (k, ...a) => (IonScrape.t ? IonScrape.t(k, ...a) : k);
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
      matchCount = Selector.querySelectorAllDeep(itemSelector, document).length;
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
    // Przeszukujemy też wnętrza otwartych shadow rootów (komponenty webowe).
    const allEls = Selector.collectElementsDeep(document.body).filter((el) => el !== document.body);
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

    // Ranking (v0.1.47, ListDetector.scoreCandidate): liczba dopasowań,
    // premia za „karty” (link + obraz + dłuższy tekst) i powierzchnię, kara
    // za menu/nawigację/nagłówek/stopkę — nie same krótkie linki na górze.
    for (const c of candidates) c.rank = ListDetector.scoreCandidate(c.itemEl, c.matches);
    candidates.sort((a, b) => b.rank.score - a.rank.score);

    const result = [];
    const seenSelectors = new Set();
    for (const { itemEl, matches, rank } of candidates) {
      if (result.length >= 6) break;
      const { itemSelector, matchCount } = resolveContainerSelector(itemEl, matches);
      if (seenSelectors.has(itemSelector)) continue;
      seenSelectors.add(itemSelector);
      result.push({
        itemSelector,
        itemSelectorXPath: Selector.getXPath(itemEl),
        matchCount,
        sampleText: (itemEl.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 70),
        // Etykieta dla człowieka: 2–3 przykładowe pozycje zamiast selektora.
        samples: ListDetector.sampleItems(matches, 3),
        score: rank.score,
        inChrome: !!rank.features.chrome,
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
        matched = Selector.querySelectorDeep(field.selector, container2);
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
        positionalMatch = Selector.querySelectorDeep(positional, container2);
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
        warning: generalizedOk ? null : t('cxSelectorAmbiguous'),
      });
    });
    return true;
  }

  // ---------- Autopropozycja kolumn (v0.1.47) ----------
  //
  // Tylko odczyt DOM: bierze kilka pierwszych pozycji listy, w pierwszej
  // szuka kandydatów (elementy z własnym tekstem, linki, obrazy), buduje dla
  // nich selektor względny (ten sam generator co przy wskazywaniu pola) i
  // sprawdza, w ilu pozycjach selektor coś zwraca. NIC nie trafia do
  // przepisu — panel pokazuje propozycje do zatwierdzenia, a nazwy i
  // ranking liczy shared/fieldSuggest.js.
  const SUGGEST_SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'PATH', 'BUTTON', 'SELECT', 'OPTION', 'INPUT', 'TEXTAREA']);
  const SUGGEST_MAX_RAW = 40;
  const SUGGEST_SAMPLE_ITEMS = 5;

  function ownText(el) {
    let s = '';
    for (const n of el.childNodes) if (n.nodeType === 3) s += n.nodeValue;
    return s.replace(/\s+/g, ' ').trim();
  }

  function suggestHints(el) {
    const cls = [];
    for (let n = el, d = 0; n && n.nodeType === 1 && d < 3; n = n.parentElement, d++) {
      cls.push(String(n.getAttribute('class') || ''), String(n.getAttribute('itemprop') || ''), String(n.getAttribute('data-testid') || ''));
    }
    const heading = !!(el.closest && el.closest('h1,h2,h3,h4,h5,h6,[role="heading"]'));
    return {
      tag: el.tagName.toLowerCase(),
      cls: cls.join(' ').replace(/\s+/g, ' ').trim().slice(0, 300),
      heading,
      inLink: !!(el.closest && el.closest('a[href]')),
      time: el.tagName === 'TIME' || !!(el.closest && el.closest('time')),
    };
  }

  function handleSuggestFields(message, sendResponse) {
    try {
      const list = message.list;
      const items = Extractor.resolveList({ list, fields: [] }).slice(0, SUGGEST_SAMPLE_ITEMS);
      if (!items.length) return sendResponse({ candidates: [], items: 0 });
      const first = items[0];
      const raw = [];
      const seen = new Set();
      const push = (el, attribute) => {
        if (raw.length >= SUGGEST_MAX_RAW) return;
        const field = { selectorType: 'css', selector: Selector.getScopedCssSelector(first, el), selectorXPath: Selector.getScopedXPath(first, el) };
        const read = (sel) => items.map((item) => {
          let node;
          try {
            node = Extractor.resolveFieldElement(item, { ...field, selector: sel });
          } catch {
            node = null;
          }
          const v = node ? Selector.extractValue(node, attribute) : null;
          return v == null ? '' : String(v).replace(/\s+/g, ' ').trim().slice(0, 120);
        });
        let values = read(field.selector);
        // Klasy pierwszej pozycji nie pasują w kolejnych → wariant pozycyjny.
        const filled = (vals) => vals.filter((v) => v !== '').length;
        if (items.length > 1 && filled(values) < items.length) {
          const positional = Selector.getScopedPositionalCss(first, el);
          const alt = read(positional);
          if (filled(alt) > filled(values)) {
            field.selector = positional;
            values = alt;
          }
        }
        const key = `${field.selector}|${attribute}`;
        if (seen.has(key)) return;
        seen.add(key);
        raw.push({ ...field, attribute, samples: values, filled: filled(values), total: items.length, hints: suggestHints(el) });
      };
      const all = Selector.collectElementsDeep(first, 600);
      let links = 0;
      let images = 0;
      for (const el of all) {
        if (raw.length >= SUGGEST_MAX_RAW) break;
        if (SUGGEST_SKIP_TAGS.has(el.tagName)) continue;
        if (el.tagName === 'IMG' && (el.getAttribute('src') || el.getAttribute('data-src')) && images < 2) {
          images++;
          push(el, 'src');
          continue;
        }
        if (el.tagName === 'A' && el.hasAttribute('href') && links < 2) {
          links++;
          push(el, 'href');
        }
        if (el !== first && ownText(el)) push(el, 'text');
      }
      sendResponse({ candidates: raw, items: items.length });
    } catch (err) {
      sendResponse({ candidates: [], error: String((err && err.message) || err) });
    }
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

  // ---------- Migawka HTML do zapisu jako Markdown ----------
  //
  // Tylko odczyt: HtmlSnapshot pracuje na KLONIE (czyszczenie z popupów,
  // absolutne adresy, bez script/style) — strona użytkownika zostaje
  // nietknięta. Content script istnieje wyłącznie na zatwierdzonych
  // domenach, więc ta funkcja działa tylko tam, gdzie reszta wtyczki.

  function handlePickElementHtml(message, sendResponse) {
    Overlay.start('markdown', {}, (el, mode, cancelled) => {
      Overlay.stop();
      if (cancelled || !el) {
        sendResponse({ cancelled: true });
        return;
      }
      try {
        sendResponse(IonScrape.HtmlSnapshot.snapshotElement(el, { clean: message.clean !== false }));
      } catch (err) {
        sendResponse({ error: String(err) });
      }
    });
    return true;
  }

  function handleGetPageHtml(message, sendResponse) {
    try {
      sendResponse(IonScrape.HtmlSnapshot.snapshotDocument({ clean: message.clean !== false }));
    } catch (err) {
      sendResponse({ error: String(err) });
    }
  }

  // ---------- Zrzuty ekranu i druk ----------
  //
  // Panel steruje zrzutem krokami (shared/screenshot.js), a tu tylko
  // przewijamy, mierzymy i przywracamy (content/screenshot.js). Druk:
  // content/print.js. Content script istnieje wyłącznie na zatwierdzonych
  // domenach (i w ramkach z zatwierdzonych domen).

  // Ostatni element kliknięty prawym — cel pozycji menu „Zrzut / Drukuj ten
  // element/ramkę”. composedPath()[0] sięga w głąb otwartych shadow rootów.
  document.addEventListener(
    'contextmenu',
    (e) => {
      const path = e.composedPath ? e.composedPath() : [];
      IonScrape.Shot.setContextTarget((path && path[0] && path[0].nodeType ? path[0] : e.target) || null);
    },
    true
  );

  function handleShotPick(sendResponse) {
    Overlay.start('screenshot', {}, (el, mode, cancelled) => {
      Overlay.stop();
      if (cancelled || !el) {
        sendResponse({ cancelled: true });
        return;
      }
      IonScrape.Shot.setPicked(el);
      const scrollable = IonScrape.Shot.findScrollableAncestor(el);
      sendResponse({ ok: true, tag: el.tagName.toLowerCase(), scrollable: !!scrollable });
    });
    return true;
  }

  async function handleAsync(promiseFactory, sendResponse) {
    try {
      sendResponse(await promiseFactory());
    } catch (err) {
      // Druk/zrzut przerwany błędem: style są już przywrócone (finally w modułach).
      try {
        IonScrape.Shot.finish();
      } catch {
        /* ignoruj */
      }
      sendResponse({ ok: false, error: String((err && err.message) || err) });
    }
  }

  // ---------- „Szybkie wyciąganie” i tryb tabeli ----------
  //
  // Tylko odczyt (content/quickExtract.js + czysta logika
  // shared/extractors.js). Zakres: cała strona tej ramki albo element
  // wskazany wcześniej (scopeSelector, także przez shadow DOM).

  function handleQuickExtract(message, sendResponse) {
    try {
      sendResponse(IonScrape.QuickExtract.run(message.kind, { scopeSelector: message.scopeSelector, options: message.options || {} }));
    } catch (err) {
      sendResponse({ error: String(err), rows: [], columns: [] });
    }
  }

  function handleQuickTables(message, sendResponse) {
    try {
      sendResponse(IonScrape.QuickExtract.listTables({ scopeSelector: message.scopeSelector, options: message.options || {} }));
    } catch (err) {
      sendResponse({ error: String(err), tables: [] });
    }
  }

  function handleQuickTableData(message, sendResponse) {
    try {
      sendResponse({ tables: IonScrape.QuickExtract.extractTables(message.selectors || [], message.options || {}) });
    } catch (err) {
      sendResponse({ error: String(err), tables: [] });
    }
  }

  // target: 'scope' (dowolny element = zakres) | 'table' (kliknięta
  // komórka/element → najbliższa tabela, także ARIA/CSS i w shadow DOM).
  function handleQuickPick(message, sendResponse) {
    Overlay.start('quick', {}, (el, mode, cancelled) => {
      Overlay.stop();
      if (cancelled || !el) {
        sendResponse({ cancelled: true });
        return;
      }
      try {
        const QX = IonScrape.QuickExtract;
        if (message.target === 'table') {
          const table = QX.tableForElement(el);
          if (!table) {
            sendResponse({ error: 'no-table' });
            return;
          }
          sendResponse({ table: QX.describeTable(table, 0, message.options || {}) });
          return;
        }
        sendResponse({ selector: Selector.getCssSelector(el), label: QX.describeElement(el) });
      } catch (err) {
        sendResponse({ error: String(err) });
      }
    });
    return true;
  }

  // ---------- Dane strukturalne (v0.1.40) ----------
  //
  // Tylko odczyt tekstu skryptów JSON i atrybutów (content/structuredData.js)
  // — nic ze strony nie jest wykonywane. Zakres: cała ramka albo wskazany
  // element (scopeSelector, także przez shadow DOM).

  function handleStructCollect(message, sendResponse) {
    try {
      const SDD = IonScrape.StructDom;
      if (!SDD) return sendResponse({ error: t('cxNoStructModule') });
      let root = document;
      if (message.scopeSelector) {
        root = Selector.querySelectorDeep(message.scopeSelector, document);
        if (!root) return sendResponse({ error: 'scope-not-found' });
      }
      const dataset = SDD.collect(root, message.options || {});
      const out = { dataset };
      // Lista „ze struktury”: kilka pierwszych elementów do wyboru ścieżek względnych.
      if (message.listPath) {
        const r = IonScrape.StructData.listItems(dataset, message.listPath);
        out.items = r.items.slice(0, 3);
        out.itemCount = r.items.length;
        out.itemsError = r.error || null;
      } else if (message.domList && message.domList.itemSelector) {
        // Lista DOM: microdata/RDFa pierwszego wiersza (ścieżki względne).
        const els = Extractor.resolveList({ list: message.domList, fields: [] });
        out.items = els.slice(0, 3).map((el) => SDD.itemDataOf(el));
        out.itemCount = els.length;
      }
      sendResponse(out);
    } catch (err) {
      sendResponse({ error: String(err) });
    }
  }

  // „Weryfikacja na kolejnym elemencie” dla pola ze struktury: wartość
  // ścieżki w 1., 2. i 3. wierszu listy (bez klikania — dane nie mają
  // położenia na stronie).
  function handleStructVerify(message, sendResponse) {
    try {
      const SD = IonScrape.StructData;
      const SDD = IonScrape.StructDom;
      const { list, field } = message;
      const p = SD.parsePath(field && field.selector);
      if (!p.ok) return sendResponse({ error: 'invalid-path', message: p.error });
      const cache = { dataset: SDD.collect(document) };
      const absolute = p.kind !== 'relative';
      let contexts;
      if (list && list.selectorType === 'struct') {
        const r = SD.listItems(cache.dataset, list.itemSelector);
        contexts = r.items.slice(0, 3).map((item) => ({ item }));
      } else if (list && list.itemSelector) {
        contexts = Extractor.resolveList({ list, fields: [] })
          .slice(0, 3)
          .map((el) => ({ element: el }));
      } else contexts = [{ item: null }];
      const values = contexts.map((c) => SDD.fieldRaw(field, cache, c));
      if (contexts.length < 2) return sendResponse({ single: true, verified: values[0] !== null && values[0] !== undefined, values, absolute });
      const filled = values.filter((v) => v !== null && v !== undefined && v !== '').length;
      sendResponse({ verified: filled === values.length, values, absolute, available: contexts.length, filled });
    } catch (err) {
      sendResponse({ error: String(err) });
    }
  }

  // ---------- Podsłuch JSON i endpoint (v0.1.40) ----------

  function handleNet(message, sendResponse) {
    const NC = IonScrape.NetCapture;
    if (!NC) return sendResponse({ error: t('cxNoNetModule') });
    try {
      switch (message.type) {
        case MSG.NET_ARM:
          return sendResponse({ ...NC.arm(message.token), status: NC.status() });
        case MSG.NET_DISARM:
          NC.disarm();
          return sendResponse({ ok: true, status: NC.status() });
        case MSG.NET_STATUS:
          if (message.pull) NC.pull();
          return sendResponse({ status: NC.status() });
        case MSG.NET_LIST:
          return sendResponse({ entries: NC.list({ filter: message.filter || '' }), status: NC.status() });
        case MSG.NET_GET:
          return sendResponse({ entry: NC.get(message.id) });
        case MSG.NET_CLEAR:
          NC.clear();
          return sendResponse({ ok: true, status: NC.status() });
        default:
          return sendResponse({ error: t('cxUnknownCommand') });
      }
    } catch (err) {
      sendResponse({ error: String(err) });
    }
  }

  // Przelicza liczbę dopasowań dla ręcznie poprawionego selektora kontenera
  // listy (np. gdy użytkownik edytuje selektor bo strona jest dynamiczna).
  function handleCountMatches(message, sendResponse) {
    try {
      if (message.list && message.list.selectorType === 'struct') {
        const SD = IonScrape.StructData;
        const SDD = IonScrape.StructDom;
        const r = SD.listItems(SDD.collect(document), message.list.itemSelector);
        sendResponse(r.error ? { count: 0, error: r.error } : { count: r.items.length });
        return;
      }
      const count = Extractor.resolveList({ list: message.list, fields: [] }).length;
      sendResponse({ count });
    } catch (err) {
      sendResponse({ count: 0, error: String(err) });
    }
  }

  function handlePreview(message, sendResponse) {
    try {
      const rows = Extractor.extractCurrentPage(message.recipe).slice(0, 5);
      // Podstrona w tle (taskRunner) może poprosić o klasyfikację strony:
      // ekran logowania/CAPTCHA zamiast podstrony nie trafia do wiersza.
      // Gdy pola podstrony coś znalazły, strona „ma dane” (jak lista
      // z elementami) — sygnały dają wtedy najwyżej ostrzeżenie.
      const out = { rows };
      if (message.guard && IonScrape.PageGuard) {
        const filled = rows[0] && Object.entries(rows[0]).some(([k, v]) => !k.startsWith('__') && v !== null && v !== undefined && String(v).trim() !== '');
        out.page = IonScrape.PageGuard.classify(document, { rowCount: filled ? 1 : 0 });
      }
      sendResponse(out);
    } catch (err) {
      sendResponse({ rows: [], error: String(err) });
    }
  }

  // Strażnik strony (content/pageGuard.js) + opcjonalna migawka diagnostyczna
  // (content/htmlSnapshot.js) — tylko gdy strona NIE jest „ok” albo gdy
  // service worker wprost o nią prosi (DIAG_SNAPSHOT).
  function guardPage(message, rowCount) {
    if (!message.guard || !IonScrape.PageGuard) return {};
    const page = IonScrape.PageGuard.classify(document, { rowCount });
    const out = { page };
    if (message.snapshot && page.level !== 'ok' && IonScrape.HtmlSnapshot.diagnosticSnapshot) {
      try {
        out.snapshot = IonScrape.HtmlSnapshot.diagnosticSnapshot({ maxBytes: message.snapshotBytes });
      } catch {
        /* migawka jest opcjonalna */
      }
    }
    return out;
  }

  function handleDiagSnapshot(message, sendResponse) {
    try {
      const out = { snapshot: IonScrape.HtmlSnapshot.diagnosticSnapshot({ maxBytes: message.snapshotBytes }) };
      if (IonScrape.PageGuard) out.page = IonScrape.PageGuard.classify(document, { rowCount: message.rowCount || 0 });
      sendResponse(out);
    } catch (err) {
      sendResponse({ error: String(err) });
    }
  }

  // ---------- API krokowe dla service workera (zadania w tle) ----------
  //
  // Service worker trzyma stan zadania w chrome.storage i woła te krótkie,
  // bezstanowe kroki — dlatego zbieranie przeżywa przeładowanie strony.

  // „Warstwa nad stroną” (v0.1.43): przepis z opcją „pomijaj ukryte
  // regułą” czeka, aż nakładka wczyta reguły (content/pageLayer.js) —
  // inaczej pierwsze zbieranie po załadowaniu strony mogłoby ich nie znać.
  function whenLayerReady(message, fn) {
    const PL = IonScrape.PageLayer;
    const need = message && message.recipe && message.recipe.layer && message.recipe.layer.skipHidden;
    if (need && PL && !PL.isReady()) {
      PL.ready().then(fn, fn);
      return true;
    }
    fn();
    return false;
  }

  function handleExtractPage(message, sendResponse) {
    try {
      const recipe = message.recipe;
      const rows = Extractor.extractCurrentPage(recipe);
      const next = recipe.pagination ? Paginator.inspectNext(recipe.pagination) : null;
      sendResponse({ rows, url: location.href, next, signature: Paginator.listSignature(recipe.list), ...guardPage(message, rows.length) });
    } catch (err) {
      sendResponse({ rows: [], error: String(err) });
    }
  }

  async function handlePaginationStep(message, sendResponse) {
    stopRequested = false;
    try {
      const fn = message.action === 'scroll' ? Paginator.scrollStep : Paginator.clickNextStep;
      sendResponse(await fn(message.recipe, () => stopRequested));
    } catch (err) {
      sendResponse({ changed: false, error: String(err) });
    }
  }

  // Historyczny tryb: cała pętla paginacji w content scripcie. Panel od
  // v0.1.33 uruchamia zadania przez service worker (EXTRACT_PAGE /
  // PAGINATION_STEP); ten handler zostaje dla zgodności.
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
        return whenLayerReady(message, () => handlePreview(message, sendResponse));
      case MSG.EXTRACT_PAGE:
        return whenLayerReady(message, () => handleExtractPage(message, sendResponse));
      case MSG.DIAG_SNAPSHOT:
        handleDiagSnapshot(message, sendResponse);
        return false;
      case MSG.PAGINATION_STEP:
        handlePaginationStep(message, sendResponse);
        return true;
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
      case MSG.SUGGEST_FIELDS:
        handleSuggestFields(message, sendResponse);
        return false;
      case MSG.PICK_ELEMENT_HTML:
        return handlePickElementHtml(message, sendResponse);
      case MSG.GET_PAGE_HTML:
        handleGetPageHtml(message, sendResponse);
        return false;
      case MSG.QUICK_EXTRACT:
        handleQuickExtract(message, sendResponse);
        return false;
      case MSG.QUICK_TABLES:
        handleQuickTables(message, sendResponse);
        return false;
      case MSG.QUICK_TABLE_DATA:
        handleQuickTableData(message, sendResponse);
        return false;
      case MSG.QUICK_PICK:
        return handleQuickPick(message, sendResponse);
      case MSG.SHOT_PICK:
        return handleShotPick(sendResponse);
      case MSG.SHOT_PREPARE:
        sendResponse(IonScrape.Shot.prepare(message));
        return false;
      case MSG.SHOT_PRELOAD:
        stopRequested = false;
        handleAsync(() => IonScrape.Shot.preload(message.limits, () => stopRequested), sendResponse);
        return true;
      case MSG.SHOT_SCROLL:
        handleAsync(() => IonScrape.Shot.scrollTo(message.x, message.y, message.settleMs), sendResponse);
        return true;
      case MSG.SHOT_FINISH:
        sendResponse(IonScrape.Shot.finish());
        return false;
      case MSG.FRAME_LOCATE:
        handleAsync(() => IonScrape.Shot.locateFrame(message), sendResponse);
        return true;
      case MSG.FRAME_ANNOUNCE:
        sendResponse(IonScrape.Shot.announceFrame(message.token));
        return false;
      case MSG.PRINT_RUN:
        handleAsync(() => IonScrape.Print.run(message), sendResponse);
        return true;
      case MSG.STRUCT_COLLECT:
        handleStructCollect(message, sendResponse);
        return false;
      case MSG.STRUCT_VERIFY:
        handleStructVerify(message, sendResponse);
        return false;
      case MSG.NET_ARM:
      case MSG.NET_DISARM:
      case MSG.NET_STATUS:
      case MSG.NET_LIST:
      case MSG.NET_GET:
      case MSG.NET_CLEAR:
        handleNet(message, sendResponse);
        return false;
      case MSG.ENDPOINT_PAGE:
        if (!IonScrape.EndpointPage) {
          sendResponse({ ok: false, error: t('cxNoEndpointModule'), rows: [] });
          return false;
        }
        IonScrape.EndpointPage.endpointPage(message.recipe, message.url).then(sendResponse, (err) => sendResponse({ ok: false, error: String(err), rows: [] }));
        return true;
      case MSG.ENDPOINT_PREVIEW:
        if (!IonScrape.EndpointPage) {
          sendResponse({ ok: false, error: t('cxNoEndpointModule'), rows: [] });
          return false;
        }
        IonScrape.EndpointPage.endpointPreview(message.recipe, { refresh: !!message.refresh }).then(sendResponse, (err) => sendResponse({ ok: false, error: String(err), rows: [] }));
        return true;
      default:
        // „Warstwa nad stroną” (v0.1.43) — content/pageLayer.js.
        if (IonScrape.PageLayer && String(message.type).startsWith('ionscrape/layer-')) return IonScrape.PageLayer.handle(message, sendResponse);
        // Automatyzacja kliknięć (v0.1.42) — content/automation.js.
        if (IonScrape.AutoContent && String(message.type).startsWith('ionscrape/auto-')) return IonScrape.AutoContent.handle(message, sendResponse);
        return false;
    }
  });

  // „Warstwa nad stroną”: adnotacje i reguły ukrywania tej strony stosują
  // się same przy każdym wstrzyknięciu (czyli tylko na domenach ze zgodą).
  if (IonScrape.PageLayer) IonScrape.PageLayer.autoStart();
})();
