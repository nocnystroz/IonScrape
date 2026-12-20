/*
 * IonScrape — obsługa ramek (<iframe>).
 *
 * frameId z Chrome NIE jest stabilny między przeładowaniami strony, więc w
 * przepisie zapisujemy opis ramki (origin + ścieżka jej adresu, nazwa,
 * indeks wśród ramek), a przy każdym uruchomieniu odnajdujemy aktualny
 * frameId przez chrome.scripting.executeScript({allFrames:true, func:probe})
 * — wynik zawiera frameId KAŻDEJ ramki, do której mamy dostęp, bez
 * dodatkowego uprawnienia "webNavigation".
 *
 * Uwaga prywatności: Chrome wstrzyknie skrypt tylko do ramek, do których
 * domen użytkownik dał zgodę — ramki z innych, niezatwierdzonych domen są
 * dla wtyczki niewidoczne (i takie mają pozostać).
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};
  // Napisy UI (shared/strings.js; leniwie — moduł bywa ładowany bez niego w testach).
  const t = (k, ...a) => (global.IonScrape && global.IonScrape.t ? global.IonScrape.t(k, ...a) : k);

  // Funkcja wstrzykiwana do każdej ramki — MUSI być samowystarczalna
  // (executeScript serializuje ją bez domknięć).
  function probe() {
    let isTop = true;
    try {
      isTop = window.top === window;
    } catch {
      isTop = false;
    }
    return {
      url: location.href,
      isTop,
      name: window.name || '',
      title: document.title || '',
      hasIonScrape: !!window.__ionscrapeInjected,
    };
  }

  function frameKey(url) {
    try {
      const u = new URL(url);
      return `${u.origin}${u.pathname}`;
    } catch {
      return String(url || '');
    }
  }

  // Wyniki executeScript -> uporządkowana lista { frameId, url, isTop, name, title, index }.
  function fromInjectionResults(results) {
    const list = (results || [])
      .filter((r) => r && r.result && typeof r.frameId === 'number')
      .map((r) => ({ frameId: r.frameId, ...r.result }))
      .sort((a, b) => a.frameId - b.frameId);
    let sub = 0;
    for (const f of list) f.index = f.frameId === 0 ? 0 : ++sub;
    return list;
  }

  // Opis ramki do zapisu w przepisie (null = ramka główna).
  function descriptor(frameInfo) {
    if (!frameInfo || frameInfo.frameId === 0 || frameInfo.isTop) return null;
    return { key: frameKey(frameInfo.url), url: frameInfo.url, name: frameInfo.name || '', index: frameInfo.index || 0 };
  }

  // Dopasowanie opisu z przepisu do aktualnej listy ramek. Kolejność:
  // dokładny klucz (origin+ścieżka) -> nazwa ramki -> ten sam origin -> indeks.
  // Zwraca frameId albo null, gdy ramki nie da się odnaleźć.
  function pick(desc, frames) {
    if (!desc) return 0;
    const subs = (frames || []).filter((f) => f.frameId !== 0);
    if (!subs.length) return null;
    const byKey = subs.filter((f) => frameKey(f.url) === desc.key);
    if (byKey.length === 1) return byKey[0].frameId;
    if (byKey.length > 1 && desc.name) {
      const named = byKey.find((f) => f.name === desc.name);
      if (named) return named.frameId;
    }
    if (byKey.length) return byKey[0].frameId;
    if (desc.name) {
      const named = subs.find((f) => f.name === desc.name);
      if (named) return named.frameId;
    }
    let origin = null;
    try {
      origin = new URL(desc.url).origin;
    } catch {
      /* brak */
    }
    const sameOrigin = origin ? subs.filter((f) => f.url.startsWith(origin + '/')) : [];
    if (sameOrigin.length === 1) return sameOrigin[0].frameId;
    const byIndex = subs.find((f) => f.index === desc.index);
    return byIndex ? byIndex.frameId : null;
  }

  function label(frameInfo) {
    if (!frameInfo || frameInfo.frameId === 0) return t('cxFrameMain');
    let host = frameInfo.url;
    try {
      const u = new URL(frameInfo.url);
      host = u.hostname + u.pathname;
    } catch {
      /* zostaw */
    }
    const text = frameInfo.name ? t('cxFrameLabelNamed', frameInfo.index, frameInfo.name, host) : t('cxFrameLabel', frameInfo.index, host);
    return String(text).slice(0, 90);
  }

  global.IonScrape.Frames = { probe, frameKey, fromInjectionResults, descriptor, pick, label };
})(typeof window !== 'undefined' ? window : self);
