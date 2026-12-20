/*
 * Testy zrzutów ekranu i druku/PDF:
 *  - czysta matematyka kafelków i sklejania (shared/screenshot.js):
 *    przesunięcia, ostatni niepełny kadr, podział na wiele PNG, ramki;
 *  - orkiestrator capture() na atrapach (captureVisibleTab i <canvas> nie
 *    istnieją w jsdom): limit częstotliwości, ponowienia, brak dostępu,
 *    przerwanie — i ZAWSZE finish() (przywrócenie strony);
 *  - PRAWDZIWE pliki content scriptu w jsdom (content/screenshot.js,
 *    content/print.js): koniec infinite scroll i limity, ukrywanie i
 *    przywracanie fixed/sticky oraz stylów także po błędzie, druk strony
 *    i elementu (window.print zamockowane).
 */
const fs = require('fs');
const path = require('path');
const { suite, assertEqual, assertDeepEqual, assertTrue, loadContentScripts, CONTENT_FILES } = require('./helpers');

const ROOT = path.join(__dirname, '..');

function loadShared() {
  const win = {};
  new Function('window', 'self', fs.readFileSync(path.join(ROOT, 'shared/screenshot.js'), 'utf8'))(win, win);
  return win.IonScrape.Screenshot;
}

// Atrapa przewijania okna w jsdom (scrollTo/scrollY/scrollHeight nie są
// zaimplementowane): wysokość dokumentu może rosnąć „po doładowaniu”.
function fakeWindowScroll(window, { height = 3000, viewW = 1000, viewH = 800, onScroll } = {}) {
  const st = { x: 0, y: 0, height, width: viewW, calls: [] };
  const de = window.document.documentElement;
  Object.defineProperty(de, 'scrollHeight', { configurable: true, get: () => st.height });
  Object.defineProperty(de, 'scrollWidth', { configurable: true, get: () => st.width });
  Object.defineProperty(de, 'clientHeight', { configurable: true, get: () => viewH });
  Object.defineProperty(de, 'clientWidth', { configurable: true, get: () => viewW });
  Object.defineProperty(window, 'scrollX', { configurable: true, get: () => st.x });
  Object.defineProperty(window, 'scrollY', { configurable: true, get: () => st.y });
  Object.defineProperty(window, 'innerWidth', { configurable: true, get: () => viewW + 15 });
  Object.defineProperty(window, 'innerHeight', { configurable: true, get: () => viewH });
  window.scrollTo = (a, b) => {
    const x = typeof a === 'object' ? a.left : a;
    const y = typeof a === 'object' ? a.top : b;
    st.x = Math.max(0, Math.min(x || 0, st.width - viewW));
    st.y = Math.max(0, Math.min(y || 0, st.height - viewH));
    st.calls.push(st.y);
    if (onScroll) onScroll(st);
  };
  return st;
}

function boxOf(el, { scrollH, clientH, scrollW, clientW, rect }) {
  if (scrollH !== undefined) Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => scrollH });
  if (clientH !== undefined) Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => clientH });
  Object.defineProperty(el, 'scrollWidth', { configurable: true, get: () => scrollW || clientW || 0 });
  Object.defineProperty(el, 'clientWidth', { configurable: true, get: () => clientW || 0 });
  if (rect) el.getBoundingClientRect = () => ({ ...rect, right: rect.left + rect.width, bottom: rect.top + rect.height, x: rect.left, y: rect.top });
}

// Atrapy wejścia/wyjścia orkiestratora.
function makeIo(geo, opts = {}) {
  const log = { scrolls: [], captures: 0, ops: [], canvases: [], saved: [], finished: 0, times: [] };
  let clock = 0;
  const maxY = opts.maxScrollY !== undefined ? opts.maxScrollY : geo.clip.h - geo.view.h;
  const io = {
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    prepare: async () => geo,
    preload: opts.preload || null,
    scrollTo: async (x, y) => {
      const actual = { x: 0, y: Math.min(y, Math.max(0, maxY)) };
      log.scrolls.push(actual.y);
      return actual;
    },
    finish: async () => {
      log.finished++;
    },
    captureVisible: async () => {
      log.times.push(clock);
      if (opts.failWith && log.captures < (opts.failTimes || 1)) {
        log.captures++;
        throw new Error(opts.failWith);
      }
      log.captures++;
      return `kadr-${log.captures}`;
    },
    decode: async (d) => ({ width: (geo.topInnerWidth || geo.view.w) * (opts.dpr || 2), height: geo.view.h * (opts.dpr || 2), image: d }),
    createCanvas: (w, h) => {
      const c = { w, h, ops: [] };
      log.canvases.push(c);
      return {
        getContext: () => ({ drawImage: (img, ...args) => c.ops.push({ img, args }) }),
        toBlob: async () => ({ blobOf: c }),
      };
    },
    save: async (blob, name) => log.saved.push({ name, canvas: blob.blobOf }),
    shouldStop: opts.shouldStop,
  };
  return { io, log };
}

