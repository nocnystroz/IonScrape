/*
 * IonScrape — baner „Stop” NA STRONIE podczas automatyzacji i nagrywania
 * (v0.1.46, content script; tylko ramka główna).
 *
 *  - automatyzacja: „IonScrape · <przepis> · Krok 3/12” + „Zatrzymaj” —
 *    stan przysyła service worker (AUTO_BANNER) przy każdym checkpoincie
 *    zadania; po nawigacji nowy content script sam pyta o stan
 *    (AUTO_BANNER_QUERY), więc baner wraca po przeładowaniu strony,
 *  - nagrywanie: „Nagrywanie… (N kroków)” + „Zakończ nagrywanie” — stan zna
 *    sam content script (content/automation.js woła setRecording()).
 *
 * „Zatrzymaj” wysyła ISTNIEJĄCE polecenia: TASK_CONTROL {action:'cancel'}
 * (to samo co przycisk w panelu) albo AUTO_REC_STOP. Service worker
 * sprawdza nadawcę (karta zadania/nagrywania, ramka główna, tylko 'cancel').
 *
 * Izolacja: ZAMKNIĘTY shadow root (strona nie dostanie referencji do
 * przycisku ani tekstu), host poza <body>, `all: initial`; zdarzenia strony
 * nie są przechwytywane — jedyny nasłuch na stronie to pasywny mousemove
 * (baner ucieka spod kursora jak wskazówka trybu wskazywania), a kliknięcia
 * syntetyczne (isTrusted=false) są ignorowane.
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};
  if (global.IonScrape.RunBanner) return; // ponowne wstrzyknięcie — moduł już działa

  const IS = global.IonScrape;
  const L = (k, ...a) => (IS.t ? IS.t(k, ...a) : k);
  const NP = (b, n) => (IS.plural ? IS.plural(b, n) : String(n));
  const MSG = () => IS.MSG || {};
  const HOST_ID = 'ionscrape-run-banner';
  const EDGE_PX = 80;

  const CSS = `
    :host { all: initial; }
    .bar { position: fixed; left: 50%; top: 10px; transform: translateX(-50%); z-index: 2147483647;
           display: flex; align-items: center; gap: 10px; max-width: min(640px, calc(100vw - 24px)); box-sizing: border-box;
           padding: 6px 6px 6px 12px; border-radius: 999px; pointer-events: auto;
           font: 600 13px/18px system-ui, -apple-system, "Segoe UI", sans-serif;
           color: #fff; background: rgba(20, 32, 30, 0.95); border: 1px solid rgba(255, 255, 255, 0.45);
           box-shadow: 0 4px 16px rgba(0, 0, 0, 0.35); }
    .bar.bottom { top: auto; bottom: 10px; }
    .bar[data-theme="light"] { color: #12201d; background: rgba(246, 250, 249, 0.97); border-color: rgba(18, 32, 29, 0.55); }
    .dot { flex: none; width: 10px; height: 10px; border-radius: 50%; background: #7c3aed; box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.7); }
    .bar[data-kind="rec"] .dot { background: #dc2626; }
    .txt { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    button { flex: none; font: inherit; font-weight: 700; cursor: pointer; padding: 4px 12px; border-radius: 999px;
             color: #fff; background: #b91c1c; border: 1px solid #fff; }
    button:hover { background: #991b1b; }
    button:focus-visible { outline: 3px solid #fbbf24; outline-offset: 2px; }
    button:disabled { cursor: default; opacity: 0.7; }
    @media (prefers-reduced-motion: no-preference) { .bar { transition: top 0.12s ease, bottom 0.12s ease; } }
  `;

  const st = {
    host: null,
    root: null,
    bar: null,
    text: null,
    btn: null,
    task: null, // stan z service workera: { kind:'task', taskId, recipeName, current, total, status, phase }
    rec: null, // { count } — nagrywanie na tej stronie
    stopping: false,
    listening: false,
    frame: 0,
    lastY: null,
  };
  let trustSynthetic = false; // TYLKO testy (świat izolowany — strona tego nie ustawi)

  function isTop() {
    try {
      return global.top === global;
    } catch {
      return false;
    }
  }

  // Jasna strona → ciemna pigułka; ciemna strona → jasna (kontrast z tłem).
  function pageIsDark() {
    try {
      for (const el of [document.body, document.documentElement]) {
        if (!el) continue;
        const m = String(global.getComputedStyle(el).backgroundColor || '').match(/rgba?\(([^)]+)\)/);
        if (!m) continue;
        const [r, g, b, a = 1] = m[1].split(',').map((x) => parseFloat(x));
        if (!(a > 0.5)) continue;
        return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.4;
      }
    } catch {
      /* brak stylów — zostaje ciemna pigułka */
    }
    return false;
  }

  function ensureHost() {
    if (st.host && st.host.isConnected) return;
    const host = document.createElement('div');
    host.id = HOST_ID;
    host.setAttribute('style', 'all: initial; position: fixed; top: 0; left: 0; width: 0; height: 0; margin: 0; padding: 0; border: 0; z-index: 2147483647; pointer-events: none;');
    const root = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = CSS;
    const bar = document.createElement('div');
    bar.className = 'bar';
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', L('rbRegionLabel'));
    const dot = document.createElement('span');
    dot.className = 'dot';
    dot.setAttribute('aria-hidden', 'true');
    const text = document.createElement('span');
    text.className = 'txt';
    text.setAttribute('role', 'status');
    text.setAttribute('aria-live', 'polite');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.addEventListener('click', onStop);
    bar.append(dot, text, btn);
    root.append(style, bar);
    // Poza <body> — nie zmienia układu strony i nie trafia do obserwatorów <body>.
    document.documentElement.appendChild(host);
    Object.assign(st, { host, root, bar, text, btn });
  }

  function removeHost() {
    if (st.host) st.host.remove();
    Object.assign(st, { host: null, root: null, bar: null, text: null, btn: null, stopping: false });
    listen(false);
  }

  function taskText(s) {
    const name = s.recipeName || L('ppUnnamed');
    if (s.phase !== 'automation') return L('rbAutoCollecting', name);
    if (s.status === 'paused') return L('rbAutoPaused', name, s.current || 0, s.total || 0);
    if (!s.current) return L('rbAutoStarting', name);
    return L('rbAutoStep', name, s.current, s.total || s.current);
  }

  function render() {
    try {
      renderNow();
    } catch {
      /* dokument zamykany (nawigacja) — baner wróci na nowej stronie */
    }
  }

  function renderNow() {
    if (!isTop() || !global.document || !global.document.documentElement) return;
    const kind = st.rec ? 'rec' : st.task ? 'task' : null;
    if (!kind) {
      removeHost();
      return;
    }
    ensureHost();
    st.bar.dataset.kind = kind;
    st.bar.dataset.theme = pageIsDark() ? 'light' : 'dark';
    const text = kind === 'rec' ? L('rbRecording', NP('cntStep', st.rec.count || 0)) : taskText(st.task);
    if (st.text.textContent !== text) st.text.textContent = text;
    const label = st.stopping ? L('rbStopping') : kind === 'rec' ? L('rbStopRec') : L('rbStop');
    if (st.btn.textContent !== label) st.btn.textContent = label;
    st.btn.disabled = st.stopping;
    st.btn.setAttribute('aria-label', kind === 'rec' ? L('rbStopRecAria') : L('rbStopAria', (st.task && st.task.recipeName) || L('ppUnnamed')));
    listen(true);
  }

  // ---------- Unikanie kursora (pasywnie, bez blokowania strony) ----------

  function place() {
    st.frame = 0;
    if (!st.bar || st.lastY == null) return;
    const h = global.innerHeight || 800;
    if (st.lastY < EDGE_PX) st.bar.classList.add('bottom');
    else if (st.lastY > h - EDGE_PX) st.bar.classList.remove('bottom');
  }

  function onMove(e) {
    st.lastY = e.clientY;
    if (st.frame) return;
    const raf = global.requestAnimationFrame || ((cb) => setTimeout(cb, 16));
    st.frame = raf(place) || 1;
  }

  function listen(on) {
    if (on === st.listening) return;
    st.listening = on;
    if (on) global.addEventListener('mousemove', onMove, { passive: true });
    else global.removeEventListener('mousemove', onMove, { passive: true });
  }

  // ---------- Zatrzymanie ----------

  function send(msg) {
    try {
      chrome.runtime.sendMessage(msg, () => void chrome.runtime.lastError);
      return true;
    } catch {
      return false; // kontekst wtyczki unieważniony (np. po aktualizacji)
    }
  }

  function onStop(e) {
    // Kliknięcie syntetyczne (skrypt strony) — ignorujemy. Klawiatura
    // (Enter/Spacja na przycisku) daje w Chrome zaufany `click`.
    if (!e || (e.isTrusted !== true && !trustSynthetic)) return;
    if (st.stopping) return;
    let sent = false;
    if (st.rec) sent = send({ type: MSG().AUTO_REC_STOP, from: 'page' });
    else if (st.task && st.task.taskId) sent = send({ type: MSG().TASK_CONTROL, taskId: st.task.taskId, action: 'cancel' });
    if (!sent) return;
    st.stopping = true;
    render();
  }

  // ---------- API dla content scriptu ----------

  // Stan zadania z service workera (null = schowaj).
  function update(state) {
    const s = state && state.kind === 'task' && state.taskId ? state : null;
    if (!s || !st.task || st.task.taskId !== s.taskId) st.stopping = false;
    st.task = s;
    render();
  }

  // Nagrywanie na tej stronie (null = koniec).
  function setRecording(info) {
    const wasRec = !!st.rec;
    st.rec = info ? { count: Math.max(0, parseInt(info.count, 10) || 0) } : null;
    if (wasRec !== !!st.rec) st.stopping = false;
    render();
  }

  // Wznowienie po nawigacji/przeładowaniu: zadanie automatyzacji tej karty
  // (stan w chrome.storage service workera).
  function query() {
    if (!isTop() || !MSG().AUTO_BANNER_QUERY) return;
    try {
      chrome.runtime.sendMessage({ type: MSG().AUTO_BANNER_QUERY }, (res) => {
        void chrome.runtime.lastError;
        if (res && res.state) update(res.state);
      });
    } catch {
      /* brak kanału — baner pokaże się przy następnym stanie zadania */
    }
  }

  IS.RunBanner = {
    HOST_ID,
    update,
    setRecording,
    query,
    isShown: () => !!(st.host && st.host.isConnected),
    // Tylko testy (świat izolowany content scriptu — strona tego nie widzi).
    _debug: { state: st, root: () => st.root, trustSynthetic: (v) => (trustSynthetic = !!v) },
  };

  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) query();
})(typeof window !== 'undefined' ? window : self);
