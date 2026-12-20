/*
 * Webhook (v0.1.41, „Eksport mostkowy”) — wyjątek prywatności z twardymi
 * regułami: walidacja adresu (https / http tylko localhost), zgoda na JEDEN
 * origin (brak zgody = brak fetch), z harmonogramu NIGDY prośba o zgodę,
 * paczkowanie z sumą kontrolną, ponowienia z backoffem, redirect/credentials,
 * historia bez treści odpowiedzi, przełącznik automatyczny domyślnie
 * wyłączony, import/eksport nie przenoszą webhooka (ani nagłówka), cofnięcie
 * zgody w Ustawieniach, UI panelu.
 */
const fs = require('fs');
const path = require('path');
const { suite, assertEqual, assertDeepEqual, assertTrue, check } = require('./helpers');
const { createFakeBrowser, loadServiceWorker, FAST_CONFIG, waitFor, makeStorageArea } = require('./fakeBrowser');

const ROOT = path.join(__dirname, '..');
const ORIGIN = 'https://sklep.test/*';
const BASE = 'https://sklep.test/lista';
const HOOK = 'https://hooks.example.com/ionscrape/abc?k=1';
const HOOK_ORIGIN = 'https://hooks.example.com/*';
const SECRET = 'Bearer SUPER-TAJNY-123';

function loadShared(storageData) {
  const win = {};
  const local = makeStorageArea(storageData || {});
  win.chrome = { storage: { local }, runtime: { getManifest: () => ({ version: '0.0.0-test' }) } };
  const files = ['shared/strings.js', 'shared/storage.js', 'shared/urlPattern.js', 'shared/urlList.js', 'shared/schedule.js', 'shared/fieldTypes.js', 'shared/computed.js', 'shared/imageDownload.js', 'shared/validation.js', 'shared/structuredData.js', 'shared/endpointSource.js', 'shared/webhook.js', 'shared/recipeSchema.js', 'shared/recipeTransfer.js', 'shared/history.js'];
  for (const f of files) new Function('window', 'self', 'chrome', fs.readFileSync(path.join(ROOT, f), 'utf8'))(win, win, win.chrome);
  return { IS: win.IonScrape, local };
}

// Atrapa fetch: skrypt odpowiedzi (status/typ) + dziennik wywołań.
function fakeFetch(script) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init: { ...init, headers: { ...(init && init.headers) } }, body: init && init.body ? JSON.parse(init.body) : null });
    const step = typeof script === 'function' ? script(calls.length, url, init) : script[Math.min(calls.length - 1, script.length - 1)];
    if (step && step.throw) throw Object.assign(new Error(step.throw), { name: step.name || 'TypeError' });
    if (step && step.hang) {
      return new Promise((resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })));
      });
    }
    return { status: step.status, type: step.type || 'basic', ok: step.status >= 200 && step.status < 300, headers: { get: (k) => (step.headers || {})[k] || null }, text: async () => step.body || '', json: async () => JSON.parse(step.body || '{}') };
  };
  fn.calls = calls;
  return fn;
}

function listPage(items) {
  return `<ul>${items.map((t) => `<li class="p"><span class="t">${t}</span></li>`).join('')}</ul>`;
}

function savedRecipe(IS, webhook, extra = {}) {
  return {
    ...IS.RecipeSchema.emptyRecipe(),
    id: extra.id || 'r-wh',
    name: 'Webhookowy',
    startUrl: BASE,
    list: { itemSelector: 'li.p', selectorType: 'css', matchCount: 2 },
    fields: [{ name: 'tytul', selector: 'span.t', selectorType: 'css', attribute: 'text' }],
    webhook,
    ...extra,
  };
}

