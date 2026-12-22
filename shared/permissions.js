/*
 * IonScrape — obsługa uprawnień domenowych (chrome.permissions.*).
 * Żadna domena nie jest dostępna domyślnie — dostęp zawsze przechodzi
 * przez chrome.permissions.request wywołane w reakcji na gest użytkownika
 * (także opcjonalny, domyślnie wyłączony tryb „wszystkie strony”, v0.1.48).
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};

  // Buduje wzorzec originu z pełnego URL-a, np. "https://example.com/*"
  function originFromUrl(url) {
    try {
      const u = new URL(url);
      if (!/^https?:$/.test(u.protocol)) return null;
      return `${u.protocol}//${u.hostname}/*`;
    } catch {
      return null;
    }
  }

  function hostnameFromOrigin(origin) {
    try {
      return new URL(origin.replace(/\*$/, '')).hostname;
    } catch {
      return origin.replace(/^https?:\/\//, '').replace(/\/\*$/, '');
    }
  }

  // Prawdziwa nazwa hosta — bez wieloznaczników. Whitelist ma działać
  // domena-po-domenie; bez tej walidacji wpisanie np. "*" albo "*.com" w
  // polu "dodaj domenę ręcznie" poprosiłoby o dostęp do WSZYSTKICH stron
  // (bo dokładnie takie wzorce są zadeklarowane w optional_host_permissions),
  // co całkowicie omijałoby sens whitelisty.
  const HOSTNAME_RE = /^(localhost|(\d{1,3}\.){3}\d{1,3}|(?=.{1,253}$)(?:[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63})$/i;

  function isValidHostname(hostname) {
    return typeof hostname === 'string' && !hostname.includes('*') && HOSTNAME_RE.test(hostname);
  }

  // Buduje pełny zestaw wzorców (http+https) dla ręcznie wpisanej nazwy hosta.
  // Zwraca [] (odrzuca żądanie) dla czegokolwiek innego niż pojedyncza,
  // konkretna domena — patrz komentarz przy HOSTNAME_RE.
  function originsForHostname(hostname) {
    const clean = hostname.trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    if (!isValidHostname(clean)) return [];
    return [`https://${clean}/*`, `http://${clean}/*`];
  }

  function contains(origins) {
    return new Promise((resolve) => {
      chrome.permissions.contains({ origins }, (granted) => resolve(!!granted));
    });
  }

  function request(origins) {
    return new Promise((resolve) => {
      chrome.permissions.request({ origins }, (granted) => resolve(!!granted));
    });
  }

  function remove(origins) {
    return new Promise((resolve) => {
      chrome.permissions.remove({ origins }, (removed) => resolve(!!removed));
    });
  }

  function getAll() {
    return new Promise((resolve) => {
      chrome.permissions.getAll((result) => resolve((result && result.origins) || []));
    });
  }

  // ---------- Opcjonalny tryb „Zezwól na wszystkie strony” (v0.1.48) ----------
  //
  // Wzorce są już zadeklarowane w optional_host_permissions — manifest nie
  // dostaje nic nowego. Tryb jest DOMYŚLNIE WYŁĄCZONY, włącza się wyłącznie
  // z gestu użytkownika (po potwierdzeniu, shared/broadAccess.js) i daje
  // panelowi jedno: adres każdej karty (tab.url), więc panel może od razu
  // zaproponować włączenie wtyczki na domenie zamiast odsyłać do ikony.
  //
  // KLUCZOWE: przy szerokiej zgodzie chrome.permissions.contains([origin])
  // zwraca true dla KAŻDEJ domeny. Dlatego „czy wtyczka może działać na tej
  // domenie” (wstrzyk content scriptów, przebiegi, harmonogram, zadania w
  // tle) sprawdza isApproved(), a nie samo contains():
  //  - bez trybu szerokiego isApproved ≡ contains (zachowanie sprzed v0.1.48),
  //  - w trybie szerokim domena musi być JAWNIE włączona: konkretny wzorzec
  //    Chrome dla tej domeny (zgoda per domena / chrome://extensions) albo
  //    aktywny wpis na whiteliście IonScrape (kliknięcie „Zezwól na tej
  //    domenie” w panelu — w trybie szerokim Chrome nie pokazuje już okna,
  //    bo zgoda jest objęta szerokim wzorcem, więc jawność zapisujemy sami).
  const BROAD_ORIGINS = ['http://*/*', 'https://*/*'];

  // Wzorzec obejmujący wszystkie hosty (host „*”) albo <all_urls>.
  function isBroadPattern(origin) {
    if (origin === '<all_urls>') return true;
    return /^(\*|https?):\/\/\*\//.test(String(origin || ''));
  }

  // Szeroki tryb = Chrome ma przyznany choć jeden szeroki wzorzec. Liczymy
  // z getAll (a nie z contains), bo contains([wzorzec]) nie odróżnia
  // „przyznano szeroki wzorzec” od „przyznano coś, co go obejmuje”.
  async function hasBroadAccess() {
    if (!chrome.permissions || typeof chrome.permissions.getAll !== 'function') return false;
    try {
      return (await getAll()).some(isBroadPattern);
    } catch {
      return false;
    }
  }

  // MUSI być wołane synchronicznie w obsłudze kliknięcia (przed await) —
  // chrome.permissions.request wymaga gestu użytkownika.
  function requestBroad() {
    return request(BROAD_ORIGINS.slice());
  }

  // Cofa WYŁĄCZNIE szerokie wzorce — zgody per domena (konkretne wzorce)
  // zostają nietknięte.
  async function removeBroad() {
    const granted = (await getAll()).filter(isBroadPattern);
    const toRemove = [...new Set([...BROAD_ORIGINS, ...granted])];
    return remove(toRemove);
  }

  // Czy konkretny (nieszeroki) wzorzec Chrome obejmuje ten host,
  // np. "https://sklep.test/*" albo "*://*.sklep.test/*".
  function patternCoversHost(pattern, hostname) {
    const m = /^(\*|https?):\/\/([^/]+)\//.exec(String(pattern || ''));
    if (!m || m[2] === '*') return false;
    const host = m[2].toLowerCase();
    const h = String(hostname || '').toLowerCase();
    if (host === h) return true;
    if (host.startsWith('*.')) {
      const base = host.slice(2);
      return h === base || h.endsWith('.' + base);
    }
    return false;
  }

  // „Ta domena jest jawnie zatwierdzona” — patrz komentarz przy BROAD_ORIGINS.
  async function isApproved(origin) {
    if (!origin || !(await contains([origin]))) return false;
    if (!(await hasBroadAccess())) return true;
    const hostname = hostnameFromOrigin(origin);
    const granted = await getAll();
    if (granted.some((p) => !isBroadPattern(p) && patternCoversHost(p, hostname))) return true;
    const S = global.IonScrape.Storage;
    if (!S || typeof S.getDomains !== 'function') return false;
    const domains = (await S.getDomains()) || {};
    return !!(domains[hostname] && domains[hostname].active);
  }

  // Cel wstrzyknięcia content scriptu. Bez trybu szerokiego: allFrames
  // (Chrome sam pominie ramki z niezatwierdzonych domen — jak dotąd). W
  // trybie szerokim Chrome wstrzyknąłby wszystko do KAŻDEJ ramki (reklamy,
  // widżety, obce iframe), więc najpierw jedną linijką pytamy ramki o adres
  // i wstrzykujemy tylko do ramki głównej (wywołujący sprawdził już jej
  // domenę) i do ramek z domen jawnie zatwierdzonych.
  async function injectionTarget(tabId) {
    if (!(await hasBroadAccess())) return { tabId, allFrames: true };
    let results = [];
    try {
      results = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: frameUrlProbe });
    } catch {
      results = [];
    }
    const frameIds = [0];
    const cache = new Map();
    for (const r of results || []) {
      if (!r || typeof r.frameId !== 'number' || r.frameId === 0) continue;
      const origin = originFromUrl(r.result);
      if (!origin) continue;
      if (!cache.has(origin)) cache.set(origin, await isApproved(origin));
      if (cache.get(origin)) frameIds.push(r.frameId);
    }
    return { tabId, frameIds };
  }

  // Samowystarczalna (executeScript serializuje ją bez domknięć).
  function frameUrlProbe() {
    return location.href;
  }

  // Lista ramek (IonScrape.Frames) widoczna dla wtyczki: w trybie szerokim
  // tylko ramka główna i ramki z domen jawnie zatwierdzonych — tak samo jak
  // bez niego (gdzie resztę ukrywa sam Chrome).
  async function filterFrames(frames) {
    const list = frames || [];
    if (!(await hasBroadAccess())) return list;
    const out = [];
    for (const f of list) {
      if (f.frameId === 0) out.push(f);
      else if (await isApproved(originFromUrl(f.url))) out.push(f);
    }
    return out;
  }

  // Po cofnięciu trybu szerokiego: domeny włączone TYLKO w tym trybie
  // (wpis na whiteliście bez własnej zgody Chrome) tracą dostęp — oznaczamy
  // je jako cofnięte, żeby whitelist mówiła prawdę. Zwraca [{hostname, origin}].
  async function reconcileDomains() {
    const S = global.IonScrape.Storage;
    if (!S || typeof S.getDomains !== 'function') return [];
    const lost = [];
    const domains = (await S.getDomains()) || {};
    for (const [hostname, info] of Object.entries(domains)) {
      if (!info || !info.active || !info.origin) continue;
      if (!(await contains([info.origin]))) {
        await S.deactivateDomain(hostname);
        lost.push({ hostname, origin: info.origin });
      }
    }
    return lost;
  }

  global.IonScrape.Permissions = {
    originFromUrl,
    hostnameFromOrigin,
    isValidHostname,
    originsForHostname,
    contains,
    request,
    remove,
    getAll,
    BROAD_ORIGINS,
    isBroadPattern,
    hasBroadAccess,
    requestBroad,
    removeBroad,
    patternCoversHost,
    isApproved,
    injectionTarget,
    filterFrames,
    reconcileDomains,
  };
})(typeof window !== 'undefined' ? window : self);
