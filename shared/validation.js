/*
 * IonScrape — walidacja wyniku i alerty na poziomie DANYCH (czysta logika,
 * bez DOM i bez chrome.*). Od v0.1.39, schemat przepisu v6.
 *
 * JEDEN moduł używany przez:
 *  - service worker (background/runValidation.js) — przebiegi w tle,
 *    harmonogram, partie URL-i: wynik walidacji w historii, alerty, badge,
 *  - panel (popup/modules/runStep.js) — podgląd „co by się nie zgadzało”
 *    na wynikach przed eksportem (wiersze z błędami wyróżnione/filtrowalne),
 *  - import/eksport przepisów (shared/recipeTransfer.js) — normalizacja reguł.
 *
 * Reguły POLA (field.validation): wymagane/niepuste, wzorzec (regex, z
 * limitem długości i odrzucaniem wyrażeń grożących katastrofalnym
 * nawracaniem), zakres liczbowy/dat (min/max — po typie pola z
 * shared/fieldTypes.js), dozwolone wartości, długość, unikalność w
 * przebiegu, maks. zmiana względem poprzedniego przebiegu (%, po kluczu
 * wiersza), „powinno się zmieniać” (alert, gdy identyczne przez N przebiegów)
 * oraz własne progi pola (% pustych / % niepoprawnych).
 *
 * Progi PRZEBIEGU (recipe.validation): min. liczba wierszy, maks. spadek
 * liczby wierszy względem poprzedniego przebiegu (%), domyślne progi pól,
 * N kolejnych przebiegów dla alertów o regresji, strażnik strony
 * (content/pageGuard.js), zatrzymywanie partii po blokadzie, opcjonalna
 * kolumna techniczna __walidacja.
 *
 * Stan do porównań między przebiegami („stan walidacji” przepisu) jest
 * kompaktowy: liczba wierszy, per pole liczniki serii (puste / identyczne),
 * skrót zbioru wartości, kody alertów poprzedniego przebiegu i — tylko dla
 * pól z regułą „zmiana względem poprzedniego” — wartości liczbowe po kluczu
 * (maks. MAX_STATE_VALUES na pole). Stan przesuwa się wyłącznie po pełnym,
 * zaakceptowanym przebiegu (jak linia bazowa diff).
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};

  const COLUMN = '__walidacja';
  const COLUMN_SEP = '; ';
  const MAX_COLUMN_LEN = 1000;
  const STATE_VERSION = 1;
  const MAX_STATE_VALUES = 2000;
  const MAX_HASH_VALUES = 5000;
  const MAX_ALLOWED = 200;
  // Zakresy liczbowe reguł [min, max] — normalizacja i walidacja inline w panelu (v0.1.46).
  const NUM_LIMITS = {
    minLength: [0, 100000],
    maxLength: [0, 100000],
    maxChangePct: [0, 100000],
    maxEmptyPct: [0, 100],
    maxInvalidPct: [0, 100],
    minRows: [0, 1000000],
    maxRowDropPct: [0, 100],
    streakRuns: [2, 50],
  };
  const LIMITS = {
    pattern: 200, // długość wyrażenia regularnego (jak w polach obliczanych)
    regexInput: 2000, // ile znaków wartości sprawdza wzorzec (ochrona przed ReDoS)
    allowedItem: 200,
  };
  // Napisy UI z shared/strings.js (leniwie — moduł bywa ładowany bez niego).
  const t = (k, ...a) => (global.IonScrape && global.IonScrape.t ? global.IonScrape.t(k, ...a) : k);

  // Mapa kod → klucz napisu; wartości czytane w chwili użycia (getter), żeby
  // `RULE_LABELS[kod]` / `PAGE_LABELS[kod]` dawało napis w języku UI.
  function labelMap(keys) {
    const out = {};
    for (const [code, key] of Object.entries(keys)) Object.defineProperty(out, code, { enumerable: true, get: () => t(key) });
    return Object.freeze(out);
  }

  const RULES = ['required', 'pattern', 'range', 'allowed', 'length', 'unique', 'change'];
  const RULE_LABELS = labelMap({
    required: 'sxRuleRequired',
    pattern: 'sxRulePattern',
    range: 'sxRuleRange',
    allowed: 'sxRuleAllowed',
    length: 'sxRuleLength',
    unique: 'sxRuleUnique',
    change: 'sxRuleChange',
  });
  // Kategorie strażnika strony (content/pageGuard.js).
  const PAGE_CATEGORIES = ['ok', 'login', 'captcha', 'blocked', 'error', 'consent', 'empty'];
  const PAGE_LABELS = labelMap({
    ok: 'sxPageOk',
    login: 'sxPageLogin',
    captcha: 'sxPageCaptcha',
    blocked: 'sxPageBlocked',
    error: 'sxPageError',
    consent: 'sxPageConsent',
    empty: 'sxPageEmpty',
  });
  // Kategorie, po których partia może zatrzymać kolejne adresy z tej domeny.
  const BLOCK_CATEGORIES = ['captcha', 'blocked'];

  const DEFAULT_RECIPE = {
    pageGuard: true,
    stopBatchOnBlock: true,
    minRows: 1,
    maxRowDropPct: 50,
    maxEmptyPct: null,
    maxInvalidPct: 0,
    streakRuns: 3,
    markColumn: false,
  };

  function FT() {
    return global.IonScrape.FieldTypes;
  }

  function isEmpty(v) {
    return v === null || v === undefined || (typeof v === 'string' && v.trim() === '');
  }

  function numOrNull(v, min, max) {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(String(v).replace(',', '.'));
    if (!Number.isFinite(n)) return null;
    return Math.min(max, Math.max(min, n));
  }

  function intOrNull(v, min, max) {
    const n = numOrNull(v, min, max);
    return n === null ? null : Math.round(n);
  }

  // ---------------------------------------------------------------------------
  // Normalizacja konfiguracji
  // ---------------------------------------------------------------------------

  function emptyFieldRules() {
    return {
      required: false,
      pattern: '',
      ignoreCase: false,
      min: '',
      max: '',
      allowed: [],
      minLength: null,
      maxLength: null,
      unique: false,
      maxChangePct: null,
      shouldChange: false,
      maxEmptyPct: null,
      maxInvalidPct: null,
    };
  }

  function boundValue(v) {
    if (v === null || v === undefined) return '';
    const s = String(v).trim().slice(0, 40);
    return s;
  }

  function normalizeAllowed(list) {
    const src = Array.isArray(list) ? list : typeof list === 'string' ? list.split(/\r?\n|;/) : [];
    const out = [];
    for (const item of src) {
      const s = String(item == null ? '' : item).trim().slice(0, LIMITS.allowedItem);
      if (s && !out.includes(s)) out.push(s);
      if (out.length >= MAX_ALLOWED) break;
    }
    return out;
  }

  function normalizeFieldRules(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const out = emptyFieldRules();
    out.required = !!r.required;
    out.pattern = typeof r.pattern === 'string' ? r.pattern.slice(0, LIMITS.pattern) : '';
    out.ignoreCase = !!r.ignoreCase;
    out.min = boundValue(r.min);
    out.max = boundValue(r.max);
    out.allowed = normalizeAllowed(r.allowed);
    out.minLength = intOrNull(r.minLength, ...NUM_LIMITS.minLength);
    out.maxLength = intOrNull(r.maxLength, ...NUM_LIMITS.maxLength);
    out.unique = !!r.unique;
    out.maxChangePct = numOrNull(r.maxChangePct, ...NUM_LIMITS.maxChangePct);
    out.shouldChange = !!r.shouldChange;
    out.maxEmptyPct = numOrNull(r.maxEmptyPct, ...NUM_LIMITS.maxEmptyPct);
    out.maxInvalidPct = numOrNull(r.maxInvalidPct, ...NUM_LIMITS.maxInvalidPct);
    return out;
  }

  function hasFieldRules(rules) {
    if (!rules) return false;
    const r = normalizeFieldRules(rules);
    return !!(
      r.required ||
      r.pattern ||
      r.min !== '' ||
      r.max !== '' ||
      r.allowed.length ||
      r.minLength !== null ||
      r.maxLength !== null ||
      r.unique ||
      r.maxChangePct !== null ||
      r.shouldChange ||
      r.maxEmptyPct !== null ||
      r.maxInvalidPct !== null
    );
  }

  function normalizeRecipeConfig(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    return {
      pageGuard: r.pageGuard !== false,
      stopBatchOnBlock: r.stopBatchOnBlock !== false,
      minRows: r.minRows === undefined ? DEFAULT_RECIPE.minRows : intOrNull(r.minRows, ...NUM_LIMITS.minRows),
      maxRowDropPct: r.maxRowDropPct === undefined ? DEFAULT_RECIPE.maxRowDropPct : numOrNull(r.maxRowDropPct, ...NUM_LIMITS.maxRowDropPct),
      maxEmptyPct: numOrNull(r.maxEmptyPct, ...NUM_LIMITS.maxEmptyPct),
      maxInvalidPct: r.maxInvalidPct === undefined ? DEFAULT_RECIPE.maxInvalidPct : numOrNull(r.maxInvalidPct, ...NUM_LIMITS.maxInvalidPct),
      streakRuns: intOrNull(r.streakRuns, ...NUM_LIMITS.streakRuns) || DEFAULT_RECIPE.streakRuns,
      markColumn: !!r.markColumn,
    };
  }

  // ---------------------------------------------------------------------------
  // Wzorzec (regex) z ochroną przed katastrofalnym nawracaniem
  // ---------------------------------------------------------------------------

  // Heurystyka (nie dowód!): odrzucamy typowe konstrukcje ReDoS —
  // kwantyfikowaną grupę zawierającą kwantyfikator („(a+)+”, „(\w*)*”,
  // „(a{1,9})+”), kwantyfikowaną alternatywę („(a|aa)+”) i odwołania
  // wsteczne. Dodatkowo wartość jest przycinana do LIMITS.regexInput znaków.
  const NESTED_QUANT = /\((?:[^()\\]|\\.)*(?:[+*]|\{\d+,?\d*\})(?:[^()\\]|\\.)*\)\s*(?:[+*]|\{\d+,?\d*\})/;
  const QUANT_ALTERNATION = /\((?:[^()\\]|\\.)*\|(?:[^()\\]|\\.)*\)\s*(?:[+*]|\{\d+,?\d*\})/;
  const BACKREF = /\\[1-9]|\\k</;

  function checkPattern(source) {
    const s = String(source || '');
    if (!s) return { ok: true, empty: true };
    if (s.length > LIMITS.pattern) return { ok: false, error: t('sxPatTooLong', LIMITS.pattern) };
    if (NESTED_QUANT.test(s) || QUANT_ALTERNATION.test(s)) {
      return { ok: false, error: t('sxPatNested') };
    }
    if (BACKREF.test(s)) return { ok: false, error: t('sxPatBackref') };
    try {
      new RegExp(s);
    } catch (err) {
      return { ok: false, error: t('sxPatInvalid', String((err && err.message) || err).slice(0, 80)) };
    }
    return { ok: true };
  }

  function compilePattern(rules) {
    if (!rules.pattern) return { re: null, error: null };
    const c = checkPattern(rules.pattern);
    if (!c.ok) return { re: null, error: c.error };
    return { re: new RegExp(rules.pattern, rules.ignoreCase ? 'i' : ''), error: null };
  }

  // ---------------------------------------------------------------------------
  // Wartości i typy
  // ---------------------------------------------------------------------------

  const NUMERIC_TYPES = ['number', 'price', 'percent'];

  // Liczba z wartości pola (po normalizacji typów wartość jest już liczbą;
  // tekst — np. cena z walutą jako sufiks — parsujemy). Pusta wartość NIE
  // jest zerem.
  function asNumber(v) {
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    if (typeof v === 'boolean' || isEmpty(v)) return null;
    const F = FT();
    if (F && F.parseNumber) {
      const r = F.parseNumber(String(v), { locale: 'auto' });
      return r && r.ok && Number.isFinite(r.value) ? r.value : null;
    }
    const n = Number(String(v).replace(',', '.'));
    return Number.isFinite(n) ? n : null;
  }

  function asDateMs(v) {
    if (isEmpty(v)) return null;
    const s = String(v).trim();
    // „2024-05-01” traktujemy jak północ czasu lokalnego (jak w UI min/max).
    const ms = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T00:00:00`).getTime() : Date.parse(s);
    return Number.isFinite(ms) ? ms : null;
  }

  // Rodzaj zakresu: 'date' dla typu data, 'number' w pozostałych przypadkach
  // (typy liczbowe, pola obliczane z wynikiem liczbowym, tekst z liczbą).
  function rangeKind(field, rules) {
    const type = (field && field.type) || 'text';
    if (type === 'date') return 'date';
    if (NUMERIC_TYPES.includes(type)) return 'number';
    if (asNumber(rules.min) === null && asNumber(rules.max) === null && (asDateMs(rules.min) !== null || asDateMs(rules.max) !== null)) return 'date';
    return 'number';
  }

  function fmt(n) {
    if (typeof n !== 'number') return String(n);
    return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
  }

  function valueText(v) {
    if (v === null || v === undefined) return '';
    return typeof v === 'string' ? v : String(v);
  }

  // ---------------------------------------------------------------------------
  // Klucz wiersza (dla reguły „zmiana względem poprzedniego przebiegu”)
  // ---------------------------------------------------------------------------

  function keyFieldsOf(recipe) {
    const d = recipe && recipe.diff && recipe.diff.keyFields;
    if (d && d.length) return d.slice();
    const k = recipe && recipe.dedupe && recipe.dedupe.keyFields;
    return k && k.length ? k.slice() : [];
  }

  function rowKey(row, keyFields) {
    return keyFields.map((k) => valueText(row && row[k])).join('||');
  }

  // ---------------------------------------------------------------------------
  // Pola przepisu z regułami
  // ---------------------------------------------------------------------------

  function recipeFields(recipe) {
    const r = recipe || {};
    const out = [...(r.fields || [])];
    if (r.detail && r.detail.enabled) out.push(...(r.detail.fields || []));
    return out.filter((f) => f && f.name && !String(f.name).startsWith('__'));
  }

  // Nazwy kolumn danych: pola przepisu + (np. przepis „tabela”) kolumny
  // z wierszy, bez technicznych „__”.
  function dataColumns(rows, recipe) {
    const names = recipeFields(recipe).map((f) => f.name);
    if (!names.length) {
      for (const row of (rows || []).slice(0, 200)) for (const k of Object.keys(row || {})) if (!k.startsWith('__') && !names.includes(k)) names.push(k);
    }
    return names;
  }

  // ---------------------------------------------------------------------------
  // Walidacja wierszy
  // ---------------------------------------------------------------------------

  // Zwraca { total, invalidRows, rowIssues: [{ index, issues: [{ field, rule, message }] }],
  //          fields: { [nazwa]: { total, empty, filled, invalid, byRule, typeErrors } },
  //          configErrors: [{ field, message }], changeSkipped: bool }
  function validateRows(rows, recipe, { prevValues = null } = {}) {
    const list = rows || [];
    const fieldDefs = recipeFields(recipe);
    const byName = new Map(fieldDefs.map((f) => [f.name, f]));
    const columns = dataColumns(list, recipe);
    const keyFields = keyFieldsOf(recipe);
    const result = { total: list.length, invalidRows: 0, rowIssues: [], fields: {}, configErrors: [], changeSkipped: false };
    const compiled = {};
    for (const name of columns) {
      const def = byName.get(name);
      const rules = def && def.validation ? normalizeFieldRules(def.validation) : emptyFieldRules();
      const pat = compilePattern(rules);
      if (pat.error) result.configErrors.push({ field: name, message: t('sxCfgPattern', pat.error) });
      const kind = rangeKind(def, rules);
      const min = rules.min === '' ? null : kind === 'date' ? asDateMs(rules.min) : asNumber(rules.min);
      const max = rules.max === '' ? null : kind === 'date' ? asDateMs(rules.max) : asNumber(rules.max);
      if (rules.min !== '' && min === null) result.configErrors.push({ field: name, message: t('sxCfgMin', rules.min) });
      if (rules.max !== '' && max === null) result.configErrors.push({ field: name, message: t('sxCfgMax', rules.max) });
      if (rules.maxChangePct !== null && !keyFields.length) result.changeSkipped = true;
      compiled[name] = {
        rules,
        re: pat.re,
        kind,
        min,
        max,
        allowed: rules.allowed.length ? new Set(rules.allowed.map((a) => a.toLowerCase())) : null,
        seen: rules.unique ? new Set() : null,
        prev: rules.maxChangePct !== null && keyFields.length && prevValues ? prevValues[name] || null : null,
      };
      result.fields[name] = { total: 0, empty: 0, filled: 0, invalid: 0, byRule: {}, typeErrors: 0 };
    }
    const typeErrorField = (row) => {
      const e = row && row[FT() ? FT().ERRORS_COLUMN : '__bledy'];
      if (!e) return [];
      return String(e)
        .split(' | ')
        .map((p) => p.slice(0, Math.max(0, p.indexOf(': '))))
        .filter(Boolean);
    };

    list.forEach((row, index) => {
      const issues = [];
      const key = keyFields.length ? rowKey(row, keyFields) : null;
      for (const err of typeErrorField(row)) if (result.fields[err]) result.fields[err].typeErrors++;
      for (const name of columns) {
        const c = compiled[name];
        const st = result.fields[name];
        const v = row ? row[name] : undefined;
        st.total++;
        const add = (rule, message) => {
          issues.push({ field: name, rule, message });
          st.byRule[rule] = (st.byRule[rule] || 0) + 1;
        };
        if (isEmpty(v)) {
          st.empty++;
          if (c.rules.required) add('required', t('sxIssRequired'));
          continue;
        }
        st.filled++;
        const text = valueText(v);
        if (c.re && !c.re.test(text.slice(0, LIMITS.regexInput))) add('pattern', t('sxIssPattern'));
        if (c.min !== null || c.max !== null) {
          const n = c.kind === 'date' ? asDateMs(v) : asNumber(v);
          if (n === null) add('range', c.kind === 'date' ? t('sxIssNotDate') : t('sxIssNotNumber'));
          else if (c.min !== null && n < c.min) add('range', t('sxIssBelowMin', c.kind === 'date' ? c.rules.min : fmt(c.min)));
          else if (c.max !== null && n > c.max) add('range', t('sxIssAboveMax', c.kind === 'date' ? c.rules.max : fmt(c.max)));
        }
        if (c.allowed && !c.allowed.has(text.trim().toLowerCase())) add('allowed', t('sxIssNotAllowed', text.slice(0, 40)));
        if (c.rules.minLength !== null && text.length < c.rules.minLength) add('length', t('sxIssTooShort', text.length, c.rules.minLength));
        else if (c.rules.maxLength !== null && text.length > c.rules.maxLength) add('length', t('sxIssTooLong', text.length, c.rules.maxLength));
        if (c.seen) {
          const u = text.trim().toLowerCase();
          if (c.seen.has(u)) add('unique', t('sxIssDuplicate'));
          else c.seen.add(u);
        }
        if (c.prev && key !== null && Object.prototype.hasOwnProperty.call(c.prev, key)) {
          const old = c.prev[key];
          const now = asNumber(v);
          // Poprzednia wartość 0 albo brak liczby — procent zmiany nie ma sensu.
          if (typeof old === 'number' && old !== 0 && now !== null) {
            const pct = (Math.abs(now - old) / Math.abs(old)) * 100;
            if (pct > c.rules.maxChangePct) add('change', t('sxIssChange', fmt(pct), fmt(old), fmt(now), fmt(c.rules.maxChangePct)));
          }
        }
      }
      for (const name of new Set(issues.map((i) => i.field))) result.fields[name].invalid++;
      if (issues.length) {
        result.invalidRows++;
        result.rowIssues.push({ index, issues });
      }
    });
    return result;
  }

  // Mapa index → issues (dla panelu: wyróżnianie i filtrowanie wierszy).
  function issuesByIndex(result) {
    const m = new Map();
    for (const r of (result && result.rowIssues) || []) m.set(r.index, r.issues);
    return m;
  }

  function describeIssues(issues) {
    return (issues || []).map((i) => `${i.field}: ${i.message}`).join(COLUMN_SEP);
  }

  // Opcjonalna kolumna techniczna __walidacja (prefiks „__” — diff i
  // deduplikacja ją pomijają). Zwraca NOWĄ tablicę (kopie zmienionych wierszy).
  function annotateRows(rows, result) {
    const m = issuesByIndex(result);
    return (rows || []).map((row, i) => {
      const issues = m.get(i);
      if (!issues) return row;
      return { ...row, [COLUMN]: describeIssues(issues).slice(0, MAX_COLUMN_LEN) };
    });
  }

  // ---------------------------------------------------------------------------
  // Stan między przebiegami i alerty przebiegu
  // ---------------------------------------------------------------------------

  function emptyState() {
    return { version: STATE_VERSION, at: null, rowCount: null, signature: '', fields: {}, values: {}, codes: [] };
  }

  // FNV-1a — skrót wielozbioru wartości pola (kolejność bez znaczenia,
  // krotność ma znaczenie: sortujemy po punktach kodowych).
  function valuesHash(rows, name) {
    const vals = [];
    for (const row of rows || []) {
      if (vals.length >= MAX_HASH_VALUES) break;
      vals.push(valueText(row && row[name]));
    }
    vals.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const s = `${vals.length}\u0001${vals.join('\u0000')}`;
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(36);
  }

  function pct(part, total) {
    return total ? (part / total) * 100 : 0;
  }

  function alert(code, severity, message, extra) {
    return { code, severity, message, ...(extra || {}) };
  }

  // Alerty na poziomie przebiegu + stan do zapisania (jeśli przebieg jest
  // zaakceptowany). `pages`: { rejected, suspect, reasons: [{ url, category, level, reason }] }.
  // Zwraca { alerts, nextState, verdict }.
  function evaluateRun({ rows, recipe, result, prevState, pages = null, signature = '', now = Date.now() }) {
    const cfg = normalizeRecipeConfig(recipe && recipe.validation);
    const list = rows || [];
    const res = result || validateRows(list, recipe, { prevValues: prevState && prevState.values });
    const prev = prevState && prevState.version === STATE_VERSION ? prevState : emptyState();
    const sameSig = (prev.signature || '') === (signature || '');
    const prevFields = sameSig ? prev.fields || {} : {};
    const fieldDefs = new Map(recipeFields(recipe).map((f) => [f.name, f]));
    const alerts = [];
    const N = cfg.streakRuns;

    // Strona: odrzucone / podejrzane (content/pageGuard.js).
    if (pages && pages.rejected) {
      const first = (pages.reasons || []).find((r) => r.level === 'reject');
      alerts.push(
        alert('page-rejected', 'error', first ? t('sxAlPageRejected', pages.rejected, pages.rejectedRows || 0, PAGE_LABELS[first.category] || first.category, first.reason) : t('sxAlPageRejectedNoReason', pages.rejected, pages.rejectedRows || 0), {
          category: first ? first.category : null,
        })
      );
    }
    if (pages && pages.suspect) {
      const first = (pages.reasons || []).find((r) => r.level === 'suspect');
      alerts.push(
        alert('page-suspect', 'warn', (first ? t('sxAlPageSuspect', pages.suspect, PAGE_LABELS[first.category] || first.category, first.reason) : t('sxAlPageSuspectNoReason', pages.suspect)).trim(), {
          category: first ? first.category : null,
        })
      );
    }

    // Liczba wierszy.
    if (cfg.minRows !== null && list.length < cfg.minRows) {
      alerts.push(alert('rows-min', list.length === 0 ? 'error' : 'warn', t('sxAlRowsMin', list.length, cfg.minRows)));
    }
    if (cfg.maxRowDropPct !== null && prev.rowCount && list.length < prev.rowCount) {
      const drop = pct(prev.rowCount - list.length, prev.rowCount);
      // Minimalna różnica bezwzględna (2 wiersze) — mała lista nie „flapuje”.
      if (drop > cfg.maxRowDropPct && prev.rowCount - list.length >= 2) {
        alerts.push(alert('rows-drop', 'warn', t('sxAlRowsDrop', fmt(drop), prev.rowCount, list.length, fmt(cfg.maxRowDropPct))));
      }
    }

    for (const ce of res.configErrors) alerts.push(alert(`config:${ce.field}`, 'warn', t('sxAlCfgRule', ce.field, ce.message)));
    if (res.changeSkipped) alerts.push(alert('config:change-key', 'warn', t('sxAlCfgChangeKey')));

    const nextFields = {};
    const nextValues = {};
    const keyFields = keyFieldsOf(recipe);
    for (const [name, st] of Object.entries(res.fields)) {
      const def = fieldDefs.get(name);
      const rules = def && def.validation ? normalizeFieldRules(def.validation) : emptyFieldRules();
      const maxEmpty = rules.maxEmptyPct !== null ? rules.maxEmptyPct : cfg.maxEmptyPct;
      const maxInvalid = rules.maxInvalidPct !== null ? rules.maxInvalidPct : cfg.maxInvalidPct;
      if (st.total && maxEmpty !== null && pct(st.empty, st.total) > maxEmpty) {
        alerts.push(alert(`field-empty:${name}`, 'warn', t('sxAlFieldEmpty', name, fmt(pct(st.empty, st.total)), st.empty, st.total, fmt(maxEmpty)), { field: name }));
      }
      // Puste pola wymagane liczą się do „pustych”, nie podwójnie do „niepoprawnych”.
      const invalidNonEmpty = Object.entries(st.byRule).filter(([r]) => r !== 'required').reduce((s, [, n]) => s + n, 0);
      const invalidCount = st.invalid;
      if (st.total && maxInvalid !== null && invalidCount && pct(invalidCount, st.total) > maxInvalid) {
        const parts = Object.entries(st.byRule).map(([r, n]) => `${RULE_LABELS[r] || r}: ${n}`);
        alerts.push(
          alert(`field-invalid:${name}`, 'warn', t('sxAlFieldInvalid', name, fmt(pct(invalidCount, st.total)), parts.join(', '), fmt(maxInvalid)), {
            field: name,
            invalid: invalidCount,
            invalidNonEmpty,
          })
        );
      }
      const p = prevFields[name] || {};
      const allEmpty = st.total > 0 && st.filled === 0;
      const hash = valuesHash(list, name);
      const f = {
        emptyStreak: allEmpty ? (p.emptyStreak || 0) + 1 : 0,
        sameRuns: !allEmpty && p.lastHash === hash ? (p.sameRuns || 1) + 1 : allEmpty ? 0 : 1,
        lastHash: hash,
        everFilled: !!p.everFilled || st.filled > 0,
        typeErrors: st.typeErrors,
      };
      nextFields[name] = f;
      if (f.emptyStreak >= N && (rules.required || p.everFilled)) {
        alerts.push(alert(`field-empty-streak:${name}`, 'error', t('sxAlEmptyStreak', name, f.emptyStreak), { field: name }));
      }
      if (rules.shouldChange && f.sameRuns >= N) {
        alerts.push(alert(`field-same-streak:${name}`, 'warn', t('sxAlSameStreak', name, f.sameRuns), { field: name }));
      }
      if (st.typeErrors && !(p.typeErrors > 0) && prevState && sameSig && prevFields[name]) {
        alerts.push(alert(`field-type-errors:${name}`, 'warn', t('sxAlTypeErrors', name, st.typeErrors), { field: name }));
      }
      if (rules.maxChangePct !== null && keyFields.length) {
        const m = {};
        let n = 0;
        for (const row of list) {
          if (n >= MAX_STATE_VALUES) break;
          const num = asNumber(row && row[name]);
          if (num === null) continue;
          m[rowKey(row, keyFields)] = num;
          n++;
        }
        nextValues[name] = m;
      }
    }

    // „Nowy wzorzec błędów”: kod alertu, którego nie było w poprzednim
    // zaakceptowanym przebiegu.
    const prevCodes = new Set(prev.codes || []);
    for (const a of alerts) a.isNew = !prevCodes.has(a.code);

    const nextState = {
      version: STATE_VERSION,
      at: now,
      rowCount: list.length,
      signature: signature || '',
      fields: nextFields,
      values: nextValues,
      codes: alerts.map((a) => a.code).slice(0, 100),
    };
    const verdict = pages && pages.rejected && !list.length ? 'rejected' : pages && pages.rejected ? 'partial' : alerts.length ? 'alert' : 'ok';
    return { alerts, nextState, verdict };
  }

  // Kompaktowe podsumowanie do rekordu historii (bez listy wierszy).
  function summarize(result, evaluation, pages) {
    const fields = {};
    let n = 0;
    for (const [name, st] of Object.entries((result && result.fields) || {})) {
      if (n++ >= 50) break;
      fields[name] = { total: st.total, empty: st.empty, invalid: st.invalid, byRule: { ...st.byRule }, typeErrors: st.typeErrors };
    }
    return {
      verdict: (evaluation && evaluation.verdict) || 'ok',
      invalidRows: (result && result.invalidRows) || 0,
      totalRows: (result && result.total) || 0,
      fields,
      alerts: ((evaluation && evaluation.alerts) || []).slice(0, 30).map((a) => ({
        code: a.code,
        severity: a.severity,
        message: String(a.message).slice(0, 300),
        isNew: !!a.isNew,
      })),
      pages: pages
        ? {
            rejected: pages.rejected || 0,
            suspect: pages.suspect || 0,
            rejectedRows: pages.rejectedRows || 0,
            reasons: (pages.reasons || []).slice(0, 10),
          }
        : null,
    };
  }

  // ---------------------------------------------------------------------------
  // Strażnik strony: decyzja dla wyniku content/pageGuard.js
  // ---------------------------------------------------------------------------

  // page: { category, level: 'ok'|'suspect'|'reject', reasons: string[] }
  function pageDecision(page, cfg) {
    const c = normalizeRecipeConfig(cfg);
    if (!c.pageGuard || !page || !page.level || page.level === 'ok') return { reject: false, suspect: false, block: false, reason: '' };
    const reason = (page.reasons && page.reasons[0]) || PAGE_LABELS[page.category] || page.category;
    const reject = page.level === 'reject';
    return {
      reject,
      suspect: !reject,
      // Blokada/CAPTCHA: partia może pominąć kolejne adresy z tej domeny.
      block: reject && BLOCK_CATEGORIES.includes(page.category),
      category: page.category,
      reason,
      label: PAGE_LABELS[page.category] || page.category,
    };
  }

  function emptyPages() {
    return { rejected: 0, suspect: 0, rejectedRows: 0, accepted: 0, reasons: [], blockCategory: null };
  }

  // Dopisuje decyzję strony do liczników przebiegu (mutuje `pages`).
  function recordPage(pages, decision, { url = '', rows = 0 } = {}) {
    const p = pages || emptyPages();
    if (decision.reject) {
      p.rejected++;
      p.rejectedRows += rows;
      if (decision.block && !p.blockCategory) p.blockCategory = decision.category;
    } else {
      p.accepted++;
      if (decision.suspect) p.suspect++;
    }
    if ((decision.reject || decision.suspect) && p.reasons.length < 10) {
      p.reasons.push({ url: String(url).slice(0, 500), category: decision.category, level: decision.reject ? 'reject' : 'suspect', reason: String(decision.reason).slice(0, 300) });
    }
    return p;
  }

  // Łączy liczniki stron (partia: dzieci → rodzic).
  function mergePages(a, b) {
    const out = { ...emptyPages(), ...(a || {}) };
    out.reasons = [...((a && a.reasons) || [])];
    if (!b) return out;
    out.rejected += b.rejected || 0;
    out.suspect += b.suspect || 0;
    out.rejectedRows += b.rejectedRows || 0;
    out.accepted += b.accepted || 0;
    if (!out.blockCategory && b.blockCategory) out.blockCategory = b.blockCategory;
    for (const r of b.reasons || []) if (out.reasons.length < 10) out.reasons.push(r);
    return out;
  }

  global.IonScrape.Validation = {
    NUM_LIMITS,
    COLUMN,
    RULES,
    RULE_LABELS,
    PAGE_CATEGORIES,
    PAGE_LABELS,
    BLOCK_CATEGORIES,
    DEFAULT_RECIPE,
    LIMITS,
    MAX_STATE_VALUES,
    STATE_VERSION,
    emptyFieldRules,
    normalizeFieldRules,
    hasFieldRules,
    normalizeRecipeConfig,
    checkPattern,
    asNumber,
    asDateMs,
    validateRows,
    issuesByIndex,
    describeIssues,
    annotateRows,
    emptyState,
    valuesHash,
    evaluateRun,
    summarize,
    pageDecision,
    emptyPages,
    recordPage,
    mergePages,
    keyFieldsOf,
  };
})(typeof window !== 'undefined' ? window : self);
