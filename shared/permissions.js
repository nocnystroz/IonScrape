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

  // Buduje pełny zestaw wzorców (http+https) dla ręcznie wpisanej nazwy hosta.
  function originsForHostname(hostname) {
    const clean = hostname.trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    if (!clean) return [];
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
    originsForHostname,
    contains,
    request,
    remove,
    getAll,
  };
})(typeof window !== 'undefined' ? window : self);
