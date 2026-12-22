/*
 * "Fałszywa przeglądarka" do testów service workera: karty, nawigacja,
 * wiadomości, chrome.scripting, chrome.permissions, chrome.storage i
 * chrome.alarms — wystarczająco wierne, żeby przetestować END-TO-END
 * background/taskRunner.js razem z PRAWDZIWYMI content scriptami.
 *
 * Każda karta to osobny JSDOM; pliki content scriptu są wykonywane W JEGO
 * kontekście (window.eval), więc gołe identyfikatory (`document`,
 * `IonScrape`, `chrome`) rozwiązują się do globalnych tej karty — tak samo
 * jak w izolowanym świecie content scriptu w Chrome. Kliknięcie zwykłego
 * <a href> (bez preventDefault) wywołuje PRAWDZIWĄ nawigację karty: stary
 * dokument ginie razem z content scriptem, a oczekujące odpowiedzi kończą
 * się błędem "message port closed" — dokładnie jak w Chrome.
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const { makeI18n } = require('./i18nMock');

const ROOT = path.join(__dirname, '..');

function makeStorageArea(data) {
  const pick = (keys) => {
    if (keys == null) return { ...data };
    const list = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
    const out = {};
    for (const k of list) if (k in data) out[k] = JSON.parse(JSON.stringify(data[k]));
    return out;
  };
  return {
    data,
    get: (keys, cb) => {
      const res = pick(keys);
      if (cb) cb(res);
      return Promise.resolve(res);
    },
    set: (obj, cb) => {
      for (const [k, v] of Object.entries(obj)) data[k] = JSON.parse(JSON.stringify(v));
      if (cb) cb();
      return Promise.resolve();
    },
    remove: (keys, cb) => {
      for (const k of [].concat(keys)) delete data[k];
      if (cb) cb();
      return Promise.resolve();
    },
    clear: (cb) => {
      for (const k of Object.keys(data)) delete data[k];
      if (cb) cb();
      return Promise.resolve();
    },
  };
}

// Opcje:
//  - hideUnapprovedUrls: jak w Chrome bez uprawnienia "tabs" — tabs.get()
//    nie ujawnia adresu karty z domeny bez zgody (url: undefined),
//  - strona { redirect: url } = przekierowanie HTTP na inny adres.
// downloadBehavior(url) → { state: 'complete'|'interrupted'|'reject', error, totalBytes } (domyślnie complete).
// routeContentMessages: chrome.runtime.sendMessage z content scriptu trafia do
//    listenerów service workera (sender.tab = karta) — nagrywanie automatyzacji.
// contentStorage: content script widzi TO SAMO chrome.storage.local co worker
//    (jak w Chrome) — „Warstwa nad stroną” czyta adnotacje i reguły ze storage.
function createFakeBrowser({ pages, granted = [], loadDelayMs = 3, hideUnapprovedUrls = false, downloadBehavior = null, routeContentMessages = false, contentStorage = false, lang = 'pl' } = {}) {
  // chrome.i18n z PRAWDZIWYCH plików _locales — wspólny dla workera i kart.
  const i18n = makeI18n(lang);
  const tabs = new Map();
  const updatedListeners = [];
  const runtimeMessages = [];
  const alarms = new Map();
  const alarmListeners = [];
  const runtimeListeners = [];
  const installedListeners = [];
  const startupListeners = [];
  // Menu kontekstowe: Chrome rzuca (lastError) przy duplikacie id — atrapa też.
  const menus = { items: new Map(), clickListeners: [], log: [] };
  const sidePanelOpens = [];
  const badge = { text: '', color: null, title: '', log: [] };
  // chrome.downloads: lista żądań pobrania i listenery onChanged.
  const downloads = { requests: [], listeners: [], cancelled: [], nextId: 1 };
  const grantedOrigins = new Set(granted);
  // injectAttempts: KAŻDA próba wstrzyknięcia (także odrzucona przez Chrome) —
  // pozwala sprawdzić, że wtyczka w ogóle nie próbuje na domenach bez zgody.
  const stats = { injections: [], injectAttempts: [], created: [], navigations: [], sendMessage: 0, removed: [], redirects: [], permissionRequests: [] };
  let nextTabId = 10;
  const local = makeStorageArea({});
  const session = makeStorageArea({});

  const runtime = { lastError: null };

  function fireUpdated(tabId, info) {
    const tab = tabs.get(tabId);
    for (const fn of [...updatedListeners]) fn(tabId, info, tab ? publicTab(tab) : undefined);
  }

  function publicTab(tab) {
    const url = hideUnapprovedUrls && !originAllowed(tab.url) ? undefined : tab.url;
    return { id: tab.id, url, status: tab.status, active: tab.active };
  }

  function resolvePage(url) {
    const page = typeof pages === 'function' ? pages(url) : pages[url];
    if (page === undefined) return { html: '<p>404</p>' };
    return typeof page === 'string' ? { html: page } : page;
  }

  function killPage(tab) {
    // Zamknięcie starego dokumentu: content script ginie, oczekujące
    // odpowiedzi kończą się lastError.
    for (const pending of tab.pending) pending('closed');
    tab.pending.clear();
    tab.listener = null;
    if (tab.dom) {
      try {
        tab.dom.window.close();
      } catch {
        /* ignoruj */
      }
    }
    tab.dom = null;
  }

  function load(tab, url) {
    killPage(tab);
    tab.url = url;
    tab.status = 'loading';
    tab.loadSeq = (tab.loadSeq || 0) + 1;
    const seq = tab.loadSeq;
    fireUpdated(tab.id, { status: 'loading', url });
    setTimeout(() => {
      if (!tabs.has(tab.id) || tab.loadSeq !== seq) return;
      let page = resolvePage(url);
      if (page.redirect) {
        stats.redirects.push([url, page.redirect]);
        url = page.redirect;
        tab.url = url;
        page = resolvePage(url);
      }
      if (page.hang) return; // strona, która nigdy się nie ładuje
      const dom = new JSDOM(page.html, { url, runScripts: 'outside-only', pretendToBeVisual: true });
      tab.dom = dom;
      const w = dom.window;
      w.console.log = () => {}; // content.js loguje każde wstrzyknięcie — w testach to szum
      if (!w.CSS || !w.CSS.escape) w.CSS = { escape: (s) => String(s).replace(/([^\w-])/g, '\\$1') };
      // Prawdziwa nawigacja po kliknięciu zwykłego linku (jsdom sam nie nawiguje).
      w.addEventListener('click', (e) => {
        if (e.defaultPrevented) return;
        const a = e.target && e.target.closest && e.target.closest('a[href]');
        if (!a) return;
        const href = a.href;
        setTimeout(() => {
          if (tabs.get(tab.id) === tab && tab.dom === dom) {
            stats.navigations.push(href);
            load(tab, href);
          }
        }, 1);
      });
      if (page.setup) page.setup(w);
      tab.status = 'complete';
      fireUpdated(tab.id, { status: 'complete' });
    }, loadDelayMs);
  }

  function contentChrome(tab) {
    return {
      i18n,
      runtime: {
        getManifest: () => ({ version: '0.0.0-test' }),
        sendMessage: (msg, cb) => {
          if (!routeContentMessages) return cb && cb();
          stats.contentMessages = (stats.contentMessages || 0) + 1;
          setTimeout(() => {
            let answered = false;
            for (const fn of [...runtimeListeners]) {
              const keep = fn(JSON.parse(JSON.stringify(msg)), { id: 'test', tab: publicTab(tab), frameId: 0 }, (res) => {
                answered = true;
                if (cb && tabs.get(tab.id) === tab) cb(res);
              });
              if (keep === true) return;
            }
            if (!answered && cb) cb();
          }, 0);
        },
        lastError: null,
        onMessage: { addListener: (fn) => { tab.listener = fn; } },
      },
      storage: contentStorage
        ? { local, session: { get: (k, cb) => cb({}), set: async () => {}, remove: async () => {} }, onChanged: { addListener() {} } }
        : {
            local: { get: (k, cb) => cb({}), set: (o, cb) => cb && cb(), remove: (k, cb) => cb && cb() },
            session: { get: (k, cb) => cb({}), set: async () => {}, remove: async () => {} },
          },
    };
  }

  function injectFiles(tab, files) {
    if (!tab.dom) throw new Error('Cannot access contents of the page');
    const w = tab.dom.window;
    if (!w.chrome) w.chrome = contentChrome(tab);
    for (const file of files) {
      const code = fs.readFileSync(path.join(ROOT, file), 'utf8');
      w.eval(code);
    }
  }

  function originAllowed(url) {
    try {
      const u = new URL(url);
      // Szeroki wzorzec („wszystkie strony”, v0.1.48) obejmuje każdy host — jak w Chrome.
      return grantedOrigins.has(`${u.protocol}//${u.hostname}/*`) || grantedOrigins.has(`${u.protocol}//*/*`);
    } catch {
      return false;
    }
  }

  const api = {
    i18n,
    runtime: {
      get lastError() {
        return runtime.lastError;
      },
      sendMessage: (msg, cb) => {
        runtimeMessages.push(msg);
        if (cb) cb();
      },
      onMessage: { addListener: (fn) => runtimeListeners.push(fn) },
      onStartup: { addListener: (fn) => startupListeners.push(fn) },
      onInstalled: { addListener: (fn) => installedListeners.push(fn) },
      getURL: (p) => `chrome-extension://test/${p}`,
      getManifest: () => ({ version: '0.0.0-test' }),
    },
    tabs: {
      create: async ({ url, active }) => {
        const tab = { id: nextTabId++, url: 'about:blank', status: 'loading', active: !!active, pending: new Set(), listener: null, dom: null };
        tabs.set(tab.id, tab);
        stats.created.push(url);
        load(tab, url);
        return publicTab(tab);
      },
      get: async (id) => {
        const tab = tabs.get(id);
        if (!tab) throw new Error(`No tab with id: ${id}`);
        return publicTab(tab);
      },
      update: async (id, { url }) => {
        const tab = tabs.get(id);
        if (!tab) throw new Error(`No tab with id: ${id}`);
        stats.navigations.push(url);
        load(tab, url);
        return publicTab(tab);
      },
      remove: async (id) => {
        const tab = tabs.get(id);
        if (tab) killPage(tab);
        tabs.delete(id);
        stats.removed.push(id);
      },
      sendMessage: (tabId, msg, opts, cb) => {
        if (typeof opts === 'function') {
          cb = opts;
          opts = {};
        }
        stats.sendMessage++;
        const tab = tabs.get(tabId);
        const fail = (text) => {
          runtime.lastError = { message: text };
          try {
            cb && cb(undefined);
          } finally {
            runtime.lastError = null;
          }
        };
        if (!tab || !tab.listener || (opts && opts.frameId)) {
          setTimeout(() => fail('Could not establish connection. Receiving end does not exist.'), 0);
          return;
        }
        let settled = false;
        const settle = (kind, value) => {
          if (settled) return;
          settled = true;
          tab.pending.delete(onClose);
          if (kind === 'closed') fail('The message port closed before a response was received.');
          else cb && cb(value);
        };
        const onClose = () => settle('closed');
        tab.pending.add(onClose);
        const listener = tab.listener;
        setTimeout(() => {
          const keepOpen = listener(msg, { id: 'test' }, (res) => setTimeout(() => settle('ok', res), 0));
          if (keepOpen !== true && !settled) {
            // Handler synchroniczny, który nie odpowiedział — jak w Chrome.
            setTimeout(() => settle('ok', undefined), 0);
          }
        }, 0);
      },
      onUpdated: {
        addListener: (fn) => updatedListeners.push(fn),
        removeListener: (fn) => {
          const i = updatedListeners.indexOf(fn);
          if (i >= 0) updatedListeners.splice(i, 1);
        },
      },
      onActivated: { addListener() {} },
      onRemoved: { addListener() {} },
    },
    scripting: {
      insertCSS: async ({ target }) => {
        const tab = tabs.get(target.tabId);
        stats.injectAttempts.push({ kind: 'css', url: tab && tab.url });
        if (!tab || !originAllowed(tab.url)) throw new Error('Cannot access contents of the page');
      },
      executeScript: async ({ target, files, func, args, world, injectImmediately }) => {
        const tab = tabs.get(target.tabId);
        stats.injectAttempts.push({ kind: files ? 'files' : 'func', url: tab && tab.url, target });
        if (!tab || !tab.dom) throw new Error('Cannot access contents of the page');
        if (!originAllowed(tab.url)) throw new Error(`Cannot access contents of url "${tab.url}"`);
        if (files) {
          stats.injections.push(tab.url);
          injectFiles(tab, files);
          return [{ frameId: 0, result: undefined }];
        }
        // Jak Chrome: funkcja serializowana do tekstu, argumenty jako JSON
        // (domknięcia NIE przechodzą — funkcja musi być samowystarczalna).
        stats.funcInjections = stats.funcInjections || [];
        stats.funcInjections.push({ name: func.name, world: world || 'ISOLATED', injectImmediately: !!injectImmediately, args: args || [] });
        const argText = (args || []).map((a) => JSON.stringify(a)).join(',');
        const result = tab.dom.window.eval(`(${func.toString()})(${argText})`);
        return [{ frameId: 0, result }];
      },
    },
    permissions: {
      contains: ({ origins }, cb) => {
        const ok = origins.every((o) => grantedOrigins.has(o) || (/^https?:\/\/[^*]/.test(o) && originAllowed(o.replace(/\*$/, ''))));
        if (cb) cb(ok);
        return Promise.resolve(ok);
      },
      request: (p, cb) => {
        stats.permissionRequests.push((p && p.origins) || []);
        for (const o of (p && p.origins) || []) grantedOrigins.add(o);
        if (cb) cb(true);
        return Promise.resolve(true);
      },
      remove: (p, cb) => {
        for (const o of (p && p.origins) || []) grantedOrigins.delete(o);
        if (cb) cb(true);
        return Promise.resolve(true);
      },
      getAll: (cb) => cb({ origins: [...grantedOrigins] }),
      onAdded: { addListener: (fn) => { api.__permAdded = fn; } },
      onRemoved: { addListener: (fn) => { api.__permRemoved = fn; } },
    },
    storage: { local, session, onChanged: { addListener() {} } },
    alarms: {
      create: async (name, info) => {
        alarms.set(name, { name, ...info, scheduledTime: info.when || Date.now() + (info.periodInMinutes || info.delayInMinutes || 0) * 60000 });
      },
      clear: async (name) => alarms.delete(name),
      get: async (name) => alarms.get(name),
      getAll: async () => [...alarms.values()],
      onAlarm: { addListener: (fn) => alarmListeners.push(fn) },
    },
    action: {
      onClicked: { addListener: (fn) => { api.__actionClicked = fn; } },
      // Badge na ikonie (alerty danych, v0.1.39) — zapisujemy ostatni stan.
      setBadgeText: async ({ text }) => {
        badge.text = text;
        badge.log.push(text);
      },
      setBadgeBackgroundColor: async ({ color }) => {
        badge.color = color;
      },
      setTitle: async ({ title }) => {
        badge.title = title;
      },
    },
    sidePanel: {
      setPanelBehavior: async () => {},
      open: async (opts) => {
        sidePanelOpens.push(opts);
      },
    },
    downloads: {
      download: (opts, cb) => {
        const b = (downloadBehavior && downloadBehavior(opts.url)) || {};
        downloads.requests.push({ ...opts });
        if (b.state === 'reject') {
          runtime.lastError = { message: b.error || 'Invalid filename' };
          try {
            cb && cb(undefined);
          } finally {
            runtime.lastError = null;
          }
          return;
        }
        const id = downloads.nextId++;
        setTimeout(() => cb && cb(id), 0);
        setTimeout(() => {
          const delta = { id };
          if (b.totalBytes) delta.totalBytes = { current: b.totalBytes };
          if (b.state === 'interrupted') {
            delta.state = { current: 'interrupted' };
            delta.error = { current: b.error || 'NETWORK_FAILED' };
          } else if (!b.totalBytes || b.state === 'complete') delta.state = { current: 'complete' };
          for (const fn of [...downloads.listeners]) fn(delta);
          if (b.totalBytes && b.state !== 'interrupted' && !delta.state) {
            for (const fn of [...downloads.listeners]) fn({ id, state: { current: 'complete' } });
          }
        }, 3);
      },
      cancel: (id, cb) => {
        downloads.cancelled.push(id);
        if (cb) cb();
      },
      onChanged: {
        addListener: (fn) => downloads.listeners.push(fn),
        removeListener: (fn) => {
          const i = downloads.listeners.indexOf(fn);
          if (i >= 0) downloads.listeners.splice(i, 1);
        },
      },
    },
    contextMenus: {
      create: (props, cb) => {
        menus.log.push(['create', props.id]);
        if (menus.items.has(props.id)) {
          runtime.lastError = { message: `Cannot create item with duplicate id ${props.id}` };
        } else {
          menus.items.set(props.id, props);
        }
        try {
          if (cb) cb();
        } finally {
          runtime.lastError = null;
        }
        return props.id;
      },
      removeAll: (cb) => {
        menus.log.push(['removeAll']);
        menus.items.clear();
        if (cb) cb();
        return Promise.resolve();
      },
      onClicked: { addListener: (fn) => menus.clickListeners.push(fn) },
    },
  };

  return {
    api,
    i18n,
    tabs,
    stats,
    local,
    session,
    alarms,
    runtimeMessages,
    runtimeListeners,
    menus,
    sidePanelOpens,
    downloads,
    badge,
    fireInstalled: async () => {
      for (const fn of installedListeners) await fn({ reason: 'install' });
    },
    fireStartup: async () => {
      for (const fn of startupListeners) await fn();
    },
    // Kliknięcie w pozycję menu kontekstowego (jak chrome.contextMenus.onClicked).
    clickMenu: async (info, tab) => {
      for (const fn of menus.clickListeners) await fn(info, tab);
    },
    grant: (origin) => grantedOrigins.add(origin),
    revoke: (origin) => grantedOrigins.delete(origin),
    fireAlarm: async (name) => {
      for (const fn of alarmListeners) await fn({ name });
    },
    openTab: async (url) => {
      const tab = await api.tabs.create({ url, active: true });
      await new Promise((r) => setTimeout(r, loadDelayMs + 5));
      return tab.id;
    },
    // Wiadomość "z panelu" do service workera (jak chrome.runtime.sendMessage).
    sendToBackground: (msg) =>
      new Promise((resolve) => {
        let answered = false;
        for (const fn of runtimeListeners) {
          const keep = fn(msg, { id: 'panel' }, (res) => {
            answered = true;
            resolve(res);
          });
          if (keep === true) return;
        }
        if (!answered) resolve(undefined);
      }),
  };
}

