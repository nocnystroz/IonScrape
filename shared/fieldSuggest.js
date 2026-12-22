/*
 * IonScrape — autopropozycja kolumn po wyborze listy (v0.1.47, „Pierwszy
 * sukces”). Czysta logika (bez DOM): content script (content/content.js,
 * MSG.SUGGEST_FIELDS) zbiera surowych kandydatów z kilku pierwszych pozycji
 * listy, a ten moduł w panelu:
 *   - odrzuca kolumny puste w większości pozycji i stałe napisy (np. ten sam
 *     przycisk w każdej karcie),
 *   - rozpoznaje rolę (tytuł, cena, link, obraz, data, ocena, autor,
 *     kategoria, opis, tekst) z wartości i podpowiedzi (tag, klasy,
 *     nagłówek) i nadaje sensowną nazwę z _locales zamiast „Pole N”,
 *   - usuwa duplikaty (ta sama wartość pod innym selektorem) i pola już
 *     obecne w przepisie, porządkuje i przycina do MAX propozycji.
 * NIC nie jest zapisywane samo — panel pokazuje listę do zatwierdzenia.
 *
 * Surowy kandydat: { selector, selectorXPath, selectorType: 'css',
 *   attribute: 'text'|'href'|'src', samples: string[], filled, total,
 *   hints: { tag, cls, heading, inLink, time } }
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};

  const MAX = 12;
  const MIN_COVERAGE = 0.6;
  const ROLE_ORDER = ['title', 'price', 'link', 'image', 'date', 'rating', 'author', 'category', 'description', 'text'];
  const NAME_KEYS = {
    title: 'fsNameTitle',
    price: 'fsNamePrice',
    link: 'fsNameLink',
    image: 'fsNameImage',
    date: 'fsNameDate',
    rating: 'fsNameRating',
    author: 'fsNameAuthor',
    category: 'fsNameCategory',
    description: 'fsNameDescription',
    text: 'fsNameText',
  };
  // Podpowiedzi z klas / itemprop / data-testid (angielskie nazwy używane w
  // szablonach stron; dopasowanie do fragmentu słowa).
  const HINTS = [
    ['price', /price|cost|amount|prijs|preis|prix/i],
    ['rating', /rating|stars?\b|score|review/i],
    ['date', /\bdate|time\b|posted|published|datetime/i],
    ['author', /author|byline|writer|seller|vendor/i],
    ['category', /categor|breadcrumb|\btags?\b|genre/i],
    ['description', /desc|summary|excerpt|snippet|teaser|lead\b/i],
    ['title', /title|heading|\bname\b|headline|product-name/i],
  ];
  const DATE_RE = /\b(\d{4}[-./]\d{1,2}[-./]\d{1,2}|\d{1,2}[-./]\d{1,2}[-./]\d{2,4})\b/;
  const RATING_RE = /^\s*\d([.,]\d{1,2})?\s*(\/\s*(5|10)|★|☆|⭐)/;

  function t(k, ...a) {
    return global.IonScrape.t ? global.IonScrape.t(k, ...a) : k;
  }

  function nonEmpty(samples) {
    return (samples || []).filter((v) => v !== '' && v != null);
  }

  function avgLen(values) {
    return values.length ? values.reduce((a, v) => a + String(v).length, 0) / values.length : 0;
  }

  function looksPrice(values) {
    const FT = global.IonScrape.FieldTypes;
    if (!values.length) return false;
    const hits = values.filter((v) => v.length <= 40 && /\d/.test(v) && FT && FT.detectCurrency && FT.detectCurrency(v)).length;
    return hits / values.length >= 0.6;
  }

  function share(values, re) {
    return values.length ? values.filter((v) => re.test(v)).length / values.length : 0;
  }

  // Rola kandydata (bez uwzględnienia innych kandydatów).
  function roleOf(c) {
    if (c.attribute === 'src') return 'image';
    if (c.attribute === 'href') return 'link';
    const values = nonEmpty(c.samples);
    const h = c.hints || {};
    const cls = String(h.cls || '');
    if (looksPrice(values)) return 'price';
    if (h.time || share(values, DATE_RE) >= 0.6) return 'date';
    if (share(values, RATING_RE) >= 0.6) return 'rating';
    for (const [role, re] of HINTS) {
      if (re.test(cls)) {
        if (role === 'price' && !values.some((v) => /\d/.test(v))) continue;
        return role;
      }
    }
    const len = avgLen(values);
    if (h.heading && len <= 160) return 'title';
    if (len >= 60) return 'description';
    if (h.inLink && len >= 8 && len <= 140) return 'title';
    return 'text';
  }

  function numbered(base, n) {
    return n <= 1 ? base : t('fsNameNumbered', base, n);
  }

  // Lista propozycji gotowa do pokazania: [{ ...kandydat, role, name, checked, preview }].
  function build(raw, { existing = [], max = MAX } = {}) {
    const have = new Set((existing || []).map((f) => `${f.selector}|${f.attribute}`));
    const takenNames = new Set((existing || []).map((f) => String(f.name || '').toLowerCase()));
    const valueSigs = new Set();
    const out = [];
    for (const c of raw || []) {
      if (!c || !c.selector || !['text', 'href', 'src'].includes(c.attribute)) continue;
      if (have.has(`${c.selector}|${c.attribute}`)) continue;
      const values = nonEmpty(c.samples);
      const total = Math.max(1, c.total || (c.samples || []).length || 1);
      if (values.length / total < MIN_COVERAGE) continue;
      // Stały napis w każdej pozycji (etykieta, przycisk) — to nie są dane.
      if (c.attribute === 'text' && total >= 3 && new Set(values).size === 1) continue;
      if (c.attribute === 'text' && values.every((v) => v.length < 2)) continue;
      const sig = `${c.attribute === 'text' ? 'text' : c.attribute}|${(c.samples || []).join('\u0001')}`;
      if (valueSigs.has(sig)) continue;
      valueSigs.add(sig);
      out.push({ ...c, role: roleOf(c) });
    }
    // Jeden tytuł: pierwszy kandydat na tytuł zostaje, kolejne to „Tekst”.
    let titleSeen = false;
    for (const c of out) {
      if (c.role !== 'title') continue;
      if (titleSeen) c.role = 'text';
      titleSeen = true;
    }
    // Bez nagłówka: tekst linku z treścią staje się tytułem.
    if (!titleSeen) {
      const cand = out.find((c) => c.role === 'text' && c.hints && c.hints.inLink && avgLen(nonEmpty(c.samples)) >= 4);
      if (cand) cand.role = 'title';
    }
    const order = (r) => ROLE_ORDER.indexOf(r);
    const sorted = out
      .map((c, i) => ({ c, i }))
      .sort((a, b) => order(a.c.role) - order(b.c.role) || a.i - b.i)
      .map((x) => x.c)
      .slice(0, Math.max(0, max));
    const counters = {};
    let textShown = 0;
    return sorted.map((c) => {
      const base = t(NAME_KEYS[c.role] || 'fsNameText');
      let n = (counters[c.role] || 0) + 1;
      let name = numbered(base, n);
      while (takenNames.has(name.toLowerCase())) name = numbered(base, ++n);
      counters[c.role] = n;
      takenNames.add(name.toLowerCase());
      const isText = c.role === 'text';
      if (isText) textShown++;
      return {
        selector: c.selector,
        selectorXPath: c.selectorXPath || null,
        selectorType: 'css',
        attribute: c.attribute,
        role: c.role,
        name,
        type: c.attribute === 'src' ? 'image' : 'text',
        coverage: { filled: nonEmpty(c.samples).length, total: Math.max(1, c.total || 1) },
        preview: nonEmpty(c.samples).slice(0, 2),
        // Domyślnie zaznaczone: rozpoznane role i maks. 2 zwykłe teksty.
        checked: !isText || textShown <= 2,
      };
    });
  }

  global.IonScrape.FieldSuggest = { MAX, MIN_COVERAGE, ROLE_ORDER, NAME_KEYS, roleOf, build };
})(typeof window !== 'undefined' ? window : self);
