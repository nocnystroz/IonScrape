/*
 * IonScrape — paginacja przez PRAWDZIWĄ nawigację: narzędzia do adresów URL.
 *
 *  - wzorzec URL z licznikiem, np. "https://sklep.pl/lista?page={n}" z
 *    parametrami od/do/krok (tryb paginacji "url-pattern"),
 *  - normalizacja adresu do wykrywania pętli (ten sam URL odwiedzony drugi
 *    raz = koniec paginacji, zamiast kręcenia się w kółko),
 *  - podpowiedź wzorca na podstawie bieżącego adresu (?page=2, /page/2, /p2).
 *
 * Czysta logika, bez API Chrome — używana przez panel i service worker.
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};
  // Napisy UI (shared/strings.js; leniwie — moduł bywa ładowany bez niego w testach).
  const t = (k, ...a) => (global.IonScrape && global.IonScrape.t ? global.IonScrape.t(k, ...a) : k);

  const TOKEN = '{n}';
  const HARD_MAX_PAGES = 300;

  function buildPageUrl(pattern, n) {
    return String(pattern).split(TOKEN).join(String(n));
  }

  // Zwraca null, gdy wzorzec jest poprawny, albo czytelny komunikat błędu.
  function validatePattern(pattern) {
    if (!pattern || typeof pattern !== 'string') return t('cxUpEmpty');
    if (!pattern.includes(TOKEN)) return t('cxUpNoToken');
    let url;
    try {
      url = new URL(buildPageUrl(pattern, 1));
    } catch {
      return t('cxUpInvalid');
    }
    if (!/^https?:$/.test(url.protocol)) return t('cxUpScheme');
    return null;
  }

  // Uzupełnia brakujące/niepoprawne parametry licznika wartościami domyślnymi.
  function normalizeConfig(cfg) {
    const c = cfg || {};
    const toInt = (v, fallback) => {
      const n = parseInt(v, 10);
      return Number.isNaN(n) ? fallback : n;
    };
    const step = toInt(c.step, 1) || 1;
    const to = c.to === null || c.to === undefined || c.to === '' ? null : toInt(c.to, null);
    return { pattern: c.pattern || '', from: toInt(c.from, 1), to, step };
  }

  // Numer strony dla indeksu przebiegu (0 = pierwsza strona).
  function pageNumberAt(cfg, index) {
    const c = normalizeConfig(cfg);
    return c.from + index * c.step;
  }

  function isWithinRange(cfg, n) {
    const c = normalizeConfig(cfg);
    if (c.to === null) return true;
    return c.step > 0 ? n <= c.to : n >= c.to;
  }

  // Lista pierwszych `limit` adresów — do podglądu w panelu.
  function previewUrls(cfg, limit = 3) {
    const c = normalizeConfig(cfg);
    if (validatePattern(c.pattern)) return [];
    const out = [];
    for (let i = 0; i < Math.min(limit, HARD_MAX_PAGES); i++) {
      const n = pageNumberAt(c, i);
      if (!isWithinRange(c, n)) break;
      out.push(buildPageUrl(c.pattern, n));
    }
    return out;
  }

  // Postać adresu do porównań "czy byliśmy już tutaj": bez #fragmentu, z
  // posortowanymi parametrami zapytania, bez końcowego "/" w ścieżce.
  function normalizeUrl(url) {
    try {
      const u = new URL(url);
      u.hash = '';
      const params = [...u.searchParams.entries()].sort((a, b) =>
        a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : a[0] < b[0] ? -1 : 1
      );
      const search = params.length ? '?' + params.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&') : '';
      const pathname = u.pathname.length > 1 ? u.pathname.replace(/\/+$/, '') : u.pathname;
      return `${u.protocol}//${u.host.toLowerCase()}${pathname}${search}`;
    } catch {
      return String(url || '');
    }
  }

  // Podpowiada wzorzec na podstawie bieżącego adresu strony listy. Zwraca
  // { pattern, from } albo null, gdy w adresie nie widać numeru strony.
  function suggestPattern(url) {
    let u;
    try {
      u = new URL(url);
    } catch {
      return null;
    }
    const PAGE_PARAMS = ['page', 'p', 'strona', 'pg', 'paged', 'pagenumber', 'page_number', 'offset', 'start'];
    for (const [key, value] of u.searchParams.entries()) {
      if (PAGE_PARAMS.includes(key.toLowerCase()) && /^\d+$/.test(value)) {
        const marker = 'IONSCRAPE_N_MARKER';
        u.searchParams.set(key, marker);
        return { pattern: u.toString().replace(marker, TOKEN), from: parseInt(value, 10) };
      }
    }
    const m = u.pathname.match(/^(.*\/(?:page|strona|p)[/-]?)(\d+)(\/?)$/i);
    if (m) {
      u.pathname = `${m[1]}__N__${m[3]}`;
      return { pattern: u.toString().replace('__N__', TOKEN), from: parseInt(m[2], 10) };
    }
    // Brak numeru w adresie (pierwsza strona) — zaproponuj ?page={n} od 1.
    u.searchParams.set('page', 'IONSCRAPE_N_MARKER');
    return { pattern: u.toString().replace('IONSCRAPE_N_MARKER', TOKEN), from: 1, guessed: true };
  }

  global.IonScrape.UrlPattern = {
    TOKEN,
    HARD_MAX_PAGES,
    buildPageUrl,
    validatePattern,
    normalizeConfig,
    pageNumberAt,
    isWithinRange,
    previewUrls,
    normalizeUrl,
    suggestPattern,
  };
})(typeof window !== 'undefined' ? window : self);