// Ładuje PRAWDZIWY background/background.js (z importScripts symulowanym
// przez wczytanie plików) na podanej fałszywej przeglądarce. Każde wywołanie
// = nowa instancja service workera (np. po "uśpieniu").
function loadServiceWorker(browser, configOverrides = {}) {
  const saved = { chrome: globalThis.chrome, self: globalThis.self, importScripts: globalThis.importScripts, IonScrape: globalThis.IonScrape };
  globalThis.chrome = browser.api;
  globalThis.self = globalThis;
  delete globalThis.IonScrape;
  globalThis.importScripts = (...paths) => {
    for (const rel of paths) {
      const abs = path.resolve(path.join(ROOT, 'background'), rel);
      new Function(fs.readFileSync(abs, 'utf8'))();
      // Zaraz po wczytaniu runnera nadpisujemy konfigurację (krótsze
      // timeouty) — ZANIM background.js wywoła resumeAll().
      if (rel === 'taskRunner.js') Object.assign(globalThis.IonScrape.TaskRunner.config, configOverrides);
    }
  };
  // Nowa instancja = świeże listenery runtime/alarmów/menu (stare "umarły").
  browser.runtimeListeners.length = 0;
  browser.menus.clickListeners.length = 0;
  new Function(fs.readFileSync(path.join(ROOT, 'background/background.js'), 'utf8'))();
  const IS = globalThis.IonScrape;
  const cleanup = () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete globalThis[k];
      else globalThis[k] = v;
    }
  };
  return { IS, cleanup };
}

const FAST_CONFIG = {
  tabLoadTimeoutMs: 1500,
  messageTimeoutMs: 3000,
  backoffBaseMs: 10,
  backoffMaxMs: 40,
  pingDelayMs: 5,
  sleepSliceMs: 5,
};

function waitFor(predicate, timeoutMs = 5000, stepMs = 10) {
  return new Promise((resolve) => {
    const started = Date.now();
    const tick = async () => {
      let ok = false;
      try {
        ok = await predicate();
      } catch {
        ok = false;
      }
      if (ok) return resolve(true);
      if (Date.now() - started > timeoutMs) return resolve(false);
      setTimeout(tick, stepMs);
    };
    tick();
  });
}

module.exports = { createFakeBrowser, loadServiceWorker, makeStorageArea, FAST_CONFIG, waitFor };
