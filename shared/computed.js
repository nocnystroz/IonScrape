/*
 * IonScrape — pola obliczane (czysta logika, bez DOM).
 *
 * DECYZJA PROJEKTOWA: zamiast parsera wyrażeń — „konstruktor kroków”.
 * Pole obliczane to JEDNA operacja z ustalonej listy (OPS) i jej
 * parametry, wybierane w UI z listy. Nie ma tu żadnego języka do
 * interpretowania, więc nie ma czego „wstrzyknąć”: żadnego eval,
 * new Function ani dynamicznego dostępu do właściwości. Pola są czytane
 * wyłącznie po nazwie z wiersza (z blokadą __proto__/constructor/prototype).
 * Kolejne przekształcenia składa się łańcuchem pól obliczanych (pole B
 * liczone z pola A), a wynik każdego przechodzi zwykłe czyszczenie i typ
 * (shared/fieldTypes.js) — „kopiuj pole z transformacją” to operacja
 * `copy` + czyszczenie/typ.
 *
 * Kolejność: pola obliczane mogą zależeć od siebie nawzajem — liczymy je
 * w porządku topologicznym; pola w cyklu (i zależne od nich) dostają pustą
 * wartość i wpis w __bledy, przebieg trwa dalej.
 *
 * Gdzie liczone: panel (podgląd na pierwszym wierszu i w tabeli podglądu)
 * oraz service worker (background/taskRunner.js) — ten sam moduł.
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};

  // Napisy UI z shared/strings.js (leniwie — moduł bywa ładowany bez niego).
  const t = (k, ...a) => (global.IonScrape && global.IonScrape.t ? global.IonScrape.t(k, ...a) : k);

  const OPS = ['template', 'join', 'math', 'coalesce', 'regex', 'substring', 'case', 'copy', 'const', 'context'];
  const MATH_OPS = ['+', '-', '*', '/', 'round'];
  const CASE_MODES = ['upper', 'lower', 'title', 'sentence'];
  const CONTEXT_KEYS = ['now', 'today', 'pageUrl', 'sourceUrl', 'rowNumber', 'pageNumber'];
  // Wartości zmienne między przebiegami (albo zależne od pozycji wiersza) —
  // pomijane w kluczu deduplikacji „całego wiersza” i w skrócie diff.
  // (URL strony listy też: ten sam wiersz może „przejść” na inną stronę.)
  const VOLATILE_CONTEXT = ['now', 'today', 'rowNumber', 'pageNumber', 'pageUrl'];

  const LIMITS = {
    template: 2000, // długość szablonu
    constValue: 2000,
    pattern: 200, // długość wyrażenia regularnego
    regexInput: 10000, // ile znaków wartości przeszukuje regex (ochrona przed ReDoS)
    fieldsList: 50,
    computedFields: 50,
    output: 20000,
  };

  function FT() {
    return global.IonScrape.FieldTypes;
  }

  function str(v, max) {
    if (v === null || v === undefined) return '';
    if (typeof v === 'object') return '';
    return String(v).slice(0, max);
  }

  function names(list) {
    const arr = Array.isArray(list) ? list : String(list || '').split(',');
    return arr
      .map((x) => str(x, 100).trim())
      .filter(Boolean)
      .slice(0, LIMITS.fieldsList);
  }

  // Normalizacja/sanityzacja konfiguracji (także dla importu z pliku).
  function normalizeCompute(raw) {
    const c = raw && typeof raw === 'object' ? raw : {};
    const op = OPS.includes(c.op) ? c.op : 'template';
    switch (op) {
      case 'template':
        return { op, template: str(c.template, LIMITS.template) };
      case 'join':
        return { op, fields: names(c.fields), separator: str(c.separator == null ? ' ' : c.separator, 20), skipEmpty: c.skipEmpty !== false };
      case 'math': {
        const d = parseInt(c.decimals, 10);
        return {
          op,
          operator: MATH_OPS.includes(c.operator) ? c.operator : '+',
          a: str(c.a, 100),
          b: str(c.b, 100),
          decimals: Number.isNaN(d) ? null : Math.min(10, Math.max(0, d)),
        };
      }
      case 'coalesce':
        return { op, fields: names(c.fields) };
      case 'regex': {
        const g = parseInt(c.group, 10);
        return { op, source: str(c.source, 100), pattern: str(c.pattern, LIMITS.pattern), group: Number.isNaN(g) ? 1 : Math.min(20, Math.max(0, g)), ignoreCase: !!c.ignoreCase };
      }
      case 'substring': {
        const s = parseInt(c.start, 10);
        const l = parseInt(c.length, 10);
        return { op, source: str(c.source, 100), start: Number.isNaN(s) ? 0 : Math.max(-10000, Math.min(10000, s)), length: Number.isNaN(l) ? null : Math.max(0, Math.min(10000, l)) };
      }
      case 'case':
        return { op, source: str(c.source, 100), mode: CASE_MODES.includes(c.mode) ? c.mode : 'lower' };
      case 'copy':
        return { op, source: str(c.source, 100) };
      case 'const':
        return { op, value: str(c.value, LIMITS.constValue) };
      case 'context':
        return { op, what: CONTEXT_KEYS.includes(c.what) ? c.what : 'pageUrl' };
      default:
        return { op: 'template', template: '' };
    }
  }

  const PLACEHOLDER_RE = /\{([^{}]{1,100})\}/g;

  function templateRefs(template) {
    const out = [];
    let m;
    PLACEHOLDER_RE.lastIndex = 0;
    while ((m = PLACEHOLDER_RE.exec(String(template || '')))) out.push(m[1].trim());
    return out;
  }

  // Nazwy pól, z których korzysta operacja.
  function dependencies(compute) {
    const c = normalizeCompute(compute);
    switch (c.op) {
      case 'template':
        return templateRefs(c.template);
      case 'join':
      case 'coalesce':
        return c.fields.slice();
      case 'math':
        return [c.a, c.b].filter((x) => x && !isNumberLiteral(x));
      case 'regex':
      case 'substring':
      case 'case':
      case 'copy':
        return c.source ? [c.source] : [];
      default:
        return [];
    }
  }

  function isNumberLiteral(s) {
    return /^\s*[-+]?\d+(?:[.,]\d+)?\s*$/.test(String(s));
  }

  function isComputed(f) {
    return !!f && f.kind === 'computed';
  }

  function computedFields(fields) {
    return (fields || []).filter(isComputed).slice(0, LIMITS.computedFields);
  }

  // Porządek topologiczny (Kahn). Zwraca { order: Field[], cyclic: Set<nazwa> }.
  function order(fields) {
    const comp = computedFields(fields);
    const byName = new Map();
    for (const f of comp) if (f.name && !byName.has(f.name)) byName.set(f.name, f);
    const deps = new Map();
    for (const [name, f] of byName) deps.set(name, dependencies(f.compute).filter((d) => byName.has(d)));
    const indeg = new Map([...byName.keys()].map((n) => [n, 0]));
    const users = new Map([...byName.keys()].map((n) => [n, []]));
    for (const [n, ds] of deps) {
      for (const d of new Set(ds)) {
        indeg.set(n, indeg.get(n) + 1);
        users.get(d).push(n);
      }
    }
    const queue = [...byName.keys()].filter((n) => indeg.get(n) === 0);
    const out = [];
    while (queue.length) {
      const n = queue.shift();
      out.push(byName.get(n));
      for (const u of users.get(n)) {
        indeg.set(u, indeg.get(u) - 1);
        if (indeg.get(u) === 0) queue.push(u);
      }
    }
    const cyclic = new Set([...byName.keys()].filter((n) => !out.includes(byName.get(n))));
    return { order: out, cyclic };
  }

  function readField(row, name) {
    if (!row || !FT().isSafeFieldName(name) || !Object.prototype.hasOwnProperty.call(row, name)) return '';
    const v = row[name];
    return v === null || v === undefined ? '' : v;
  }

  function asText(v) {
    if (v === null || v === undefined) return '';
    if (typeof v === 'object') return '';
    return String(v);
  }

  function operand(row, s) {
    if (s === '' || s === null || s === undefined) return { error: t('sxCmpNoArg') };
    // Pole o tej nazwie ma pierwszeństwo przed literałem liczbowym.
    if (Object.prototype.hasOwnProperty.call(row || {}, s) && FT().isSafeFieldName(s)) {
      const v = row[s];
      if (typeof v === 'number') return { value: v };
      if (FT().isEmpty(v)) return { error: t('sxCmpFieldEmpty', s) };
      const n = FT().parseNumber(v);
      return n.ok ? { value: n.value } : { error: t('sxCmpFieldNaN', s) };
    }
    if (isNumberLiteral(s)) return { value: Number(String(s).trim().replace(',', '.')) };
    return { error: t('sxCmpNoField', s) };
  }

  function titleCase(s) {
    return s.toLowerCase().replace(/(^|[\s\-/(„"'])(\p{L})/gu, (m, p, c) => p + c.toUpperCase());
  }

  function isoNow(ms) {
    return FT().formatDateParts(
      (() => {
        const d = new Date(ms);
        return { y: d.getFullYear(), mo: d.getMonth() + 1, d: d.getDate(), h: d.getHours(), mi: d.getMinutes(), s: d.getSeconds(), offset: null, hasTime: true };
      })(),
      'local'
    );
  }

  // Wynik jednej operacji: { value, error }.
  function evaluate(compute, row, ctx = {}) {
    const c = normalizeCompute(compute);
    switch (c.op) {
      case 'template': {
        const out = c.template.replace(PLACEHOLDER_RE, (m, name) => asText(readField(row, name.trim())));
        return { value: out.replace(/[ \t]{2,}/g, ' ').trim() };
      }
      case 'join': {
        const vals = c.fields.map((n) => asText(readField(row, n)));
        return { value: (c.skipEmpty ? vals.filter((v) => v.trim() !== '') : vals).join(c.separator) };
      }
      case 'math': {
        const a = operand(row, c.a);
        if (a.error) return { value: '', error: a.error };
        let r;
        if (c.operator === 'round') r = a.value;
        else {
          const b = operand(row, c.b);
          if (b.error) return { value: '', error: b.error };
          if (c.operator === '+') r = a.value + b.value;
          else if (c.operator === '-') r = a.value - b.value;
          else if (c.operator === '*') r = a.value * b.value;
          else {
            if (b.value === 0) return { value: '', error: t('sxCmpDivZero') };
            r = a.value / b.value;
          }
        }
        if (!Number.isFinite(r)) return { value: '', error: t('sxCmpNaN') };
        const decimals = c.decimals !== null ? c.decimals : c.operator === 'round' ? 0 : null;
        return { value: decimals !== null ? FT().round(r, decimals) : FT().round(r, 10) };
      }
      case 'coalesce': {
        for (const n of c.fields) {
          const v = readField(row, n);
          if (!FT().isEmpty(v)) return { value: v };
        }
        return { value: '' };
      }
      case 'regex': {
        if (!c.pattern) return { value: '', error: t('sxCmpNoRegex') };
        let re;
        try {
          re = new RegExp(c.pattern, c.ignoreCase ? 'i' : '');
        } catch {
          return { value: '', error: t('sxCmpBadRegex') };
        }
        const m = re.exec(asText(readField(row, c.source)).slice(0, LIMITS.regexInput));
        if (!m) return { value: '' };
        const g = m[c.group] !== undefined ? m[c.group] : m.length > 1 ? '' : m[0];
        return { value: g == null ? '' : g };
      }
      case 'substring': {
        const s = asText(readField(row, c.source));
        const start = c.start < 0 ? Math.max(0, s.length + c.start) : c.start;
        return { value: c.length === null ? s.slice(start) : s.slice(start, start + c.length) };
      }
      case 'case': {
        const s = asText(readField(row, c.source));
        if (c.mode === 'upper') return { value: s.toUpperCase() };
        if (c.mode === 'lower') return { value: s.toLowerCase() };
        if (c.mode === 'title') return { value: titleCase(s) };
        const l = s.toLowerCase();
        return { value: l.charAt(0).toUpperCase() + l.slice(1) };
      }
      case 'copy':
        return { value: readField(row, c.source) };
      case 'const':
        return { value: c.value };
      case 'context': {
        const now = ctx.now != null ? ctx.now : Date.now();
        if (c.what === 'now') return { value: isoNow(now) };
        if (c.what === 'today') return { value: isoNow(now).slice(0, 10) };
        if (c.what === 'pageUrl') return { value: ctx.pageUrl || '' };
        if (c.what === 'sourceUrl') return { value: ctx.sourceUrl || ctx.pageUrl || '' };
        if (c.what === 'rowNumber') return { value: ctx.rowNumber != null ? ctx.rowNumber : '' };
        if (c.what === 'pageNumber') return { value: ctx.pageNumber != null ? ctx.pageNumber : '' };
        return { value: '' };
      }
      default:
        return { value: '' };
    }
  }

  // Liczy wszystkie pola obliczane jednego wiersza (mutuje wiersz).
  // `plan` = wynik order(fields) — można policzyć raz dla wielu wierszy.
  function applyRow(row, fields, ctx = {}, plan = null) {
    const p = plan || order(fields);
    // Wpisy __bledy z poprzedniego liczenia tych pól (np. przed dociągnięciem
    // podstron) są nieaktualne — liczymy od nowa.
    FT().clearErrors(row, [...p.order.map((f) => f.name), ...p.cyclic]);
    for (const name of p.cyclic) {
      if (!FT().isSafeFieldName(name)) continue;
      row[name] = '';
      FT().addError(row, name, t('sxCmpCycle'));
    }
    for (const f of p.order) {
      if (!FT().isSafeFieldName(f.name)) continue;
      const depsCyclic = dependencies(f.compute).some((d) => p.cyclic.has(d));
      if (depsCyclic) {
        row[f.name] = '';
        FT().addError(row, f.name, t('sxCmpCycleDep'));
        continue;
      }
      let r;
      try {
        r = evaluate(f.compute, row, ctx);
      } catch (err) {
        r = { value: '', error: t('sxCmpError', (err && err.message) || err) };
      }
      let value = r.value;
      if (typeof value === 'string' && value.length > LIMITS.output) value = value.slice(0, LIMITS.output);
      if (r.error) {
        row[f.name] = '';
        FT().addError(row, f.name, r.error);
        continue;
      }
      FT().setFieldValue(row, f, FT().processValue(value, f, { baseUrl: ctx.pageUrl, now: ctx.now }));
    }
    return row;
  }

  // ctxFor(row, index) → kontekst wiersza.
  function applyRows(rows, fields, ctxFor) {
    const comp = computedFields(fields);
    if (!comp.length) return rows;
    const plan = order(comp);
    (rows || []).forEach((row, i) => applyRow(row, comp, typeof ctxFor === 'function' ? ctxFor(row, i) : ctxFor || {}, plan));
    return rows;
  }

  function hasComputed(fields) {
    return computedFields(fields).length > 0;
  }

  // Nazwy pól obliczanych o wartościach zmiennych (data bieżąca, numer
  // wiersza/strony) — także pośrednio (pole liczone z takiego pola).
  function volatileFields(fields) {
    const comp = computedFields(fields);
    const vol = new Set(comp.filter((f) => f.compute && f.compute.op === 'context' && VOLATILE_CONTEXT.includes(f.compute.what)).map((f) => f.name));
    let changed = true;
    while (changed) {
      changed = false;
      for (const f of comp) {
        if (vol.has(f.name)) continue;
        if (dependencies(f.compute).some((d) => vol.has(d))) {
          vol.add(f.name);
          changed = true;
        }
      }
    }
    return [...vol];
  }

  // Ostrzeżenia dla UI (nieistniejące pola, cykle).
  function validate(fields) {
    const comp = computedFields(fields);
    const known = new Set((fields || []).map((f) => f && f.name).filter(Boolean));
    const p = order(comp);
    const warnings = [];
    for (const f of comp) {
      const missing = dependencies(f.compute).filter((d) => !known.has(d));
      if (missing.length) warnings.push({ field: f.name, message: t('sxCmpUnknownFields', missing.join(', ')) });
      if (p.cyclic.has(f.name)) warnings.push({ field: f.name, message: t('sxCmpCyclic') });
    }
    return warnings;
  }

  global.IonScrape.Computed = {
    OPS,
    MATH_OPS,
    CASE_MODES,
    CONTEXT_KEYS,
    VOLATILE_CONTEXT,
    LIMITS,
    normalizeCompute,
    templateRefs,
    dependencies,
    isComputed,
    computedFields,
    hasComputed,
    order,
    evaluate,
    applyRow,
    applyRows,
    volatileFields,
    validate,
  };
})(typeof window !== 'undefined' ? window : self);
