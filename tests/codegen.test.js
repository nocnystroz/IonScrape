/*
 * Generator szkieletów skryptów (v0.1.41, „Eksport mostkowy”).
 *
 * Wygenerowany JavaScript jest URUCHAMIANY w teście: kod skryptu (bez
 * importów) trafia do vm z atrapą Playwrighta, której strony to dokumenty
 * jsdom — sprawdzamy ekstrakcję (CSS/XPath/shadow DOM/ramka, atrybuty,
 * absolutne URL-e), każdy typ paginacji, deduplikację, typy i pola
 * obliczane oraz zapis CSV/JSON. Składnia: `node --check` (.mjs) i
 * vm.Script (fragmenty), Python: `python3 -m py_compile` (jeśli python3 jest
 * dostępny — inaczej test pominięty z komunikatem) oraz wykonanie funkcji
 * pomocniczych w Pythonie (zgodność z JS). Test wstrzyknięcia: złośliwy
 * przepis (cudzysłowy, backticki, ${}, nowe linie, """, *\/, </script>,
 * U+2028) nie zmienia kodu — wartości wracają 1:1 jako dane.
 *
 * vm/new Function/child_process są tu dozwolone — to kod TESTU, nie wtyczki.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { execFileSync, spawnSync } = require('child_process');
const { JSDOM } = require('jsdom');
const { suite, assertEqual, assertDeepEqual, assertTrue, check } = require('./helpers');

const ROOT = path.join(__dirname, '..');
const FILES = [
  'shared/strings.js', 'shared/storage.js', 'shared/urlPattern.js', 'shared/urlList.js', 'shared/schedule.js', 'shared/fieldTypes.js', 'shared/computed.js',
  'shared/imageDownload.js', 'shared/validation.js', 'shared/structuredData.js', 'shared/endpointSource.js', 'shared/webhook.js',
  'shared/automation.js', 'shared/recipeSchema.js', 'shared/recipeTransfer.js', 'shared/codegen/jsRuntime.js', 'shared/codegen/pyRuntime.js',
  'shared/codegen/codegen.js', 'shared/codegen/automation.js', 'shared/codegen/playwright.js', 'shared/codegen/http.js',
];

function loadIS() {
  const win = {};
  for (const f of FILES) new Function('window', 'self', fs.readFileSync(path.join(ROOT, f), 'utf8'))(win, win);
  return win.IonScrape;
}

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ionscrape-codegen-'));
function tmpFile(name, text) {
  const p = path.join(TMP, name);
  fs.writeFileSync(p, text);
  return p;
}

function nodeCheck(code, name) {
  try {
    execFileSync(process.execPath, ['--check', tmpFile(name, code)], { stdio: 'pipe' });
    return null;
  } catch (err) {
    return String(err.stderr || err.message).slice(0, 400);
  }
}

const PY = (() => {
  const r = spawnSync('python3', ['-c', 'import sys; print(sys.version_info[0])'], { encoding: 'utf8' });
  return r.status === 0 && r.stdout.trim() === '3' ? 'python3' : null;
})();

function pyCompile(code, name) {
  const r = spawnSync(PY, ['-I', '-m', 'py_compile', tmpFile(name, code)], { encoding: 'utf8' });
  return r.status === 0 ? null : (r.stderr || r.stdout).slice(0, 400);
}

// Wczytuje wygenerowany .py jako moduł (bez Playwrighta) i wykonuje kod testu.
function pyRun(code, name, snippet) {
  const mod = tmpFile(name, code.replace('from playwright.sync_api import sync_playwright', 'sync_playwright = None'));
  const runner = `import importlib.util, json, sys\nspec = importlib.util.spec_from_file_location("gen", ${JSON.stringify(mod)})\nm = importlib.util.module_from_spec(spec)\nspec.loader.exec_module(m)\n${snippet}\n`;
  const r = spawnSync(PY, ['-I', '-c', runner], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr.slice(0, 600));
  return JSON.parse(r.stdout);
}

// ---------- Atrapa Playwrighta nad jsdom ----------

function fakeBrowserForScript(pages) {
  const log = { gotos: [], clicks: 0, launched: 0, closed: 0 };
  const run = (win, fn, arg) => win.eval(`(${fn.toString()})`)(JSON.parse(JSON.stringify(arg)));
  function frameOf(getWin, getUrl, name) {
    return {
      url: getUrl,
      name: () => name || '',
      evaluate: async (fn, arg) => {
        const res = await run(getWin(), fn, arg);
        return res === undefined ? undefined : JSON.parse(JSON.stringify(res));
      },
      evaluateHandle: async (fn, arg) => {
        const el = run(getWin(), fn, arg);
        return {
          asElement: () =>
            el && el.nodeType === 1
              ? {
                  click: async () => {
                    log.clicks++;
                    el.click();
                  },
                }
              : null,
        };
      },
    };
  }
  function newPage() {
    const st = { win: null, url: '', frames: [] };
    const main = frameOf(() => st.win, () => st.url, '');
    const page = {
      goto: async (url) => {
        log.gotos.push(url);
        const p = pages(url) || { html: '<p>404</p>' };
        st.url = url;
        st.win = new JSDOM(p.html, { url, runScripts: 'outside-only', pretendToBeVisual: true }).window;
        st.frames = (p.frames || []).map((fr) => {
          const w = new JSDOM(fr.html, { url: fr.url, runScripts: 'outside-only' }).window;
          return frameOf(() => w, () => fr.url, fr.name);
        });
        if (p.setup) p.setup(st.win, st);
      },
      url: () => st.url,
      mainFrame: () => main,
      frames: () => [main, ...st.frames],
      waitForLoadState: async () => {},
      evaluate: (fn, arg) => main.evaluate(fn, arg),
    };
    return page;
  }
  const chromium = {
    launch: async () => {
      log.launched++;
      return { newContext: async () => ({ newPage: async () => newPage() }), close: async () => void log.closed++ };
    },
  };
  return { chromium, log };
}

// Uruchamia wygenerowany skrypt Playwright JS (bez linii import) w vm.
async function runGeneratedJs(code, pages, extraGlobals = {}) {
  const body = code.replace(/^#!.*\n/, '').replace(/^import .*$/gm, '').replace(/^ionMain\(\)\.catch[\s\S]*$/m, '').replace(/^ionMainFetch\(\)\.catch[\s\S]*$/m, '');
  const { chromium, log } = fakeBrowserForScript(pages || (() => null));
  const files = {};
  const logs = [];
  const ctx = vm.createContext({
    console: { log: (...a) => logs.push(a.join(' ')), warn: (...a) => logs.push(a.join(' ')), error: (...a) => logs.push(a.join(' ')) },
    setTimeout: (fn) => setImmediate(fn),
    clearTimeout: () => {},
    URL,
    process: { env: {}, exitCode: 0 },
    AbortSignal,
    chromium,
    writeFile: async (f, data) => {
      files[f] = data;
    },
    ...extraGlobals,
  });
  let error = null;
  let compileError = null;
  try {
    vm.runInContext(`${body}\n;globalThis.__CONFIG = CONFIG; globalThis.__main = typeof ionMain === 'function' ? ionMain : ionMainFetch;`, ctx, { filename: 'wygenerowany.mjs' });
  } catch (err) {
    compileError = err;
  }
  if (!compileError) {
    try {
      await ctx.__main();
    } catch (err) {
      error = err; // np. niepoprawny (złośliwy) selektor odrzucony przez querySelectorAll — to błąd DANYCH, nie kodu
    }
  }
  return { ctx, files, logs, log, CONFIG: ctx.__CONFIG, error, compileError };
}

function readJsonOut(files) {
  const k = Object.keys(files).find((f) => f.endsWith('.json'));
  return k ? JSON.parse(files[k]) : [];
}

const LIST = (items, nav = '') => `<ul id="l">${items.map(([t, p, h]) => `<li class="p"><h2>${t}</h2><span class="price">${p}</span><a class="lnk" href="${h}">x</a></li>`).join('')}</ul>${nav}`;

function baseRecipe(extra = {}) {
  return {
    id: 'r-cg',
    name: 'Produkty',
    startUrl: 'https://sklep.test/lista',
    list: { itemSelector: 'li.p', selectorType: 'css' },
    fields: [
      { name: 'tytul', selector: 'h2', selectorType: 'css', attribute: 'text' },
      { name: 'cena', selector: '.price', selectorType: 'css', attribute: 'text', type: 'price', typeOptions: { locale: 'pl', currencyMode: 'column' } },
      { name: 'link', selector: 'a.lnk', selectorType: 'css', attribute: 'href' },
      { name: 'opis', kind: 'computed', compute: { op: 'template', template: '{tytul} za {cena}' } },
    ],
    pagination: { enabled: false },
    dedupe: { enabled: true, keyFields: ['link'] },
    ...extra,
  };
}

module.exports = async function run() {
  const IS = loadIS();
  const CG = IS.Codegen;

  suite('codegen — cele, pliki, nagłówek, zasady uczciwego scrapingu, składnia (node --check / py_compile)');
  {
    const r = baseRecipe({ pagination: { enabled: true, mode: 'click-next', selector: 'button.next', maxPages: 5, delayMs: 800 } });
    assertDeepEqual(CG.availableTargets(r), ['playwright-js', 'playwright-py', 'runner-json'], 'cele dla przepisu listy (fetch/curl tylko dla endpointu)');
    const js = CG.generate(r, 'playwright-js', { version: '0.1.41', now: Date.UTC(2026, 0, 2) });
    assertTrue(js.ok && js.filename === 'ionscrape-produkty.mjs', 'Playwright JS → .mjs');
    assertTrue(/IonScrape 0\.1\.41/.test(js.code) && /Przepis: Produkty/.test(js.code) && /2026-01-02T00:00:00\.000Z/.test(js.code), 'nagłówek: wersja IonScrape, nazwa przepisu, data');
    assertTrue(/robots\.txt/.test(js.code) && /NIE obchodzi logowania, CAPTCHA/.test(js.code), 'zasady uczciwego scrapingu i brak obchodzenia zabezpieczeń');
    assertEqual(nodeCheck(js.code, 'a.mjs'), null, 'wygenerowany JS przechodzi node --check');
    const py = CG.generate(r, 'playwright-py', { version: '0.1.41' });
    assertTrue(py.ok && py.filename === 'ionscrape-produkty.py', 'Playwright Python → .py');
    assertDeepEqual(py.code.split('\n').slice(0, 2), ['#!/usr/bin/env python3', '# -*- coding: utf-8 -*-'], 'dwie pierwsze linie .py są stałe (deklaracja kodowania)');
    if (PY) assertEqual(pyCompile(py.code, 'a.py'), null, 'wygenerowany Python przechodzi py_compile');
    else check(true, 'POMINIĘTO: python3 niedostępny — test py_compile pominięty');
    assertTrue(!/\beval\s*\(|new\s+Function\s*\(/.test(js.code + py.code), 'wygenerowany kod nie używa eval/new Function');
    for (const f of ['shared/codegen/codegen.js', 'shared/codegen/jsRuntime.js', 'shared/codegen/playwright.js', 'shared/codegen/http.js', 'shared/codegen/pyRuntime.js', 'shared/webhook.js', 'popup/modules/bridgeStep.js', 'background/webhookRunner.js', 'options/webhooksView.js']) {
      const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
      assertTrue(!/\beval\s*\(|new\s+Function\s*\(/.test(src), `kod wtyczki ${f}: bez eval/new Function`);
    }
    assertTrue(/NIE ODWZOROWANO/.test(js.code) && /strażnik strony/.test(js.code), 'elementy niewierne oznaczone w komentarzu (walidacja/strażnik)');
    const withExtras = CG.generate(baseRecipe({ detail: { enabled: true, linkFieldName: 'link', fields: [{ name: 'opis2', selector: 'p' }] }, diff: { enabled: true, keyFields: [] }, schedule: { enabled: true, every: 1, unit: 'hours' } }), 'playwright-js');
    assertTrue(/dane z podstron/.test(withExtras.code) && /diff/.test(withExtras.code) && /harmonogram/.test(withExtras.code), 'podstrony, diff i harmonogram — „NIE ODWZOROWANO” zamiast udawania zgodności');
    assertTrue(withExtras.unsupported.length >= 3, 'lista nieodwzorowanych elementów zwracana do UI');
  }

  suite('codegen — uruchomienie wygenerowanego JS (atrapa Playwrighta na jsdom): ekstrakcja, typy, pola obliczane, CSV/JSON');
  {
    const r = baseRecipe();
    const gen = CG.generate(r, 'playwright-js');
    const { files, CONFIG, log } = await runGeneratedJs(gen.code, (u) => (u === 'https://sklep.test/lista' ? { html: LIST([['Kubek', '1 234,50 zł', '/p/1'], ['Talerz', '9,99 zł', '/p/2'], ['Kubek', '1 234,50 zł', '/p/1']]) } : null));
    const rows = readJsonOut(files);
    assertDeepEqual(rows && rows.map((x) => [x.tytul, x.cena, x.cena_waluta, x.link]), [['Kubek', 1234.5, 'PLN', 'https://sklep.test/p/1'], ['Talerz', 9.99, 'PLN', 'https://sklep.test/p/2']], 'tekst, cena (PL) z walutą w kolumnie, href → absolutny URL, deduplikacja po kluczu');
    assertEqual(rows[0] && rows[0].opis, 'Kubek za 1234.5', 'pole obliczane (szablon) policzone po typach');
    const csvName = Object.keys(files).find((f) => f.endsWith('.csv'));
    assertTrue(csvName === CONFIG.output.csv && files[csvName].startsWith('\ufefftytul,cena,cena_waluta,link,opis'), 'CSV z BOM i nagłówkiem kolumn (plik lokalny)');
    assertDeepEqual([log.launched, log.closed], [1, 1], 'przeglądarka uruchomiona i zamknięta');
  }

  suite('codegen — paginacja: klik „Następna”, href, wzorzec URL, infinite scroll (szkielet), limity i stop');
  {
    // click-next: przycisk podmienia listę (jak doładowanie AJAX), na 3. stronie znika.
    const pagesData = [[['A', '1', '/a']], [['B', '2', '/b']], [['C', '3', '/c']]];
    const clickPages = (u) =>
      u === 'https://sklep.test/lista'
        ? {
            html: LIST(pagesData[0], '<button class="next">Dalej</button>'),
            setup(w) {
              let n = 0;
              w.document.querySelector('button.next').addEventListener('click', () => {
                n++;
                w.document.getElementById('l').outerHTML = LIST(pagesData[n]);
                if (n >= 2) w.document.querySelector('button.next').remove();
              });
            },
          }
        : null;
    const rc = baseRecipe({ pagination: { enabled: true, mode: 'click-next', selector: 'button.next', selectorType: 'css', maxPages: 10, delayMs: 0, stepTimeoutMs: 100 } });
    const c = await runGeneratedJs(CG.generate(rc, 'playwright-js').code, clickPages);
    assertDeepEqual(readJsonOut(c.files).map((x) => x.tytul), ['A', 'B', 'C'], 'click-next: 3 strony, stop gdy przycisk znika');
    assertEqual(c.log.clicks, 2, 'dwa kliknięcia „Następna”');
    // next-href: linki /lista?page=N, pętla wykrywana po adresie.
    const hrefPages = (u) => {
      const m = /page=(\d)/.exec(u);
      const n = m ? +m[1] : 1;
      if (n > 3) return null;
      return { html: LIST([[`H${n}`, '1', `/h${n}`]], n < 3 ? `<a class="next" href="/lista?page=${n + 1}">›</a>` : '<span class="next disabled">›</span>') };
    };
    const rh = baseRecipe({ pagination: { enabled: true, mode: 'next-href', selector: 'a.next, span.next', maxPages: 10, delayMs: 0 } });
    const h = await runGeneratedJs(CG.generate(rh, 'playwright-js').code, hrefPages);
    assertDeepEqual([readJsonOut(h.files).map((x) => x.tytul), h.log.gotos], [['H1', 'H2', 'H3'], ['https://sklep.test/lista', 'https://sklep.test/lista?page=2', 'https://sklep.test/lista?page=3']], 'next-href: absolutne adresy kolejnych stron, stop na wyłączonym linku');
    // url-pattern: {n} od 2 do 4 (pierwszy adres = wzorzec, nie startUrl).
    const rp = baseRecipe({ pagination: { enabled: true, mode: 'url-pattern', maxPages: 10, delayMs: 0, urlPattern: { pattern: 'https://sklep.test/p/{n}', from: 2, to: 4, step: 1 } } });
    const p = await runGeneratedJs(CG.generate(rp, 'playwright-js').code, (u) => ({ html: LIST([[u.split('/').pop(), '1', u]]) }));
    assertDeepEqual(p.log.gotos, ['https://sklep.test/p/2', 'https://sklep.test/p/3', 'https://sklep.test/p/4'], 'url-pattern: od/do/krok z przepisu');
    const rmax = baseRecipe({ pagination: { enabled: true, mode: 'url-pattern', maxPages: 2, delayMs: 0, urlPattern: { pattern: 'https://sklep.test/p/{n}', from: 1, to: null, step: 1 } } });
    const pm = await runGeneratedJs(CG.generate(rmax, 'playwright-js').code, (u) => ({ html: LIST([[u, '1', u]]) }));
    assertEqual(pm.log.gotos.length, 2, 'limit stron (maxPages) z przepisu');
    const rstop = baseRecipe({ pagination: { enabled: true, mode: 'url-pattern', maxPages: 10, delayMs: 0, urlPattern: { pattern: 'https://sklep.test/p/{n}', from: 1, to: null, step: 1 } } });
    const ps = await runGeneratedJs(CG.generate(rstop, 'playwright-js').code, () => ({ html: LIST([['stale', '1', '/same']]) }));
    assertEqual(ps.log.gotos.length, 2, 'brak nowych wierszy (deduplikacja) → koniec paginacji');
    // infinite-scroll: przewinięcie doładowuje elementy, potem przestaje.
    const rs = baseRecipe({ pagination: { enabled: true, mode: 'infinite-scroll', maxPages: 10, delayMs: 0, stepTimeoutMs: 50 } });
    const s = await runGeneratedJs(CG.generate(rs, 'playwright-js').code, () => ({
      html: LIST([['S1', '1', '/s1']]),
      setup(w) {
        let k = 1;
        w.scrollTo = () => {
          if (k >= 3) return;
          k++;
          w.document.getElementById('l').insertAdjacentHTML('beforeend', `<li class="p"><h2>S${k}</h2><span class="price">1</span><a class="lnk" href="/s${k}">x</a></li>`);
        };
      },
    }));
    assertDeepEqual(readJsonOut(s.files).map((x) => x.tytul), ['S1', 'S2', 'S3'], 'infinite scroll: przewijanie do braku nowych wierszy');
    assertTrue(/OSTROŻNY SZKIELET/.test(CG.generate(rs, 'playwright-js').code), 'infinite scroll oznaczony jako ostrożny szkielet');
    const pyCode = CG.generate(rc, 'playwright-py').code;
    assertTrue(['"click-next"', 'url-pattern', 'next-href', 'infinite-scroll'].every((m) => pyCode.includes(m)), 'Python: wszystkie tryby paginacji w kodzie przebiegu');
  }

  suite('codegen — XPath, shadow DOM („>>>”), ramka, tekst po etykiecie, atrybut, lista URL-i');
  {
    const shadowSetup = (w) => {
      const host = w.document.querySelector('x-list');
      const root = host.attachShadow({ mode: 'open' });
      root.innerHTML = '<div class="row"><b>Cena:</b> 12,50 zł<img src="/i.png" alt="foto"></div><div class="row"><b>Cena:</b> 3 zł<img data-src="/lazy.png"></div>';
    };
    const r = {
      name: 'Shadow',
      startUrl: 'https://cien.test/',
      list: { itemSelector: 'x-list >>> div.row', selectorType: 'css' },
      fields: [
        { name: 'cena', selector: ':scope', selectorType: 'css', relative: { mode: 'afterLabel', label: 'Cena:' }, type: 'number', typeOptions: { locale: 'pl' } },
        { name: 'obraz', selector: 'img', selectorType: 'css', attribute: 'src' },
      ],
      dedupe: { enabled: false },
    };
    const out = await runGeneratedJs(CG.generate(r, 'playwright-js').code, () => ({ html: '<x-list></x-list>', setup: shadowSetup }));
    assertDeepEqual(readJsonOut(out.files).map((x) => [x.cena, x.obraz]), [[12.5, 'https://cien.test/i.png'], [3, 'https://cien.test/lazy.png']], 'shadow DOM „host >>> .row”, tekst po etykiecie (uproszczony), src absolutny (także leniwe data-src)');
    const plan = CG.buildPlan(r);
    assertTrue(plan.notes.some((n) => /shadow DOM/.test(n) && /pierce/.test(n)), 'uwaga o shadow DOM (>>> / pierce) w nagłówku');
    const rx = {
      name: 'XPath',
      startUrl: 'https://x.test/',
      list: { itemSelector: '//ul/li', itemSelectorXPath: '//ul/li', selectorType: 'xpath' },
      fields: [{ name: 't', selector: 'span', selectorXPath: './span[@class="t"]', selectorType: 'xpath', attribute: 'text' }, { name: 'id', selector: 'span', selectorXPath: '.', selectorType: 'xpath', attribute: 'data-id' }],
      frame: { url: 'https://ramka.test/lista', name: 'lista', index: 1, key: 'k' },
      dedupe: { enabled: false },
    };
    const fx = await runGeneratedJs(CG.generate(rx, 'playwright-js').code, () => ({
      html: '<ul><li><span class="t">NIE-Z-RAMKI</span></li></ul><iframe name="lista"></iframe>',
      frames: [{ url: 'https://ramka.test/lista', name: 'lista', html: '<ul><li data-id="7"><span class="t">X1</span></li><li data-id="8"><span class="t">X2</span></li></ul>' }],
    }));
    assertDeepEqual(readJsonOut(fx.files).map((x) => [x.t, x.id]), [['X1', '7'], ['X2', '8']], 'XPath (lista i pola względne), atrybut data-*, ramka wskazana po adresie');
    const rl = baseRecipe({ urlList: { enabled: true, urls: ['https://sklep.test/a', 'https://sklep.test/b'] } });
    const ul = await runGeneratedJs(CG.generate(rl, 'playwright-js').code, (u) => ({ html: LIST([[u.slice(-1), '1', u]]) }));
    assertDeepEqual(ul.log.gotos, ['https://sklep.test/a', 'https://sklep.test/b'], 'lista URL-i z przepisu — każdy adres po kolei');
    const struct = CG.buildPlan({ name: 's', startUrl: 'https://a.test/', list: { itemSelector: 'li' }, fields: [{ name: 'p', selector: 'Product.offers.price', selectorType: 'struct' }] });
    assertTrue(struct.config.fields[0].unsupported && struct.unsupported.some((u) => /ze struktury/.test(u)), 'pole „ze struktury” oznaczone jako nieodwzorowane (komentarz)');
  }

  suite('codegen — brak sekretów: tokeny w adresach, webhook, nagłówki');
  {
    const r = baseRecipe({
      startUrl: 'https://sklep.test/lista?token=TAJNY-TOKEN-1&page=2&api_key=KLUCZ-2',
      webhook: { enabled: true, url: 'https://hooks.example.com/SEKRETNA-SCIEZKA', headerName: 'X-Api-Key', mode: 'auto', configuredAt: Date.now() },
    });
    const all = ['playwright-js', 'playwright-py'].map((t) => CG.generate(r, t).code).join('\n');
    assertTrue(!/TAJNY-TOKEN-1|KLUCZ-2/.test(all), 'wartości parametrów-sekretów usunięte z adresów');
    assertTrue(/token=WSTAW_WLASNA_WARTOSC/.test(all) && /page=2/.test(all), 'zastąpione znacznikiem, zwykłe parametry zostają');
    assertTrue(!/SEKRETNA-SCIEZKA|hooks\.example\.com|X-Api-Key/.test(all), 'webhook (adres, nagłówek) nigdy nie trafia do skryptu');
    assertTrue(/storageState/.test(all) && /storage_state/.test(all), 'komentarz: gdzie użytkownik sam wstawia dane logowania (stan sesji poza repozytorium)');
    const runner = JSON.parse(CG.generate(r, 'runner-json').code);
    assertDeepEqual([runner.format, runner.schemaVersion, runner.recipes.length], ['ionscrape-recipes', 10, 1], 'runner JSON = format eksportu przepisów (v10)');
    const rr = runner.recipes[0].recipe;
    assertDeepEqual([rr.webhook.url, rr.webhook.enabled, rr.webhook.headerName, rr.schedule.enabled], ['', false, '', false], 'runner JSON: webhook wyzerowany, harmonogram wyłączony');
    assertTrue(IS.RecipeTransfer.parseImport(JSON.stringify(runner)).ok, 'runner JSON da się zaimportować z powrotem do wtyczki');
  }

  suite('codegen — WSTRZYKNIĘCIE KODU przez złośliwy przepis (JS, Python, powłoka)');
  {
    const EVIL = 'x"; globalThis.PWNED=1; //\n`${globalThis.PWNED=2}` \'); import os; os.system("echo PWNED") #\n""" \u2028 */ </script> \\';
    const r = {
      name: `Zły\nprzepis */ ${EVIL}`,
      startUrl: "https://evil.test/a?q=$(touch /tmp/pwn)&x='`\"",
      list: { itemSelector: `li[data-x="${EVIL}"]`, selectorType: 'css' },
      fields: [
        { name: `pole"\`\${PWNED}\n"""`, selector: `.a[title='${EVIL}']`, selectorType: 'css', attribute: 'text' },
        { name: 'f2', selector: `//*[@x="${EVIL}"]`, selectorXPath: `//*[@x="${EVIL}"]`, selectorType: 'xpath', attribute: 'text' },
        { name: 'c', kind: 'computed', compute: { op: 'template', template: `{f2}${EVIL}` } },
      ],
      pagination: { enabled: true, mode: 'url-pattern', urlPattern: { pattern: 'https://evil.test/p/{n}?a=`${1}`', from: 1, to: 1 } },
      dedupe: { enabled: false },
    };
    const plan = CG.buildPlan(r);
    const js = CG.generate(r, 'playwright-js');
    assertEqual(nodeCheck(js.code, 'evil.mjs'), null, 'złośliwy przepis: JS nadal poprawny składniowo');
    const ran = await runGeneratedJs(js.code, () => ({ html: '<ul></ul>' }));
    assertTrue(!ran.compileError && ran.ctx.PWNED === undefined, 'JS: skrypt się skompilował i wykonał, a żaden fragment wartości nie wykonał się jako kod (brak globalThis.PWNED)');
    assertDeepEqual(ran.CONFIG, JSON.parse(JSON.stringify(plan.config)), 'JS: CONFIG w skrypcie = dokładnie dane z przepisu (1:1, bez interpretacji)');
    const beforeConfig = (code, marker) => code.slice(0, code.indexOf(marker)).split('\n');
    const headerLines = beforeConfig(js.code, 'const CONFIG = ').filter((l) => l.includes('PWNED'));
    assertTrue(headerLines.length > 0 && headerLines.every((l) => l.startsWith('//')), 'JS: wartość w nagłówku nie wychodzi z komentarza (brak nowych linii)');
    assertTrue(!/\u2028/.test(js.code), 'JS: U+2028 uciekane');
    const py = CG.generate(r, 'playwright-py');
    if (PY) {
      assertEqual(pyCompile(py.code, 'evil.py'), null, 'złośliwy przepis: Python nadal poprawny składniowo');
      const cfg = pyRun(py.code, 'evil_mod.py', 'print(json.dumps(m.CONFIG))');
      assertDeepEqual(cfg, JSON.parse(JSON.stringify(plan.config)), 'Python: CONFIG = dokładnie dane z przepisu (literał czysto ASCII)');
      assertTrue(/^[\x00-\x7f]*$/.test(py.code.split('CONFIG = ')[1].split('\nPAGE_FN')[0]), 'Python: literał CONFIG zawiera wyłącznie ASCII');
    } else check(true, 'POMINIĘTO: python3 niedostępny — test wstrzyknięcia w Pythonie (wykonanie) pominięty');
    const pyHead = beforeConfig(py.code, '\nCONFIG = ').filter((l) => l.includes('PWNED'));
    assertTrue(pyHead.length > 0 && pyHead.every((l) => l.startsWith('#')), 'Python: wartość w nagłówku nie wychodzi z komentarza');
    // Powłoka: adres endpointu z $(…), `…` i ' — tylko jako dane.
    const ep = { name: 'e', source: 'endpoint', startUrl: 'https://evil.test/', endpoint: { url: "https://evil.test/api?q=$(touch${IFS}/tmp/pwn)&b=`id`&c='x'&n={n}", recordsPath: 'items[]', paging: { mode: 'page', from: 1, step: 1, maxPages: 2, delayMs: 500 } }, fields: [{ name: 'id', selector: 'id', selectorType: 'struct' }] };
    const sh = CG.generate(ep, 'curl');
    const bashOk = spawnSync('bash', ['-n', tmpFile('e.sh', sh.code)], { encoding: 'utf8' });
    assertEqual(bashOk.status, 0, 'skrypt curl poprawny składniowo (bash -n)');
    const assign = sh.code.split('\n').filter((l) => /^(URL_TEMPLATE|MODE)=/.test(l)).join('\n');
    const echo = spawnSync('bash', ['-c', `${assign}\nprintf '%s' "$URL_TEMPLATE"`], { encoding: 'utf8', cwd: TMP });
    assertEqual(echo.stdout, CG.buildPlan(ep).config.endpoint.url, 'powłoka: adres wraca 1:1 jako tekst ($(…), `…`, \' nie są wykonywane)');
    assertTrue(!fs.existsSync('/tmp/pwn'), 'powłoka: brak skutku ubocznego $(touch …)');
    assertTrue(CG.commentSafe('a\nb\u2028c*/d\u202ee') === 'a b c* /d e', 'commentSafe: nowe linie, separatory, */ i znaki kierunku usunięte');
    assertEqual(CG.pyString('a"\\\n\u0142\u{1F600}"""'), '"a\\"\\\\\\n\\u0142\\U0001f600\\"\\"\\""', 'pyString: ucieczki i czysty ASCII (\\u/\\U)');
  }

  suite('codegen — endpoint JSON: fetch (Node), curl, Playwright z sesją strony');
  {
    const ep = {
      name: 'API',
      source: 'endpoint',
      startUrl: 'https://api.test/katalog',
      endpoint: { url: 'https://api.test/items?page={n}', recordsPath: 'data.items[]', paging: { mode: 'page', from: 1, step: 1, maxPages: 5, delayMs: 500 } },
      fields: [{ name: 'id', selector: 'id', selectorType: 'struct', type: 'number' }, { name: 'tagi', selector: 'tags[]', selectorType: 'struct' }, { name: 'cena', selector: 'price.amount', selectorType: 'struct', type: 'number' }],
      dedupe: { enabled: true, keyFields: ['id'] },
    };
    assertDeepEqual(CG.availableTargets(ep), ['playwright-js', 'playwright-py', 'fetch-node', 'curl', 'runner-json'], 'endpoint: także fetch (Node) i curl');
    const gen = CG.generate(ep, 'fetch-node');
    assertEqual(nodeCheck(gen.code, 'ep.mjs'), null, 'fetch (Node) — node --check');
    const PAGES = { 1: [{ id: '1', tags: ['a', 'b'], price: { amount: '12.5' } }, { id: 2, price: { amount: 3 } }], 2: [{ id: 3 }], 3: [] };
    const calls = [];
    const fetch = async (url, init) => {
      calls.push({ url, headers: init.headers });
      const n = +new URL(url).searchParams.get('page');
      return { ok: true, status: 200, json: async () => ({ data: { items: PAGES[n] || [] } }) };
    };
    const out = await runGeneratedJs(gen.code, null, { fetch });
    assertDeepEqual(readJsonOut(out.files).map((x) => [x.id, x.tagi, x.cena]), [[1, 'a | b', 12.5], [2, '', 3], [3, '', '']], 'rekordy → wiersze (ścieżki względne, tablice „ | ”, typ liczba; brak wartości = pusta komórka)');
    assertDeepEqual(calls.map((c) => c.url), ['https://api.test/items?page=1', 'https://api.test/items?page=2', 'https://api.test/items?page=3'], 'stronicowanie {n}, stop na pustej tablicy');
    assertTrue(calls.every((c) => Object.keys(c.headers).join() === 'Accept'), 'bez nagłówków autoryzacyjnych (tylko Accept)');
    const withAuth = await runGeneratedJs(gen.code, null, { fetch, process: { env: { API_AUTH_HEADER: 'Authorization: Bearer Z-ENV' }, exitCode: 0 } });
    assertTrue(!!withAuth && calls.slice(-1)[0].headers.Authorization === 'Bearer Z-ENV', 'własne dane uwierzytelniające TYLKO ze zmiennej środowiskowej (API_AUTH_HEADER)');
    assertTrue(!/Bearer Z-ENV/.test(gen.code), 'w pliku nie ma sekretu');
    const cur = CG.generate({ ...ep, endpoint: { ...ep.endpoint, url: 'https://api.test/items?cursor={cursor}', paging: { mode: 'cursor', cursorPath: 'meta.next', maxPages: 5, delayMs: 500, from: 1, step: 1 } } }, 'fetch-node');
    const curPages = { '': { data: { items: [{ id: 1 }] }, meta: { next: 'c2' } }, c2: { data: { items: [{ id: 2 }] }, meta: { next: null } } };
    const curCalls = [];
    await runGeneratedJs(cur.code, null, { fetch: async (url) => (curCalls.push(url), { ok: true, status: 200, json: async () => curPages[new URL(url).searchParams.get('cursor')] }) });
    assertDeepEqual(curCalls, ['https://api.test/items?cursor=', 'https://api.test/items?cursor=c2'], 'tryb kursora: kolejny kursor z odpowiedzi, stop bez kursora');
    const stop = [];
    await runGeneratedJs(gen.code, null, { fetch: async (url) => (stop.push(url), { ok: false, status: 403, json: async () => ({}) }) });
    assertEqual(stop.length, 1, 'HTTP 401/403/429 zatrzymuje skrypt (nie obchodzi zabezpieczeń)');
    const pw = CG.generate(ep, 'playwright-js');
    assertTrue(/credentials: 'same-origin'/.test(pw.code) && nodeCheck(pw.code, 'ep-pw.mjs') === null, 'Playwright dla endpointu: fetch W STRONIE (sesja przeglądarki), poprawna składnia');
    if (PY) assertEqual(pyCompile(CG.generate(ep, 'playwright-py').code, 'ep_pw.py'), null, 'Playwright Python dla endpointu — py_compile');
    const sh = CG.generate(ep, 'curl');
    assertTrue(sh.filename.endsWith('.sh') && /API_AUTH_HEADER/.test(sh.code) && !/Authorization: Bearer [A-Za-z0-9]/.test(sh.code), 'curl: .sh, nagłówek tylko ze zmiennej środowiskowej');
    assertTrue(!CG.generate(baseRecipe(), 'curl').ok, 'curl/fetch tylko dla przepisu endpoint');
  }

  suite('codegen — zgodność funkcji pomocniczych JS i Pythona (typy, czyszczenie, pola obliczane)');
  {
    const F = CG.JsRuntime.fns;
    const cases = [
      ['1 234,50 zł', { name: 'c', type: 'price', typeOptions: { locale: 'pl', currencyMode: 'column' } }],
      ['$1,299.00', { name: 'c', type: 'price', typeOptions: { locale: 'auto', currencyMode: 'column' } }],
      ['1.234', { name: 'n', type: 'number', typeOptions: { locale: 'auto' } }],
      ['12.5', { name: 'n', type: 'number', typeOptions: { locale: 'pl' } }],
      ['45%', { name: 'p', type: 'percent', typeOptions: { asFraction: true } }],
      ['05.03.2024 14:30', { name: 'd', type: 'date', typeOptions: { order: 'dmy' } }],
      ['2024-03-05', { name: 'd', type: 'date', typeOptions: {} }],
      ['3 marca 2024', { name: 'd', type: 'date', typeOptions: {} }],
      ['Tak', { name: 'b', type: 'boolean', typeOptions: {} }],
      ['brak', { name: 'b', type: 'boolean', typeOptions: {} }],
      ['mailto:Jan@Firma.PL?subject=x', { name: 'e', type: 'email', typeOptions: {} }],
      ['nowy', { name: 'en', type: 'enum', typeOptions: { map: [{ from: 'Nowy', to: 'NEW' }] } }],
    ];
    const jsOut = cases.map(([v, f]) => {
      const r = F.ionApplyType(v, f);
      return [r.value, !!r.error, r.extra || null];
    });
    assertDeepEqual(jsOut.map((x) => x[0]), [1234.5, 1299, 1234, 12.5, 0.45, '2024-03-05T14:30:00', '2024-03-05', '', true, false, 'jan@firma.pl', 'NEW'], 'JS: liczba/cena/procent/data/tak-nie/e-mail/wyliczenie');
    assertTrue(jsOut[7][1], 'data słowna → błąd „odtwórz ręcznie” (nie zgadywanie)');
    const comp = F.ionNormalizeRow({ a: ' Jan ', b: 'Kowalski', n: '10' }, { fields: [{ name: 'a', transform: { trim: true } }, { name: 'b' }, { name: 'n', type: 'number' }], computed: [{ name: 'j', compute: { op: 'join', fields: ['a', 'b'], separator: ' ' } }, { name: 'm', compute: { op: 'math', operator: '*', a: 'n', b: '1.5' } }, { name: 'k', compute: { op: 'coalesce', fields: ['x', 'b'] } }, { name: 'u', compute: { op: 'case', source: 'b', mode: 'upper' } }] }, { now: 0 });
    assertDeepEqual([comp.a, comp.j, comp.m, comp.k, comp.u], ['Jan', 'Jan Kowalski', 15, 'Kowalski', 'KOWALSKI'], 'JS: czyszczenie + pola obliczane (join, math, coalesce, case)');
    if (PY) {
      const py = CG.generate(baseRecipe(), 'playwright-py').code;
      const snippet = `cases = json.loads(${JSON.stringify(JSON.stringify(cases))})\nout = []\nfor v, f in cases:\n    val, err, extra = m.apply_type(v, f)\n    out.append([val, bool(err), extra])\nm.CONFIG["fields"] = [{"name": "a", "transform": {"trim": True}}, {"name": "b"}, {"name": "n", "type": "number"}]\nm.CONFIG["computed"] = [{"name": "j", "compute": {"op": "join", "fields": ["a", "b"], "separator": " "}}, {"name": "m", "compute": {"op": "math", "operator": "*", "a": "n", "b": "1.5"}}, {"name": "k", "compute": {"op": "coalesce", "fields": ["x", "b"]}}, {"name": "u", "compute": {"op": "case", "source": "b", "mode": "upper"}}]\nrow = m.normalize_row({"a": " Jan ", "b": "Kowalski", "n": "10"}, {})\nprint(json.dumps({"types": out, "row": row}))`;
      const res = pyRun(py, 'parity_mod.py', snippet);
      assertDeepEqual(res.types.map((x) => x[0]), jsOut.map((x) => x[0]), 'Python = JS dla wartości typów');
      assertDeepEqual(res.types.map((x) => [x[1], x[2]]), jsOut.map((x) => [x[1], x[2]]), 'Python = JS dla błędów i kolumny waluty');
      assertDeepEqual([res.row.a, res.row.j, res.row.m, res.row.k, res.row.u], ['Jan', 'Jan Kowalski', 15, 'Kowalski', 'KOWALSKI'], 'Python: czyszczenie + pola obliczane jak w JS');
    } else check(true, 'POMINIĘTO: python3 niedostępny — test zgodności Pythona pominięty');
  }

  suite('codegen — „Kopiuj jako fetch / curl / Python requests” (podsłuch) bez nagłówków autoryzacyjnych');
  {
    const entry = { method: 'GET', url: 'https://sklep.test/api/items?page=1&token=abc', requestHeaders: { Authorization: 'Bearer WYCIEK', Cookie: 'sid=WYCIEK' }, cookies: 'sid=WYCIEK' };
    const f = CG.Http.fromCapturedEntry(entry, 'fetch');
    const p = CG.Http.fromCapturedEntry(entry, 'python');
    const c = CG.Http.fromCapturedEntry(entry, 'curl');
    for (const [k, txt] of [['fetch', f], ['python', p], ['curl', c]]) assertTrue(!/WYCIEK|Cookie|sid=/.test(txt), `${k}: bez nagłówków autoryzacyjnych i ciasteczek`);
    assertTrue(/DANE UWIERZYTELNIAJĄCE wstaw SAM/.test(f) && /DANE UWIERZYTELNIAJĄCE wstaw SAM/.test(p), 'komentarz: gdzie wstawić własne dane uwierzytelniające');
    assertTrue(/token/.test(f) && /nie udostępniaj/.test(f), 'ostrzeżenie o tokenie w adresie');
    let compiled = true;
    try {
      new vm.Script(f);
    } catch {
      compiled = false;
    }
    assertTrue(compiled, 'fragment fetch kompiluje się (vm.Script)');
    if (PY) assertEqual(pyCompile(p, 'req.py'), null, 'fragment Python requests — py_compile');
    const evil = CG.Http.fromCapturedEntry({ method: 'POST', url: 'https://a.test/x?q=");process.exit(1);("' }, 'fetch');
    let evilOk = true;
    try {
      new vm.Script(evil);
    } catch {
      evilOk = false;
    }
    assertTrue(evilOk && /TODO: ciało żądania/.test(evil), 'POST: TODO na ciało żądania; złośliwy adres tylko jako dane');
  }

  suite('codegen — panel: „Eksportuj jako skrypt…”, podgląd <pre>, pobranie, schowek; podsłuch: kopiuj jako fetch');
  {
    const { bootPopup } = require('./popup.test');
    const ctx = await bootPopup({});
    const { P, window: W } = ctx;
    P.state.recipe = P.normalizeRecipe(baseRecipe({ name: '<img src=x onerror=alert(1)>' }));
    P.renderAll();
    const btn = W.document.getElementById('btn-export-script');
    assertTrue(!!btn, 'przycisk „Eksportuj jako skrypt…” w pasku przepisów');
    btn.click();
    assertEqual(P.els.cgBox.style.display, '', 'okno eksportu skryptu otwarte');
    assertDeepEqual([...P.els.cgTarget.options].map((o) => o.value), ['playwright-js', 'playwright-py', 'runner-json'], 'lista celów');
    P.els.cgTarget.value = 'playwright-py';
    const res = P.onCgGenerate();
    assertTrue(res.ok && P.els.cgPreview.textContent === res.code, 'podgląd w <pre> (textContent)');
    assertTrue(!P.els.cgPreview.querySelector('img') && !W.document.querySelector('#cg-box img'), 'nazwa przepisu z HTML-em nie staje się elementem');
    const Ex = W.IonScrape.Export;
    const orig = Ex.downloadBlob;
    let saved = null;
    Ex.downloadBlob = (blob, name) => (saved = { blob, name });
    P.onCgDownload();
    Ex.downloadBlob = orig;
    assertTrue(saved && saved.name.endsWith('.py'), 'pobranie pliku .py przez download.js');
    let copied = null;
    const navDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async (x) => { copied = x; } } } });
    try {
      await P.onCgCopy();
      P.state.sd = P.state.sd || {};
      P.state.sd.net = P.state.sd.net || {};
      P.state.sd.net.selected = { method: 'GET', url: 'https://przyklad.test/api?p=1', id: 'x' };
      await P.onNetCopy('fetch');
      assertTrue(/await fetch\("https:\/\/przyklad\.test\/api\?p=1"/.test(copied) && !/Authorization:/.test(copied.replace(/\/\/.*\n/g, '')), 'podsłuch: „Kopiuj jako fetch” bez nagłówków');
      await P.onNetCopy('python');
      assertTrue(/requests\.request\("GET"/.test(copied), 'podsłuch: „Kopiuj jako Python requests”');
    } finally {
      if (navDesc) Object.defineProperty(globalThis, 'navigator', navDesc);
      else delete globalThis.navigator;
    }
    assertTrue(!!W.document.getElementById('btn-net-copy-fetch') && !!W.document.getElementById('btn-net-copy-python'), 'przyciski „Kopiuj jako fetch / Python requests” w panelu podsłuchu');
    ctx.cleanup();
  }

  fs.rmSync(TMP, { recursive: true, force: true });
};
