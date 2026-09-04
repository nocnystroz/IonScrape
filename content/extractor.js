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

  // Proste, deterministyczne czyszczenie/transformacja wartości pola —
  // stosowane PO wyciągnięciu wartości z DOM, przed umieszczeniem jej w
  // wierszu. Żadnego AI, wszystko lokalne i przewidywalne.
  function applyTransform(value, transform) {
    if (value == null || !transform) return value;
    let v = String(value);
    if (transform.stripHtml) v = v.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
    if (transform.findReplace && transform.findReplace.find) {
      const { find, replace, isRegex } = transform.findReplace;
      try {
        v = isRegex ? v.replace(new RegExp(find, 'g'), replace || '') : v.split(find).join(replace || '');
      } catch {
        // Niepoprawne wyrażenie regularne — zostaw wartość bez zmian zamiast wywalać całą ekstrakcję.
      }
    }
    if (transform.trim) v = v.trim();
    return v;
  }

  // Zwraca tablicę obiektów { [field.name]: wartość } dla bieżącego stanu DOM.
  function extractCurrentPage(recipe) {
    const items = resolveList(recipe);
    const fields = recipe.fields || [];
    return items.map((item) => {
      const row = {};
      for (const field of fields) {
        const el = resolveFieldElement(item, field);
        const raw = global.IonScrape.Selector.extractValue(el, field.attribute);
        row[field.name] = applyTransform(raw, field.transform);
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
