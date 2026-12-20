/*
 * IonScrape — „Eksport mostkowy”: generator szkieletów skryptów z przepisu
 * (v0.1.41). Czysta logika (bez DOM i bez API Chrome), wspólna dla panelu
 * i testów.
 *
 * Cele (TARGETS):
 *   playwright-js  — Playwright, Node.js (.mjs)
 *   playwright-py  — Playwright, Python (.py)
 *   fetch-node     — Node 18+ fetch dla przepisu „endpoint JSON” (.mjs)
 *   curl           — skrypt powłoki z curl dla przepisu „endpoint JSON” (.sh)
 *   runner-json    — znormalizowany przepis (format import/eksportu) dla
 *                    własnego, lokalnego runnera (.json)
 * oraz fromCapturedEntry() — „Kopiuj jako fetch / curl / Python requests” dla
 * odpowiedzi z panelu podsłuchu JSON.
 *
 * BEZPIECZEŃSTWO GENEROWANIA (test: tests/codegen.test.js):
 *  - wartości z przepisu (selektory, adresy, nazwy pól, szablony) trafiają
 *    do kodu WYŁĄCZNIE jako dane: literał CONFIG serializowany przez
 *    jsLiteral (JSON.stringify + ucieczka U+2028/2029) albo pyLiteral
 *    (własny serializer: czysty ASCII, \uXXXX/\UXXXXXXXX) — nigdy przez
 *    sklejanie z kodem; w powłoce — shQuote (pojedyncze cudzysłowy),
 *  - do komentarzy trafia tylko tekst po commentSafe (bez nowych linii,
 *    znaków sterujących i separatorów linii, bez sekwencji kończącej
 *    komentarz), a dwie pierwsze linie pliku .py są STAŁE (deklaracja
 *    kodowania — wartość z przepisu nie może jej podmienić),
 *  - brak sekretów: wtyczka nie zna nagłówków autoryzacyjnych ani ciasteczek;
 *    parametry adresów wyglądające na tokeny (token, api_key, …) są
 *    zastępowane znacznikiem, a skrypt mówi, gdzie wstawić własne dane,
 *  - webhook, harmonogram, historia, zgody — nigdy nie trafiają do skryptu,
 *  - wtyczka niczego tu nie wykonuje (brak eval/new Function).
 *
 * Wierność: odwzorowane są selektory (CSS/XPath, shadow DOM „>>>”, ramka),
 * ekstrakcja tekst/HTML/atrybut z absolutyzacją URL, paginacja (klik, href,
 * wzorzec URL; infinite scroll jako ostrożny szkielet), deduplikacja, odstępy
 * i limity, typy (uproszczone), pola obliczane i zapis CSV/JSON. NIE są
 * odwzorowane (oznaczane w komentarzu „NIE ODWZOROWANO”): podstrony,
 * walidacja i strażnik strony, diff/historia, harmonogram, pobieranie
 * obrazów, pola „ze struktury” (JSON-LD), webhook. Automatyzacja kliknięć
 * (v0.1.42): kroki jako dane w CONFIG.automation + stały interpreter
 * (shared/codegen/automation.js); nieodwzorowane elementy — w komentarzu.
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};
  const CG = (global.IonScrape.Codegen = global.IonScrape.Codegen || {});
  // Napisy UI i treści generowanych skryptów (shared/strings.js) — leniwie.
  // Język wygenerowanego skryptu = język interfejsu IonScrape w chwili generowania.
  const t = (k, ...a) => (global.IonScrape && global.IonScrape.t ? global.IonScrape.t(k, ...a) : k);
  CG.t = t;

  const TARGETS = {
    'playwright-js': { label: 'Playwright (JavaScript / Node.js)', ext: 'mjs', mime: 'text/javascript' },
    'playwright-py': { label: 'Playwright (Python)', ext: 'py', mime: 'text/x-python' },
    'fetch-node': { get label() { return t('genTargetFetch'); }, ext: 'mjs', mime: 'text/javascript', endpointOnly: true },
    curl: { get label() { return t('genTargetCurl'); }, ext: 'sh', mime: 'text/x-shellscript', endpointOnly: true },
    'runner-json': { get label() { return t('genTargetRunner'); }, ext: 'json', mime: 'application/json' },
  };

  const SENSITIVE_PARAM_RE = /^(access_?token|token|auth|authorization|api_?key|apikey|key|secret|signature|sig|session|sessionid|sid|password|passwd|pass|code|jwt|bearer|credentials?)$/i;
  const REDACTED = 'WSTAW_WLASNA_WARTOSC';

  // ---------------- Bezpieczne cytowanie ----------------

  // JS: JSON jest poprawnym wyrażeniem JS; U+2028/2029 dodatkowo uciekamy
  // (dla starszych parserów), a „</” na wszelki wypadek (gdyby ktoś wkleił kod do HTML).
  function jsLiteral(value, indent = 2) {
    return JSON.stringify(value, null, indent).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029').replace(/<\//g, '<\\/');
  }

  function jsString(s) {
    return jsLiteral(String(s == null ? '' : s), 0);
  }

  // Python: literał w czystym ASCII — wszystko spoza drukowalnego ASCII jako
  // \xHH / \uXXXX / \UXXXXXXXX, cudzysłów i backslash uciekane. Nie ma
  // sposobu, by wartość „wyszła” z literału (np. przez """ albo nową linię).
  function pyString(s) {
    let out = '"';
    for (const ch of String(s == null ? '' : s)) {
      const cp = ch.codePointAt(0);
      if (ch === '\\') out += '\\\\';
      else if (ch === '"') out += '\\"';
      else if (ch === '\n') out += '\\n';
      else if (ch === '\r') out += '\\r';
      else if (ch === '\t') out += '\\t';
      else if (cp >= 0x20 && cp < 0x7f) out += ch;
      else if (cp < 0x100) out += '\\x' + cp.toString(16).padStart(2, '0');
      else if (cp < 0x10000) out += '\\u' + cp.toString(16).padStart(4, '0');
      else out += '\\U' + cp.toString(16).padStart(8, '0');
    }
    return out + '"';
  }

  function pyLiteral(value, indent = 0, step = 4) {
    const pad = (n) => ' '.repeat(n);
    if (value === null || value === undefined) return 'None';
    if (value === true) return 'True';
    if (value === false) return 'False';
    if (typeof value === 'number') return Number.isFinite(value) ? (Object.is(value, -0) ? '0' : String(value)) : 'None';
    if (typeof value === 'string') return pyString(value);
    if (Array.isArray(value)) {
      if (!value.length) return '[]';
      return '[\n' + value.map((v) => pad(indent + step) + pyLiteral(v, indent + step, step)).join(',\n') + ',\n' + pad(indent) + ']';
    }
    if (typeof value === 'object') {
      const keys = Object.keys(value);
      if (!keys.length) return '{}';
      return '{\n' + keys.map((k) => pad(indent + step) + pyString(k) + ': ' + pyLiteral(value[k], indent + step, step)).join(',\n') + ',\n' + pad(indent) + '}';
    }
    return 'None';
  }

  // Powłoka: pojedyncze cudzysłowy ('…'\''…'), bez znaku NUL.
  function shQuote(s) {
    return `'${String(s == null ? '' : s).replace(/\u0000/g, '').replace(/'/g, "'\\''")}'`;
  }

  // Tekst do komentarza (JS //, Python #, powłoka #): jedna linia, bez znaków
  // sterujących i separatorów linii, bez „*/”, przycięty.
  function commentSafe(s, max = 160) {
    return String(s == null ? '' : s)
      .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ')
      .replace(/\*\//g, '* /')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, max);
  }

  // ---------------- Komunikaty wygenerowanego skryptu ----------------
  //
  // Komunikaty, które skrypt wypisuje w czasie działania (konsola/stderr,
  // błędy), trafiają do niego jako DANE: tabela ION_MSG (jsLiteral/pyLiteral)
  // w języku interfejsu IonScrape + stała funkcja ionMsg/ion_msg z podstawieniem
  // $1…$9. Kod przebiegu jest identyczny dla każdego języka.
  const RUNTIME_MSG = {
    frameMissing: 'genRtFrameMissing',
    pageDone: 'genRtPageDone',
    noNewRows: 'genRtNoNewRows',
    httpStopped: 'genRtHttpStopped',
    requestDone: 'genRtRequestDone',
    urlProgress: 'genRtUrlProgress',
    saved: 'genRtSaved',
    httpAuthStop: 'genRtHttpAuthStop',
    httpEnd: 'genRtHttpEnd',
    clickLimit: 'genRtClickLimit',
    sensitive: { js: 'genRtSensitiveJs', py: 'genRtSensitivePy' },
    navHttpOnly: 'genRtNavHttpOnly',
    stepUnsupported: { js: 'genRtStepUnsupported', py: 'genRtStepUnsupportedPy' },
    maxTime: 'genRtMaxTime',
    loopTimeout: 'genRtLoopTimeout',
    stepSkipped: { js: 'genRtStepSkipped', py: 'genRtStepSkippedPy' },
    autoSteps: 'genRtAutoSteps',
    autoStepsValue: 'genRtAutoStepsValue',
  };
  const PH = ['$1', '$2', '$3', '$4', '$5', '$6', '$7', '$8', '$9'];

  // { nazwa: szablon z $1…$9 } dla podanych nazw komunikatów; lang: 'js' | 'py'.
  function runtimeMessages(names, lang = 'js') {
    const out = {};
    for (const n of names) {
      const k = RUNTIME_MSG[n];
      if (k) out[n] = t(typeof k === 'string' ? k : k[lang], ...PH);
    }
    return out;
  }

  /* eslint-disable no-undef */
  // Wklejana do skryptu JS (toString) — ION_MSG istnieje dopiero w skrypcie wyjściowym.
  function ionMsg(key, ...args) {
    const s = Object.prototype.hasOwnProperty.call(ION_MSG, key) ? ION_MSG[key] : key;
    return String(s).replace(/\$([1-9])/g, (m, i) => (Number(i) <= args.length ? String(args[Number(i) - 1]) : m));
  }
  /* eslint-enable no-undef */

  const PY_MSG_FN = String.raw`
def ion_msg(key, *args):
    """Komunikat skryptu z ION_MSG z podstawieniem $1...$9."""
    def repl(m):
        i = int(m.group(1))
        return str(args[i - 1]) if i <= len(args) else m.group(0)
    return re.sub(r"\$([1-9])", repl, ION_MSG.get(key, key))
`;

  // ---------------- Adresy: bez tokenów ----------------

  // Zwraca { url, redacted: [nazwy parametrów] } — wartości parametrów
  // wyglądających na sekrety zastąpione znacznikiem. Znaczniki szablonu
  // ({n}, {offset}, {cursor}) zostają bez zmian.
  function redactUrl(url) {
    const s = String(url || '');
    const redacted = [];
    const q = s.indexOf('?');
    if (q < 0) return { url: s, redacted };
    const hashAt = s.indexOf('#', q);
    const query = s.slice(q + 1, hashAt < 0 ? undefined : hashAt);
    const parts = query.split('&').map((pair) => {
      const i = pair.indexOf('=');
      const key = i < 0 ? pair : pair.slice(0, i);
      let name = key;
      try {
        name = decodeURIComponent(key.replace(/\+/g, ' '));
      } catch {
        /* zostaw surową nazwę */
      }
      if (i >= 0 && SENSITIVE_PARAM_RE.test(name) && !/^\{(n|offset|cursor)\}$/.test(pair.slice(i + 1))) {
        redacted.push(name);
        return `${key}=${REDACTED}`;
      }
      return pair;
    });
    return { url: s.slice(0, q + 1) + parts.join('&'), redacted };
  }

  // ---------------- Plan (co i jak odwzorować) ----------------

  function RS() {
    return global.IonScrape.RecipeSchema;
  }

  function sel(type, value) {
    if (!value) return null;
    return { type: type === 'xpath' ? 'xpath' : 'css', value: String(value) };
  }

  function safeName(n) {
    const FT = global.IonScrape.FieldTypes;
    return FT ? FT.isSafeFieldName(n) : !!n && !String(n).startsWith('__');
  }

  function slug(s) {
    return (
      String(s || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/ł/g, 'l')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 50) || 'przepis'
    );
  }

  function runtimeField(f, notes, isEndpoint) {
    const out = {
      name: f.name,
      sel: f.selectorType === 'struct' ? null : sel(f.selectorType, f.selector),
      // Endpoint JSON: ścieżka względna do rekordu (np. „offers[0].price”).
      path: isEndpoint ? String(f.selector || '') : null,
      attribute: f.attribute || 'text',
      relative: f.relative && f.relative.mode && f.relative.mode !== 'none' ? { ...f.relative } : null,
      transform: f.transform || null,
      type: f.type || 'text',
      typeOptions: f.typeOptions || {},
      onError: f.onError || 'empty',
    };
    if (f.selectorType === 'struct' && !isEndpoint) {
      out.unsupported = t('genFieldStructUnsupported');
      notes.push(t('genNoteStructField', commentSafe(f.name, 60), commentSafe(f.selector, 80)));
    }
    if (out.relative && out.relative.mode === 'afterLabel') notes.push(t('genNoteAfterLabel', commentSafe(f.name, 60)));
    if (['url', 'email', 'phone', 'image'].includes(out.type)) notes.push(t('genNoteTypeSimplified', commentSafe(f.name, 60), out.type));
    if (out.type === 'date' && out.typeOptions && out.typeOptions.relative) notes.push(t('genNoteRelativeDates', commentSafe(f.name, 60)));
    return out;
  }

  /**
   * Plan generowania z przepisu (postać edycyjna). Zwraca
   * { config, notes: string[], unsupported: string[], redacted: string[], source, name }.
   * config = dokładnie to, co trafi do skryptu jako dane (CONFIG).
   */
  function buildPlan(recipe, { now = Date.now() } = {}) {
    const edit = RS().normalize(JSON.parse(JSON.stringify(recipe || {})));
    const run = RS().toRunRecipe(edit);
    const notes = [];
    const unsupported = [];
    const redactedAll = new Set();
    const clean = (u) => {
      if (!u) return u;
      const r = redactUrl(u);
      r.redacted.forEach((x) => redactedAll.add(x));
      return r.url;
    };
    const fieldsSel = run.fields.filter((f) => f.kind !== 'computed' && safeName(f.name)).map((f) => runtimeField(f, notes, edit.source === 'endpoint'));
    const computedOrder = global.IonScrape.Computed ? global.IonScrape.Computed.order(run.fields).order : run.fields.filter((f) => f.kind === 'computed');
    const computed = computedOrder
      .filter((f) => safeName(f.name))
      .map((f) => ({ name: f.name, compute: { ...(f.compute || {}) }, type: f.type || 'text', typeOptions: f.typeOptions || {}, onError: f.onError || 'empty' }));
    const p = run.pagination;
    const urls = run.urlList && run.urlList.enabled && run.urlList.urls.length ? run.urlList.urls.map(clean) : [clean(edit.startUrl || '')].filter(Boolean);
    const config = {
      name: edit.name || '',
      source: edit.source,
      startUrl: clean(edit.startUrl || ''),
      urls,
      frame: edit.frame ? { url: clean(edit.frame.url || ''), name: edit.frame.name || '', index: edit.frame.index || 0 } : null,
      list: edit.source === 'list' && run.list ? sel(run.list.selectorType, run.list.itemSelector) : null,
      table: edit.source === 'table' && edit.table ? sel('css', edit.table.selector) : null,
      tableHeader: edit.table ? edit.table.header : 'auto',
      tableSkipHidden: edit.table ? edit.table.skipHidden !== false : true,
      fields: edit.source === 'table' ? [] : fieldsSel,
      computed: edit.source === 'table' ? [] : computed,
      pagination: {
        enabled: !!p.enabled,
        mode: p.mode,
        next: p.selector ? sel(p.selectorType, p.selector) : null,
        maxPages: p.maxPages,
        delayMs: Math.max(300, p.delayMs || 0),
        stepTimeoutMs: p.stepTimeoutMs,
        urlPattern: p.urlPattern ? { pattern: clean(p.urlPattern.pattern || ''), from: p.urlPattern.from, to: p.urlPattern.to, step: p.urlPattern.step || 1 } : null,
      },
      dedupe: { enabled: !!run.dedupe.enabled, keyFields: (run.dedupe.keyFields || []).filter(safeName) },
      endpoint: edit.source === 'endpoint' && edit.endpoint ? { ...JSON.parse(JSON.stringify(edit.endpoint)), url: clean(edit.endpoint.url) } : null,
      // Odstęp między adresami z listy URL-i / żądaniami endpointu (ms).
      delayMs: Math.max(500, (run.urlList && run.urlList.settings && run.urlList.settings.delayMs) || (edit.endpoint && edit.endpoint.paging && edit.endpoint.paging.delayMs) || 1000),
      output: { csv: `wyniki-${slug(edit.name)}.csv`, json: `wyniki-${slug(edit.name)}.json` },
      // Automatyzacja kliknięć (v0.1.42, shared/codegen/automation.js) — kroki jako DANE.
      automation: null,
    };
    if (CG.Automation && run.automation) config.automation = CG.Automation.plan(run.automation, { notes, unsupported, clean });
    else if (run.automation && (run.automation.steps || []).length) unsupported.push(t('genUnsAutomationNoModule'));
    if (config.frame) notes.push(t('genNoteFrame'));
    if (config.list && config.list.type === 'css' && config.list.value.includes('>>>')) notes.push(t('genNoteShadow'));
    if (config.pagination.enabled && config.pagination.mode === 'infinite-scroll') notes.push(t('genNoteInfinite'));
    if (edit.source === 'table') notes.push(t('genNoteTable'));
    if (edit.detail && edit.detail.enabled) unsupported.push(t('genUnsDetail'));
    if (edit.validation) unsupported.push(t('genUnsValidation'));
    if (edit.diff && edit.diff.enabled) unsupported.push(t('genUnsDiff'));
    if (edit.schedule && edit.schedule.enabled) unsupported.push(t('genUnsSchedule'));
    if (edit.images && edit.images.auto) unsupported.push(t('genUnsImages'));
    if (edit.webhook && edit.webhook.enabled) unsupported.push(t('genUnsWebhook'));
    if (fieldsSel.some((f) => f.unsupported)) unsupported.push(t('genUnsStructFields'));
    // „Warstwa nad stroną” (v0.1.43): klasyfikacja regułami i opcja warstwy
    // NIE są odwzorowane; adnotacje i reguły ukrywania w ogóle nie trafiają
    // do generatora (osobne klucze storage — ten moduł ich nie zna).
    if (global.IonScrape.Classify && global.IonScrape.Classify.hasRules(edit.classify)) unsupported.push(t('genUnsClassify', commentSafe(edit.classify.column || global.IonScrape.Classify.DEFAULT_COLUMN, 40)));
    if (edit.layer && edit.layer.skipHidden) unsupported.push(t('genUnsLayerSkip'));
    if (redactedAll.size) notes.push(t('genNoteRedacted', [...redactedAll].map((x) => commentSafe(x, 30)).join(', ')));
    return { config, notes, unsupported, redacted: [...redactedAll], source: edit.source, name: edit.name || '', now, edit };
  }

  // ---------------- Nagłówek i zasady ----------------

  function fairLines() {
    return [t('genFairTitle'), ` - ${t('genFair1')}`, ` - ${t('genFair2')}`, ` - ${t('genFair3')}`, `   ${t('genFair4')}`, ` - ${t('genFair5')}`];
  }

  function headerLines(plan, { target, version, now }) {
    const d = new Date(now != null ? now : Date.now()).toISOString();
    const lines = [
      `IonScrape ${commentSafe(version || '', 20)} — ${TARGETS[target].label}`,
      t('genHdrRecipe', commentSafe(plan.name || t('genHdrNoName'), 120), plan.source, RS().SCHEMA_VERSION),
      t('genHdrGenerated', d),
      t('genHdrStartUrl', commentSafe(plan.config.startUrl || t('genHdrNone'), 160)),
      t('genHdrSkeleton'),
      '',
      ...fairLines(),
    ];
    if (plan.notes.length) lines.push('', t('genHdrNotes'), ...plan.notes.map((n) => ` - ${commentSafe(n, 300)}`));
    if (plan.unsupported.length) lines.push('', t('genHdrUnsupported'), ...plan.unsupported.map((n) => ` - ${commentSafe(n, 200)}`));
    return lines;
  }

  function comment(lines, prefix) {
    return lines.map((l) => (l ? `${prefix} ${l}` : prefix)).join('\n');
  }

  // ---------------- Runner JSON ----------------

  // Format pliku = eksport przepisów (shared/recipeTransfer.js) z JEDNYM
  // przepisem: bez webhooka, harmonogramu (stanu), historii i zgód.
  function runnerJson(recipe, { now = Date.now(), version = '', hostname = '' } = {}) {
    const RT = global.IonScrape.RecipeTransfer;
    const edit = RS().normalize(JSON.parse(JSON.stringify(recipe || {})));
    let host = hostname;
    if (!host) {
      try {
        host = new URL(edit.startUrl || '').hostname;
      } catch {
        host = 'localhost';
      }
    }
    const data = RT.buildExport([{ hostname: host || 'localhost', recipe: edit }], { now, generator: `IonScrape ${version}`.trim() });
    return JSON.stringify(data, null, 2);
  }

  // ---------------- API ----------------

  function filenameFor(recipe, target) {
    const base = `ionscrape-${slug(recipe && recipe.name)}`;
    const ext = TARGETS[target] ? TARGETS[target].ext : 'txt';
    return target === 'runner-json' ? `${base}-przepis.${ext}` : `${base}.${ext}`;
  }

  function availableTargets(recipe) {
    const isEndpoint = recipe && recipe.source === 'endpoint';
    return Object.keys(TARGETS).filter((t) => !TARGETS[t].endpointOnly || isEndpoint);
  }

  /**
   * generate(recipe, target, { now, version }) →
   *   { ok, code, filename, mime, notes, unsupported, error }
   */
  function generate(recipe, target, opts = {}) {
    if (!TARGETS[target]) return { ok: false, error: t('genErrUnknownTarget', target) };
    if (!recipe) return { ok: false, error: t('genErrNoRecipe') };
    const now = opts.now != null ? opts.now : Date.now();
    const version = opts.version || '';
    if (TARGETS[target].endpointOnly && recipe.source !== 'endpoint') return { ok: false, error: t('genErrEndpointOnly') };
    const out = (code, plan) => ({
      ok: true,
      code,
      filename: filenameFor(recipe, target),
      mime: TARGETS[target].mime,
      notes: plan ? plan.notes : [],
      unsupported: plan ? plan.unsupported : [],
      error: null,
    });
    if (target === 'runner-json') return out(runnerJson(recipe, { now, version, hostname: opts.hostname }), null);
    const plan = buildPlan(recipe, { now });
    const ctx = { target, version, now, header: headerLines(plan, { target, version, now }) };
    if (target === 'playwright-js') return out(CG.Playwright.js(plan, ctx), plan);
    if (target === 'playwright-py') return out(CG.Playwright.py(plan, ctx), plan);
    if (target === 'fetch-node') return out(CG.Http.fetchNode(plan, ctx), plan);
    if (target === 'curl') return out(CG.Http.curlScript(plan, ctx), plan);
    return { ok: false, error: t('genErrUnsupportedTarget') };
  }

  Object.assign(CG, {
    TARGETS,
    REDACTED,
    SENSITIVE_PARAM_RE,
    jsLiteral,
    jsString,
    pyString,
    pyLiteral,
    shQuote,
    commentSafe,
    runtimeMessages,
    ionMsg,
    PY_MSG_FN,
    comment,
    redactUrl,
    buildPlan,
    headerLines,
    runnerJson,
    filenameFor,
    availableTargets,
    generate,
    slug,
  });
})(typeof window !== 'undefined' ? window : self);
