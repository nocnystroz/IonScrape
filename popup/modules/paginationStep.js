/*
 * IonScrape — krok 3: paginacja. Tryby:
 *  - "click-next"      klikaj „Następna”/„Pokaż więcej” — działa zarówno
 *                      dla aktualizacji w miejscu (AJAX), jak i dla PRAWDZIWEGO
 *                      przeładowania strony (service worker kontynuuje na
 *                      nowym adresie);
 *  - "next-href"       podążaj za adresem (href) przycisku „Następna” —
 *                      karta przechodzi pod ten adres, a ekstrakcja powtarza
 *                      się po załadowaniu (fallback: <link rel="next">);
 *  - "url-pattern"     wzorzec adresu z licznikiem, np. ?page={n} od/do/krok;
 *  - "infinite-scroll" przewijanie do końca strony.
 * Limity (maks. stron, odstęp, timeout), wykrywanie pętli i deduplikacja
 * są wspólne dla wszystkich trybów — patrz background/taskRunner.js.
 */
(function () {
  const P = window.IonPopup;
  const { MSG, state, els } = P;
  const UrlPattern = IonScrape.UrlPattern;
  const t = (k, ...a) => IonScrape.t(k, ...a);

  // Tryb paginacji → klucz opisu w _locales (napis pobierany przy renderze).
  const MODE_HINTS = {
    'click-next': 'ppPagHintClick',
    'next-href': 'ppPagHintHref',
    'url-pattern': 'ppPagHintPattern',
    'infinite-scroll': 'ppPagHintScroll',
  };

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
    els.paginationNextSummary.textContent = t('ppPagPicked', res.preview);
    P.renderPaginationSelectorRow();
    P.saveDraft();
  };

  P.renderPaginationSelectorRow = function renderPaginationSelectorRow() {
    const p = state.recipe.pagination;
    const usesSelector = p.mode === 'click-next' || p.mode === 'next-href';
    if (!usesSelector || (!p.selector && !p.selectorXPath)) {
      els.paginationSelectorRow.style.display = 'none';
      P.renderSnippet(els.paginationSnippetDetails, els.paginationSnippetCode, '');
      return;
    }
    els.paginationSelectorRow.style.display = '';
    els.paginationSelectorInput.value = P.paginationSelectorValue() || '';
    els.btnPaginationToggleXpath.textContent = p.selectorType.toUpperCase();
    P.renderSnippet(els.paginationSnippetDetails, els.paginationSnippetCode, p.snippetHtml);
  };

  // Podgląd pierwszych adresów + walidacja wzorca.
  P.renderPatternPreview = function renderPatternPreview() {
    const cfg = state.recipe.pagination.urlPattern;
    const err = UrlPattern.validatePattern(cfg.pattern);
    if (err) {
      els.paginationPatternPreview.textContent = cfg.pattern ? `⚠️ ${err}` : '';
      els.paginationPatternInput.classList.toggle('ion-selector-invalid', !!cfg.pattern);
      return;
    }
    els.paginationPatternInput.classList.remove('ion-selector-invalid');
    const urls = UrlPattern.previewUrls(cfg, 3);
    els.paginationPatternPreview.textContent = urls.length
      ? t('ppPatternPreview', `${urls.join(' → ')}${urls.length === 3 ? ' → …' : ''}`)
      : t('ppPatternEmpty');
  };

  P.renderPaginationOptions = function renderPaginationOptions() {
    const p = state.recipe.pagination;
    els.paginationEnabled.checked = !!p.enabled;
    els.paginationOptions.style.display = p.enabled ? '' : 'none';
    els.paginationMax.value = p.maxPages;
    els.paginationDelay.value = p.delayMs;
    els.paginationTimeout.value = p.stepTimeoutMs;
    els.dedupeEnabled.checked = state.recipe.dedupe.enabled !== false;
    document.querySelectorAll('input[name="pagination-mode"]').forEach((radio) => {
      radio.checked = radio.value === p.mode;
    });
    const usesSelector = p.mode === 'click-next' || p.mode === 'next-href';
    els.paginationNextRow.style.display = usesSelector ? '' : 'none';
    els.btnPickPagination.style.display = usesSelector ? '' : 'none';
    els.paginationPatternRow.style.display = p.mode === 'url-pattern' ? '' : 'none';
    els.paginationModeHint.textContent = MODE_HINTS[p.mode] ? t(MODE_HINTS[p.mode]) : '';
    els.paginationPatternInput.value = p.urlPattern.pattern || '';
    els.paginationPatternFrom.value = p.urlPattern.from;
    els.paginationPatternTo.value = p.urlPattern.to == null ? '' : p.urlPattern.to;
    els.paginationPatternStep.value = p.urlPattern.step;
    P.renderPatternPreview();
    P.renderPaginationSelectorRow();
  };

  P.onSuggestPattern = function onSuggestPattern() {
    const suggestion = state.tab && UrlPattern.suggestPattern(state.tab.url);
    if (!suggestion) return;
    const cfg = state.recipe.pagination.urlPattern;
    cfg.pattern = suggestion.pattern;
    cfg.from = suggestion.from;
    P.renderPaginationOptions();
    if (suggestion.guessed) {
      els.paginationPatternPreview.textContent += ' ' + t('ppPatternGuessed');
    }
    P.saveDraft();
  };

  P.bindPaginationEvents = function bindPaginationEvents() {
    const p = () => state.recipe.pagination;
    els.paginationEnabled.addEventListener('change', () => {
      p().enabled = els.paginationEnabled.checked;
      els.paginationOptions.style.display = p().enabled ? '' : 'none';
      P.saveDraft();
    });
    document.querySelectorAll('input[name="pagination-mode"]').forEach((radio) =>
      radio.addEventListener('change', (e) => {
        p().mode = e.target.value;
        if (p().mode === 'url-pattern' && !p().urlPattern.pattern) P.onSuggestPattern();
        P.renderPaginationOptions();
        P.saveDraft();
      })
    );
    els.btnPickPagination.addEventListener('click', P.onPickPagination);
    els.paginationSelectorInput.addEventListener('input', () => {
      if (p().selectorType === 'xpath') p().selectorXPath = els.paginationSelectorInput.value;
      else p().selector = els.paginationSelectorInput.value;
      P.saveDraft();
    });
    els.btnPaginationToggleXpath.addEventListener('click', () => {
      p().selectorType = p().selectorType === 'css' ? 'xpath' : 'css';
      els.paginationSelectorInput.value = P.paginationSelectorValue() || '';
      els.btnPaginationToggleXpath.textContent = p().selectorType.toUpperCase();
      P.saveDraft();
    });
    els.paginationMax.addEventListener('input', () => {
      p().maxPages = P.clampInt(els.paginationMax.value, ...IonScrape.RecipeSchema.PAGINATION_LIMITS.maxPages);
      P.saveDraft();
    });
    els.paginationDelay.addEventListener('input', () => {
      p().delayMs = P.clampInt(els.paginationDelay.value, ...IonScrape.RecipeSchema.PAGINATION_LIMITS.delayMs);
      P.saveDraft();
    });
    els.paginationTimeout.addEventListener('input', () => {
      p().stepTimeoutMs = P.clampInt(els.paginationTimeout.value, ...IonScrape.RecipeSchema.PAGINATION_LIMITS.stepTimeoutMs);
      P.saveDraft();
    });
    els.dedupeEnabled.addEventListener('change', () => {
      state.recipe.dedupe.enabled = els.dedupeEnabled.checked;
      P.saveDraft();
    });
    // Wzorzec URL z licznikiem
    els.paginationPatternInput.addEventListener('input', () => {
      p().urlPattern.pattern = els.paginationPatternInput.value.trim();
      P.renderPatternPreview();
      P.saveDraft();
    });
    const bindNum = (el, key, allowEmpty) =>
      el.addEventListener('input', () => {
        const raw = el.value.trim();
        if (allowEmpty && raw === '') p().urlPattern[key] = null;
        else {
          const n = parseInt(raw, 10);
          if (!Number.isNaN(n)) p().urlPattern[key] = key === 'step' && n === 0 ? 1 : n;
        }
        P.renderPatternPreview();
        P.saveDraft();
      });
    bindNum(els.paginationPatternFrom, 'from', false);
    bindNum(els.paginationPatternTo, 'to', true);
    bindNum(els.paginationPatternStep, 'step', false);
    els.btnPatternSuggest.addEventListener('click', P.onSuggestPattern);
  };
})();
