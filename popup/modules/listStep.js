/*
 * IonScrape — krok 1: wskazanie kontenera listy (ręcznie lub automatycznie)
 * oraz ręczna korekta jego selektora.
 */
(function () {
  const P = window.IonPopup;
  const { MSG, state, els } = P;
  const t = (k, ...a) => IonScrape.t(k, ...a);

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
    els.btnAutoDetect.textContent = t('ppScanning');
    const res = await P.sendToTab({ type: MSG.AUTO_DETECT_LISTS });
    els.btnAutoDetect.disabled = false;
    els.btnAutoDetect.textContent = t('ppAutoDetect');
    P.renderAutoDetectResults((res && res.candidates) || []);
  };

  P.renderAutoDetectResults = function renderAutoDetectResults(candidates) {
    els.autoDetectResults.style.display = '';
    if (!candidates.length) {
      els.autoDetectResults.innerHTML = `<div class="ion-muted">${P.escapeHtml(t('ppNoListsFound'))}</div>`;
      return;
    }
    // Etykieta dla człowieka (v0.1.47): liczba + 2–3 przykładowe pozycje;
    // selektor CSS tylko jako drugorzędny szczegół (mniejszy, na końcu).
    els.autoDetectResults.innerHTML = candidates
      .map((c, i) => {
        const samples = Array.isArray(c.samples) && c.samples.length ? c.samples : [c.sampleText || t('ppNoText')];
        const quoted = samples.map((x) => t('ppCandidateQuote', x)).join(' · ');
        const best = i === 0 && !c.inChrome ? ` <span class="ion-chip" data-tone="done">${P.escapeHtml(t('ppCandidateBest'))}</span>` : '';
        const nav = c.inChrome ? ` <span class="ion-chip" data-tone="off">${P.escapeHtml(t('ppCandidateNav'))}</span>` : '';
        return `
        <button type="button" class="ion-auto-detect-candidate" data-idx="${i}" aria-label="${P.escapeAttr(t('ppCandidateAria', IonScrape.plural('cntItem', c.matchCount), samples.join(', ')))}">
          <span class="count">${P.escapeHtml(IonScrape.plural('cntItem', c.matchCount))}</span>${best}${nav}
          <span class="sample">${P.escapeHtml(quoted)}</span>
          <code class="ion-candidate-selector">${P.escapeHtml(c.itemSelector)}</code>
        </button>`;
      })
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
    // F1 (v0.1.47): od razu propozycje kolumn do zatwierdzenia (nic nie dodaje się samo).
    if (P.hideFieldSuggest) P.hideFieldSuggest();
    if (P.suggestFields) P.suggestFields();
    if (P.renderSaveRecipeRow) P.renderSaveRecipeRow();
  };

  P.renderListSummary = function renderListSummary() {
    const l = state.recipe.list;
    if (!l) {
      els.listSummary.textContent = t('ppListNone');
      els.listSelectorRow.style.display = 'none';
      P.renderSnippet(els.listSnippetDetails, els.listSnippetCode, '');
      return;
    }
    const isStruct = l.selectorType === 'struct';
    els.listSummary.textContent = isStruct
      ? state.recipe.source === 'endpoint'
        ? IonScrape.t('sdEndpointListSummary')
        : l.itemSelector === '@page'
        ? IonScrape.t('sdListPageSummary')
        : IonScrape.t('sdListSummary')
      : t('ppListContainer');
    els.listSelectorRow.style.display = '';
    els.listSelectorInput.value = P.listSelectorValue();
    // Lista ze struktury: przełącznik CSS/XPath nie dotyczy (ścieżka zamiast selektora).
    els.btnListToggleXpath.textContent = isStruct ? '🧬' : l.selectorType.toUpperCase();
    els.btnListToggleXpath.disabled = isStruct;
    els.listSelectorInput.readOnly = state.recipe.source === 'endpoint';
    els.listMatchCount.textContent = t('ppMatchCount', l.matchCount);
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
    els.listMatchCount.textContent = res && res.error ? t('ppInvalidSelector') : t('ppMatchCount', l.matchCount);
    els.listSelectorInput.classList.toggle('ion-selector-invalid', !!(res && res.error));
    P.refreshListHighlight();
  };

  // ---------- Ramki (iframe) ----------
  //
  // Lista ramek karty, do których wtyczka ma dostęp (Chrome wstrzykuje
  // tylko do ramek z zatwierdzonych domen). Wybrana ramka obowiązuje dla
  // wskazywania elementów, podglądu i uruchomienia; w przepisie zapisujemy
  // jej OPIS (origin + ścieżka), bo frameId zmienia się po przeładowaniu.

  P.refreshFrames = async function refreshFrames() {
    if (!state.tab) return;
    let results = [];
    try {
      results = await chrome.scripting.executeScript({
        target: { tabId: state.tab.id, allFrames: true },
        func: IonScrape.Frames.probe,
      });
    } catch {
      results = [];
    }
    // Tryb „wszystkie strony” (v0.1.48): tylko ramki z domen jawnie zatwierdzonych.
    state.frames = await IonScrape.Permissions.filterFrames(IonScrape.Frames.fromInjectionResults(results));
    els.frameStatus.textContent = '';
    if (state.recipe.frame) {
      const id = IonScrape.Frames.pick(state.recipe.frame, state.frames);
      if (id === null) {
        state.frameId = 0;
        els.frameStatus.textContent = t('ppFrameNotFound', state.recipe.frame.url);
      } else state.frameId = id;
    } else {
      state.frameId = 0;
    }
    P.renderFrameSelect();
    if (P.renderCaptureFrameSelect) P.renderCaptureFrameSelect(); // karta „Zrzuty ekranu i druk”
    if (P.renderQuickFrameSelect) P.renderQuickFrameSelect(); // karta „Szybkie wyciąganie”
    if (P.renderStructCard) P.renderStructCard(); // karta „Dane strukturalne”
  };

  P.renderFrameSelect = function renderFrameSelect() {
    const frames = state.frames || [];
    const show = frames.length > 1 || !!state.recipe.frame;
    els.frameRow.style.display = show ? '' : 'none';
    if (!show) return;
    const list = frames.length ? frames : [{ frameId: 0, index: 0 }];
    els.frameSelect.innerHTML = list
      .map((f) => `<option value="${f.frameId}">${P.escapeHtml(IonScrape.Frames.label(f))}</option>`)
      .join('');
    els.frameSelect.value = String(state.frameId || 0);
  };

  P.onFrameChange = async function onFrameChange() {
    const newId = parseInt(els.frameSelect.value, 10) || 0;
    if (newId === state.frameId) return;
    // Schowaj podświetlenie w poprzedniej ramce, zanim przełączymy cel.
    P.sendToTab({ type: MSG.SET_LIST_HIGHLIGHT, list: null });
    state.frameId = newId;
    const info = (state.frames || []).find((f) => f.frameId === newId);
    state.recipe.frame = IonScrape.Frames.descriptor(info);
    els.frameStatus.textContent = newId
      ? t('ppFrameActive')
      : '';
    await P.ensureContentInjected();
    P.saveDraft();
    P.refreshListHighlight();
    P.schedulePreview();
  };
})();
