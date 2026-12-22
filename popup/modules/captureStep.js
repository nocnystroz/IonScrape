/*
 * IonScrape — karta „Zrzuty ekranu i druk / PDF” w panelu oraz wykonanie
 * akcji z menu kontekstowego (PPM).
 *
 * Zrzut: panel steruje content scriptem (przewiń → kadr
 * chrome.tabs.captureVisibleTab → przytnij → sklej na <canvas>), patrz
 * shared/screenshot.js. Sklejanie i zapis pliku (shared/export/download.js)
 * dzieją się TUTAJ, w panelu — nie w service workerze.
 *
 * Dostęp:
 *  - strona: jak cała wtyczka — tylko zatwierdzona domena (sprawdzane na
 *    bieżąco przed każdą akcją);
 *  - captureVisibleTab: Chrome wymaga grantu `activeTab` (kliknięcie ikony
 *    IonScrape albo pozycji menu PPM; ważny do przeładowania strony) — bez
 *    niego pokazujemy jasny komunikat, co kliknąć;
 *  - ramka z innej domeny: piksele widać zawsze (przycinamy kadr do
 *    prostokąta ramki), ale przewijanie jej wnętrza i druk samej ramki
 *    wymagają zgody na JEJ domenę — bez zgody nic nie jest wstrzykiwane,
 *    a panel pokazuje przycisk „Zezwól na domenę ramki”.
 *
 * Napisy: shared/strings.js (IonScrape.t).
 */
