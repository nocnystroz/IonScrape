/*
 * IonScrape — krok 3: paginacja (przycisk „Następna”/„Pokaż więcej”
 * albo infinite scroll).
 */
(function () {
  const P = window.IonPopup;
  const { MSG, state, els } = P;

  P.onPickPagination = async function onPickPagination() {
    P.setPicking('pagination', els.btnPickPagination);
    const res = await P.sendToTab({ type: MSG.START_PICK_PAGINATION });
    P.clearPicking(els.btnPickPagination);
    if (!res || res.cancelled) return;
    P.applyPaginationResult(res);
  };

  P.applyPaginationResult = function applyPaginationResult(res) {
    const p = state.recipe.pagination;
    p.selector = res.selector;
    p.selectorXPath = res.selectorXPath;
    p.selectorType = 'css';
    p.snippetHtml = res.snippetHtml || '';
    els.paginationNextSummary.textContent = `Wybrano: „${res.preview}”`;
    P.renderPaginationSelectorRow();
    P.saveDraft();
  };

  P.renderPaginationSelectorRow = function renderPaginationSelectorRow() {
    const p = state.recipe.pagination;
    if (!p.selector && !p.selectorXPath) {
      els.paginationSelectorRow.style.display = 'none';
      P.renderSnippet(els.paginationSnippetDetails, els.paginationSnippetCode, '');
      return;
    }
    els.paginationSelectorRow.style.display = '';
    els.paginationSelectorInput.value = P.paginationSelectorValue();
    els.btnPaginationToggleXpath.textContent = p.selectorType.toUpperCase();
    P.renderSnippet(els.paginationSnippetDetails, els.paginationSnippetCode, p.snippetHtml);
  };
})();