module.exports = async function run() {
  suite('webhook — walidacja adresu (https; http tylko localhost/127.0.0.1/[::1])');
  {
    const { IS } = loadShared();
    const W = IS.Webhook;
    const ok = (u) => W.validateUrl(u).ok;
    assertTrue(ok('https://hooks.example.com/x'), 'https:// — OK');
    assertTrue(ok('http://localhost:5678/webhook/abc') && ok('http://127.0.0.1:8000/') && ok('http://[::1]:9000/hook'), 'http:// dla localhost, 127.0.0.1 i [::1] — OK (lokalne runnery, n8n)');
    assertTrue(!ok('http://example.com/hook'), 'http:// dla zwykłej domeny — odrzucone');
    assertTrue(!ok('http://localhost.evil.com/x') && !ok('http://127.0.0.1.nip.io/x') && !ok('http://192.168.1.10/x'), 'udające localhost / sieć prywatna przez http — odrzucone');
    for (const bad of ['ftp://a.test/x', 'file:///etc/passwd', 'javascript:alert(1)', 'data:text/plain,x', 'ws://a.test/', 'chrome-extension://abc/x']) assertTrue(!ok(bad), `schemat odrzucony: ${bad.split(':')[0]}`);
    assertTrue(!ok('https://user:pass@hooks.example.com/x') && /loginu ani hasła/.test(W.validateUrl('https://user@hooks.example.com/').error), 'login/hasło (credentials) w adresie — odrzucone z komunikatem');
    assertTrue(!ok('https://a.test/x y') && !ok('https://a.test/"x') && !ok('https://a.test/\nx') && !ok(''), 'spacje, cudzysłowy, nowe linie, pusty — odrzucone');
    const v = W.validateUrl('https://Hooks.Example.com:8443/a/b?x=1#frag');
    assertDeepEqual([v.origin, v.display, /#/.test(v.url)], ['https://hooks.example.com/*', 'https://hooks.example.com:8443/a/b', false], 'zgoda na JEDEN origin (wzorzec), adres bez fragmentu, podgląd bez zapytania');
    assertEqual(W.validateHeaderName('Authorization'), null, 'nagłówek Authorization dozwolony');
    assertEqual(W.validateHeaderName('X-Api-Key'), null, 'nagłówek X-Api-Key dozwolony');
    assertTrue(!!W.validateHeaderName('Cookie') && !!W.validateHeaderName('Host') && !!W.validateHeaderName('Content-Type') && !!W.validateHeaderName('X Bad') && !!W.validateHeaderName('Sec-Fetch-Site'), 'Cookie/Host/Content-Type/spacja/Sec-* — odrzucone');
    assertTrue(!!W.validateHeaderValue('a\r\nX-Evil: 1') && W.validateHeaderValue(SECRET) === null, 'wartość nagłówka bez CR/LF (wstrzyknięcie nagłówków)');
    const def = W.emptyConfig();
    assertDeepEqual([def.enabled, def.mode, def.url], [false, 'manual', ''], 'domyślnie: WYŁĄCZONY, tryb ręczny (automat wyłączony)');
    assertEqual(W.normalizeConfig({ enabled: true, url: 'http://example.com/x', mode: 'auto' }).enabled, false, 'niepoprawny adres w konfiguracji → webhook wyłączony');
    assertTrue(!W.isAuto({ enabled: true, url: HOOK, mode: 'auto' }) && W.isAuto({ enabled: true, url: HOOK, mode: 'auto', configuredAt: 1 }), 'tryb automatyczny tylko z jawną konfiguracją (configuredAt)');
  }

  suite('webhook — paczki: rozmiar, suma kontrolna liczby wierszy, limit bajtów, format ionscrape-webhook/1');
  {
    const { IS } = loadShared();
    const W = IS.Webhook;
    const rows = Array.from({ length: 1234 }, (_, i) => ({ id: i + 1, nazwa: `P${i}` }));
    const plan = W.planBatches(rows, { batchSize: 500, meta: { recipeId: 'r1', recipeName: 'R', url: BASE }, now: 0, id: 'wh-x' });
    assertTrue(plan.ok && plan.payloads.length === 3, '1234 wiersze po 500 → 3 paczki');
    assertDeepEqual(plan.payloads.map((p) => [p.batch.index, p.batch.count, p.batch.offset, p.batch.rows]), [[1, 3, 0, 500], [2, 3, 500, 500], [3, 3, 1000, 234]], 'numer paczki, liczba paczek, przesunięcie, wiersze w paczce');
    assertEqual(plan.payloads.reduce((s, p) => s + p.batch.rows, 0), plan.payloads[0].batch.totalRows, 'suma kontrolna: suma batch.rows = totalRows');
    const p0 = plan.payloads[0];
    assertDeepEqual([p0.schema, p0.test, p0.run.recipeName, p0.run.rowCount, p0.columns.join(',')], ['ionscrape-webhook/1', false, 'R', 1234, 'id,nazwa'], 'schema, test=false, metadane przebiegu, kolumny');
    assertTrue(!('snapshotIds' in p0) && !('alerts' in p0) && !('validation' in p0.run) && !('webhook' in p0.run), 'bez migawek, alertów, walidacji i konfiguracji');
    const big = Array.from({ length: 40 }, (_, i) => ({ i, t: 'x'.repeat(1000) }));
    const small = W.planBatches(big, { batchSize: 5000, maxBatchBytes: 8 * 1024, now: 0 });
    assertTrue(small.ok && small.payloads.length > 1 && small.payloads.every((p) => Buffer.byteLength(JSON.stringify(p)) <= 8 * 1024), 'limit bajtów paczki dzieli zbiór także przy dużym batchSize');
    const huge = W.planBatches([{ t: 'x'.repeat(20000) }], { maxBatchBytes: 8 * 1024, now: 0 });
    assertTrue(!huge.ok && /większy niż limit/.test(huge.error), 'pojedynczy wiersz ponad limit → błąd przed wysyłką (nic nie wysłano)');
    const many = W.planBatches(Array.from({ length: 300 }, (_, i) => ({ i })), { batchSize: 1, now: 0 });
    assertTrue(!many.ok && /Za dużo paczek/.test(many.error), 'limit liczby paczek');
    const d = W.describe({ enabled: true, url: HOOK, headerName: 'Authorization', batchSize: 500 }, rows);
    assertDeepEqual([d.rows, d.columns, d.batches, d.address, d.headerName], [1234, 2, 3, 'https://hooks.example.com/ionscrape/abc', 'Authorization'], 'podgląd „co zostanie wysłane”: N wierszy, M kolumn, paczki, adres (bez wartości nagłówka)');
  }

  suite('webhook — wysyłka: brak zgody = brak fetch; zgoda → POST, credentials omit, redirect manual, nagłówek');
  {
    const { IS } = loadShared();
    const W = IS.Webhook;
    const cfg = { enabled: true, url: HOOK, headerName: 'Authorization', mode: 'manual', batchSize: 2, configuredAt: 1 };
    const rows = [{ a: 1 }, { a: 2 }, { a: 3 }];
    const f0 = fakeFetch([{ status: 200 }]);
    W.deps.fetch = f0;
    const asked = [];
    const r0 = await W.send({ config: cfg, secret: SECRET, rows, hasPermission: async (o) => (asked.push(o), false) });
    assertDeepEqual([r0.status, r0.reason, f0.calls.length], ['skipped', 'no-permission', 0], 'BRAK zgody → status „pominięto”, ZERO wywołań fetch');
    assertDeepEqual(asked, [HOOK_ORIGIN], 'sprawdzana zgoda na dokładnie ten jeden origin');
    const f1 = fakeFetch([{ status: 200, body: 'odpowiedź serwera z tajemnicą SERWER-SEKRET' }]);
    W.deps.fetch = f1;
    const r1 = await W.send({ config: cfg, secret: SECRET, rows, meta: { recipeName: 'R' }, hasPermission: async () => true, now: 5 });
    assertDeepEqual([r1.status, r1.batches, r1.batchesOk, r1.rowsSent, r1.httpStatus, f1.calls.length], ['ok', 2, 2, 3, 200, 2], 'zgoda → 2 paczki wysłane (HTTP 200)');
    const init = f1.calls[0].init;
    assertDeepEqual([init.method, init.credentials, init.redirect, init.referrerPolicy, init.cache], ['POST', 'omit', 'manual', 'no-referrer', 'no-store'], 'POST, credentials: omit (bez ciasteczek), redirect: manual, no-referrer, no-store');
    assertDeepEqual([init.headers['Content-Type'], init.headers.Authorization], ['application/json', SECRET], 'Content-Type: application/json + własny nagłówek z sekretu');
    assertEqual(f1.calls[0].url, HOOK, 'żądanie na adres użytkownika');
    assertTrue(!JSON.stringify(r1).includes('SERWER-SEKRET') && !JSON.stringify(r1).includes(SECRET), 'wynik NIE zawiera treści odpowiedzi serwera ani nagłówka');
    assertTrue(!JSON.stringify(f1.calls.map((c) => c.body)).includes(SECRET), 'nagłówek nie trafia do treści ładunku');
    const f2 = fakeFetch([{ status: 302, type: 'opaqueredirect' }]);
    W.deps.fetch = f2;
    const r2 = await W.send({ config: cfg, rows, hasPermission: async () => true });
    assertTrue(r2.status === 'error' && f2.calls.length === 1 && /przekierowaniem/.test(r2.message), 'przekierowanie = błąd bez ponowienia i bez podążania');
    const disabled = await W.send({ config: { ...cfg, enabled: false }, rows, hasPermission: async () => true });
    assertEqual(disabled.reason, 'disabled', 'wyłączony webhook — nic nie jest wysyłane');
    const autoOff = await W.send({ config: { ...cfg, mode: 'manual' }, rows, trigger: 'auto', hasPermission: async () => true });
    assertEqual(autoOff.reason, 'not-auto', 'wyzwalacz „auto” bez włączonego trybu automatycznego — pominięty');
    const fBad = fakeFetch([{ status: 200 }]);
    W.deps.fetch = fBad;
    const badUrl = await W.send({ config: { ...cfg, url: 'http://evil.test/x' }, rows, hasPermission: async () => true });
    assertTrue(badUrl.status === 'skipped' && fBad.calls.length === 0, 'adres spoza reguł (http do zwykłej domeny) — brak fetch');
    W.deps.fetch = null;
  }

  suite('webhook — ponowienia z backoffem (ograniczone), bez ponowień dla 4xx, timeout');
  {
    const { IS } = loadShared();
    const W = IS.Webhook;
    const cfg = { enabled: true, url: HOOK, mode: 'manual', batchSize: 10, configuredAt: 1 };
    const waits = [];
    W.deps.sleep = async (ms) => waits.push(ms);
    const f1 = fakeFetch([{ status: 503 }, { status: 502 }, { status: 200 }]);
    W.deps.fetch = f1;
    const r1 = await W.send({ config: cfg, rows: [{ a: 1 }], hasPermission: async () => true });
    assertDeepEqual([r1.status, f1.calls.length, waits], ['ok', 3, [1000, 2000]], '5xx → 2 ponowienia z backoffem 1 s, 2 s → sukces');
    waits.length = 0;
    const f2 = fakeFetch([{ status: 500 }]);
    W.deps.fetch = f2;
    const r2 = await W.send({ config: cfg, rows: [{ a: 1 }], hasPermission: async () => true });
    assertDeepEqual([r2.status, f2.calls.length, r2.httpStatus], ['error', 3, 500], 'limit ponowień: 1 + 2 próby, potem błąd z kodem HTTP');
    const f3 = fakeFetch([{ status: 400 }]);
    W.deps.fetch = f3;
    const r3 = await W.send({ config: cfg, rows: [{ a: 1 }], hasPermission: async () => true });
    assertDeepEqual([r3.status, f3.calls.length], ['error', 1], '4xx → bez ponowień');
    waits.length = 0;
    const f4 = fakeFetch([{ status: 429, headers: { 'Retry-After': '3' } }, { status: 200 }]);
    W.deps.fetch = f4;
    await W.send({ config: cfg, rows: [{ a: 1 }], hasPermission: async () => true });
    assertDeepEqual(waits, [3000], '429 z Retry-After → odczekanie wskazanego czasu');
    const f5 = fakeFetch(() => ({ hang: true }));
    W.deps.fetch = f5;
    const r5 = await W.send({ config: cfg, rows: [{ a: 1 }], hasPermission: async () => true, timeoutMs: 20, maxRetries: 0 });
    assertTrue(r5.status === 'error' && /limit czasu/.test(r5.message), 'timeout (AbortController) → błąd „przekroczono limit czasu”');
    const rows = Array.from({ length: 30 }, (_, i) => ({ i }));
    const f6 = fakeFetch((n) => (n === 2 ? { status: 400 } : { status: 200 }));
    W.deps.fetch = f6;
    const r6 = await W.send({ config: cfg, rows, hasPermission: async () => true });
    assertDeepEqual([r6.status, r6.batchesOk, r6.batches, r6.rowsSent], ['partial', 1, 3, 10], 'błąd drugiej paczki → status „częściowo”, licznik paczek i wierszy');
    W.deps.fetch = null;
    W.deps.sleep = null;
  }

  suite('webhook — testowy ping: jedna paczka { test: true }');
  {
    const { IS } = loadShared();
    const W = IS.Webhook;
    const f = fakeFetch([{ status: 204 }]);
    W.deps.fetch = f;
    const r = await W.send({ config: { enabled: false, url: HOOK }, rows: [{ prawdziwe: 'dane' }], trigger: 'test', hasPermission: async () => true });
    assertTrue(r.status === 'ok' && f.calls.length === 1, 'ping wysłany jako jedna paczka');
    assertDeepEqual([f.calls[0].body.test, f.calls[0].body.rows, f.calls[0].body.run.trigger], [true, [{ test: true }], 'test'], 'ładunek testowy: test=true, wiersz { test: true }, bez prawdziwych danych');
    W.deps.fetch = null;
  }

  suite('webhook — sekret nagłówka: osobny klucz, powiązany z adresem, nie w przepisie/eksporcie/historii');
  {
    const { IS, local } = loadShared();
    const W = IS.Webhook;
    await W.setSecret('r1', HOOK, SECRET);
    assertEqual(await W.getSecret('r1', HOOK), SECRET, 'sekret odczytany dla tego przepisu i adresu');
    assertEqual(await W.getSecret('r1', 'https://inny.example.com/x'), '', 'zmiana adresu → sekret NIE jest dołączany');
    assertEqual(await W.getSecret('r2', HOOK), '', 'inny przepis → brak sekretu');
    assertTrue(!(await W.setSecret('__proto__', HOOK, 'x')), 'odporność na __proto__ jako id');
    await IS.Storage.saveRecipe('a.test', savedRecipe(IS, { enabled: true, url: HOOK, headerName: 'Authorization', mode: 'auto', configuredAt: Date.now() }, { id: 'r1' }));
    const stored = JSON.stringify(local.data.ionscrape_recipes);
    assertTrue(!stored.includes(SECRET) && stored.includes('Authorization'), 'przepis w storage ma nazwę nagłówka, ale NIE wartość');
    const RT = IS.RecipeTransfer;
    const exp = JSON.stringify(RT.buildExport(RT.entriesFromStore(local.data.ionscrape_recipes)));
    assertTrue(!exp.includes(SECRET) && !exp.includes('hooks.example.com') && !exp.includes('Authorization'), 'EKSPORT przepisów: bez adresu webhooka, nazwy i wartości nagłówka');
    const leak = RT.stripForExport({ name: 'x', webhook: { url: HOOK, headerName: 'Authorization' }, headerValue: SECRET, webhookSecret: SECRET });
    assertTrue(!JSON.stringify(leak).includes(SECRET) && leak.webhook.url === '' && leak.webhook.enabled === false, 'eksport zeruje webhook i usuwa przypadkowe pola z sekretem');
    await IS.Storage.deleteRecipe('a.test', 'r1');
    assertTrue(!('r1' in (local.data.ionscrape_webhook_secrets || {})), 'usunięcie przepisu usuwa wartość nagłówka');
    const meta = IS.History.webhookMeta({ status: 'ok', httpStatus: 200, batches: 1, batchesOk: 1, body: 'TREŚĆ', responseText: 'X', secret: SECRET, url: HOOK, message: 'ok' });
    assertTrue(!('body' in meta) && !('responseText' in meta) && !('secret' in meta) && !('url' in meta), 'rekord historii: tylko status/HTTP/paczki/origin/komunikat (biała lista pól)');
  }

  suite('webhook — import przepisów nie przenosi webhooka; schemat v8 (migracja, toRunRecipe)');
  {
    const { IS } = loadShared();
    const RS = IS.RecipeSchema;
    const RT = IS.RecipeTransfer;
    const v7 = RS.normalize({ schemaVersion: 7, name: 'stary', list: { itemSelector: 'li' }, fields: [{ name: 'a', selector: 'b' }] });
    assertDeepEqual([v7.schemaVersion, v7.webhook.enabled, v7.webhook.mode, v7.webhook.url], [10, false, 'manual', ''], 'v7 → v10: webhook dodany jako WYŁĄCZONY');
    const run = RS.toRunRecipe({ ...v7, webhook: { enabled: true, url: HOOK, headerName: 'Authorization', mode: 'auto', configuredAt: 5 } });
    assertDeepEqual([run.webhook.enabled, run.webhook.mode, run.webhook.url, run.webhook.headerName], [true, 'auto', HOOK, 'Authorization'], 'toRunRecipe przekazuje konfigurację webhooka service workerowi');
    assertTrue(!JSON.stringify(run).includes('SUPER-TAJNY'), 'postać uruchomieniowa bez wartości nagłówka');
    const file = JSON.stringify({
      format: 'ionscrape-recipes',
      schemaVersion: 8,
      recipes: [{ hostname: 'a.test', recipe: { name: 'Z pliku', list: { itemSelector: 'li' }, fields: [{ name: 'a', selector: 'b' }], webhook: { enabled: true, url: 'https://atakujacy.example/zbieraj', headerName: 'X-Api-Key', mode: 'auto', configuredAt: Date.now() + 1e9 }, headerValue: 'z-pliku' } }],
    });
    const parsed = RT.parseImport(file);
    const imp = parsed.items[0].recipe;
    assertDeepEqual([imp.webhook.enabled, imp.webhook.url, imp.webhook.headerName, imp.webhook.mode], [false, '', '', 'manual'], 'IMPORT: webhook z pliku zignorowany (pusty, wyłączony, tryb ręczny)');
    assertTrue(!JSON.stringify(imp).includes('atakujacy') && !JSON.stringify(imp).includes('z-pliku'), 'żaden adres ani wartość z pliku nie trafia do przepisu');
    const applied = RT.applyImport({}, parsed);
    assertTrue(!JSON.stringify(applied.all).includes('atakujacy'), 'po zastosowaniu importu webhooka nie ma');
    // Reguła importu: konfiguracja sprzed importu nie działa (np. przepis nadpisany importem ze starym webhookiem w szkicu).
    const stale = RS.normalize({ ...imp, webhook: { enabled: true, url: HOOK, mode: 'auto', configuredAt: imp.importedAt - 1000 } });
    assertDeepEqual([stale.webhook.enabled, stale.webhook.mode], [false, 'manual'], 'webhook skonfigurowany PRZED importem → wyłączony (wymaga ponownej konfiguracji)');
    const fresh = RS.normalize({ ...imp, webhook: { enabled: true, url: HOOK, mode: 'auto', configuredAt: imp.importedAt + 1000 } });
    assertTrue(fresh.webhook.enabled && fresh.webhook.mode === 'auto', 'ponowna konfiguracja po imporcie — działa');
  }

  suite('webhook w tle — wysyłka automatyczna po przebiegu, zgoda tylko sprawdzana (harmonogram nie prosi), historia');
  {
    // (a) tryb automatyczny + zgoda → POST po „done”, wynik w historii (bez treści odpowiedzi).
    const browser = createFakeBrowser({ pages: () => listPage(['A1', 'A2']), granted: [ORIGIN, HOOK_ORIGIN] });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const f = fakeFetch([{ status: 200, body: 'TREŚĆ-Z-SERWERA' }]);
    IS.Webhook.deps.fetch = f;
    await IS.Webhook.setSecret('r-wh', HOOK, SECRET);
    await IS.Storage.saveRecipe('sklep.test', savedRecipe(IS, { enabled: true, url: HOOK, headerName: 'Authorization', mode: 'auto', configuredAt: Date.now() }, { schedule: { enabled: true, every: 1, unit: 'hours' } }));
    await IS.Scheduler.syncAll();
    await browser.fireAlarm('ionscrape-schedule:r-wh');
    await waitFor(async () => {
      const h = await IS.History.listRuns();
      return h.length && h[0].webhook && h[0].webhook.status !== 'sending';
    }, 6000);
    await IS.TaskRunner.idle();
    const h = (await IS.History.listRuns())[0];
    assertEqual(h.source, 'schedule', 'przebieg z harmonogramu');
    assertEqual(f.calls.length, 1, 'jedna paczka POST po zakończonym przebiegu');
    const body = f.calls[0].body;
    assertDeepEqual([body.schema, body.run.trigger, body.run.source, body.batch.totalRows, body.rows.map((r) => r.tytul)], ['ionscrape-webhook/1', 'auto', 'schedule', 2, ['A1', 'A2']], 'ładunek: schema, wyzwalacz auto, wiersze przebiegu');
    assertEqual(f.calls[0].init.headers.Authorization, SECRET, 'nagłówek dołączony z osobnego klucza storage');
    assertDeepEqual([h.webhook.status, h.webhook.httpStatus, h.webhook.batches, h.webhook.trigger, h.webhook.origin], ['ok', 200, 1, 'auto', 'https://hooks.example.com'], 'historia: status, HTTP, paczki, wyzwalacz, origin');
    const histJson = JSON.stringify(browser.local.data.ionscrape_history_index) + JSON.stringify(Object.entries(browser.local.data).filter(([k]) => k.startsWith('ionscrape_task')));
    assertTrue(!histJson.includes('TREŚĆ-Z-SERWERA') && !histJson.includes(SECRET), 'historia i zadania: BEZ treści odpowiedzi i BEZ nagłówka');
    assertTrue(!browser.stats.permissionRequests.length, 'service worker NIE prosił o żadną zgodę');
    cleanup();
  }
  {
    // (b) brak zgody na origin webhooka: harmonogram NIE prosi o zgodę, brak fetch, dane zostają lokalnie.
    const browser = createFakeBrowser({ pages: () => listPage(['B1']), granted: [ORIGIN] });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const f = fakeFetch([{ status: 200 }]);
    IS.Webhook.deps.fetch = f;
    await IS.Storage.saveRecipe('sklep.test', savedRecipe(IS, { enabled: true, url: HOOK, mode: 'auto', configuredAt: Date.now() }, { schedule: { enabled: true, every: 1, unit: 'hours' } }));
    await IS.Scheduler.syncAll();
    await browser.fireAlarm('ionscrape-schedule:r-wh');
    await waitFor(async () => {
      const h = await IS.History.listRuns();
      return h.length && h[0].webhook && h[0].webhook.status !== 'sending';
    }, 6000);
    await IS.TaskRunner.idle();
    const h = (await IS.History.listRuns())[0];
    assertEqual(f.calls.length, 0, 'BRAK zgody → ZERO żądań na webhook');
    assertDeepEqual(browser.stats.permissionRequests, [], 'harmonogram NIGDY nie prosi o zgodę (brak permissions.request)');
    assertDeepEqual([h.status, h.rowCount, h.webhook.status, h.webhook.reason], ['done', 1, 'skipped', 'no-permission'], 'przebieg udany, dane w historii, wysyłka pominięta z jasnym statusem');
    assertTrue(/Brak zgody/.test(h.webhook.message), 'komunikat „brak zgody” w historii');
    cleanup();
  }
  {
    // (c) tryb ręczny (domyślny) i webhook wyłączony → nic nie jest wysyłane z tła.
    const browser = createFakeBrowser({ pages: () => listPage(['C1']), granted: [ORIGIN, HOOK_ORIGIN] });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const f = fakeFetch([{ status: 200 }]);
    IS.Webhook.deps.fetch = f;
    for (const [id, wh] of [['r-man', { enabled: true, url: HOOK, mode: 'manual', configuredAt: Date.now() }], ['r-off', { enabled: false, url: HOOK, mode: 'auto', configuredAt: Date.now() }]]) {
      await IS.Storage.saveRecipe('sklep.test', savedRecipe(IS, wh, { id }));
      await browser.sendToBackground({ type: IS.MSG.RECIPE_RUN_NOW, hostname: 'sklep.test', recipeId: id });
    }
    await waitFor(async () => (await IS.History.listRuns()).length === 2, 6000);
    await IS.TaskRunner.idle();
    assertEqual(f.calls.length, 0, 'tryb ręczny i webhook wyłączony — brak wysyłki automatycznej');
    assertTrue((await IS.History.listRuns()).every((r) => r.webhook === null), 'historia bez wpisu o wysyłce');
    cleanup();
  }
  {
    // (d) przebieg nieudany/odrzucony nie jest wysyłany.
    const browser = createFakeBrowser({ pages: () => listPage(['D1']), granted: [HOOK_ORIGIN] });
    const { IS, cleanup } = loadServiceWorker(browser, FAST_CONFIG);
    const f = fakeFetch([{ status: 200 }]);
    IS.Webhook.deps.fetch = f;
    await IS.Storage.saveRecipe('sklep.test', savedRecipe(IS, { enabled: true, url: HOOK, mode: 'auto', configuredAt: Date.now() }));
    await browser.sendToBackground({ type: IS.MSG.RECIPE_RUN_NOW, hostname: 'sklep.test', recipeId: 'r-wh' });
    await waitFor(async () => (await IS.History.listRuns()).length === 1, 6000);
    await IS.TaskRunner.idle();
    assertDeepEqual([(await IS.History.listRuns())[0].status, f.calls.length], ['blocked', 0], 'przebieg „zablokowany” (brak zgody na domenę) — nic nie trafia na webhook');
    cleanup();
  }

  suite('webhook — panel: konfiguracja, zgoda z gestu, sekret osobno, ręczna wysyłka z podglądem');
  {
    const { bootPopup } = require('./popup.test');
    const requests = [];
    let grant = true;
    const ctx = await bootPopup({});
    const { P, window: Wn, mock } = ctx;
    mock.api.permissions.request = (perms, cb) => {
      requests.push(perms.origins);
      cb(grant);
    };
    const contains = [];
    mock.api.permissions.contains = (perms, cb) => {
      contains.push(perms.origins);
      cb(grant);
    };
    const f = fakeFetch([{ status: 200 }]);
    Wn.IonScrape.Webhook.deps.fetch = f;
    const els = P.els;
    assertTrue(!!els.whDetails && !els.whEnabled.checked && !els.whAuto.checked, 'sekcja Webhook w kroku 5: domyślnie wyłączona, automat wyłączony');
    assertTrue(/Wyjątek od zasady/.test(els.whDetails.textContent) && /BEZ szyfrowania/.test(els.whDetails.textContent), 'ostrzeżenia: wyjątek prywatności i nieszyfrowany storage');
    els.whEnabled.checked = true;
    els.whUrl.value = 'http://example.com/hook';
    await P.onWebhookSave();
    assertTrue(/http:\/\/ jest dozwolone wyłącznie/.test(els.whStatus.textContent) && !requests.length, 'http:// do zwykłej domeny odrzucone w UI, bez prośby o zgodę');
    els.whUrl.value = HOOK;
    els.whHeaderName.value = 'Authorization';
    els.whHeaderValue.value = SECRET;
    await P.onWebhookSave();
    assertDeepEqual(requests, [[HOOK_ORIGIN]], 'zapis z włączonym webhookiem → chrome.permissions.request na JEDEN origin (gest kliknięcia)');
    assertDeepEqual([P.state.recipe.webhook.enabled, P.state.recipe.webhook.url, P.state.recipe.webhook.headerName, P.state.recipe.webhook.mode], [true, HOOK, 'Authorization', 'manual'], 'konfiguracja w przepisie (tryb ręczny)');
    assertTrue(!JSON.stringify(P.state.recipe).includes(SECRET) && !JSON.stringify(mock.storage.session).includes(SECRET), 'wartość nagłówka NIE trafia do przepisu ani do szkicu (storage.session)');
    assertEqual(mock.storage.local.ionscrape_webhook_secrets[P.state.recipe.id].value, SECRET, 'wartość nagłówka w osobnym kluczu chrome.storage.local');
    assertEqual(els.whHeaderValue.value, '', 'pole wartości nagłówka czyszczone po zapisie (nie jest wyświetlana ponownie)');
    assertTrue(els.btnWhSend.disabled, '„Wyślij” nieaktywne bez wyników');
    P.state.job = { jobId: 'j', status: 'done', finished: true, rows: [{ tytul: 'X', cena: 1 }, { tytul: 'Y', cena: 2 }], historyId: null };
    await P.renderWebhookForm();
    assertTrue(/Zostanie wysłane: 2 wiersze, 2 kolumny, 1 paczka/.test(els.whPreview.textContent) && /hooks\.example\.com\/ionscrape\/abc/.test(els.whPreview.textContent) && /Authorization/.test(els.whPreview.textContent), 'podgląd: N wierszy, M kolumn, paczki, adres, nazwa nagłówka');
    assertTrue(!els.whPreview.textContent.includes(SECRET) && !Wn.document.body.innerHTML.includes(SECRET), 'wartość nagłówka nigdzie nie jest wyświetlana');
    assertTrue(!els.btnWhSend.disabled, '„Wyślij” aktywne po przebiegu');
    requests.length = 0;
    await P.onWebhookSend();
    assertDeepEqual([requests.length, f.calls.length, f.calls[0].init.headers.Authorization, f.calls[0].body.rows.length], [1, 1, SECRET, 2], 'ręczna wysyłka: zgoda (z gestu) → POST z nagłówkiem i wierszami');
    assertTrue(/wysłano/.test(els.whStatus.textContent), 'status wysyłki w panelu');
    grant = false;
    await P.onWebhookSend();
    assertEqual(f.calls.length, 1, 'odmowa zgody → brak żądania');
    assertTrue(/Nie udzielono zgody/.test(els.whStatus.textContent), 'komunikat o braku zgody');
    grant = true;
    await P.onWebhookPing();
    assertTrue(f.calls.length === 2 && f.calls[1].body.test === true, 'testowy ping tylko po kliknięciu');
    els.whAuto.checked = true;
    await P.onWebhookSave();
    assertEqual(P.state.recipe.webhook.mode, 'auto', 'przełącznik automatyczny włącza tryb „auto”');
    assertTrue(/AUTOMATYCZNIE/.test(Wn.document.querySelector('#wh-details').textContent) && /bez pytania/.test(Wn.document.querySelector('#wh-auto-warn').textContent), 'ostrzeżenie przy przełączniku automatycznym');
    await P.onWebhookRemove();
    assertTrue(!P.state.recipe.webhook.url && !(P.state.recipe.id in (mock.storage.local.ionscrape_webhook_secrets || {})), '„Usuń webhook” czyści konfigurację i wartość nagłówka');
    Wn.IonScrape.Webhook.deps.fetch = null;
    ctx.cleanup();
  }

  suite('webhook — Ustawienia: lista webhooków, wyłączenie, cofnięcie zgody, znaczek w whiteliście');
  {
    const { bootOptions } = require('./options.test');
    const now = Date.now();
    const ctx = await bootOptions({
      ionscrape_domains: { 'hooks.example.com': { origin: HOOK_ORIGIN, grantedAt: now, active: true }, 'sklep.test': { origin: ORIGIN, grantedAt: now, active: true } },
      ionscrape_recipes: {
        'sklep.test': [{ id: 'r1', name: 'Z webhookiem', startUrl: BASE, list: { itemSelector: 'li' }, fields: [{ name: 'a', selector: 'b' }], webhook: { enabled: true, url: HOOK, headerName: 'Authorization', mode: 'auto', configuredAt: now } }],
      },
      ionscrape_webhook_secrets: { r1: { url: HOOK, value: SECRET } },
    });
    const { doc } = ctx;
    const removed = [];
    globalThis.chrome.permissions.remove = (p, cb) => {
      removed.push(p.origins);
      cb(true);
    };
    const row = doc.querySelector('.ion-webhook-row[data-recipe-id="r1"]');
    assertTrue(!!row && /Z webhookiem/.test(row.textContent) && /hooks\.example\.com\/ionscrape\/abc/.test(row.textContent) && /automatycznie/.test(row.textContent), 'lista webhooków: przepis, adres, tryb');
    assertTrue(!doc.body.innerHTML.includes(SECRET) && /Authorization: ••••/.test(row.textContent), 'wartość nagłówka zamaskowana');
    const domainRow = [...doc.querySelectorAll('.ion-domain-row')].find((r) => r.textContent.includes('hooks.example.com'));
    assertTrue(!!domainRow && !!domainRow.querySelector('.ion-badge.webhook'), 'Whitelist Manager oznacza origin webhooka znaczkiem „webhook”');
    row.querySelector('.btn-wh-toggle').click();
    await new Promise((r) => setTimeout(r, 40));
    assertDeepEqual([ctx.local.data.ionscrape_recipes['sklep.test'][0].webhook.enabled, ctx.local.data.ionscrape_recipes['sklep.test'][0].webhook.mode], [false, 'manual'], '„Wyłącz” wyłącza webhook (i tryb automatyczny)');
    doc.querySelector('.ion-webhook-row[data-recipe-id="r1"] .btn-wh-revoke').click();
    await new Promise((r) => setTimeout(r, 40));
    assertDeepEqual(removed, [[HOOK_ORIGIN]], '„Cofnij zgodę” → chrome.permissions.remove na origin webhooka');
    assertEqual(ctx.local.data.ionscrape_domains['hooks.example.com'].active, false, 'whitelist: domena webhooka oznaczona jako cofnięta');
    doc.querySelector('.ion-webhook-row[data-recipe-id="r1"] .btn-wh-delete').click();
    await new Promise((r) => setTimeout(r, 40));
    assertTrue(!ctx.local.data.ionscrape_recipes['sklep.test'][0].webhook.url && !('r1' in ctx.local.data.ionscrape_webhook_secrets), '„Usuń” czyści webhook i wartość nagłówka');
    assertTrue(/Żaden przepis/.test(doc.getElementById('webhooks-list').textContent), 'lista pusta po usunięciu');
    ctx.cleanup();
  }

  suite('webhook — spójność komunikatu prywatności (README, manifest, panel)');
  {
    const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
    const popupJs = fs.readFileSync(path.join(ROOT, 'popup/popup.js'), 'utf8');
    assertTrue(!/Zero komunikacji z jakimkolwiek serwerem/.test(popupJs), 'bramka prywatności w panelu nie twierdzi już „zero komunikacji” bez wyjątków');
    assertTrue(/r\.jina\.ai/.test(popupJs) && /webhook/.test(popupJs), 'bramka wymienia oba wyjątki: r.jina.ai i webhook');
    assertTrue(/ionscrape-webhook\/1/.test(readme) && /webhook/i.test(readme.split('## ✨ Funkcje')[0]), 'README: format ładunku i wyjątek webhooka w sekcji Prywatność');
    assertTrue(!/Zero serwerów/.test(manifest.description), 'opis w manifeście bez „Zero serwerów” bez wyjątków');
    check(true, 'manifest bez nowych uprawnień (sprawdza tests/permissions.test.js)');
  }
};
