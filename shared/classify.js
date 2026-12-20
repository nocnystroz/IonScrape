/*
 * IonScrape — lokalna klasyfikacja / tagowanie wierszy REGUŁAMI
 * UŻYTKOWNIKA przed eksportem (v0.1.43, schemat przepisu v10).
 * Czysta logika, bez DOM i bez chrome.* — BEZ AI i bez żadnej usługi:
 * „jeśli pole spełnia warunek → etykieta”.
 *
 * Konfiguracja w przepisie (recipe.classify):
 *   { enabled, column: 'Klasa', mode: 'first'|'all', separator: ', ',
 *     defaultLabel: '', rules: [{ id, label, color, combine: 'and'|'or',
 *       addTag, enabled, conditions: [{ field, op, value, value2,
 *       ignoreCase }] }] }
 *   Kolejność reguł ma znaczenie: tryb 'first' = pierwsza pasująca
 *   reguła, 'all' = etykiety wszystkich pasujących (w kolejności reguł).
 *
 * Operatory: zawiera / nie zawiera / równa się / różne / regex (bezpieczny:
 * shared/validation.js checkPattern — limit długości, odrzucanie
 * zagnieżdżonych powtórzeń i odwołań wstecznych, przycięte wejście) /
 * > ≥ < ≤ / między / puste / niepuste / jedno ze słownika (lista wartości).
 * Pole „*” = dowolna kolumna nietechniczna.
 *
 * GDZIE LICZONE: na etapie EKSPORTU (panel: podgląd, CSV/JSON/XLSX/MD,
 * partia; tło: webhook; Ustawienia: eksport z historii) — wynik to nowa
 * kolumna dopisana do KOPII wierszy. Zebrane wiersze, linia bazowa diff
 * i klucz deduplikacji nigdy jej nie widzą (applyRows nie mutuje wejścia).
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};

  const OPS = ['contains', 'notContains', 'equals', 'notEquals', 'regex', 'gt', 'gte', 'lt', 'lte', 'between', 'empty', 'notEmpty', 'inList'];
  const NO_VALUE_OPS = ['empty', 'notEmpty'];
  const NUMERIC_OPS = ['gt', 'gte', 'lt', 'lte', 'between'];
  const MODES = ['first', 'all'];
  const ANY_FIELD = '*';
  const FORBIDDEN = ['__proto__', 'constructor', 'prototype'];
  const LIMITS = { rules: 50, conditions: 10, value: 500, listItems: 500, label: 60, column: 60, regexInput: 2000, text: 5000 };
  // Domyślna nazwa kolumny klasy w języku UI (zapisywana w przepisie przy
  // tworzeniu konfiguracji — potem stała, niezależna od języka).
  const defaultColumn = () => msg('sxClassDefaultColumn');

  // Zwykły obiekt danych (także z innego „realmu”, np. odpowiedź
  // chrome.storage) — nie tablica, nie instancja klasy.
  function isPlainObject(v) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
    const proto = Object.getPrototypeOf(v);
    return proto === null || Object.getPrototypeOf(proto) === null;
  }

  function str(v, max) {
    if (typeof v === 'string') return v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, max);
    if (typeof v === 'number' && Number.isFinite(v)) return String(v).slice(0, max);
    return '';
  }

  function oneLine(v, max) {
    return str(v, max * 2).replace(/\s+/g, ' ').trim().slice(0, max);
  }

  function color(v) {
    return typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v.trim()) ? v.trim().toLowerCase() : '';
  }

  function genId() {
    return `cl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  }

  function safeColumn(name) {
    const FT = global.IonScrape.FieldTypes;
    let c = oneLine(name, LIMITS.column) || defaultColumn();
    if (c.startsWith('__') || FORBIDDEN.includes(c)) c = defaultColumn();
    if (FT && FT.isSafeFieldName && !FT.isSafeFieldName(c)) c = defaultColumn();
    return c;
  }

  // Napis UI z shared/strings.js (IonScrape.t; bez niego — sam klucz).
  function msg(key, ...subs) {
    const I = global.IonScrape;
    return I && I.t ? I.t(key, ...subs) : key;
  }

  function emptyConfig() {
    return { enabled: false, column: defaultColumn(), mode: 'first', separator: ', ', defaultLabel: '', rules: [] };
  }

  function emptyCondition() {
    return { field: ANY_FIELD, op: 'contains', value: '', value2: '', ignoreCase: true };
  }

  function emptyRule() {
    return { id: genId(), label: '', color: '', combine: 'and', addTag: '', enabled: true, conditions: [emptyCondition()] };
  }

  function normalizeCondition(c) {
    const src = isPlainObject(c) ? c : {};
    const field = oneLine(src.field, 100) || ANY_FIELD;
    return {
      field: FORBIDDEN.includes(field) ? ANY_FIELD : field,
      op: OPS.includes(src.op) ? src.op : 'contains',
      value: str(src.value, src.op === 'inList' ? LIMITS.value * 20 : LIMITS.value),
      value2: str(src.value2, 100),
      ignoreCase: src.ignoreCase !== false,
    };
  }

  function normalizeRule(r) {
    const src = isPlainObject(r) ? r : {};
    const conds = (Array.isArray(src.conditions) ? src.conditions : []).slice(0, LIMITS.conditions).map(normalizeCondition);
    const id = str(src.id, 60);
    const AN = global.IonScrape.Annotations;
    return {
      id: /^[A-Za-z0-9_-]{1,60}$/.test(id) ? id : genId(),
      label: oneLine(src.label, LIMITS.label),
      color: color(src.color),
      combine: src.combine === 'or' ? 'or' : 'and',
      addTag: AN ? AN.normalizeTagName(src.addTag) : oneLine(src.addTag, 40).replace(/[,;|]/g, ' '),
      enabled: src.enabled !== false,
      conditions: conds.length ? conds : [emptyCondition()],
    };
  }

  function normalizeConfig(raw) {
    const src = isPlainObject(raw) ? raw : {};
    const rules = (Array.isArray(src.rules) ? src.rules : []).slice(0, LIMITS.rules).map(normalizeRule);
    return {
      enabled: src.enabled === true && rules.length > 0,
      column: safeColumn(src.column),
      mode: MODES.includes(src.mode) ? src.mode : 'first',
      separator: str(src.separator, 5) || ', ',
      defaultLabel: oneLine(src.defaultLabel, LIMITS.label),
      rules,
    };
  }

  function hasRules(cfg) {
    return !!(cfg && cfg.enabled && Array.isArray(cfg.rules) && cfg.rules.some((r) => r && r.enabled !== false && r.label));
  }

  function checkRegex(source) {
    const V = global.IonScrape.Validation;
    if (V && V.checkPattern) return V.checkPattern(source);
    return { ok: false, error: msg('sxNoRegexModule') };
  }

  function parseList(value) {
    return String(value || '')
      .split(/\r?\n|;/)
      .map((x) => x.trim())
      .filter(Boolean)
      .slice(0, LIMITS.listItems);
  }

  function asNumber(v) {
    const V = global.IonScrape.Validation;
    if (V && V.asNumber) return V.asNumber(v);
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    const s = String(v == null ? '' : v).replace(/\s/g, '').replace(',', '.');
    if (!s) return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }

  // Lista problemów konfiguracji: [{ rule, condition, message }].
  function validateConfig(cfg) {
    const out = [];
    (cfg && cfg.rules ? cfg.rules : []).forEach((r, ri) => {
      if (!r.label) out.push({ rule: ri, condition: null, message: msg('clErrLabel') });
      r.conditions.forEach((c, ci) => {
        if (c.op === 'regex') {
          const chk = checkRegex(c.value);
          if (!c.value) out.push({ rule: ri, condition: ci, message: msg('clErrEmptyValue') });
          else if (!chk.ok) out.push({ rule: ri, condition: ci, message: msg('clErrRegex', chk.error) });
        } else if (NUMERIC_OPS.includes(c.op)) {
          if (asNumber(c.value) === null) out.push({ rule: ri, condition: ci, message: msg('clErrNumber') });
          if (c.op === 'between' && asNumber(c.value2) === null) out.push({ rule: ri, condition: ci, message: msg('clErrNumber2') });
        } else if (!NO_VALUE_OPS.includes(c.op) && !String(c.value).length) {
          out.push({ rule: ri, condition: ci, message: msg('clErrEmptyValue') });
        }
      });
    });
    return out;
  }

  // Kompiluje warunki raz (regex, liczby, słownik) — wołane przed pętlą.
  function compile(cfg) {
    const c = normalizeConfig(cfg);
    const rules = c.rules
      .filter((r) => r.enabled && r.label)
      .map((r) => ({
        ...r,
        compiled: r.conditions.map((cond) => {
          const out = { ...cond, bad: false };
          if (cond.op === 'regex') {
            const chk = checkRegex(cond.value);
            // Odrzucony (np. ReDoS) albo pusty wzorzec = warunek NIGDY nie pasuje.
            if (!cond.value || !chk.ok) out.bad = true;
            else out.re = new RegExp(cond.value, cond.ignoreCase ? 'i' : '');
          } else if (NUMERIC_OPS.includes(cond.op)) {
            out.n1 = asNumber(cond.value);
            out.n2 = asNumber(cond.value2);
            if (out.n1 === null || (cond.op === 'between' && out.n2 === null)) out.bad = true;
          } else if (cond.op === 'inList') {
            out.list = parseList(cond.value).map((x) => (cond.ignoreCase ? x.toLowerCase() : x));
          } else if (!NO_VALUE_OPS.includes(cond.op)) {
            out.needle = cond.ignoreCase ? String(cond.value).toLowerCase() : String(cond.value);
          }
          return out;
        }),
      }));
    return { config: c, rules };
  }

  function isEmptyValue(v) {
    return v === null || v === undefined || (typeof v === 'string' && v.trim() === '') || (Array.isArray(v) && !v.length);
  }

  function textOf(v) {
    if (v === null || v === undefined) return '';
    if (typeof v === 'object') {
      try {
        return JSON.stringify(v).slice(0, LIMITS.text);
      } catch {
        return '';
      }
    }
    return String(v).slice(0, LIMITS.text);
  }

  function testValue(v, c) {
    if (c.bad) return false;
    switch (c.op) {
      case 'empty':
        return isEmptyValue(v);
      case 'notEmpty':
        return !isEmptyValue(v);
      case 'regex':
        return c.re.test(textOf(v).slice(0, LIMITS.regexInput));
      case 'gt':
      case 'gte':
      case 'lt':
      case 'lte':
      case 'between': {
        const n = asNumber(v);
        if (n === null) return false;
        if (c.op === 'gt') return n > c.n1;
        if (c.op === 'gte') return n >= c.n1;
        if (c.op === 'lt') return n < c.n1;
        if (c.op === 'lte') return n <= c.n1;
        const lo = Math.min(c.n1, c.n2);
        const hi = Math.max(c.n1, c.n2);
        return n >= lo && n <= hi;
      }
      case 'inList': {
        const t = textOf(v).trim();
        return c.list.includes(c.ignoreCase ? t.toLowerCase() : t);
      }
      default: {
        const t = c.ignoreCase ? textOf(v).toLowerCase() : textOf(v);
        if (c.op === 'contains') return t.includes(c.needle);
        if (c.op === 'notContains') return !t.includes(c.needle);
        if (c.op === 'equals') return t.trim() === c.needle.trim();
        if (c.op === 'notEquals') return t.trim() !== c.needle.trim();
        return false;
      }
    }
  }

  function own(row, k) {
    return Object.prototype.hasOwnProperty.call(row, k) && !FORBIDDEN.includes(k);
  }

  // Warunek na wierszu. Dla „*”: pozytywne operatory — dowolna kolumna
  // pasuje; negatywne („nie zawiera”, „różne”, „puste”) — wszystkie kolumny.
  function testCondition(row, c) {
    if (c.field !== ANY_FIELD) return testValue(own(row, c.field) ? row[c.field] : undefined, c);
    const vals = Object.keys(row)
      .filter((k) => !k.startsWith('__') && own(row, k))
      .map((k) => row[k]);
    const negative = ['notContains', 'notEquals', 'empty'].includes(c.op);
    if (!vals.length) return testValue(undefined, c);
    return negative ? vals.every((v) => testValue(v, c)) : vals.some((v) => testValue(v, c));
  }

  // Wynik dla jednego wiersza: { labels[], colors[], tags[], ruleIds[] }.
  function evaluateRow(row, compiled) {
    const out = { labels: [], colors: [], tags: [], ruleIds: [] };
    const r0 = row || {};
    for (const rule of compiled.rules) {
      const results = rule.compiled.map((c) => testCondition(r0, c));
      const ok = rule.combine === 'or' ? results.some(Boolean) : results.every(Boolean);
      if (!ok) continue;
      if (!out.labels.includes(rule.label)) out.labels.push(rule.label);
      if (rule.color) out.colors.push(rule.color);
      if (rule.addTag && !out.tags.includes(rule.addTag)) out.tags.push(rule.addTag);
      out.ruleIds.push(rule.id);
      if (compiled.config.mode === 'first') break;
    }
    return out;
  }

  function columnFor(cfg, rows) {
    const base = safeColumn(cfg && cfg.column);
    const taken = new Set();
    for (const r of rows || []) for (const k of Object.keys(r || {})) taken.add(k);
    if (!taken.has(base)) return base;
    let c = `${base} (reguły)`;
    for (let i = 2; taken.has(c); i++) c = `${base} (reguły ${i})`;
    return c;
  }

  // NOWE wiersze (kopie) z kolumną klasy + wynik per wiersz i liczniki.
  // Bez reguł (domyślnie) — wiersze wracają bez zmian i bez kolumny.
  // Zwraca { rows, column, results: [{labels,colors,tags}], counts: { etykieta: n }, unclassified }.
  function applyRows(rows, cfg) {
    const list = rows || [];
    if (!hasRules(cfg)) return { rows: list, column: null, results: [], counts: {}, unclassified: 0 };
    const compiled = compile(cfg);
    const column = columnFor(compiled.config, list);
    const counts = {};
    let unclassified = 0;
    const results = [];
    const out = list.map((row) => {
      const res = evaluateRow(row, compiled);
      results.push(res);
      if (res.labels.length) for (const l of res.labels) counts[l] = (counts[l] || 0) + 1;
      else unclassified++;
      const o = { ...(row || {}) };
      o[column] = res.labels.length ? res.labels.join(compiled.config.separator) : compiled.config.defaultLabel;
      return o;
    });
    return { rows: out, column, results, counts, unclassified };
  }

  // Do wygenerowanego skryptu / opisów: krótka, czytelna postać reguły.
  function describeRule(rule) {
    const OP_LABELS = { contains: msg('sxClDescContains'), notContains: msg('sxClDescNotContains'), equals: '=', notEquals: '≠', regex: '~', gt: '>', gte: '≥', lt: '<', lte: '≤', between: msg('sxClDescBetween'), empty: msg('sxClDescEmpty'), notEmpty: msg('sxClDescNotEmpty'), inList: msg('sxClDescInList') };
    const value = (c) => (c.op === 'between' ? msg('sxClDescBetweenValues', String(c.value).slice(0, 40), c.value2) : `„${String(c.value).slice(0, 40)}”`);
    const conds = (rule.conditions || []).map((c) => `${c.field === ANY_FIELD ? msg('sxClDescAnyField') : c.field} ${OP_LABELS[c.op] || c.op}${NO_VALUE_OPS.includes(c.op) ? '' : ` ${value(c)}`}`);
    return `${rule.label || '?'} ⇐ ${conds.join(` ${msg(rule.combine === 'or' ? 'sxClDescOr' : 'sxClDescAnd')} `)}`;
  }

  global.IonScrape.Classify = {
    OPS,
    NO_VALUE_OPS,
    NUMERIC_OPS,
    MODES,
    ANY_FIELD,
    LIMITS,
    get DEFAULT_COLUMN() {
      return defaultColumn();
    },
    emptyConfig,
    emptyRule,
    emptyCondition,
    normalizeConfig,
    normalizeRule,
    normalizeCondition,
    hasRules,
    validateConfig,
    compile,
    evaluateRow,
    testCondition,
    applyRows,
    columnFor,
    describeRule,
    parseList,
  };
})(typeof window !== 'undefined' ? window : self);
