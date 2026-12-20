/*
 * IonScrape — drukowanie / zapis do PDF stron z doładowywaną treścią,
 * pojedynczych elementów i ramek.
 *
 * Chrome drukuje tylko to, co jest w DOM i nie mieści przewijanych pudełek
 * w całości; ten moduł przed wywołaniem window.print():
 *  - „Drukuj całą stronę”: przewija i doładowuje treść (infinite scroll,
 *    lazy-load — te same limity co zrzut), rozwija przewijane kontenery
 *    (overflow: visible, height: auto, max-height: none), ukrywa elementy
 *    fixed i sticky;
 *  - „Drukuj element”: wstrzykuje TYMCZASOWY <style> z @media print, który
 *    ukrywa wszystko poza wskazanym elementem i jego przodkami;
 *  - ramka: panel wysyła polecenie do content scriptu WEWNĄTRZ ramki, więc
 *    window.print() drukuje tylko jej dokument (ramka z innej domeny wymaga
 *    zgody na jej domenę — bez niej panel pokazuje komunikat).
 *
 * Okno drukowania to systemowe okno Chrome („Zapisz jako PDF” wybiera
 * użytkownik). window.print() blokuje stronę do zamknięcia okna — po nim
 * (także po anulowaniu albo błędzie) w finally BEZWZGLĘDNIE przywracamy
 * oryginalne style, atrybuty i pozycję przewinięcia.
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};
  const IS = global.IonScrape;

  const STYLE_ID = 'ionscrape-print-style';
  const ATTR_TARGET = 'data-ionscrape-print-target';
  const ATTR_PATH = 'data-ionscrape-print-path';

  // Uwaga: :not() ze złożonym selektorem — Chrome 88+.
  const ELEMENT_PRINT_CSS = `@media print {
  html, body { height: auto !important; max-height: none !important; overflow: visible !important; }
  body *:not([${ATTR_PATH}]):not([${ATTR_TARGET}]):not([${ATTR_TARGET}] *) { display: none !important; }
  [${ATTR_PATH}] { position: static !important; overflow: visible !important; height: auto !important; max-height: none !important; transform: none !important; }
  [${ATTR_TARGET}] { position: static !important; overflow: visible !important; height: auto !important; max-height: none !important; transform: none !important; }
}`;

  // Wywołanie okna druku. Wydzielone, żeby testy mogły podmienić
  // window.print (jsdom go nie implementuje).
  function callPrint() {
    window.print();
  }

  async function printDocument(opts = {}) {
    const Shot = IS.Shot;
    Shot.finish(); // ewentualna przerwana sesja zrzutu
    const guard = Shot.createStyleGuard();
    const docSc = Shot.documentScroller();
    const main = docSc.canScroll() ? null : Shot.findMainScroller();
    const sc = main ? Shot.elementScroller(main) : docSc;
    const orig = { x: sc.getX(), y: sc.getY(), dx: docSc.getX(), dy: docSc.getY() };
    let preloadReason = null;
    try {
      guard.set(document.documentElement, 'scroll-behavior', 'auto');
      if (opts.preload !== false) {
        const res = await Shot.preloadScroller(sc, opts.limits || {});
        preloadReason = res.reason;
      }
      sc.scrollTo(0, 0);
      // Strony-aplikacje: html/body o wysokości ekranu z własnym przewijaniem.
      for (const el of [document.documentElement, document.body]) {
        if (!el) continue;
        guard.set(el, 'height', 'auto');
        guard.set(el, 'max-height', 'none');
        guard.set(el, 'overflow-x', 'visible');
        guard.set(el, 'overflow-y', 'visible');
      }
      const expanded = Shot.expandScrollable(guard);
      const hidden = Shot.hideFixedAndSticky(guard, null);
      await Shot.nextPaint();
      callPrint();
      return { ok: true, expanded, hidden, preloadReason };
    } finally {
      guard.restore();
      try {
        sc.scrollTo(orig.x, orig.y);
        if (main) docSc.scrollTo(orig.dx, orig.dy);
      } catch {
        /* ignoruj */
      }
    }
  }

  async function printElement(el) {
    const Shot = IS.Shot;
    Shot.finish();
    const guard = Shot.createStyleGuard();
    const marked = [];
    let style = null;
    try {
      el.setAttribute(ATTR_TARGET, '');
      marked.push([el, ATTR_TARGET]);
      for (let p = Shot.parentDeep(el); p && p !== document.documentElement; p = Shot.parentDeep(p)) {
        if (p === document.body) break;
        p.setAttribute(ATTR_PATH, '');
        marked.push([p, ATTR_PATH]);
      }
      style = document.createElement('style');
      style.id = STYLE_ID;
      style.textContent = ELEMENT_PRINT_CSS;
      (document.head || document.documentElement).appendChild(style);
      // Przewijany element drukujemy w całości, nie tylko widoczny fragment.
      const expanded = Shot.expandScrollable(guard, el);
      await Shot.nextPaint();
      callPrint();
      return { ok: true, expanded };
    } finally {
      if (style) style.remove();
      for (const [node, attr] of marked) node.removeAttribute(attr);
      guard.restore();
    }
  }

  // Cel jak przy zrzucie: 'page'/'document' — cały dokument tej ramki,
  // 'picked' — element wskazany w panelu, 'context' — kliknięty prawym.
  async function run(opts = {}) {
    const Shot = IS.Shot;
    const target = opts.target || 'page';
    if (target === 'page' || target === 'document') return printDocument(opts);
    let el = null;
    if (target === 'picked') {
      el = Shot.getPicked();
      if (!el) return { ok: false, error: 'no-picked' };
    } else if (target === 'context') {
      const raw = Shot.getContextTarget();
      if (!raw) return { ok: false, error: 'no-context-target' };
      el = Shot.findScrollableAncestor(raw) || Shot.pickContextBlock(raw);
    }
    if (!el) return { ok: false, error: 'no-target' };
    return printElement(el);
  }

  IS.Print = { run, printDocument, printElement, STYLE_ID, ATTR_TARGET, ATTR_PATH, ELEMENT_PRINT_CSS, _callPrint: callPrint };
})(window);
