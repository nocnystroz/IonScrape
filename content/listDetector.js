/*
 * IonScrape — wykrywanie kontenera listy (relacja rodzic-dziecko).
 * Po kliknięciu przykładowego elementu szuka najbliższego przodka, który ma
 * co najmniej jednego "rodzeństwa" o tej samej sygnaturze klas/tagu —
 * to on staje się powtarzalnym elementem listy (itemSelector).
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};

  function classSignature(el) {
    const classes = [...(el.classList || [])].sort().join('.');
    return `${el.tagName}|${classes}`;
  }

  // Rodzeństwo szukamy wśród dzieci rodzica — rodzicem może być też shadow
  // root (dzieci najwyższego poziomu w shadow DOM nie mają parentElement),
  // a wspinając się wyżej przechodzimy przez granicę shadow do hosta.
  function siblingParent(node) {
    if (node.parentElement) return node.parentElement;
    const p = node.parentNode;
    return p && p.nodeType === 11 && p.host ? p : null;
  }

  function climb(node) {
    if (node.parentElement) return node.parentElement;
    const p = node.parentNode;
    return p && p.nodeType === 11 && p.host ? p.host : null;
  }

  function inferContainer(sampleEl, maxDepth = 6) {
    let node = sampleEl;
    let depth = 0;
    while (node && depth < maxDepth) {
      const parent = siblingParent(node);
      if (!parent) break;
      const sig = classSignature(node);
      const siblings = [...parent.children].filter((c) => classSignature(c) === sig);
      if (siblings.length >= 2) {
        return { itemEl: node, matches: siblings };
      }
      node = climb(node);
      depth++;
    }
    return { itemEl: sampleEl, matches: [sampleEl] };
  }

  // ---------- Ranking kandydatów auto-wykrywania (v0.1.47) ----------
  //
  // Dawniej: liczba dopasowań + 5 za dzieci — menu i stopki (dużo krótkich
  // linków) wygrywały z kartami produktów. Teraz:
  //  - kara za położenie w nawigacji / nagłówku / stopce / bocznym pasku,
  //  - premia za „kartę”: link + obraz + dłuższy tekst w elemencie,
  //  - kara za pozycje z samym krótkim linkiem (typowe menu),
  //  - premia za powierzchnię na ekranie (gdy przeglądarka ją zna).
  const CHROME_TAGS = new Set(['NAV', 'HEADER', 'FOOTER', 'ASIDE']);
  const CHROME_ROLES = new Set(['navigation', 'banner', 'contentinfo', 'menu', 'menubar', 'complementary']);

  function inPageChrome(el) {
    for (let n = el, depth = 0; n && n.nodeType === 1 && depth < 25; n = climb(n), depth++) {
      if (CHROME_TAGS.has(n.tagName)) return true;
      const role = n.getAttribute && n.getAttribute('role');
      if (role && CHROME_ROLES.has(role)) return true;
    }
    return false;
  }

  function itemText(el) {
    return String((el && el.textContent) || '').trim().replace(/\s+/g, ' ');
  }

  function itemFeatures(el) {
    const q = (sel) => {
      try {
        return !!(el.matches(sel) || el.querySelector(sel));
      } catch {
        return false;
      }
    };
    const text = itemText(el);
    let area = 0;
    try {
      const r = el.getBoundingClientRect();
      area = Math.max(0, r.width) * Math.max(0, r.height);
    } catch {
      area = 0;
    }
    return { hasLink: q('a[href]'), hasImage: q('img, picture, svg image'), textLen: text.length, children: el.children.length, area };
  }

  // Wynik kandydata: { score, features }. `matches` = elementy listy.
  function scoreCandidate(itemEl, matches) {
    const sample = (matches || [itemEl]).slice(0, 5);
    const feats = sample.map(itemFeatures);
    const share = (k) => feats.filter((f) => f[k]).length / feats.length;
    const avgText = feats.reduce((a, f) => a + f.textLen, 0) / feats.length;
    const avgArea = feats.reduce((a, f) => a + f.area, 0) / feats.length;
    const count = (matches || []).length;
    let score = Math.min(count, 60);
    if (itemEl.children.length > 0) score += 5;
    const link = share('hasLink') >= 0.6;
    const image = share('hasImage') >= 0.6;
    if (link) score += 6;
    if (image) score += 10;
    if (avgText >= 25) score += 8;
    if (link && image && avgText >= 15) score += 12; // „karta”: link + obraz + tekst
    if (avgArea > 0) score += Math.min(15, Math.round(Math.sqrt(avgArea) / 20));
    // Menu: same krótkie linki bez obrazów.
    if (link && !image && avgText < 18 && feats.every((f) => f.children <= 1)) score -= 15;
    const pageChrome = inPageChrome(itemEl);
    if (pageChrome) score -= 40;
    return { score, features: { link, image, avgText: Math.round(avgText), chrome: pageChrome } };
  }

  // 2–3 przykładowe pozycje listy do etykiety kandydata (bez selektora).
  function sampleItems(matches, n = 3, maxLen = 32) {
    const out = [];
    for (const el of matches || []) {
      if (out.length >= n) break;
      const text = itemText(el);
      if (!text) continue;
      out.push(text.length > maxLen ? `${text.slice(0, maxLen - 1)}…` : text);
    }
    return out;
  }

  global.IonScrape.ListDetector = { inferContainer, classSignature, scoreCandidate, sampleItems, inPageChrome };
})(window);
