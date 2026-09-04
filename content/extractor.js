/*
 * IonScrape — silnik ekstrakcji: dla danego przepisu (recipe) zbiera
 * wszystkie pasujące elementy listy i wyciąga z nich wartości pól.
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};

  function resolveList(recipe) {
    if (!recipe.list || !recipe.list.itemSelector) return [];
    if (recipe.list.selectorType === 'xpath') {
      try {
        const result = document.evaluate(
          recipe.list.itemSelector,
          document,
          null,
          XPathResult.ORDERED_NODE_SNAPSHOT_TYPE,
          null
        );
        const nodes = [];
        for (let i = 0; i < result.snapshotLength; i++) nodes.push(result.snapshotItem(i));
        return nodes;
      } catch {
        return [];
      }
    }
    try {
      return [...document.querySelectorAll(recipe.list.itemSelector)];
    } catch {
      return [];
    }
  }

  function resolveFieldElement(container, field) {
    if (field.selectorType === 'xpath') {
      try {
        return global.IonScrape.Selector.resolveXPath(field.selector, container);
      } catch {
        return null;
      }
    }
    if (!field.selector || field.selector === ':scope') return container;
    try {
      return container.querySelector(field.selector);
    } catch {
      return null;
    }
  }

  // Zwraca tablicę obiektów { [field.name]: wartość } dla bieżącego stanu DOM.
  function extractCurrentPage(recipe) {
    const items = resolveList(recipe);
    const fields = recipe.fields || [];
    return items.map((item) => {
      const row = {};
      for (const field of fields) {
        const el = resolveFieldElement(item, field);
        row[field.name] = global.IonScrape.Selector.extractValue(el, field.attribute);
      }
      return row;
    });
  }

  function rowFingerprint(row, keyFields) {
    const keys = keyFields && keyFields.length ? keyFields : Object.keys(row);
    return keys.map((k) => String(row[k] ?? '')).join('||');
  }

  global.IonScrape.Extractor = { resolveList, resolveFieldElement, extractCurrentPage, rowFingerprint };
})(window);
