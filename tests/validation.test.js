/*
 * Testy walidacji wyniku i alertów danych (v0.1.39):
 *  - reguły pól (shared/validation.js): pozytywne / negatywne / skrajne,
 *  - progi przebiegu, spadek liczby wierszy, serie N przebiegów, „nowy wzorzec”,
 *  - klasyfikator strony (content/pageGuard.js) na realistycznym HTML,
 *    w tym przypadki fałszywie pozytywne,
 *  - migawka diagnostyczna HTML (sanityzacja, limity) i jej magazyn (budżet),
 *  - END-TO-END w tle (fakeBrowser + PRAWDZIWE content scripty): odrzucanie
 *    wierszy, brak wpływu na linię bazową diff, alerty po „uśpieniu”
 *    workera, badge, harmonogram, partia URL-i, podstrony, kolumna __walidacja,
 *  - UI: krok pól, podgląd z wyróżnieniem i filtrem, Ustawienia (alerty,
 *    migawki, historia).
 */
const fs = require('fs');
const path = require('path');
const { suite, assertEqual, assertDeepEqual, assertTrue, loadContentScripts, CONTENT_FILES } = require('./helpers');
const { createFakeBrowser, loadServiceWorker, makeStorageArea, FAST_CONFIG, waitFor } = require('./fakeBrowser');

const ROOT = path.join(__dirname, '..');
const ORIGIN = 'https://sklep.test/*';
const BASE = 'https://sklep.test/lista';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function loadShared(files, chromeMock) {
  const win = {};
  for (const file of files) {
    new Function('window', 'chrome', 'URL', 'TextEncoder', fs.readFileSync(path.join(ROOT, file), 'utf8'))(win, chromeMock, URL, TextEncoder);
  }
  return win.IonScrape;
}

const SHARED = ['shared/strings.js', 'shared/storage.js', 'shared/fieldTypes.js', 'shared/validation.js', 'shared/dataAlerts.js', 'shared/diagSnapshots.js'];

function chromeWithStorage(data = {}) {
  const local = makeStorageArea(data);
  const badge = { text: null, log: [] };
  return {
    local,
    badge,
    api: {
      storage: { local },
      action: {
        setBadgeText: async ({ text }) => {
          badge.text = text;
          badge.log.push(text);
        },
        setBadgeBackgroundColor: async () => {},
        setTitle: async () => {},
      },
    },
  };
}

// ---------- Fragmenty HTML stron ----------

const LIST_HTML = (items) => `<ul id="list">${items.map((t) => `<li class="p"><span class="t">${t}</span><b class="c">10</b></li>`).join('')}</ul>`;

const PAGES = {
  login: `<html><head><title>Zaloguj się — Sklep</title></head><body><h1>Logowanie</h1>
    <form action="/login" method="post"><input name="user" value="jan.kowalski@example.com"><input type="password" name="pass" value="tajne123">
    <input type="hidden" name="csrf" value="TOKEN-XYZ"><textarea name="uwagi">prywatna notatka</textarea><button>Zaloguj</button></form>
    <script>window.secret = 1;</script><div onclick="steal()">Nie pamiętasz hasła?</div></body></html>`,
  recaptcha: `<html><head><title>Sklep</title></head><body><div class="g-recaptcha" data-sitekey="abc"></div>
    <iframe src="https://www.google.com/recaptcha/api2/anchor?k=abc"></iframe><p>Zanim przejdziesz dalej, potwierdź, że nie jesteś robotem.</p></body></html>`,
  hcaptcha: `<html><head><title>Security check</title></head><body><div class="h-captcha" data-sitekey="x"></div><p>Please complete the security check to access the site.</p></body></html>`,
  cloudflare: `<html><head><title>Just a moment...</title></head><body><div id="challenge-running">Checking if the site connection is secure</div>
    <form id="challenge-form" action="/?__cf_chl_f_tk=1"></form><script src="/cdn-cgi/challenge-platform/h/b/orchestrate/jsch/v1"></script>
    <div class="cf-turnstile"></div><p>sklep.test needs to review the security of your connection before proceeding. Ray ID: 8a1b2c3d</p></body></html>`,
  consent: `<html><head><title>Zanim przejdziesz do serwisu</title></head><body><div id="onetrust-banner-sdk" role="dialog">
    <p>Używamy plików cookies i podobnych technologii. Kliknij „Akceptuję”, aby wyrazić zgodę na przetwarzanie danych przez nas i naszych partnerów.</p>
    <button>Akceptuję</button><button>Ustawienia</button></div></body></html>`,
  notFound200: `<html><head><title>404 — Nie znaleziono strony</title></head><body><header><a href="/">Sklep</a></header>
    <h1>Ups! Strona nie istnieje</h1><p>Sprawdź adres albo wróć na stronę główną.</p></body></html>`,
  rateLimit: `<html><head><title>Error</title></head><body><h1>429 Too Many Requests</h1><p>You have sent too many requests in a given amount of time. Try again later.</p></body></html>`,
  accessDenied: `<html><head><title>Access Denied</title></head><body><h1>Access Denied</h1><p>You don't have permission to access this server. Reference #18.abc</p></body></html>`,
  blank: `<html><head><title></title></head><body><div id="app"></div></body></html>`,
  okList: `<html><head><title>Kategoria — buty</title></head><body>${LIST_HTML(['Alfa', 'Beta', 'Gamma'])}</body></html>`,
  // Fałszywie pozytywne: lista + formularz logowania w nagłówku + reCAPTCHA v3.
  okListWithLogin: `<html><head><title>Buty — Sklep</title><script src="https://www.google.com/recaptcha/api.js?render=k"></script></head><body>
    <header><form class="login" action="/login"><input name="u"><input type="password" name="p"><button>Zaloguj</button></form></header>
    ${LIST_HTML(['Alfa', 'Beta'])}<footer>Ta strona jest chroniona przez reCAPTCHA.</footer></body></html>`,
  okListProduct404: `<html><head><title>Kolekcja 404 — Sklep</title></head><body><h1>Kolekcja „404”</h1>${LIST_HTML(['Model 404', 'Model 500'])}</body></html>`,
  noListContent: `<html><head><title>Wyniki wyszukiwania</title></head><body><h1>Wyniki wyszukiwania dla „zzz”</h1>
    <p>${'Nie znaleźliśmy produktów pasujących do zapytania. Spróbuj innych słów kluczowych albo przejdź do kategorii. '.repeat(25)}</p></body></html>`,
  listCloudflareSuspect: `<html><head><title>Just a moment...</title></head><body>${LIST_HTML(['Alfa'])}</body></html>`,
};

function classify(html, rowCount, url = 'https://sklep.test/lista') {
  const { window, IonScrape } = loadContentScripts(html, CONTENT_FILES, url);
  return IonScrape.PageGuard.classify(window.document, { rowCount, loc: window.location });
}

function listRecipe(extra = {}) {
  return {
    id: extra.id || 'r-val',
    name: 'Walidacja',
    list: { itemSelector: 'li.p', selectorType: 'css' },
    fields: [
      { name: 'tytul', selector: 'span.t', selectorType: 'css', attribute: 'text', ...(extra.tytul || {}) },
      { name: 'cena', selector: 'b.c', selectorType: 'css', attribute: 'text', type: 'number', ...(extra.cena || {}) },
    ],
    pagination: { enabled: false, ...(extra.pagination || {}) },
    dedupe: { enabled: true, keyFields: [] },
    detail: extra.detail || { enabled: false, fields: [] },
    diff: extra.diff || { enabled: false, keyFields: [] },
    validation: extra.validation || {},
  };
}

async function runToEnd(IS, spec, timeoutMs = 8000) {
  const res = await IS.TaskRunner.startTask(spec);
  const id = res.task && res.task.id;
  await waitFor(async () => {
    const t = await IS.Tasks.getTask(id);
    return t && IS.Tasks.isFinal(t);
  }, timeoutMs);
  await IS.TaskRunner.idle();
  return { res, task: await IS.Tasks.getTask(id), rows: await IS.Tasks.getRows(id) };
}

function fire(window, el, type) {
  el.dispatchEvent(new window.Event(type, { bubbles: true }));
}

