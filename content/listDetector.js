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

  function inferContainer(sampleEl, maxDepth = 6) {
    let node = sampleEl;
    let depth = 0;
    while (node && node.parentElement && depth < maxDepth) {
      const sig = classSignature(node);
      const siblings = [...node.parentElement.children].filter((c) => classSignature(c) === sig);
      if (siblings.length >= 2) {
        return { itemEl: node, matches: siblings };
      }
      node = node.parentElement;
      depth++;
    }
    return { itemEl: sampleEl, matches: [sampleEl] };
  }

  global.IonScrape.ListDetector = { inferContainer, classSignature };
})(window);
