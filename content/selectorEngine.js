/*
 * IonScrape — generator selektorów CSS/XPath dla wybranych elementów DOM.
 * Kolejność prób dla CSS: #id (jeśli unikalny) -> stabilna kombinacja klas
 * -> ścieżka nth-of-type, z wczesnym wyjściem gdy prefiks jest już unikalny.
 *
 * SHADOW DOM (otwarty): zwykły selektor CSS nie przechodzi przez granicę
 * shadow root, więc selektor elementu wewnątrz shadow DOM serializujemy jako
 * łańcuch segmentów rozdzielonych " >>> " (konwencja znana m.in. z
 * Puppeteera): "selektor-hosta >>> selektor-w-shadow-root". Każdy segment
 * jest zwykłym CSS-em liczonym w obrębie JEDNEGO drzewa (dokumentu albo
 * shadow root), a querySelectorAllDeep/querySelectorDeep rozwiązują łańcuch
 * krok po kroku przez host.shadowRoot. Selektor bez " >>> " działa dokładnie
 * jak dotąd (document.querySelectorAll). Zamknięte shadow rooty
 * (mode:"closed") są z definicji niedostępne i pozostają nieobsługiwane.
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};

  const SHADOW_SEP = ' >>> ';
  const SHADOW_SPLIT_RE = /\s*>>>\s*/;

  function isShadowRoot(node) {
    return !!node && node.nodeType === 11 && !!node.host;
  }

  function isDeep(selector) {
    return typeof selector === 'string' && selector.includes('>>>');
  }

  // Rodzic do budowania ścieżki: element albo shadow root (dla dzieci
  // najwyższego poziomu w shadow DOM, które nie mają parentElement).
  function parentForPath(node) {
    if (node.parentElement) return node.parentElement;
    return isShadowRoot(node.parentNode) ? node.parentNode : null;
  }

  // "Wspinaczka" w górę drzewa z przejściem przez granicę shadow (do hosta).
  function composedParent(node) {
    if (node.parentElement) return node.parentElement;
    const p = node.parentNode;
    return isShadowRoot(p) ? p.host : null;
  }

  // Czy `ancestor` zawiera `node`, także gdy `node` leży w (zagnieżdżonym)
  // shadow DOM potomka `ancestor`.
  function containsDeep(ancestor, node) {
    let n = node;
    while (n) {
      if (n === ancestor) return true;
      if (n.parentNode) n = isShadowRoot(n.parentNode) ? (n.parentNode === ancestor ? n.parentNode : n.parentNode.host) : n.parentNode;
      else n = null;
    }
    return false;
  }

  function queryAllIn(ctx, part) {
    if (part === ':scope') return ctx.nodeType === 1 ? [ctx] : [];
    return [...ctx.querySelectorAll(part)];
  }

  // Rozwiązuje selektor (także łańcuch " >>> ") od `root` (domyślnie
  // document). Rzuca wyjątkiem dla niepoprawnego CSS — jak querySelectorAll.
  function querySelectorAllDeep(selector, root) {
    const start = root || document;
    if (!isDeep(selector)) {
      if (selector === ':scope') return start.nodeType === 1 ? [start] : [];
      return [...start.querySelectorAll(selector)];
    }
    const parts = selector.split(SHADOW_SPLIT_RE).filter(Boolean);
    let contexts = [start];
    for (let i = 0; i < parts.length; i++) {
      const found = [];
      const seen = new Set();
      for (const ctx of contexts) {
        for (const el of queryAllIn(ctx, parts[i])) {
          if (!seen.has(el)) {
            seen.add(el);
            found.push(el);
          }
        }
      }
      if (i === parts.length - 1) return found;
      contexts = found.map((el) => el.shadowRoot).filter(Boolean);
      if (!contexts.length) return [];
    }
    return [];
  }

  function querySelectorDeep(selector, root) {
    const start = root || document;
    if (!isDeep(selector)) {
      if (selector === ':scope') return start.nodeType === 1 ? start : null;
      return start.querySelector(selector);
    }
    return querySelectorAllDeep(selector, start)[0] || null;
  }

  // Wszystkie elementy poddrzewa, łącznie z zawartością otwartych shadow
  // rootów (do automatycznego wykrywania list). `limit` chroni przed
  // gigantycznymi stronami.
  function collectElementsDeep(root, limit = 30000) {
    const out = [];
    const stack = [root || document.body];
    while (stack.length && out.length < limit) {
      const node = stack.pop();
      const children = node.children ? [...node.children] : [];
      for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
      if (node.nodeType === 1) {
        out.push(node);
        if (node.shadowRoot) stack.push(node.shadowRoot);
      }
    }
    return out;
  }

  function isUnique(selector, root) {
    try {
      return (root || document).querySelectorAll(selector).length === 1;
    } catch {
      return false;
    }
  }

  function countDeep(selector) {
    try {
      return querySelectorAllDeep(selector, document).length;
    } catch {
      return -1;
    }
  }

  // Odrzuca klasy generowane (hashowe / CSS-in-JS), np. "sc-a1b2c3", "css-9x8k2".
  function isStableClassName(cls) {
    if (!cls || cls.length <= 1) return false;
    const looksHashed = /\d/.test(cls) && /[a-z]/i.test(cls) && /^[a-z0-9_-]{6,}$/i.test(cls);
    const looksUtility = /^(col|row|mt|mb|pt|pb|p|m|w|h)-\d/.test(cls);
    if (looksHashed && !looksUtility) return false;
    return true;
  }

  function buildClassSelector(node) {
    const stable = [...(node.classList || [])].filter(isStableClassName);
    if (!stable.length) return null;
    return node.tagName.toLowerCase() + stable.map((c) => `.${CSS.escape(c)}`).join('');
  }

  // Selektor CSS w obrębie JEDNEGO drzewa (dokument albo shadow root).
  // `scope` = kontener (element) dla selektorów relatywnych, albo null.
  function cssInTree(el, scope, treeRoot) {
    // Skrót przez #id TYLKO dla selektorów niescope'owanych (pojedynczy,
    // "globalny" element, np. przycisk paginacji). Wewnątrz kontenera listy
    // (scope podany) strony bardzo często nadają unikalne id KAŻDEJ instancji
    // (np. id="product-1234"), więc użycie id złapałoby tylko JEDEN element
    // zamiast generalizować na całą listę — dlatego tu je pomijamy (tak samo
    // jak od zawsze robi to getXPath poniżej).
    if (!scope && el.id && isUnique(`#${CSS.escape(el.id)}`, treeRoot)) {
      return `#${CSS.escape(el.id)}`;
    }
    const uniqRoot = scope || treeRoot;
    const stopAt = scope || (treeRoot === document ? document.documentElement : treeRoot);
    const path = [];
    let node = el;

    while (node && node !== stopAt) {
      const parent = parentForPath(node);
      if (!parent) break;
      const classSel = buildClassSelector(node);
      if (classSel) {
        const candidate = [classSel, ...path].join(' > ');
        if (isUnique(candidate, uniqRoot)) return candidate;
      }
      let tag = node.tagName.toLowerCase();
      const sameTag = [...parent.children].filter((c) => c.tagName === node.tagName);
      if (sameTag.length > 1) {
        tag += `:nth-of-type(${sameTag.indexOf(node) + 1})`;
      }
      path.unshift(tag);
      const joined = path.join(' > ');
      if (isUnique(joined, uniqRoot)) return joined;
      node = parent;
    }
    return path.join(' > ');
  }

  function getCssSelector(el, root) {
    const scope = root && root !== document ? root : null;
    const tree = el.getRootNode ? el.getRootNode() : document;
    // Element w shadow DOM, a zakres (jeśli jest) leży poza tym shadow root:
    // selektor = (selektor hosta) >>> (selektor w shadow root).
    if (isShadowRoot(tree) && !(scope && scope.getRootNode && scope.getRootNode() === tree)) {
      const host = tree.host;
      const inner = cssInTree(el, null, tree);
      const hostSel = scope && host === scope ? ':scope' : getCssSelector(host, scope);
      return `${hostSel}${SHADOW_SEP}${inner}`;
    }
    return cssInTree(el, scope, tree && tree.nodeType === 9 ? tree : document);
  }

  // Buduje selektor kontenera listy, który MUSI pasować dokładnie do
  // `expectedCount` elementów (czyli do całej wykrytej listy, nie tylko do
  // klikniętego elementu). Trzy próby, od najbardziej przenośnej:
  //   1) krótka kombinacja stabilnych klas, zwalidowana GLOBALNIE — najlepsza,
  //      bo przetrwa nawet przebudowę okalającej struktury strony;
  //   2) ta sama kombinacja klas, ale zwalidowana W OBRĘBIE RODZICA
  //      (parent > dziecko) — broni przed sytuacją częstą na stronach
  //      CSS-in-JS, gdzie TEN SAM hash klasy bywa przydzielony zupełnie
  //      niepowiązanym elementom gdzie indziej na stronie (bo hash zależy od
  //      wyliczonych reguł stylu, nie od tożsamości komponentu) — walidacja
  //      globalna fałszywie odrzuciłaby wtedy dobry, krótki selektor;
  //   3) czysto pozycyjny fallback (sam tag), też scope'owany do rodzica.
  function buildRepeatableSelector(el, expectedCount) {
    const tag = el.tagName.toLowerCase();
    const stable = [...(el.classList || [])].filter(isStableClassName);
    // Dla elementu w shadow DOM kandydaci są liczeni w obrębie jego shadow
    // root, poprzedzeni selektorem hosta (patrz komentarz na górze pliku).
    const tree = el.getRootNode ? el.getRootNode() : document;
    const prefix = isShadowRoot(tree) ? getCssSelector(tree.host) + SHADOW_SEP : '';

    for (let n = stable.length; n >= 1; n--) {
      const sel = prefix + tag + stable.slice(0, n).map((c) => `.${CSS.escape(c)}`).join('');
      if (countDeep(sel) === expectedCount) return sel;
    }

    const parent = el.parentElement;
    if (parent) {
      const parentSelector = getCssSelector(parent);
      for (let n = stable.length; n >= 0; n--) {
        const childPart = tag + stable.slice(0, n).map((c) => `.${CSS.escape(c)}`).join('');
        const full = `${parentSelector} > ${childPart}`;
        if (countDeep(full) === expectedCount) return full;
      }
      return `${parentSelector} > ${tag}`;
    }

    return prefix + tag;
  }

  // Jeśli selektor policzony normalnie nie pasuje do całej wykrytej listy
  // (typowo: złapał się na id unikalne per-instancja, albo na hash klasy
  // kolidujący z niepowiązanymi elementami gdzie indziej na stronie),
  // podmienia go na wariant zweryfikowany przez buildRepeatableSelector.
  function ensureRepeatableSelector(selector, el, expectedCount) {
    const count = countDeep(selector);
    if (count === expectedCount) return selector;
    return buildRepeatableSelector(el, expectedCount);
  }

  // Czysto pozycyjny selektor (tag + nth-of-type), BEZ id/klas — używany jako
  // fallback przy weryfikacji pola na kolejnym elemencie listy, gdy selektor
  // klasowy z pierwszej instancji nie generalizuje się na inne (np. bo
  // pierwszy element ma dodatkową odznakę/wrapper zmieniającą jego klasy).
  // Pozycja w drzewie zwykle jest spójna między powtarzalnymi elementami
  // listy, nawet gdy klasy się różnią.
  function getScopedPositionalCss(container, el) {
    if (el === container) return ':scope';
    const segments = [];
    let path = [];
    let node = el;
    while (node && node !== container) {
      const parent = parentForPath(node);
      if (!parent) break;
      let tag = node.tagName.toLowerCase();
      const sameTag = [...parent.children].filter((c) => c.tagName === node.tagName);
      if (sameTag.length > 1) tag += `:nth-of-type(${sameTag.indexOf(node) + 1})`;
      path.unshift(tag);
      if (isShadowRoot(parent)) {
        // Granica shadow DOM: zamknij segment i kontynuuj od hosta.
        segments.unshift(path.join(' > '));
        path = [];
        node = parent.host;
        if (node === container) {
          segments.unshift(':scope');
          return segments.join(SHADOW_SEP);
        }
        continue;
      }
      node = parent;
    }
    if (path.length) segments.unshift(path.join(' > '));
    return segments.join(SHADOW_SEP);
  }

  // Selektor CSS relatywny do kontenera (dla pól wewnątrz elementów listy) —
  // działa jako container.querySelector(selector).
  function getScopedCssSelector(container, el) {
    if (el === container) return ':scope';
    return getCssSelector(el, container);
  }

  // XPath nie przechodzi przez granicę shadow DOM — dla elementu w shadow
  // root (poza drzewem zakresu) zwracamy null, a UI zostaje przy CSS.
  function getXPath(el, root) {
    const tree = el.getRootNode ? el.getRootNode() : document;
    const scopeTree = root && root !== document && root.getRootNode ? root.getRootNode() : document;
    if (isShadowRoot(tree) && tree !== scopeTree) return null;
    if (el.id && !root) return `//*[@id="${el.id}"]`;
    const parts = [];
    let node = el;
    const stopAt = root && root !== document ? root : document;
    while (node && node.nodeType === 1 && node !== stopAt) {
      let i = 1;
      let sib = node.previousElementSibling;
      while (sib) {
        if (sib.nodeName === node.nodeName) i++;
        sib = sib.previousElementSibling;
      }
      parts.unshift(`${node.nodeName.toLowerCase()}[${i}]`);
      node = node.parentElement;
    }
    return (root && root !== document ? './' : '/') + parts.join('/');
  }

  function getScopedXPath(container, el) {
    if (el === container) return '.';
    return getXPath(el, container);
  }

  function resolveXPath(expression, contextNode) {
    const result = document.evaluate(
      expression,
      contextNode || document,
      null,
      XPathResult.FIRST_ORDERED_NODE_TYPE,
      null
    );
    return result.singleNodeValue;
  }

  // Atrybuty niosące URL — dla nich zwracamy wersję ROZWIĄZANĄ do adresu
  // absolutnego (właściwość DOM), a nie surowy atrybut. Strony masowo używają
  // linków względnych (np. href="/pl/produkt/123"), które w eksporcie są
  // bezużyteczne, a w dociąganiu podstron (chrome.tabs.create) wręcz nie
  // działają. el.href/el.src rozwiązują je względem <base>/adresu strony.
  const URL_ATTRIBUTES = { href: 'href', src: 'src', action: 'action', poster: 'poster' };

  function extractValue(el, attribute) {
    if (!el) return null;
    if (!attribute || attribute === 'text') return el.textContent.trim();
    if (attribute === 'html') return el.innerHTML;

    const urlProp = URL_ATTRIBUTES[attribute];
    if (urlProp && el.hasAttribute(attribute)) {
      const resolved = el[urlProp];
      // Właściwość istnieje tylko na elementach, dla których dany atrybut ma
      // sens (np. .href na <a>/<link>, .src na <img>/<script>); w pozostałych
      // przypadkach spadamy do surowego atrybutu.
      if (typeof resolved === 'string' && resolved) return resolved;
    }
    return el.getAttribute(attribute);
  }

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  // Buduje bezpieczny (pre-escapowany) fragment HTML pokazujący znacznik
  // wskazanego elementu, z podświetleniem (<mark>) atrybutu id/class, na
  // podstawie którego zbudowano selektor CSS — żeby użytkownik widział,
  // "na czym" opiera się selektor, i mógł go świadomie poprawić ręcznie.
  // Zwraca gotowy do wstawienia przez innerHTML string (jedyny nieescapowany
  // znacznik to sam <mark>, dopisywany tu na sztywno, nie z danych strony).
  function buildHighlightedSnippet(el, maxLen = 400) {
    if (!el || !el.outerHTML) return '';
    const raw = el.outerHTML;

    let basis = null;
    if (el.id) basis = `id="${el.id}"`;
    else {
      const classAttr = el.getAttribute && el.getAttribute('class');
      if (classAttr) basis = `class="${classAttr}"`;
    }

    const idx = basis ? raw.indexOf(basis) : -1;
    let html;
    if (idx === -1) {
      const truncated = raw.length > maxLen ? raw.slice(0, maxLen) + '…' : raw;
      html = escapeHtml(truncated);
    } else {
      let before = raw.slice(0, idx);
      const match = raw.slice(idx, idx + basis.length);
      let after = raw.slice(idx + basis.length);
      // Przytnij długi kontekst przed/po, zachowując widoczne podświetlenie.
      if (before.length > maxLen / 2) before = '…' + before.slice(-Math.floor(maxLen / 2));
      if (after.length > maxLen / 2) after = after.slice(0, Math.floor(maxLen / 2)) + '…';
      html = escapeHtml(before) + '<mark>' + escapeHtml(match) + '</mark>' + escapeHtml(after);
    }
    return html;
  }

  global.IonScrape.Selector = {
    getCssSelector,
    getScopedCssSelector,
    getScopedPositionalCss,
    getXPath,
    getScopedXPath,
    resolveXPath,
    extractValue,
    buildHighlightedSnippet,
    buildRepeatableSelector,
    ensureRepeatableSelector,
    isUnique,
    SHADOW_SEP,
    isDeep,
    isShadowRoot,
    composedParent,
    parentForPath,
    containsDeep,
    querySelectorAllDeep,
    querySelectorDeep,
    collectElementsDeep,
  };
})(window);