module.exports = async function run() {
  // ==================================================================
  suite('walidacja — reguły pól (wymagane, wzorzec, zakres, dozwolone, długość, unikalność)');
  {
    const IS = loadShared(SHARED);
    const V = IS.Validation;
    const recipe = {
      fields: [
        { name: 'nazwa', type: 'text', validation: { required: true, minLength: 2, maxLength: 10, unique: true } },
        { name: 'cena', type: 'price', validation: { required: true, min: '1', max: '1000' } },
        { name: 'kod', type: 'text', validation: { pattern: '^[A-Z]{3}-\\d{2}$' } },
        { name: 'stan', type: 'text', validation: { allowed: ['dostępny', 'niedostępny'] } },
        { name: 'data', type: 'date', validation: { min: '2024-01-01', max: '2024-12-31' } },
      ],
    };
    const rows = [
      { nazwa: 'Alfa', cena: 10, kod: 'ABC-12', stan: 'dostępny', data: '2024-05-01T10:00:00+02:00' }, // OK
      { nazwa: '', cena: '', kod: 'abc-12', stan: 'Dostępny', data: '2023-12-31' }, // puste wymagane, wzorzec, (dozwolone bez wielkości liter OK), data < min
      { nazwa: 'A', cena: 5000, kod: '', stan: 'wyprzedany', data: '2025-01-02' }, // za krótkie, > max, niedozwolone, data > max
      { nazwa: 'Alfa', cena: 0, kod: 'XYZ-99', stan: 'niedostępny', data: 'jutro' }, // duplikat, < min (0 to liczba, nie pusta), data zła
      { nazwa: 'Bardzo długa nazwa', cena: '12,50 zł', kod: 'ABC-1', stan: '', data: '' }, // za długie, cena tekst parsowana (OK), wzorzec
    ];
    const r = V.validateRows(rows, recipe);
    const m = V.issuesByIndex(r);
    const rules = (i) => (m.get(i) || []).map((x) => `${x.field}:${x.rule}`).sort().join(',');
    assertEqual(rules(0), '', 'poprawny wiersz bez naruszeń');
    assertEqual(rules(1), 'cena:required,data:range,kod:pattern,nazwa:required', 'puste pola wymagane, wzorzec (wielkość liter), data przed minimum; „Dostępny” = dozwolone bez rozróżniania wielkości liter');
    assertEqual(rules(2), 'cena:range,data:range,nazwa:length,stan:allowed', 'za krótkie, powyżej max, niedozwolona wartość, data po maksimum');
    assertEqual(rules(3), 'cena:range,data:range,nazwa:unique', 'duplikat w przebiegu, 0 to liczba (poniżej min, nie „puste”), tekst „jutro” nie jest datą');
    assertEqual(rules(4), 'kod:pattern,nazwa:length', 'za długie; „12,50 zł” jako tekst parsowany do liczby mieści się w zakresie');
    assertEqual(r.invalidRows, 4, 'liczba wierszy z naruszeniami');
    assertEqual(r.fields.nazwa.empty, 1, 'statystyki pola: puste');
    assertEqual(r.fields.cena.byRule.range, 2, 'statystyki pola: naruszenia per reguła');
    const range = (m.get(2) || []).find((x) => x.field === 'cena') || {};
    assertTrue(/powyżej maksimum \(1000\)/.test(range.message), `czytelny opis naruszenia („${range.message}”)`);
    // Skrajne: brak reguł = brak naruszeń; pusta lista.
    assertEqual(V.validateRows([{ a: '' }], { fields: [{ name: 'a' }] }).invalidRows, 0, 'pole bez reguł nigdy nie jest „niepoprawne”');
    assertEqual(V.validateRows([], recipe).invalidRows, 0, 'pusta lista wierszy');
    // Zakres bez typu liczbowego (tekst) też działa po liczbie.
    assertEqual(V.validateRows([{ x: '15 szt.' }], { fields: [{ name: 'x', validation: { max: 10 } }] }).invalidRows, 1, 'zakres na polu tekstowym: liczba z tekstu');
    assertEqual(V.validateRows([{ x: 'brak' }], { fields: [{ name: 'x', validation: { min: 1 } }] }).rowIssues[0].issues[0].message, 'nie jest liczbą', 'zakres: wartość bez liczby → „nie jest liczbą”');
    // Kolumna techniczna (opcjonalna) i opis.
    const annotated = V.annotateRows(rows, r);
    assertTrue(!annotated[0].__walidacja && /cena: puste/.test(annotated[1].__walidacja), 'annotateRows: __walidacja tylko w wierszach z naruszeniami');
    assertTrue(!('__walidacja' in rows[1]), 'annotateRows nie zmienia oryginalnych wierszy');
  }

  suite('walidacja — wzorzec: limit długości i ochrona przed wolnymi wyrażeniami');
  {
    const V = loadShared(SHARED).Validation;
    assertTrue(V.checkPattern('^\\d+ zł$').ok, 'zwykły wzorzec przechodzi');
    for (const bad of ['(a+)+$', '(\\w*)*x', '(a|aa)+', '(x{1,5})+', '(.*a){10}', '(a)\\1']) {
      assertTrue(!V.checkPattern(bad).ok, `odrzucony ryzykowny wzorzec ${bad}`);
    }
    assertTrue(!V.checkPattern('x'.repeat(201)).ok, 'wzorzec > 200 znaków odrzucony');
    assertTrue(/niepoprawne wyrażenie/.test(V.checkPattern('([a-').error), 'niepoprawne wyrażenie → komunikat');
    const r = V.validateRows([{ k: 'a' }], { fields: [{ name: 'k', validation: { pattern: '(a+)+$' } }] });
    assertEqual(r.invalidRows, 0, 'ryzykowny wzorzec nie jest wykonywany (brak naruszeń)');
    assertTrue(/zagnieżdżonym/.test((r.configErrors[0] || {}).message), 'błąd konfiguracji raportowany zamiast wykonania');
    const t0 = Date.now();
    V.validateRows([{ k: 'a'.repeat(50000) + '!' }], { fields: [{ name: 'k', validation: { pattern: '^a+$' } }] });
    assertTrue(Date.now() - t0 < 500, 'bardzo długa wartość jest przycinana przed testem wzorca (szybko)');
    const norm = V.normalizeFieldRules({ pattern: 'y'.repeat(500), allowed: 'a\nb\n\na', evil: 1, minLength: '-5' });
    assertDeepEqual([norm.pattern.length, norm.allowed, norm.minLength, 'evil' in norm], [200, ['a', 'b'], 0, false], 'normalizacja: przycięcie, deduplikacja dozwolonych, granice, brak nieznanych kluczy');
  }

  suite('walidacja — zmiana względem poprzedniego przebiegu (po kluczu)');
  {
    const V = loadShared(SHARED).Validation;
    const recipe = { fields: [{ name: 'id' }, { name: 'cena', type: 'number', validation: { maxChangePct: 50 } }], diff: { enabled: true, keyFields: ['id'] } };
    const prevValues = { cena: { A: 100, B: 100, C: 0 } };
    const r = V.validateRows(
      [
        { id: 'A', cena: 140 }, // +40% → OK
        { id: 'B', cena: 151 }, // +51% → alert
        { id: 'C', cena: 5 }, // poprzednio 0 → pomijane
        { id: 'D', cena: 1 }, // nowy wiersz → pomijane
        { id: 'A2', cena: '' },
      ],
      recipe,
      { prevValues }
    );
    const m = V.issuesByIndex(r);
    assertTrue(!m.has(0) && m.has(1) && !m.has(2) && !m.has(3), 'zmiana > 50% wykryta; 40% w normie; poprzednie 0 i nowy klucz pominięte');
    assertTrue(/z 100 na 151/.test(((m.get(1) || [])[0] || {}).message), 'opis zmiany (z 100 na 151)');
    const noKey = V.validateRows([{ cena: 1 }], { fields: [{ name: 'cena', validation: { maxChangePct: 1 } }] }, { prevValues });
    assertTrue(noKey.changeSkipped && noKey.invalidRows === 0, 'bez klucza wiersza reguła zmiany jest pomijana (z komunikatem)');
    const ev = V.evaluateRun({ rows: [{ cena: 1 }], recipe: { fields: [{ name: 'cena', validation: { maxChangePct: 1 } }] }, prevState: null });
    assertTrue(ev.alerts.some((a) => a.code === 'config:change-key'), 'brak klucza → alert konfiguracji');
  }

  // ==================================================================
  suite('walidacja — progi przebiegu: % pustych/niepoprawnych, min. wierszy, spadek liczby wierszy');
  {
    const V = loadShared(SHARED).Validation;
    const rows = Array.from({ length: 10 }, (_, i) => ({ t: `T${i}`, c: i < 4 ? '' : i }));
    const recipe = { fields: [{ name: 't' }, { name: 'c', validation: { min: 5 } }], validation: { maxEmptyPct: 30, maxInvalidPct: 10 } };
    const ev = V.evaluateRun({ rows, recipe, prevState: null });
    const codes = ev.alerts.map((a) => a.code);
    assertTrue(codes.includes('field-empty:c'), '40% pustych > 30% → alert');
    assertTrue(!codes.includes('field-invalid:c'), 'niepoprawne 1/10 = 10% przy progu 10% → bez alertu (próg ostry)');
    const ev5 = V.evaluateRun({ rows, recipe: { ...recipe, validation: { maxInvalidPct: 5 } }, prevState: null });
    assertTrue(ev5.alerts.some((a) => a.code === 'field-invalid:c' && /10%/.test(a.message)), 'niepoprawne 10% > 5% → alert z odsetkiem');
    assertTrue(V.evaluateRun({ rows, recipe: { fields: recipe.fields }, prevState: null }).alerts.some((a) => a.code === 'field-invalid:c'), 'domyślny próg niepoprawnych = 0% (każde naruszenie ustawionej reguły alarmuje)');
    const evEdge = V.evaluateRun({ rows, recipe: { ...recipe, validation: { maxEmptyPct: 40, maxInvalidPct: 10 } }, prevState: null });
    assertTrue(!evEdge.alerts.some((a) => a.code === 'field-empty:c'), 'próg odsetkowy jest ostry: 40% przy progu 40% → bez alertu');
    const evField = V.evaluateRun({ rows, recipe: { fields: [{ name: 't' }, { name: 'c', validation: { maxEmptyPct: 50 } }], validation: { maxEmptyPct: 30 } }, prevState: null });
    assertTrue(!evField.alerts.some((a) => a.code === 'field-empty:c'), 'próg pola nadpisuje próg przepisu');
    assertTrue(!V.evaluateRun({ rows, recipe: { fields: [{ name: 'c' }] }, prevState: null }).alerts.some((a) => /field-empty/.test(a.code)), 'domyślnie (bez progu) puste pola nie alarmują');
    // Min. wierszy.
    const ev0 = V.evaluateRun({ rows: [], recipe: { fields: [{ name: 'a' }] }, prevState: null });
    assertTrue(ev0.alerts.some((a) => a.code === 'rows-min' && a.severity === 'error'), 'domyślnie: 0 wierszy → alert (błąd)');
    assertTrue(!V.evaluateRun({ rows: [], recipe: { fields: [], validation: { minRows: 0 } }, prevState: null }).alerts.some((a) => a.code === 'rows-min'), 'minRows 0 wyłącza alert');
    assertTrue((V.evaluateRun({ rows: [{ a: 1 }], recipe: { fields: [], validation: { minRows: 5 } }, prevState: null }).alerts.find((a) => a.code === 'rows-min') || {}).severity === 'warn', 'za mało (ale > 0) → ostrzeżenie');
    // Spadek liczby wierszy.
    const prev = { ...V.emptyState(), rowCount: 100 };
    const mk = (n) => Array.from({ length: n }, (_, i) => ({ a: i }));
    const drop = (n, cfg) => V.evaluateRun({ rows: mk(n), recipe: { fields: [{ name: 'a' }], validation: cfg }, prevState: prev }).alerts.some((a) => a.code === 'rows-drop');
    assertTrue(drop(40), 'spadek 100 → 40 (60%) > 50% → alert');
    assertTrue(!drop(50), 'spadek dokładnie 50% → bez alertu');
    assertTrue(drop(80, { maxRowDropPct: 10 }), 'własny próg 10%: 100 → 80 → alert');
    assertTrue(!drop(100) && !drop(120), 'bez spadku / wzrost → bez alertu');
    const small = V.evaluateRun({ rows: mk(1), recipe: { fields: [{ name: 'a' }] }, prevState: { ...V.emptyState(), rowCount: 2 } });
    assertTrue(!small.alerts.some((a) => a.code === 'rows-drop'), 'mała lista (2 → 1, różnica 1 wiersz) nie „flapuje”');
  }

  suite('walidacja — regresja: N przebiegów z rzędu pustych / identycznych, nowy wzorzec błędów');
  {
    const V = loadShared(SHARED).Validation;
    const recipe = { fields: [{ name: 'cena', validation: { shouldChange: true } }, { name: 'opis' }], validation: { streakRuns: 3, minRows: 0 } };
    let state = null;
    const runs = [];
    const step = (rows) => {
      const ev = V.evaluateRun({ rows, recipe, prevState: state });
      state = ev.nextState;
      runs.push(ev.alerts.map((a) => a.code));
      return ev;
    };
    step([{ cena: 10, opis: 'x' }, { cena: 20, opis: 'y' }]);
    step([{ cena: 10, opis: '' }, { cena: 20, opis: '' }]);
    step([{ cena: 20, opis: '' }, { cena: 10, opis: '' }]); // te same ceny w innej kolejności = identyczne
    const third = runs[2];
    assertTrue(third.includes('field-same-streak:cena'), '3 przebiegi z identycznymi cenami („powinno się zmieniać”) → alert');
    assertTrue(!third.includes('field-empty-streak:opis'), 'opis pusty dopiero 2 razy → jeszcze bez alertu');
    const fourth = step([{ cena: 11, opis: '' }, { cena: 20, opis: '' }]);
    assertTrue(fourth.alerts.some((a) => a.code === 'field-empty-streak:opis' && a.severity === 'error'), '3 przebiegi z rzędu puste pole, które wcześniej miało dane → alert (błąd)');
    assertTrue(!fourth.alerts.some((a) => a.code === 'field-same-streak:cena'), 'zmiana ceny przerywa serię „identyczne”');
    assertTrue((fourth.alerts.find((a) => a.code === 'field-empty-streak:opis') || {}).isNew === true, 'alert, którego nie było w poprzednim przebiegu = „nowy wzorzec”');
    const fifth = step([{ cena: 12, opis: '' }, { cena: 21, opis: '' }]);
    assertTrue((fifth.alerts.find((a) => a.code === 'field-empty-streak:opis') || {}).isNew === false, 'powtarzający się alert nie jest „nowy”');
    // Pole nigdy niewypełnione i niewymagane — bez alertu serii.
    let s2 = null;
    for (let i = 0; i < 4; i++) s2 = V.evaluateRun({ rows: [{ a: '' }], recipe: { fields: [{ name: 'a' }], validation: { minRows: 0 } }, prevState: s2 }).nextState;
    assertEqual(s2.fields.a.emptyStreak, 4, 'licznik serii pustych rośnie');
    assertTrue(!V.evaluateRun({ rows: [{ a: '' }], recipe: { fields: [{ name: 'a' }], validation: { minRows: 0 } }, prevState: s2 }).alerts.length, 'pole zawsze puste i niewymagane → bez alertu (nie szum)');
    // N konfigurowalne.
    let s3 = null;
    const r2 = { fields: [{ name: 'a', validation: { required: true } }], validation: { streakRuns: 2, minRows: 0 } };
    s3 = V.evaluateRun({ rows: [{ a: '' }], recipe: r2, prevState: s3 }).nextState;
    assertTrue(V.evaluateRun({ rows: [{ a: '' }], recipe: r2, prevState: s3 }).alerts.some((a) => a.code === 'field-empty-streak:a'), 'N = 2: pole wymagane puste 2 razy → alert');
    // Nowe błędy typu (__bledy).
    const rT = { fields: [{ name: 'cena', type: 'number' }], validation: { minRows: 0 } };
    const stT = V.evaluateRun({ rows: [{ cena: 1 }], recipe: rT, prevState: null }).nextState;
    const evT = V.evaluateRun({ rows: [{ cena: '', __bledy: 'cena: brak liczby' }], recipe: rT, prevState: stT });
    assertTrue(evT.alerts.some((a) => a.code === 'field-type-errors:cena'), 'nowe błędy typu w polu (wcześniej ich nie było) → alert');
    // Zmiana typów pól (sygnatura) zeruje serie.
    const evSig = V.evaluateRun({ rows: [{ cena: 10, opis: '' }, { cena: 20, opis: '' }], recipe, prevState: state, signature: 'v1:inna' });
    assertTrue(!evSig.alerts.some((a) => /streak/.test(a.code)), 'inna sygnatura typów pól → serie liczone od nowa');
  }

  // ==================================================================
  suite('pageGuard — klasyfikacja realistycznych stron (brak listy)');
  {
    const cases = [
      ['login', 'login', 'reject'],
      ['recaptcha', 'captcha', 'reject'],
      ['hcaptcha', 'captcha', 'reject'],
      ['cloudflare', 'captcha', 'reject'],
      ['consent', 'consent', 'reject'],
      ['notFound200', 'error', 'reject'],
      ['rateLimit', 'blocked', 'reject'],
      ['accessDenied', 'blocked', 'reject'],
      ['blank', 'empty', 'reject'],
      ['noListContent', 'empty', 'suspect'],
    ];
    for (const [page, category, level] of cases) {
      const r = classify(PAGES[page], 0);
      assertEqual(`${r.category}/${r.level}`, `${category}/${level}`, `${page}: ${category}/${level} (${r.reasons[0] || ''})`);
      assertTrue(r.reasons.length > 0 && r.reasons[0].length > 10, `${page}: czytelne uzasadnienie`);
    }
    const loginUrl = classify('<html><head><title>Konto</title></head><body><form><input type="password"></form>' + '<p>tekst '.repeat(400) + '</p></body></html>', 0, 'https://sklep.test/account/login');
    assertEqual(loginUrl.level, 'reject', 'pole hasła + adres strony logowania (długa strona) → odrzucona');
    const longPw = classify('<html><head><title>Kategoria</title></head><body><form><input type="password"></form>' + '<p>opis kategorii '.repeat(300) + '</p></body></html>', 0);
    assertEqual(`${longPw.category}/${longPw.level}`, 'login/suspect', 'pole hasła na długiej zwykłej stronie bez listy → tylko „podejrzane”');
  }

  suite('pageGuard — przypadki fałszywie pozytywne (lista jest)');
  {
    assertEqual(classify(PAGES.okList, 3).level, 'ok', 'zwykła lista → ok');
    const withLogin = classify(PAGES.okListWithLogin, 2);
    assertEqual(withLogin.level, 'ok', 'lista + formularz logowania w nagłówku + skrypt reCAPTCHA v3 → ok (bez alertu)');
    assertEqual(classify(PAGES.okListProduct404, 2).level, 'ok', 'lista z produktem „404” w tytule → ok');
    const cf = classify(PAGES.listCloudflareSuspect, 1);
    assertEqual(`${cf.category}/${cf.level}`, 'captcha/suspect', 'lista + tytuł wyzwania Cloudflare → tylko „podejrzane” (wiersze zostają)');
    assertTrue(classify(PAGES.login, 2).level !== 'reject', 'nawet strona logowania z dopasowaną listą nigdy nie jest odrzucana');
  }

  // ==================================================================
  suite('migawka diagnostyczna HTML — sanityzacja i limity');
  {
    const { IonScrape } = loadContentScripts(PAGES.login, CONTENT_FILES);
    const snap = IonScrape.HtmlSnapshot.diagnosticSnapshot({ maxBytes: 200 * 1024 });
    const h = snap.html;
    assertTrue(!/tajne123/.test(h), 'hasło (value) usunięte');
    assertTrue(!/jan\.kowalski@example\.com/.test(h), 'wartość pola tekstowego (value) usunięta');
    assertTrue(!/TOKEN-XYZ/.test(h) && !/type="hidden"/i.test(h), 'ukryte pola (tokeny) usunięte w całości');
    assertTrue(!/prywatna notatka/.test(h), 'treść <textarea> wyczyszczona');
    assertTrue(!/<script/i.test(h) && !/window\.secret/.test(h), 'skrypty usunięte');
    assertTrue(!/onclick/i.test(h), 'atrybuty zdarzeń (on*) usunięte');
    assertTrue(/type="password"/.test(h) && /Logowanie/.test(h), 'struktura strony i widoczny tekst zachowane (do diagnozy)');
    assertTrue(/IonScrape: migawka diagnostyczna/.test(h) && /https:\/\/przyklad\.test/.test(h), 'nagłówek z czasem i adresem strony');
    const big = loadContentScripts(`<body>${'<p>Długi akapit treści strony z polskimi znakami żółć. </p>'.repeat(20000)}</body>`, CONTENT_FILES).IonScrape;
    const small = big.HtmlSnapshot.diagnosticSnapshot({ maxBytes: 20 * 1024 });
    assertTrue(small.truncated && small.bytes <= 20 * 1024, `przycięcie do limitu bajtów UTF-8 (${small.bytes} B ≤ 20 KB)`);
    assertTrue(/PRZYCIĘTO/.test(small.html), 'przycięta migawka jest oznaczona');
  }

  suite('migawki — magazyn: domyślnie wyłączone, limit liczby i łącznego rozmiaru, usuwanie');
  {
    const c = chromeWithStorage();
    const IS = loadShared(SHARED, c.api);
    const D = IS.DiagSnapshots;
    assertEqual((await D.getSettings()).snapshots, false, 'domyślnie wyłączone');
    assertEqual(await D.save({ html: '<p>x</p>' }, { reason: 'r' }), null, 'wyłączone → nic nie jest zapisywane');
    await D.saveSettings({ snapshots: true, maxCount: 3, maxBytesPerSnapshot: 16 * 1024, totalBytes: 64 * 1024 });
    const ids = [];
    for (let i = 0; i < 5; i++) ids.push((await D.save({ html: `<p>${i}</p>`, url: `https://a.test/${i}` }, { reason: `powód ${i}` })).id);
    const list = await D.list();
    assertEqual(list.length, 3, 'limit liczby migawek (najstarsze usunięte)');
    assertEqual(list[0].reason, 'powód 4', 'najnowsza pierwsza');
    assertTrue(!(`ionscrape_snapshot_${ids[0]}` in c.local.data), 'HTML usuniętej migawki zniknął ze storage');
    const huge = await D.save({ html: 'ż'.repeat(40000) }, { reason: 'duża' });
    assertTrue(huge.bytes <= 16 * 1024 && huge.truncated, 'migawka ponad limit na sztukę przycięta');
    for (let i = 0; i < 6; i++) await D.save({ html: 'a'.repeat(15000) }, { reason: 'budżet' });
    const u = await D.usage();
    assertTrue(u.bytes <= 64 * 1024, `łączny budżet bajtów pilnowany (${u.bytes} B ≤ 64 KB)`);
    const first = (await D.list())[0];
    assertTrue((await D.get(first.id)).html.length > 0, 'odczyt migawki');
    await D.remove(first.id);
    assertTrue(!(await D.get(first.id)), 'usunięcie migawki');
    await D.clearAll();
    assertEqual((await D.list()).length, 0, 'usunięcie wszystkich');
    assertEqual(D.clampSettings({ totalBytes: 999999999 }).totalBytes, 2 * 1024 * 1024, 'budżet ma twardy limit (bez unlimitedStorage)');
  }

  suite('alerty — deduplikacja, odrzucanie, badge');
  {
    const c = chromeWithStorage();
    const IS = loadShared(SHARED, c.api);
    const A = IS.DataAlerts;
    await A.addAlerts([{ code: 'rows-min', severity: 'error', message: 'x' }], { recipeId: 'r1' });
    await A.addAlerts([{ code: 'rows-min', severity: 'error', message: 'y' }], { recipeId: 'r1' });
    await A.addAlerts([{ code: 'rows-drop', severity: 'warn', message: 'z' }], { recipeId: 'r1' });
    const list = await A.listAlerts();
    assertEqual(list.length, 2, 'ten sam aktywny alert przepisu nie jest dublowany');
    assertEqual(list.find((a) => a.code === 'rows-min').count, 2, 'licznik powtórzeń');
    assertEqual(await A.updateBadge(c.api), '2', 'badge = liczba aktywnych alertów');
    await A.dismiss(list[0].id);
    assertEqual(await A.updateBadge(c.api), '1', 'odrzucenie alertu zmniejsza badge');
    await A.dismissAll();
    assertEqual(await A.updateBadge(c.api), '', 'brak aktywnych → badge pusty');
    for (let i = 0; i < 250; i++) await A.addAlerts([{ code: `c${i}`, severity: 'warn', message: 'm' }], { recipeId: 'r2' });
    assertEqual((await A.listAlerts()).length, A.MAX_ALERTS, `limit liczby alertów (${A.MAX_ALERTS})`);
    const big = { version: 1, values: { cena: Object.fromEntries(Array.from({ length: 30000 }, (_, i) => [`klucz-${i}`, i])) }, fields: {} };
    const saved = await A.saveState('r3', big);
    assertTrue(saved.valuesDropped && !Object.keys(saved.values).length, 'stan walidacji ponad limit bajtów traci zapamiętane wartości (budżet storage)');
  }

  suite('runValidation — odrzucona strona nie oddaje wierszy, podejrzana oddaje (z ostrzeżeniem)');
  {
    const browser = createFakeBrowser({ pages: {}, granted: [] });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const task = { id: 't', recipe: listRecipe(), message: '' };
    const rej = await IS.RunValidation.onListPage(task, { rows: [{ a: 1 }, { a: 2 }], page: { category: 'login', level: 'reject', reasons: ['ekran logowania: pole hasła'] } }, { pageUrl: BASE, pageNumber: 1 });
    assertDeepEqual([rej.rows.length, /odrzucona — ekran logowania/.test(rej.stop || ''), task.pages.rejected, task.pages.rejectedRows], [0, true, 1, 2], 'odrzucona: 0 wierszy, powód zatrzymania, liczniki');
    const sus = await IS.RunValidation.onListPage(task, { rows: [{ a: 1 }], page: { category: 'captcha', level: 'suspect', reasons: ['tekst weryfikacji'] } }, { pageUrl: BASE, pageNumber: 2 });
    assertDeepEqual([sus.rows.length, sus.stop, task.pages.suspect, /podejrzanie/.test(task.message)], [1, null, 1, true], 'podejrzana: wiersze zachowane, bez zatrzymania, ostrzeżenie');
    const off = await IS.RunValidation.onListPage({ id: 'u', recipe: listRecipe({ validation: { pageGuard: false } }) }, { rows: [{ a: 1 }], page: { category: 'login', level: 'reject', reasons: ['x'] } }, { pageUrl: BASE, pageNumber: 1 });
    assertEqual(off.rows.length, 1, 'strażnik wyłączony w przepisie → wiersze bez zmian');
    cleanup();
  }

  // ==================================================================
  suite('E2E — strona logowania zamiast listy: odrzucenie, linia bazowa diff nietknięta, alert, badge');
  {
    let mode = 'ok';
    const pages = (url) => (url.startsWith(BASE) ? (mode === 'ok' ? PAGES.okList : PAGES.login) : undefined);
    const browser = createFakeBrowser({ pages, granted: [ORIGIN] });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const r = listRecipe({ id: 'r-login', diff: { enabled: true, keyFields: ['tytul'] } });
    const spec = { recipe: r, startUrl: BASE, recipeId: 'r-login', recipeName: 'Login', source: 'schedule' };
    const first = await runToEnd(IS, spec);
    assertEqual(first.task.status, 'done', 'przebieg 1 (poprawna lista) — done');
    const baseline1 = JSON.stringify(await IS.History.getBaseline('r-login'));
    assertTrue(/Alfa/.test(baseline1), 'linia bazowa po przebiegu 1');
    // v0.1.47: bez alertów badge niesie znacznik zakończenia zadania w tle („✓”).
    assertEqual(browser.badge.text, '✓', 'po poprawnym przebiegu brak alertu — badge „✓” (zakończono)');
    mode = 'login';
    const second = await runToEnd(IS, spec);
    assertEqual(second.task.status, 'rejected', 'przebieg 2 (ekran logowania) — status „odrzucony”');
    assertEqual(second.rows.length, 0, 'wiersze ze strony logowania nie trafiły do wyników');
    assertTrue(/odrzucona — ekran logowania/.test(second.task.message), `czytelny powód w komunikacie („${second.task.message.slice(0, 120)}…”)`);
    assertEqual(JSON.stringify(await IS.History.getBaseline('r-login')), baseline1, 'linia bazowa diff NIE przesunięta przez odrzucony przebieg');
    const hist = await IS.History.listRuns();
    assertEqual(hist[0].status, 'rejected', 'historia: status „rejected”');
    assertEqual(hist[0].schemaVersion, 2, 'historia: rekord w schemacie v2');
    assertEqual(hist[0].validation.verdict, 'rejected', 'historia: werdykt walidacji');
    assertEqual(hist[0].validation.pages.reasons[0].category, 'login', 'historia: kategoria strony');
    assertTrue(hist[0].diff === null, 'odrzucony przebieg nie liczy diffu (nie wyglądał jak „usunięto wszystko”)');
    const alerts = await IS.DataAlerts.listAlerts();
    assertTrue(alerts.some((a) => a.code === 'page-rejected' && a.source === 'schedule' && a.historyId === hist[0].id), 'alert „strona odrzucona” w storage, powiązany z historią');
    assertEqual(browser.badge.text, String(IS.DataAlerts.activeAlerts(alerts).length), 'badge na ikonie = liczba aktywnych alertów');
    assertTrue(!browser.local.data['ionscrape_valstate_r-login'] || browser.local.data['ionscrape_valstate_r-login'].rowCount === 3, 'stan walidacji nie przesunięty przez odrzucony przebieg');
    mode = 'ok';
    const third = await runToEnd(IS, spec);
    const d = (await IS.History.listRuns())[0].diff;
    assertEqual(`${d.added}/${d.changed}/${d.removed}/${d.unchanged}`, '0/0/0/3', 'przebieg 3 porównany z przebiegiem 1 (nie z odrzuconym): bez zmian');
    assertEqual(third.task.status, 'done', 'przebieg 3 — done');
    cleanup();
  }

  suite('E2E — paginacja: strona 2 to CAPTCHA → zatrzymanie, wiersze strony 1 zachowane, bez przesunięcia linii bazowej');
  {
    const pages = {
      [`${BASE}?page=1`]: `${LIST_HTML(['A1', 'A2'])}<a class="next" href="/lista?page=2">Następna</a>`,
      [`${BASE}?page=2`]: PAGES.recaptcha,
      [`${BASE}?page=3`]: LIST_HTML(['C1']),
    };
    const browser = createFakeBrowser({ pages, granted: [ORIGIN] });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const r = listRecipe({ id: 'r-cap', pagination: { enabled: true, mode: 'next-href', selector: 'a.next', selectorType: 'css', maxPages: 5, delayMs: 0, stepTimeoutMs: 300 }, diff: { enabled: true, keyFields: ['tytul'] } });
    const { task, rows } = await runToEnd(IS, { recipe: r, startUrl: `${BASE}?page=1`, recipeId: 'r-cap' });
    assertEqual(rows.map((x) => x.tytul).join(','), 'A1,A2', 'wiersze z poprawnej strony 1 zachowane');
    assertEqual(task.status, 'done', 'przebieg „done” (część stron zaakceptowana)');
    assertTrue(!browser.stats.created.includes(`${BASE}?page=3`) && !browser.stats.navigations.includes(`${BASE}?page=3`), 'po CAPTCHA paginacja staje (strona 3 nieodwiedzona — nie męczymy serwisu)');
    assertTrue(/CAPTCHA/.test(task.message), 'komunikat wskazuje CAPTCHA');
    const h = (await IS.History.listRuns())[0];
    assertEqual(h.validation.verdict, 'partial', 'werdykt „część stron odrzucona”');
    assertEqual(await IS.History.getBaseline('r-cap'), null, 'częściowo odrzucony przebieg nie zapisuje linii bazowej');
    cleanup();
  }

  suite('E2E — alerty z harmonogramu po „uśpieniu” service workera, badge odtwarzany przy starcie');
  {
    const browser = createFakeBrowser({ pages: { [BASE]: PAGES.cloudflare }, granted: [ORIGIN] });
    const sw1 = loadServiceWorker(browser, FAST_CONFIG);
    const task = await sw1.IS.Tasks.createTask({
      recipe: sw1.IS.RecipeSchema.toRunRecipe(listRecipe({ id: 'r-sleep' })),
      recipeId: 'r-sleep',
      recipeName: 'Uśpiony',
      startUrl: BASE,
      origin: ORIGIN,
      hostname: 'sklep.test',
      source: 'schedule',
      status: 'running',
      startedAt: Date.now(),
      tabId: 999,
      cursor: { pageIndex: 0, url: BASE, needsLoad: true, visited: [] },
    });
    sw1.cleanup(); // worker „umiera” przed wykonaniem kroku
    browser.runtimeMessages.length = 0;
    const sw2 = loadServiceWorker(browser, FAST_CONFIG);
    await waitFor(async () => sw2.IS.Tasks.isFinal(await sw2.IS.Tasks.getTask(task.id)), 6000);
    await sw2.IS.TaskRunner.idle();
    const done = await sw2.IS.Tasks.getTask(task.id);
    assertEqual(done.status, 'rejected', 'wznowione zadanie: wyzwanie Cloudflare → odrzucone');
    const alerts = await sw2.IS.DataAlerts.listAlerts();
    assertTrue(alerts.some((a) => a.code === 'page-rejected' && /Cloudflare/.test(a.message)), 'alert zapisany przez NOWĄ instancję workera (bez panelu)');
    assertTrue(browser.badge.text && browser.badge.text !== '', 'badge ustawiony po przebiegu w tle');
    sw2.cleanup();
    browser.badge.text = ''; // restart przeglądarki: Chrome nie pamięta badge
    const sw3 = loadServiceWorker(browser, FAST_CONFIG);
    await waitFor(() => browser.badge.text !== '', 2000);
    assertEqual(browser.badge.text, String(alerts.filter((a) => !a.dismissed).length), 'nowa instancja workera odtwarza badge z alertów w storage');
    // Odrzucenie alertu w Ustawieniach → ALERTS_CHANGED → badge.
    await sw3.IS.DataAlerts.dismissAll();
    const res = await browser.sendToBackground({ type: sw3.IS.MSG.ALERTS_CHANGED });
    // v0.1.47: po odrzuceniu alertów zostaje znacznik ostatniego (odrzuconego) przebiegu „✕”…
    assertEqual(res && res.badge, '✕', 'ALERTS_CHANGED odświeża badge (alerty odrzucone → znacznik przebiegu)');
    // …który gaśnie po otwarciu panelu (RUN_BADGE_SEEN) — wtedy pusty.
    const seen = await browser.sendToBackground({ type: sw3.IS.MSG.RUN_BADGE_SEEN });
    assertEqual(seen && seen.badge, '', 'RUN_BADGE_SEEN gasi znacznik — badge pusty');
    sw3.cleanup();
  }
  {
    // Harmonogram (chrome.alarms) → przebieg w tle → alert danych o spadku liczby wierszy.
    let n = 6;
    const browser = createFakeBrowser({ pages: (url) => (url.startsWith(BASE) ? LIST_HTML(Array.from({ length: n }, (_, i) => `P${i}`)) : undefined), granted: [ORIGIN] });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    await IS.Storage.saveRecipe('sklep.test', { ...IS.RecipeSchema.emptyRecipe(), ...listRecipe({ id: 'r-drop' }), startUrl: BASE, schedule: { enabled: true, every: 1, unit: 'hours' } });
    await browser.fireAlarm('ionscrape-schedule:r-drop');
    await waitFor(async () => (await IS.History.listRuns()).length === 1, 5000);
    await IS.TaskRunner.idle();
    assertEqual((await IS.DataAlerts.listAlerts()).length, 0, 'pierwszy przebieg z harmonogramu: brak alertów');
    n = 2;
    await browser.fireAlarm('ionscrape-schedule:r-drop');
    await waitFor(async () => (await IS.History.listRuns()).length === 2, 5000);
    await IS.TaskRunner.idle();
    const alerts = await IS.DataAlerts.listAlerts();
    assertTrue(alerts.some((a) => a.code === 'rows-drop' && /z 6 do 2/.test(a.message)), 'harmonogram: spadek liczby wierszy 6 → 2 → alert');
    const h = (await IS.History.listRuns())[0];
    assertEqual(h.status, 'done', 'status przebiegu nadal „done” — alert dotyczy danych, nie HTTP');
    assertEqual(h.validation.verdict, 'alert', 'werdykt walidacji w historii: alert');
    cleanup();
  }

  suite('E2E — N przebiegów z rzędu pustych pól (regresja danych) i kolumna __walidacja');
  {
    let withPrice = true;
    const pages = (url) =>
      url.startsWith(BASE) ? `<ul>${['A', 'B'].map((t) => `<li class="p"><span class="t">${t}</span>${withPrice ? '<b class="c">10</b>' : ''}</li>`).join('')}</ul>` : undefined;
    const browser = createFakeBrowser({ pages, granted: [ORIGIN] });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const r = listRecipe({ id: 'r-streak', validation: { streakRuns: 3 } });
    const spec = { recipe: IS.RecipeSchema.toRunRecipe(r), startUrl: BASE, recipeId: 'r-streak' };
    await runToEnd(IS, spec);
    withPrice = false;
    for (let i = 0; i < 2; i++) await runToEnd(IS, spec);
    assertTrue(!(await IS.DataAlerts.listAlerts()).some((a) => a.code === 'field-empty-streak:cena'), 'cena pusta 2 razy → jeszcze bez alertu serii');
    await runToEnd(IS, spec);
    assertTrue((await IS.DataAlerts.listAlerts()).some((a) => a.code === 'field-empty-streak:cena'), 'cena pusta 3 przebiegi z rzędu → alert regresji danych');
    const st = browser.local.data['ionscrape_valstate_r-streak'];
    assertEqual(st.fields.cena.emptyStreak, 3, 'stan serii w storage (przeżywa uśpienie workera)');
    cleanup();
  }
  {
    const browser = createFakeBrowser({
      pages: (url) => (url.startsWith(BASE) ? '<ul><li class="p"><span class="t">A</span><b class="c">50</b></li><li class="p"><span class="t">B</span><b class="c">150</b></li></ul>' : undefined),
      granted: [ORIGIN],
    });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const mk = (markColumn) =>
      IS.RecipeSchema.toRunRecipe(listRecipe({ id: markColumn ? 'r-mark' : 'r-nomark', cena: { validation: { max: 100 } }, diff: { enabled: true, keyFields: ['tytul'] }, validation: { markColumn } }));
    const plain = await runToEnd(IS, { recipe: mk(false), startUrl: BASE, recipeId: 'r-nomark' });
    assertTrue(plain.rows.every((x) => !('__walidacja' in x)), 'domyślnie walidacja NIE dopisuje kolumn do wyników/eksportu');
    const h0 = (await IS.History.listRuns())[0];
    assertEqual(h0.validation.invalidRows, 1, 'wynik walidacji w historii mimo braku kolumny');
    const a = await runToEnd(IS, { recipe: mk(true), startUrl: BASE, recipeId: 'r-mark' });
    const byT = Object.fromEntries(a.rows.map((x) => [x.tytul, x]));
    assertTrue(!byT.A.__walidacja && /cena: powyżej maksimum/.test(byT.B.__walidacja), 'opcja: kolumna techniczna __walidacja w wierszu z naruszeniem');
    const b = await runToEnd(IS, { recipe: mk(true), startUrl: BASE, recipeId: 'r-mark' });
    const d = (await IS.History.listRuns())[0].diff;
    assertEqual(`${d.changed}/${d.unchanged}`, '0/2', 'diff pomija kolumnę __walidacja (wiersze „bez zmian”)');
    const stored = await IS.History.getRun((await IS.History.listRuns())[0].id);
    assertTrue(stored.rows.some((x) => x.__walidacja), 'eksport z historii zachowuje spójność (ta sama kolumna co w wynikach)');
    assertTrue(b.rows.length === 2, 'kolumna nie wpływa na deduplikację');
    cleanup();
  }

  suite('E2E — migawka HTML przy odrzuceniu (włączona / wyłączona), bez haseł');
  {
    const browser = createFakeBrowser({ pages: { [BASE]: PAGES.login }, granted: [ORIGIN] });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    await runToEnd(IS, { recipe: listRecipe({ id: 'r-snap0' }), startUrl: BASE, recipeId: 'r-snap0' });
    assertEqual((await IS.DiagSnapshots.list()).length, 0, 'migawki domyślnie wyłączone — nic nie zapisano');
    await IS.DiagSnapshots.saveSettings({ snapshots: true });
    await runToEnd(IS, { recipe: listRecipe({ id: 'r-snap1' }), startUrl: BASE, recipeId: 'r-snap1', recipeName: 'Migawka' });
    const list = await IS.DiagSnapshots.list();
    assertEqual(list.length, 1, 'po włączeniu: migawka zapisana przy odrzuconej stronie');
    assertTrue(/ekran logowania/.test(list[0].reason) && list[0].url === BASE && list[0].recipeName === 'Migawka', 'migawka z adresem, czasem i powodem');
    const snap = await IS.DiagSnapshots.get(list[0].id);
    assertTrue(!/tajne123|TOKEN-XYZ|jan\.kowalski/.test(snap.html), 'migawka bez hasła, tokenów i wartości pól');
    assertTrue((await IS.History.listRuns())[0].snapshotIds.includes(list[0].id), 'historia przebiegu wskazuje migawkę');
    cleanup();
  }

  suite('E2E — partia URL-i: wynik per URL, status „odrzucony”, zatrzymanie domeny po CAPTCHA');
  {
    const pages = {
      'https://a.test/1': LIST_HTML(['A1']),
      'https://a.test/2': PAGES.cloudflare,
      'https://a.test/3': LIST_HTML(['A3']),
      'https://b.test/1': LIST_HTML(['B1']),
    };
    const browser = createFakeBrowser({ pages, granted: ['https://a.test/*', 'https://b.test/*'] });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const res = await IS.TaskRunner.startBatch({
      recipe: IS.RecipeSchema.toRunRecipe(listRecipe({ id: 'r-batch' })),
      urls: Object.keys(pages),
      settings: { concurrency: 1, delayMs: 0, maxRetries: 0 },
      recipeId: 'r-batch',
    });
    await waitFor(async () => IS.Tasks.isFinal(await IS.Tasks.getTask(res.task.id)), 10000);
    await IS.TaskRunner.idle();
    const batch = await IS.Tasks.getTask(res.task.id);
    const st = Object.fromEntries(batch.items.map((it) => [it.url, it.status]));
    assertDeepEqual(st, { 'https://a.test/1': 'ok', 'https://a.test/2': 'rejected', 'https://a.test/3': 'skipped', 'https://b.test/1': 'ok' }, 'statusy per URL: CAPTCHA → odrzucony; reszta tej domeny pominięta; inna domena działa');
    assertTrue(!browser.stats.created.includes('https://a.test/3'), 'adres z zablokowanej domeny nie został otwarty');
    const rows = await IS.Tasks.getRows(res.task.id);
    assertEqual(rows.map((r) => r.tytul).sort().join(','), 'A1,B1', 'wiersze z odrzuconej strony nie trafiły do wyniku partii');
    const h = (await IS.History.listRuns())[0];
    assertEqual(h.batch.rejected, 1, 'historia partii: liczba odrzuconych URL-i');
    assertTrue(h.validation.perUrl.some((p) => p.url === 'https://a.test/2' && p.status === 'rejected' && /Cloudflare/.test(p.reason)), 'wynik walidacji per URL w historii');
    assertEqual(h.validation.pages.rejected, 1, 'wynik zbiorczy: 1 odrzucona strona');
    const retry = await IS.TaskRunner.retryBatch(res.task.id);
    assertTrue(!!retry.task, '„Ponów nieudane” obejmuje odrzucone i pominięte');
    await IS.TaskRunner.idle();
    cleanup();
  }

  suite('E2E — podstrona z ekranem logowania: błąd wiersza zamiast danych');
  {
    const pages = (url) => {
      if (url === BASE) return '<ul><li class="p"><span class="t">X</span><a class="l" href="/p/1">a</a></li><li class="p"><span class="t">Y</span><a class="l" href="/p/2">b</a></li></ul>';
      if (url.endsWith('/p/1')) return '<h1>Produkt X</h1><div class="opis">Opis X</div>';
      if (url.endsWith('/p/2')) return PAGES.login;
      return undefined;
    };
    const browser = createFakeBrowser({ pages, granted: [ORIGIN] });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const r = listRecipe({ id: 'r-det', detail: { enabled: true, linkFieldName: 'link', fields: [{ name: 'opis', selector: '.opis', selectorType: 'css', attribute: 'text' }], concurrency: 1, delayMs: 0, maxRetries: 0 } });
    r.fields = [{ name: 'tytul', selector: 'span.t', selectorType: 'css', attribute: 'text' }, { name: 'link', selector: 'a.l', selectorType: 'css', attribute: 'href' }];
    const { rows } = await runToEnd(IS, { recipe: r, startUrl: BASE, recipeId: 'r-det' });
    const byT = Object.fromEntries(rows.map((x) => [x.tytul, x]));
    assertEqual(byT.X.opis, 'Opis X', 'zwykła podstrona — dane dociągnięte');
    assertTrue(/ekran logowania/.test(byT.Y.__detailError || '') && !byT.Y.opis, 'podstrona-logowanie: __detailError z powodem, bez danych');
    cleanup();
  }

  suite('E2E — strażnik strony wyłączony w przepisie: zachowanie jak dawniej');
  {
    const browser = createFakeBrowser({ pages: { [BASE]: PAGES.login }, granted: [ORIGIN] });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const { task } = await runToEnd(IS, { recipe: listRecipe({ id: 'r-off', validation: { pageGuard: false } }), startUrl: BASE, recipeId: 'r-off' });
    assertEqual(task.status, 'done', 'pageGuard: false → status „done” (bez odrzucania)');
    cleanup();
  }

  // ==================================================================
  suite('schemat przepisu v6 — migracja v5 → v6 i import reguł');
  {
    const IS = loadShared(['shared/strings.js', 'shared/storage.js', 'shared/fieldTypes.js', 'shared/computed.js', 'shared/validation.js', 'shared/recipeSchema.js', 'shared/recipeTransfer.js']);
    const RS = IS.RecipeSchema;
    const m = RS.normalize({ schemaVersion: 5, list: { itemSelector: 'li' }, fields: [{ name: 'a', selector: 'b' }] });
    assertEqual(m.schemaVersion, 10, 'v5 → v10 (przez v6, v7, v8, v9)');
    assertDeepEqual([m.validation.pageGuard, m.validation.minRows, m.validation.maxRowDropPct, m.fields[0].validation.required], [true, 1, 50, false], 'v6: domyślne progi i puste reguły pól');
    const run = RS.toRunRecipe({ ...m, fields: [{ name: 'a', selector: 'b', validation: { required: true } }, { name: 'c', selector: 'd' }] });
    assertTrue(run.fields[0].validation.required && !run.fields[1].validation, 'postać uruchomieniowa niesie tylko ustawione reguły');
    const text = JSON.stringify({
      format: 'ionscrape-recipes',
      schemaVersion: 6,
      recipes: [{ hostname: 'a.test', recipe: { name: 'R', list: { itemSelector: 'li' }, fields: [{ name: 'x', selector: '.x', validation: { pattern: 'p'.repeat(999), required: true, evil: 'x' } }], validation: { minRows: 7, hack: 1 } } }],
    });
    const parsed = IS.RecipeTransfer.parseImport(text);
    const rec = parsed.items[0].recipe;
    assertDeepEqual([rec.fields[0].validation.required, rec.fields[0].validation.pattern.length, 'evil' in rec.fields[0].validation, rec.validation.minRows, 'hack' in rec.validation], [true, 200, false, 7, false], 'import: reguły znormalizowane, nieznane klucze odrzucone');
  }

  // ==================================================================
  suite('panel — reguły walidacji pola, progi przebiegu, podgląd z wyróżnieniem i filtrem');
  {
    const { bootPopup } = require('./popup.test');
    const ctx = await bootPopup({
      onTabMessage: (msg) => {
        if (msg.type === 'ionscrape/preview-request') return { rows: [{ pole1: 'Alfa', pole2: '10' }, { pole1: '', pole2: '20' }, { pole1: 'Gamma', pole2: 'x' }] };
        return { ok: true };
      },
    });
    const { P, window } = ctx;
    P.applyContainerResult({ itemSelector: 'li.p', itemSelectorXPath: '//li', matchCount: 3, snippetHtml: '' });
    P.applyFieldResult({ selector: 'span.t', selectorXPath: './/span', snippetHtml: '' });
    P.applyFieldResult({ selector: 'b.c', selectorXPath: './/b', snippetHtml: '' });
    const lis = P.els.fieldsList.querySelectorAll('.ion-field-row[data-field-id]');
    const v0 = lis[0].querySelector('.field-validation-details');
    assertTrue(!!v0, 'każde pole ma sekcję „✅ Walidacja”');
    assertTrue(/brak reguł/.test(v0.querySelector('summary').textContent), 'podsumowanie: brak reguł');
    const req = v0.querySelector('[data-val="required"]');
    req.checked = true;
    fire(window, req, 'change');
    assertEqual(P.state.recipe.fields[0].validation.required, true, '„wymagane” zapisane w polu przepisu');
    assertTrue(/Walidacja: 1 reguła/.test(v0.querySelector('summary').textContent), 'podsumowanie liczy reguły');
    const pat = lis[1].querySelector('[data-val="pattern"]');
    pat.value = '(a+)+';
    fire(window, pat, 'input');
    assertTrue(/zagnieżdżonym/.test(lis[1].querySelector('.field-validation-pattern-error').textContent), 'ryzykowny wzorzec → ostrzeżenie w UI');
    pat.value = '^\\d+$';
    fire(window, pat, 'input');
    assertEqual(lis[1].querySelector('.field-validation-pattern-error').textContent, '', 'poprawny wzorzec bez ostrzeżenia');
    const slot = P.qs('#validation-recipe-slot');
    const minRows = slot.querySelector('[data-rv="minRows"]');
    minRows.value = '5';
    fire(window, minRows, 'input');
    const mark = slot.querySelector('[data-rv="markColumn"]');
    mark.checked = true;
    fire(window, mark, 'change');
    assertDeepEqual([P.state.recipe.validation.minRows, P.state.recipe.validation.markColumn], [5, true], 'progi przebiegu zapisane w przepisie');
    const run = P.buildRecipeForRun();
    assertTrue(run.fields[0].validation.required && run.validation.minRows === 5, 'przepis do uruchomienia (w tle) niesie reguły i progi');
    assertEqual(P.cloneRecipeForSave().schemaVersion, 10, 'zapis przepisu w aktualnym schemacie (v10)');
    await sleep(450);
    const wrap = P.els.previewWrap;
    assertEqual(wrap.querySelectorAll('tr.ion-row-invalid').length, 2, 'podgląd: 2 wiersze łamiące reguły wyróżnione');
    assertTrue(/wiersze z błędami: 2 z 3/.test(wrap.textContent), `podsumowanie „co by się nie zgadzało” („${(wrap.querySelector('.ion-validation-bad') || {}).textContent}”)`);
    assertTrue(!!wrap.querySelector('tr.ion-row-invalid td.ion-cell-error'), 'komórka z naruszeniem wyróżniona');
    const filter = wrap.querySelector('#validation-only-invalid');
    filter.checked = true;
    fire(window, filter, 'change');
    assertEqual(P.els.previewWrap.querySelectorAll('tbody tr').length, 2, 'filtr „tylko wiersze z błędami”');
    assertTrue(!/__walidacja/.test(P.els.previewWrap.querySelector('thead').textContent), 'podgląd nie dopisuje kolumn do danych');
    ctx.cleanup();
  }

  suite('Ustawienia — alerty danych (odrzucanie, badge), migawki (pobranie, usunięcie), walidacja w historii');
  {
    const { bootOptions } = require('./options.test');
    const now = Date.now();
    const ctx = await bootOptions({
      ionscrape_alerts: [
        { id: 'a1', code: 'page-rejected', severity: 'error', message: 'Odrzucono stron: 1 — ekran logowania', recipeId: 'r1', recipeName: 'Listing', lastAt: now, count: 2, isNew: true, dismissed: false },
        { id: 'a2', code: 'rows-drop', severity: 'warn', message: 'Liczba wierszy spadła o 60%', recipeId: 'r1', recipeName: 'Listing', lastAt: now, count: 1, dismissed: false },
      ],
      ionscrape_snapshots_index: [{ id: 's1', at: now, url: 'https://sklep.test/lista', reason: 'ekran logowania: pole hasła', recipeName: 'Listing', bytes: 2048, truncated: false }],
      ionscrape_snapshot_s1: '<html><body>migawka</body></html>',
      ionscrape_settings: { diagnostics: { snapshots: true } },
      ionscrape_history_index: [
        {
          schemaVersion: 2,
          id: 'h1',
          recipeName: 'Listing',
          status: 'rejected',
          finishedAt: now,
          url: 'https://sklep.test/lista',
          rowCount: 0,
          storedRowCount: 0,
          source: 'schedule',
          validation: { verdict: 'rejected', invalidRows: 0, totalRows: 0, alerts: [{ code: 'page-rejected', severity: 'error', message: 'Odrzucono stron: 1 — ekran logowania' }], pages: { rejected: 1 } },
          snapshotIds: ['s1'],
        },
        { schemaVersion: 1, id: 'h0', recipeName: 'Stary', status: 'done', finishedAt: now - 1000, url: 'https://sklep.test/x', rowCount: 1, storedRowCount: 0, source: 'manual' },
      ],
    });
    const badge = [];
    ctx.window.chrome.action = { setBadgeText: async ({ text }) => badge.push(text), setBadgeBackgroundColor: async () => {}, setTitle: async () => {} };
    await sleep(80);
    const { doc } = ctx;
    const rows = doc.querySelectorAll('#alerts-list .ion-alert-row');
    assertEqual(rows.length, 2, 'lista aktywnych alertów');
    assertTrue(/×2/.test(rows[0].textContent) && /nowe/.test(rows[0].textContent), 'licznik powtórzeń i znacznik „nowe”');
    assertTrue(/notifications/.test(doc.getElementById('alerts-card').textContent), 'UI wyjaśnia brak powiadomień systemowych (bez uprawnienia notifications)');
    rows[0].querySelector('.btn-alert-dismiss').click();
    await sleep(60);
    assertEqual(doc.querySelectorAll('#alerts-list .ion-alert-row').length, 1, 'odrzucony alert znika z listy');
    assertTrue(ctx.sentToRuntime.some((m) => m.type === 'ionscrape/alerts-changed'), 'odrzucenie powiadamia service worker (badge)');
    assertEqual(badge[badge.length - 1], '1', 'badge zaktualizowany od razu ze strony ustawień');
    const show = doc.getElementById('alerts-show-dismissed');
    show.checked = true;
    fire(ctx.window, show, 'change');
    await sleep(40);
    assertEqual(doc.querySelectorAll('#alerts-list .ion-alert-dismissed').length, 1, '„pokaż odrzucone”');
    assertTrue(/dane osobowe/.test(doc.getElementById('snapshots-card').textContent), 'ostrzeżenie: migawka może zawierać dane osobowe');
    assertTrue(doc.getElementById('snap-enabled').checked, 'przełącznik migawek odczytany z ustawień');
    const snapRow = doc.querySelector('#snapshots-list .ion-snapshot-row');
    assertTrue(/ekran logowania/.test(snapRow.textContent), 'lista migawek z powodem');
    snapRow.querySelector('.btn-snap-download').click();
    await sleep(30);
    assertTrue(ctx.downloads.some((d) => /ionscrape-migawka-listing-.*\.html$/.test(d.filename)), 'pobranie migawki jako .html (lokalnie, chrome.downloads)');
    snapRow.querySelector('.btn-snap-delete').click();
    await sleep(40);
    assertTrue(!('ionscrape_snapshot_s1' in ctx.local.data) && !doc.querySelector('#snapshots-list .ion-snapshot-row'), 'usunięcie migawki ze storage i z listy');
    doc.getElementById('snap-enabled').checked = false;
    doc.getElementById('btn-snap-save').click();
    await sleep(40);
    assertEqual(ctx.local.data.ionscrape_settings.diagnostics.snapshots, false, 'wyłączenie migawek zapisane');
    const hv = doc.querySelector('[data-run-id="h1"] .ion-history-validation');
    assertTrue(hv && /odrzucony/.test(hv.textContent) && /migawki: 1/.test(hv.textContent), 'historia: wynik walidacji przebiegu i liczba migawek');
    assertTrue(!doc.querySelector('[data-run-id="h0"] .ion-history-validation'), 'stary rekord historii (v1) bez walidacji — bez błędu');
    ctx.cleanup();
  }
};
