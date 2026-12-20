/*
 * IonScrape — „Szybkie wyciąganie” (ekstraktory jednym kliknięciem) i tryb
 * tabeli: część DOM-owa. Zbiera z dokumentu — w tym z OTWARTYCH shadow
 * rootów — tekst, linki, obrazy i tabele, a całą logikę wzorców, walidacji,
 * normalizacji i rozwijania colspan/rowspan deleguje do czystego modułu
 * shared/extractors.js (IonScrape.Extractors).
 *
 * Działa w ramce, do której został wstrzyknięty (content script jest tylko
 * na zatwierdzonych domenach — także w ramkach), w zakresie „cała strona”
 * albo „wskazany element” (selektor z istniejącego wyboru elementu).
 * Tylko odczyt: strona nie jest zmieniana.
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};
  // Napisy UI (shared/strings.js; leniwie — moduł bywa ładowany bez niego w testach).
  const tr = (k, ...a) => (global.IonScrape && global.IonScrape.t ? global.IonScrape.t(k, ...a) : k);

  const E = () => global.IonScrape.Extractors;
  const Sel = () => global.IonScrape.Selector;

  const MAX_ROWS = 10000;
  const MAX_TEXT = 4 * 1024 * 1024;
  const MAX_TABLES = 100;
  const MAX_STYLE_CHECKS = 20000;

  const SKIP_TEXT_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'TEXTAREA', 'SELECT', 'OPTION', 'CANVAS']);
  const BLOCK_TAGS = new Set(
    'ADDRESS ARTICLE ASIDE BLOCKQUOTE BR BUTTON CAPTION DD DETAILS DIALOG DIV DL DT FIELDSET FIGCAPTION FIGURE FOOTER FORM H1 H2 H3 H4 H5 H6 HEADER HR LABEL LEGEND LI MAIN NAV OL P PRE SECTION SUMMARY TABLE TBODY TD TFOOT TH THEAD TR UL'.split(' ')
  );
  const TABLE_ROLES = ['table', 'grid', 'treegrid'];
  const CELL_ROLES = ['cell', 'gridcell', 'columnheader', 'rowheader'];

  // Kolumny wyników (kolejność = kolejność w eksporcie).
  // Nazwy kolumn tłumaczone w chwili użycia (getter), identyfikatory
  // wartości (źródła, typy linków) zostają kodami — tłumaczymy etykietę.
  const COL = {
    email: () => tr('cxColEmail'),
    source: () => tr('cxColSource'),
    count: () => tr('cxColCount'),
    context: () => tr('cxColContext'),
    phone: () => tr('cxColPhone'),
    raw: () => tr('cxColRawPhone'),
    country: () => tr('cxColCountry'),
    text: () => tr('cxColText'),
    type: () => tr('cxColType'),
    anchor: () => tr('cxColAnchor'),
    width: () => tr('cxColWidth'),
    height: () => tr('cxColHeight'),
    variants: () => tr('cxColVariants'),
  };
  const COLUMNS = {
    get emails() {
      return [COL.email(), COL.source(), COL.count(), COL.context()];
    },
    get phones() {
      return [COL.phone(), COL.raw(), COL.country(), COL.source(), COL.count(), COL.context()];
    },
    get links() {
      return [COL.text(), 'URL', COL.type(), 'rel', 'target', COL.anchor(), COL.count()];
    },
    get images() {
      return ['URL', 'Alt', COL.width(), COL.height(), COL.source(), COL.variants(), COL.count()];
    },
  };
  // Etykieta kodu źródła/typu w komórce eksportu (kody zostają w logice).
  const VALUE_KEYS = { tekst: 'cxSrcText', obfuskacja: 'cxSrcObfuscated', 'css-tło': 'cxSrcCssBg', 'wewnętrzny': 'cxLinkInternal', 'zewnętrzny': 'cxLinkExternal', kotwica: 'cxLinkAnchor', inny: 'cxLinkOther' };
  const valueLabel = (code) => (Object.prototype.hasOwnProperty.call(VALUE_KEYS, code) ? tr(VALUE_KEYS[code]) : code);

  function isOwnOverlay(el) {
    return !!el.id && el.id.startsWith('ionscrape-');
  }

  // Zakres: selektor wskazanego elementu (także „host >>> element”) albo
  // cała strona. null = element zakresu już nie istnieje.
  function resolveScope(scopeSelector) {
    if (!scopeSelector) return document.body || document.documentElement;
    try {
      return Sel().querySelectorDeep(scopeSelector, document);
    } catch {
      return null;
    }
  }

  function elementsDeep(root) {
    return Sel()
      .collectElementsDeep(root, 80000)
      .filter((el) => !isOwnOverlay(el));
  }

  function styleOf(el) {
    try {
      return global.getComputedStyle ? global.getComputedStyle(el) : null;
    } catch {
      return null;
    }
  }

  function isHidden(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.hidden) return true;
    // Styl z reguły „Warstwy nad stroną” to tylko widok — taki element
    // liczymy jako widoczny, chyba że przepis każe pomijać ukryte regułą.
    const PL = global.IonScrape.PageLayer;
    if (PL && PL.affectsStyle(el) && !PL.collectSkip()) return false;
    const st = styleOf(el);
    return !!st && (st.display === 'none' || st.visibility === 'hidden' || st.visibility === 'collapse');
  }

  // Tekst poddrzewa z granicami bloków jako nową linią (żeby numer albo
  // adres nie „skleił się” z treścią sąsiedniego akapitu), z wejściem do
  // otwartych shadow rootów; bez script/style/textarea i naszych nakładek.
  function collectText(root) {
    const parts = [];
    let size = 0;
    const walk = (node) => {
      if (size > MAX_TEXT) return;
      if (node.nodeType === 3) {
        parts.push(node.data);
        size += node.data.length;
        return;
      }
      if (node.nodeType !== 1 && node.nodeType !== 11) return;
      if (node.nodeType === 1) {
        if (SKIP_TEXT_TAGS.has(node.tagName) || isOwnOverlay(node)) return;
        if (node.tagName === 'BR') {
          parts.push('\n');
          return;
        }
      }
      const block = node.nodeType === 1 && BLOCK_TAGS.has(node.tagName);
      if (block) parts.push('\n');
      if (node.nodeType === 1 && node.shadowRoot) walk(node.shadowRoot);
      for (let c = node.firstChild; c; c = c.nextSibling) walk(c);
      if (block) parts.push('\n');
    };
    walk(root);
    return parts.join('');
  }

  function snippet(el, max = 80) {
    return E().cleanText(el ? el.textContent : '').slice(0, max);
  }

  function limit(rows) {
    return rows.length > MAX_ROWS ? { rows: rows.slice(0, MAX_ROWS), truncated: true } : { rows, truncated: false };
  }

  function mergeSources(prev, next) {
    if (next.source && !prev.sources.includes(next.source)) prev.sources.push(next.source);
    if (!prev.context && next.context) prev.context = next.context;
    if (next.raw && prev.raws && !prev.raws.includes(next.raw)) prev.raws.push(next.raw);
  }

  // ---------------------------------------------------------------------------
  // E-maile
  // ---------------------------------------------------------------------------

  function extractEmails(root, { obfuscated = false } = {}) {
    const X = E();
    const found = [];
    const stats = { mailto: 0, cloudflare: 0, tekst: 0, obfuskacja: 0, odrzucone: 0 };
    for (const el of elementsDeep(root)) {
      const tag = el.tagName;
      if ((tag === 'A' || tag === 'AREA') && el.hasAttribute('href')) {
        const href = el.getAttribute('href') || '';
        for (const email of X.emailsFromMailto(href)) {
          found.push({ email, source: 'mailto', context: snippet(el) });
          stats.mailto++;
        }
        const cf = /\/cdn-cgi\/l\/email-protection#([0-9a-f]+)/i.exec(href);
        if (cf) {
          const email = X.decodeCfEmail(cf[1]);
          if (email) {
            found.push({ email, source: 'cloudflare', context: '' });
            stats.cloudflare++;
          }
        }
      }
      if (el.hasAttribute && el.hasAttribute('data-cfemail')) {
        const email = X.decodeCfEmail(el.getAttribute('data-cfemail'));
        if (email) {
          found.push({ email, source: 'cloudflare', context: '' });
          stats.cloudflare++;
        }
      }
    }
    const rejected = [];
    for (const m of X.findEmailsInText(collectText(root), { obfuscated, rejected })) {
      found.push({ email: m.email, source: m.kind, context: m.context });
      stats[m.kind]++;
    }
    stats.odrzucone = rejected.length;
    const merged = X.dedupeBy(
      found.map((f) => ({ ...f, sources: [f.source] })),
      (f) => f.email,
      mergeSources
    );
    const rows = merged.map((f) => ({
      [COL.email()]: f.email,
      [COL.source()]: f.sources.map(valueLabel).join(', '),
      [COL.count()]: f.__count,
      [COL.context()]: f.context || '',
    }));
    return { ...limit(rows), columns: COLUMNS.emails, stats };
  }

  // ---------------------------------------------------------------------------
  // Telefony
  // ---------------------------------------------------------------------------

  function extractPhones(root) {
    const X = E();
    const found = [];
    const stats = { tel: 0, tekst: 0, odrzucone: 0 };
    for (const el of elementsDeep(root)) {
      if ((el.tagName === 'A' || el.tagName === 'AREA') && /^\s*(tel|callto):/i.test(el.getAttribute('href') || '')) {
        const href = el.getAttribute('href');
        const n = X.normalizePhone(href, { trusted: true });
        if (n.valid) {
          let raw = href.replace(/^\s*(tel|callto):/i, '');
          try {
            raw = decodeURIComponent(raw);
          } catch {
            /* zostaw */
          }
          found.push({ phone: n.normalized, raw: X.cleanText(raw), country: n.country, source: 'tel:', context: snippet(el) });
          stats.tel++;
        } else stats.odrzucone++;
      }
    }
    const rejected = [];
    for (const m of X.findPhonesInText(collectText(root), { rejected })) {
      found.push({ phone: m.normalized, raw: m.raw, country: m.country, source: 'tekst', context: m.context });
      stats.tekst++;
    }
    stats.odrzucone += rejected.length;
    const merged = X.dedupeBy(
      found.map((f) => ({ ...f, sources: [f.source], raws: [f.raw] })),
      (f) => f.phone,
      mergeSources
    );
    const rows = merged.map((f) => ({
      [COL.phone()]: f.phone,
      [COL.raw()]: f.raws.join(' | '),
      [COL.country()]: f.country || '',
      [COL.source()]: f.sources.map(valueLabel).join(', '),
      [COL.count()]: f.__count,
      [COL.context()]: f.context || '',
    }));
    return { ...limit(rows), columns: COLUMNS.phones, stats };
  }

  // ---------------------------------------------------------------------------
  // Linki
  // ---------------------------------------------------------------------------

  function linkText(el) {
    const t = snippet(el, 200);
    if (t) return t;
    const img = el.querySelector && el.querySelector('img[alt]');
    return E().cleanText(el.getAttribute('aria-label') || el.getAttribute('title') || (img && img.getAttribute('alt')) || '');
  }

  function extractLinks(root, { scope = 'all', skipSpecial = true } = {}) {
    const X = E();
    const pageUrl = global.location.href;
    const found = [];
    const stats = { wszystkie: 0, 'wewnętrzny': 0, 'zewnętrzny': 0, pominięte: 0 };
    for (const el of elementsDeep(root)) {
      if ((el.tagName !== 'A' && el.tagName !== 'AREA') || !el.hasAttribute('href')) continue;
      const raw = el.getAttribute('href') || '';
      const abs = (typeof el.href === 'string' && el.href) || X.absolutize(raw, document.baseURI);
      const type = X.classifyLink(raw, abs, pageUrl);
      stats.wszystkie++;
      if (!X.linkPassesFilter(type, { scope, skipSpecial })) {
        stats.pominięte++;
        continue;
      }
      if (stats[type] != null) stats[type]++;
      found.push({
        text: linkText(el),
        url: abs,
        type,
        rel: el.getAttribute('rel') || '',
        target: el.getAttribute('target') || '',
        anchor: type === 'javascript' || type === 'mailto' || type === 'tel' ? '' : X.anchorOf(abs),
      });
    }
    const merged = X.dedupeBy(found, (f) => f.url, (prev, next) => {
      if (!prev.text && next.text) prev.text = next.text;
      if (!prev.rel && next.rel) prev.rel = next.rel;
      if (!prev.target && next.target) prev.target = next.target;
    });
    const rows = merged.map((f) => ({
      [COL.text()]: f.text,
      URL: f.url,
      [COL.type()]: valueLabel(f.type),
      rel: f.rel,
      target: f.target,
      [COL.anchor()]: f.anchor,
      [COL.count()]: f.__count,
    }));
    return { ...limit(rows), columns: COLUMNS.links, stats };
  }

  // ---------------------------------------------------------------------------
  // Obrazy
  // ---------------------------------------------------------------------------

  const LAZY_SRC_ATTRS = ['data-src', 'data-lazy-src', 'data-original', 'data-lazy', 'data-url', 'data-hi-res-src'];
  const LAZY_SRCSET_ATTRS = ['data-srcset', 'data-lazy-srcset'];

  function dims(img) {
    const nw = img.naturalWidth || 0;
    const nh = img.naturalHeight || 0;
    if (nw && nh) return { width: nw, height: nh };
    return { width: parseInt(img.getAttribute('width'), 10) || '', height: parseInt(img.getAttribute('height'), 10) || '' };
  }

  function imageCandidates(img) {
    const X = E();
    const base = document.baseURI;
    const cands = [];
    let variants = 0;
    // Leniwe ładowanie: prawdziwy adres w data-*; src bywa wtedy
    // placeholderem (data: URI, blank.gif) — dlatego data-* idą PIERWSZE.
    for (const a of LAZY_SRC_ATTRS) {
      const v = img.getAttribute(a);
      if (v && !X.isDataUri(v)) cands.push({ url: X.absolutize(v, base), w: 0, x: 1, kind: 'lazy' });
    }
    const srcsets = [img.getAttribute('srcset'), ...LAZY_SRCSET_ATTRS.map((a) => img.getAttribute(a))];
    const pic = img.parentElement && img.parentElement.tagName === 'PICTURE' ? img.parentElement : null;
    if (pic) {
      for (const s of pic.children) {
        if (s.tagName !== 'SOURCE') continue;
        for (const v of [s.getAttribute('srcset'), s.getAttribute('data-srcset')]) {
          const parsed = X.parseSrcset(v, base).map((c) => ({ ...c, kind: 'picture' }));
          variants += parsed.length;
          cands.push(...parsed);
        }
      }
    }
    srcsets.forEach((v, i) => {
      const parsed = X.parseSrcset(v, base).map((c) => ({ ...c, kind: i === 0 ? 'srcset' : 'lazy' }));
      variants += parsed.length;
      cands.push(...parsed);
    });
    const src = img.getAttribute('src');
    if (src && !(X.isDataUri(src) && cands.length)) cands.push({ url: X.absolutize(src, base), w: 0, x: 1, kind: 'src' });
    return { cands, variants };
  }

  // Najlepszy adres obrazu dla JEDNEGO elementu (pole typu „obraz” w
  // przepisie): <img> (srcset/lazy/picture — największy wariant), element
  // zawierający <img>, element z data-src albo z tłem CSS w stylu inline.
  function bestImageUrl(el) {
    if (!el || el.nodeType !== 1) return '';
    const X = E();
    const base = document.baseURI;
    const img = el.tagName === 'IMG' ? el : el.querySelector('img');
    if (img) {
      const { cands } = imageCandidates(img);
      const best = X.pickLargest(cands.filter((c) => !X.isDataUri(c.url))) || X.pickLargest(cands);
      if (best) return best.url;
    }
    for (const a of LAZY_SRC_ATTRS) {
      const v = el.getAttribute(a);
      if (v && !X.isDataUri(v)) return X.absolutize(v, base);
    }
    // Tło CSS w stylu inline — na samym elemencie albo na potomku.
    for (const node of [el, ...el.querySelectorAll('[style*="background"]')].slice(0, 50)) {
      const bg = node.style && node.style.backgroundImage;
      if (!bg || bg === 'none') continue;
      const urls = X.urlsFromCssBackground(bg, base);
      if (urls.length) return urls[0];
    }
    const src = el.getAttribute('src');
    return src ? X.absolutize(src, base) : '';
  }

  function extractImages(root, { skipSmall = true, minSize = 50, skipDataUri = true, cssBackgrounds = false } = {}) {
    const X = E();
    const found = [];
    const stats = { img: 0, css: 0, pominięte: 0 };
    let styleChecks = 0;
    for (const el of elementsDeep(root)) {
      if (el.tagName === 'IMG') {
        const { cands, variants } = imageCandidates(el);
        const best = X.pickLargest(cands);
        if (!best) continue;
        const d = dims(el);
        found.push({
          url: best.url,
          alt: E().cleanText(el.getAttribute('alt') || ''),
          width: d.width,
          height: d.height,
          kind: best.kind,
          variants,
        });
        stats.img++;
      } else if (cssBackgrounds && styleChecks < MAX_STYLE_CHECKS) {
        styleChecks++;
        const inline = el.style && el.style.backgroundImage;
        const st = inline ? null : styleOf(el);
        const bg = inline || (st && st.backgroundImage) || '';
        if (!bg || bg === 'none') continue;
        for (const url of X.urlsFromCssBackground(bg, document.baseURI)) {
          found.push({ url, alt: '', width: '', height: '', kind: 'css-tło', variants: 0 });
          stats.css++;
        }
      }
    }
    const kept = found.filter((f) => {
      const drop = (skipDataUri && X.isDataUri(f.url)) || (skipSmall && X.isSmallImage(f, minSize));
      if (drop) stats.pominięte++;
      return !drop;
    });
    const merged = X.dedupeBy(kept, (f) => f.url, (prev, next) => {
      if (!prev.alt && next.alt) prev.alt = next.alt;
    });
    const rows = merged.map((f) => ({
      URL: f.url,
      Alt: f.alt,
      [COL.width()]: f.width,
      [COL.height()]: f.height,
      [COL.source()]: valueLabel(f.kind),
      [COL.variants()]: f.variants || '',
      [COL.count()]: f.__count,
    }));
    return { ...limit(rows), columns: COLUMNS.images, stats };
  }

  // ---------------------------------------------------------------------------
  // Tabele
  // ---------------------------------------------------------------------------

  function roleOf(el) {
    return ((el.getAttribute && el.getAttribute('role')) || '').trim().toLowerCase();
  }

  // Wykrywanie tabel CSS (display:table) wymaga getComputedStyle — przy
  // skanowaniu całej strony limitujemy liczbę takich odczytów (budżet).
  let styleBudget = 0;
  function displayOf(el, budgeted = false) {
    if (budgeted && styleBudget-- <= 0) return '';
    const st = styleOf(el);
    return (st && st.display) || '';
  }

  // Rodzaj „tabeli”: 'html' (<table>), 'aria' (role=table/grid/treegrid),
  // 'css' (display:table na elemencie innym niż <table>) albo null.
  function tableKind(el) {
    if (!el || el.nodeType !== 1) return null;
    const role = roleOf(el);
    if (el.tagName === 'TABLE') return role === 'presentation' || role === 'none' ? null : 'html';
    if (TABLE_ROLES.includes(role)) return 'aria';
    if (/^(DIV|SECTION|UL|OL|DL|ARTICLE|MAIN)$/.test(el.tagName) && displayOf(el, true) === 'table') return 'css';
    return null;
  }

  // Najbliższy przodek-tabela (z przejściem przez granicę shadow DOM).
  function tableForElement(el) {
    styleBudget = 2000;
    for (let n = el; n; n = Sel().composedParent(n)) if (tableKind(n)) return n;
    return null;
  }

  function closestTableOf(node, stopAt) {
    for (let n = Sel().composedParent(node); n; n = Sel().composedParent(n)) {
      if (n === stopAt) return stopAt;
      if (n.nodeType === 1 && (n.tagName === 'TABLE' || TABLE_ROLES.includes(roleOf(n)))) return n;
    }
    return null;
  }

  // Tekst komórki: bez zagnieżdżonych tabel (ich wiersze to OSOBNA tabela),
  // <br> i bloki jako spacja, białe znaki zwinięte.
  function cellText(cell) {
    const parts = [];
    const walk = (node) => {
      if (node.nodeType === 3) return parts.push(node.data);
      if (node.nodeType !== 1 && node.nodeType !== 11) return;
      if (node.nodeType === 1) {
        if (node !== cell && (node.tagName === 'TABLE' || TABLE_ROLES.includes(roleOf(node)))) return;
        if (SKIP_TEXT_TAGS.has(node.tagName)) return;
        if (node.tagName === 'BR') return parts.push(' ');
      }
      const block = node.nodeType === 1 && node !== cell && BLOCK_TAGS.has(node.tagName);
      if (block) parts.push(' ');
      if (node.nodeType === 1 && node.shadowRoot) walk(node.shadowRoot);
      for (let c = node.firstChild; c; c = c.nextSibling) walk(c);
      if (block) parts.push(' ');
    };
    walk(cell);
    return E().cleanText(parts.join(''));
  }

  function firstLink(cell, table) {
    for (const a of cell.querySelectorAll('a[href], area[href]')) {
      if (closestTableOf(a, table) !== table) continue; // link z zagnieżdżonej tabeli
      const raw = a.getAttribute('href') || '';
      if (/^\s*(javascript:|#)/i.test(raw)) continue;
      return (typeof a.href === 'string' && a.href) || E().absolutize(raw, document.baseURI);
    }
    return '';
  }

  function spanAttr(el, name, ariaName) {
    const v = el.getAttribute(name) != null ? el.getAttribute(name) : el.getAttribute(ariaName);
    if (v == null || v === '') return 1;
    const n = parseInt(v, 10);
    return Number.isNaN(n) ? 1 : n;
  }

  function htmlTableModel(table) {
    const rows = [];
    for (const tr of table.rows) {
      const sec = tr.parentElement && tr.parentElement !== table ? tr.parentElement.tagName.toLowerCase() : 'tbody';
      const section = sec === 'thead' || sec === 'tfoot' ? sec : 'tbody';
      const cells = [...tr.cells].map((td) => ({
        text: cellText(td),
        link: firstLink(td, table),
        header: td.tagName === 'TH',
        colspan: spanAttr(td, 'colspan', 'aria-colspan'),
        rowspan: spanAttr(td, 'rowspan', 'aria-rowspan'),
        hidden: isHidden(td),
      }));
      const group = tr.parentElement !== table ? tr.parentElement : null;
      rows.push({ section, hidden: isHidden(tr) || (!!group && isHidden(group)), cells });
    }
    return { rows };
  }

  // Tabele „udawane”: role ARIA (row/cell/columnheader…) albo CSS
  // (display: table-row / table-cell). Wiersze zagnieżdżonych tabel są
  // pomijane (należą do swojej tabeli).
  function pseudoTableModel(table, kind) {
    const isRow = (el) => (kind === 'aria' ? roleOf(el) === 'row' : displayOf(el) === 'table-row' || roleOf(el) === 'row');
    const isCell = (el) =>
      kind === 'aria' ? CELL_ROLES.includes(roleOf(el)) : displayOf(el) === 'table-cell' || CELL_ROLES.includes(roleOf(el));
    const owner = (el) => {
      for (let n = el.parentElement; n; n = n.parentElement) {
        if (n === table) return table;
        if (n.tagName === 'TABLE' || TABLE_ROLES.includes(roleOf(n)) || (kind === 'css' && displayOf(n) === 'table')) return n;
      }
      return null;
    };
    const rows = [];
    for (const r of table.querySelectorAll('*')) {
      if (!isRow(r) || owner(r) !== table) continue;
      const group = r.parentElement !== table ? r.parentElement : null;
      let section = 'tbody';
      if (group) {
        const d = kind === 'css' ? displayOf(group) : '';
        if (d === 'table-header-group' || group.tagName === 'THEAD') section = 'thead';
        else if (d === 'table-footer-group' || group.tagName === 'TFOOT') section = 'tfoot';
      }
      const cells = [...r.children].filter(isCell).map((c) => {
        const role = roleOf(c);
        return {
          text: cellText(c),
          link: firstLink(c, table),
          header: role === 'columnheader' || role === 'rowheader' || c.tagName === 'TH',
          colspan: spanAttr(c, 'aria-colspan', 'colspan'),
          rowspan: spanAttr(c, 'aria-rowspan', 'rowspan'),
          hidden: isHidden(c),
        };
      });
      if (cells.length) rows.push({ section, hidden: isHidden(r) || (group ? isHidden(group) : false), cells });
    }
    return { rows };
  }

  function readTableModel(table) {
    const kind = tableKind(table);
    if (kind === 'html') return htmlTableModel(table);
    if (kind) return pseudoTableModel(table, kind);
    return { rows: [] };
  }

  function tableCaption(table) {
    const cap = table.tagName === 'TABLE' && table.caption ? table.caption.textContent : '';
    let labelled = '';
    const ids = table.getAttribute('aria-labelledby');
    if (ids) {
      const rootNode = table.getRootNode ? table.getRootNode() : document;
      labelled = ids
        .split(/\s+/)
        .map((id) => {
          const n = rootNode.getElementById ? rootNode.getElementById(id) : document.getElementById(id);
          return n ? n.textContent : '';
        })
        .join(' ');
    }
    return E().cleanText(cap || table.getAttribute('aria-label') || labelled || table.getAttribute('title') || '').slice(0, 100);
  }

  function tableDepth(table) {
    let depth = 0;
    for (let n = closestTableOf(table, null); n; n = closestTableOf(n, null)) depth++;
    return depth;
  }

  function tableOptions(opts) {
    const o = opts || {};
    return {
      header: ['auto', 'first', 'none'].includes(o.header) ? o.header : 'auto',
      keepLinks: !!o.keepLinks,
      skipHidden: o.skipHidden !== false,
    };
  }

  function tableData(table, opts) {
    const res = E().tableToRecords(readTableModel(table), tableOptions(opts));
    return res;
  }

  function describeTable(table, index, opts) {
    const res = tableData(table, { ...opts, keepLinks: false });
    const first = res.rows[0] || {};
    const selector = Sel().getCssSelector(table);
    return {
      index,
      selector,
      kind: tableKind(table),
      caption: tableCaption(table),
      rows: res.rowCount,
      cols: res.colCount,
      columns: res.columns.filter((c) => !c.startsWith('__')).slice(0, 8),
      preview: res.columns
        .filter((c) => !c.startsWith('__'))
        .slice(0, 6)
        .map((c) => first[c])
        .filter((v) => v !== '' && v != null)
        .join(' | ')
        .slice(0, 120),
      depth: tableDepth(table),
      hidden: isHidden(table),
      inShadow: Sel().isDeep(selector),
    };
  }

  // Wszystkie tabele w zakresie (z shadow DOM), z opisem do listy w panelu.
  // Pomijane: puste (bez wiersza danych) i tabele z jedną komórką.
  function findTables(root, opts) {
    styleBudget = MAX_STYLE_CHECKS;
    const out = [];
    for (const el of elementsDeep(root)) {
      if (out.length >= MAX_TABLES) break;
      if (!tableKind(el)) continue;
      const info = describeTable(el, out.length + 1, opts);
      if (!info.rows || info.rows * info.cols < 2) continue;
      if (opts && opts.skipHidden !== false && info.hidden) continue;
      out.push(info);
    }
    return out;
  }

  // Dane wskazanych tabel (po selektorach). Każda tabela osobno — nigdy nie
  // mieszamy wierszy dwóch tabel (także zagnieżdżonych).
  function extractTables(selectors, opts) {
    styleBudget = MAX_STYLE_CHECKS;
    return (selectors || []).map((selector, i) => {
      let el = null;
      try {
        el = Sel().querySelectorDeep(selector, document);
      } catch {
        el = null;
      }
      if (!el || !tableKind(el)) return { selector, name: tr('cxTableName', i + 1), error: 'not-found', columns: [], rows: [] };
      const res = tableData(el, opts);
      const lim = limit(res.rows);
      return {
        selector,
        name: tableCaption(el) || tr('cxTableName', i + 1),
        columns: res.columns,
        rows: lim.rows,
        truncated: lim.truncated,
        headerRowCount: res.headerRowCount,
      };
    });
  }

  // Przepis typu „table” (uruchamiany w tle/harmonogramie/partii przez
  // Extractor.extractCurrentPage): selektor tabeli w recipe.list.itemSelector,
  // opcje w recipe.table.
  function extractTableRowsForRecipe(recipe) {
    const selector = recipe && recipe.list && recipe.list.itemSelector;
    if (!selector) return [];
    const [t] = extractTables([selector], recipe.table || {});
    return t && !t.error ? t.rows : [];
  }

  // ---------------------------------------------------------------------------
  // Punkt wejścia dla content.js
  // ---------------------------------------------------------------------------

  // kind: 'emails' | 'phones' | 'links' | 'images'
  function run(kind, { scopeSelector = null, options = {} } = {}) {
    const root = resolveScope(scopeSelector);
    if (!root) return { error: 'scope-not-found', rows: [], columns: [] };
    styleBudget = MAX_STYLE_CHECKS;
    switch (kind) {
      case 'emails':
        return extractEmails(root, options);
      case 'phones':
        return extractPhones(root, options);
      case 'links':
        return extractLinks(root, options);
      case 'images':
        return extractImages(root, options);
      default:
        return { error: 'unknown-kind', rows: [], columns: [] };
    }
  }

  function listTables({ scopeSelector = null, options = {} } = {}) {
    const root = resolveScope(scopeSelector);
    if (!root) return { error: 'scope-not-found', tables: [] };
    return { tables: findTables(root, options) };
  }

  // Opis wskazanego elementu zakresu (do etykiety w panelu).
  function describeElement(el) {
    const tag = el.tagName.toLowerCase();
    const id = el.id ? `#${el.id}` : '';
    const cls = el.classList && el.classList.length ? '.' + [...el.classList].slice(0, 2).join('.') : '';
    const text = snippet(el, 50);
    return `<${tag}${id}${cls}>${text ? ' „' + text + '”' : ''}`;
  }

  global.IonScrape.QuickExtract = {
    COLUMNS,
    MAX_ROWS,
    resolveScope,
    collectText,
    isHidden,
    extractEmails,
    extractPhones,
    extractLinks,
    extractImages,
    bestImageUrl,
    tableKind,
    tableForElement,
    readTableModel,
    describeTable,
    findTables,
    extractTables,
    extractTableRowsForRecipe,
    describeElement,
    run,
    listTables,
  };
})(window);
