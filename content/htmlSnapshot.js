/*
 * IonScrape — migawka HTML strony albo wskazanego elementu do konwersji
 * na Markdown (konwersja odbywa się potem w panelu, na przekazanym HTML-u —
 * patrz shared/htmlToMarkdown.js).
 *
 * Wszystko dzieje się na KLONIE — oryginalnej strony nie zmieniamy:
 *  1. (opcjonalnie) PageCleaner usuwa popupy i elementy poboczne,
 *  2. adresy href/src/srcset/poster/action zamieniamy na absolutne (ta sama
 *     zasada co w extractValue: względem adresu strony) — w panelu dokument
 *     ma inny adres bazowy, więc względne linki wskazywałyby na wtyczkę,
 *  3. wycinamy script/style/noscript/template/link[rel=stylesheet] oraz
 *     nakładki samej wtyczki.
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};
  // Napisy UI (shared/strings.js; leniwie — moduł bywa ładowany bez niego w testach).
  const tr = (k, ...a) => (global.IonScrape && global.IonScrape.t ? global.IonScrape.t(k, ...a) : k);

  // Twardy limit rozmiaru przekazywanego HTML-u (wiadomości Chrome mają
  // limit 64 MB; tak duża strona i tak nie da sensownego Markdownu).
  const MAX_HTML_BYTES = 15 * 1024 * 1024;

  const STRIP_SELECTOR = [
    'script', 'style', 'noscript', 'template', 'link[rel~="stylesheet"]', 'link[rel~="preload"]',
    '#ionscrape-highlight-box', '#ionscrape-scope-box', '#ionscrape-list-layer', '.ionscrape-list-box',
    '#ionscrape-layer-host',
  ].join(', ');

  const URL_ATTRS = ['href', 'src', 'poster', 'action', 'cite', 'data-src'];

  function toAbsolute(value, base) {
    const v = String(value || '').trim();
    if (!v) return null;
    if (/^javascript:/i.test(v)) return null;
    try {
      return new URL(v, base).href;
    } catch {
      return v;
    }
  }

  function absolutizeSrcset(value, base) {
    return String(value || '')
      .split(',')
      .map((part) => {
        const bits = part.trim().split(/\s+/);
        if (!bits[0]) return '';
        bits[0] = toAbsolute(bits[0], base) || bits[0];
        return bits.join(' ');
      })
      .filter(Boolean)
      .join(', ');
  }

  function absolutizeTree(root, base) {
    const els = [root, ...root.querySelectorAll('*')];
    for (const el of els) {
      if (!el.getAttribute) continue;
      for (const attr of URL_ATTRS) {
        if (!el.hasAttribute(attr)) continue;
        const abs = toAbsolute(el.getAttribute(attr), base);
        if (abs === null) el.removeAttribute(attr);
        else el.setAttribute(attr, abs);
      }
      for (const attr of ['srcset', 'data-srcset']) {
        if (el.hasAttribute(attr)) el.setAttribute(attr, absolutizeSrcset(el.getAttribute(attr), base));
      }
      // Leniwie ładowane obrazki: prawdziwy adres bywa tylko w data-src,
      // a src to przezroczysty placeholder (data:…).
      if (el.tagName === 'IMG' && el.hasAttribute('data-src')) {
        const src = el.getAttribute('src') || '';
        if (!src || /^data:/i.test(src)) el.setAttribute('src', el.getAttribute('data-src'));
      }
    }
  }

  function stripUnsafe(root) {
    for (const el of [...root.querySelectorAll(STRIP_SELECTOR)]) el.remove();
    if (root.classList) root.classList.remove('ionscrape-picking');
    const body = root.querySelector && root.querySelector('body');
    if (body) body.classList.remove('ionscrape-picking');
  }

  function finish(clone, cleanResult, mode) {
    const base = document.baseURI || global.location.href;
    absolutizeTree(clone, base);
    stripUnsafe(clone);
    const html = clone.outerHTML;
    if (html.length > MAX_HTML_BYTES) {
      return { error: 'too-large', sizeMb: Math.round(html.length / 1024 / 1024) };
    }
    return {
      mode,
      html,
      title: document.title || '',
      url: global.location.href,
      removed: cleanResult ? cleanResult.removed : 0,
      removedByCategory: cleanResult ? cleanResult.byCategory : {},
    };
  }

  // Cała strona (tryb „artykuł”).
  function snapshotDocument({ clean = true } = {}) {
    const original = document.documentElement;
    const clone = original.cloneNode(true);
    const cleanResult =
      clean && global.IonScrape.PageCleaner ? global.IonScrape.PageCleaner.clean(clone, original, { mode: 'page', view: global }) : null;
    return finish(clone, cleanResult, 'page');
  }

  // Wskazany element (tryb „element”) — sam element nigdy nie jest usuwany.
  function snapshotElement(el, { clean = true } = {}) {
    const clone = el.cloneNode(true);
    const cleanResult =
      clean && global.IonScrape.PageCleaner ? global.IonScrape.PageCleaner.clean(clone, el, { mode: 'element', view: global }) : null;
    return finish(clone, cleanResult, 'element');
  }

  // ---------- Migawka DIAGNOSTYCZNA (v0.1.39) ----------
  //
  // Zapisywana lokalnie przy błędzie / odrzuceniu strony / alercie (tylko
  // gdy użytkownik włączył to w Ustawieniach). Klon dokumentu BEZ:
  // skryptów, stylów, komentarzy, atrybutów zdarzeń (on*), wartości pól
  // formularzy (value/checked/selected, treść <textarea>), ukrytych pól
  // (często tokeny CSRF/sesji), haseł, srcdoc ramek i osadzonych dużych
  // data: URI. Wynik przycięty do maxBytes (UTF-8). Uwaga: migawka może
  // nadal zawierać dane osobowe WIDOCZNE na stronie (imię, e-mail w treści).
  const DIAG_DEFAULT_BYTES = 200 * 1024;
  const DIAG_STRIP = ['script', 'style', 'noscript', 'template', 'link', 'meta[http-equiv]', 'object', 'embed', 'input[type="hidden" i]'].join(', ');

  function utf8Length(s) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(s).length;
    return unescape(encodeURIComponent(s)).length;
  }

  function truncateUtf8(s, maxBytes) {
    if (utf8Length(s) <= maxBytes) return { text: s, truncated: false };
    // Szacunek + korekta (znaki wielobajtowe).
    let cut = Math.floor(maxBytes * 0.9);
    let out = s.slice(0, cut);
    while (utf8Length(out) > maxBytes - 64 && cut > 0) {
      cut = Math.floor(cut * 0.9);
      out = s.slice(0, cut);
    }
    return { text: out, truncated: true };
  }

  function sanitizeForDiagnostics(root) {
    for (const el of [...root.querySelectorAll(DIAG_STRIP)]) el.remove();
    for (const el of [...root.querySelectorAll('#ionscrape-highlight-box, #ionscrape-scope-box, #ionscrape-list-layer, .ionscrape-list-box')]) el.remove();
    // Komentarze HTML (bywa w nich konfiguracja/identyfikatory).
    const doc = root.ownerDocument || document;
    const walker = doc.createTreeWalker(root, 128 /* SHOW_COMMENT */);
    const comments = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) comments.push(n);
    for (const c of comments) c.remove();
    for (const el of [root, ...root.querySelectorAll('*')]) {
      if (!el.attributes) continue;
      for (const attr of [...el.attributes]) {
        const name = attr.name.toLowerCase();
        if (name.startsWith('on') || name === 'srcdoc' || name === 'nonce' || name === 'integrity') el.removeAttribute(attr.name);
        else if (/^(?:src|href|poster|data-src)$/.test(name) && /^data:/i.test(attr.value) && attr.value.length > 200) el.setAttribute(attr.name, tr('cxSnapDataRemoved'));
        else if (/^javascript:/i.test(attr.value.trim())) el.removeAttribute(attr.name);
      }
      const tag = el.tagName;
      if (tag === 'INPUT') {
        el.removeAttribute('value');
        el.removeAttribute('checked');
        if ((el.getAttribute('type') || '').toLowerCase() === 'password') el.setAttribute('data-ionscrape', tr('cxSnapPasswordRemoved'));
      } else if (tag === 'TEXTAREA') {
        el.textContent = '';
      } else if (tag === 'OPTION') {
        el.removeAttribute('selected');
      } else if (tag === 'SELECT') {
        el.removeAttribute('value');
      }
    }
  }

  function diagnosticSnapshot({ maxBytes = DIAG_DEFAULT_BYTES } = {}) {
    const clone = document.documentElement.cloneNode(true);
    sanitizeForDiagnostics(clone);
    const base = document.baseURI || global.location.href;
    absolutizeTree(clone, base);
    const header = `<!-- ${tr('cxSnapHeader', new Date().toISOString(), String(global.location.href)).replace(/--/g, '%2D%2D')} -->\n`;
    const full = clone.outerHTML;
    const limit = Math.max(4096, maxBytes - utf8Length(header) - 80);
    const t = truncateUtf8(full, limit);
    const html = header + t.text + (t.truncated ? `\n<!-- ${tr('cxSnapTruncated').replace(/--/g, '%2D%2D')} -->` : '');
    return { html, bytes: utf8Length(html), truncated: t.truncated, originalBytes: utf8Length(full), url: global.location.href, title: document.title || '' };
  }

  global.IonScrape.HtmlSnapshot = { snapshotDocument, snapshotElement, absolutizeTree, stripUnsafe, MAX_HTML_BYTES, diagnosticSnapshot, sanitizeForDiagnostics, truncateUtf8 };
})(window);
