/*
 * IonScrape — „Lekka automatyzacja kliknięć (no-code)” (v0.1.42): MODEL
 * KROKÓW, walidacja, limity i interpreter sekwencji. Czysta logika — bez DOM
 * i bez API Chrome — wspólna dla panelu, service workera, content scriptu
 * (wykrywanie pól wrażliwych) i testów.
 *
 * Konfiguracja w przepisie (schemat v9, recipe.automation):
 *   { enabled, steps: Step[], runBefore: 'extract'|'only',
 *     onError: 'stop'|'skip'|'retry', onCaptcha: 'stop'|'wait',
 *     stepDelayMs, maxTotalMs, maxClicks, highlight, stepByStep,
 *     confirmFirstRun, confirmedSignature, reviewedAt,
 *     inputs: { name, values: string[] } }
 *
 * Krok (Step): { id, type, enabled, description, optional, retry, timeoutMs,
 *   selector, selectorType: 'css'|'xpath', text (etykieta-rezerwa), frame,
 *   …parametry typu…, steps?: Step[] (loop/if), elseSteps?: Step[] (if) }
 *
 * ZASADY (testy: tests/automation.test.js):
 *  - wszystko jest DANYMI: selektory, teksty i adresy nigdy nie są
 *    wykonywane jako kod (brak eval/new Function, brak wyrażeń w `if`),
 *  - biała lista typów kroków i klawiszy; nieznany typ = odrzucony,
 *  - limity: maks. 200 kroków, głębokość zagnieżdżenia 3, maks. iteracji
 *    pętli, maks. czas pętli i całego przebiegu, maks. liczba kliknięć,
 *    stały minimalny odstęp między krokami (≥ 200 ms, BEZ losowego
 *    jittera — wtyczka nie udaje człowieka),
 *  - brak rekurencji: kroki nie odwołują się do innych kroków (brak
 *    goto/call); zagnieżdżenie ograniczone głębokością — nawet cykliczny
 *    obiekt w pliku nie zapętli normalizacji,
 *  - krok `type` do pola wrażliwego (hasło, karta, CVV, PESEL…) NIGDY nie
 *    przechowuje wartości: wartość jest zerowana, krok dostaje znacznik
 *    `sensitive` + `manual` i przy odtwarzaniu ZATRZYMUJE sekwencję
 *    („Wprowadź dane ręcznie i kliknij Kontynuuj”),
 *  - nawigacja tylko http/https (bez javascript:/data:/file: i bez
 *    loginu/hasła w adresie); zgodę domeny sprawdza service worker,
 *  - przepis z importu: automatyzacja WYŁĄCZONA, potwierdzenie wyzerowane
 *    (normalizeConfig z importedAt, jak webhook/harmonogram).
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};
  // Napisy UI (shared/strings.js) — leniwie, w chwili użycia.
  const t = (k, ...a) => (global.IonScrape && global.IonScrape.t ? global.IonScrape.t(k, ...a) : k);

  const STEP_TYPES = ['click', 'type', 'select', 'check', 'uncheck', 'press', 'scroll', 'hover', 'wait', 'navigate', 'waitForNavigation', 'extract', 'loop', 'if', 'comment'];
  const CONTAINER_TYPES = ['loop', 'if'];
  // Kroki działające na elemencie strony (wymagają selektora albo tekstu).
  const ELEMENT_TYPES = ['click', 'type', 'select', 'check', 'uncheck', 'hover'];
  // Kroki liczone jako „kliknięcia” (limit maxClicks).
  const CLICK_TYPES = ['click', 'check', 'uncheck', 'press'];
  // Kroki, których NIE powtarzamy po przerwaniu pracy workera w trakcie
  // (mogły już zadziałać — ochrona przed podwójnym kliknięciem/wysłaniem).
  const UNSAFE_REPEAT = ['click', 'press', 'check', 'uncheck'];
  const KEYS = ['Enter', 'Tab', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Backspace', 'Delete', 'Home', 'End', 'PageUp', 'PageDown', 'Space'];
  const RUN_BEFORE = ['extract', 'only'];
  const ON_ERROR = ['stop', 'skip', 'retry'];
  const ON_CAPTCHA = ['stop', 'wait'];
  const WAIT_MODES = ['time', 'visible', 'hidden', 'exists', 'text', 'url'];
  const SCROLL_MODES = ['element', 'by', 'end'];
  const LOOP_MODES = ['count', 'whileExists', 'whileVisible'];
  const IF_CONDS = ['exists', 'notExists', 'visible', 'containsText'];
  const SELECT_BY = ['value', 'label'];

  const LIMITS = {
    maxSteps: 200,
    maxDepth: 3,
    maxActions: 5000, // twardy limit wykonanych akcji (kroki + warunki) w przebiegu
    stepDelayMs: [200, 60000, 500],
    maxTotalMs: [10000, 30 * 60000, 10 * 60000],
    maxClicks: [1, 2000, 300],
    loopIterations: [1, 500, 20],
    loopMs: [1000, 30 * 60000, 5 * 60000],
    timeoutMs: [100, 120000, 10000],
    waitMs: [0, 60000, 1000],
    retry: [0, 5, 0],
    scrollPx: [-100000, 100000, 600],
    selector: 2000,
    text: 2000,
    label: 200,
    description: 200,
    inputValues: 1000,
    inputValue: 500,
    logEntries: 200,
  };

  // Pola wrażliwe — po typie, autocomplete i nazwie/id (także w selektorze).
  const SENSITIVE_NAME_RE = /pass(?:wd|word)?|pwd|haslo|hasło|card|karta|cc-?num|ccnum|cvv|cvc|csc|security-?code|pesel|iban|\bpin\b|pin-?code|otp|one-?time|2fa|totp|secret/i;
  const SENSITIVE_AUTOCOMPLETE_RE = /(?:^|\s)(?:cc-[a-z-]+|current-password|new-password|one-time-code)(?:\s|$)/i;
  const SENSITIVE_SELECTOR_RE = /type\s*=\s*["']?password|pass(?:wd|word)?|pwd|cc-|card|cvv|cvc|pesel|iban|otp/i;
  const NO_TEXT_INPUT_TYPES = ['password', 'hidden', 'file', 'checkbox', 'radio', 'submit', 'button', 'reset', 'image', 'range', 'color'];

  function clampInt(value, [min, max, def]) {
    const n = parseInt(value, 10);
    if (Number.isNaN(n)) return def;
    return Math.min(max, Math.max(min, n));
  }

  function isPlainObject(v) {
    return !!v && typeof v === 'object' && !Array.isArray(v);
  }

  function str(v, max) {
    if (typeof v === 'number' && Number.isFinite(v)) v = String(v);
    if (typeof v !== 'string') return '';
    return v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, max);
  }

  function oneLine(v, max) {
    return str(v, max).replace(/[\r\n\t]+/g, ' ');
  }

  function genId() {
    return 's-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  }

  function pick(v, list, def) {
    return list.includes(v) ? v : def;
  }

  function sanitizeFrame(fr) {
    if (!isPlainObject(fr)) return null;
    const url = str(fr.url, 2000);
    if (url && !/^https?:\/\//i.test(url)) return null;
    return { key: str(fr.key, 2000), url, name: oneLine(fr.name, 200), index: Math.max(0, Math.min(1000, parseInt(fr.index, 10) || 0)) };
  }

  // ---------- Pola wrażliwe ----------

  // desc: { tag, inputType, name, id, autocomplete, ariaLabel, placeholder }
  function isSensitiveDescriptor(desc) {
    const d = desc || {};
    const type = String(d.inputType || '').toLowerCase();
    if (type === 'password') return true;
    if (SENSITIVE_AUTOCOMPLETE_RE.test(String(d.autocomplete || ''))) return true;
    const names = [d.name, d.id, d.ariaLabel, d.placeholder].map((x) => String(x || '')).join(' ');
    return SENSITIVE_NAME_RE.test(names);
  }

  function isSensitiveSelector(selector) {
    return SENSITIVE_SELECTOR_RE.test(String(selector || ''));
  }

  // ---------- Normalizacja kroków ----------

  function newStep(type, extra) {
    const s = normalizeStep({ type, ...(extra || {}) }, freshCtx());
    return s;
  }

  function freshCtx() {
    return { depth: 0, ids: new Set(), count: { n: 0 }, dropped: [], seen: new Set() };
  }

  function normalizeTarget(raw, out) {
    out.selector = str(raw.selector, LIMITS.selector).trim();
    out.selectorType = raw.selectorType === 'xpath' ? 'xpath' : 'css';
    out.text = oneLine(raw.text, LIMITS.label).trim();
    out.frame = sanitizeFrame(raw.frame);
  }

  function normalizeChildren(list, ctx, owner, key) {
    if (!Array.isArray(list)) return [];
    if (ctx.depth > LIMITS.maxDepth) {
      if (list.length) ctx.dropped.push({ reason: 'depth', message: t('axErrDepthChildren', owner.type, owner.id, LIMITS.maxDepth) });
      return [];
    }
    const child = { ...ctx, depth: ctx.depth + 1 };
    const out = [];
    for (const item of list) {
      const s = normalizeStep(item, child);
      if (s) out.push(s);
    }
    void key;
    return out;
  }

  function normalizeStep(raw, ctx = freshCtx()) {
    if (!isPlainObject(raw)) return null;
    // Cykl w obiekcie (np. krok zawierający sam siebie) — przerwany.
    if (ctx.seen.has(raw)) {
      ctx.dropped.push({ reason: 'cycle', message: t('axErrCycle') });
      return null;
    }
    const type = raw.type;
    if (!STEP_TYPES.includes(type)) {
      ctx.dropped.push({ reason: 'type', message: t('axErrUnknownType', oneLine(type, 40), STEP_TYPES.join(', ')) });
      return null;
    }
    // Kontener (pętla/warunek) głębiej niż maxDepth — odrzucony z błędem.
    if (CONTAINER_TYPES.includes(type) && ctx.depth >= LIMITS.maxDepth) {
      ctx.dropped.push({ reason: 'depth', message: t('axErrDepthContainer', type, LIMITS.maxDepth) });
      return null;
    }
    if (ctx.count.n >= LIMITS.maxSteps) {
      ctx.dropped.push({ reason: 'limit', message: t('axErrTooManySteps', LIMITS.maxSteps) });
      return null;
    }
    ctx.count.n++;
    ctx.seen.add(raw);
    let id = typeof raw.id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(raw.id) ? raw.id : '';
    if (!id || ctx.ids.has(id)) id = genId();
    while (ctx.ids.has(id)) id = genId();
    ctx.ids.add(id);
    const s = {
      id,
      type,
      enabled: raw.enabled !== false,
      description: oneLine(raw.description, LIMITS.description),
      optional: raw.optional === true,
      retry: clampInt(raw.retry, LIMITS.retry),
      timeoutMs: clampInt(raw.timeoutMs, LIMITS.timeoutMs),
    };
    normalizeTarget(raw, s);
    switch (type) {
      case 'click':
        s.waitNav = raw.waitNav === true;
        break;
      case 'type': {
        s.clear = raw.clear !== false;
        s.sensitive = raw.sensitive === true || isSensitiveSelector(s.selector) || isSensitiveDescriptor(raw.field || {});
        s.manual = s.sensitive || raw.manual === true;
        // Wartość pola wrażliwego NIGDY nie jest przechowywana.
        s.value = s.sensitive ? '' : str(raw.value, LIMITS.text);
        break;
      }
      case 'select':
        s.by = pick(raw.by, SELECT_BY, 'value');
        s.value = oneLine(raw.value, LIMITS.label);
        break;
      case 'press':
        s.key = KEYS.includes(raw.key) ? raw.key : '';
        s.rawKey = s.key ? undefined : oneLine(raw.key, 30);
        if (s.rawKey === undefined) delete s.rawKey;
        break;
      case 'scroll':
        s.mode = pick(raw.mode, SCROLL_MODES, s.selector ? 'element' : 'by');
        s.px = clampInt(raw.px, LIMITS.scrollPx);
        break;
      case 'wait':
        s.mode = pick(raw.mode, WAIT_MODES, 'time');
        s.ms = clampInt(raw.ms, LIMITS.waitMs);
        s.value = oneLine(raw.value, LIMITS.label); // tekst (mode text) albo fragment adresu (mode url)
        break;
      case 'navigate':
        s.url = oneLine(raw.url, 2000).trim();
        break;
      case 'loop':
        s.mode = pick(raw.mode, LOOP_MODES, 'count');
        s.count = clampInt(raw.count, [0, LIMITS.loopIterations[1], 3]);
        s.maxIterations = clampInt(raw.maxIterations, LIMITS.loopIterations);
        s.maxMs = clampInt(raw.maxMs, LIMITS.loopMs);
        s.steps = normalizeChildren(raw.steps, ctx, s, 'steps');
        break;
      case 'if':
        s.cond = pick(raw.cond, IF_CONDS, 'exists');
        s.value = oneLine(raw.value, LIMITS.label);
        s.steps = normalizeChildren(raw.steps, ctx, s, 'steps');
        s.elseSteps = normalizeChildren(raw.elseSteps, ctx, s, 'elseSteps');
        break;
      default:
        break;
    }
    ctx.seen.delete(raw);
    return s;
  }

  function normalizeSteps(list, ctx = freshCtx()) {
    const out = [];
    for (const item of Array.isArray(list) ? list : []) {
      const s = normalizeStep(item, ctx);
      if (s) out.push(s);
    }
    return out;
  }

  function normalizeInputs(raw) {
    const r = isPlainObject(raw) ? raw : {};
    const name = /^[A-Za-z_][A-Za-z0-9_]{0,30}$/.test(r.name || '') ? r.name : 'wartosc';
    const values = (Array.isArray(r.values) ? r.values : [])
      .map((v) => oneLine(v, LIMITS.inputValue).trim())
      .filter(Boolean)
      .slice(0, LIMITS.inputValues);
    return { name, values };
  }

  function emptyConfig() {
    return {
      enabled: false,
      steps: [],
      runBefore: 'extract',
      onError: 'stop',
      onCaptcha: 'stop',
      stepDelayMs: LIMITS.stepDelayMs[2],
      maxTotalMs: LIMITS.maxTotalMs[2],
      maxClicks: LIMITS.maxClicks[2],
      highlight: true,
      stepByStep: false,
      confirmFirstRun: true,
      confirmedSignature: null,
      reviewedAt: null,
      inputs: { name: 'wartosc', values: [] },
    };
  }

  // importedAt: przepis z pliku — automatyzacja wyłączona do czasu
  // przeglądu (reviewedAt >= importedAt) i jawnego włączenia w panelu.
  function normalizeConfig(raw, { importedAt = null, ctx = null } = {}) {
    const r = isPlainObject(raw) ? raw : {};
    const c = emptyConfig();
    const context = ctx || freshCtx();
    c.steps = normalizeSteps(r.steps, context);
    c.enabled = r.enabled === true && c.steps.length > 0;
    c.runBefore = pick(r.runBefore, RUN_BEFORE, 'extract');
    c.onError = pick(r.onError, ON_ERROR, 'stop');
    c.onCaptcha = pick(r.onCaptcha, ON_CAPTCHA, 'stop');
    c.stepDelayMs = clampInt(r.stepDelayMs, LIMITS.stepDelayMs);
    c.maxTotalMs = clampInt(r.maxTotalMs, LIMITS.maxTotalMs);
    c.maxClicks = clampInt(r.maxClicks, LIMITS.maxClicks);
    c.highlight = r.highlight !== false;
    c.stepByStep = r.stepByStep === true;
    c.confirmFirstRun = r.confirmFirstRun !== false;
    c.confirmedSignature = typeof r.confirmedSignature === 'string' && /^[0-9a-f]{8}$/.test(r.confirmedSignature) ? r.confirmedSignature : null;
    c.reviewedAt = Number.isFinite(Number(r.reviewedAt)) && Number(r.reviewedAt) > 0 ? Number(r.reviewedAt) : null;
    c.inputs = normalizeInputs(r.inputs);
    const imp = Number(importedAt);
    if (Number.isFinite(imp) && imp > 0 && (!c.reviewedAt || c.reviewedAt < imp)) {
      c.enabled = false;
      c.confirmedSignature = null;
      c.confirmFirstRun = true;
    }
    return c;
  }

  // ---------- Walidacja (błędy do poprawienia przez użytkownika) ----------

  function walk(steps, fn, depth = 0, parent = null) {
    for (const s of steps || []) {
      fn(s, depth, parent);
      if (s.steps) walk(s.steps, fn, depth + 1, s);
      if (s.elseSteps) walk(s.elseSteps, fn, depth + 1, s);
    }
  }

  function countSteps(steps) {
    let n = 0;
    walk(steps, () => n++);
    return n;
  }

  function maxDepthOf(steps) {
    let d = 0;
    walk(steps, (s, depth) => {
      if (CONTAINER_TYPES.includes(s.type)) d = Math.max(d, depth + 1);
    });
    return d;
  }

  // Numeracja kroków w kolejności wyświetlania (1…N) — do logu „krok N/M”.
  function numbering(steps) {
    const map = {};
    let n = 0;
    walk(steps, (s) => {
      map[s.id] = ++n;
    });
    return { map, total: n };
  }

  function findStep(steps, id) {
    let hit = null;
    walk(steps, (s) => {
      if (!hit && s.id === id) hit = s;
    });
    return hit;
  }

  function hasTarget(s) {
    return !!(s.selector || s.text);
  }

  function validateUrl(raw) {
    const v = String(raw || '').trim();
    if (!v) return t('axUrlMissing');
    if (/^\s*(javascript|data|vbscript|file|blob|chrome|chrome-extension|about):/i.test(v)) return t('axUrlBadScheme');
    if (/^[a-z][a-z0-9+.-]*:/i.test(v) && !/^https?:/i.test(v)) return t('axUrlBadScheme');
    return null;
  }

  // validate(raw) → { ok, errors: string[], warnings: string[], config }.
  // raw — konfiguracja w dowolnym stanie (także z pliku); błędy opisują
  // też to, co normalizacja musiała odrzucić (nieznany typ, głębokość…).
  function validate(raw) {
    const ctx = freshCtx();
    const config = normalizeConfig(raw, { ctx });
    const errors = ctx.dropped.map((d) => d.message);
    const warnings = [];
    const { map } = numbering(config.steps);
    const label = (s) => t('axStepLabel', map[s.id], s.type);
    if (isPlainObject(raw) && raw.enabled === true && !config.steps.length) errors.push(t('axValEnabledNoSteps'));
    walk(config.steps, (s) => {
      if (ELEMENT_TYPES.includes(s.type) && !hasTarget(s)) errors.push(t('axValNoSelector', label(s)));
      if (s.type === 'type' && s.sensitive) warnings.push(t('axValSensitive', label(s)));
      if (s.type === 'select' && !s.value) errors.push(t('axValNoOption', label(s)));
      if (s.type === 'press' && !s.key) errors.push(s.rawKey ? t('axValBadKeyNamed', label(s), s.rawKey, KEYS.join(', ')) : t('axValBadKey', label(s), KEYS.join(', ')));
      if (s.type === 'navigate') {
        const e = validateUrl(s.url);
        if (e) errors.push(t('axValUrl', label(s), e));
      }
      if (s.type === 'wait' && ['visible', 'hidden', 'exists'].includes(s.mode) && !s.selector) errors.push(t('axValWaitNeedsSelector', label(s)));
      if (s.type === 'wait' && s.mode === 'text' && !s.value) errors.push(t('axValWaitNeedsText', label(s)));
      if (s.type === 'scroll' && s.mode === 'element' && !s.selector) errors.push(t('axValScrollNeedsSelector', label(s)));
      if (s.type === 'loop') {
        if (s.mode !== 'count' && !s.selector) errors.push(t('axValLoopNeedsSelector', label(s)));
        if (s.mode === 'count' && s.count < 1) errors.push(t('axValLoopCount', label(s)));
        if (s.mode === 'count' && s.count > s.maxIterations) warnings.push(t('axValLoopCapped', label(s), s.maxIterations));
        if (!s.steps.length) errors.push(t('axValLoopEmpty', label(s)));
      }
      if (s.type === 'if') {
        if (!s.selector && s.cond !== 'containsText') errors.push(t('axValIfNeedsSelector', label(s)));
        if (s.cond === 'containsText' && !s.value) errors.push(t('axValIfNeedsText', label(s)));
      }
    });
    if (config.steps.length && config.inputs.values.length && !/\{[A-Za-z_]/.test(JSON.stringify(config.steps))) {
      warnings.push(t('axValInputsUnused', config.inputs.values.length, config.inputs.name));
    }
    return { ok: errors.length === 0, errors, warnings, config };
  }

  // ---------- Podpis (potwierdzenie przy pierwszym uruchomieniu) ----------

  // FNV-1a (32 bity) z kanonicznego JSON kroków + trybu + listy wejściowej.
  // To NIE jest zabezpieczenie kryptograficzne — tylko wykrycie, że kroki
  // zmieniły się od ostatniego potwierdzenia przez użytkownika.
  function signature(cfg) {
    const c = cfg && Array.isArray(cfg.steps) ? cfg : normalizeConfig(cfg);
    const text = JSON.stringify({ steps: c.steps, runBefore: c.runBefore, inputs: (c.inputs && c.inputs.values) || [] });
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return ('0000000' + h.toString(16)).slice(-8);
  }

  function isConfirmed(cfg) {
    return !!(cfg && cfg.confirmedSignature && cfg.confirmedSignature === signature(cfg));
  }

  function isActive(cfg) {
    return !!(cfg && cfg.enabled && Array.isArray(cfg.steps) && cfg.steps.length);
  }

  // Kopia do uruchomienia: tylko kroki włączone (wyłączone kontenery znikają
  // razem z zawartością), komentarze zostają (pomijane przez interpreter).
  function pruneDisabled(steps) {
    return (steps || [])
      .filter((s) => s.enabled !== false)
      .map((s) => {
        const c = { ...s };
        if (c.steps) c.steps = pruneDisabled(c.steps);
        if (c.elseSteps) c.elseSteps = pruneDisabled(c.elseSteps);
        return c;
      });
  }

  function toRunConfig(cfg) {
    const c = normalizeConfig(cfg);
    return {
      enabled: c.enabled,
      steps: pruneDisabled(c.steps),
      runBefore: c.runBefore,
      onError: c.onError,
      onCaptcha: c.onCaptcha,
      stepDelayMs: c.stepDelayMs,
      maxTotalMs: c.maxTotalMs,
      maxClicks: c.maxClicks,
      highlight: c.highlight,
      stepByStep: c.stepByStep,
      inputs: { name: c.inputs.name, values: c.inputs.values.slice() },
      signature: signature(c),
      confirmed: isConfirmed(c),
    };
  }

  function hasExtractStep(steps) {
    let found = false;
    walk(steps, (s) => {
      if (s.type === 'extract') found = true;
    });
    return found;
  }

  // Zastosowanie podglądu/potwierdzenia przez użytkownika (panel).
  function confirm(cfg, now = Date.now()) {
    cfg.confirmedSignature = signature(cfg);
    cfg.reviewedAt = now;
    return cfg;
  }

  // ---------- Szablony wartości ----------

  function pad(n) {
    return String(n).padStart(2, '0');
  }

  // vars: { iteration (1…), value (wartość z listy wejściowej), name, now }
  function templateVars({ iteration = 1, value = '', name = 'wartosc', now = Date.now() } = {}) {
    const d = new Date(now);
    const v = oneLine(value, LIMITS.inputValue);
    const out = { data: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, wiersz: String(iteration), iteracja: String(iteration), wartosc: v };
    out[name] = v;
    return out;
  }

  // Podstawia TYLKO znane zmienne {nazwa}; reszta tekstu zostaje literalnie.
  // encode=true — wartości do adresu (encodeURIComponent).
  function renderTemplate(text, vars, { encode = false } = {}) {
    return String(text || '').replace(/\{([A-Za-z_][A-Za-z0-9_]{0,30})\}/g, (m, k) => {
      if (!Object.prototype.hasOwnProperty.call(vars || {}, k)) return m;
      const v = String(vars[k]);
      return encode ? encodeURIComponent(v) : v;
    });
  }

  // Adres kroku „przejdź do”: szablon → absolutny http(s) względem bieżącej strony.
  function resolveNavigateUrl(raw, baseUrl, vars) {
    const err = validateUrl(raw);
    if (err) return { ok: false, error: err };
    const rendered = renderTemplate(raw, vars || {}, { encode: true });
    let u;
    try {
      u = new URL(rendered, baseUrl || undefined);
    } catch {
      return { ok: false, error: t('axUrlInvalid') };
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, error: t('axUrlBadScheme') };
    if (u.username || u.password) return { ok: false, error: t('axUrlCredentials') };
    return { ok: true, url: u.href };
  }

  // ---------- Interpreter (serializowalny kursor) ----------
  //
  // Kursor = stos ramek { owner (id kroku loop/if albo null), branch, index,
  // iter, elapsedMs }. Czas liczony jako AKTYWNY (suma czasów kroków
  // i odstępów), nie zegar ścienny — pauza ani uśpienie workera nie
  // „zjadają” limitów. Każda zmiana kursora następuje PO wykonaniu akcji
  // (afterExec/applyCond), więc checkpoint przed akcją wznawia od niej.

  function createCursor() {
    return {
      frames: [{ owner: null, branch: 'steps', index: 0, iter: 1, elapsedMs: 0 }],
      inputIndex: 0,
      activeMs: 0,
      actions: 0,
      clicks: 0,
      attempt: 0,
      counts: { ok: 0, skipped: 0, failed: 0, warn: 0 },
      log: [],
      inFlight: null,
      awaitUser: null,
      done: false,
    };
  }

  function listFor(program, frame) {
    if (!frame.owner) return program.steps || [];
    const owner = findStep(program.steps, frame.owner);
    return (owner && owner[frame.branch]) || [];
  }

  function top(cursor) {
    return cursor.frames[cursor.frames.length - 1];
  }

  function popFrame(cursor) {
    cursor.frames.pop();
    const parent = top(cursor);
    if (parent) parent.index++;
  }

  function loopLimit(step) {
    return step.mode === 'count' ? Math.min(step.count, step.maxIterations) : step.maxIterations;
  }

  // Następna akcja: { kind: 'exec', step } | { kind: 'cond', step, phase }
  // | { kind: 'end' } (koniec sekwencji dla bieżącej wartości wejściowej)
  // | { kind: 'limit', step, message } (pętla przerwana limitem — ostrzeżenie)
  // | { kind: 'fatal', message } (limit całego przebiegu).
  function nextAction(program, cursor, limits = {}) {
    const maxTotalMs = limits.maxTotalMs || program.maxTotalMs || LIMITS.maxTotalMs[2];
    for (let guard = 0; guard < 10000; guard++) {
      if (cursor.activeMs > maxTotalMs) return { kind: 'fatal', message: t('axFatalMaxTime', Math.round(maxTotalMs / 1000)) };
      if (cursor.actions >= LIMITS.maxActions) return { kind: 'fatal', message: t('axFatalMaxActions', LIMITS.maxActions) };
      const frame = top(cursor);
      if (!frame) return { kind: 'end' };
      const list = listFor(program, frame);
      if (frame.index >= list.length) {
        if (cursor.frames.length === 1) return { kind: 'end' };
        const owner = findStep(program.steps, frame.owner);
        if (!owner || owner.type !== 'loop') {
          popFrame(cursor);
          continue;
        }
        const limit = loopLimit(owner);
        if (owner.mode === 'count') {
          if (frame.iter < limit) {
            frame.iter++;
            frame.index = 0;
            continue;
          }
          popFrame(cursor);
          continue;
        }
        if (frame.iter >= limit) {
          popFrame(cursor);
          return { kind: 'limit', step: owner, message: t('axLoopLimitIter', limit) };
        }
        if (frame.elapsedMs > owner.maxMs) {
          popFrame(cursor);
          return { kind: 'limit', step: owner, message: t('axLoopLimitTime', Math.round(owner.maxMs / 1000)) };
        }
        return { kind: 'cond', step: owner, phase: 'repeat' };
      }
      const step = list[frame.index];
      if (!step || step.enabled === false || step.type === 'comment') {
        frame.index++;
        continue;
      }
      if (step.type === 'loop') {
        if (step.mode === 'count') {
          if (loopLimit(step) < 1 || !(step.steps || []).length) {
            frame.index++;
            continue;
          }
          cursor.frames.push({ owner: step.id, branch: 'steps', index: 0, iter: 1, elapsedMs: 0, loop: true });
          continue;
        }
        return { kind: 'cond', step, phase: 'enter' };
      }
      if (step.type === 'if') return { kind: 'cond', step, phase: 'enter' };
      return { kind: 'exec', step };
    }
    return { kind: 'fatal', message: t('axFatalInternal') };
  }

  function addTime(cursor, ms) {
    const dt = Math.max(0, Number(ms) || 0);
    cursor.activeMs += dt;
    for (const f of cursor.frames) f.elapsedMs = (f.elapsedMs || 0) + dt;
  }

  function applyCond(program, cursor, action, value, ms = 0) {
    cursor.actions++;
    addTime(cursor, ms);
    const step = action.step;
    const frame = top(cursor);
    if (step.type === 'loop') {
      if (action.phase === 'enter') {
        if (value && (step.steps || []).length) cursor.frames.push({ owner: step.id, branch: 'steps', index: 0, iter: 1, elapsedMs: 0, loop: true });
        else frame.index++;
      } else if (value) {
        frame.iter++;
        frame.index = 0;
      } else popFrame(cursor);
      return;
    }
    // if
    const branch = value ? 'steps' : 'elseSteps';
    if ((step[branch] || []).length) cursor.frames.push({ owner: step.id, branch, index: 0, iter: 1, elapsedMs: 0 });
    else frame.index++;
  }

  // outcome: { status: 'ok'|'skipped'|'failed'|'warn', ms }
  function afterExec(cursor, step, outcome) {
    const o = outcome || {};
    cursor.actions++;
    if (CLICK_TYPES.includes(step.type) && o.status === 'ok') cursor.clicks++;
    addTime(cursor, o.ms);
    const st = ['ok', 'skipped', 'failed', 'warn'].includes(o.status) ? o.status : 'ok';
    cursor.counts[st]++;
    cursor.attempt = 0;
    const frame = top(cursor);
    if (frame) frame.index++;
  }

  // Koniec sekwencji dla jednej wartości wejściowej. true = jest następna.
  function nextInput(cursor, inputCount) {
    if (cursor.inputIndex + 1 < inputCount) {
      cursor.inputIndex++;
      cursor.frames = [{ owner: null, branch: 'steps', index: 0, iter: 1, elapsedMs: 0 }];
      return true;
    }
    cursor.done = true;
    return false;
  }

  function currentIteration(cursor) {
    // Numer iteracji: najbliższa pętla na stosie, a bez pętli — numer wartości wejściowej.
    for (let i = cursor.frames.length - 1; i > 0; i--) if (cursor.frames[i].loop) return cursor.frames[i].iter;
    return cursor.inputIndex + 1;
  }

  function addLog(cursor, entry) {
    cursor.log.push({ at: Date.now(), ...entry, message: oneLine(entry.message, 300) });
    if (cursor.log.length > LIMITS.logEntries) cursor.log.splice(0, cursor.log.length - LIMITS.logEntries);
  }

  // Nazwy typów kroków (UI, log, etykieta na stronie). Gettery: napis w języku
  // interfejsu w chwili odczytu; API bez zmian (TYPE_LABELS[typ]).
  const TYPE_LABEL_KEYS = {
    click: 'axTypeClick',
    type: 'axTypeType',
    select: 'axTypeSelect',
    check: 'axTypeCheck',
    uncheck: 'axTypeUncheck',
    press: 'axTypePress',
    scroll: 'axTypeScroll',
    hover: 'axTypeHover',
    wait: 'axTypeWait',
    navigate: 'axTypeNavigate',
    waitForNavigation: 'axTypeWaitForNavigation',
    extract: 'axTypeExtract',
    loop: 'axTypeLoop',
    if: 'axTypeIf',
    comment: 'axTypeComment',
  };
  const TYPE_LABELS = {};
  for (const [type, key] of Object.entries(TYPE_LABEL_KEYS)) Object.defineProperty(TYPE_LABELS, type, { enumerable: true, get: () => t(key) });

  // Krótki opis kroku (UI, log, podgląd przed potwierdzeniem) — tylko tekst.
  function describeStep(s) {
    if (!s) return '';
    const lab = TYPE_LABELS[s.type] || s.type;
    const target = s.text ? t('axDescTargetText', s.text) : s.selector ? s.selector.slice(0, 80) : '';
    switch (s.type) {
      case 'type':
        return s.sensitive ? t('axDescTypeSensitive', lab, target) : t('axDescType', lab, String(s.value || '').slice(0, 60), target);
      case 'select':
        return t(s.by === 'label' ? 'axDescSelectLabel' : 'axDescSelectValue', lab, s.value, target);
      case 'press':
        return `${lab}: ${s.key || '?'}${target ? ` → ${target}` : ''}`;
      case 'scroll':
        return s.mode === 'end' ? t('axDescScrollEnd', lab) : s.mode === 'by' ? t('axDescScrollBy', lab, s.px) : t('axDescScrollTo', lab, target);
      case 'wait':
        if (s.mode === 'time') return `${lab} ${s.ms} ms`;
        if (s.mode === 'url') return s.value ? t('axDescWaitUrlContains', lab, s.value) : t('axDescWaitUrl', lab);
        if (s.mode === 'text') return t('axDescWaitText', lab, s.value);
        return t(s.mode === 'hidden' ? 'axDescWaitHidden' : s.mode === 'visible' ? 'axDescWaitVisible' : 'axDescWaitExists', lab, target);
      case 'navigate':
        return `${lab}: ${s.url}`;
      case 'loop':
        return s.mode === 'count' ? t('axDescLoopCount', lab, s.count, (s.steps || []).length) : t(s.mode === 'whileVisible' ? 'axDescLoopWhileVisible' : 'axDescLoopWhileExists', lab, target, s.maxIterations);
      case 'if': {
        const cond = { exists: 'axDescIfExists', notExists: 'axDescIfNotExists', visible: 'axDescIfVisible', containsText: 'axDescIfContains' }[s.cond] || 'axDescIfExists';
        return `${t(cond, lab, s.value)}${target ? `: ${target}` : ''}`;
      }
      case 'comment':
        return `💬 ${s.description || ''}`;
      default:
        return target ? `${lab}: ${target}` : lab;
    }
  }

  global.IonScrape.Automation = {
    STEP_TYPES,
    CONTAINER_TYPES,
    ELEMENT_TYPES,
    CLICK_TYPES,
    UNSAFE_REPEAT,
    KEYS,
    RUN_BEFORE,
    ON_ERROR,
    ON_CAPTCHA,
    WAIT_MODES,
    SCROLL_MODES,
    LOOP_MODES,
    IF_CONDS,
    SELECT_BY,
    LIMITS,
    TYPE_LABELS,
    NO_TEXT_INPUT_TYPES,
    isSensitiveDescriptor,
    isSensitiveSelector,
    newStep,
    normalizeStep,
    normalizeSteps,
    normalizeInputs,
    normalizeConfig,
    emptyConfig,
    validate,
    validateUrl,
    walk,
    countSteps,
    maxDepthOf,
    numbering,
    findStep,
    signature,
    isConfirmed,
    isActive,
    confirm,
    toRunConfig,
    pruneDisabled,
    hasExtractStep,
    templateVars,
    renderTemplate,
    resolveNavigateUrl,
    createCursor,
    nextAction,
    applyCond,
    afterExec,
    addTime,
    nextInput,
    currentIteration,
    addLog,
    describeStep,
    genId,
  };
})(typeof window !== 'undefined' ? window : self);
