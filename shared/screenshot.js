/*
 * IonScrape — zrzut ekranu całej przewijanej strony, przewijanego elementu
 * lub ramki (<iframe>) METODĄ PIKSELOWĄ: przewijanie + kolejne kadry
 * chrome.tabs.captureVisibleTab + sklejanie na <canvas>.
 *
 * Gdzie co działa:
 *  - ten plik: czysta matematyka kafelków/części oraz orkiestrator capture()
 *    — uruchamiany W PANELU (strona rozszerzenia, ma <canvas>, Blob i
 *    shared/export/download.js). NIE w service workerze;
 *  - content/screenshot.js: przewijanie, doładowanie treści (infinite
 *    scroll), ukrywanie position:fixed/sticky i przywracanie stylów — na
 *    stronie (w ramce), której dotyczy zrzut.
 *
 * Bez uprawnienia `debugger`: captureVisibleTab „widzi” piksele całej karty,
 * także ramek z innych domen (cross-origin), więc kadr przycinamy do
 * prostokąta ramki liczonego w ramce głównej. Przewijanie WNĘTRZA ramki
 * wymaga content scriptu w niej, czyli zgody na domenę tej ramki.
 *
 * Układ współrzędnych (wszystko w pikselach CSS, dopiero rysowanie mnoży
 * przez skalę kadru = szerokość obrazu / innerWidth ramki głównej, co
 * uwzględnia devicePixelRatio i powiększenie strony):
 *  - „treść” = współrzędne w przewijanym obszarze (dokument albo element);
 *  - clip  = prostokąt treści, który ma trafić do pliku;
 *  - view  = gdzie w VIEWPORCIE KARTY widać przewijany obszar (bez paska
 *            przewijania);
 *  - viewOffset = o ile lewy-górny róg `view` jest przesunięty względem
 *            krawędzi obszaru przewijania (gdy element/ramka jest częściowo
 *            poza ekranem). Przy przewinięciu `s` w lewym-górnym rogu view
 *            widać punkt treści s + viewOffset.
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};
  // Napisy UI (shared/strings.js; leniwie — moduł bywa ładowany bez niego w testach).
  const tr = (k, ...a) => (global.IonScrape && global.IonScrape.t ? global.IonScrape.t(k, ...a) : k);

  const DEFAULTS = {
    maxFrames: 80, // twardy limit liczby kadrów (captureVisibleTab)
    maxHeight: 30000, // maks. wysokość zrzutu w px CSS (dłuższe są obcinane)
    maxCanvasDim: 16384, // limit boku <canvas> w Chrome (ok. 16 tys. px)
    maxCanvasArea: 16384 * 8192, // limit pola jednego płótna (pamięć)
    minIntervalMs: 600, // MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND = 2
    captureRetries: 3,
    retryBaseMs: 700,
    preload: true,
    preloadPauseMs: 600, // pauza na lazy-load przy doładowaniu
    preloadMaxSteps: 60,
    preloadStableRounds: 2,
    settleMs: 120, // po przewinięciu: chwila na odmalowanie / leniwe obrazki
  };

  class ShotError extends Error {
    constructor(code, message) {
      super(message || code);
      this.code = code;
    }
  }

  // ---------------- Czysta matematyka ----------------

  // Kafelki pokrywające clip; każdy ma pożądane przewinięcie (scrollX/Y)
  // i prostokąt treści, który z niego bierzemy. Przeglądarka i tak obetnie
  // przewinięcie do maksimum, więc ostatni (niepełny) kadr bierzemy z dolnej
  // części viewportu — tileDrawOps liczy to z FAKTYCZNEGO przewinięcia.
  function computeTiles(clip, view, viewOffset, maxFrames) {
    const off = viewOffset || { x: 0, y: 0 };
    const vw = Math.max(1, Math.floor(view.w));
    const vh = Math.max(1, Math.floor(view.h));
    const tiles = [];
    let truncated = false;
    const xEnd = clip.x + clip.w;
    const yEnd = clip.y + clip.h;
    for (let y = clip.y, row = 0; y < yEnd; y += vh, row++) {
      for (let x = clip.x, col = 0; x < xEnd; x += vw, col++) {
        if (maxFrames && tiles.length >= maxFrames) {
          truncated = true;
          break;
        }
        tiles.push({
          index: tiles.length,
          row,
          col,
          x,
          y,
          w: Math.min(vw, xEnd - x),
          h: Math.min(vh, yEnd - y),
          scrollX: Math.max(0, x - off.x),
          scrollY: Math.max(0, y - off.y),
        });
      }
      if (truncated) break;
    }
    return { tiles, truncated };
  }

  // Skala wyjściowa i podział na części (osobne pliki PNG), gdy wynik
  // przekracza limit płótna. Zwraca części w px CSS względem clip.
  function planParts(clipW, clipH, scale, limits) {
    const maxDim = (limits && limits.maxCanvasDim) || DEFAULTS.maxCanvasDim;
    const maxArea = (limits && limits.maxCanvasArea) || DEFAULTS.maxCanvasArea;
    // Za szerokie płótno: zmniejszamy skalę (szerokości nie dzielimy).
    const outScale = Math.min(scale, maxDim / Math.max(1, clipW));
    const canvasW = Math.max(1, Math.round(clipW * outScale));
    const maxPartH = Math.max(1, Math.min(maxDim, Math.floor(maxArea / canvasW)));
    const partHCss = Math.max(1, Math.floor(maxPartH / outScale));
    const parts = [];
    for (let y = 0, i = 0; y < clipH; y += partHCss, i++) {
      const h = Math.min(partHCss, clipH - y);
      parts.push({ index: i, y, h, canvasW, canvasH: Math.max(1, Math.round(h * outScale)) });
    }
    return { outScale, parts };
  }

  // Operacje drawImage dla jednego kadru: część treści kadru widoczna w view
  // (po faktycznym przewinięciu) ∩ kafelek, rozbita na części wyjściowe.
  function tileDrawOps(tile, actual, geo, scale, plan) {
    const off = geo.viewOffset || { x: 0, y: 0 };
    // Zakres treści widoczny w tym kadrze.
    const visX0 = actual.x + off.x;
    const visY0 = actual.y + off.y;
    const x0 = Math.max(tile.x, visX0);
    const y0 = Math.max(tile.y, visY0);
    const x1 = Math.min(tile.x + tile.w, visX0 + geo.view.w);
    const y1 = Math.min(tile.y + tile.h, visY0 + geo.view.h);
    if (x1 <= x0 || y1 <= y0) return [];
    const ops = [];
    for (const part of plan.parts) {
      const pY0 = geo.clip.y + part.y;
      const pY1 = pY0 + part.h;
      const a = Math.max(y0, pY0);
      const b = Math.min(y1, pY1);
      if (b <= a) continue;
      // Zaokrąglamy KOŃCE przedziałów, nie start i rozmiar osobno — przy
      // ułamkowym devicePixelRatio (np. 1,25) osobne zaokrąglenia dawały
      // 1-pikselowe szwy albo nakładki między sąsiednimi kadrami.
      const sx0 = Math.round((geo.view.x + (x0 - visX0)) * scale);
      const sx1 = Math.round((geo.view.x + (x1 - visX0)) * scale);
      const sy0 = Math.round((geo.view.y + (a - visY0)) * scale);
      const sy1 = Math.round((geo.view.y + (b - visY0)) * scale);
      const dx0 = Math.round((x0 - geo.clip.x) * plan.outScale);
      const dx1 = Math.round((x1 - geo.clip.x) * plan.outScale);
      const dy0 = Math.round((a - pY0) * plan.outScale);
      const dy1 = Math.round((b - pY0) * plan.outScale);
      if (sx1 <= sx0 || sy1 <= sy0 || dx1 <= dx0 || dy1 <= dy0) continue;
      ops.push({ part: part.index, sx: sx0, sy: sy0, sw: sx1 - sx0, sh: sy1 - sy0, dx: dx0, dy: dy0, dw: dx1 - dx0, dh: dy1 - dy0 });
    }
    return ops;
  }

  // Po którym kadrze dana część jest kompletna (można ją zapisać i zwolnić
  // pamięć) — kafelki idą wierszami, więc to ostatni kafelek, który ją przecina.
  function lastTileForParts(tiles, plan, clip) {
    return plan.parts.map((part) => {
      let last = -1;
      for (const t of tiles) {
        const pY0 = clip.y + part.y;
        if (t.y < pY0 + part.h && t.y + t.h > pY0) last = t.index;
      }
      return last;
    });
  }

  function intersect(a, b) {
    const x = Math.max(a.x, b.x);
    const y = Math.max(a.y, b.y);
    const r = Math.min(a.x + a.w, b.x + b.w);
    const btm = Math.min(a.y + a.h, b.y + b.h);
    return { x, y, w: Math.max(0, r - x), h: Math.max(0, btm - y) };
  }

  // Geometria z ramki (współrzędne jej własnego viewportu) przeniesiona do
  // viewportu karty: przesunięcie o pole treści <iframe> i przycięcie do
  // części ramki faktycznie widocznej na ekranie.
  function composeFrameGeometry(frameGeo, frameBox, topViewport) {
    const translated = { x: frameBox.x + frameGeo.view.x, y: frameBox.y + frameGeo.view.y, w: frameGeo.view.w, h: frameGeo.view.h };
    const visibleBox = intersect(frameBox, topViewport);
    const view = intersect(translated, visibleBox);
    const off = frameGeo.viewOffset || { x: 0, y: 0 };
    return {
      ...frameGeo,
      view,
      viewOffset: { x: off.x + (view.x - translated.x), y: off.y + (view.y - translated.y) },
    };
  }

  // Nazwy plików: jeden plik → „tytul.png”, kilka → „tytul-01.png”, „-02”…
  function partFilename(base, index, total) {
    const safe = base || tr('cxShotFileFallback');
    if (total <= 1) return `${safe}.png`;
    const width = String(total).length < 2 ? 2 : String(total).length;
    return `${safe}-${String(index + 1).padStart(width, '0')}.png`;
  }

  function isRateLimitError(err) {
    return /MAX_CAPTURE|per second|quota|rate/i.test(String((err && err.message) || err));
  }

  function isAccessError(err) {
    return /activeTab|all_urls|permission|Cannot access|not allowed|Missing host/i.test(String((err && err.message) || err));
  }

  const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // captureVisibleTab z limitem częstotliwości (odstęp minIntervalMs od
  // poprzedniego kadru) i ponowieniami z rosnącym odstępem. Błąd dostępu
  // (brak activeTab/zgody) nie jest ponawiany — to nie minie samo.
  function createThrottledCapture(captureFn, limits, sleep = realSleep, now = () => Date.now()) {
    let last = 0;
    return async function capture() {
      let attempt = 0;
      for (;;) {
        const wait = last + limits.minIntervalMs - now();
        if (wait > 0) await sleep(wait);
        last = now();
        try {
          return await captureFn();
        } catch (err) {
          if (isAccessError(err)) throw new ShotError('no-access', String((err && err.message) || err));
          if (attempt >= limits.captureRetries) throw new ShotError('capture-failed', String((err && err.message) || err));
          attempt++;
          await sleep(limits.retryBaseMs * attempt * (isRateLimitError(err) ? 2 : 1));
        }
      }
    };
  }

  // ---------------- Orkiestrator ----------------
  //
  // io (wstrzykiwane — w panelu to wiadomości do content scriptu i
  // chrome.tabs.captureVisibleTab, w testach atrapy):
  //   prepare()          -> geo { clip, view, viewOffset, topInnerWidth, canScroll, preload, title }
  //   preload(limits)    -> { contentW, contentH, reason } | null
  //   scrollTo(x, y)     -> { x, y }  (faktyczne przewinięcie)
  //   finish()           -> przywrócenie stylów i przewinięcia (ZAWSZE, w finally)
  //   captureVisible()   -> dataURL kadru
  //   decode(dataUrl)    -> { width, height, image, close? }
  //   createCanvas(w, h) -> { getContext('2d'), toBlob }
  //   save(blob, filename, part)
  //   shouldStop()       -> true = przerwij (anulowanie przez użytkownika)
  async function capture(io, options = {}) {
    const limits = { ...DEFAULTS, ...(options.limits || {}) };
    const sleep = io.sleep || realSleep;
    const shouldStop = io.shouldStop || (() => false);
    const grab = createThrottledCapture(io.captureVisible, limits, sleep, io.now);
    const result = { files: [], truncated: null, preloadReason: null, frames: 0, width: 0, height: 0 };
    try {
      let geo = await io.prepare();
      if (!geo || geo.error) throw new ShotError(geo && geo.error ? geo.error : 'no-target');
      if (limits.preload && geo.canScroll && geo.preload !== false && io.preload) {
        const pre = await io.preload(limits);
        if (pre && !pre.error) {
          result.preloadReason = pre.reason || null;
          if (geo.fullClip && pre.contentH) geo = { ...geo, clip: { ...geo.clip, w: Math.max(geo.clip.w, pre.contentW || 0), h: pre.contentH } };
        }
      }
      if (!geo.view || geo.view.w < 1 || geo.view.h < 1) throw new ShotError('not-visible');
      if (geo.clip.h > limits.maxHeight) {
        geo = { ...geo, clip: { ...geo.clip, h: limits.maxHeight } };
        result.truncated = 'max-height';
      }
      if (!geo.canScroll) {
        // Bez przewijania (np. ramka z innej domeny bez zgody): tylko to, co widać.
        const visible = { x: geo.viewOffset.x, y: geo.viewOffset.y, w: geo.view.w, h: geo.view.h };
        geo = { ...geo, clip: intersect(geo.clip, visible) };
      }
      const { tiles, truncated } = computeTiles(geo.clip, geo.view, geo.viewOffset, limits.maxFrames);
      if (truncated) result.truncated = 'max-frames';
      if (truncated) {
        const last = tiles[tiles.length - 1];
        geo = { ...geo, clip: { ...geo.clip, h: last.y + last.h - geo.clip.y } };
      }

      const filenameBase = typeof options.filenameBase === 'function' ? options.filenameBase(geo) : options.filenameBase;
      let plan = null;
      let finalizeAt = null;
      const canvases = new Map();
      const total = () => (plan ? plan.parts.length : 0);
      const flush = async (partIndex) => {
        const c = canvases.get(partIndex);
        if (!c) return;
        canvases.delete(partIndex);
        const blob = await c.toBlob();
        const name = partFilename(filenameBase, partIndex, total());
        await io.save(blob, name, partIndex);
        result.files.push(name);
      };

      for (const tile of tiles) {
        if (shouldStop()) throw new ShotError('cancelled');
        const actual = geo.canScroll
          ? (await io.scrollTo(tile.scrollX, tile.scrollY)) || { x: tile.scrollX, y: tile.scrollY }
          : { x: 0, y: 0 };
        const dataUrl = await grab();
        result.frames++;
        const img = await io.decode(dataUrl);
        const scale = img.width / (geo.topInnerWidth || geo.view.w);
        if (!plan) {
          plan = planParts(geo.clip.w, geo.clip.h, scale, limits);
          finalizeAt = lastTileForParts(tiles, plan, geo.clip);
          result.width = plan.parts[0].canvasW;
          result.height = Math.round(geo.clip.h * plan.outScale);
        }
        for (const op of tileDrawOps(tile, actual, geo, scale, plan)) {
          if (!canvases.has(op.part)) {
            const p = plan.parts[op.part];
            canvases.set(op.part, io.createCanvas(p.canvasW, p.canvasH));
          }
          const ctx = canvases.get(op.part).getContext('2d');
          ctx.drawImage(img.image || img, op.sx, op.sy, op.sw, op.sh, op.dx, op.dy, op.dw, op.dh);
        }
        if (img.close) img.close();
        for (let i = 0; i < finalizeAt.length; i++) {
          if (finalizeAt[i] === tile.index) await flush(i);
        }
      }
      for (const i of [...canvases.keys()]) await flush(i);
      result.parts = total();
      result.title = geo.title || '';
      return result;
    } finally {
      try {
        await io.finish();
      } catch {
        /* przywracanie jest „best effort” — nie maskuj pierwotnego błędu */
      }
    }
  }

  // Decyzja w pętli doładowania (infinite scroll): kontynuować czy kończyć.
  // Wspólna dla content scriptu i testów — kończy, gdy na dole strony
  // wysokość nie rośnie przez `stableRounds` kolejnych prób, albo po
  // osiągnięciu limitu kroków / wysokości.
  function preloadDecision(st, limits) {
    const l = { ...DEFAULTS, ...(limits || {}) };
    let stable = st.stable || 0;
    let lastHeight = st.lastHeight;
    if (st.height > lastHeight) {
      stable = 0;
      lastHeight = st.height;
    } else if (st.atBottom) {
      stable++;
    }
    if (lastHeight >= l.maxHeight) return { action: 'stop', reason: 'max-height', stable, lastHeight };
    if (stable >= l.preloadStableRounds) return { action: 'stop', reason: 'stable', stable, lastHeight };
    if (st.steps >= l.preloadMaxSteps) return { action: 'stop', reason: 'max-steps', stable, lastHeight };
    return { action: 'continue', reason: null, stable, lastHeight };
  }

  global.IonScrape.Screenshot = {
    DEFAULTS,
    ShotError,
    computeTiles,
    planParts,
    tileDrawOps,
    lastTileForParts,
    intersect,
    composeFrameGeometry,
    partFilename,
    isAccessError,
    isRateLimitError,
    createThrottledCapture,
    capture,
    preloadDecision,
  };
})(typeof window !== 'undefined' ? window : self);
