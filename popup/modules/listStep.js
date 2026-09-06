/*
 * IonScrape — krok 1: wskazanie kontenera listy (ręcznie lub automatycznie)
 * oraz ręczna korekta jego selektora.
 */
(function () {
  const P = window.IonPopup;
  const { MSG, state, els } = P;

  P.onPickContainer = async function onPickContainer() {
    P.setPicking('container', els.btnPickContainer);
    const res = await P.sendToTab({ type: MSG.START_PICK_CONTAINER });
    P.clearPicking(els.btnPickContainer);
    if (!res || res.cancelled) return;
    P.applyContainerResult(res);
  };

  P.onAutoDetect = async function onAutoDetect() {
    P.endPreviewListHighlight({ silent: true });
    els.btnAutoDetect.disabled = true;
    els.btnAutoDetect.textContent = 'Skanowanie strony…';
    const res = await P.sendToTab({ type: MSG.AUTO_DETECT_LISTS });
    els.btnAutoDetect.disabled = false;
    els.btnAutoDetect.textContent = '🔎 Wykryj automatycznie';
    P.renderAutoDetectResults((res && res.candidates) || []);
  };

  P.renderAutoDetectResults = function renderAutoDetectResults(candidates) {
    els.autoDetectResults.style.display = '';
    if (!candidates.length) {
      els.autoDetectResults.innerHTML =
        '<div class="ion-muted">Nie znaleziono żadnych powtarzalnych list na tej stronie. Wskaż listę ręcznie.</div>';
      return;
    }
    els.autoDetectResults.innerHTML = candidates
      .map(
        (c, i) => `
        <button type="button" class="ion-auto-detect-candidate" data-idx="${i}">
          <span class="count">${c.matchCount} elementów</span> — <code>${P.escapeHtml(c.itemSelector)}</code>
          <span class="sample">${P.escapeHtml(c.sampleText || '(brak tekstu)')}</span>
        </button>`
      )
      .join('');
    els.autoDetectResults.querySelectorAll('.ion-auto-detect-candidate').forEach((btn, i) => {
      // Podgląd na żywo: najechanie na kandydata podświetla go na stronie,
      // żeby było widać, co się właśnie wybiera, JESZCZE PRZED kliknięciem.
      btn.addEventListener('mouseenter', () => {
        P.previewListHighlight({
          itemSelector: candidates[i].itemSelector,
          selectorType: 'css',
        });
      });
      btn.addEventListener('focus', () => {
        P.previewListHighlight({ itemSelector: candidates[i].itemSelector, selectorType: 'css' });
      });
      btn.addEventListener('mouseleave', () => P.endPreviewListHighlight());
      btn.addEventListener('blur', () => P.endPreviewListHighlight());

      btn.addEventListener('click', () => {
        P.endPreviewListHighlight({ silent: true });
        P.applyContainerResult(candidates[i]);
        els.autoDetectResults.style.display = 'none';
        els.autoDetectResults.innerHTML = '';
      });
    });
  };

  P.applyContainerResult = function applyContainerResult(res) {
    state.recipe.list = {
      itemSelector: res.itemSelector,
      itemSelectorXPath: res.itemSelectorXPath,
      selectorType: 'css',
      matchCount: res.matchCount,
      snippetHtml: res.snippetHtml || '',
    };
    els.recipeHealth.textContent = '';
    P.renderListSummary();
    els.fieldsCard.style.display = '';
    els.paginationCard.style.display = '';
    els.runCard.style.display = '';
    P.saveDraft();
    P.refreshListHighlight();
  };

  P.renderListSummary = function renderListSummary() {
    const l = state.recipe.list;
    if (!l) {
      els.listSummary.textContent = 'Nie wybrano jeszcze listy elementów do zebrania.';
      els.listSelectorRow.style.display = 'none';
      P.renderSnippet(els.listSnippetDetails, els.listSnippetCode, '');
      return;
    }
    els.listSummary.textContent =
      'Kontener listy (możesz poprawić selektor ręcznie, np. gdy strona jest dynamiczna):';
    els.listSelectorRow.style.display = '';
    els.listSelectorInput.value = P.listSelectorValue();
    els.btnListToggleXpath.textContent = l.selectorType.toUpperCase();
    els.listMatchCount.textContent = `Dopasowań: ${l.matchCount}`;
    P.renderSnippet(els.listSnippetDetails, els.listSnippetCode, l.snippetHtml);
  };

  // Przelicza liczbę dopasowań po ręcznej korekcie selektora kontenera.
  P.recountListMatches = async function recountListMatches() {
    const l = state.recipe.list;
    if (!l) return;
    const res = await P.sendToTab({
      type: MSG.COUNT_MATCHES,
      list: { itemSelector: P.listSelectorValue(), selectorType: l.selectorType },
    });
    l.matchCount = res && !res.error ? res.count : 0;
    els.listMatchCount.textContent = res && res.error ? 'Nieprawidłowy selektor' : `Dopasowań: ${l.matchCount}`;
    els.listSelectorInput.classList.toggle('ion-selector-invalid', !!(res && res.error));
    P.refreshListHighlight();
  };
})();
