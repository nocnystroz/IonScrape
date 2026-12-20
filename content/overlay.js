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

  // Krótka etykieta wskazywanego elementu (tag#id.klasa) — pomaga odróżnić
  // np. <a> od otaczającego <div> bez otwierania narzędzi deweloperskich.
  function describeEl(el) {
    let out = String(el.tagName || '').toLowerCase();
    if (el.id) out += `#${el.id}`;
    const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter((c) => c && !/^ionscrape/.test(c)).slice(0, 2) : [];
    if (cls.length) out += `.${cls.join('.')}`;
    return out.length > 60 ? `${out.slice(0, 59)}…` : out;
  }

  function positionBox(el) {
    const box = ensureBox();
    const rect = el.getBoundingClientRect();
    let label = box.firstElementChild;
    if (!label) {
      label = document.createElement('span');
      label.className = 'ionscrape-hl-label';
      box.appendChild(label);
    }
    label.textContent = describeEl(el);
    label.classList.toggle('ionscrape-hl-label-inside', rect.top < 22);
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
    const Sel = global.IonScrape.Selector;
    const inShadow = el.getRootNode && el.getRootNode() !== document;
    if (listMatch.selectorType === 'xpath' || inShadow || (Sel && Sel.isDeep(listMatch.itemSelector))) {
      // closest() nie przechodzi przez granicę shadow DOM — dla takich
      // przypadków sprawdzamy przynależność "głęboko" (containsDeep).
      if (listMatch.selectorType !== 'xpath' && Sel) {
        try {
          const items = Sel.querySelectorAllDeep(listMatch.itemSelector, document);
          return items.find((it) => Sel.containsDeep(it, el)) || null;
        } catch {
          return null;
        }
      }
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

  // Element pod kursorem z przejściem w głąb otwartych shadow rootów —
  // document.elementFromPoint zwraca dla nich sam HOST, nie element w środku.
  function deepElementFromPoint(x, y) {
    let el = document.elementFromPoint(x, y);
    for (let guard = 0; el && el.shadowRoot && guard < 20; guard++) {
      if (typeof el.shadowRoot.elementFromPoint !== 'function') break;
      const inner = el.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === el) break;
      el = inner;
    }
    return el;
  }

  function scopeContains(container, el) {
    const Sel = global.IonScrape.Selector;
    return container === el || (Sel ? Sel.containsDeep(container, el) : container.contains(el));
  }

  // Zwraca {inScope, container} — container jest ustawiony tylko gdy
  // ograniczenie jest dynamiczne (listMatch); dla scopeEl (stały węzeł)
  // kontenerem jest po prostu scopeEl.
  function checkScope(el) {
    if (scopeEl) {
      return { inScope: scopeContains(scopeEl, el), container: scopeEl };
    }
    if (listMatch) {
      const container = resolveListContainer(el);
      return { inScope: !!container, container };
    }
    return { inScope: true, container: null };
  }

  // ---------- Wskazówka na stronie podczas wskazywania ----------
  // Wyraźna instrukcja „co kliknąć · Esc anuluje”. Przy górnej krawędzi, a gdy
  // kursor się do niej zbliża — przeskakuje na dół, żeby nie zasłaniać
  // wskazywanego elementu. pointer-events: none (nie przechwytuje kliknięć).
  let hintEl = null;
  const HINT_KEYS = { container: 'ovHintContainer', field: 'ovHintField', pagination: 'ovHintPagination' };

  function showHint(mode) {
    const t = global.IonScrape && global.IonScrape.t;
    if (!t) return;
    if (!hintEl) {
      hintEl = document.createElement('div');
      hintEl.id = 'ionscrape-pick-hint';
      hintEl.setAttribute('role', 'status');
      document.documentElement.appendChild(hintEl);
    }
    hintEl.textContent = t(HINT_KEYS[mode] || 'ovHintGeneric');
    hintEl.classList.remove('ionscrape-hint-bottom');
  }

  function moveHintAway(y) {
    if (!hintEl) return;
    const nearTop = y < 70;
    const nearBottom = y > window.innerHeight - 70;
    if (nearTop) hintEl.classList.add('ionscrape-hint-bottom');
    else if (nearBottom) hintEl.classList.remove('ionscrape-hint-bottom');
  }

  function hideHint() {
    if (hintEl) {
      hintEl.remove();
      hintEl = null;
    }
  }

  function isOverlayElement(el) {
    if (!el) return false;
    return (
      el.id === 'ionscrape-pick-hint' ||
      el.id === 'ionscrape-highlight-box' ||
      el.id === 'ionscrape-scope-box' ||
      el.id === 'ionscrape-list-layer' ||
      el.id === 'ionscrape-layer-host' ||
      el.id === 'ionscrape-run-banner' ||
      (el.classList && el.classList.contains('ionscrape-list-box'))
    );
  }

  let lastScopeContainer = undefined; // żeby nie repozycjonować scope-boxa co pixel bez potrzeby

  function onMouseMove(e) {
    if (!active) return;
    moveHintAway(e.clientY);
    const el = deepElementFromPoint(e.clientX, e.clientY);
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
    const el = deepElementFromPoint(e.clientX, e.clientY);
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
  // Ramki są POZYCJONOWANE WZGLĘDEM VIEWPORTU (position:fixed) i
  // aktualizowane przy każdym przewinięciu — dzięki temu trzymają się
  // elementów niezależnie od tego, CO się przewija. Pozycjonowanie w
  // układzie dokumentu (scrollX/scrollY) nie wystarcza: na stronach, gdzie
  // przewija się wewnętrzny kontener, a nie okno, window.scrollY wcale się
  // nie zmienia — treść jedzie, a ramki zostają w miejscu.
  //
  // Żeby to było tanie mimo aktualizacji na każdą klatkę przewijania:
  //  - rysujemy TYLKO elementy widoczne w viewporcie (z marginesem),
  //  - ramki bierzemy z puli (recykling węzłów zamiast tworzenia od nowa),
  //  - repozycjonowanie jest throttlowane przez requestAnimationFrame.

  const LIST_VIEWPORT_MARGIN = 200; // px poza ekranem, żeby ramki były gotowe tuż przed wejściem w kadr
  const LIST_MAX_VISIBLE_BOXES = 300;

  let listHighlightLayer = null;
  let listHighlightConfig = null;
  let listHighlightItems = [];
  let listHighlightObserver = null;
  let listHighlightRematchTimer = null;
  let listHighlightFrame = null;
  let listHighlightListening = false;

  function ensureListHighlightLayer() {
    if (listHighlightLayer && listHighlightLayer.isConnected) return listHighlightLayer;
    listHighlightLayer = document.createElement('div');
    listHighlightLayer.id = 'ionscrape-list-layer';
    document.documentElement.appendChild(listHighlightLayer);
    return listHighlightLayer;
  }

  // Przelicza, KTÓRE elementy należą do listy (kosztowne — tylko przy zmianie
  // selektora albo przebudowie DOM).
  function rematchListItems() {
    if (!listHighlightConfig) {
      listHighlightItems = [];
      return;
    }
    try {
      listHighlightItems = global.IonScrape.Extractor.resolveList({ list: listHighlightConfig, fields: [] });
    } catch {
      listHighlightItems = [];
    }
    positionListBoxes();
  }

  // Przelicza POZYCJE ramek (tanie — wołane przy każdym przewinięciu).
  function positionListBoxes() {
    if (!listHighlightConfig) return;
    const layer = ensureListHighlightLayer();
    const viewportH = window.innerHeight;
    const viewportW = window.innerWidth;

    let used = 0;
    for (const el of listHighlightItems) {
      if (used >= LIST_MAX_VISIBLE_BOXES) break;
      if (!el.isConnected) continue;
      const rect = el.getBoundingClientRect();
      if (!rect.width && !rect.height) continue;
      // Pomiń wszystko poza kadrem — tych ramek i tak nikt nie zobaczy.
      if (
        rect.bottom < -LIST_VIEWPORT_MARGIN ||
        rect.top > viewportH + LIST_VIEWPORT_MARGIN ||
        rect.right < -LIST_VIEWPORT_MARGIN ||
        rect.left > viewportW + LIST_VIEWPORT_MARGIN
      ) {
        continue;
      }

      let box = layer.children[used];
      if (!box) {
        box = document.createElement('div');
        box.className = 'ionscrape-list-box';
        layer.appendChild(box);
      }
      box.style.display = 'block';
      box.style.top = `${rect.top}px`;
      box.style.left = `${rect.left}px`;
      box.style.width = `${rect.width}px`;
      box.style.height = `${rect.height}px`;
      used++;
    }

    // Nadmiarowe ramki z puli chowamy zamiast usuwać (recykling węzłów).
    for (let i = used; i < layer.children.length; i++) {
      layer.children[i].style.display = 'none';
    }
  }

  function scheduleListBoxReposition() {
    if (listHighlightFrame) return;
    listHighlightFrame = global.requestAnimationFrame(() => {
      listHighlightFrame = null;
      positionListBoxes();
    });
  }

  function scheduleListRematch() {
    clearTimeout(listHighlightRematchTimer);
    listHighlightRematchTimer = setTimeout(rematchListItems, 150);
  }

  // Pokazuje podświetlenie dla podanej konfiguracji listy; wywołane bez
  // argumentu (albo z pustym selektorem) — chowa je.
  function showListHighlight(listConfig) {
    if (!listConfig || !listConfig.itemSelector) {
      hideListHighlight();
      return 0;
    }
    listHighlightConfig = listConfig;
    rematchListItems();

    if (!listHighlightListening) {
      listHighlightListening = true;
      // capture:true — łapiemy też przewijanie WEWNĘTRZNYCH kontenerów,
      // które nie bąbelkuje do window.
      window.addEventListener('scroll', scheduleListBoxReposition, true);
      window.addEventListener('resize', scheduleListBoxReposition, true);
      // Strony dynamiczne przebudowują DOM (paginacja, lazy-loading), więc
      // zbiór dopasowanych elementów trzeba przeliczyć — z throttlingiem.
      listHighlightObserver = new MutationObserver(scheduleListRematch);
      listHighlightObserver.observe(document.body, { childList: true, subtree: true });
    }
    return listHighlightItems.length;
  }

  function hideListHighlight() {
    listHighlightConfig = null;
    listHighlightItems = [];
    clearTimeout(listHighlightRematchTimer);
    if (listHighlightFrame) {
      global.cancelAnimationFrame(listHighlightFrame);
      listHighlightFrame = null;
    }
    if (listHighlightListening) {
      listHighlightListening = false;
      window.removeEventListener('scroll', scheduleListBoxReposition, true);
      window.removeEventListener('resize', scheduleListBoxReposition, true);
    }
    if (listHighlightObserver) {
      listHighlightObserver.disconnect();
      listHighlightObserver = null;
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
    showHint(mode);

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
    hideHint();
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

  global.IonScrape.Overlay = { start, stop, isActive, showListHighlight, hideListHighlight, deepElementFromPoint };
})(window);
