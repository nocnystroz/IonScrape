/*
 * IonScrape — rozwijane drzewo JSON w panelu (v0.1.40): dane strukturalne
 * strony i przechwycone odpowiedzi JSON.
 *
 * Bezpieczeństwo: dane pochodzą ze strony (niezaufane) — węzły budujemy
 * przez createElement + textContent, NIGDY innerHTML. Dzieci renderują się
 * leniwie (po rozwinięciu) i porcjami (maks. 200 naraz), więc duży JSON nie
 * zawiesza panelu. Wyszukiwanie: StructData.searchJson (klucze i wartości).
 */
(function () {
  const P = window.IonPopup;
  const t = (...a) => IonScrape.t(...a);
  const CHUNK = 200;

  function SD() {
    return IonScrape.StructData;
  }

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = String(text);
    return e;
  }

  function valueClass(v) {
    if (v === null) return 'jt-null';
    if (Array.isArray(v)) return 'jt-array';
    return `jt-${typeof v}`;
  }

  function keyLabel(seg) {
    if (!seg) return '$';
    if (seg.index !== undefined) return `[${seg.index}]`;
    return String(seg.key);
  }

  // opts: { onSelect(segments, value), expandDepth, rootLabel }
  function render(container, value, opts = {}) {
    container.textContent = '';
    const state = { selected: null, onSelect: opts.onSelect || (() => {}) };
    const root = el('div', 'jt-root');
    container.appendChild(root);
    root.appendChild(nodeFor(state, opts.rootLabel || null, value, [], 0, opts.expandDepth === undefined ? 1 : opts.expandDepth));
    return {
      selectPath(segments) {
        state.onSelect(segments, SD().resolveSegments(value, segments).values[0]);
      },
    };
  }

  function nodeFor(state, label, value, segs, depth, expandDepth) {
    const wrap = el('div', 'jt-node');
    const line = el('div', 'jt-line');
    wrap.appendChild(line);
    const isContainer = value !== null && typeof value === 'object';
    const toggle = el('span', 'jt-toggle', isContainer ? '▸' : ' ');
    line.appendChild(toggle);
    const keyEl = el('span', 'jt-key', label === null ? (segs.length ? keyLabel(segs[segs.length - 1]) : '$') : label);
    line.appendChild(keyEl);
    line.appendChild(el('span', 'jt-sep', ': '));
    const valEl = el('span', `jt-val ${valueClass(value)}`, SD().previewText(value, 120));
    line.appendChild(valEl);
    if (typeof value === 'string') valEl.title = value.slice(0, 2000);

    const pick = (e) => {
      e.stopPropagation();
      if (state.selected) state.selected.classList.remove('jt-selected');
      state.selected = line;
      line.classList.add('jt-selected');
      state.onSelect(segs, value);
    };
    keyEl.addEventListener('click', pick);
    valEl.addEventListener('click', pick);

    if (isContainer) {
      const kids = el('div', 'jt-children');
      kids.hidden = true;
      wrap.appendChild(kids);
      let rendered = false;
      const expand = () => {
        if (!rendered) {
          rendered = true;
          renderChildren(state, kids, value, segs, depth, expandDepth);
        }
        kids.hidden = !kids.hidden;
        toggle.textContent = kids.hidden ? '▸' : '▾';
      };
      toggle.addEventListener('click', (e) => {
        e.stopPropagation();
        expand();
      });
      if (depth < expandDepth) expand();
    }
    return wrap;
  }

  function renderChildren(state, kids, value, segs, depth, expandDepth) {
    const entries = Array.isArray(value)
      ? value.map((v, i) => [{ index: i }, v])
      : Object.keys(value)
          .filter((k) => !SD().isForbiddenKey(k))
          .map((k) => [{ key: k }, value[k]]);
    let offset = 0;
    const more = el('button', 'ion-btn secondary jt-more');
    more.type = 'button';
    const step = () => {
      const slice = entries.slice(offset, offset + CHUNK);
      for (const [seg, v] of slice) kids.insertBefore(nodeFor(state, null, v, [...segs, seg], depth + 1, expandDepth), more.parentNode ? more : null);
      offset += slice.length;
      if (offset < entries.length) {
        more.textContent = t('sdTreeMore', entries.length - offset);
        if (!more.parentNode) kids.appendChild(more);
      } else if (more.parentNode) more.remove();
    };
    more.addEventListener('click', (e) => {
      e.stopPropagation();
      step();
    });
    step();
  }

  // Lista wyników wyszukiwania (ścieżka + podgląd); klik = wybór węzła.
  function renderSearch(container, value, query, onSelect) {
    container.textContent = '';
    const results = SD().searchJson(value, query, { maxResults: 200 });
    container.appendChild(el('div', 'ion-muted', results.length ? t('sdSearchResults', results.length) : t('sdSearchNone')));
    const list = el('div', 'jt-search');
    for (const r of results) {
      const row = el('div', 'jt-line jt-search-hit');
      row.appendChild(el('span', 'jt-key', r.path || '$'));
      row.appendChild(el('span', 'jt-sep', ' = '));
      row.appendChild(el('span', 'jt-val', r.preview));
      row.addEventListener('click', () => {
        for (const x of list.querySelectorAll('.jt-selected')) x.classList.remove('jt-selected');
        row.classList.add('jt-selected');
        onSelect(r.segments, SD().resolveSegments(value, r.segments).values[0]);
      });
      list.appendChild(row);
    }
    container.appendChild(list);
    return results;
  }

  P.JsonTree = { render, renderSearch };
})();