module.exports = async function run() {
  const S = loadShared();

  suite('zrzut — dzielenie na kafelki (przesunięcia, ostatni niepełny kadr)');
  {
    const { tiles, truncated } = S.computeTiles({ x: 0, y: 0, w: 1000, h: 2500 }, { x: 0, y: 0, w: 1000, h: 1000 }, { x: 0, y: 0 }, 80);
    assertEqual(tiles.length, 3, 'strona 2500 px przy viewporcie 1000 px = 3 kadry');
    assertDeepEqual(tiles.map((t) => t.y), [0, 1000, 2000], 'kolejne kadry przesunięte o wysokość viewportu');
    assertDeepEqual(tiles.map((t) => t.h), [1000, 1000, 500], 'ostatni kadr jest niepełny (500 px)');
    assertTrue(!truncated, 'bez obcięcia przy limicie 80 kadrów');

    // Ostatni kadr: przeglądarka przewinie najwyżej do 1500 (2500−1000),
    // więc fragment 2000–2500 leży w DOLNEJ połowie viewportu.
    const geo = { clip: { x: 0, y: 0, w: 1000, h: 2500 }, view: { x: 0, y: 0, w: 1000, h: 1000 }, viewOffset: { x: 0, y: 0 } };
    const plan = S.planParts(1000, 2500, 2, {});
    const ops = S.tileDrawOps(tiles[2], { x: 0, y: 1500 }, geo, 2, plan);
    assertEqual(ops.length, 1, 'ostatni kadr → jedna operacja rysowania');
    assertDeepEqual(
      [ops[0].sy, ops[0].sh, ops[0].dy, ops[0].dh],
      [1000, 1000, 4000, 1000],
      'ostatni niepełny kadr: źródło od 500 px CSS (×2 dpr), cel od 2000 px CSS'
    );

    const grid = S.computeTiles({ x: 0, y: 0, w: 2500, h: 1500 }, { x: 0, y: 0, w: 1000, h: 1000 }, null, 80);
    assertEqual(grid.tiles.length, 6, 'szeroki obszar (np. tabela) → kafelki także w poziomie (3×2)');
    assertDeepEqual(grid.tiles.filter((t) => t.row === 0).map((t) => t.w), [1000, 1000, 500], 'ostatnia kolumna niepełna');
    const lim = S.computeTiles({ x: 0, y: 0, w: 1000, h: 50000 }, { x: 0, y: 0, w: 1000, h: 1000 }, null, 4);
    assertTrue(lim.truncated && lim.tiles.length === 4, 'limit liczby kadrów obcina zrzut i to sygnalizuje');

    const off = S.computeTiles({ x: 0, y: 300, w: 400, h: 900 }, { x: 50, y: 0, w: 400, h: 500 }, { x: 0, y: 100 }, 80);
    assertDeepEqual(off.tiles.map((t) => t.scrollY), [200, 700], 'viewOffset (obszar częściowo poza ekranem) koryguje docelowe przewinięcie');
  }

  suite('zrzut — limit płótna: podział na wiele plików PNG');
  {
    const single = S.planParts(1000, 5000, 2, {});
    assertEqual(single.parts.length, 1, '10 000 px urządzenia mieści się w jednym płótnie');
    const multi = S.planParts(1000, 20000, 2, {});
    assertEqual(multi.parts.length, 3, '40 000 px urządzenia (dpr 2) → 3 pliki przy limicie 16 384 px');
    assertTrue(multi.parts.every((p) => p.canvasH <= 16384), 'żadna część nie przekracza 16 384 px wysokości');
    assertDeepEqual(multi.parts.map((p) => p.y), [0, 8192, 16384], 'części przylegają do siebie bez przerw');
    assertEqual(multi.parts.reduce((s, p) => s + p.h, 0), 20000, 'suma wysokości części = cały zrzut');
    const wide = S.planParts(10000, 1000, 2, {});
    assertTrue(wide.outScale < 2 && wide.parts[0].canvasW <= 16384, 'za szeroki obszar: skala zmniejszona, by szerokość zmieściła się w limicie');
    const area = S.planParts(4000, 20000, 2, { maxCanvasArea: 8000 * 4000 });
    assertTrue(area.parts.every((p) => p.canvasW * p.canvasH <= 8000 * 4000), 'limit pola płótna (pamięć) też dzieli na części');

    // Kafelek na granicy części → rysowany do obu plików.
    const geo = { clip: { x: 0, y: 0, w: 1000, h: 20000 }, view: { x: 0, y: 0, w: 1000, h: 1000 }, viewOffset: { x: 0, y: 0 } };
    const ops = S.tileDrawOps({ x: 0, y: 8000, w: 1000, h: 1000 }, { x: 0, y: 8000 }, geo, 2, multi);
    assertEqual(ops.length, 2, 'kafelek przecinający granicę części → dwie operacje');
    assertDeepEqual([ops[0].part, ops[0].dy, ops[0].dh, ops[1].part, ops[1].dy, ops[1].dh], [0, 16000, 384, 1, 0, 1616], 'przesunięcia po obu stronach granicy');
    assertDeepEqual(S.lastTileForParts(S.computeTiles(geo.clip, geo.view, null, 80).tiles, multi, geo.clip), [8, 16, 19], 'część zapisywana zaraz po ostatnim przecinającym ją kadrze (oszczędność pamięci)');

    // dpr 1,25: kolejne kadry muszą stykać się co do piksela (bez szwów/nakładek).
    const g125 = { clip: { x: 0, y: 0, w: 1001, h: 2999 }, view: { x: 0, y: 0, w: 1001, h: 777 }, viewOffset: { x: 0, y: 0 } };
    const p125 = S.planParts(1001, 2999, 1.25, {});
    const t125 = S.computeTiles(g125.clip, g125.view, null, 80).tiles;
    const ops125 = t125.flatMap((t) => S.tileDrawOps(t, { x: 0, y: Math.min(t.scrollY, 2999 - 777) }, g125, 1.25, p125));
    const seamless = ops125.every((o, i) => i === 0 || o.dy === ops125[i - 1].dy + ops125[i - 1].dh);
    assertTrue(seamless, 'ułamkowy dpr (1,25): kadry stykają się bez 1-px szwów i nakładek');
    assertEqual(ops125[ops125.length - 1].dy + ops125[ops125.length - 1].dh, p125.parts[0].canvasH, 'ostatni kadr kończy się dokładnie na dole płótna');

    assertEqual(S.partFilename('tytul', 0, 1), 'tytul.png', 'jeden plik — bez numeru');
    assertDeepEqual([0, 1, 2].map((i) => S.partFilename('tytul', i, 3)), ['tytul-01.png', 'tytul-02.png', 'tytul-03.png'], 'kilka plików — numeracja z zerami');
  }

  suite('zrzut — ramki: przycięcie do prostokąta <iframe> w viewporcie karty');
  {
    const g = { clip: { x: 0, y: 0, w: 600, h: 3000 }, view: { x: 0, y: 0, w: 600, h: 400 }, viewOffset: { x: 0, y: 0 } };
    const low = S.composeFrameGeometry(g, { x: 100, y: 700, w: 600, h: 400 }, { x: 0, y: 0, w: 1000, h: 800 });
    assertDeepEqual(low.view, { x: 100, y: 700, w: 600, h: 100 }, 'ramka wystająca poza dół ekranu: tylko widoczna część');
    const high = S.composeFrameGeometry(g, { x: 100, y: -100, w: 600, h: 400 }, { x: 0, y: 0, w: 1000, h: 800 });
    assertDeepEqual([high.view.y, high.view.h, high.viewOffset.y], [0, 300, 100], 'ramka ucięta u góry: viewOffset o ukrytą część');
  }

  suite('zrzut — orkiestrator: sklejanie, limit częstotliwości, ponowienia');
  {
    const geo = { clip: { x: 0, y: 0, w: 1000, h: 2500 }, view: { x: 0, y: 0, w: 1000, h: 1000 }, viewOffset: { x: 0, y: 0 }, topInnerWidth: 1000, canScroll: true, title: 'Tytuł' };
    const { io, log } = makeIo(geo);
    const res = await S.capture(io, { filenameBase: 'tytul' });
    assertEqual(log.captures, 3, '3 kadry captureVisibleTab');
    assertDeepEqual(log.scrolls, [0, 1000, 1500], 'ostatnie przewinięcie obcięte przez przeglądarkę (1500)');
    assertDeepEqual(res.files, ['tytul.png'], 'jeden plik PNG z nazwą z tytułu');
    assertEqual(log.canvases.length, 1, 'jedno płótno');
    assertDeepEqual([log.canvases[0].w, log.canvases[0].h], [2000, 5000], 'płótno w pikselach urządzenia (dpr 2)');
    assertEqual(log.canvases[0].ops[2].args.join(','), '0,1000,2000,1000,0,4000,2000,1000', 'ostatni kadr przycięty i doklejony na dole');
    const gaps = log.times.slice(1).map((tm, i) => tm - log.times[i]);
    assertTrue(gaps.every((g2) => g2 >= S.DEFAULTS.minIntervalMs), `odstęp między kadrami ≥ ${S.DEFAULTS.minIntervalMs} ms (limit 2 wywołania/s)`);
    assertEqual(log.finished, 1, 'finish() po zakończeniu (przywrócenie strony)');
  }
  {
    const geo = { clip: { x: 0, y: 0, w: 1000, h: 20000 }, view: { x: 0, y: 0, w: 1000, h: 1000 }, viewOffset: { x: 0, y: 0 }, topInnerWidth: 1000, canScroll: true };
    const { io, log } = makeIo(geo);
    const res = await S.capture(io, { filenameBase: 'dluga', limits: { maxHeight: 50000 } });
    assertDeepEqual(res.files, ['dluga-01.png', 'dluga-02.png', 'dluga-03.png'], 'bardzo długa strona → kilka plików PNG z numeracją');
    assertDeepEqual(log.saved.map((s) => s.canvas.h), [16384, 16384, 7232], 'wysokości plików w limicie płótna');
  }
  {
    const geo = { clip: { x: 0, y: 0, w: 1000, h: 1500 }, view: { x: 0, y: 0, w: 1000, h: 1000 }, viewOffset: { x: 0, y: 0 }, topInnerWidth: 1000, canScroll: true };
    const { io, log } = makeIo(geo, { failWith: 'This request exceeds the MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND quota.', failTimes: 1 });
    const res = await S.capture(io, { filenameBase: 'x' });
    assertEqual(res.frames, 2, 'przekroczenie limitu częstotliwości → ponowienie i sukces');
    assertEqual(log.captures, 3, 'jedno dodatkowe wywołanie (retry)');
  }
  {
    const geo = { clip: { x: 0, y: 0, w: 1000, h: 1500 }, view: { x: 0, y: 0, w: 1000, h: 1000 }, viewOffset: { x: 0, y: 0 }, topInnerWidth: 1000, canScroll: true };
    const { io, log } = makeIo(geo, { failWith: 'Either the \'<all_urls>\' or \'activeTab\' permission is required.', failTimes: 99 });
    let err = null;
    try {
      await S.capture(io, {});
    } catch (e) {
      err = e;
    }
    assertEqual(err && err.code, 'no-access', 'brak activeTab → błąd „no-access” (panel pokaże, co kliknąć)');
    assertEqual(log.captures, 1, 'błąd dostępu nie jest ponawiany');
    assertEqual(log.finished, 1, 'finish() także po błędzie');
  }
  {
    const geo = { clip: { x: 0, y: 0, w: 1000, h: 5000 }, view: { x: 0, y: 0, w: 1000, h: 1000 }, viewOffset: { x: 0, y: 0 }, topInnerWidth: 1000, canScroll: true };
    let n = 0;
    const { io, log } = makeIo(geo, { shouldStop: () => n++ >= 2 });
    let err = null;
    try {
      await S.capture(io, {});
    } catch (e) {
      err = e;
    }
    assertTrue(err && err.code === 'cancelled' && log.finished === 1 && log.saved.length === 0, 'przerwanie przez użytkownika: brak pliku, strona przywrócona');
  }
  {
    // Ramka cross-origin BEZ zgody: bez przewijania, tylko widoczny fragment.
    const geo = { clip: { x: 0, y: 0, w: 600, h: 400 }, view: { x: 100, y: 700, w: 600, h: 100 }, viewOffset: { x: 0, y: 0 }, topInnerWidth: 1000, canScroll: false };
    const { io, log } = makeIo(geo);
    const res = await S.capture(io, { filenameBase: 'ramka' });
    assertTrue(log.scrolls.length === 0 && res.frames === 1, 'ramka bez content scriptu: jeden kadr, zero przewijania');
    assertDeepEqual(log.canvases[0].ops[0].args, [200, 1400, 1200, 200, 0, 0, 1200, 200], 'kadr przycięty do prostokąta ramki (metoda pikselowa)');
  }
  {
    const geo = { clip: { x: 0, y: 0, w: 1000, h: 40000 }, view: { x: 0, y: 0, w: 1000, h: 1000 }, viewOffset: { x: 0, y: 0 }, topInnerWidth: 1000, canScroll: true };
    const { io } = makeIo(geo);
    const res = await S.capture(io, { limits: { maxHeight: 3000 } });
    assertTrue(res.truncated === 'max-height' && res.frames === 3, 'maks. wysokość obcina zrzut (3 kadry zamiast 40)');
    const { io: io2 } = makeIo(geo);
    const res2 = await S.capture(io2, { limits: { maxFrames: 2, maxHeight: 100000 } });
    assertTrue(res2.truncated === 'max-frames' && res2.frames === 2 && res2.height === 4000, 'limit kadrów obcina zrzut, a wynik ma tylko pokrytą wysokość');
  }

  suite('zrzut — koniec infinite scroll (decyzja i limity)');
  {
    const d = (st, l) => S.preloadDecision(st, { preloadStableRounds: 2, preloadMaxSteps: 10, maxHeight: 10000, ...(l || {}) });
    assertEqual(d({ height: 3000, lastHeight: 2000, stable: 1, steps: 3, atBottom: true }).action, 'continue', 'wysokość urosła → dalej (licznik stabilności zerowany)');
    assertEqual(d({ height: 3000, lastHeight: 3000, stable: 0, steps: 3, atBottom: true }).stable, 1, 'na dole bez wzrostu → licznik stabilności +1');
    assertEqual(d({ height: 3000, lastHeight: 3000, stable: 1, steps: 3, atBottom: true }).reason, 'stable', 'drugi raz bez wzrostu na dole → koniec („stable”)');
    assertEqual(d({ height: 3000, lastHeight: 3000, stable: 1, steps: 3, atBottom: false }).action, 'continue', 'w połowie strony brak wzrostu nie kończy');
    assertEqual(d({ height: 3000, lastHeight: 2000, stable: 0, steps: 10, atBottom: true }).reason, 'max-steps', 'limit kroków');
    assertEqual(d({ height: 12000, lastHeight: 9000, stable: 0, steps: 2, atBottom: true }).reason, 'max-height', 'limit wysokości');
  }

  // ---------------- Prawdziwe pliki content scriptu ----------------

  const HTML = `<header id="hdr" style="position: fixed; top: 0; visibility: visible">Belka</header>
    <nav id="nav" style="position: sticky; top: 0">Menu</nav>
    <div id="cookie" style="position: fixed; bottom: 0">Cookies</div>
    <main id="main"><p>Treść</p>
      <div id="list" style="overflow-y: auto; height: 300px"><div id="row">wiersz</div><div id="stick" style="position: sticky; top: 0">nagłówek listy</div></div>
      <section id="card"><span id="inner">karta</span></section>
    </main>
    <div id="modal" style="position: fixed; top: 10px"><div id="box" style="overflow: auto">w modalu</div></div>`;

  suite('zrzut (content) — ukrywanie i przywracanie fixed/sticky');
  {
    const { window, IonScrape: IS } = loadContentScripts(HTML, CONTENT_FILES);
    const $ = (id) => window.document.getElementById(id);
    const css = (id) => $(id).style.cssText;
    const before = ['hdr', 'nav', 'cookie', 'stick', 'modal'].map(css);
    const guard = IS.Shot.createStyleGuard();
    const hidden = IS.Shot.hideFixedAndSticky(guard, null);
    assertEqual(hidden, 5, 'ukryte wszystkie elementy fixed i sticky (także sticky wewnątrz listy)');
    assertEqual($('hdr').style.getPropertyValue('visibility'), 'hidden', 'fixed ukryty (visibility)');
    assertEqual($('hdr').style.getPropertyPriority('visibility'), 'important', 'z !important — wygrywa ze stylami strony');
    assertEqual($('main').getAttribute('style'), null, 'zwykłe elementy nietknięte');
    guard.restore();
    assertDeepEqual(['hdr', 'nav', 'cookie', 'stick', 'modal'].map(css), before, 'po restore() style inline identyczne jak przed zrzutem');
    assertEqual($('hdr').style.getPropertyValue('visibility'), 'visible', 'wartość ustawiona przez stronę wraca (nie jest kasowana)');

    const g2 = IS.Shot.createStyleGuard();
    IS.Shot.hideFixedAndSticky(g2, $('box'));
    assertEqual($('modal').style.getPropertyValue('visibility'), '', 'przodek celu (przypięty modal) NIE jest ukrywany');
    assertEqual($('hdr').style.getPropertyValue('visibility'), 'hidden', 'pozostałe fixed — ukryte');
    g2.set($('main'), 'opacity', '0.5');
    g2.set($('main'), 'opacity', '0');
    g2.restore();
    assertEqual($('main').getAttribute('style'), null, 'element bez atrybutu style wraca bez atrybutu (także po wielokrotnym nadpisaniu)');
  }

  suite('zrzut (content) — wybór celu: przewijany element, element, ramka');
  {
    const { window, IonScrape: IS } = loadContentScripts(HTML, CONTENT_FILES);
    const $ = (id) => window.document.getElementById(id);
    fakeWindowScroll(window, { height: 3000 });
    boxOf($('list'), { scrollH: 1200, clientH: 300, clientW: 500, rect: { left: 100, top: -50, width: 500, height: 300 } });
    IS.Shot.setPicked($('row'));
    const t1 = IS.Shot.resolveTarget({ target: 'picked' });
    assertTrue(t1.type === 'element' && t1.el === $('list'), 'wskazany wiersz → zrzut przewijanego kontenera (lista)');
    IS.Shot.setPicked($('inner'));
    boxOf($('card'), { rect: { left: 0, top: 400, width: 600, height: 200 } });
    const t2 = IS.Shot.resolveTarget({ target: 'picked' });
    assertTrue(t2.type === 'clip' && t2.el === $('inner'), 'element bez przewijania → przewijamy dokument i przycinamy kadr');
    assertEqual(IS.Shot.resolveTarget({ target: 'context' }).error, 'no-context-target', 'bez kliknięcia prawym — czytelny błąd');
    assertEqual(IS.Shot.resolveTarget({ target: 'context', preferDocument: true }).type, 'document', 'w ramce bez celu kliknięcia → cała ramka');
    IS.Shot.setContextTarget($('row').firstChild);
    assertEqual(IS.Shot.resolveTarget({ target: 'context' }).el, $('list'), 'kliknięcie prawym w tekst wiersza → przewijana lista');

    // Geometria przewijanego elementu częściowo nad górną krawędzią ekranu.
    $('list').scrollIntoView = () => {};
    IS.Shot.setPicked($('row'));
    const geo = IS.Shot.prepare({ target: 'picked' });
    assertDeepEqual([geo.view.y, geo.view.h, geo.viewOffset.y], [0, 250, 50], 'element ucięty u góry: widoczne 250 px, viewOffset 50');
    assertDeepEqual([geo.clip.h, geo.canScroll, geo.preload], [1200, true, true], 'zrzut obejmuje całą treść kontenera (1200 px)');
    IS.Shot.finish();
    assertTrue(!IS.Shot.hasSession(), 'finish() kończy sesję');
    assertEqual(IS.Shot.finish().restored, false, 'finish() jest idempotentne');
  }

  suite('zrzut (content) — przywrócenie stylów i przewinięcia po błędzie w trakcie');
  {
    const { window, IonScrape: IS } = loadContentScripts(HTML, CONTENT_FILES);
    const $ = (id) => window.document.getElementById(id);
    const st = fakeWindowScroll(window, { height: 2600 });
    window.scrollTo(0, 700);
    const styleBefore = $('hdr').style.cssText;
    // Orkiestrator z panelu + PRAWDZIWY content script; kadr nr 2 zawodzi.
    let shots = 0;
    let duringHidden = null;
    const io = {
      sleep: async () => {},
      prepare: async () => IS.Shot.prepare({ target: 'page' }),
      scrollTo: (x, y) => IS.Shot.scrollTo(x, y, 0),
      finish: async () => IS.Shot.finish(),
      captureVisible: async () => {
        shots++;
        duringHidden = $('hdr').style.getPropertyValue('visibility');
        if (shots >= 2) throw new Error('Tab was closed');
        return 'kadr';
      },
      decode: async () => ({ width: 2030, height: 1600 }),
      createCanvas: () => ({ getContext: () => ({ drawImage() {} }), toBlob: async () => ({}) }),
      save: async () => {},
    };
    let err = null;
    try {
      await S.capture(io, { limits: { preload: false, captureRetries: 0, minIntervalMs: 0 } });
    } catch (e) {
      err = e;
    }
    assertEqual(duringHidden, 'hidden', 'w trakcie zrzutu fixed jest ukryty');
    assertTrue(err && err.code === 'capture-failed', 'błąd kadru przerywa zrzut');
    assertEqual($('hdr').style.cssText, styleBefore, 'po błędzie style fixed/sticky przywrócone');
    assertEqual(window.document.documentElement.getAttribute('style'), null, 'scroll-behavior przywrócony (html bez atrybutu style)');
    assertEqual(st.y, 700, 'po błędzie przywrócona pierwotna pozycja przewinięcia');
  }

  suite('zrzut (content) — doładowanie infinite scroll: koniec i limity');
  {
    const { window, IonScrape: IS } = loadContentScripts('<p>a</p>', CONTENT_FILES);
    let growths = 3;
    const st = fakeWindowScroll(window, {
      height: 2000,
      onScroll: (s) => {
        // Strona dopisuje 1000 px treści, gdy dojedziemy do dołu (3 razy).
        if (s.y + 800 >= s.height - 2 && growths > 0) {
          growths--;
          setTimeout(() => {
            s.height += 1000;
          }, 5);
        }
      },
    });
    const res = await IS.Shot.preloadScroller(IS.Shot.documentScroller(), { preloadPauseMs: 15, preloadStableRounds: 2, preloadMaxSteps: 50, maxHeight: 100000 });
    assertEqual(res.reason, 'stable', 'koniec, gdy wysokość przestała rosnąć');
    assertEqual(res.contentH, 5000, 'doładowano całą treść (2000 + 3×1000 px)');
    assertTrue(st.calls.some((y) => y > 0 && y < 1200), 'przewijanie po drodze (kroki co viewport — leniwe obrazki w środku też się ładują)');
  }
  {
    const { window, IonScrape: IS } = loadContentScripts('<p>a</p>', CONTENT_FILES);
    fakeWindowScroll(window, {
      height: 2000,
      onScroll: (s) => {
        if (s.y + 800 >= s.height - 2) setTimeout(() => (s.height += 1000), 1);
      },
    });
    const steps = await IS.Shot.preloadScroller(IS.Shot.documentScroller(), { preloadPauseMs: 10, preloadMaxSteps: 4, maxHeight: 1e9 });
    assertEqual(steps.reason, 'max-steps', 'nieskończona strona: zatrzymanie na limicie kroków');
    const { window: w2, IonScrape: IS2 } = loadContentScripts('<p>a</p>', CONTENT_FILES);
    fakeWindowScroll(w2, {
      height: 2000,
      onScroll: (s) => {
        if (s.y + 800 >= s.height - 2) setTimeout(() => (s.height += 3000), 1);
      },
    });
    const h = await IS2.Shot.preloadScroller(IS2.Shot.documentScroller(), { preloadPauseMs: 10, preloadMaxSteps: 100, maxHeight: 8000 });
    assertEqual(h.reason, 'max-height', 'nieskończona strona: zatrzymanie na limicie wysokości');
  }

  suite('zrzut (content) — lokalizacja ramki (token i adres)');
  {
    const { window, IonScrape: IS } = loadContentScripts(
      '<iframe id="f1" src="https://inna.test/embed?x=1"></iframe><iframe id="f2" src="https://trzecia.test/a"></iframe>',
      CONTENT_FILES
    );
    const $ = (id) => window.document.getElementById(id);
    fakeWindowScroll(window, { height: 800 });
    boxOf($('f2'), { clientW: 300, clientH: 200, rect: { left: 20, top: 40, width: 304, height: 204 } });
    Object.defineProperty($('f2'), 'clientLeft', { get: () => 2 });
    Object.defineProperty($('f2'), 'clientTop', { get: () => 2 });
    const byUrl = await IS.Shot.locateFrame({ url: 'https://trzecia.test/a' });
    assertDeepEqual(byUrl.box, { x: 22, y: 42, w: 300, h: 200 }, 'ramka bez content scriptu odnaleziona po adresie; prostokąt bez ramki CSS');
    const byKey = IS.Shot.findFrameByUrl('https://inna.test/embed?x=2');
    assertEqual(byKey, $('f1'), 'dopasowanie po originie i ścieżce, gdy zmienił się query string');

    boxOf($('f1'), { clientW: 500, clientH: 300, rect: { left: 0, top: 300, width: 500, height: 300 } });
    const pending = IS.Shot.locateFrame({ token: 'tok-1', hideFixed: true, timeoutMs: 500 });
    window.dispatchEvent(new window.MessageEvent('message', { data: { __ionscrapeFrameToken: 'tok-1' }, source: $('f1').contentWindow }));
    const byToken = await pending;
    assertTrue(byToken.found && byToken.box.y === 300 && byToken.box.w === 500, 'ramka z content scriptem odnaleziona po tokenie (event.source = contentWindow, działa cross-origin)');
    IS.Shot.finish();
  }

  suite('druk (content) — cała strona: doładowanie, rozwinięcie, przywrócenie');
  {
    const { window, IonScrape: IS } = loadContentScripts(HTML, CONTENT_FILES);
    const $ = (id) => window.document.getElementById(id);
    fakeWindowScroll(window, { height: 1600 });
    boxOf($('list'), { scrollH: 1200, clientH: 300, clientW: 500, rect: { left: 0, top: 0, width: 500, height: 300 } });
    window.scrollTo(0, 400);
    const styles = () => ['hdr', 'nav', 'list', 'modal'].map((id) => $(id).style.cssText).concat([window.document.body.getAttribute('style')]);
    const before = styles();
    let during = null;
    window.print = () => {
      during = {
        hdr: $('hdr').style.getPropertyValue('visibility'),
        listOverflow: $('list').style.getPropertyValue('overflow-y'),
        listHeight: $('list').style.getPropertyValue('height'),
        listMax: $('list').style.getPropertyValue('max-height'),
        scrollY: window.scrollY,
      };
    };
    const res = await IS.Print.run({ target: 'page', preload: true, limits: { preloadPauseMs: 5, preloadStableRounds: 1 } });
    assertTrue(res.ok && during, 'window.print() wywołane');
    assertEqual(during.hdr, 'hidden', 'podczas druku fixed/sticky ukryte');
    assertDeepEqual([during.listOverflow, during.listHeight, during.listMax], ['visible', 'auto', 'none'], 'przewijany kontener rozwinięty (overflow/height/max-height)');
    assertEqual(during.scrollY, 0, 'druk od początku strony');
    assertDeepEqual(styles(), before, 'po zamknięciu okna druku style wracają do oryginału');
    assertEqual(window.scrollY, 400, 'pozycja przewinięcia przywrócona');

    window.print = () => {
      throw new Error('anulowano');
    };
    let err = null;
    try {
      await IS.Print.run({ target: 'page', preload: false });
    } catch (e) {
      err = e;
    }
    assertTrue(err && /anulowano/.test(err.message), 'błąd w window.print() jest przekazany dalej');
    assertDeepEqual(styles(), before, 'style przywrócone także po błędzie/anulowaniu druku');
  }

  suite('druk (content) — element: tymczasowy @media print');
  {
    const { window, IonScrape: IS } = loadContentScripts(HTML, CONTENT_FILES);
    const $ = (id) => window.document.getElementById(id);
    fakeWindowScroll(window, { height: 1600 });
    boxOf($('list'), { scrollH: 1200, clientH: 300, clientW: 500, rect: { left: 0, top: 0, width: 500, height: 300 } });
    IS.Shot.setPicked($('list'));
    const listCss = $('list').style.cssText;
    let during = null;
    window.print = () => {
      const style = window.document.getElementById(IS.Print.STYLE_ID);
      during = {
        css: style ? style.textContent : '',
        target: $('list').hasAttribute(IS.Print.ATTR_TARGET),
        path: $('main').hasAttribute(IS.Print.ATTR_PATH),
        sibling: $('card').hasAttribute(IS.Print.ATTR_PATH),
        overflow: $('list').style.getPropertyValue('overflow-y'),
      };
    };
    const res = await IS.Print.run({ target: 'picked' });
    assertTrue(res.ok, 'druk wskazanego elementu');
    assertTrue(/@media print/.test(during.css) && /display: none !important/.test(during.css), 'wstrzyknięty styl @media print ukrywa resztę strony');
    assertTrue(during.target && during.path && !during.sibling, 'cel i jego przodkowie oznaczeni, rodzeństwo nie (zostanie ukryte)');
    assertEqual(during.overflow, 'visible', 'przewijany element drukowany w całości');
    assertTrue(!window.document.getElementById(IS.Print.STYLE_ID), 'po druku styl usunięty');
    assertTrue(!window.document.querySelector(`[${IS.Print.ATTR_TARGET}],[${IS.Print.ATTR_PATH}]`), 'po druku znaczniki usunięte');
    assertEqual($('list').style.cssText, listCss, 'styl elementu przywrócony');

    window.print = () => {
      throw new Error('błąd druku');
    };
    try {
      await IS.Print.run({ target: 'picked' });
    } catch {
      /* oczekiwane */
    }
    assertTrue(!window.document.getElementById(IS.Print.STYLE_ID) && !window.document.querySelector(`[${IS.Print.ATTR_TARGET}]`), 'po błędzie druku styl i znaczniki też usunięte');
    const none = await IS.Print.run({ target: 'context' });
    assertEqual(none.error, 'no-context-target', 'druk z menu bez znanego celu kliknięcia → czytelny błąd zamiast druku całości');
  }
};
