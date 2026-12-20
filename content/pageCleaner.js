/*
 * IonScrape — usuwanie popupów i elementów pobocznych z KLONU dokumentu
 * (albo klonu wskazanego elementu) przed konwersją do Markdown.
 *
 * Zasada: oryginalnej strony NIE ruszamy. Decyzje podejmujemy na
 * ORYGINALNYCH węzłach (tylko one mają policzone style — getComputedStyle
 * na odłączonym klonie nic nie zwraca), a usuwamy ODPOWIADAJĄCE im węzły
 * klonu. Odpowiedniość węzłów: cloneNode(true) daje identyczne drzewo, więc
 * i-ty element z querySelectorAll('*') oryginału odpowiada i-temu elementowi
 * klonu — pod warunkiem, że mapę budujemy synchronicznie, ZANIM cokolwiek
 * w klonie zmienimy.
 *
 * Reguły są listą (RULES) — każda ma kategorię, opcjonalne selektory CSS,
 * opcjonalny wzorzec dla tokenów class/id oraz opcjonalny test stylu.
 * Wzorce sprawdzamy na POJEDYNCZYCH tokenach klasy, nie na całym atrybucie
 * class — dzięki temu np. „ad-” nie łapie „lead-paragraph” ani „thread-”.
 *
 * Bezpieczniki (elementy nigdy nieusuwane):
 *  - korzeń klonu (w trybie elementu: sam wskazany element),
 *  - <html>, <head> i jego zawartość, <body>,
 *  - <main>, <article>, [role=main] oraz każdy ich przodek,
 *  - element zawierający większość (>50%) tekstu korzenia (gdy tekstu jest
 *    sporo) — chroni przed wycięciem całej treści przez wrapper o klasie
 *    np. „page-overlay”.
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};

  // Pojedynczy token class/id pasuje do wzorca?
  function tokensOf(el) {
    const out = [];
    const cls = el.getAttribute && el.getAttribute('class');
    if (cls) for (const t of cls.split(/\s+/)) if (t) out.push(t.toLowerCase());
    if (el.id) out.push(String(el.id).toLowerCase());
    return out;
  }

  const AD_HOSTS = /doubleclick\.net|googlesyndication\.com|googleadservices\.com|adservice\.google|amazon-adsystem\.com|taboola\.com|outbrain\.com|adnxs\.com|criteo\.(com|net)/i;

  const RULES = [
    {
      category: 'cookies',
      selectors: [
        '#onetrust-banner-sdk', '#onetrust-consent-sdk', '#CybotCookiebotDialog', '.cc-window', '.cky-consent-container',
        '[aria-label*="cookie" i]', '[aria-label*="consent" i]', '[aria-label*="zgod" i]',
      ],
      token: /cookie|consent|gdpr|^rodo$|^rodo[-_]|[-_]rodo$|^cmp$|^cmp[-_]|cookiebot|onetrust|didomi|usercentrics|quantcast/,
    },
    {
      category: 'dialogs',
      selectors: ['dialog', '[role="dialog"]', '[role="alertdialog"]', '[aria-modal="true"]'],
      token: /modal|popup|pop-up|lightbox|overlay|popover/,
    },
    {
      category: 'newsletter',
      token: /newsletter|subscribe|subscription|signup|sign-up|mailing|mailchimp|^mc4wp|optin|opt-in/,
    },
    {
      category: 'appBanner',
      token: /app-?banner|smart-?banner|smartbanner|install-?app|get-?the-?app|download-?app|open-in-app|app-promo/,
    },
    {
      category: 'chat',
      selectors: ['iframe[title*="chat" i]', 'iframe[src*="intercom" i]', 'iframe[src*="tawk.to" i]', 'iframe[src*="crisp.chat" i]'],
      token: /live-?chat|chat-?widget|chatbot|intercom|^drift|crisp|tawk|zendesk|zopim|livechat|hubspot-messages|fb-customerchat|tidio|olark|freshchat|smartsupp/,
    },
    {
      category: 'ads',
      selectors: [
        'ins.adsbygoogle', '[data-ad]', '[data-ad-slot]', '[data-ad-unit]', '[data-google-query-id]',
        '[aria-label="advertisement" i]', '[aria-label="reklama" i]', 'iframe[id^="google_ads"]',
      ],
      token: /^(ad|ads|adv|advert|adverts|advertisement|advertising|adsbygoogle|adslot|reklama|reklamy|sponsored|sponsor)$|^(ad|ads)[-_]|[-_](ad|ads)$|advert|sponsor|reklam/,
      test: (el) => el.tagName === 'IFRAME' && AD_HOSTS.test(el.getAttribute('src') || ''),
    },
    {
      category: 'social',
      selectors: [
        'a[href*="facebook.com/sharer"]', 'a[href*="twitter.com/intent"]', 'a[href*="x.com/intent"]',
        'a[href*="linkedin.com/shareArticle"]', 'a[href*="pinterest.com/pin/create"]', 'a[href^="whatsapp://send"]',
        'a[href*="wa.me/?text"]',
      ],
      token: /(^|[-_])(share|shares|sharing|social|socials|sharethis|addthis|addtoany|a2a|social-?links|follow-?us)([-_]|$)/,
    },
    {
      // Przypinane belki: position:fixed zawsze; sticky tylko dla belek
      // (header/nav/footer/role/wysoki z-index) — sticky nagłówki TABEL
      // i spisy treści w artykule zostają. Do tego heurystyka nakładek:
      // pozycjonowany absolutnie element z bardzo wysokim z-index.
      category: 'sticky',
      style: (el, cs) => {
        if (!cs) return false;
        const tag = el.tagName;
        if (/^(TH|TD|TR|THEAD|TBODY|TFOOT|TABLE|CAPTION)$/.test(tag)) return false;
        const z = parseInt(cs.zIndex, 10);
        if (cs.position === 'fixed') return true;
        if (cs.position === 'sticky') {
          const role = el.getAttribute('role') || '';
          return /^(HEADER|NAV|FOOTER)$/.test(tag) || /banner|navigation|contentinfo/.test(role) || z >= 10;
        }
        if (cs.position === 'absolute' && z >= 1000) return true;
        return false;
      },
    },
    {
      category: 'hidden',
      selectors: ['[hidden]', '[aria-hidden="true"]'],
      style: (el, cs) => !!cs && (cs.display === 'none' || cs.visibility === 'hidden'),
    },
    {
      // Tylko w trybie całej strony (w trybie elementu użytkownik sam
      // wskazał, co chce zapisać).
      category: 'structural',
      pageOnly: true,
      selectors: ['nav', 'aside', 'footer', '[role="navigation"]', '[role="complementary"]', '[role="contentinfo"]'],
    },
  ];

  // Węzły niewidoczne z natury (display:none w domyślnym arkuszu) albo
  // pomocnicze dla innych elementów — nie klasyfikujemy ich jako „ukrytych”.
  // script/style i tak wycina później htmlSnapshot.js.
  const SKIP_TAGS = /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|LINK|META|SOURCE|TRACK|PARAM|AREA|MAP|BR|WBR)$/;

  function safeMatches(el, selector) {
    try {
      return el.matches(selector);
    } catch {
      return false; // np. przeglądarka bez flagi „i” w selektorach atrybutów
    }
  }

  // Zwraca kategorię pierwszej pasującej reguły albo null.
  function classify(el, cs, mode) {
    const tokens = tokensOf(el);
    for (const rule of RULES) {
      if (rule.pageOnly && mode !== 'page') continue;
      if (rule.selectors && rule.selectors.some((s) => safeMatches(el, s))) return rule.category;
      if (rule.token && tokens.some((t) => rule.token.test(t))) return rule.category;
      if (rule.test && rule.test(el)) return rule.category;
      if (rule.style && rule.style(el, cs)) return rule.category;
    }
    return null;
  }

  function textLength(el) {
    return ((el && el.textContent) || '').replace(/\s+/g, ' ').trim().length;
  }

  /*
   * clean(cloneRoot, originalRoot, { mode: 'page'|'element', view })
   *  - cloneRoot: wynik originalRoot.cloneNode(true) — JEDYNE drzewo, które modyfikujemy,
   *  - originalRoot: żywy element strony (document.documentElement albo wskazany element),
   *  - view: okno do getComputedStyle (domyślnie window).
   * Zwraca { removed: liczba, byCategory: { kategoria: liczba } }.
   */
  function clean(cloneRoot, originalRoot, options = {}) {
    const mode = options.mode === 'element' ? 'element' : 'page';
    const view = options.view || global;
    const origEls = [...originalRoot.querySelectorAll('*')];
    const cloneEls = [...cloneRoot.querySelectorAll('*')];
    const result = { removed: 0, byCategory: {} };
    if (origEls.length !== cloneEls.length) return result; // klon nie odpowiada oryginałowi — bezpieczniej nic nie robić

    // Bezpieczniki: przodkowie treści głównej + elementy z większością tekstu.
    const protectedSet = new Set([originalRoot]);
    const mainEls = origEls.filter((el) => safeMatches(el, 'main, article, [role="main"]'));
    for (const m of mainEls) {
      for (let p = m; p && p !== originalRoot; p = p.parentElement) protectedSet.add(p);
    }
    const rootText = textLength(originalRoot);
    const bigText = rootText > 200 ? rootText * 0.5 : Infinity;

    const toRemove = [];
    const removedOrig = new Set();
    for (let i = 0; i < origEls.length; i++) {
      const el = origEls[i];
      const tag = el.tagName;
      if (tag === 'HTML' || tag === 'BODY' || tag === 'HEAD' || SKIP_TAGS.test(tag)) continue;
      if (el.closest('head')) continue; // <title>/<meta> potrzebne Readability
      if (protectedSet.has(el)) continue;
      // Przodek już idzie do usunięcia — nie liczymy podwójnie.
      if (el.parentElement && removedOrig.has(el.parentElement)) {
        removedOrig.add(el);
        continue;
      }
      let cs = null;
      try {
        cs = view.getComputedStyle ? view.getComputedStyle(el) : null;
      } catch {
        cs = null;
      }
      const category = classify(el, cs, mode);
      if (!category) continue;
      if (textLength(el) > bigText) continue; // wrapper z większością treści — zostaw
      removedOrig.add(el);
      toRemove.push({ node: cloneEls[i], category });
    }

    for (const { node, category } of toRemove) {
      node.remove();
      result.removed++;
      result.byCategory[category] = (result.byCategory[category] || 0) + 1;
    }
    return result;
  }

  global.IonScrape.PageCleaner = { RULES, classify, clean };
})(window);
