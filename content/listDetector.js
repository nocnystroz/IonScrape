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

  global.IonScrape.ListDetector = { inferContainer, classSignature };
})(window);
