/*
 * IonScrape — „Warstwa nad stroną” w content scripcie (v0.1.43):
 *  (A) znaczniki adnotacji (tagi/kolor, ocena, ikona notatki) przy linkach
 *      i elementach pasujących do adnotacji + plakietka domeny/strony,
 *      z podglądem po najechaniu,
 *  (B) reguły ukrywania niechcianych elementów na żywo (ukryj /
 *      przyciemnij / zwiń z „pokaż”), z licznikiem,
 *  (C) wskazanie elementu/linku do oznaczenia albo ukrycia (istniejący
 *      tryb wyboru elementu — content/overlay.js).
 *
 * Zasady:
 *  - działa TYLKO tam, gdzie istnieje content script, czyli na domenach
 *    (i w ramkach z domen) z jawną zgodą użytkownika — wstrzykuje go
 *    background.js (proaktywny wstrzyk po zgodzie) albo panel,
 *  - dane (adnotacje, tagi, reguły, ustawienia) wyłącznie CZYTA z
 *    chrome.storage.local — nigdy ich nie zapisuje ani nie wysyła,
 *  - znaczniki żyją w ZAMKNIĘTYM shadow DOM jednego elementu-hosta
 *    (position:fixed, zero rozmiaru, poza <body>): style strony ich nie
 *    psują, układ strony się nie zmienia, skrypty strony nie odczytają
 *    notatek przez element.shadowRoot; nie rejestrujemy żadnych
 *    nasłuchów przechwytujących zdarzenia strony,
 *  - ukrywanie: proste selektory CSS (ukryj/przyciemnij) przez
 *    wstrzyknięty arkusz stylów (działa też na elementach doładowanych
 *    później, bez obserwatora); pozostałe reguły (XPath, shadow DOM,
 *    „zwiń”, reguły treściowe i „po tagu”) przez oznaczenie elementu
 *    atrybutem + styl inline, z zapamiętaniem oryginalnego atrybutu
 *    style — wyłączenie przywraca stronę W PEŁNI,
 *  - MutationObserver tylko gdy potrzebny, z debounce i limitem przebiegów
 *    na minutę (po przekroczeniu — przerwa), obserwuje wyłącznie childList
 *    (nasze zmiany to atrybuty i węzły poza <body> → brak pętli),
 *  - elementy ukryte regułą NIE są pomijane przy zbieraniu danych, chyba
 *    że przepis ma `layer.skipHidden` (isHiddenByRule w extractor.js),
 *  - klawiatura (v0.1.46): znaczniki i plakietka mają tabindex=0 (kolejność
 *    dokumentu), Enter/Spacja otwiera okienko (dialog nie-modalny z
 *    przyciskiem ×), Esc zamyka i zwraca fokus; obsługa tylko gdy fokus jest
 *    w naszym hoście — globalnych skrótów nie ma (patrz ROADMAP). Edycja
 *    notatki zostaje w panelu: content script niczego nie zapisuje.
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};
  // Ponowne wstrzyknięcie na tę samą stronę (np. po kolejnym „complete”):
  // zachowujemy istniejący stan i obserwatory.
  if (global.IonScrape.PageLayer) return;

  const HOST_ID = 'ionscrape-layer-host';
  const TIP_ID = 'ionscrape-layer-tip';
  const CHIP_TARGET = '__chip';
  const STYLE_ID = 'ionscrape-hide-style';
  const ATTR = 'data-ionscrape-hidden';
  const LIMITS = {
    maxBadges: 300,
    maxLinks: 5000,
    maxItemsPerRule: 2000,
    maxMarked: 5000,
    maxReveal: 100,
    debounceMs: 250,
    maxRunsPerWindow: 60,
    windowMs: 60000,
    cooldownMs: 30000,
    maxShadowRoots: 50,
    textInput: 5000,
    viewportMargin: 200,
    maxLocators: 20,
  };
  const MODE_PROPS = {
    hide: [['display', 'none']],
    dim: [
      ['opacity', '0.25'],
      ['filter', 'grayscale(1)'],
    ],
    collapse: [
      ['max-height', '1.8em'],
      ['overflow', 'hidden'],
      ['opacity', '0.45'],
    ],
  };

  const A = () => global.IonScrape.Annotations;
  const Sel = () => global.IonScrape.Selector;

  // Napisy UI z shared/strings.js (chrome.i18n + mapa PL) — bez własnych fallbacków.
  const L = (k, ...a) => (global.IonScrape.t ? global.IonScrape.t(k, ...a) : k);

  const st = {
    started: false,
    loaded: false,
    readyPromise: null,
    data: null,
    overlayOn: false,
    hideOn: false,
    rules: [],
    ruleErrors: {},
    host: null,
    root: null,
    layer: null,
    tip: null,
    chip: null,
    opener: null, // znacznik, który otworzył okienko (powrót fokusu po Esc)
    openFor: null, // element strony (albo plakietka) z otwartym okienkiem
    targets: [], // [{ el, anns }]
    reveals: [], // elementy zwinięte (przycisk „pokaż”)
    pageAnns: [],
    marked: new Map(), // el -> { orig, mode, ruleId }
    revealed: new WeakSet(),
    revealAll: false,
    sheetRules: [],
    counts: { total: 0, byRule: {} },
    observer: null,
    observedRoots: new WeakSet(),
    shadowObserved: 0,
    timer: null,
    runs: [],
    throttledUntil: 0,
    throttled: false,
    applyCount: 0,
    frame: null,
    listening: false,
    lastHref: '',
    collectSkip: false,
  };

  // ---------------------------------------------------------------------------
  // Dane (tylko odczyt)
  // ---------------------------------------------------------------------------

  function hasStorage() {
    return typeof chrome !== 'undefined' && chrome && chrome.storage && chrome.storage.local && typeof chrome.storage.local.get === 'function';
  }

  function readStorage() {
    if (!hasStorage()) return Promise.resolve({});
    const K = A().KEYS;
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get([K.ANNOTATIONS, K.TAGS, K.HIDE_RULES, K.SETTINGS], (res) => resolve(res || {}));
      } catch {
        resolve({});
      }
    });
  }

  async function reload() {
    const res = await readStorage();
    st.data = A().fromStorage(res);
    st.loaded = true;
    apply();
    return status();
  }

  // ---------------------------------------------------------------------------
  // Narzędzia DOM
  // ---------------------------------------------------------------------------

  function normText(s) {
    return String(s || '').replace(/\s+/g, ' ').trim();
  }

  function isOwn(el) {
    return !!el && (el === st.host || (el.id && (el.id === HOST_ID || el.id === STYLE_ID)));
  }

  function resolveAll(selector, type, root = document) {
    if (!selector) return [];
    if (type === 'xpath') {
      try {
        const r = document.evaluate(selector, root, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
        const out = [];
        for (let i = 0; i < r.snapshotLength && i < LIMITS.maxItemsPerRule; i++) {
          const n = r.snapshotItem(i);
          if (n && n.nodeType === 1) out.push(n);
        }
        return out;
      } catch {
        return [];
      }
    }
    try {
      return Sel().querySelectorAllDeep(selector, root).slice(0, LIMITS.maxItemsPerRule);
    } catch {
      return [];
    }
  }

  // Linki na stronie (także w otwartych shadow rootach), z limitem.
  function collectLinks() {
    const out = [];
    const body = document.body || document.documentElement;
    if (!body) return out;
    for (const el of Sel().collectElementsDeep(body, 40000)) {
      if (el.shadowRoot) observeRoot(el.shadowRoot);
      if ((el.tagName === 'A' || el.tagName === 'AREA') && el.hasAttribute('href')) {
        out.push(el);
        if (out.length >= LIMITS.maxLinks) break;
      }
    }
    return out;
  }

  function closestLink(el) {
    for (let n = el, i = 0; n && i < 30; n = Sel().composedParent(n), i++) {
      if (n.nodeType === 1 && (n.tagName === 'A' || n.tagName === 'AREA') && n.hasAttribute('href')) return n;
    }
    return null;
  }

  function linksIn(el) {
    const out = [];
    const self = closestLink(el);
    if (self) out.push(self);
    if (el.querySelectorAll) for (const a of el.querySelectorAll('a[href], area[href]')) if (out.length < 50) out.push(a);
    return out;
  }

  // ---------------------------------------------------------------------------
  // Host nakładki (zamknięty shadow DOM)
  // ---------------------------------------------------------------------------

  // v0.1.46 (klawiatura): widoczny pierścień fokusu — podwójny (niebieski +
  // biały), czytelny na jasnych i ciemnych stronach; okienko z przyciskiem ×.
  const SHADOW_CSS = `
    :host { all: initial; }
    .layer { position: fixed; top: 0; left: 0; width: 0; height: 0; }
    .b { position: fixed; display: none; align-items: center; gap: 3px; max-width: 220px; padding: 0 5px;
         font: 600 11px/16px system-ui, -apple-system, "Segoe UI", sans-serif; color: #111827; background: #fff;
         border: 1px solid rgba(17, 24, 39, 0.25); border-radius: 9px; box-shadow: 0 1px 3px rgba(0, 0, 0, 0.25);
         pointer-events: auto; cursor: default; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .dot { width: 8px; height: 8px; border-radius: 50%; flex: none; }
    .tip { position: fixed; display: none; max-width: 320px; padding: 6px 8px; background: #111827; color: #f9fafb;
           font: 12px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; border-radius: 6px;
           box-shadow: 0 4px 12px rgba(0, 0, 0, 0.35); pointer-events: none; white-space: pre-wrap; }
    .tip .t { display: inline-block; margin: 0 4px 2px 0; padding: 0 5px; border-radius: 8px; color: #fff; font-weight: 600; }
    .chip { position: fixed; left: 8px; bottom: 8px; display: none; align-items: center; gap: 4px; max-width: 60vw; padding: 2px 8px;
            font: 600 12px/18px system-ui, -apple-system, "Segoe UI", sans-serif; color: #111827; background: #fff;
            border: 1px solid rgba(17, 24, 39, 0.25); border-radius: 10px; box-shadow: 0 2px 6px rgba(0, 0, 0, 0.25);
            pointer-events: auto; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .rv { position: fixed; display: none; padding: 0 6px; font: 600 11px/16px system-ui, sans-serif; color: #fff;
          background: #7c3aed; border: 0; border-radius: 4px; pointer-events: auto; cursor: pointer; }
    .b, .chip { cursor: pointer; }
    .b:focus, .chip:focus, .rv:focus, .tip:focus, .tip .x:focus { outline: none; }
    .b:focus-visible, .chip:focus-visible, .rv:focus-visible, .tip .x:focus-visible {
      outline: 2px solid #2563eb; outline-offset: 2px; box-shadow: 0 0 0 4px #fff; }
    .tip:focus-visible { outline: 2px solid #93c5fd; outline-offset: 1px; }
    .tip.open { pointer-events: auto; padding-right: 26px; }
    .tip .x { display: none; position: absolute; top: 3px; right: 3px; width: 20px; height: 20px; padding: 0;
              font: 700 14px/18px system-ui, sans-serif; color: #f9fafb; background: transparent;
              border: 1px solid rgba(249, 250, 251, 0.5); border-radius: 4px; cursor: pointer; }
    .tip.open .x { display: block; }
    .tip .hint { margin-top: 4px; opacity: 0.75; font-size: 11px; }
  `;

  function ensureHost() {
    if (st.host && st.host.isConnected) return;
    const host = document.createElement('div');
    host.id = HOST_ID;
    host.setAttribute('style', 'all: initial; position: fixed; top: 0; left: 0; width: 0; height: 0; margin: 0; padding: 0; border: 0; z-index: 2147483645; pointer-events: none;');
    const root = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = SHADOW_CSS;
    const layer = document.createElement('div');
    layer.className = 'layer';
    const chip = document.createElement('div');
    chip.className = 'chip';
    // Klawiatura (v0.1.46): plakietka domeny/strony jako pierwsza w kolejności
    // Tab (przed znacznikami elementów), okienko = dialog nie-modalny.
    chip.tabIndex = 0;
    chip.setAttribute('role', 'button');
    chip.setAttribute('aria-haspopup', 'dialog');
    chip.setAttribute('aria-expanded', 'false');
    chip.setAttribute('aria-controls', TIP_ID);
    const tip = document.createElement('div');
    tip.className = 'tip';
    tip.id = TIP_ID;
    tip.tabIndex = -1;
    tip.setAttribute('role', 'dialog');
    tip.setAttribute('aria-modal', 'false');
    tip.setAttribute('aria-label', L('lyTipDialog'));
    tip.addEventListener('keydown', onTipKey);
    root.append(style, chip, layer, tip);
    // Poza <body>: obserwator mutacji <body> nie widzi naszego hosta.
    document.documentElement.appendChild(host);
    st.host = host;
    st.root = root;
    st.layer = layer;
    st.tip = tip;
    st.chip = chip;
    const chipAnns = () => st.pageAnns.filter((a) => a.scope === 'domain' || a.scope === 'page');
    chip.__ionTarget = CHIP_TARGET;
    bindOpener(chip, chipAnns);
  }

  function removeHost() {
    if (st.host) st.host.remove();
    st.host = st.root = st.layer = st.tip = st.chip = null;
    st.openFor = null;
    st.opener = null;
  }

  // ---------------------------------------------------------------------------
  // Klawiatura i okienko podglądu (v0.1.46). Nasłuchy WYŁĄCZNIE na naszych
  // węzłach w zamkniętym shadow DOM — klawisze strony nie są przechwytywane;
  // obsłużone klawisze (Enter/Spacja/Esc) nie wypływają do strony.
  // ---------------------------------------------------------------------------

  function isOpen() {
    return !!(st.tip && st.tip.classList.contains('open'));
  }

  function setExpanded(node, on) {
    if (node && node.setAttribute) node.setAttribute('aria-expanded', on ? 'true' : 'false');
  }

  function openTip(opener, anns, { focus = true } = {}) {
    if (!st.tip || !anns || !anns.length) return;
    if (st.opener && st.opener !== opener) setExpanded(st.opener, false);
    showTip(opener, anns);
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'x';
    close.textContent = '×';
    close.setAttribute('aria-label', L('lyTipClose'));
    close.addEventListener('click', (e) => {
      e.stopPropagation();
      e.preventDefault();
      closeTip({ returnFocus: true });
    });
    const hint = document.createElement('div');
    hint.className = 'hint';
    hint.textContent = L('lyTipEditHint');
    st.tip.append(hint);
    st.tip.insertBefore(close, st.tip.firstChild);
    st.tip.classList.add('open');
    st.opener = opener;
    st.openFor = opener.__ionTarget || null;
    setExpanded(opener, true);
    if (focus) st.tip.focus();
  }

  function closeTip({ returnFocus = false } = {}) {
    const opener = st.opener;
    if (st.tip) {
      st.tip.classList.remove('open');
      hideTip();
    }
    setExpanded(opener, false);
    st.opener = null;
    st.openFor = null;
    if (returnFocus && opener && opener.isConnected && typeof opener.focus === 'function') opener.focus();
  }

  function stop(e) {
    e.preventDefault();
    e.stopPropagation();
  }

  function onTipKey(e) {
    if (e.key === 'Escape' || e.key === 'Esc') {
      stop(e);
      closeTip({ returnFocus: true });
    }
  }

  // Znacznik/plakietka: Enter/Spacja/klik otwiera (albo zamyka) okienko,
  // Esc zamyka i zostawia fokus na znaczniku; najechanie = sam podgląd.
  function bindOpener(node, getAnns) {
    node.addEventListener('mouseenter', () => {
      if (!isOpen()) showTip(node, getAnns());
    });
    node.addEventListener('mouseleave', () => {
      if (!isOpen()) hideTip();
    });
    const toggle = () => {
      if (isOpen() && st.opener === node) closeTip({ returnFocus: true });
      else openTip(node, getAnns());
    };
    node.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
        stop(e);
        toggle();
      } else if ((e.key === 'Escape' || e.key === 'Esc') && isOpen()) {
        stop(e);
        closeTip({ returnFocus: true });
      }
    });
    // Kliknięcie w NASZ znacznik nie trafia do strony.
    node.addEventListener('click', (e) => {
      stop(e);
      toggle();
    });
  }

  // Opis dla czytnika ekranu: zakres, tagi, ocena i początek notatki.
  function annAria(anns) {
    const tags = [];
    for (const a of anns) for (const t of a.tags) if (!tags.includes(t)) tags.push(t);
    const rating = anns.map((a) => a.rating).find((r) => r > 0);
    const note = anns.map((a) => normText(a.note)).find(Boolean);
    const scopes = anns.map((a) => scopeLabel(a.scope)).filter((x, i, arr) => arr.indexOf(x) === i);
    const parts = [tags.length ? L('lyAriaTags', tags.join(', ')) : L('lyAriaNoTags')];
    if (rating) parts.push(L('lyAriaRating', rating));
    if (note) parts.push(L('lyAriaNote', note.slice(0, 160)));
    return L('lyAriaBadge', scopes.join('/'), parts.join('; '));
  }

  function tagColor(name) {
    return A().tagColor(st.data ? st.data.tags : [], name);
  }

  function annColor(anns) {
    for (const a of anns) if (a.color) return a.color;
    for (const a of anns) if (a.tags.length) return tagColor(a.tags[0]);
    return A().DEFAULT_COLOR;
  }

  function badgeLabel(anns) {
    const tags = [];
    for (const a of anns) for (const t of a.tags) if (!tags.includes(t)) tags.push(t);
    const rating = anns.map((a) => a.rating).find((r) => r > 0);
    const hasNote = anns.some((a) => a.note && a.note.trim());
    let s = tags.slice(0, 2).join(', ');
    if (tags.length > 2) s += ` +${tags.length - 2}`;
    if (rating) s += `${s ? ' ' : ''}★${rating}`;
    if (hasNote) s += `${s ? ' ' : ''}📝`;
    return s || '🏷';
  }

  function scopeLabel(scope) {
    return { domain: L('lyScopeDomain'), page: L('lyScopePage'), entity: L('lyScopeEntity'), element: L('lyScopeElement') }[scope] || scope;
  }

  // Treść podglądu — WYŁĄCZNIE textContent (dane użytkownika nigdy jako HTML).
  function showTip(anchor, anns) {
    if (!st.tip || !anns || !anns.length) return;
    const tip = st.tip;
    tip.textContent = '';
    for (const a of anns) {
      const head = document.createElement('div');
      for (const t of a.tags) {
        const s = document.createElement('span');
        s.className = 't';
        s.style.background = tagColor(t);
        s.textContent = t;
        head.appendChild(s);
      }
      const meta = document.createElement('div');
      meta.textContent = `${scopeLabel(a.scope)}${a.rating ? ` · ${'★'.repeat(a.rating)}${'☆'.repeat(5 - a.rating)}` : ''}`;
      tip.append(head, meta);
      if (a.note) {
        const n = document.createElement('div');
        n.textContent = a.note.slice(0, 600);
        tip.appendChild(n);
      }
    }
    const r = anchor.getBoundingClientRect();
    tip.style.display = 'block';
    tip.style.left = `${Math.max(4, Math.min(r.left, (window.innerWidth || 800) - 330))}px`;
    tip.style.top = `${Math.max(4, r.bottom + 4)}px`;
  }

  function hideTip() {
    if (st.tip) st.tip.style.display = 'none';
  }

  function makeBadge(anns, target) {
    const b = document.createElement('div');
    b.className = 'b';
    // Klawiatura (v0.1.46): fokus przez Tab (kolejność dokumentu), opis dla czytnika.
    b.tabIndex = 0;
    b.setAttribute('role', 'button');
    b.setAttribute('aria-haspopup', 'dialog');
    b.setAttribute('aria-expanded', 'false');
    b.setAttribute('aria-controls', TIP_ID);
    b.setAttribute('aria-label', annAria(anns));
    b.__ionTarget = target || null;
    const dot = document.createElement('span');
    dot.className = 'dot';
    dot.setAttribute('aria-hidden', 'true');
    dot.style.background = annColor(anns);
    const txt = document.createElement('span');
    txt.setAttribute('aria-hidden', 'true');
    txt.textContent = badgeLabel(anns);
    b.append(dot, txt);
    bindOpener(b, () => anns);
    return b;
  }

  function makeReveal(el) {
    const btn = document.createElement('button');
    btn.className = 'rv';
    btn.type = 'button';
    btn.__ionTarget = el;
    btn.setAttribute('aria-label', L('lyRevealAria'));
    btn.textContent = L('lyReveal');
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      e.preventDefault();
      revealOne(el);
    });
    return btn;
  }

  // ---------------------------------------------------------------------------
  // Dopasowanie adnotacji na stronie
  // ---------------------------------------------------------------------------

  function anchorOk(el, anchor) {
    if (!anchor) return true;
    return normText(el.textContent).toLowerCase().includes(String(anchor).toLowerCase());
  }

  function findTargets() {
    const d = st.data;
    const opts = d.opts;
    const index = A().buildIndex(d.annotations);
    const byEl = new Map();
    const add = (el, a) => {
      if (!el || isOwn(el)) return;
      const list = byEl.get(el) || [];
      if (!list.includes(a)) list.push(a);
      byEl.set(el, list);
    };
    // 1) Linki → encje/strony po znormalizowanym adresie.
    const urlAnns = d.annotations.some((a) => a.key.startsWith('u:') || a.key.startsWith('p:'));
    if (urlAnns) {
      for (const link of collectLinks()) {
        for (const k of A().linkKeys(link.href, opts)) {
          const a = index.get(k);
          if (a) add(link, a);
        }
      }
    }
    // 2) Encje „po wartości pola klucza” z lokalizatorem (ta sama domena).
    const here = A().normalizeHost(location.hostname, opts);
    const locs = new Map();
    for (const a of d.annotations) {
      if (a.scope !== 'entity' || !a.target.locator || A().normalizeHost(a.target.host, opts) !== here) continue;
      const l = a.target.locator;
      const sig = JSON.stringify(l);
      if (!locs.has(sig) && locs.size < LIMITS.maxLocators) locs.set(sig, l);
    }
    for (const l of locs.values()) {
      for (const item of resolveAll(l.itemSelector, l.itemSelectorType)) {
        let fel = item;
        if (l.selector && l.selector !== ':scope') fel = resolveAll(l.selector, l.selectorType, item)[0] || null;
        if (!fel) continue;
        const v = Sel().extractValue(fel, l.attribute || 'text');
        const a = index.get(A().valueKey(location.hostname, v, opts));
        if (a) add(item, a);
      }
    }
    // 3) Elementy (selektor + kotwica) tej strony — rozwiązanie awaryjne.
    for (const a of st.pageAnns) {
      if (a.scope !== 'element') continue;
      const cands = resolveAll(a.target.selector, a.target.selectorType);
      const el = cands.find((c) => anchorOk(c, a.target.anchor));
      if (el) add(el, a);
    }
    const out = [];
    for (const [el, anns] of byEl) {
      out.push({ el, anns });
      if (out.length >= LIMITS.maxBadges) break;
    }
    // Kolejność dokumentu = kolejność Tab po znacznikach (v0.1.46).
    return out.sort((x, y) => docOrder(x.el, y.el));
  }

  function docOrder(a, b) {
    if (a === b || !a.compareDocumentPosition) return 0;
    const pos = a.compareDocumentPosition(b);
    if (pos & 1) return 0; // różne drzewa (shadow DOM) — bez zmiany kolejności
    return pos & 4 ? -1 : pos & 2 ? 1 : 0;
  }

  // ---------------------------------------------------------------------------
  // Pozycjonowanie (tanie — przy przewijaniu, przez requestAnimationFrame)
  // ---------------------------------------------------------------------------

  function hasLayout() {
    try {
      return document.documentElement.getBoundingClientRect().width > 0;
    } catch {
      return false;
    }
  }

  function placeAt(node, el, dx, dy) {
    if (!el.isConnected) {
      node.style.display = 'none';
      return;
    }
    const r = el.getBoundingClientRect();
    const vh = window.innerHeight || 800;
    const vw = window.innerWidth || 1200;
    const layout = hasLayout();
    const offscreen = r.bottom < -LIMITS.viewportMargin || r.top > vh + LIMITS.viewportMargin || r.right < -LIMITS.viewportMargin || r.left > vw + LIMITS.viewportMargin;
    if ((layout && !r.width && !r.height) || offscreen) {
      node.style.display = 'none';
      return;
    }
    node.style.display = node.className === 'rv' ? 'block' : 'flex';
    node.style.left = `${Math.max(0, Math.min(vw - 40, (dx === 'right' ? r.right : r.left) + 2))}px`;
    node.style.top = `${Math.max(0, r.top + dy)}px`;
  }

  function positionAll() {
    if (!st.layer) return;
    const nodes = st.layer.children;
    let i = 0;
    for (const t of st.targets) placeAt(nodes[i++], t.el, 'right', -8);
    for (const el of st.reveals) placeAt(nodes[i++], el, 'left', 0);
  }

  function schedulePosition() {
    if (st.frame) return;
    const raf = global.requestAnimationFrame || ((cb) => setTimeout(cb, 16));
    st.frame = raf(() => {
      st.frame = null;
      positionAll();
    });
  }

  function listen(on) {
    if (on === st.listening) return;
    st.listening = on;
    const fn = on ? 'addEventListener' : 'removeEventListener';
    // Pasywne nasłuchy przewijania/zmiany rozmiaru — niczego nie blokują.
    window[fn]('scroll', schedulePosition, { capture: true, passive: true });
    window[fn]('resize', schedulePosition, { capture: true, passive: true });
  }

  function renderOverlay() {
    st.targets = findTargets();
    st.reveals = [...st.marked.entries()].filter(([el, rec]) => rec.mode === 'collapse' && el.isConnected).map(([el]) => el).slice(0, LIMITS.maxReveal);
    const chipAnns = st.pageAnns.filter((a) => a.scope === 'domain' || a.scope === 'page');
    if (!st.overlayOn && !st.reveals.length) {
      removeHost();
      return;
    }
    ensureHost();
    // Przebudowa znaczników (np. po zmianie DOM strony) nie gubi fokusu ani
    // otwartego okienka — odtwarzamy je dla tego samego elementu strony.
    const active = st.root.activeElement;
    const focusTarget = active ? (active === st.tip ? 'tip' : active.__ionTarget || null) : null;
    const openFor = isOpen() ? st.openFor : null;
    if (isOpen() && st.opener && st.opener !== st.chip) closeTip();
    st.layer.textContent = '';
    if (st.overlayOn) for (const t of st.targets) st.layer.appendChild(makeBadge(t.anns, t.el));
    for (const el of st.reveals) st.layer.appendChild(makeReveal(el));
    if (st.overlayOn && chipAnns.length) {
      st.chip.setAttribute('aria-label', annAria(chipAnns));
      st.chip.textContent = '';
      const dot = document.createElement('span');
      dot.className = 'dot';
      dot.style.background = annColor(chipAnns);
      const txt = document.createElement('span');
      txt.textContent = `${chipAnns.map((a) => scopeLabel(a.scope)).filter((x, i, arr) => arr.indexOf(x) === i).join('/')}: ${badgeLabel(chipAnns)}`;
      dot.setAttribute('aria-hidden', 'true');
      txt.setAttribute('aria-hidden', 'true');
      st.chip.append(dot, txt);
      st.chip.style.display = 'flex';
    } else st.chip.style.display = 'none';
    if (!st.overlayOn) st.targets = [];
    positionAll();
    const find = (target) => (target === CHIP_TARGET ? st.chip : [...st.layer.children].find((n) => n.__ionTarget === target) || null);
    if (openFor) {
      const opener = find(openFor);
      if (opener && opener.style.display !== 'none') {
        if (!(st.opener === opener && isOpen())) openTip(opener, opener === st.chip ? chipAnns : (st.targets.find((t) => t.el === openFor) || {}).anns, { focus: false });
        if (focusTarget === 'tip') st.tip.focus();
      } else closeTip();
    }
    if (focusTarget && focusTarget !== 'tip') {
      const node = find(focusTarget);
      if (node && typeof node.focus === 'function') node.focus();
    }
  }

  // ---------------------------------------------------------------------------
  // Reguły ukrywania
  // ---------------------------------------------------------------------------

  function isSheetRule(r) {
    if (r.kind !== 'selector' || r.selectorType !== 'css' || r.mode === 'collapse') return false;
    if (!A().isSheetSafeSelector(r.selector) || Sel().isDeep(r.selector)) return false;
    try {
      document.querySelector(r.selector);
      return true;
    } catch {
      return false;
    }
  }

  function textTester(rule) {
    if (rule.isRegex) {
      const c = A().checkRegex(rule.text);
      if (!c.ok) {
        st.ruleErrors[rule.id] = c.error;
        return () => false;
      }
      const re = new RegExp(rule.text, rule.ignoreCase ? 'i' : '');
      return (s) => re.test(s.slice(0, 2000));
    }
    const needle = rule.ignoreCase ? rule.text.toLowerCase() : rule.text;
    return (s) => (rule.ignoreCase ? s.toLowerCase() : s).includes(needle);
  }

  function taggedKeys(tag) {
    const id = String(tag || '').toLowerCase();
    const keys = new Set();
    const elementAnns = [];
    for (const a of st.data.annotations) {
      if (!a.tags.some((t) => t.toLowerCase() === id)) continue;
      if (a.scope === 'element') elementAnns.push(a);
      else keys.add(a.key);
    }
    return { keys, elementAnns };
  }

  function elHasTag(el, keys) {
    const opts = st.data.opts;
    for (const link of linksIn(el)) {
      for (const k of A().linkKeys(link.href, opts)) if (keys.has(k)) return true;
      // Tag nadany całej domenie linku (np. „odrzucone” dla domeny konkurenta).
      let host = '';
      try {
        host = new URL(link.href).hostname;
      } catch {
        host = '';
      }
      if (host && keys.has(A().keyOf('domain', { host }, opts))) return true;
    }
    return false;
  }

  function ruleTargets(rule) {
    if (rule.kind === 'selector') return resolveAll(rule.selector, rule.selectorType);
    if (rule.kind === 'text') {
      const test = textTester(rule);
      return resolveAll(rule.itemSelector, rule.itemSelectorType).filter((el) => test(normText(String(el.textContent || '').slice(0, LIMITS.textInput))));
    }
    // 'tag'
    const { keys, elementAnns } = taggedKeys(rule.tag);
    const out = [];
    if (rule.itemSelector) {
      for (const item of resolveAll(rule.itemSelector, rule.itemSelectorType)) if (elHasTag(item, keys)) out.push(item);
    } else {
      for (const link of collectLinks()) if (A().linkKeys(link.href, st.data.opts).some((k) => keys.has(k))) out.push(link);
    }
    const pageNorm = A().normalizeUrl(location.href, st.data.opts);
    for (const a of elementAnns) {
      if (!a.key.startsWith(`e:${pageNorm}|`)) continue;
      const el = resolveAll(a.target.selector, a.target.selectorType).find((c) => anchorOk(c, a.target.anchor));
      if (!el) continue;
      const item = rule.itemSelector ? resolveAll(rule.itemSelector, rule.itemSelectorType).find((it) => it === el || Sel().containsDeep(it, el)) : el;
      if (item && !out.includes(item)) out.push(item);
    }
    return out;
  }

  function mark(el, rule) {
    st.marked.set(el, { orig: el.getAttribute('style'), mode: rule.mode, ruleId: rule.id });
    for (const [prop, val] of MODE_PROPS[rule.mode] || MODE_PROPS.hide) el.style.setProperty(prop, val, 'important');
    el.setAttribute(ATTR, rule.mode);
  }

  // Pełne przywrócenie: oryginalny atrybut style (albo jego brak) i
  // usunięcie znacznika — nic więcej na elemencie nie było zmieniane.
  function restore(el) {
    const rec = st.marked.get(el);
    if (!rec) return;
    if (rec.orig === null || rec.orig === undefined) el.removeAttribute('style');
    else el.setAttribute('style', rec.orig);
    el.removeAttribute(ATTR);
    st.marked.delete(el);
  }

  function styleEl() {
    return document.getElementById(STYLE_ID);
  }

  function writeSheet(rules) {
    const css = rules
      .map((r) => `${r.selector} { ${(MODE_PROPS[r.mode] || MODE_PROPS.hide).map(([p, v]) => `${p}: ${v} !important;`).join(' ')} }`)
      .join('\n');
    let s = styleEl();
    if (!css) {
      if (s) s.remove();
      return;
    }
    if (!s) {
      s = document.createElement('style');
      s.id = STYLE_ID;
      s.setAttribute('data-ionscrape', 'layer');
      // <head> (albo <html>) — poza obserwowanym poddrzewem <body>.
      (document.head || document.documentElement).appendChild(s);
    }
    if (s.textContent !== css) s.textContent = css;
  }

  function applyHide(rules) {
    st.ruleErrors = {};
    const sheet = [];
    const marks = [];
    for (const r of rules) (isSheetRule(r) ? sheet : marks).push(r);
    st.sheetRules = sheet;
    writeSheet(sheet);
    const want = new Map();
    const byRule = {};
    for (const r of marks) {
      let n = 0;
      for (const el of ruleTargets(r)) {
        if (isOwn(el) || want.has(el)) continue;
        if (want.size >= LIMITS.maxMarked) break;
        want.set(el, r);
        if (!st.revealed.has(el)) n++;
      }
      byRule[r.id] = n;
    }
    for (const [el, rec] of [...st.marked.entries()]) {
      const r = want.get(el);
      if (!r || r.mode !== rec.mode || !el.isConnected || st.revealed.has(el)) restore(el);
    }
    for (const [el, r] of want) if (!st.revealed.has(el) && !st.marked.has(el)) mark(el, r);
    for (const r of sheet) {
      try {
        byRule[r.id] = document.querySelectorAll(r.selector).length;
      } catch {
        byRule[r.id] = 0;
      }
    }
    const total = Object.values(byRule).reduce((s, n) => s + n, 0);
    st.counts = { total, byRule };
  }

  // ---------------------------------------------------------------------------
  // Główne zastosowanie (idempotentne) + obserwator
  // ---------------------------------------------------------------------------

  function needsObserver() {
    if (st.overlayOn) return true;
    return st.rules.some((r) => !isSheetRule(r));
  }

  function apply() {
    if (!st.data || !document.documentElement) return;
    const href = location.href;
    st.lastHref = href;
    const d = st.data;
    const ds = A().domainSettings(d.settings, location.hostname);
    st.pageAnns = A().forPage(d.annotations, href, d.opts);
    const hasEntities = d.annotations.some((a) => a.scope === 'entity');
    st.overlayOn = ds.overlay && (d.settings.autoLoad === 'always' || st.pageAnns.length > 0 || hasEntities);
    st.rules = ds.hide ? A().rulesForUrl(d.rules, href, d.opts) : [];
    applyHide(st.revealAll ? [] : st.rules);
    st.hideOn = st.rules.length > 0 && !st.revealAll;
    renderOverlay();
    if (st.overlayOn && !st.targets.length && !st.pageAnns.length && d.settings.autoLoad !== 'always') {
      // Brak czegokolwiek do pokazania na tej stronie — host niepotrzebny
      // (obserwator zostaje, bo doładowane linki mogą pasować do encji).
      if (!st.reveals.length) removeHost();
    }
    setObserver(needsObserver());
    listen(!!st.host);
    st.applyCount++;
  }

  function observeRoot(root) {
    if (!st.observer || !root || st.observedRoots.has(root) || st.shadowObserved >= LIMITS.maxShadowRoots) return;
    try {
      st.observer.observe(root, { childList: true, subtree: true });
      st.observedRoots.add(root);
      st.shadowObserved++;
    } catch {
      /* ignoruj */
    }
  }

  function setObserver(on) {
    if (on && !st.observer && typeof MutationObserver !== 'undefined') {
      st.observer = new MutationObserver(onMutations);
      st.observer.observe(document.body || document.documentElement, { childList: true, subtree: true });
      st.observedRoots = new WeakSet();
      st.shadowObserved = 0;
    } else if (!on && st.observer) {
      st.observer.disconnect();
      st.observer = null;
    }
  }

  function onMutations(records) {
    // Zmiany dotyczące wyłącznie naszych węzłów (host, arkusz) — ignoruj.
    const relevant = records.some((r) => {
      const nodes = [...r.addedNodes, ...r.removedNodes];
      if (!nodes.length) return false;
      return nodes.some((n) => !(n.nodeType === 1 && isOwn(n)));
    });
    if (relevant) schedule();
  }

  function schedule() {
    if (Date.now() < st.throttledUntil) return;
    clearTimeout(st.timer);
    st.timer = setTimeout(run, LIMITS.debounceMs);
  }

  function run() {
    st.timer = null;
    const now = Date.now();
    st.runs = st.runs.filter((t) => now - t < LIMITS.windowMs);
    st.runs.push(now);
    if (st.runs.length > LIMITS.maxRunsPerWindow) {
      // Strona zmienia się bez przerwy — robimy przerwę zamiast mielić procesor.
      st.throttled = true;
      st.throttledUntil = now + LIMITS.cooldownMs;
      setTimeout(() => {
        st.throttled = false;
        st.throttledUntil = 0;
        st.runs = [];
        schedule();
      }, LIMITS.cooldownMs);
    }
    apply();
  }

  // Zaległe zastosowanie (debounce) wykonane od razu — przed zbieraniem
  // danych z opcją „pomijaj ukryte regułą”.
  function flush() {
    if (st.timer) {
      clearTimeout(st.timer);
      st.timer = null;
      apply();
    }
  }

  function teardown() {
    clearTimeout(st.timer);
    st.timer = null;
    for (const el of [...st.marked.keys()]) restore(el);
    const s = styleEl();
    if (s) s.remove();
    removeHost();
    setObserver(false);
    listen(false);
    st.overlayOn = false;
    st.hideOn = false;
    st.targets = [];
    st.reveals = [];
    st.counts = { total: 0, byRule: {} };
  }

  function revealOne(el) {
    st.revealed.add(el);
    restore(el);
    apply();
  }

  // ---------------------------------------------------------------------------
  // API dla zbierania danych
  // ---------------------------------------------------------------------------

  // Czy element (albo jego przodek) jest UKRYTY regułą (tryby „ukryj”
  // i „zwiń”; „przyciemnij” zostawia element widocznym).
  function isHiddenByRule(el) {
    if (!st.hideOn || !el) return false;
    flush();
    const sheetHide = st.sheetRules.filter((r) => r.mode === 'hide');
    for (let n = el, i = 0; n && i < 60; n = Sel().composedParent(n), i++) {
      if (n.nodeType !== 1) continue;
      const m = n.getAttribute(ATTR);
      if (m && m !== 'dim') return true;
      for (const r of sheetHide) {
        try {
          if (n.matches(r.selector)) return true;
        } catch {
          /* ignoruj */
        }
      }
    }
    return false;
  }

  // Czy styl elementu pochodzi z NASZEJ reguły (dla wykrywania ukrytych
  // wierszy tabel — content/quickExtract.js).
  function affectsStyle(el) {
    if (!st.hideOn || !el || el.nodeType !== 1) return false;
    if (el.hasAttribute(ATTR)) return true;
    return st.sheetRules.some((r) => {
      try {
        return el.matches(r.selector);
      } catch {
        return false;
      }
    });
  }

  function withCollectSkip(skip, fn) {
    const prev = st.collectSkip;
    st.collectSkip = !!skip;
    try {
      return fn();
    } finally {
      st.collectSkip = prev;
    }
  }

  // ---------------------------------------------------------------------------
  // Wskazanie elementu (adnotacja / reguła) i test reguły
  // ---------------------------------------------------------------------------

  function describePick(el, message) {
    const S = Sel();
    const link = closestLink(el) || (el.querySelector ? el.querySelector('a[href]') : null);
    let repeat = null;
    try {
      const LD = global.IonScrape.ListDetector;
      const { itemEl, matches } = LD.inferContainer(el);
      if (matches && matches.length > 1) {
        let s = S.getCssSelector(itemEl);
        s = S.ensureRepeatableSelector(s, itemEl, matches.length);
        repeat = { selector: s, count: S.querySelectorAllDeep(s, document).length };
      }
    } catch {
      repeat = null;
    }
    const out = {
      ok: true,
      tag: el.tagName.toLowerCase(),
      text: normText(el.textContent).slice(0, 120),
      link: link ? link.href : '',
      linkText: link ? normText(link.textContent).slice(0, 80) : '',
      selector: S.getCssSelector(el),
      selectorXPath: S.getXPath(el),
      anchor: normText(el.textContent).slice(0, 80),
      pageUrl: location.href,
      host: location.hostname,
      inShadow: !!(el.getRootNode && el.getRootNode() !== document),
      repeat,
      keyValue: null,
    };
    // Encja po wartości pola klucza przepisu (lista + pole klucza).
    const kr = message && message.keyRecipe;
    if (kr && kr.list && kr.list.itemSelector && kr.field) {
      try {
        const EX = global.IonScrape.Extractor;
        const item = EX.resolveList({ list: kr.list, fields: [] }).find((it) => it === el || S.containsDeep(it, el));
        if (item) {
          const fel = EX.resolveFieldElement(item, kr.field);
          const v = fel ? normText(S.extractValue(fel, kr.field.attribute || 'text')) : '';
          if (v) {
            out.keyValue = v.slice(0, 300);
            out.keyField = kr.field.name || '';
            out.locator = { itemSelector: kr.list.itemSelector, itemSelectorType: kr.list.selectorType === 'xpath' ? 'xpath' : 'css', selector: kr.field.selector || ':scope', selectorType: kr.field.selectorType === 'xpath' ? 'xpath' : 'css', attribute: kr.field.attribute || 'text' };
          }
        }
      } catch {
        /* bez klucza */
      }
    }
    return out;
  }

  function pick(message, sendResponse) {
    const O = global.IonScrape.Overlay;
    O.start('layer', {}, (el, mode, cancelled) => {
      O.stop();
      if (cancelled || !el) return sendResponse({ cancelled: true });
      try {
        sendResponse(describePick(el, message));
      } catch (err) {
        sendResponse({ error: String(err) });
      }
    });
    return true;
  }

  function testRule(raw) {
    if (!st.data) return { error: 'not-ready' };
    const { rule, errors } = A().normalizeHideRule(raw);
    if (!rule) return { ok: false, errors };
    try {
      if (isSheetRule(rule)) return { ok: true, count: document.querySelectorAll(rule.selector).length, sheet: true };
      return { ok: true, count: ruleTargets(rule).length, sheet: false };
    } catch (err) {
      return { ok: false, errors: [String(err)] };
    }
  }

  function status() {
    return {
      ok: true,
      loaded: st.loaded,
      url: location.href,
      overlay: st.overlayOn,
      hide: st.hideOn,
      revealAll: st.revealAll,
      badges: st.overlayOn ? st.targets.length : 0,
      pageAnnotations: st.pageAnns.map((a) => a.id),
      rules: st.rules.map((r) => r.id),
      hidden: st.counts.total,
      byRule: { ...st.counts.byRule },
      ruleErrors: { ...st.ruleErrors },
      throttled: st.throttled,
    };
  }

  function autoStart() {
    if (st.started) return st.readyPromise;
    st.started = true;
    st.readyPromise = reload().catch(() => status());
    try {
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged && chrome.storage.onChanged.addListener) {
        const K = Object.values(A().KEYS);
        chrome.storage.onChanged.addListener((changes, areaName) => {
          if (areaName && areaName !== 'local') return;
          if (Object.keys(changes || {}).some((k) => K.includes(k))) reload();
        });
      }
    } catch {
      /* bez nasłuchu zmian — panel i tak woła LAYER_REFRESH */
    }
    // Strony SPA: zmiana adresu bez przeładowania.
    global.addEventListener('popstate', schedule);
    global.addEventListener('hashchange', schedule);
    return st.readyPromise;
  }

  function handle(message, sendResponse) {
    const MSG = global.IonScrape.MSG;
    const ready = st.readyPromise || autoStart();
    switch (message.type) {
      case MSG.LAYER_STATUS:
        ready.then(() => sendResponse(status()));
        return true;
      case MSG.LAYER_REFRESH:
        reload().then(sendResponse, (err) => sendResponse({ ok: false, error: String(err) }));
        return true;
      case MSG.LAYER_PICK:
        return pick(message, sendResponse);
      case MSG.LAYER_TEST_RULE:
        ready.then(() => sendResponse(testRule(message.rule)));
        return true;
      case MSG.LAYER_REVEAL:
        ready.then(() => {
          st.revealAll = !!message.show;
          if (!st.revealAll) st.revealed = new WeakSet();
          apply();
          sendResponse(status());
        });
        return true;
      default:
        return false;
    }
  }

  global.IonScrape.PageLayer = {
    HOST_ID,
    STYLE_ID,
    ATTR,
    LIMITS,
    autoStart,
    reload,
    apply,
    teardown,
    status,
    handle,
    testRule,
    describePick,
    isHiddenByRule,
    affectsStyle,
    withCollectSkip,
    collectSkip: () => st.collectSkip,
    isReady: () => st.loaded,
    ready: () => st.readyPromise || autoStart(),
    // Tylko do testów (izolowany świat content scriptu — strona tego nie widzi).
    _debug: { state: st, root: () => st.root, flush },
  };
})(window);
