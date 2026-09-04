/*
 * IonScrape — nakładka wizualna do wskazywania elementów na stronie
 * (highlight na hover + przechwycenie kliknięcia w trybie selekcji).
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};

  let highlightBox = null;
  let scopeBox = null;
  let active = false;
  let currentMode = null; // 'container' | 'field' | 'pagination'
  let scopeEl = null; // ograniczenie trafień do wnętrza tego elementu (tryb 'field')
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

  // Trwałe (nie tylko na hover) obramowanie pokazujące CAŁY dozwolony obszar
  // klikania w trybie 'field' — bez tego, gdy myszka jest poza scopeEl,
  // podświetlenie po prostu znika bez żadnej wskazówki, co wygląda jak awaria.
  function ensureScopeBox() {
    if (scopeBox) return scopeBox;
    scopeBox = document.createElement('div');
    scopeBox.id = 'ionscrape-scope-box';
    document.documentElement.appendChild(scopeBox);
    return scopeBox;
  }

  function positionScopeBox() {
    if (!scopeEl) return;
    const box = ensureScopeBox();
    const rect = scopeEl.getBoundingClientRect();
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

  function isInScope(el) {
    if (!scopeEl) return true;
    return scopeEl === el || scopeEl.contains(el);
  }

  function isOverlayElement(el) {
    return el && (el.id === 'ionscrape-highlight-box' || el.id === 'ionscrape-scope-box');
  }

  function onMouseMove(e) {
    if (!active) return;
    const el = document.elementFromPoint(e.clientX, e.clientY);
    if (!el || el === lastHovered) return;
    if (isOverlayElement(el)) return;
    if (!isInScope(el)) {
      hideBox();
      lastHovered = null;
      return;
    }
    lastHovered = el;
    positionBox(el);
  }

  function onClick(e) {
    if (!active) return;
    const el = document.elementFromPoint(e.clientX, e.clientY);
    if (!el || isOverlayElement(el)) return;
    if (!isInScope(el)) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    const mode = currentMode;
    const picked = el;
    if (onPickCallback) onPickCallback(picked, mode);
  }

  function onKeyDown(e) {
    if (!active) return;
    if (e.key === 'Escape') {
      global.IonScrape.Overlay.stop();
      if (onPickCallback) onPickCallback(null, currentMode, true);
    }
  }

  function start(mode, options, onPick) {
    active = true;
    currentMode = mode;
    scopeEl = (options && options.scopeEl) || null;
    onPickCallback = onPick;
    document.addEventListener('mousemove', onMouseMove, true);
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKeyDown, true);
    document.body.classList.add('ionscrape-picking');

    if (scopeEl) {
      // Przewiń dozwolony obszar w widok — bez tego użytkownik może nigdy
      // nie zobaczyć żadnego podświetlenia, jeśli element jest poza ekranem.
      scopeEl.scrollIntoView({ block: 'center', behavior: 'auto' });
      positionScopeBox();
      scopeReposition = () => positionScopeBox();
      window.addEventListener('scroll', scopeReposition, true);
      window.addEventListener('resize', scopeReposition, true);
    }
  }

  function stop() {
    active = false;
    currentMode = null;
    scopeEl = null;
    lastHovered = null;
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

  global.IonScrape.Overlay = { start, stop, isActive };
})(window);
