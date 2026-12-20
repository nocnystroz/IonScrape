/*
 * Automatyzacja kliknięć (v0.1.42) — testy na PRAWDZIWYCH plikach wtyczki:
 *  - model kroków i walidacja/limity (shared/automation.js): typy, głębokość,
 *    cykl/rekurencja, limit kroków, klawisze, adresy, pola wrażliwe, podpis,
 *  - interpreter (kursor): kolejność kroków, pętle, warunki, limity,
 *  - schemat przepisu v8 → v9, toRunRecipe, import/eksport (import NIE włącza
 *    automatyzacji, zeruje potwierdzenie i wartości wrażliwe, prototyp),
 *  - wykonanie każdego typu kroku w jsdom (content/automation.js): klik,
 *    wpisanie przez natywny setter (pole sterowane jak w React), contenteditable,
 *    select, check/uncheck, klawisze, przewijanie, hover, czekanie, warunki,
 *    widoczność, zasłonięcie, disabled/readonly/aria-disabled, shadow DOM,
 *    CAPTCHA (strażnik strony), pole hasła (odmowa), idempotencja,
 *  - nagrywanie: stabilne selektory, brak zapisu wartości haseł, nie blokuje
 *    zdarzeń strony, ignoruje zdarzenia syntetyczne,
 *  - generator Playwright JS/Python dla kroków: składnia, wykonanie na atrapie,
 *    test wstrzyknięcia kodu przez selektor/tekst/wartość kroku,
 *  - regresja manifestu i braku eval/new Function.
 *
 * vm/new Function/child_process/window.eval są tu dozwolone — to kod TESTU.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { execFileSync, spawnSync } = require('child_process');
const { JSDOM } = require('jsdom');
const { suite, assertEqual, assertDeepEqual, assertTrue, check } = require('./helpers');

const ROOT = path.join(__dirname, '..');

const PURE = [
  'shared/strings.js', 'shared/storage.js', 'shared/urlPattern.js', 'shared/urlList.js', 'shared/schedule.js', 'shared/fieldTypes.js', 'shared/computed.js',
  'shared/imageDownload.js', 'shared/validation.js', 'shared/structuredData.js', 'shared/endpointSource.js', 'shared/webhook.js',
  'shared/automation.js', 'shared/recipeSchema.js', 'shared/recipeTransfer.js', 'shared/codegen/jsRuntime.js', 'shared/codegen/pyRuntime.js',
  'shared/codegen/codegen.js', 'shared/codegen/automation.js', 'shared/codegen/playwright.js', 'shared/codegen/http.js',
];

function loadPure(files = PURE) {
  const win = {};
  for (const f of files) new Function('window', 'self', fs.readFileSync(path.join(ROOT, f), 'utf8'))(win, win);
  return win.IonScrape;
}

const CONTENT = ['shared/messaging.js', 'shared/strings.js', 'shared/storage.js', 'content/selectorEngine.js', 'content/overlay.js', 'content/pageGuard.js', 'shared/automation.js', 'content/automation.js'];

// Strona w jsdom z content scriptami wykonanymi w JEJ kontekście (jak w Chrome).
function loadPage(html, { url = 'https://sklep.test/strona' } = {}) {
  const dom = new JSDOM(html, { url, runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  w.console.log = () => {};
  if (!w.CSS || !w.CSS.escape) w.CSS = { escape: (x) => String(x).replace(/([^\w-])/g, '\\$1') };
  const sent = [];
  w.chrome = {
    runtime: {
      lastError: null,
      sendMessage: (m, cb) => {
        sent.push(JSON.parse(JSON.stringify(m)));
        if (cb) cb();
      },
      getManifest: () => ({ version: 'test' }),
      onMessage: { addListener() {} },
    },
  };
  for (const f of CONTENT) w.eval(fs.readFileSync(path.join(ROOT, f), 'utf8'));
  return { w, d: w.document, IS: w.IonScrape, AC: w.IonScrape.AutoContent, sent };
}

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ionscrape-auto-'));
function tmpFile(name, text) {
  const p = path.join(TMP, name);
  fs.writeFileSync(p, text);
  return p;
}
const PY = (() => {
  const r = spawnSync('python3', ['-c', 'import sys; print(sys.version_info[0])'], { encoding: 'utf8' });
  return r.status === 0 && r.stdout.trim() === '3' ? 'python3' : null;
})();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Symulacja interpretera: warunki z funkcji cond(step, phase), zwraca kolejność wykonanych kroków.
function simulate(A, program, cond, { maxRounds = 2000, ms = 0 } = {}) {
  const cur = A.createCursor();
  const order = [];
  const events = [];
  for (let i = 0; i < maxRounds; i++) {
    const a = A.nextAction(program, cur);
    if (a.kind === 'end') return { order, events, cur, end: true };
    if (a.kind === 'fatal') return { order, events, cur, fatal: a.message };
    if (a.kind === 'limit') {
      events.push(`limit:${a.step.id}`);
      continue;
    }
    if (a.kind === 'cond') {
      A.applyCond(program, cur, a, cond(a.step, a.phase), ms);
      continue;
    }
    order.push(a.step.id);
    A.afterExec(cur, a.step, { status: 'ok', ms });
  }
  return { order, events, cur, runaway: true };
}

module.exports = async function run() {
  const IS = loadPure();
  const A = IS.Automation;
  const RS = IS.RecipeSchema;
  const RT = IS.RecipeTransfer;
  const CG = IS.Codegen;

  // ------------------------------------------------------------------
  suite('automatyzacja — model kroków, walidacja i limity');
  {
    const c = A.normalizeConfig({ enabled: true, steps: [{ type: 'click', selector: '#a' }] });
    assertTrue(c.enabled && c.steps.length === 1 && /^s-/.test(c.steps[0].id), 'krok dostaje id, konfiguracja włączona');
    assertDeepEqual([c.runBefore, c.onError, c.onCaptcha, c.stepDelayMs, c.confirmFirstRun], ['extract', 'stop', 'stop', 500, true], 'wartości domyślne: przed zbieraniem, stop, stop, 500 ms, potwierdzenie');
    assertEqual(A.normalizeConfig({ stepDelayMs: 0 }).stepDelayMs, 200, 'odstęp między krokami min. 200 ms (bez „turbo”)');
    assertEqual(A.normalizeConfig({ steps: [{ type: 'loop', maxIterations: 99999, steps: [{ type: 'click', selector: 'a' }] }] }).steps[0].maxIterations, 500, 'limit iteracji pętli przycięty do 500');
    assertEqual(A.normalizeConfig({ maxTotalMs: 1e9 }).maxTotalMs, 30 * 60000, 'maks. czas przebiegu ≤ 30 min');
    assertTrue(!('jitter' in c) && !/random/i.test(JSON.stringify(c)), 'brak losowego jittera w konfiguracji');

    const bad = A.validate({ enabled: true, steps: [{ type: 'eval', code: 'alert(1)' }, { type: 'goto', target: 'x' }, { type: 'click', selector: '#ok' }] });
    assertTrue(!bad.ok && bad.errors.filter((e) => /Nieznany typ kroku/.test(e)).length === 2, 'nieznany typ kroku (eval/goto) = błąd walidacji');
    assertEqual(bad.config.steps.length, 1, 'nieznane typy odrzucone przy normalizacji');

    const deep = { type: 'loop', mode: 'count', count: 1, steps: [{ type: 'loop', mode: 'count', count: 1, steps: [{ type: 'loop', mode: 'count', count: 1, steps: [{ type: 'loop', mode: 'count', count: 1, steps: [{ type: 'click', selector: 'a' }] }] }] }] };
    const dv = A.validate({ enabled: true, steps: [deep] });
    assertTrue(!dv.ok && dv.errors.some((e) => /głębokość/.test(e)), 'zagnieżdżenie > 3 = błąd (maks. głębokość)');
    assertTrue(A.maxDepthOf(dv.config.steps) <= 3, 'po normalizacji głębokość ≤ 3');

    const cyc = { type: 'loop', mode: 'count', count: 2 };
    cyc.steps = [cyc];
    const cv = A.validate({ enabled: true, steps: [cyc] });
    assertTrue(!cv.ok && cv.errors.some((e) => /cykl|rekurencja/i.test(e)), 'krok zawierający sam siebie (rekurencja) — wykryty, bez zawieszenia');

    const many = Array.from({ length: 250 }, (_, i) => ({ type: 'click', selector: `#b${i}` }));
    const mv = A.validate({ enabled: true, steps: many });
    assertTrue(mv.config.steps.length === 200 && mv.errors.some((e) => /limit 200 kroków/.test(e)), 'limit 200 kroków (nadmiar odrzucony z błędem)');

    const kv = A.validate({ enabled: true, steps: [{ type: 'press', key: 'F12' }, { type: 'press', key: 'Enter' }] });
    assertTrue(!kv.ok && kv.errors.some((e) => /niedozwolony klawisz „F12”/.test(e)) && kv.config.steps[1].key === 'Enter', 'klawisze z białej listy (F12 odrzucony, Enter ok)');
    const lv = A.validate({ enabled: true, steps: [{ type: 'loop', mode: 'whileExists', steps: [{ type: 'click', selector: 'a' }] }, { type: 'loop', mode: 'count', count: 2, steps: [] }] });
    assertTrue(lv.errors.some((e) => /wymaga selektora/.test(e)) && lv.errors.some((e) => /pusta pętla/.test(e)), 'pętla „dopóki” bez selektora i pusta pętla = błędy');
    assertTrue(A.validate({ enabled: true, steps: [{ type: 'click' }] }).errors.some((e) => /brak selektora/.test(e)), 'klik bez selektora = błąd');

    for (const u of ['javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', ' JavaScript:alert(1)', 'chrome://settings']) {
      assertTrue(!A.validate({ enabled: true, steps: [{ type: 'navigate', url: u }] }).ok, `nawigacja „${u.trim()}” odrzucona (tylko http/https)`);
    }
    assertDeepEqual(A.resolveNavigateUrl('/szukaj?q={wartosc}', 'https://sklep.test/a/b', A.templateVars({ value: 'kubek & talerz' })), { ok: true, url: 'https://sklep.test/szukaj?q=kubek%20%26%20talerz' }, 'adres względny + szablon (wartość zakodowana)');
    assertTrue(!A.resolveNavigateUrl('https://user:pass@sklep.test/', 'https://sklep.test/').ok, 'adres z loginem/hasłem odrzucony');
    assertEqual(A.renderTemplate('{data}|{wiersz}|{fraza}|{nieznana}', A.templateVars({ iteration: 3, value: 'kot', name: 'fraza', now: Date.UTC(2026, 0, 5, 12) })), '2026-01-05|3|kot|{nieznana}', 'szablon: {data}, {wiersz}, zmienna listy; nieznane zostają literalnie');
    assertEqual(A.templateVars({ value: 'x'.repeat(900) + '\n\u0000' }).wartosc.length, 500, 'wartość z listy wejściowej przycięta do 500 znaków (bez znaków sterujących)');

    const sens = A.normalizeConfig({ steps: [
      { type: 'type', selector: 'input[type="password"]', value: 'Sekret123!' },
      { type: 'type', selector: '#login-pass', value: 'abc' },
      { type: 'type', selector: '#q', value: 'kubek', sensitive: true },
      { type: 'type', selector: '#cc', value: '4111', field: { autocomplete: 'cc-number' } },
      { type: 'type', selector: '#q', value: 'kubek' },
    ] }).steps;
    assertDeepEqual(sens.map((s) => [s.sensitive, s.value, s.manual]), [[true, '', true], [true, '', true], [true, '', true], [true, '', true], [false, 'kubek', false]], 'krok „wpisz” do pola wrażliwego: wartość ZEROWANA, znacznik „wprowadź ręcznie”');
    assertTrue(!JSON.stringify(sens).includes('Sekret123!'), 'hasło nie zostaje w konfiguracji');
    assertTrue(A.isSensitiveDescriptor({ inputType: 'password' }) && A.isSensitiveDescriptor({ name: 'cvv' }) && A.isSensitiveDescriptor({ id: 'pesel' }) && A.isSensitiveDescriptor({ autocomplete: 'cc-exp' }) && !A.isSensitiveDescriptor({ name: 'q', inputType: 'search' }), 'wykrywanie pól wrażliwych (password, cvv, PESEL, cc-*)');

    const s1 = A.signature(c);
    assertTrue(/^[0-9a-f]{8}$/.test(s1) && s1 === A.signature(JSON.parse(JSON.stringify(c))), 'podpis kroków deterministyczny');
    const c2 = JSON.parse(JSON.stringify(c));
    c2.steps[0].selector = '#inny';
    assertTrue(A.signature(c2) !== s1, 'zmiana kroku zmienia podpis');
    A.confirm(c);
    assertTrue(A.isConfirmed(c) && !A.isConfirmed({ ...c, steps: c2.steps }), 'potwierdzenie ważne tylko dla potwierdzonych kroków');
  }

  // ------------------------------------------------------------------
  suite('automatyzacja — interpreter (kursor): kolejność, pętle, warunki, limity');
  {
    const prog = A.normalizeConfig({ enabled: true, steps: [
      { id: 'a', type: 'click', selector: '#a' },
      { id: 'L', type: 'loop', mode: 'count', count: 3, steps: [
        { id: 'b', type: 'click', selector: '#b' },
        { id: 'I', type: 'if', cond: 'exists', selector: '#c', steps: [{ id: 'c', type: 'click', selector: '#c' }], elseSteps: [{ id: 'd', type: 'click', selector: '#d' }] },
      ] },
      { id: 'k', type: 'comment', description: 'notatka' },
      { id: 'x', type: 'click', selector: '#x', enabled: false },
      { id: 'e', type: 'click', selector: '#e' },
    ] });
    let n = 0;
    const r = simulate(A, prog, () => n++ % 2 === 0);
    assertEqual(r.order.join(','), 'a,b,c,b,d,b,c,e', 'pętla 3×, warunek if/else, komentarz i krok wyłączony pominięte');
    assertTrue(r.end && r.cur.counts.ok === 8, 'koniec sekwencji, liczniki kroków');

    const wl = A.normalizeConfig({ enabled: true, steps: [{ id: 'W', type: 'loop', mode: 'whileExists', selector: '.more', maxIterations: 5, steps: [{ id: 'm', type: 'click', selector: '.more' }] }, { id: 'z', type: 'click', selector: '#z' }] });
    const rw = simulate(A, wl, () => true);
    assertTrue(rw.end && !rw.runaway, 'pętla „dopóki element istnieje” z zawsze prawdziwym warunkiem KOŃCZY się');
    assertEqual(rw.order.filter((x) => x === 'm').length, 5, 'limit iteracji (5) respektowany');
    assertDeepEqual(rw.events, ['limit:W'], 'przerwanie limitem zgłoszone jako ostrzeżenie (limit)');
    assertEqual(rw.order[rw.order.length - 1], 'z', 'po pętli sekwencja idzie dalej');

    const tl = A.normalizeConfig({ enabled: true, steps: [{ id: 'W', type: 'loop', mode: 'whileExists', selector: '.more', maxIterations: 500, maxMs: 5000, steps: [{ id: 'm', type: 'click', selector: '.more' }] }] });
    const rt = simulate(A, tl, () => true, { ms: 1000 });
    assertTrue(rt.order.length <= 7 && rt.events.includes('limit:W'), 'maks. czas pętli (5 s) przerywa pętlę');
    const tot = A.normalizeConfig({ enabled: true, maxTotalMs: 10000, steps: [{ id: 'W', type: 'loop', mode: 'count', count: 500, maxIterations: 500, steps: [{ id: 'm', type: 'click', selector: 'a' }] }] });
    const rtot = simulate(A, tot, () => true, { ms: 3000 });
    assertTrue(!!rtot.fatal && /maks\. czas automatyzacji/.test(rtot.fatal) && rtot.order.length <= 5, 'maks. czas całej automatyzacji = zatrzymanie (fatal)');
    const cur = A.createCursor();
    A.addTime(cur, 100);
    assertEqual(cur.activeMs, 100, 'czas liczony jako aktywny (nie zegar ścienny — pauza nie zjada limitu)');
    const inp = A.createCursor();
    assertTrue(A.nextInput(inp, 3) && inp.inputIndex === 1 && A.nextInput(inp, 3) && !A.nextInput(inp, 3) && inp.done, 'lista wartości: kolejne iteracje sekwencji, potem koniec');
  }

  // ------------------------------------------------------------------
  suite('automatyzacja — schemat przepisu v8 → v9, toRunRecipe, isRunnable');
  {
    assertEqual(RS.SCHEMA_VERSION, 10, 'schemat przepisu v10 (v9: automatyzacja, v10: warstwa nad stroną)');
    const v8 = RS.normalize({ schemaVersion: 8, name: 'stary', list: { itemSelector: 'li' }, fields: [{ name: 'a', selector: 'b' }], webhook: { enabled: false } });
    assertDeepEqual([v8.schemaVersion, v8.automation.enabled, v8.automation.steps.length], [10, false, 0], 'v8 → v10: automatyzacja dodana jako WYŁĄCZONA i pusta');
    assertTrue(!!RS.MIGRATIONS[8], 'jawny krok migracji 8 → 9');
    const edit = RS.normalize({ list: { itemSelector: 'li' }, fields: [{ name: 'a', selector: 'b' }], automation: { enabled: true, steps: [{ type: 'click', selector: '#x' }, { type: 'click', selector: '#off', enabled: false }] } });
    let run = RS.toRunRecipe(edit);
    assertDeepEqual([run.automation.enabled, run.automation.steps.length, run.automation.confirmed], [true, 1, false], 'toRunRecipe: tylko kroki włączone, stan potwierdzenia = false');
    A.confirm(edit.automation);
    run = RS.toRunRecipe(edit);
    assertTrue(run.automation.confirmed && run.automation.signature === A.signature(edit.automation), 'po potwierdzeniu toRunRecipe niesie confirmed + podpis');
    const only = RS.normalize({ automation: { enabled: true, runBefore: 'only', steps: [{ type: 'click', selector: '#x' }] } });
    assertTrue(RS.isRunnable(only) && !RS.isExtractable(only), 'przepis „tylko automatyzacja” jest uruchamialny bez listy i pól');
    assertTrue(!RS.isRunnable(RS.normalize({ automation: { enabled: false, runBefore: 'only', steps: [{ type: 'click', selector: '#x' }] } })), 'wyłączona automatyzacja bez listy — nieuruchamialny');
    const imp = RS.normalize({ importedAt: Date.now(), automation: { enabled: true, confirmedSignature: 'abcdef12', steps: [{ type: 'click', selector: '#x' }] } });
    assertDeepEqual([imp.automation.enabled, imp.automation.confirmedSignature], [false, null], 'przepis z importu (importedAt) bez przeglądu — automatyzacja wyłączona przez normalize()');
  }

  // ------------------------------------------------------------------
  suite('automatyzacja — import/eksport przepisów: import NIE włącza automatyzacji');
  {
    const steps = [
      { id: 'k1', type: 'click', selector: '#zgoda', text: 'Akceptuję' },
      { id: 'k2', type: 'type', selector: 'input[name="password"]', value: 'Sekret123!' },
      { id: 'k3', type: 'type', selector: '#q', value: 'kubek' },
      { id: 'k4', type: 'evil', payload: 'x' },
      { id: 'k5', type: 'navigate', url: 'javascript:alert(1)' },
      { id: 'k6', type: 'loop', mode: 'count', count: 2, steps: [{ type: 'click', selector: '.more' }] },
    ];
    const file = JSON.stringify({
      format: 'ionscrape-recipes',
      schemaVersion: 9,
      recipes: [{ hostname: 'sklep.test', recipe: { schemaVersion: 9, name: 'Złośliwy', list: { itemSelector: 'li' }, fields: [{ name: 'a', selector: 'b' }], schedule: { enabled: true, every: 1, unit: 'hours' }, automation: { enabled: true, confirmedSignature: 'deadbeef', reviewedAt: Date.now() + 1e9, confirmFirstRun: false, stepByStep: false, steps } } }],
    }).replace('"k6"', '"k6","__proto__":{"polluted":true}');
    const parsed = RT.parseImport(file);
    const r = parsed.items[0].recipe;
    assertTrue(parsed.ok && r.automation.steps.length > 0, 'kroki przeniesione z pliku');
    assertDeepEqual([r.automation.enabled, r.automation.confirmedSignature, r.automation.reviewedAt, r.automation.confirmFirstRun], [false, null, null, true], 'import: automatyzacja WYŁĄCZONA, bez potwierdzenia i przeglądu, potwierdzenie wymagane');
    assertTrue(!r.schedule.enabled, 'import: harmonogram wyłączony (jak dotąd)');
    assertTrue(!RS.toRunRecipe(r).automation.confirmed && !RS.toRunRecipe(r).automation.enabled, 'zaimportowany przepis nie uruchomi automatyzacji (toRunRecipe)');
    assertTrue(!JSON.stringify(r).includes('Sekret123!'), 'wartość pola hasła z pliku wyzerowana');
    assertTrue(!r.automation.steps.some((s) => s.type === 'evil'), 'nieznany typ kroku z pliku odrzucony');
    assertTrue(({}).polluted === undefined && !Object.prototype.polluted, 'brak zanieczyszczenia prototypu (__proto__ w kroku)');
    const nav = r.automation.steps.find((s) => s.type === 'navigate');
    assertTrue(!A.validate({ ...r.automation, enabled: true }).ok && /javascript/.test(nav.url), 'krok javascript: zostaje jako DANE, ale walidacja blokuje uruchomienie');
    const rawSecret = JSON.parse(JSON.stringify(r));
    rawSecret.automation.confirmedSignature = A.signature(rawSecret.automation);
    rawSecret.automation.reviewedAt = Date.now();
    rawSecret.automation.steps[1].value = 'wyciek';
    rawSecret.automation.steps[1].sensitive = true;
    const out = RT.buildExport([{ hostname: 'sklep.test', recipe: rawSecret }]);
    const outText = JSON.stringify(out);
    assertTrue(!/confirmedSignature|reviewedAt/.test(outText) && !outText.includes('wyciek'), 'eksport: bez stanu potwierdzenia i bez wartości pól wrażliwych');
    const round = RT.parseImport(outText).items[0].recipe;
    assertTrue(round.automation.steps.length === rawSecret.automation.steps.length && !round.automation.enabled, 'eksport → import: kroki zachowane, automatyzacja znów wyłączona');
  }

  // ------------------------------------------------------------------
  suite('automatyzacja — wykonanie kroków w stronie (content/automation.js, jsdom)');
  {
    const html = `
      <form id="f"><input id="q" name="q" type="search"><button id="go" type="submit">Szukaj</button></form>
      <button id="more" data-testid="pokaz-wiecej">Pokaż więcej</button>
      <button id="off" disabled>Nieaktywny</button>
      <div role="button" id="aria" aria-disabled="true">Aria</div>
      <button id="ukryty" style="display:none">Ukryty</button>
      <input id="ro" readonly value="x">
      <div id="ed" contenteditable="true"></div>
      <select id="sel"><option value="">--</option><option value="pl">Polska</option><option value="de">Niemcy</option></select>
      <input id="cb" type="checkbox"><input id="r1" type="radio" name="r" checked>
      <input id="pw" type="password" name="haslo"><input id="pwlike" type="text" name="user_password">
      <select id="ccexp" autocomplete="cc-exp"><option value="01">01</option></select>
      <div id="late" style="display:none">Później</div>
      <x-host id="host"></x-host>
      <ul id="lista"><li>A</li></ul>`;
    const { w, d, AC } = loadPage(html);
    const host = d.getElementById('host').attachShadow({ mode: 'open' });
    host.innerHTML = '<button class="in">W cieniu</button>';
    let clicks = 0;
    let shadowClicks = 0;
    let submits = 0;
    let hovered = 0;
    let escapes = 0;
    d.getElementById('more').addEventListener('click', () => {
      clicks++;
      d.getElementById('lista').insertAdjacentHTML('beforeend', '<li>B</li>');
    });
    host.querySelector('button').addEventListener('click', () => shadowClicks++);
    d.getElementById('f').addEventListener('submit', (e) => {
      e.preventDefault();
      submits++;
    });
    d.getElementById('more').addEventListener('mouseover', () => hovered++);
    d.addEventListener('keydown', (e) => e.key === 'Escape' && escapes++);
    const run = (step) => AC.runStep({ timeoutMs: 300, ...step }, { vars: { wartosc: 'kubek', data: '2026-01-01', wiersz: '1' } });

    let r = await run({ type: 'click', selector: '[data-testid="pokaz-wiecej"]' });
    assertTrue(r.status === 'ok' && clicks === 1 && d.querySelectorAll('#lista li').length === 2, 'klik: element.click() + zdarzenia pointer/mouse, strona reaguje');
    r = await run({ type: 'click', selector: '#nie-ma', text: 'Pokaż więcej' });
    assertTrue(r.status === 'ok' && clicks === 2 && r.how === 'text', 'klik: rezerwa po tekście-etykiecie, gdy selektor nie pasuje');
    r = await run({ type: 'click', selector: 'x-host >>> button.in' });
    assertTrue(r.status === 'ok' && shadowClicks === 1, 'klik w shadow DOM (selektor „host >>> element”)');

    // Pole sterowane jak w React: tracker wartości w setterze INSTANCJI.
    const q = d.getElementById('q');
    const desc = Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value');
    let tracked = '';
    let reactValue = null;
    Object.defineProperty(q, 'value', { configurable: true, get() { return desc.get.call(this); }, set(v) { tracked = v; desc.set.call(this, v); } });
    q.addEventListener('input', () => {
      if (q.value !== tracked) {
        reactValue = q.value;
        tracked = q.value;
      }
    });
    q.value = 'naiwnie';
    q.dispatchEvent(new w.Event('input', { bubbles: true }));
    assertEqual(reactValue, null, '(kontrola) zwykłe el.value = … NIE wyzwala onChange w polu typu React');
    let changes = 0;
    q.addEventListener('change', () => changes++);
    r = await run({ type: 'type', selector: '#q', value: 'fraza: {wartosc}' });
    assertTrue(r.status === 'ok' && reactValue === 'fraza: kubek' && q.value === 'fraza: kubek' && changes === 1, 'wpisanie: natywny setter + input/change (bubbles) — React widzi zmianę; szablon {wartosc}');
    r = await run({ type: 'press', selector: '#q', key: 'Enter' });
    assertTrue(r.status === 'ok' && submits === 1, 'Enter w polu formularza = wysłanie formularza (jak przeglądarka)');
    r = await run({ type: 'press', key: 'Escape' });
    assertTrue(r.status === 'ok' && escapes === 1, 'klawisz Escape (bez elementu — aktywny element)');
    r = await run({ type: 'press', key: 'F12' });
    assertTrue(r.status === 'error' && r.code === 'badKey', 'klawisz spoza białej listy odrzucony także w stronie');
    r = await run({ type: 'type', selector: '#ed', value: 'notatka' });
    assertTrue(r.status === 'ok' && d.getElementById('ed').textContent === 'notatka', 'wpisanie do contenteditable');
    r = await run({ type: 'select', selector: '#sel', by: 'label', value: 'Niemcy' });
    assertTrue(r.status === 'ok' && d.getElementById('sel').value === 'de', 'wybór z listy po etykiecie');
    r = await run({ type: 'select', selector: '#sel', by: 'value', value: 'pl' });
    assertTrue(r.status === 'ok' && d.getElementById('sel').value === 'pl', 'wybór z listy po wartości');
    r = await run({ type: 'select', selector: '#sel', by: 'value', value: 'xx' });
    assertTrue(r.status === 'error' && r.code === 'noOption', 'brak opcji = jasny błąd');
    r = await run({ type: 'check', selector: '#cb' });
    assertTrue(r.status === 'ok' && d.getElementById('cb').checked, 'zaznacz checkbox');
    r = await run({ type: 'check', selector: '#cb' });
    assertTrue(r.status === 'ok' && /już zaznaczone/.test(r.note), 'ponowne „zaznacz” — bez przełączania z powrotem');
    r = await run({ type: 'uncheck', selector: '#cb' });
    assertTrue(r.status === 'ok' && !d.getElementById('cb').checked, 'odznacz checkbox');
    r = await run({ type: 'uncheck', selector: '#r1' });
    assertTrue(r.status === 'error' && r.code === 'radioUncheck', 'radio nie da się odznaczyć — komunikat');
    r = await run({ type: 'hover', selector: '#more' });
    assertTrue(r.status === 'ok' && hovered === 1, 'najechanie (mouseover)');
    const scrolls = [];
    w.scrollBy = (x, y) => scrolls.push(['by', y]);
    w.scrollTo = (x, y) => scrolls.push(['to', y]);
    r = await run({ type: 'scroll', mode: 'by', px: 400 });
    const r2 = await run({ type: 'scroll', mode: 'end' });
    const r3 = await run({ type: 'scroll', mode: 'element', selector: '#lista' });
    assertTrue(r.status === 'ok' && r2.status === 'ok' && r3.status === 'ok' && scrolls[0][0] === 'by' && scrolls[0][1] === 400 && scrolls[1][0] === 'to', 'przewijanie: o N px, do końca, do elementu');

    r = await run({ type: 'click', selector: '#off' });
    assertTrue(r.status === 'error' && r.code === 'disabled' && /nieaktywny/.test(r.message), 'disabled — jasny powód');
    r = await run({ type: 'click', selector: '#aria' });
    assertTrue(r.status === 'error' && r.code === 'disabled', 'aria-disabled="true" — nie klikamy');
    r = await run({ type: 'click', selector: '#ukryty' });
    assertTrue(r.status === 'error' && r.code === 'hidden' && /niewidoczny/.test(r.message), 'element niewidoczny (display:none) — jasny powód');
    r = await run({ type: 'type', selector: '#ro', value: 'y' });
    assertTrue(r.status === 'error' && r.code === 'readonly', 'pole readonly — nie wpisujemy');
    r = await run({ type: 'click', selector: '#nie-istnieje' });
    assertTrue(r.status === 'error' && r.code === 'notFound' && /nie znaleziono elementu/.test(r.message), 'brak elementu — „nie znaleziono elementu” po timeoucie');
    r = await run({ type: 'click', selector: '###' });
    assertTrue(r.status === 'error' && r.code === 'badSelector', 'niepoprawny selektor — błąd, bez wyjątku');

    setTimeout(() => (d.getElementById('late').style.display = ''), 120);
    r = await run({ type: 'wait', mode: 'visible', selector: '#late', timeoutMs: 2000 });
    assertTrue(r.status === 'ok', 'czekaj, aż element będzie widoczny');
    setTimeout(() => (d.getElementById('late').style.display = 'none'), 120);
    r = await run({ type: 'wait', mode: 'hidden', selector: '#late', timeoutMs: 2000 });
    assertTrue(r.status === 'ok', 'czekaj, aż element zniknie');
    setTimeout(() => d.getElementById('lista').insertAdjacentHTML('beforeend', '<li class="nowy">Gotowe!</li>'), 120);
    r = await run({ type: 'wait', mode: 'text', value: 'Gotowe!', timeoutMs: 2000 });
    const r4 = await run({ type: 'wait', mode: 'exists', selector: 'li.nowy' });
    assertTrue(r.status === 'ok' && r4.status === 'ok', 'czekaj na tekst / na istnienie elementu');
    r = await run({ type: 'wait', mode: 'exists', selector: '.nigdy', timeoutMs: 200 });
    assertTrue(r.status === 'error' && r.code === 'timeout', 'czekanie z limitem czasu kończy się błędem timeout');
    const t0 = Date.now();
    r = await run({ type: 'wait', mode: 'time', ms: 150 });
    assertTrue(r.status === 'ok' && Date.now() - t0 >= 140, 'czekaj stały czas');

    assertDeepEqual([AC.evaluate({ type: 'if', cond: 'exists', selector: '#more' }).value, AC.evaluate({ type: 'if', cond: 'notExists', selector: '#more' }).value, AC.evaluate({ type: 'if', cond: 'visible', selector: '#ukryty' }).value, AC.evaluate({ type: 'if', cond: 'containsText', value: 'pokaż WIĘCEJ' }).value, AC.evaluate({ type: 'loop', mode: 'whileExists', selector: '.brak' }).value], [true, false, false, true, false], 'warunki: istnieje / nie istnieje / widoczny / zawiera tekst / pętla „dopóki istnieje”');

    // Zasłonięcie (elementFromPoint) — z prawdziwym layoutem (atrapa geometrii).
    const cover = d.createElement('div');
    cover.id = 'baner';
    d.body.appendChild(cover);
    const more = d.getElementById('more');
    d.documentElement.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 800 });
    more.getBoundingClientRect = () => ({ left: 10, top: 10, width: 100, height: 30 });
    more.getClientRects = () => [more.getBoundingClientRect()];
    more.scrollIntoView = () => {};
    w.innerWidth = 1000;
    w.innerHeight = 800;
    d.elementFromPoint = () => cover;
    const before = clicks;
    r = await run({ type: 'click', selector: '#more', timeoutMs: 200 });
    assertTrue(r.status === 'error' && r.code === 'obscured' && /zasłonięty/.test(r.message) && clicks === before, 'element zasłonięty (np. baner) — nie klikamy, jasny komunikat');
    d.elementFromPoint = () => more;
    r = await run({ type: 'click', selector: '#more' });
    assertTrue(r.status === 'ok' && clicks === before + 1, 'po usunięciu zasłony klik działa');
    more.getBoundingClientRect = () => ({ left: 0, top: 0, width: 0, height: 0 });
    more.getClientRects = () => [];
    r = await run({ type: 'click', selector: '#more', timeoutMs: 150 });
    assertTrue(r.status === 'error' && r.code === 'hidden', 'element bez wymiarów (layout) = niewidoczny');
    delete d.documentElement.getBoundingClientRect;

    // Pola wrażliwe: odmowa wpisania NAWET gdy przepis twierdzi inaczej.
    r = await run({ type: 'type', selector: '#pw', value: 'Sekret123!', sensitive: false });
    assertTrue(r.status === 'needsUser' && r.code === 'sensitive' && d.getElementById('pw').value === '', 'pole password: wtyczka NIE wpisuje (needsUser), pole puste');
    r = await run({ type: 'type', selector: '#pwlike', value: 'x' });
    assertTrue(r.status === 'needsUser' && d.getElementById('pwlike').value === '', 'pole o nazwie *password* — odmowa');
    r = await run({ type: 'select', selector: '#ccexp', value: '01' });
    assertTrue(r.status === 'needsUser', 'lista z autocomplete=cc-exp — odmowa (dane płatnicze)');

    // Idempotencja: ten sam klucz w tym samym dokumencie nie klika drugi raz.
    const c0 = clicks;
    d.elementFromPoint = () => more;
    more.getBoundingClientRect = () => ({ left: 10, top: 10, width: 100, height: 30 });
    more.getClientRects = () => [1];
    d.documentElement.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 800 });
    const k1 = await AC.runStep({ type: 'click', selector: '#more' }, { key: 't:1' });
    const k2 = await AC.runStep({ type: 'click', selector: '#more' }, { key: 't:1' });
    assertTrue(k1.status === 'ok' && k2.repeated && clicks === c0 + 1, 'ponowne doręczenie kroku (ten sam klucz) nie klika podwójnie');
  }

  // ------------------------------------------------------------------
  suite('automatyzacja — CAPTCHA / blokada: krok nie jest wykonywany');
  {
    const { d, AC } = loadPage('<h1>Sklep</h1><div class="g-recaptcha" data-sitekey="x"></div><button id="b">Dalej</button>');
    let clicked = 0;
    d.getElementById('b').addEventListener('click', () => clicked++);
    const r = await AC.runStep({ type: 'click', selector: '#b', timeoutMs: 200 });
    assertTrue(r.status === 'captcha' && /nie obchodzi CAPTCHA/.test(r.message) && clicked === 0, 'strona z CAPTCHA: status „captcha”, brak kliknięcia, jasny komunikat');
    assertEqual(AC.evaluate({ type: 'if', cond: 'exists', selector: '#b' }).status, 'captcha', 'warunek na stronie z CAPTCHA też zatrzymany');
    const cf = loadPage('<title>Just a moment...</title><p>Checking your browser before accessing</p><button id="b">x</button>');
    assertEqual((await cf.AC.runStep({ type: 'click', selector: '#b' })).status, 'captcha', 'wyzwanie Cloudflare — zatrzymanie');
    const consent = loadPage('<div id="onetrust-banner-sdk"><button id="ok">Akceptuję</button></div>');
    assertEqual((await consent.AC.runStep({ type: 'click', selector: '#ok' })).status, 'ok', 'ściana zgody (cookies) NIE zatrzymuje — sekwencja może ją zamknąć');
  }

  // ------------------------------------------------------------------
  suite('automatyzacja — nagrywanie: selektory, brak zapisu haseł, nie blokuje strony');
  {
    const { w, d, AC, sent } = loadPage(`
      <button id="szukaj">Szukaj</button>
      <button id="btn-839201" data-testid="filtr-cena">Cena</button>
      <a href="#x" class="css-1x2y3z">Zakładka</a>
      <input id="q" name="q"><input id="pw" type="password" name="pwd">
      <input id="cvv" name="card_cvv">
      <select id="kraj"><option value="pl">PL</option><option value="de">DE</option></select>
      <input id="zgoda" type="checkbox"><label for="zgoda">Zgoda</label>
      <div id="ionscrape-auto-box">overlay</div>`);
    const recs = () => sent.filter((m) => m.type === w.IonScrape.MSG.AUTO_REC_EVENT);
    AC.startRecording();
    d.getElementById('szukaj').click();
    assertEqual(recs().length, 0, 'zdarzenia syntetyczne (isTrusted=false, np. z odtwarzania) są IGNOROWANE');
    AC._testTrustSynthetic(true);
    let pageSaw = 0;
    let prevented = null;
    d.addEventListener('click', (e) => {
      pageSaw++;
      prevented = e.defaultPrevented;
    });
    d.getElementById('szukaj').click();
    assertTrue(pageSaw === 1 && prevented === false, 'nagrywanie nie blokuje zdarzeń strony (strona dostaje klik, bez preventDefault)');
    d.getElementById('btn-839201').click();
    d.querySelector('a').click();
    let steps = recs().map((m) => m.step);
    assertDeepEqual(steps.map((s) => s.selector), ['#szukaj', '[data-testid="filtr-cena"]', steps[2].selector], 'stabilne selektory: #id, data-testid (id wygenerowane pominięte)');
    assertTrue(d.querySelectorAll(steps[2].selector).length === 1 && steps[2].text === 'Zakładka', 'selektor z silnika jest unikalny; tekst-etykieta jako rezerwa');
    const q = d.getElementById('q');
    for (const v of ['k', 'ku', 'kubek']) {
      q.value = v;
      q.dispatchEvent(new w.Event('input', { bubbles: true }));
    }
    const typeMsgs = recs().filter((m) => m.step.type === 'type');
    assertTrue(typeMsgs.length === 3 && typeMsgs[0].op === 'add' && typeMsgs[2].op === 'replaceLast' && typeMsgs[2].step.value === 'kubek', 'pisanie w polu = JEDEN krok „wpisz” (kolejne znaki aktualizują ostatni)');
    const pw = d.getElementById('pw');
    pw.value = 'Sekret123!';
    pw.dispatchEvent(new w.Event('input', { bubbles: true }));
    pw.dispatchEvent(new w.Event('change', { bubbles: true }));
    const cvv = d.getElementById('cvv');
    cvv.value = '123';
    cvv.dispatchEvent(new w.Event('input', { bubbles: true }));
    const pwSteps = recs().filter((m) => m.step.selector && /pw|cvv/.test(m.step.selector)).map((m) => m.step);
    assertTrue(pwSteps.length >= 2 && pwSteps.every((s) => s.sensitive && s.manual && s.value === ''), 'pole hasła / CVV: krok „wpisz” z PUSTĄ wartością i znacznikiem „wprowadź ręcznie”');
    assertTrue(!JSON.stringify(sent).includes('Sekret123!') && !JSON.stringify(sent).includes('"123"'), 'wartość hasła/CVV NIGDY nie opuszcza strony');
    const kraj = d.getElementById('kraj');
    kraj.value = 'de';
    kraj.dispatchEvent(new w.Event('change', { bubbles: true }));
    d.querySelector('label[for="zgoda"]').click();
    d.getElementById('q').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    d.getElementById('q').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    d.getElementById('ionscrape-auto-box').click();
    steps = recs().map((m) => m.step);
    const tail = steps.slice(-3).map((s) => `${s.type}:${s.value || s.key || ''}`);
    assertDeepEqual(tail, ['select:de', 'check:', 'press:Enter'], 'zmiana listy = „wybierz”, checkbox (także przez label) = „zaznacz”, Enter = klawisz; zwykłe litery i nakładki wtyczki pomijane');
    assertTrue(!!d.getElementById('ionscrape-auto-rec') && /nagrywa/.test(d.getElementById('ionscrape-auto-rec').textContent), 'kolorowy znacznik nagrywania na stronie');
    AC.stopRecording();
    const n = recs().length;
    d.getElementById('szukaj').click();
    assertTrue(recs().length === n && !d.getElementById('ionscrape-auto-rec'), 'po zatrzymaniu nic nie jest nagrywane, znacznik znika');
    // Shadow DOM: selektor przez host.
    const { d: d2, AC: AC2 } = loadPage('<x-host id="h"></x-host>');
    const sr = d2.getElementById('h').attachShadow({ mode: 'open' });
    sr.innerHTML = '<button aria-label="Dodaj do koszyka">+</button>';
    assertEqual(AC2.stableSelector(sr.querySelector('button')), '#h >>> button[aria-label="Dodaj do koszyka"]', 'element w shadow DOM: „host >>> button[aria-label]”');
  }

  // ------------------------------------------------------------------
  suite('automatyzacja — generator Playwright JS/Python: kroki jako dane, wstrzyknięcie kodu');
  {
    const EVIL = 'a\'); process.exit(7); //`${process.exit(8)}`\n"""\nimport os; os._exit(9)\n"""\u2028*/</script>';
    const recipe = RS.normalize({
      name: 'Auto',
      startUrl: 'https://sklep.test/lista',
      list: { itemSelector: 'li.p' },
      fields: [{ name: 'tytul', selector: 'span' }],
      automation: {
        enabled: true,
        stepDelayMs: 200,
        inputs: { name: 'fraza', values: ['kubek'] },
        steps: [
          { type: 'click', selector: `#zgoda${EVIL}`, text: EVIL },
          { type: 'type', selector: '#q', value: `{fraza} ${EVIL}` },
          { type: 'type', selector: 'input[type=password]', value: 'Sekret123!' },
          { type: 'select', selector: '#kraj', by: 'label', value: 'Polska' },
          { type: 'check', selector: '#zgoda2' },
          { type: 'press', key: 'Enter' },
          { type: 'navigate', url: '/szukaj?q={fraza}' },
          { type: 'loop', mode: 'count', count: 2, steps: [{ type: 'click', selector: '.more' }] },
          { type: 'if', cond: 'exists', selector: '#baner', steps: [{ type: 'click', selector: '#zamknij' }] },
          { type: 'extract' },
          { type: 'hover', selector: '#menu' },
          { type: 'wait', mode: 'time', ms: 0 },
        ],
      },
    });
    A.confirm(recipe.automation);
    const js = CG.generate(recipe, 'playwright-js', { version: '0.1.42' });
    const py = CG.generate(recipe, 'playwright-py', { version: '0.1.42' });
    assertTrue(js.ok && py.ok, 'generator obsługuje przepis z automatyzacją');
    let err = null;
    try {
      execFileSync(process.execPath, ['--check', tmpFile('auto.mjs', js.code)], { stdio: 'pipe' });
    } catch (e) {
      err = String(e.stderr || e.message).slice(0, 300);
    }
    assertEqual(err, null, 'wygenerowany JS z krokami przechodzi node --check');
    if (PY) {
      const r = spawnSync(PY, ['-I', '-m', 'py_compile', tmpFile('auto_pw.py', py.code)], { encoding: 'utf8' });
      assertEqual(r.status === 0 ? null : r.stderr.slice(0, 300), null, 'wygenerowany Python z krokami przechodzi py_compile');
    } else check(true, 'POMINIĘTO: python3 niedostępny — py_compile pominięty');
    assertTrue(/NIE ODWZOROWANO/.test(js.code) && /zbierz dane/.test(js.code) && /strażnik CAPTCHA/.test(js.code), 'nieodwzorowane elementy oznaczone w komentarzu (zbierz dane w środku, CAPTCHA)');
    assertTrue(!js.code.includes('Sekret123!') && !py.code.includes('Sekret123!'), 'hasło nie trafia do skryptu');
    assertTrue(!/\beval\s*\(|new\s+Function\s*\(/.test(js.code + py.code), 'wygenerowany kod bez eval/new Function');

    // Wykonanie JS na atrapie Playwrighta: wartości wracają 1:1 jako DANE.
    const calls = [];
    const loc = (sel) => {
      const l = {
        first: () => l,
        click: async () => calls.push(['click', sel]),
        fill: async (v) => calls.push(['fill', sel, v]),
        selectOption: async (v) => calls.push(['select', sel, v]),
        check: async () => calls.push(['check', sel]),
        uncheck: async () => calls.push(['uncheck', sel]),
        press: async (k) => calls.push(['press', sel, k]),
        hover: async () => calls.push(['hover', sel]),
        scrollIntoViewIfNeeded: async () => {},
        waitFor: async () => {},
        count: async () => 1,
        isVisible: async () => true,
        textContent: async () => '',
      };
      return l;
    };
    const page = {
      locator: (s) => loc(s),
      getByText: (t) => loc(`text=${t}`),
      keyboard: { press: async (k) => calls.push(['key', k]) },
      mouse: { wheel: async () => calls.push(['wheel']) },
      goto: async (u) => calls.push(['goto', u]),
      url: () => 'https://sklep.test/lista',
      waitForLoadState: async () => {},
      waitForURL: async () => {},
      evaluate: async () => {},
      textContent: async () => '',
    };
    const warns = [];
    const body = js.code.replace(/^#!.*$/m, '').replace(/^import .*$/gm, '').replace(/ionMain\(\)\.catch\([\s\S]*$/, '');
    const exits = [];
    const ctx = vm.createContext({ console: { log() {}, warn: (...a) => warns.push(a.join(' ')), error() {} }, setTimeout, URL, encodeURIComponent, process: { exit: (c) => exits.push(c) } });
    vm.runInContext(`${body}\nthis.__CONFIG = CONFIG; this.__auto = ionRunAutomation;`, ctx);
    ctx.__CONFIG.automation.stepDelayMs = 0;
    await ctx.__auto(page, 'kubek');
    assertDeepEqual(exits, [], 'złośliwy selektor/tekst/wartość NIE wykonał kodu (process.exit nie wywołane)');
    assertDeepEqual(calls[0], ['click', `#zgoda${EVIL}`], 'klik: selektor przekazany 1:1 jako dane');
    assertDeepEqual(calls[1], ['fill', '#q', `kubek ${EVIL}`], 'fill: szablon {fraza} + złośliwy tekst jako dane');
    assertTrue(!calls.some((c) => c[0] === 'fill' && /password/.test(c[1])) && warns.some((x) => /POLE WRAŻLIWE/.test(x)), 'pole hasła: skrypt nie wypełnia, tylko ostrzega');
    assertDeepEqual(calls.slice(2, 6), [['select', '#kraj', { label: 'Polska' }], ['check', '#zgoda2'], ['key', 'Enter'], ['goto', 'https://sklep.test/szukaj?q=kubek']], 'selectOption / check / press / goto (adres względny + zmienna)');
    assertEqual(calls.filter((c) => c[0] === 'click' && c[1] === '.more').length, 2, 'pętla 2× odwzorowana');
    assertTrue(calls.some((c) => c[1] === '#zamknij') && calls.some((c) => c[0] === 'hover'), 'warunek if i hover odwzorowane');
    assertTrue(warns.some((x) => /NIE ODWZOROWANO: krok „extract”/.test(x)), 'krok „zbierz dane” w środku — ostrzeżenie NIE ODWZOROWANO');

    if (PY) {
      const mod = tmpFile('auto_mod.py', py.code.replace('from playwright.sync_api import sync_playwright', 'sync_playwright = None'));
      const snippet = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("gen", ${JSON.stringify(mod)})
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
calls = []
class L:
    def __init__(s, sel): s.sel = sel
    @property
    def first(s): return s
    def click(s, timeout=None): calls.append(["click", s.sel])
    def fill(s, v, timeout=None): calls.append(["fill", s.sel, v])
    def select_option(s, value=None, label=None, timeout=None): calls.append(["select", s.sel, value if value is not None else label])
    def check(s, timeout=None): calls.append(["check", s.sel])
    def uncheck(s, timeout=None): calls.append(["uncheck", s.sel])
    def press(s, k, timeout=None): calls.append(["press", s.sel, k])
    def hover(s, timeout=None): calls.append(["hover", s.sel])
    def scroll_into_view_if_needed(s, timeout=None): pass
    def wait_for(s, state=None, timeout=None): pass
    def count(s): return 1
    def is_visible(s): return True
    def text_content(s): return ""
class KB:
    def press(s, k): calls.append(["key", k])
class MS:
    def wheel(s, x, y): calls.append(["wheel"])
class Pg:
    url = "https://sklep.test/lista"
    keyboard = KB()
    mouse = MS()
    def locator(s, sel): return L(sel)
    def get_by_text(s, t, exact=False): return L("text=" + t)
    def goto(s, u, wait_until=None): calls.append(["goto", u])
    def wait_for_load_state(s, *a, **k): pass
    def wait_for_url(s, *a, **k): pass
    def evaluate(s, *a): pass
    def text_content(s, *a): return ""
m.CONFIG["automation"]["stepDelayMs"] = 0
import io, contextlib
with contextlib.redirect_stdout(io.StringIO()):
    m.run_automation(Pg(), "kubek")
print(json.dumps(calls))
`;
      const r = spawnSync(PY, ['-I', '-c', snippet], { encoding: 'utf8' });
      if (r.status !== 0) check(false, 'wykonanie kroków w Pythonie', r.stderr.slice(0, 400));
      else {
        const pc = JSON.parse(r.stdout);
        assertDeepEqual(pc[0], ['click', `#zgoda${EVIL}`], 'Python: selektor 1:1 jako dane (bez wstrzyknięcia)');
        assertDeepEqual(pc[1], ['fill', '#q', `kubek ${EVIL}`], 'Python: wartość z szablonem 1:1');
        assertDeepEqual(pc.slice(2, 6), [['select', '#kraj', 'Polska'], ['check', '#zgoda2'], ['key', 'Enter'], ['goto', 'https://sklep.test/szukaj?q=kubek']], 'Python: select_option / check / press / goto');
        assertEqual(pc.filter((c) => c[0] === 'click' && c[1] === '.more').length, 2, 'Python: pętla 2×');
      }
    } else check(true, 'POMINIĘTO: python3 niedostępny — wykonanie kroków w Pythonie pominięte');

    const off = RS.normalize({ ...JSON.parse(JSON.stringify(recipe)), automation: { ...recipe.automation, enabled: false } });
    const offJs = CG.generate(off, 'playwright-js');
    assertTrue(/automatyzacji, ale jest ona WYŁĄCZONA/.test(offJs.code) && /"automation": null/.test(offJs.code), 'wyłączona automatyzacja: skrypt jej nie wykonuje (komentarz)');
  }

  // ------------------------------------------------------------------
  suite('automatyzacja — regresja: uprawnienia bez zmian, brak eval/new Function');
  {
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
    assertDeepEqual(manifest.permissions, ['storage', 'activeTab', 'scripting', 'downloads', 'sidePanel', 'alarms', 'contextMenus'], 'lista uprawnień bez zmian (bez tabs/webNavigation/debugger/webRequest/DNR)');
    assertTrue(!manifest.host_permissions && !manifest.content_scripts, 'bez stałych host_permissions i content_scripts');
    for (const f of ['shared/automation.js', 'content/automation.js', 'background/automationRunner.js', 'popup/modules/automationStep.js', 'shared/codegen/automation.js']) {
      const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
      assertTrue(!/\beval\s*\(|new\s+Function\s*\(|setTimeout\(\s*['"`]/.test(src), `${f}: bez eval/new Function/setTimeout(tekst)`);
      assertTrue(!/chrome\.(debugger|webRequest|declarativeNetRequest|webNavigation)/.test(src), `${f}: bez debugger/webRequest/DNR/webNavigation`);
      assertTrue(!/Math\.random\(\)\s*\*\s*\w*(delay|ms|jitter)/i.test(src), `${f}: bez losowego jittera odstępów`);
    }
    const content = fs.readFileSync(path.join(ROOT, 'content/automation.js'), 'utf8');
    assertTrue(!/preventDefault\(\)|stopPropagation\(\)|stopImmediatePropagation\(\)/.test(content), 'content/automation.js nie blokuje zdarzeń strony (brak preventDefault/stopPropagation)');
    assertTrue(!/navigator\.userAgent\s*=|defineProperty\(navigator/.test(content), 'brak podmiany user-agenta');
  }
  void sleep;
};
