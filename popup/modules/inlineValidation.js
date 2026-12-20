/*
 * IonScrape — walidacja inline w panelu (v0.1.46). Wspólny helper:
 * IonLayout.Validate (shared/layout.js) — ten moduł tylko mapuje pola panelu
 * na ISTNIEJĄCE limity z shared/* (bez własnych reguł) i przyciski akcji na
 * pola, od których zależą.
 *
 * Zasada: wartości zapisywane do przepisu się NIE zmieniają (moduły kroków
 * dalej normalizują je jak dotąd); walidacja jedynie wcześniej i czytelniej
 * odrzuca akcję (Uruchom, Zapisz przepis, Start partii, …) z powodem w
 * tekście pomocniczym przy przycisku i komunikatem przy polu.
 */
(function () {
  const P = window.IonPopup;
  const IS = window.IonScrape;
  // Referencje łapane przy ładowaniu (odświeżenie z opóźnieniem może przyjść
  // po zamknięciu strony — jak w uxShell.js).
  const Layout = window.IonLayout;
  const doc = window.document;
  const t = (k, ...a) => IS.t(k, ...a);
  let ctl = null;
  let epMode = null; // <select id="ep-mode"> — zakres „od” zależy od trybu

  const unit = {
    ms: () => t('unitMs'),
    min: () => t('opUnitMin'),
    mb: () => t('unitMb'),
    pct: () => t('unitPct'),
  };

  // Puste pole = wartość domyślna modułu (jak dotąd) — nie blokuje akcji.
  function lim(range, extra) {
    return Layout.Validate.fromLimits(range, { optional: true, ...(extra || {}) });
  }

  // Pola → limity z kodu (shared/*). Funkcje wołane przy każdej walidacji
  // (np. zakres „od” endpointu zależy od trybu stronicowania).
  function fieldSpecs() {
    const RS = IS.RecipeSchema;
    const PL = RS.PAGINATION_LIMITS;
    const DL = RS.DETAIL_LIMITS;
    const IL = IS.ImageDownload.LIMITS;
    const UL = IS.UrlList.SETTINGS_LIMITS;
    const EL = IS.EndpointSource.LIMITS;
    const AL = IS.Automation.LIMITS;
    const VL = IS.Validation.NUM_LIMITS;
    const WL = IS.Webhook.LIMITS;
    const pct = { unit: unit.pct(), integer: false, optional: true };
    const optInt = { optional: true };
    return [
      // Paginacja (krok 3) i wzorzec URL z licznikiem
      ['#pagination-max', () => lim(PL.maxPages)],
      ['#pagination-delay', () => lim(PL.delayMs, { unit: unit.ms() })],
      ['#pagination-timeout', () => lim(PL.stepTimeoutMs, { unit: unit.ms() })],
      ['#pagination-pattern-input', { kind: 'text', check: (raw) => (raw ? IS.UrlPattern.validatePattern(raw) : null) }],
      ['#pagination-pattern-from', {}],
      ['#pagination-pattern-to', optInt],
      ['#pagination-pattern-step', { check: (raw) => (raw !== '' && Number(raw) === 0 ? t('valStepZero') : null) }],
      // Podstrony (krok 4)
      ['#detail-concurrency', () => lim(DL.concurrency)],
      ['#detail-delay', () => lim(DL.delayMs, { unit: unit.ms() })],
      ['#detail-retries', () => lim(DL.maxRetries)],
      // Obrazy i webhook (krok 5)
      ['#images-max-files', () => lim(IL.maxFiles)],
      ['#images-max-mb', () => lim(IL.maxMb, { unit: unit.mb() })],
      ['#images-concurrency', () => lim(IL.concurrency)],
      ['#images-delay', () => lim(IL.delayMs, { unit: unit.ms() })],
      ['#wh-batch-size', () => lim(WL.batchSize)],
      // Partia „Wiele URL-i”
      ['#batch-concurrency', () => lim(UL.concurrency)],
      ['#batch-delay', () => lim(UL.delayMs, { unit: unit.ms() })],
      ['#batch-retries', () => lim(UL.maxRetries)],
      ['#batch-limit', () => lim(UL.limit)],
      // Endpoint JSON
      ['#ep-from', () => lim(epMode && epMode.value === 'offset' ? [0, EL.from[1]] : EL.from)],
      ['#ep-step', () => lim(EL.step)],
      ['#ep-max-pages', () => lim(EL.maxPages)],
      ['#ep-delay', () => lim(EL.delayMs, { unit: unit.ms() })],
      // Automatyzacja (czas całkowity w minutach — limit w ms przeliczony)
      ['#au-delay', () => lim(AL.stepDelayMs, { unit: unit.ms() })],
      ['#au-max-total', () => lim(AL.maxTotalMs, { scale: 60000, unit: unit.min() })],
      ['#au-max-clicks', () => lim(AL.maxClicks)],
      // Reguły walidacji pola i progi przebiegu (shared/validation.js)
      ['[data-val="pattern"]', { kind: 'text', check: (raw) => checkRegex(raw) }],
      ['[data-val="minLength"]', () => lim(VL.minLength, optInt)],
      ['[data-val="maxLength"]', () => lim(VL.maxLength, optInt)],
      ['[data-val="maxChangePct"]', () => lim(VL.maxChangePct, pct)],
      ['[data-val="maxEmptyPct"]', () => lim(VL.maxEmptyPct, pct)],
      ['[data-val="maxInvalidPct"]', () => lim(VL.maxInvalidPct, pct)],
      ['[data-rv="minRows"]', () => lim(VL.minRows, optInt)],
      ['[data-rv="maxRowDropPct"]', () => lim(VL.maxRowDropPct, pct)],
      ['[data-rv="maxEmptyPct"]', () => lim(VL.maxEmptyPct, pct)],
      ['[data-rv="maxInvalidPct"]', () => lim(VL.maxInvalidPct, pct)],
      ['[data-rv="streakRuns"]', () => lim(VL.streakRuns, optInt)],
      // Reguła ukrywania „po tekście” z regexem (ochrona ReDoS jak w nakładce)
      ['#ly-r-text', { kind: 'text', check: (raw) => (raw && P.qs('#ly-r-regex') && P.qs('#ly-r-regex').checked ? checkRegex(raw) : null) }],
      // Harmonogram przepisu (wspólny formularz z Ustawieniami)
      ...IS.ScheduleForm.validationFields(),
    ];
  }

  // Wzorzec z limitem długości i ochroną przed ReDoS — Validation.checkPattern.
  function checkRegex(raw) {
    if (!raw) return null;
    const c = IS.Validation.checkPattern(raw);
    return c.ok ? null : c.error;
  }

  function q(sel) {
    return P.qs(sel);
  }

  // Przyciski akcji → karty z polami, od których zależą.
  function actionMap() {
    const recipeScope = ['#fields-card', '#pagination-card', '#detail-card', '#run-card', '#recipe-schedule-slot', '#auto-card'].map(q);
    const a = (sel, scope) => ({ el: q(sel), scope: scope.filter(Boolean) });
    return [
      a('#btn-run', recipeScope),
      a('#btn-save-recipe', recipeScope),
      a('#btn-batch-start', [q('#batch-card'), ...recipeScope]),
      a('#btn-au-run', [q('#auto-card')]),
      a('#btn-ep-preview', [q('#ep-box')]),
      a('#btn-ep-use', [q('#ep-box')]),
      a('#btn-ep-run', [q('#ep-box')]),
      a('#btn-wh-save', [q('#wh-details')]),
      a('#btn-wh-send', [q('#wh-details')]),
      a('#btn-ly-r-test', [q('#ly-r-text-row')]),
      a('#btn-ly-r-add', [q('#ly-r-text-row')]),
      a('#btn-shot-page', [q('#capture-card')]),
      a('#btn-shot-pick', [q('#capture-card')]),
      a('#btn-shot-frame', [q('#capture-card')]),
      ...[...doc.querySelectorAll('.ion-qx-kind')].map((el) => ({ el, scope: [q('#qx-options')].filter(Boolean) })),
    ].filter((x) => x.el);
  }

  P.mountInlineValidation = function mountInlineValidation(root) {
    if (!Layout || !Layout.Validate || !root) return null;
    epMode = q('#ep-mode');
    ctl = Layout.Validate.form(root, { fields: fieldSpecs(), actions: actionMap() });
    return ctl;
  };

  P.refreshInlineValidation = function refreshInlineValidation() {
    try {
      return ctl ? ctl.refresh() : true;
    } catch {
      return true; // panel zamykany
    }
  };

  P.inlineValidation = () => ctl;
})();
