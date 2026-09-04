/*
 * IonScrape — obsługa uprawnień domenowych (chrome.permissions.*).
 * Żadna domena nie jest dostępna domyślnie — dostęp zawsze przechodzi
 * przez chrome.permissions.request wywołane w reakcji na gest użytkownika.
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
      chrome.permissions.getAll((result) => resolve(result.origins || []));
    });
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
  };
})(typeof window !== 'undefined' ? window : self);