(function () {
  const P = window.IonPopup;
  const { MSG, Permissions, Storage, state, els } = P;
  const t = (...a) => IonScrape.t(...a);
  const Shot = IonScrape.Screenshot;

  const ACTION_TTL_MS = 60000;
  const PENDING_KEY = IonScrape.CAPTURE_PENDING_KEY;

  state.capture = { busy: false, cancel: false, pending: null, handled: new Set(), frameId: 0 };

  // Środowisko zrzutu — wydzielone, żeby testy (jsdom nie ma <canvas> ani
  // captureVisibleTab) mogły je podmienić.
  P.captureEnv = {
    captureVisible: (windowId) => chrome.tabs.captureVisibleTab(windowId, { format: 'png' }),
    decode: (dataUrl) =>
      new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight, image: img });
        img.onerror = () => reject(new Error(t('ppCapFrameReadError')));
        img.src = dataUrl;
      }),
    createCanvas: (w, h) => {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      return {
        getContext: (type) => c.getContext(type),
        toBlob: () => new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob'))), 'image/png')),
      };
    },
    save: (blob, filename) => IonScrape.Export.downloadBlob(blob, filename),
    limits: {}, // nadpisania limitów (testy: np. minIntervalMs: 0)
  };

  function setStatus(text) {
    if (els.capStatus) els.capStatus.textContent = text || '';
  }

  function hostOf(url) {
    try {
      return new URL(url).hostname;
    } catch {
      return '?';
    }
  }

  function isHttpUrl(url) {
    return /^https?:\/\//i.test(String(url || ''));
  }

  function frameUrlOf(frameId) {
    const f = (state.frames || []).find((x) => x.frameId === frameId);
    return f ? f.url : null;
  }

  function readLimits() {
    return {
      preload: els.capPreload ? els.capPreload.checked : true,
      maxFrames: P.clampInt(els.capMaxFrames && els.capMaxFrames.value, 1, 300, Shot.DEFAULTS.maxFrames),
      maxHeight: P.clampInt(els.capMaxHeight && els.capMaxHeight.value, 500, 200000, Shot.DEFAULTS.maxHeight),
      preloadPauseMs: P.clampInt(els.capPause && els.capPause.value, 0, 10000, Shot.DEFAULTS.preloadPauseMs),
    };
  }

  function buttons() {
    return [els.btnShotPage, els.btnShotPick, els.btnPrintPage, els.btnPrintPick, els.btnShotFrame, els.btnPrintFrame].filter(Boolean);
  }

  function setBusy(busy, frameId = 0) {
    state.capture.busy = busy;
    state.capture.cancel = false;
    state.capture.frameId = frameId;
    if (els.btnCapCancel) els.btnCapCancel.style.display = busy ? '' : 'none';
    P.renderCaptureCard();
  }

  function hideConsent() {
    if (els.capConsent) els.capConsent.style.display = 'none';
  }

  // Przycisk zgody na domenę RAMKI. Permissions.request pada synchronicznie
  // w obsłudze kliknięcia (gest użytkownika), po zgodzie wstrzykujemy skrypt
  // do ramek i ponawiamy akcję.
  function showConsent(frameUrl, retry) {
    const origin = Permissions.originFromUrl(frameUrl);
    if (!origin || !els.capConsent) return;
    const host = hostOf(frameUrl);
    els.capConsent.style.display = '';
    els.btnCapFrameConsent.textContent = t('capFrameConsentButton', host);
    els.btnCapFrameConsent.onclick = async () => {
      const granted = await Permissions.request([origin]);
      if (!granted) return;
      await Storage.addDomain(host, origin);
      hideConsent();
      if (state.tab) await P.ensureContentInjectedOnTab(state.tab.id, 0);
      if (P.refreshFrames) await P.refreshFrames();
      if (retry) await retry();
    };
  }

  async function pingFrame(tabId, frameId) {
    const res = await P.sendToSpecificTab(tabId, { type: MSG.PING }, frameId);
    return !!(res && res.ok);
  }

  // Wspólne sprawdzenie przed każdą akcją. Zwraca kartę albo null (z
  // komunikatem). Content script wstrzykujemy tylko, gdy jeszcze go nie ma
  // (ponowne wstrzyknięcie zgubiłoby np. ostatni cel kliknięcia prawym).
  async function preflight() {
    if (!state.tab) return null;
    if (!state.origin || !(await Permissions.isApproved(state.origin))) {
      state.domainApproved = false;
      P.renderCaptureCard();
      setStatus(t('capErrorNoAccess'));
      return null;
    }
    let tab;
    try {
      tab = await chrome.tabs.get(state.tab.id);
    } catch {
      setStatus(t('capErrorTabClosed'));
      return null;
    }
    if (!tab || tab.active === false) {
      setStatus(t('capErrorInactive'));
      return null;
    }
    if (!(await pingFrame(tab.id, 0))) {
      const ok = await P.ensureContentInjectedOnTab(tab.id, 0);
      if (!ok) {
        setStatus(t('capErrorNoContent'));
        return null;
      }
    }
    state.contentReady = true;
    return tab;
  }

  function filenameFor(geo) {
    const title = (geo && geo.title) || (state.tab && state.tab.title) || state.hostname || t('ppFileScreenshot');
    return IonScrape.Export.filenameFromTitle(title, state.hostname);
  }

  // Prostokąt <iframe> w viewporcie karty (liczony w ramce głównej). Ramka
  // z content scriptem przedstawia się tokenem (działa też cross-origin),
  // ramkę bez skryptu (brak zgody) szukamy po adresie.
  async function locateFrame(send, frameId, frameUrl, reachable) {
    const token = reachable ? `ionscrape-${Date.now()}-${Math.random().toString(36).slice(2)}` : null;
    const pending = send(0, { type: MSG.FRAME_LOCATE, token, url: frameUrl, hideFixed: true, timeoutMs: 1500 });
    if (reachable) {
      await P.sleep(30);
      await send(frameId, { type: MSG.FRAME_ANNOUNCE, token });
    }
    return pending;
  }

  function describeError(err) {
    const code = err && err.code;
    if (code === 'no-access') return t('capErrorNoActiveTab');
    if (code === 'cancelled') return t('capStatusCancelled');
    if (code === 'no-context-target') return t('capErrorNoContextTarget');
    if (code === 'not-visible') return t('capErrorNotVisible');
    if (code === 'no-response') return t('capErrorNoContent');
    if (Shot.isAccessError(err)) return t('capErrorNoActiveTab');
    return t('capErrorFailed', (err && err.message) || String(err));
  }

  function resultMessage(res, limits) {
    const parts = [t('capStatusDone', res.files.join(', '), res.width, res.height, res.frames)];
    if (res.parts > 1) parts.push(t('capStatusParts', res.parts));
    if (res.truncated === 'max-height') parts.push(t('capStatusTruncHeight', limits.maxHeight));
    if (res.truncated === 'max-frames') parts.push(t('capStatusTruncFrames', limits.maxFrames));
    if (res.preloadReason === 'max-steps' || res.preloadReason === 'max-height') parts.push(t('capStatusPreloadLimit'));
    return parts.join(' ');
  }

  // ---------------- Zrzut ----------------
  //
  // target: { frameId, kind: 'page' | 'picked' | 'context' | 'document', frameUrl? }
  P.runShot = async function runShot(target = { frameId: 0, kind: 'page' }) {
    if (state.capture.busy) {
      setStatus(t('capErrorBusy'));
      return null;
    }
    hideConsent();
    const tab = await preflight();
    if (!tab) return null;
    const frameId = target.frameId || 0;
    const env = P.captureEnv;
    const send = (fid, msg) => P.sendToSpecificTab(tab.id, msg, fid);
    const limits = { ...readLimits(), ...(env.limits || {}) };
    setBusy(true, frameId);
    let visibleOnlyUrl = null;
    try {
      const base = {
        captureVisible: () => env.captureVisible(tab.windowId),
        decode: (d) => env.decode(d),
        createCanvas: (w, h) => env.createCanvas(w, h),
        save: (blob, name) => env.save(blob, name),
        shouldStop: () => state.capture.cancel,
      };
      const prepareIn = async (fid, loc) => {
        const g = await send(fid, { type: MSG.SHOT_PREPARE, target: target.kind, preferDocument: fid > 0 });
        if (!g) return { error: 'no-response' };
        if (g.error || !loc) return g;
        return { ...Shot.composeFrameGeometry(g, loc.box, loc.viewport), topInnerWidth: loc.innerWidth, title: loc.title || g.title };
      };
      const scrollIo = (fid) => ({
        preload: (l) => send(fid, { type: MSG.SHOT_PRELOAD, limits: l }),
        scrollTo: (x, y) => send(fid, { type: MSG.SHOT_SCROLL, x, y }),
      });

      let io;
      if (!frameId) {
        io = { ...base, ...scrollIo(0), prepare: () => prepareIn(0, null), finish: () => send(0, { type: MSG.SHOT_FINISH }) };
      } else {
        const frameUrl = target.frameUrl || frameUrlOf(frameId);
        const reachable = await pingFrame(tab.id, frameId);
        const loc = await locateFrame(send, frameId, frameUrl, reachable);
        if (!loc || !loc.found) {
          await send(0, { type: MSG.SHOT_FINISH });
          setStatus(t('capErrorFrameNotFound'));
          return null;
        }
        const finishBoth = async () => {
          if (reachable) await send(frameId, { type: MSG.SHOT_FINISH });
          await send(0, { type: MSG.SHOT_FINISH });
        };
        if (reachable) {
          io = { ...base, ...scrollIo(frameId), prepare: () => prepareIn(frameId, loc), finish: finishBoth };
        } else {
          // Ramka z innej domeny bez zgody: metoda pikselowa, ale tylko
          // widoczna część (wnętrza nie przewiniemy bez content scriptu).
          visibleOnlyUrl = frameUrl || loc.src;
          const view = Shot.intersect(loc.box, loc.viewport);
          io = {
            ...base,
            prepare: async () => ({
              clip: { x: 0, y: 0, w: loc.box.w, h: loc.box.h },
              view,
              viewOffset: { x: view.x - loc.box.x, y: view.y - loc.box.y },
              topInnerWidth: loc.innerWidth,
              canScroll: false,
              title: loc.title,
            }),
            finish: finishBoth,
          };
        }
      }
      setStatus(t('capStatusWorking'));
      const res = await Shot.capture(io, { limits, filenameBase: filenameFor });
      let msg = resultMessage(res, limits);
      if (visibleOnlyUrl) {
        msg += ' ' + t('capStatusFrameVisibleOnly', hostOf(visibleOnlyUrl));
        showConsent(visibleOnlyUrl, () => P.runShot(target));
      }
      setStatus(msg);
      return res;
    } catch (err) {
      setStatus(describeError(err));
      return null;
    } finally {
      setBusy(false);
    }
  };

  // ---------------- Druk ----------------

  P.runPrint = async function runPrint(target = { frameId: 0, kind: 'page' }) {
    if (state.capture.busy) {
      setStatus(t('capErrorBusy'));
      return null;
    }
    hideConsent();
    const tab = await preflight();
    if (!tab) return null;
    const frameId = target.frameId || 0;
    if (frameId && !(await pingFrame(tab.id, frameId))) {
      // print() trzeba wywołać WEWNĄTRZ ramki — bez zgody na jej domenę nie
      // ma tam content scriptu i nic nie wstrzykujemy po cichu.
      const frameUrl = target.frameUrl || frameUrlOf(frameId);
      const origin = Permissions.originFromUrl(frameUrl);
      const has = origin ? await Permissions.isApproved(origin) : false;
      if (!has) {
        setStatus(t('capPrintFrameNoConsent', hostOf(frameUrl)));
        showConsent(frameUrl, () => P.runPrint(target));
        return null;
      }
      await P.ensureContentInjectedOnTab(tab.id, frameId);
      if (!(await pingFrame(tab.id, frameId))) {
        setStatus(t('capErrorFrameUnreachable'));
        return null;
      }
    }
    const limits = readLimits();
    setBusy(true, frameId);
    setStatus(t('capPrintOpening'));
    try {
      const res = await P.sendToSpecificTab(
        tab.id,
        { type: MSG.PRINT_RUN, target: target.kind, preload: limits.preload, limits },
        frameId
      );
      if (!res) setStatus(t('capErrorNoContent'));
      else if (!res.ok) setStatus(res.error === 'no-context-target' ? t('capErrorNoContextTarget') : t('capErrorFailed', res.error || '?'));
      else setStatus(t('capPrintDone'));
      return res;
    } finally {
      setBusy(false);
    }
  };

  // ---------------- Przyciski panelu ----------------

  async function pickIn(tab, frameId, btn) {
    P.setPicking('screenshot', btn);
    setStatus(t('capStatusPicking'));
    const res = await P.sendToSpecificTab(tab.id, { type: MSG.SHOT_PICK }, frameId);
    P.clearPicking(btn);
    if (!res || res.cancelled) {
      setStatus(res ? t('capStatusCancelledPick') : t('capErrorNoContent'));
      return false;
    }
    return true;
  }

  P.onShotPage = () => P.runShot({ frameId: 0, kind: 'page' });

  // Wskazywanie działa w ramce wybranej w kroku 1 (state.frameId) — ta sama
  // obsługa ramek co przy wyborze listy.
  P.onShotPick = async function onShotPick() {
    if (state.capture.busy) return null;
    const tab = await preflight();
    if (!tab) return null;
    const frameId = state.frameId || 0;
    if (!(await pickIn(tab, frameId, els.btnShotPick))) return null;
    return P.runShot({ frameId, kind: 'picked' });
  };

  P.onPrintPage = () => P.runPrint({ frameId: 0, kind: 'page' });

  P.onPrintPick = async function onPrintPick() {
    if (state.capture.busy) return null;
    const tab = await preflight();
    if (!tab) return null;
    const frameId = state.frameId || 0;
    if (!(await pickIn(tab, frameId, els.btnPrintPick))) return null;
    return P.runPrint({ frameId, kind: 'picked' });
  };

  function selectedFrameId() {
    return parseInt(els.capFrameSelect && els.capFrameSelect.value, 10) || 0;
  }

  P.onShotFrame = () => P.runShot({ frameId: selectedFrameId(), kind: 'document' });
  P.onPrintFrame = () => P.runPrint({ frameId: selectedFrameId(), kind: 'document' });

  P.onCaptureCancel = function onCaptureCancel() {
    state.capture.cancel = true;
    // Przerwij też trwające doładowanie treści w ramce.
    if (state.tab) P.sendToSpecificTab(state.tab.id, { type: MSG.STOP_EXTRACTION }, state.capture.frameId || 0);
  };

  // ---------------- Render ----------------

  P.renderCaptureCard = function renderCaptureCard() {
    if (!els.captureCard) return;
    const url = state.tab && state.tab.url;
    if (!isHttpUrl(url)) {
      els.captureCard.style.display = 'none';
      return;
    }
    els.captureCard.style.display = '';
    const off = !state.domainApproved || state.capture.busy;
    for (const b of buttons()) b.disabled = off;
    if (!state.domainApproved) {
      if (!state.capture.pending) setStatus(t('capErrorNoAccess'));
    } else if (els.capStatus.textContent === t('capErrorNoAccess')) {
      setStatus('');
    }
    P.renderCaptureFrameSelect();
  };

  P.renderCaptureFrameSelect = function renderCaptureFrameSelect() {
    if (!els.capFrameRow) return;
    const subs = (state.frames || []).filter((f) => f.frameId !== 0);
    els.capFrameRow.style.display = subs.length ? '' : 'none';
    if (!subs.length) return;
    const current = els.capFrameSelect.value;
    els.capFrameSelect.innerHTML = subs
      .map((f) => `<option value="${f.frameId}">${P.escapeHtml(IonScrape.Frames.label(f))}</option>`)
      .join('');
    if (subs.some((f) => String(f.frameId) === current)) els.capFrameSelect.value = current;
  };

  // ---------------- Akcje z menu kontekstowego (PPM) ----------------

  function actionLabel(kind) {
    return t({ 'shot-page': 'menuShotPage', 'shot-element': 'menuShotElement', 'print-page': 'menuPrintPage', 'print-element': 'menuPrintElement' }[kind] || kind);
  }

  function runAction(a) {
    switch (a.kind) {
      case 'shot-page':
        return P.runShot({ frameId: 0, kind: 'page' });
      case 'shot-element':
        return P.runShot({ frameId: a.frameId || 0, kind: 'context', frameUrl: a.frameUrl });
      case 'print-page':
        return P.runPrint({ frameId: 0, kind: 'page' });
      case 'print-element':
        // W ramce: print() wewnątrz ramki (cała ramka); na stronie: kliknięty element.
        return P.runPrint({ frameId: a.frameId || 0, kind: a.frameId ? 'document' : 'context', frameUrl: a.frameUrl });
      default:
        return null;
    }
  }

  function clearPending(id) {
    if (!chrome.storage || !chrome.storage.session) return;
    chrome.storage.session.get([PENDING_KEY], (res) => {
      const cur = res && res[PENDING_KEY];
      if (cur && cur.id === id) chrome.storage.session.remove([PENDING_KEY]);
    });
  }

  // Idempotentne: każde id akcji wykonywane co najwyżej raz (akcja może
  // przyjść i wiadomością, i ze storage po otwarciu panelu).
  P.handleCaptureAction = async function handleCaptureAction(action) {
    if (!action || !action.id || state.capture.handled.has(action.id)) return null;
    if (Date.now() - (action.at || 0) > ACTION_TTL_MS) return null;
    state.capture.handled.add(action.id);
    clearPending(action.id);
    if (!state.tab || state.tab.id !== action.tabId) await P.loadForTab(action.tabId);
    if (!state.domainApproved) {
      state.capture.pending = action;
      P.renderCaptureCard();
      setStatus(t('capErrorPendingApproval', actionLabel(action.kind), state.hostname || hostOf(action.pageUrl)));
      return null;
    }
    return runAction(action);
  };

  // Po kliknięciu „Zezwól” (popup.js) — dokończ akcję z menu, która czekała.
  P.resumePendingCapture = function resumePendingCapture() {
    const a = state.capture.pending;
    state.capture.pending = null;
    if (a && state.domainApproved && state.tab && state.tab.id === a.tabId) return runAction(a);
    return null;
  };

  // Panel otwarty przez menu kontekstowe: akcja czeka w storage.session.
  P.consumePendingCapture = function consumePendingCapture() {
    if (!chrome.storage || !chrome.storage.session || !PENDING_KEY) return Promise.resolve(null);
    return new Promise((resolve) => {
      chrome.storage.session.get([PENDING_KEY], (res) => resolve((res && res[PENDING_KEY]) || null));
    }).then((action) => (action ? P.handleCaptureAction(action) : null));
  };

  P.bindCaptureEvents = function bindCaptureEvents() {
    els.btnShotPage.addEventListener('click', P.onShotPage);
    els.btnShotPick.addEventListener('click', P.onShotPick);
    els.btnPrintPage.addEventListener('click', P.onPrintPage);
    els.btnPrintPick.addEventListener('click', P.onPrintPick);
    els.btnShotFrame.addEventListener('click', P.onShotFrame);
    els.btnPrintFrame.addEventListener('click', P.onPrintFrame);
    els.btnCapCancel.addEventListener('click', P.onCaptureCancel);
  };
})();
