/*
 * IonScrape — strażnik strony: czy załadowana strona to PRAWDZIWA lista,
 * czy „nieprawdziwa strona” (ekran logowania, CAPTCHA, wyzwanie Cloudflare,
 * baner/ściana zgody, blokada lub limit zapytań, strona błędu podana z
 * kodem 200, pusta strona). Działa w content scripcie (dostęp do DOM), nie
 * w service workerze. Od v0.1.39.
 *
 * Wynik: { category: ok|login|captcha|blocked|error|consent|empty,
 *          level: ok|suspect|reject, reasons: string[], title }
 *
 * ZASADY (heurystyka ma OSTRZEGAĆ z jasnym powodem, a nie cicho kasować):
 *  - jeśli selektor listy znalazł elementy (rowCount > 0), żaden sygnał nie
 *    daje „reject” — najwyżej „suspect” (wiersze zostają, przebieg dostaje
 *    alert). Dzięki temu zwykła strona z formularzem logowania w nagłówku
 *    albo z ukrytym reCAPTCHA v3 w stopce jest „ok”;
 *  - „reject” tylko przy braku listy ORAZ twardym sygnale (widoczny tekst
 *    weryfikacji, ramka/widżet CAPTCHA, tytuł wyzwania Cloudflare, tytuł/
 *    nagłówek błędu lub blokady, formularz hasła na stronie wyglądającej
 *    na logowanie, ściana zgody, prawie pusta strona);
 *  - brak listy na zwykłej stronie z treścią = „empty/suspect” (zmiana
 *    struktury strony albo legalnie pusta lista) — wiersze i tak są puste,
 *    ale przebieg dostaje alert;
 *  - wtyczka NIE obchodzi CAPTCHA ani zabezpieczeń — tylko je wykrywa.
 *
 * Kod HTTP strony nie jest dostępny w content scripcie — „404 z kodem 200”
 * rozpoznajemy po tytule/nagłówku, nie po statusie.
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};

  // Napisy UI z shared/strings.js (leniwie — moduł bywa ładowany bez niego).
  const t = (k, ...a) => (global.IonScrape && global.IonScrape.t ? global.IonScrape.t(k, ...a) : k);

  const MAX_TEXT = 20000;
  const SHORT_TEXT = 1500; // „krótka” strona — typowa dla ekranów błędu/blokady
  const BLANK_TEXT = 40;

  const RE = {
    captchaText:
      /verify (?:that )?you are (?:a )?human|are you (?:a )?(?:human|robot)|i'?m not a robot|confirm you(?:'re| are) (?:a )?human|complete the (?:security )?check|security check to access|please complete the captcha|potwierdź,? że nie jesteś robotem|nie jestem robotem|potwierdź,? że jesteś człowiekiem|weryfikacja,? czy jesteś człowiekiem|przepisz kod z obrazka/i,
    cloudflareTitle: /^(?:just a moment|attention required|one more step|please wait|checking your browser|chwileczkę|jeszcze chwila)/i,
    cloudflareText: /checking (?:if the site connection is secure|your browser before accessing)|enable javascript and cookies to continue|ddos protection by|performance (?:&|and) security by cloudflare/i,
    blocked:
      /access denied|access to this page has been denied|\b403\b|forbidden|\b429\b|too many requests|rate limit(?:ed)?|you have been blocked|request (?:was )?blocked|temporarily blocked|unusual traffic|dostęp zabroniony|odmowa dostępu|brak dostępu|zbyt wiele (?:żądań|zapytań)|zostałeś zablokowany|zostałaś zablokowana|tymczasowo zablokowan/i,
    error:
      /\b(?:404|410|500|502|503|504)\b|not found|page (?:doesn'?t|does not) exist|server error|internal server error|service unavailable|bad gateway|gateway time-?out|nie znaleziono|strona nie istnieje|nie ma takiej strony|błąd serwera|usługa niedostępna|wystąpił błąd/i,
    // Słowa błędu bez gołych numerów — dla stron Z LISTĄ („Kolekcja 404” to nie błąd).
    errorWords: /page not found|not found|nie znaleziono|strona nie istnieje|nie ma takiej strony|internal server error|server error|błąd serwera|service unavailable|bad gateway/i,
    loginWords: /zaloguj|logowanie|log ?in\b|sign ?in\b|login\b|uwierzytelni|authenticat/i,
    loginPath: /(?:^|[/_-])(?:login|logowanie|signin|sign-in|auth|account\/login|zaloguj)(?:[/?#._-]|$)/i,
    consentText: /cookies?|ciasteczk|zgod[aęy]|consent|prywatnoś|privacy|rodo|gdpr|partner(?:zy|ów|s)/i,
  };

  const CAPTCHA_HARD = [
    'iframe[src*="recaptcha/api2/anchor"]',
    'iframe[src*="recaptcha/api2/bframe"]',
    'iframe[src*="google.com/recaptcha"]',
    'iframe[src*="hcaptcha.com"]',
    'iframe[src*="challenges.cloudflare.com"]',
    '.g-recaptcha',
    '.h-captcha',
    '.cf-turnstile',
    '#px-captcha',
    '#captcha',
    '[id*="captcha" i] input',
    'form[action*="captcha" i]',
  ];
  const CAPTCHA_SOFT = ['script[src*="recaptcha"]', 'script[src*="hcaptcha"]', 'script[src*="turnstile"]', '[data-sitekey]'];
  const CLOUDFLARE_HARD = ['#challenge-form', '#challenge-running', '#cf-challenge-running', '.cf-browser-verification', '#cf-wrapper #cf-error-details', 'form#challenge-form'];
  const CLOUDFLARE_SOFT = ['script[src*="/cdn-cgi/challenge-platform/"]'];
  const CONSENT_SELECTORS = [
    '#onetrust-banner-sdk',
    '#onetrust-consent-sdk',
    '#CybotCookiebotDialog',
    '.fc-consent-root',
    '#didomi-host',
    '#usercentrics-root',
    '#qc-cmp2-container',
    '.cmp-container',
    '#cmpbox',
    '[id*="cookie-consent" i]',
    '[class*="cookie-consent" i]',
    '[aria-label*="consent" i]',
    '[aria-label*="zgod" i]',
  ];
  const CONSENT_HOSTS = /^(?:consent\.(?:google|youtube|yahoo)\.|guce\.yahoo\.|consent\.)/i;

  function norm(s) {
    return String(s || '').replace(/\s+/g, ' ').trim();
  }

  // Tekst „widoczny” (bez script/style/noscript/template), z limitem.
  function visibleText(doc) {
    const root = doc.body || doc.documentElement;
    if (!root) return '';
    const parts = [];
    let len = 0;
    const walker = doc.createTreeWalker(root, 4 /* SHOW_TEXT */);
    for (let n = walker.nextNode(); n && len < MAX_TEXT; n = walker.nextNode()) {
      const p = n.parentElement;
      if (p && p.closest('script,style,noscript,template')) continue;
      const t = n.textContent;
      if (!t || !t.trim()) continue;
      parts.push(t);
      len += t.length;
    }
    return norm(parts.join(' ')).slice(0, MAX_TEXT);
  }

  function any(doc, selectors) {
    for (const s of selectors) {
      try {
        const el = doc.querySelector(s);
        if (el) return s;
      } catch {
        /* selektor nieobsługiwany przez przeglądarkę — pomiń */
      }
    }
    return null;
  }

  function headingText(doc) {
    const h = doc.querySelector('h1') || doc.querySelector('h2');
    return h ? norm(h.textContent).slice(0, 200) : '';
  }

  function passwordForms(doc) {
    const inputs = [...doc.querySelectorAll('input[type="password" i]')];
    return inputs.length;
  }

  // Zbiera sygnały (bez decyzji) — osobno, żeby testy mogły je sprawdzać.
  function signals(doc, loc) {
    const title = norm(doc.title).slice(0, 200);
    const heading = headingText(doc);
    const text = visibleText(doc);
    const head = `${title} ${heading}`;
    const short = text.length < SHORT_TEXT;
    const host = (loc && loc.hostname) || '';
    const path = (loc && `${loc.pathname || ''}${loc.search || ''}`) || '';
    const captchaHardSel = any(doc, CAPTCHA_HARD);
    const cfHardSel = any(doc, CLOUDFLARE_HARD);
    const consentSel = any(doc, CONSENT_SELECTORS);
    return {
      title,
      heading,
      textLength: text.length,
      short,
      blank: text.length < BLANK_TEXT && !doc.querySelector('img,video,canvas,svg,iframe,table,ul li,ol li'),
      captchaText: RE.captchaText.test(text.slice(0, 5000)) || RE.captchaText.test(head),
      captchaHard: captchaHardSel,
      captchaSoft: any(doc, CAPTCHA_SOFT),
      cloudflareTitle: RE.cloudflareTitle.test(title),
      cloudflareHard: cfHardSel,
      cloudflareText: RE.cloudflareText.test(text.slice(0, 5000)),
      cloudflareSoft: any(doc, CLOUDFLARE_SOFT),
      blockedHead: RE.blocked.test(head),
      blockedText: short && RE.blocked.test(text),
      errorHead: RE.error.test(head),
      errorWordsHead: RE.errorWords.test(head),
      errorText: short && text.length < 600 && RE.error.test(text),
      passwords: passwordForms(doc),
      loginHead: RE.loginWords.test(head),
      loginPath: RE.loginPath.test(path),
      consent: !!consentSel || CONSENT_HOSTS.test(host),
      consentText: short && RE.consentText.test(text),
    };
  }

  function result(category, level, reasons, s) {
    return { category, level, reasons, title: s.title };
  }

  // rowCount: liczba elementów listy znalezionych selektorem przepisu.
  function classify(doc = global.document, { rowCount = 0, loc = global.location } = {}) {
    const s = signals(doc, loc);
    const hasList = rowCount > 0;
    const challenge = s.cloudflareTitle || s.cloudflareHard || s.cloudflareText;
    const captcha = s.captchaText || !!s.captchaHard;

    if (hasList) {
      // Lista jest — co najwyżej ostrzeżenie (wiersze zostają).
      if (challenge && (s.cloudflareTitle || s.cloudflareHard)) return result('captcha', 'suspect', [t('sxGuardListCf', s.title, rowCount)], s);
      if (s.captchaText) return result('captcha', 'suspect', [t('sxGuardListCaptcha', rowCount)], s);
      if (s.blockedHead) return result('blocked', 'suspect', [t('sxGuardListBlocked', s.title || s.heading, rowCount)], s);
      if (s.errorWordsHead && s.short) return result('error', 'suspect', [t('sxGuardListError', s.title || s.heading, rowCount)], s);
      return result('ok', 'ok', [], s);
    }

    // Brak listy — szukamy przyczyny.
    if (challenge) {
      const why = s.cloudflareTitle ? t('sxGuardCfTitle', s.title) : s.cloudflareHard ? t('sxGuardCfForm', s.cloudflareHard) : t('sxGuardCfText');
      return result('captcha', 'reject', [why], s);
    }
    if (captcha) {
      const why = s.captchaHard ? t('sxGuardCaptchaEl', s.captchaHard) : t('sxGuardCaptchaText');
      return result('captcha', 'reject', [why], s);
    }
    if (s.blockedHead || s.blockedText) {
      return result('blocked', 'reject', [t('sxGuardBlocked', (s.blockedHead ? (RE.blocked.test(s.title) ? s.title : s.heading || s.title) : t('sxGuardPageText')).slice(0, 120))], s);
    }
    if (s.passwords) {
      if (s.loginHead || s.loginPath || s.short) {
        return result('login', 'reject', [s.loginHead ? t('sxGuardLoginHead', s.title || s.heading) : s.loginPath ? t('sxGuardLoginPath') : t('sxGuardLoginShort')], s);
      }
      return result('login', 'suspect', [t('sxGuardLoginSuspect')], s);
    }
    if (s.errorHead || s.errorText) {
      return result('error', 'reject', [t('sxGuardError', (s.title || s.heading || t('sxGuardPageText')).slice(0, 120))], s);
    }
    if (s.consent && (s.short || s.consentText)) {
      return result('consent', 'reject', [t('sxGuardConsent')], s);
    }
    if (s.blank) return result('empty', 'reject', [t('sxGuardBlank', s.textLength)], s);
    if (s.captchaSoft || s.cloudflareSoft) {
      return result('captcha', 'suspect', [t('sxGuardScripts', s.captchaSoft || s.cloudflareSoft)], s);
    }
    return result('empty', 'suspect', [t('sxGuardNoList')], s);
  }

  // Automatyzacja kliknięć (v0.1.42): czy strona to ekran CAPTCHA /
  // wyzwanie Cloudflare / blokada. Wtedy sekwencja ZATRZYMUJE się (albo
  // czeka na użytkownika) — wtyczka nie obchodzi zabezpieczeń. Ściana
  // zgody i formularz logowania NIE zatrzymują (sekwencja może je obsłużyć
  // kliknięciem; hasła i tak wpisuje wyłącznie użytkownik).
  function automationCheck(doc = global.document, loc = global.location) {
    const s = signals(doc, loc);
    if (s.cloudflareTitle || s.cloudflareHard || s.cloudflareText) {
      return { blocked: true, category: 'captcha', reason: t('sxGuardAutoCf', s.title) };
    }
    if (s.captchaHard || s.captchaText) {
      return { blocked: true, category: 'captcha', reason: s.captchaHard ? t('sxGuardAutoCaptchaEl', s.captchaHard) : t('sxGuardAutoCaptchaText') };
    }
    if (s.blockedHead) return { blocked: true, category: 'blocked', reason: t('sxGuardAutoBlocked', (s.title || s.heading).slice(0, 120)) };
    return { blocked: false, category: 'ok', reason: '' };
  }

  global.IonScrape.PageGuard = { classify, signals, visibleText, automationCheck, RE };
})(typeof window !== 'undefined' ? window : self);
