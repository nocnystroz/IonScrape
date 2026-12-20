/*
 * IonScrape — strona content scriptu dla zrzutów ekranu i druku.
 *
 * Panel (shared/screenshot.js) steruje zrzutem krokami: PREPARE → (PRELOAD)
 * → SCROLL × N → FINISH. Ten plik:
 *  - wybiera cel: cała strona, przewijany element, element bez przewijania
 *    (wtedy przewijamy dokument i przycinamy kadr), dokument ramki;
 *  - doładowuje treść (infinite scroll / lazy-load) przewijając aż wysokość
 *    przestanie rosnąć — z limitem kroków i wysokości;
 *  - na czas zrzutu ukrywa elementy position: fixed i sticky (inaczej
 *    powtarzałyby się w każdym kadrze) i wyłącza płynne przewijanie;
 *  - ZAWSZE przywraca oryginalne style i pozycję przewinięcia (finish(),
 *    wołane przez panel w finally) — StyleGuard zapamiętuje dokładną
 *    wartość i priorytet każdej zmienionej właściwości inline.
 *
 * Działa tylko tam, gdzie content script w ogóle jest: na domenach (i w
 * ramkach z domen) zatwierdzonych przez użytkownika.
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};
  const IS = global.IonScrape;

  const SCROLLABLE_RE = /(auto|scroll|overlay)/;
  const MIN_BLOCK_W = 200;
  const MIN_BLOCK_H = 120;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // ---------------- Strażnik stylów inline ----------------
  //
  // set() zapamiętuje poprzednią wartość i priorytet (!important) przed
  // nadpisaniem; restore() cofa zmiany w odwrotnej kolejności (więc wielokrotne
  // nadpisanie tej samej właściwości też wraca do stanu wyjściowego), a
  // elementom, które wcześniej w ogóle nie miały atrybutu style, usuwa go.
  function createStyleGuard() {
    const saved = [];
    const hadStyleAttr = new Map();
    return {
      set(el, prop, value) {
        if (!el || !el.style) return;
        if (!hadStyleAttr.has(el)) hadStyleAttr.set(el, el.hasAttribute('style'));
        saved.push({ el, prop, value: el.style.getPropertyValue(prop), priority: el.style.getPropertyPriority(prop) });
        el.style.setProperty(prop, value, 'important');
      },
      restore() {
        for (let i = saved.length - 1; i >= 0; i--) {
          const { el, prop, value, priority } = saved[i];
          try {
            if (value) el.style.setProperty(prop, value, priority);
            else el.style.removeProperty(prop);
          } catch {
            /* element mógł zniknąć z DOM — nic do przywracania */
          }
        }
        for (const [el, had] of hadStyleAttr) {
          if (!had && el.getAttribute && el.getAttribute('style') === '') el.removeAttribute('style');
        }
        saved.length = 0;
        hadStyleAttr.clear();
      },
      get size() {
        return saved.length;
      },
    };
  }

  // ---------------- Drobne narzędzia DOM ----------------

  function parentDeep(el) {
    if (!el) return null;
    if (el.parentElement) return el.parentElement;
    const root = el.getRootNode && el.getRootNode();
    return root && root.host ? root.host : null;
  }

  function containsDeep(ancestor, node) {
    if (IS.Selector && IS.Selector.containsDeep) return IS.Selector.containsDeep(ancestor, node);
    return ancestor.contains(node);
  }

  function allElements(root) {
    if (IS.Selector && IS.Selector.collectElementsDeep) return IS.Selector.collectElementsDeep(root || document.documentElement);
    return [...(root || document).querySelectorAll('*')];
  }

  function viewportSize() {
    const de = document.documentElement;
    return { w: de.clientWidth || window.innerWidth, h: de.clientHeight || window.innerHeight };
  }

  function isRoot(el) {
    return !el || el === document.documentElement || el === document.body;
  }

  function isScrollable(el) {
    if (!el || el.nodeType !== 1 || isRoot(el)) return false;
    const cs = window.getComputedStyle(el);
    const oy = cs.overflowY || cs.overflow || '';
    const ox = cs.overflowX || cs.overflow || '';
    const canY = SCROLLABLE_RE.test(oy) && el.scrollHeight > el.clientHeight + 1;
    const canX = SCROLLABLE_RE.test(ox) && el.scrollWidth > el.clientWidth + 1;
    return canY || canX;
  }

  // Najbliższy przewijany przodek (łącznie z samym elementem), przez granice
  // otwartych shadow rootów; null = przewija się tylko dokument.
  function findScrollableAncestor(el) {
    for (let cur = el; cur && !isRoot(cur); cur = parentDeep(cur)) {
      if (isScrollable(cur)) return cur;
    }
    return null;
  }

  // Kliknięcie prawym trafia zwykle w drobny element (span, link) — do
  // zrzutu/druku bierzemy najbliższy przodek o sensownym rozmiarze.
  function pickContextBlock(el) {
    let cur = el && el.nodeType === 3 ? el.parentElement : el;
    for (; cur && !isRoot(cur); cur = parentDeep(cur)) {
      if (isScrollable(cur)) return cur;
      const r = cur.getBoundingClientRect();
      if (r.width >= MIN_BLOCK_W && r.height >= MIN_BLOCK_H) return cur;
    }
    return cur && !isRoot(cur) ? cur : null;
  }

  // Ukrywa elementy position: fixed / sticky (z wyjątkiem `keep` i jego
  // przodków — gdy cel leży np. w przypiętym modalu, nie może zniknąć).
  function hideFixedAndSticky(guard, keep, root) {
    let hidden = 0;
    for (const el of allElements(root)) {
      if (keep && (el === keep || containsDeep(el, keep))) continue;
      // Nakładki samej wtyczki (podświetlenie listy itp.) też są fixed —
      // znikają z kadru tą samą regułą.
      let pos;
      try {
        pos = window.getComputedStyle(el).position;
      } catch {
        continue;
      }
      if (pos !== 'fixed' && pos !== 'sticky') continue;
      guard.set(el, 'visibility', 'hidden');
      guard.set(el, 'opacity', '0');
      hidden++;
    }
    return hidden;
  }

  // Druk: rozwija przewijane kontenery, żeby wydruk zawierał całą treść,
  // a nie tylko widoczny fragment pudełka z paskiem przewijania.
  function expandScrollable(guard, root) {
    let expanded = 0;
    const list = root && root.nodeType === 1 ? [root, ...allElements(root)] : allElements(document.documentElement);
    for (const el of list) {
      if (!isScrollable(el)) continue;
      // Właściwości szczegółowe, nie skrót `overflow`: przywrócenie pustego
      // skrótu skasowałoby oryginalne overflow-y ustawione przez stronę.
      guard.set(el, 'overflow-x', 'visible');
      guard.set(el, 'overflow-y', 'visible');
      guard.set(el, 'height', 'auto');
      guard.set(el, 'max-height', 'none');
      expanded++;
    }
    return expanded;
  }

  function nextPaint() {
    return new Promise((resolve) => {
      const raf = global.requestAnimationFrame || window.requestAnimationFrame;
      let done = false;
      const fin = () => {
        if (!done) {
          done = true;
          resolve();
        }
      };
      setTimeout(fin, 100); // rAF nie odpala w ukrytych kartach — siatka bezpieczeństwa
      if (raf) raf(() => raf(fin));
    });
  }

  // ---------------- Obiekty „przewijacza” ----------------

  function documentScroller() {
    const se = () => document.scrollingElement || document.documentElement;
    return {
      kind: 'document',
      el: null,
      getX: () => window.scrollX || window.pageXOffset || 0,
      getY: () => window.scrollY || window.pageYOffset || 0,
      scrollTo: (x, y) => window.scrollTo({ left: x, top: y, behavior: 'instant' }),
      width: () => Math.max(se().scrollWidth || 0, viewportSize().w),
      height: () => Math.max(se().scrollHeight || 0, document.body ? document.body.scrollHeight || 0 : 0, viewportSize().h),
      viewW: () => viewportSize().w,
      viewH: () => viewportSize().h,
      canScroll: () => (se().scrollHeight || 0) > viewportSize().h + 1 || (se().scrollWidth || 0) > viewportSize().w + 1,
    };
  }

  function elementScroller(el) {
    return {
      kind: 'element',
      el,
      getX: () => el.scrollLeft,
      getY: () => el.scrollTop,
      scrollTo: (x, y) => {
        el.scrollLeft = x;
        el.scrollTop = y;
      },
      width: () => Math.max(el.scrollWidth, el.clientWidth),
      height: () => Math.max(el.scrollHeight, el.clientHeight),
      viewW: () => el.clientWidth,
      viewH: () => el.clientHeight,
      canScroll: () => true,
    };
  }

  // Strony-aplikacje (SPA) często nie przewijają okna, tylko jeden duży
  // kontener (body/main z overflow:auto i height:100%). Jeśli dokument się
  // nie przewija, szukamy takiego kontenera zajmującego większość ekranu.
  function findMainScroller() {
    const vp = viewportSize();
    let best = null;
    let bestArea = 0;
    const candidates = [document.body, ...allElements(document.body || document.documentElement)];
    for (const el of candidates) {
      if (!el || el.nodeType !== 1) continue;
      const cs = window.getComputedStyle(el);
      const oy = cs.overflowY || cs.overflow || '';
      if (!SCROLLABLE_RE.test(oy) || !(el.scrollHeight > el.clientHeight + 1)) continue;
      const r = el.getBoundingClientRect();
      const area = Math.max(0, Math.min(r.right, vp.w) - Math.max(r.left, 0)) * Math.max(0, Math.min(r.bottom, vp.h) - Math.max(r.top, 0));
      if (area > bestArea) {
        best = el;
        bestArea = area;
      }
    }
    return best && bestArea >= 0.5 * vp.w * vp.h ? best : null;
  }

  // ---------------- Doładowanie (infinite scroll / lazy-load) ----------------
  //
  // Przewija w dół o wysokość viewportu (żeby leniwe obrazki po drodze też
  // się załadowały), a na dole czeka, czy strona dopisze treść. Koniec, gdy
  // wysokość nie rośnie przez kilka kolejnych prób na dole (decyzja:
  // Screenshot.preloadDecision) albo po limicie kroków / wysokości.
  async function preloadScroller(sc, limits, shouldStop = () => false) {
    const decide = IS.Screenshot.preloadDecision;
    const waitFor = IS.Paginator && IS.Paginator.waitForCondition;
    const l = { ...IS.Screenshot.DEFAULTS, ...(limits || {}) };
    let st = { lastHeight: sc.height(), stable: 0, steps: 0 };
    let y = sc.getY();
    for (;;) {
      if (shouldStop()) return { reason: 'stopped', contentH: sc.height(), contentW: sc.width(), steps: st.steps };
      const h0 = sc.height();
      const vh = Math.max(1, sc.viewH());
      y = Math.min(y + vh, Math.max(0, h0 - vh));
      sc.scrollTo(sc.getX(), y);
      st.steps++;
      const atBottom = y >= h0 - vh - 2;
      if (atBottom && waitFor) {
        await waitFor(() => sc.height() > h0, Math.max(l.preloadPauseMs, 50), shouldStop);
        await sleep(Math.min(l.preloadPauseMs, 300));
      } else {
        await sleep(l.preloadPauseMs);
      }
      const height = sc.height();
      const d = decide({ height, lastHeight: st.lastHeight, stable: st.stable, steps: st.steps, atBottom: y >= height - vh - 2 }, l);
      st = { lastHeight: d.lastHeight, stable: d.stable, steps: st.steps };
      if (d.action === 'stop') return { reason: d.reason, contentH: sc.height(), contentW: sc.width(), steps: st.steps };
    }
  }

  // ---------------- Sesja zrzutu ----------------

  // Stan trzymany na `window`, a nie w domknięciu: pliki content scriptu
  // bywają wstrzykiwane ponownie (np. po zmianie ramki w panelu), a wtedy
  // nowa kopia modułu musi widzieć ostatnio kliknięty prawym element i
  // trwającą sesję (żeby ją przywrócić), zamiast zacząć od zera.
  const store = window.__ionscrapeShotState || (window.__ionscrapeShotState = { session: null, picked: null, context: null });

  function setPicked(el) {
    store.picked = el || null;
  }

  function getPicked() {
    return store.picked && store.picked.isConnected ? store.picked : null;
  }

  function setContextTarget(el) {
    store.context = el && el.nodeType === 3 ? el.parentElement : el || null;
  }

  function getContextTarget() {
    return store.context && store.context.isConnected ? store.context : null;
  }

  // Ustala, CO przewijamy i co przycinamy:
  //  { type: 'document' } — cały dokument (strona albo ramka),
  //  { type: 'element', el } — przewijany kontener,
  //  { type: 'clip', el } — element bez własnego przewijania: przewijamy
  //                          dokument i przycinamy kadr do elementu.
  function resolveTarget(spec) {
    const kind = spec && spec.target;
    if (kind === 'page' || kind === 'document') {
      if (!documentScroller().canScroll()) {
        const main = findMainScroller();
        if (main) return { type: 'element', el: main, fullPage: true };
      }
      return { type: 'document' };
    }
    let el = null;
    if (kind === 'picked') el = getPicked();
    if (kind === 'context') {
      const raw = getContextTarget();
      if (!raw) return spec.preferDocument ? { type: 'document' } : { error: 'no-context-target' };
      const scrollable = findScrollableAncestor(raw);
      if (scrollable) return { type: 'element', el: scrollable };
      // W ramce „ten element/ramka” bez przewijanego kontenera = cała ramka.
      if (spec.preferDocument) return { type: 'document' };
      el = pickContextBlock(raw);
    }
    if (!el) return { error: kind === 'picked' ? 'no-picked' : 'no-target' };
    const scrollable = findScrollableAncestor(el);
    if (scrollable) return { type: 'element', el: scrollable };
    return { type: 'clip', el };
  }

  function describe(el) {
    if (!el) return '';
    const id = el.id ? `#${el.id}` : '';
    const cls = el.classList && el.classList.length ? `.${[...el.classList].slice(0, 2).join('.')}` : '';
    return `${el.tagName.toLowerCase()}${id}${cls}`.slice(0, 60);
  }

  function round(r) {
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.w), h: Math.round(r.h) };
  }

  function measure() {
    const sc = store.session.scroller;
    const vp = viewportSize();
    const base = {
      title: document.title || '',
      topInnerWidth: window.innerWidth,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      dpr: window.devicePixelRatio || 1,
      viewport: { x: 0, y: 0, w: vp.w, h: vp.h },
      targetType: store.session.type,
      targetLabel: describe(store.session.el),
    };
    if (store.session.type === 'clip') {
      const r = store.session.el.getBoundingClientRect();
      return {
        ...base,
        canScroll: true,
        preload: false,
        fullClip: false,
        clip: round({ x: r.left + sc.getX(), y: r.top + sc.getY(), w: r.width, h: r.height }),
        view: { x: 0, y: 0, w: vp.w, h: vp.h },
        viewOffset: { x: 0, y: 0 },
        maxScroll: { x: Math.max(0, sc.width() - vp.w), y: Math.max(0, sc.height() - vp.h) },
      };
    }
    if (sc.kind === 'element') {
      const el = sc.el;
      const r = el.getBoundingClientRect();
      const box = { x: r.left + (el.clientLeft || 0), y: r.top + (el.clientTop || 0), w: el.clientWidth || r.width, h: el.clientHeight || r.height };
      const view = IS.Screenshot.intersect(box, { x: 0, y: 0, w: vp.w, h: vp.h });
      return {
        ...base,
        canScroll: true,
        preload: true,
        fullClip: true,
        clip: { x: 0, y: 0, w: Math.round(sc.width()), h: Math.round(sc.height()) },
        view: round(view),
        viewOffset: { x: Math.round(view.x - box.x), y: Math.round(view.y - box.y) },
        maxScroll: { x: Math.max(0, el.scrollWidth - el.clientWidth), y: Math.max(0, el.scrollHeight - el.clientHeight) },
      };
    }
    return {
      ...base,
      canScroll: true,
      preload: true,
      fullClip: true,
      clip: { x: 0, y: 0, w: Math.round(sc.width()), h: Math.round(sc.height()) },
      view: { x: 0, y: 0, w: vp.w, h: vp.h },
      viewOffset: { x: 0, y: 0 },
      maxScroll: { x: Math.max(0, sc.width() - vp.w), y: Math.max(0, sc.height() - vp.h) },
    };
  }

  function prepare(spec) {
    finish(); // poprzednia, przerwana sesja: najpierw przywróć wszystko
    const target = resolveTarget(spec || {});
    if (target.error) return { error: target.error };
    const guard = createStyleGuard();
    const scroller = target.type === 'element' ? elementScroller(target.el) : documentScroller();
    store.session = {
      guard,
      scroller,
      type: target.type,
      el: target.el || null,
      origX: scroller.getX(),
      origY: scroller.getY(),
      docX: window.scrollX || 0,
      docY: window.scrollY || 0,
    };
    try {
      // Płynne przewijanie (scroll-behavior: smooth) rozjechałoby kadry.
      guard.set(document.documentElement, 'scroll-behavior', 'auto');
      if (target.el) guard.set(target.el, 'scroll-behavior', 'auto');
      if (target.type === 'element' && !target.fullPage && target.el.scrollIntoView) {
        const r = target.el.getBoundingClientRect();
        const vp = viewportSize();
        if (r.top < 0 || r.left < 0 || r.bottom > vp.h || r.right > vp.w) target.el.scrollIntoView({ block: 'start', inline: 'nearest' });
      }
      const hidden = spec && spec.hideFixed === false ? 0 : hideFixedAndSticky(guard, target.el || null);
      return { ...measure(), hidden };
    } catch (err) {
      finish();
      return { error: String((err && err.message) || err) };
    }
  }

  async function preload(limits, shouldStop) {
    if (!store.session) return { error: 'no-session' };
    const sc = store.session.scroller;
    const res = await preloadScroller(sc, limits, shouldStop);
    sc.scrollTo(0, 0);
    return { ...res, contentW: Math.round(sc.width()), contentH: Math.round(sc.height()) };
  }

  async function scrollTo(x, y, settleMs) {
    if (!store.session) return { error: 'no-session' };
    const sc = store.session.scroller;
    sc.scrollTo(Math.max(0, Math.round(x)), Math.max(0, Math.round(y)));
    await nextPaint();
    await sleep(settleMs === undefined ? IS.Screenshot.DEFAULTS.settleMs : settleMs);
    return { x: Math.round(sc.getX()), y: Math.round(sc.getY()) };
  }

  // Idempotentne: można wołać wielokrotnie (panel woła w finally).
  function finish() {
    if (!store.session) return { ok: true, restored: false };
    const s = store.session;
    store.session = null;
    try {
      s.guard.restore();
    } finally {
      try {
        s.scroller.scrollTo(s.origX, s.origY);
        if (s.scroller.kind === 'element') window.scrollTo({ left: s.docX, top: s.docY, behavior: 'instant' });
      } catch {
        /* ignoruj */
      }
    }
    return { ok: true, restored: true };
  }

  function hasSession() {
    return !!store.session;
  }

  // ---------------- Lokalizacja ramki (strona główna) ----------------
  //
  // Panel potrzebuje prostokąta <iframe> w viewporcie karty, żeby przyciąć
  // kadr. Ramka z content scriptem „przedstawia się” przez
  // parent.postMessage z jednorazowym tokenem — porównanie event.source z
  // iframe.contentWindow działa także dla ramek cross-origin. Ramka BEZ
  // content scriptu (brak zgody na jej domenę) jest szukana po adresie.

  function allFrameElements() {
    if (IS.Selector && IS.Selector.querySelectorAllDeep) {
      try {
        return IS.Selector.querySelectorAllDeep('iframe', document).concat([...document.querySelectorAll('frame')]);
      } catch {
        /* spadamy do zwykłego querySelectorAll */
      }
    }
    return [...document.querySelectorAll('iframe, frame')];
  }

  function frameKey(url) {
    try {
      const u = new URL(url, window.location.href);
      return `${u.origin}${u.pathname}`;
    } catch {
      return String(url || '');
    }
  }

  function findFrameByUrl(url) {
    const frames = allFrameElements();
    if (!url) return frames.length === 1 ? frames[0] : null;
    const exact = frames.filter((f) => f.src === url);
    if (exact.length) return exact[0];
    const byKey = frames.filter((f) => f.src && frameKey(f.src) === frameKey(url));
    if (byKey.length) return byKey[0];
    return frames.length === 1 ? frames[0] : null;
  }

  function waitForFrameToken(token, timeoutMs) {
    return new Promise((resolve) => {
      let done = false;
      const finishWith = (el) => {
        if (done) return;
        done = true;
        window.removeEventListener('message', onMessage, true);
        clearTimeout(timer);
        resolve(el);
      };
      const onMessage = (e) => {
        if (!e.data || e.data.__ionscrapeFrameToken !== token) return;
        finishWith(allFrameElements().find((f) => f.contentWindow === e.source) || null);
      };
      window.addEventListener('message', onMessage, true);
      const timer = setTimeout(() => finishWith(null), timeoutMs || 1500);
    });
  }

  function frameContentBox(iframe) {
    const r = iframe.getBoundingClientRect();
    const cs = window.getComputedStyle(iframe);
    const pl = parseFloat(cs.paddingLeft) || 0;
    const pt = parseFloat(cs.paddingTop) || 0;
    const pr = parseFloat(cs.paddingRight) || 0;
    const pb = parseFloat(cs.paddingBottom) || 0;
    const cw = iframe.clientWidth || r.width;
    const ch = iframe.clientHeight || r.height;
    return round({ x: r.left + (iframe.clientLeft || 0) + pl, y: r.top + (iframe.clientTop || 0) + pt, w: cw - pl - pr, h: ch - pt - pb });
  }

  async function locateFrame(opts = {}) {
    let iframe = null;
    if (opts.token) iframe = await waitForFrameToken(opts.token, opts.timeoutMs);
    if (!iframe) iframe = findFrameByUrl(opts.url);
    if (!iframe) return { found: false };
    if (opts.hideFixed) {
      // Sesja w RAMCE GŁÓWNEJ tylko po to, żeby ukryć jej fixed/sticky
      // (np. baner cookies nachodzący na ramkę), a potem przywrócić je
      // razem z pozycją przewinięcia sprzed scrollIntoView poniżej.
      finish();
      const guard = createStyleGuard();
      const sc = documentScroller();
      store.session = { guard, scroller: sc, type: 'frame-host', el: iframe, origX: sc.getX(), origY: sc.getY(), docX: sc.getX(), docY: sc.getY() };
      guard.set(document.documentElement, 'scroll-behavior', 'auto');
      hideFixedAndSticky(guard, iframe);
    }
    const vp = viewportSize();
    const r = iframe.getBoundingClientRect();
    if ((r.top < 0 || r.bottom > vp.h || r.left < 0 || r.right > vp.w) && iframe.scrollIntoView) {
      iframe.scrollIntoView({ block: r.height > vp.h ? 'start' : 'nearest', inline: 'nearest' });
      await nextPaint();
    }
    return {
      found: true,
      box: frameContentBox(iframe),
      viewport: { x: 0, y: 0, w: vp.w, h: vp.h },
      innerWidth: window.innerWidth,
      title: document.title || '',
      src: iframe.src || '',
    };
  }

  function announceFrame(token) {
    try {
      if (window.parent && window.parent !== window) window.parent.postMessage({ __ionscrapeFrameToken: token }, '*');
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  }

  IS.Shot = {
    createStyleGuard,
    isScrollable,
    findScrollableAncestor,
    pickContextBlock,
    hideFixedAndSticky,
    expandScrollable,
    documentScroller,
    elementScroller,
    findMainScroller,
    preloadScroller,
    resolveTarget,
    setPicked,
    getPicked,
    setContextTarget,
    getContextTarget,
    prepare,
    preload,
    scrollTo,
    finish,
    hasSession,
    locateFrame,
    findFrameByUrl,
    announceFrame,
    nextPaint,
    parentDeep,
  };
})(window);
