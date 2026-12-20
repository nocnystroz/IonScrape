/*
 * Podsłuch odpowiedzi JSON (v0.1.40): PRAWDZIWY shared/netHook.js
 * (funkcja wstrzykiwana do MAIN world) + content/netCapture.js (odbiornik
 * w content scripcie). Hook trafia na stronę jsdom DOKŁADNIE tak, jak robi
 * to chrome.scripting.executeScript({ func, args }) — jako tekst funkcji
 * z argumentami JSON (sprawdza też, że funkcja jest samowystarczalna).
 * Strona ma własne (atrapowe) fetch i XMLHttpRequest, żeby sprawdzić, że
 * jej zachowanie się NIE zmienia.
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const { suite, assertEqual, assertDeepEqual, assertTrue, check } = require('./helpers');

const ROOT = path.join(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Atrapy fetch/Response/XHR zdefiniowane W KONTEKŚCIE strony (jak natywne).
const PAGE_NET = `
  window.__calls = [];
  window.__routes = {};
  window.FakeResponse = function (body, o) {
    o = o || {};
    this._body = body;
    this._o = o;
    this.status = o.status || 200;
    this.ok = this.status >= 200 && this.status < 300;
    this.url = o.url || '';
    this.type = o.type || 'basic';
    this._used = false;
    this.clones = 0;
    var h = {};
    Object.keys(o.headers || {}).forEach(function (k) { h[k.toLowerCase()] = String(o.headers[k]); });
    this.headers = { get: function (k) { k = String(k).toLowerCase(); return Object.prototype.hasOwnProperty.call(h, k) ? h[k] : null; } };
  };
  Object.defineProperty(FakeResponse.prototype, 'bodyUsed', { get: function () { return this._used; } });
  FakeResponse.prototype.clone = function () {
    if (this._o.cloneThrows) throw new TypeError('clone failed');
    this.clones++;
    return new FakeResponse(this._body, this._o);
  };
  FakeResponse.prototype.text = function () {
    if (this._used) return Promise.reject(new TypeError('body used'));
    this._used = true;
    return Promise.resolve(this._body);
  };
  FakeResponse.prototype.json = function () { return this.text().then(JSON.parse); };
  window.__nativeFetch = function fetch(input, init) {
    var url = typeof input === 'string' ? input : input.url;
    window.__calls.push({ url: url, init: init || null });
    var r = window.__routes[new URL(url, location.href).pathname];
    if (!r) return Promise.reject(new TypeError('Failed to fetch'));
    var o = Object.assign({ url: new URL(url, location.href).href }, r.o || {});
    return Promise.resolve(new FakeResponse(r.body, o));
  };
  window.fetch = window.__nativeFetch;

  window.__xhrRoutes = {};
  class XMLHttpRequest extends EventTarget {
    constructor() { super(); this.readyState = 0; this.responseType = ''; this.status = 0; this._h = {}; }
    open(m, u) { this._m = m; this._u = u; this.readyState = 1; }
    setRequestHeader(k, v) { (this._sent = this._sent || {})[k] = v; }
    send(body) {
      var self = this;
      setTimeout(function () {
        var r = window.__xhrRoutes[new URL(self._u, location.href).pathname] || { status: 0, body: '' };
        self.status = r.status;
        self._h = {};
        Object.keys(r.headers || {}).forEach(function (k) { self._h[k.toLowerCase()] = r.headers[k]; });
        if (self.responseType === 'json') self.response = r.body ? JSON.parse(r.body) : null;
        else { self.responseText = r.body; self.response = r.body; }
        self.responseURL = new URL(self._u, location.href).href;
        self.readyState = 4;
        if (self.onreadystatechange) self.onreadystatechange();
        if (self.onload) self.onload();
        self.dispatchEvent(new Event('load'));
        self.dispatchEvent(new Event('loadend'));
      }, 1);
    }
    getResponseHeader(k) { k = String(k).toLowerCase(); return Object.prototype.hasOwnProperty.call(this._h, k) ? this._h[k] : null; }
  }
  window.XMLHttpRequest = XMLHttpRequest;
  window.__NativeXHR = XMLHttpRequest;
  window.__nativeOpen = XMLHttpRequest.prototype.open;
  window.__nativeSend = XMLHttpRequest.prototype.send;
`;

const CONTENT = ['shared/messaging.js', 'shared/structuredData.js', 'shared/netHook.js', 'shared/endpointSource.js', 'content/netCapture.js'];

function makePage() {
  const dom = new JSDOM('<!doctype html><p>sklep</p>', { runScripts: 'outside-only', url: 'https://sklep.test/lista' });
  const w = dom.window;
  w.eval(PAGE_NET);
  for (const f of CONTENT) w.eval(fs.readFileSync(path.join(ROOT, f), 'utf8'));
  const IS = w.IonScrape;
  // Jak chrome.scripting.executeScript({ func, args, world: 'MAIN' }).
  const inject = (func, args) => w.eval(`(${func.toString()})(${args.map((a) => JSON.stringify(a)).join(',')})`);
  return { w, IS, NH: IS.NetHook, NC: IS.NetCapture, inject };
}

module.exports = async function run() {
  suite('podsłuch JSON — hook fetch: zachowanie strony bez zmian, klon, filtr content-type');
  const { w, NH, NC, inject } = makePage();
  const token = NH.makeToken(require('crypto').webcrypto);
  assertTrue(NH.TOKEN_RE.test(token), 'token jednorazowy (losowy, 32 znaki)');
  check(!/\beval\s*\(|new\s+Function\s*\(/.test(NH.mainWorldHook.toString()), 'hook nie używa eval/new Function');

  w.__routes['/api/items'] = { body: '{"items":[{"id":1,"name":"A"},{"id":2,"name":"B"}],"total":2}', o: { headers: { 'Content-Type': 'application/json; charset=utf-8' } } };
  w.__routes['/strona.html'] = { body: '<html>{"a":1}</html>', o: { headers: { 'Content-Type': 'text/html' } } };
  w.__routes['/plain'] = { body: '  [1,2,3]', o: { headers: { 'Content-Type': 'text/plain' } } };
  w.__routes['/plain-text'] = { body: 'zwykły tekst', o: { headers: { 'Content-Type': 'text/plain' } } };
  w.__routes['/sse'] = { body: 'data: {"a":1}', o: { headers: { 'Content-Type': 'text/event-stream' } } };
  w.__routes['/duzy'] = { body: '{"x":1}', o: { headers: { 'Content-Type': 'application/json', 'Content-Length': String(50 * 1024 * 1024) } } };
  w.__routes['/clone-bad'] = { body: '{"ok":1}', o: { headers: { 'Content-Type': 'application/json' }, cloneThrows: true } };
  w.__routes['/proto'] = { body: '{"__proto__":{"polluted":"tak"},"a":{"constructor":{"prototype":{"polluted":"tak"}}},"b":2}', o: { headers: { 'Content-Type': 'application/json' } } };
  w.__routes['/opaque'] = { body: '{"o":1}', o: { headers: { 'Content-Type': 'application/json' }, type: 'opaque' } };

  assertTrue(NC.arm(token).ok, 'content script uzbrojony tokenem (przed wstrzyknięciem hooka)');
  const res = inject(NH.mainWorldHook, [token, { maxBytes: 2 * 1024 * 1024, bufferMax: 50, sniff: true }]);
  assertTrue(res && res.ok && res.fetch && res.xhr, 'hook zainstalowany (fetch + XHR)');
  assertTrue(w.fetch !== w.__nativeFetch, 'window.fetch opakowany');
  assertTrue(!NC.status().hook, 'hook czeka na sygnał „pull” (bez niego nic nie wysyła)');
  NC.pull(); // panel: NET_STATUS { pull: true } zaraz po wstrzyknięciu
  await sleep(5);
  assertTrue(!!NC.status().hook, 'content script odebrał „hello” hooka (token zgodny)');

  {
    // Strona: fetch z nagłówkiem autoryzacji i ciałem POST.
    const resp = await w.eval(`fetch('/api/items', { method: 'POST', headers: { Authorization: 'Bearer SEKRET-TOKEN', Cookie: 'sid=COOKIE' }, body: '{"haslo":"tajne-cialo"}' })`);
    assertTrue(resp instanceof w.FakeResponse && resp.clones === 1, 'strona dostaje ORYGINALNĄ odpowiedź; wtyczka czyta klon');
    const data = await resp.json();
    assertEqual(data.total, 2, 'strona normalnie czyta ciało odpowiedzi (klon nie zużywa oryginału)');
    assertEqual(w.__calls[w.__calls.length - 1].init.headers.Authorization, 'Bearer SEKRET-TOKEN', 'żądanie strony przekazane bez zmian (te same opcje)');
    await sleep(10);
    const list = NC.list();
    assertEqual(list.length, 1, 'przechwycono odpowiedź JSON');
    const e = list[0];
    assertDeepEqual([e.method, e.status, e.url, e.api, e.summary.kind, e.summary.count], ['POST', 200, 'https://sklep.test/api/items', 'fetch', 'object', 2], 'metoda, status, URL absolutny, podsumowanie');
    assertTrue(e.size > 0 && typeof e.durationMs === 'number' && e.contentType.includes('json'), 'rozmiar, czas, content-type');
    const full = JSON.stringify(NC.get(e.id));
    assertTrue(!full.includes('SEKRET-TOKEN') && !full.includes('COOKIE') && !full.includes('tajne-cialo'), 'BRAK nagłówków autoryzacyjnych, ciasteczek i ciała żądania w zapisie');
    assertEqual(NC.get(e.id).json.items[1].name, 'B', 'pełny JSON w pamięci (do drzewa w panelu)');
  }

  {
    await w.eval(`fetch('/strona.html').then(r => r.text())`);
    await w.eval(`fetch('/plain').then(r => r.text())`);
    await w.eval(`fetch('/plain-text').then(r => r.text())`);
    await w.eval(`fetch('/sse')`);
    const rej = await w.eval(`fetch('/nie-ma').then(() => 'ok', (e) => 'odrzucone: ' + e.message)`);
    assertEqual(rej, 'odrzucone: Failed to fetch', 'błąd sieci strony przekazany bez zmian (obietnica odrzucona jak natywnie)');
    const badClone = await w.eval(`fetch('/clone-bad').then(r => r.json())`);
    assertEqual(badClone.ok, 1, 'wyjątek przy klonowaniu nie psuje żądania strony');
    await w.eval(`fetch('/opaque')`);
    await sleep(10);
    const urls = NC.list().map((x) => x.url.replace('https://sklep.test', ''));
    assertTrue(!urls.includes('/strona.html'), 'text/html nie jest przechwytywany');
    assertTrue(urls.includes('/plain'), 'text/plain wyglądający na JSON — przechwycony („sniff”)');
    assertTrue(!urls.includes('/plain-text'), 'text/plain bez JSON — pominięty');
    assertTrue(!urls.includes('/sse'), 'text/event-stream (SSE) nigdy nie jest czytany');
    assertTrue(!urls.includes('/opaque'), 'odpowiedź „opaque” pominięta');
  }

  suite('podsłuch JSON — XHR (onload strony nietknięty, responseType json)');
  {
    w.__xhrRoutes['/api/xhr'] = { status: 200, body: '{"rows":[1,2]}', headers: { 'Content-Type': 'application/json' } };
    w.__xhrRoutes['/api/img'] = { status: 200, body: 'xx', headers: { 'Content-Type': 'image/png' } };
    const out = await w.eval(`new Promise((resolve) => {
      const x = new XMLHttpRequest();
      x.open('GET', '/api/xhr');
      x.setRequestHeader('Authorization', 'Bearer XHR-SEKRET');
      x.onload = () => resolve('onload:' + x.responseText);
      x.send();
    })`);
    assertEqual(out, 'onload:{"rows":[1,2]}', 'onload i responseText strony bez zmian');
    await w.eval(`new Promise((resolve) => { const x = new XMLHttpRequest(); x.responseType = 'json'; x.open('GET', '/api/xhr'); x.onload = () => resolve(x.response.rows.length); x.send(); })`);
    await w.eval(`new Promise((resolve) => { const x = new XMLHttpRequest(); x.open('GET', '/api/img'); x.onload = resolve; x.send(); })`);
    await sleep(10);
    const xhrs = NC.list().filter((x) => x.api === 'xhr');
    assertEqual(xhrs.length, 2, 'dwie odpowiedzi XHR JSON (tekst i responseType json); obrazek pominięty');
    assertTrue(!JSON.stringify(xhrs).includes('XHR-SEKRET'), 'nagłówek Authorization z XHR nie trafia do zapisu');
  }

  suite('podsłuch JSON — limity, obcięcie, prototyp');
  {
    await w.eval(`fetch('/duzy')`);
    await w.eval(`fetch('/proto')`);
    await sleep(10);
    const big = NC.list().find((x) => x.url.endsWith('/duzy'));
    assertTrue(big && big.truncated && !big.hasBody, 'odpowiedź > limitu: wpis z oznaczeniem „obcięta”, bez treści (strona działa dalej)');
    const proto = NC.list().find((x) => x.url.endsWith('/proto'));
    const pj = NC.get(proto.id).json;
    assertTrue(!Object.prototype.hasOwnProperty.call(pj, '__proto__') && !Object.prototype.hasOwnProperty.call(pj.a, 'constructor') && pj.b === 2, '__proto__/constructor usunięte z przechwyconego JSON-a');
    assertEqual({}.polluted, undefined, 'prototyp procesu nie zanieczyszczony');
    assertEqual(w.eval('({}).polluted'), undefined, 'prototyp strony nie zanieczyszczony');

    // Magazyn: limit liczby wpisów i łącznego rozmiaru.
    const S = w.IonScrape.NetHook.createStore({ maxEntries: 3, maxTotalBytes: 25 });
    const mk = (i, body) => ({ hookId: i, api: 'fetch', method: 'GET', url: `https://a.test/${i}`, status: 200, contentType: 'application/json', size: body.length, durationMs: 1, startedAt: 1, truncated: false, body, preview: '' });
    for (let i = 1; i <= 5; i++) S.add(mk(i, `{"n":${i},"pad":"xxxx"}`));
    assertEqual(S.size, 3, 'maks. liczba wpisów — najstarsze usuwane');
    assertTrue(S.list().filter((x) => x.evicted).length >= 1 && S.totalBytes <= 25, 'limit łącznego rozmiaru — treść najstarszych usunięta z oznaczeniem');
    assertEqual(S.add({ ...mk(9, 'nie json'), contentType: 'text/plain' }), null, 'zgadywany typ bez JSON — odrzucony');
  }

  suite('podsłuch JSON — token: wiadomości bez tokenu / z cudzym tokenem / spreparowane odrzucone');
  {
    const before = NC.list().length;
    const fake = (name, detail) => w.document.dispatchEvent(new w.CustomEvent(name, { detail }));
    const entry = { id: 99, api: 'fetch', method: 'GET', url: 'https://sklep.test/falszywy', status: 200, contentType: 'application/json', size: 2, durationMs: 1, startedAt: 1, truncated: false, body: '{"fake":1}', preview: '' };
    fake(`ionscrape-net-${token}`, JSON.stringify({ v: 1, kind: 'entry', payload: entry })); // bez tokenu w treści
    fake(`ionscrape-net-${token}`, JSON.stringify({ v: 1, token: 'X'.repeat(32), kind: 'entry', payload: entry })); // cudzy token
    fake('ionscrape-net-', JSON.stringify({ v: 1, token, kind: 'entry', payload: entry })); // zła nazwa zdarzenia
    fake(`ionscrape-net-${token}`, { v: 1, token, kind: 'entry', payload: entry }); // obiekt zamiast tekstu
    fake(`ionscrape-net-${token}`, JSON.stringify({ v: 1, token, kind: 'entry', payload: { ...entry, url: 'javascript:alert(1)' } }));
    fake(`ionscrape-net-${token}`, JSON.stringify({ v: 1, token, kind: 'entry', payload: { ...entry, method: 'HACK' } }));
    fake(`ionscrape-net-${token}`, '{to nie json');
    assertEqual(NC.list().length, before, 'żadna fałszywa wiadomość nie trafiła do listy');
    assertTrue(NC.status().stats.rejectedMessages >= 6, 'odrzucone wiadomości policzone');
    const v = NH.validateMessage({ v: 1, token, kind: 'entry', payload: { ...entry, url: 'https://u:p@sklep.test/x', extra: '<script>' } }, token);
    assertTrue(v.ok && v.payload.url === 'https://sklep.test/x' && !('extra' in v.payload), 'walidacja: tylko dozwolone pola, bez danych logowania w URL');
  }

  suite('podsłuch JSON — bufor przy wczesnym wstrzyknięciu (przeładowanie) i ponowne uzbrojenie');
  {
    const p2 = makePage();
    p2.w.__routes['/early'] = { body: '{"wczesny":true}', o: { headers: { 'Content-Type': 'application/json' } } };
    const tok2 = p2.NH.makeToken(require('crypto').webcrypto);
    p2.inject(p2.NH.mainWorldHook, [tok2, {}]); // hook PRZED content scriptem (jak injectImmediately)
    await p2.w.eval(`fetch('/early')`);
    await sleep(5);
    assertEqual(p2.NC.list().length, 0, 'przed uzbrojeniem nic nie dociera do content scriptu');
    p2.NC.arm(tok2); // content script po załadowaniu: pull → hello + bufor
    await sleep(5);
    assertEqual(p2.NC.list().length, 1, 'bufor hooka przekazany po uzbrojeniu (żądanie z ładowania strony)');
    const again = p2.inject(p2.NH.mainWorldHook, [tok2, {}]);
    assertTrue(again.reused, 'ponowne wstrzyknięcie nie instaluje drugiego hooka');
  }

  suite('podsłuch JSON — wyłączenie przywraca oryginalne fetch/XHR (albo zostawia no-op)');
  {
    const n0 = NC.list().length;
    const r = inject(NH.mainWorldStop, [token]);
    assertTrue(r.ok && r.restored, 'stop: przywrócono oryginały');
    assertTrue(w.fetch === w.__nativeFetch, 'window.fetch === oryginał strony');
    assertTrue(w.XMLHttpRequest.prototype.open === w.__nativeOpen && w.XMLHttpRequest.prototype.send === w.__nativeSend, 'XHR.prototype.open/send === oryginały');
    await w.eval(`fetch('/api/items')`);
    await sleep(10);
    assertEqual(NC.list().length, n0, 'po wyłączeniu nic nie jest przechwytywane');

    // Strona opakowała fetch PO hooku → stop nie może go zdjąć — no-op.
    const p3 = makePage();
    const tok3 = p3.NH.makeToken(require('crypto').webcrypto);
    p3.NC.arm(tok3);
    p3.inject(p3.NH.mainWorldHook, [tok3, {}]);
    p3.w.eval(`const inner = window.fetch; window.fetch = function () { window.__wrapped = (window.__wrapped || 0) + 1; return inner.apply(this, arguments); };`);
    p3.w.__routes['/x'] = { body: '{"a":1}', o: { headers: { 'Content-Type': 'application/json' } } };
    const wrongStop = p3.inject(p3.NH.mainWorldStop, ['Z'.repeat(32)]);
    assertEqual(wrongStop.ok, false, 'stop z cudzym tokenem odrzucony (strona nie wyłączy hooka wtyczki)');
    const r3 = p3.inject(p3.NH.mainWorldStop, [tok3]);
    assertTrue(r3.ok && r3.restored === false, 'stop, gdy strona sama opakowała fetch: zgłoszone „no-op do przeładowania”');
    const data = await p3.w.eval(`fetch('/x').then(r => r.json())`);
    await sleep(5);
    assertDeepEqual([data.a, p3.w.__wrapped, p3.NC.list().length], [1, 1, 0], 'opakowanie strony działa dalej, hook przepuszcza bez kopiowania');
  }
};

module.exports.PAGE_NET = PAGE_NET;
