/*
 * IonScrape — nakładki wizualne na stronie:
 *  - tryb wskazywania: highlight pod kursorem + przechwycenie kliknięcia,
 *  - trwałe, delikatne podświetlenie aktualnie wybranej listy (żeby cały
 *    czas było widać, co dokładnie zostanie zebrane).
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};

  let highlightBox = null;
  let scopeBox = null;
  let active = false;
  let currentMode = null; // 'container' | 'field' | 'pagination'
  let scopeEl = null; // ograniczenie do JEDNEGO, konkretnego węzła (np. weryfikacja na N-tym elemencie)
  let listMatch = null; // { itemSelector, selectorType } — ograniczenie do "którejkolwiek aktualnej instancji listy" (dodawanie pola)
  let onPickCallback = null;
  let lastHovered = null;
  let scopeReposition = null;

  function ensureBox() {
    if (highlightBox) return highlightBox;
    highlightBox = document.createElement('div');
    highlightBox.id = 'ionscrape-highlight-box';
    document.documentElement.appendChild(highlightBox);
    return highlightBox;
  }

  // Trwałe (nie tylko na hover) obramowanie pokazujące dozwolony obszar
  // klikania — dla listMatch dynamicznie podąża za aktualnie hoverowaną
  // instancją listy, dla scopeEl jest statyczne.
  function ensureScopeBox() {
    if (scopeBox) return scopeBox;
    scopeBox = document.createElement('div');
    scopeBox.id = 'ionscrape-scope-box';
    document.documentElement.appendChild(scopeBox);
    return scopeBox;
  }

  function positionScopeBoxAround(el) {
    if (!el) {
      hideScopeBox();
      return;
    }
    const box = ensureScopeBox();
    const rect = el.getBoundingClientRect();
    box.style.display = 'block';
    box.style.top = `${rect.top}px`;
    box.style.left = `${rect.left}px`;
    box.style.width = `${rect.width}px`;
    box.style.height = `${rect.height}px`;
  }

  function hideScopeBox() {
    if (scopeBox) scopeBox.style.display = 'none';
  }

  function positionBox(el) {
    const box = ensureBox();
    const rect = el.getBoundingClientRect();
    box.style.display = 'block';
    box.style.top = `${rect.top}px`;
    box.style.left = `${rect.left}px`;
    box.style.width = `${rect.width}px`;
    box.style.height = `${rect.height}px`;
  }

  function hideBox() {
    if (highlightBox) highlightBox.style.display = 'none';
  }

  // Zwraca kontener listy, do którego należy `el` — liczone NA BIEŻĄCO
  // (nigdy z zapamiętanego wcześniej węzła), więc jest odporne na to, że
  // strona w międzyczasie przerysowała swój DOM (typowe dla stron
  // renderowanych przez React/Vue itp. — stary, zapamiętany element mógłby
  // już nie istnieć, przez co WSZYSTKO wyglądałoby jak "poza zasięgiem").
  function resolveListContainer(el) {
    if (!listMatch || !listMatch.itemSelector) return null;
    if (listMatch.selectorType === 'xpath') {
      const items = global.IonScrape.Extractor
        ? global.IonScrape.Extractor.resolveList({ list: listMatch, fields: [] })
        : [];
      return items.find((it) => it === el || it.contains(el)) || null;
    }
    try {
      return el.closest(listMatch.itemSelector);
    } catch {
      return null;
    }
  }

  // Zwraca {inScope, container} — container jest ustawiony tylko gdy
  // ograniczenie jest dynamiczne (listMatch); dla scopeEl (stały węzeł)
  // kontenerem jest po prostu scopeEl.
  function checkScope(el) {
    if (scopeEl) {
      return { inScope: scopeEl === el || scopeEl.contains(el), container: scopeEl };
    }
    if (listMatch) {
      const container = resolveListContainer(el);
      return { inScope: !!container, container };
    }
    return { inScope: true, container: null };
  }

  function isOverlayElement(el) {
    if (!el) return false;
    return (
      el.id === 'ionscrape-highlight-box' ||
      el.id === 'ionscrape-scope-box' ||
      el.id === 'ionscrape-list-layer' ||
      (el.classList && el.classList.contains('ionscrape-list-box'))
    );
  }

  let lastScopeContainer = undefined; // żeby nie repozycjonować scope-boxa co pixel bez potrzeby

  function onMouseMove(e) {
    if (!active) return;
    const el = document.elementFromPoint(e.clientX, e.clientY);
    if (!el) return;
    if (isOverlayElement(el)) return;

    const { inScope, container } = checkScope(el);

    if (listMatch && container !== lastScopeContainer) {
      lastScopeContainer = container;
      positionScopeBoxAround(container);
    }

    if (!inScope) {
      hideBox();
      lastHovered = null;
      return;
    }
    if (el === lastHovered) return;
    lastHovered = el;
    positionBox(el);
  }

  function onClick(e) {
    if (!active) return;
    const el = document.elementFromPoint(e.clientX, e.clientY);
    if (!el || isOverlayElement(el)) return;
    const { inScope, container } = checkScope(el);
    if (!inScope) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    const mode = currentMode;
    if (onPickCallback) onPickCallback(el, mode, false, container);
  }

  function onKeyDown(e) {
    if (!active) return;
    if (e.key === 'Escape') {
      global.IonScrape.Overlay.stop();
      if (onPickCallback) onPickCallback(null, currentMode, true);
    }
  }

  // ---------- Trwałe podświetlenie wybranej listy ----------
  //
  // Celowo dużo subtelniejsze niż podświetlenie trybu wskazywania: ma
  // przypominać, co jest wybrane, a nie zasłaniać treści strony. Inny kolor
  // (chłodny fiolet) odróżnia je od zielonego "kursor jest tutaj" i
  // pomarańczowego "tu wolno kliknąć".
  //
  // Ramki pozycjonujemy w układzie DOKUMENTU (position:absolute + scrollX/Y),
  // nie viewportu — dzięki temu przewijanie strony nie wymaga przeliczania
  // czegokolwiek, a to przy setkach elementów listy ma realne znaczenie.

  let listHighlightLayer = null;
  let listHighlightConfig = null;
  let listHighlightObserver = null;
  let listHighlightRedrawTimer = null;

  function ensureListHighlightLayer() {
    if (listHighlightLayer && listHighlightLayer.isConnected) return listHighlightLayer;
    listHighlightLayer = document.createElement('div');
    listHighlightLayer.id = 'ionscrape-list-layer';
    document.documentElement.appendChild(listHighlightLayer);
    return listHighlightLayer;
  }

  function drawListHighlight() {
    if (!listHighlightConfig) return;
    const layer = ensureListHighlightLayer();
    layer.textContent = '';

    let items = [];
    try {
      items = global.IonScrape.Extractor.resolveList({ list: listHighlightConfig, fields: [] });
    } catch {
      items = [];
    }
    // Twardy limit: przy bardzo długich listach rysowanie tysięcy ramek
    // spowolniłoby stronę bardziej, niż jest to warte.
    const MAX_BOXES = 500;
    const scrollX = window.scrollX;
    const scrollY = window.scrollY;

    for (const el of items.slice(0, MAX_BOXES)) {
      const rect = el.getBoundingClientRect();
      if (!rect.width && !rect.height) continue;
      const box = document.createElement('div');
      box.className = 'ionscrape-list-box';
      box.style.top = `${rect.top + scrollY}px`;
      box.style.left = `${rect.left + scrollX}px`;
      box.style.width = `${rect.width}px`;
      box.style.height = `${rect.height}px`;
      layer.appendChild(box);
    }
  }

  function scheduleListHighlightRedraw() {
    clearTimeout(listHighlightRedrawTimer);
    listHighlightRedrawTimer = setTimeout(drawListHighlight, 120);
  }

  // Pokazuje podświetlenie dla podanej konfiguracji listy; wywołane bez
  // argumentu (albo z pustym selektorem) — chowa je.
  function showListHighlight(listConfig) {
    if (!listConfig || !listConfig.itemSelector) {
      hideListHighlight();
      return 0;
    }
    listHighlightConfig = listConfig;
    drawListHighlight();

    if (!listHighlightObserver) {
      // Strony dynamiczne przebudowują DOM (paginacja, lazy-loading), więc
      // ramki trzeba przerysować — z throttlingiem, żeby nie reagować na
      // każdą mikro-zmianę z osobna.
      listHighlightObserver = new MutationObserver(scheduleListHighlightRedraw);
      listHighlightObserver.observe(document.body, { childList: true, subtree: true });
      window.addEventListener('resize', scheduleListHighlightRedraw, true);
    }
    return listHighlightLayer ? listHighlightLayer.childElementCount : 0;
  }

  function hideListHighlight() {
    listHighlightConfig = null;
    clearTimeout(listHighlightRedrawTimer);
    if (listHighlightObserver) {
      listHighlightObserver.disconnect();
      listHighlightObserver = null;
      window.removeEventListener('resize', scheduleListHighlightRedraw, true);
    }
    if (listHighlightLayer) {
      listHighlightLayer.remove();
      listHighlightLayer = null;
    }
  }

  function start(mode, options, onPick) {
    active = true;
    currentMode = mode;
    scopeEl = (options && options.scopeEl) || null;
    listMatch = (options && options.listMatch) || null;
    onPickCallback = onPick;
    lastHovered = null;
    lastScopeContainer = undefined;
    document.addEventListener('mousemove', onMouseMove, true);
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKeyDown, true);
    document.body.classList.add('ionscrape-picking');

    if (scopeEl) {
      // Stały, konkretny cel (np. weryfikacja na N-tym elemencie) — od razu
      // przewiń go w widok i pokaż jego granice na stałe.
      scopeEl.scrollIntoView({ block: 'center', behavior: 'auto' });
      positionScopeBoxAround(scopeEl);
      scopeReposition = () => positionScopeBoxAround(scopeEl);
      window.addEventListener('scroll', scopeReposition, true);
      window.addEventListener('resize', scopeReposition, true);
    }
    // Dla listMatch nic nie przewijamy z góry — DOWOLNA aktualnie widoczna
    // instancja listy jest poprawnym celem, obramowanie podąża za kursorem.
  }

  function stop() {
    active = false;
    currentMode = null;
    scopeEl = null;
    listMatch = null;
    lastHovered = null;
    lastScopeContainer = undefined;
    hideBox();
    hideScopeBox();
    if (scopeReposition) {
      window.removeEventListener('scroll', scopeReposition, true);
      window.removeEventListener('resize', scopeReposition, true);
      scopeReposition = null;
    }
    document.removeEventListener('mousemove', onMouseMove, true);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('keydown', onKeyDown, true);
    document.body.classList.remove('ionscrape-picking');
  }

  function isActive() {
    return active;
  }

  global.IonScrape.Overlay = { start, stop, isActive, showListHighlight, hideListHighlight };
})(window);
