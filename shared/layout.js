/*
 * IonScrape — wspólny layout (header + przycisk fullscreen + stopka),
 * używany zarówno przez popup.html jak i options.html.
 * Wzorowany na components/Layout/Layout.tsx z wtyczki GSC Scraper tego
 * samego autora: heurystyka "isTab" wg szerokości okna + otwieranie tego
 * samego pliku jako pełnej karty przez chrome.tabs.create.
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};

  const TAB_MODE_BREAKPOINT = 650; // musi być zgodne z @media (min-width:650px) w layout.css
  // Okno „Cofnij” po usunięciu pojedynczej pozycji (Ustawienia, v0.1.46).
  const UNDO_MS = 8000;

  // ---------------------------------------------------------------------------
  // Powiadomienia (toasty)
  // ---------------------------------------------------------------------------

  function toast(host, message, { tone = 'ok', actionLabel = '', onAction = null, timeout = 7000 } = {}) {
    if (!host) return null;
    const doc = host.ownerDocument || document;
    const node = doc.createElement('div');
    node.className = 'ion-toast';
    node.dataset.tone = tone;
    if (tone === 'error') node.setAttribute('role', 'alert');
    const icon = doc.createElement('span');
    icon.className = 'ion-toast-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = { ok: '✓', info: 'ℹ', warn: '!', error: '✕' }[tone] || 'ℹ';
    const text = doc.createElement('span');
    text.className = 'ion-toast-text';
    text.textContent = message;
    node.append(icon, text);
    let timer = null;
    const close = () => {
      clearTimeout(timer);
      node.remove();
    };
    if (actionLabel && onAction) {
      const act = doc.createElement('button');
      act.type = 'button';
      act.className = 'ion-toast-action';
      act.textContent = actionLabel;
      act.addEventListener('click', async () => {
        close();
        await onAction();
      });
      node.appendChild(act);
    }
    const x = doc.createElement('button');
    x.type = 'button';
    x.className = 'ion-toast-close';
    x.setAttribute('aria-label', tr('ppToastClose'));
    x.textContent = '×';
    x.addEventListener('click', close);
    node.appendChild(x);
    host.appendChild(node);
    const arm = () => {
      clearTimeout(timer);
      if (timeout > 0) timer = setTimeout(close, timeout);
    };
    node.addEventListener('mouseenter', () => clearTimeout(timer));
    node.addEventListener('focusin', () => clearTimeout(timer));
    node.addEventListener('mouseleave', arm);
    node.addEventListener('focusout', arm);
    arm();
    while (host.children.length > 3) host.firstElementChild.remove();
    return { node, close };
  }

  // Kontener powiadomień strony (panel ma własny #ion-toasts w szablonie).
  function toastHost(doc = document) {
    let host = doc.getElementById('ion-toasts');
    if (!host) {
      host = doc.createElement('div');
      host.id = 'ion-toasts';
      host.className = 'ion-toasts';
      host.setAttribute('role', 'status');
      host.setAttribute('aria-live', 'polite');
      doc.body.appendChild(host);
    }
    return host;
  }

  // Usunięcie z „Cofnij” (okno UNDO_MS): onUndo przywraca DOKŁADNIE ten sam
  // rekord (to samo id); po sukcesie krótki toast restoredMessage.
  function undoToast(message, onUndo, { restoredMessage = '', host = null, timeout = UNDO_MS } = {}) {
    const h = host || toastHost();
    return toast(h, message, {
      tone: 'info',
      timeout,
      actionLabel: tr('ppToastUndo'),
      onAction: async () => {
        const res = await onUndo();
        if (res && res.ok === false) toast(h, res.error || tr('opUndoFailed'), { tone: 'warn', timeout: 6000 });
        else if (restoredMessage) toast(h, restoredMessage, { tone: 'ok', timeout: 4000 });
      },
    });
  }

  // ---------------------------------------------------------------------------
  // Walidacja inline (v0.1.46) — JEDEN helper dla panelu i Ustawień.
  //
  // Reguły (zakresy, wzorce) pochodzą z istniejących limitów w shared/* —
  // tu jest tylko prezentacja: komunikat przy polu (aria-describedby,
  // aria-live), stan błędu (aria-invalid + kolor + ikona + tekst) i blokada
  // przycisków akcji (aria-disabled + powód w tekście pomocniczym). Helper
  // NIE zmienia wartości ani tego, co moduły zapisują — tylko wcześniej i
  // czytelniej odrzuca akcję.
  //
  //   spec: { min, max, integer = true, optional = false, unit = '',
  //           kind: 'number' | 'text', check(raw, input) → komunikat | null }
  //   Validate.form(root, { fields: [[selektor | element, spec | (input) => spec]],
  //                         actions: [{ el, scope: [elementy] }], fallback: true })
  // ---------------------------------------------------------------------------

  let seq = 0;

  function numFmt(n) {
    const IS = global.IonScrape;
    try {
      return Number(n).toLocaleString(IS && IS.dateLocale ? IS.dateLocale() : 'pl-PL', { maximumFractionDigits: 3 });
    } catch {
      return String(n);
    }
  }

  function unitText(spec) {
    return spec.unit ? ` ${spec.unit}` : '';
  }

  function rangeMessage(spec) {
    const u = unitText(spec);
    if (spec.min != null && spec.max != null) return tr('valRange', numFmt(spec.min), numFmt(spec.max), u);
    if (spec.min != null) return tr('valMinOnly', numFmt(spec.min), u);
    if (spec.max != null) return tr('valMaxOnly', numFmt(spec.max), u);
    return '';
  }

  // Komunikat błędu albo null.
  function checkValue(input, spec) {
    if (!spec || !input) return null;
    const raw = String(input.value == null ? '' : input.value).trim();
    if (typeof spec.check === 'function') {
      const m = spec.check(raw, input);
      if (m) return m;
    }
    if (spec.kind === 'text') return null;
    if (raw === '') {
      if (input.validity && input.validity.badInput) return tr('valNotNumber');
      if (spec.optional) return null;
      return spec.min != null && spec.max != null ? tr('valEmptyRange', numFmt(spec.min), numFmt(spec.max), unitText(spec)) : tr('valEmpty');
    }
    const n = Number(raw.replace(',', '.'));
    if (!Number.isFinite(n)) return tr('valNotNumber');
    if (spec.integer !== false && !Number.isInteger(n)) return tr('valInteger');
    if ((spec.min != null && n < spec.min) || (spec.max != null && n > spec.max)) return rangeMessage(spec);
    return null;
  }

  // Zakres z istniejącej tablicy limitów [min, max(, domyślna)].
  function fromLimits(range, extra = {}) {
    const scale = extra.scale || 1;
    const out = { ...extra };
    delete out.scale;
    if (range && range.length) {
      out.min = range[0] == null ? null : Math.ceil(range[0] / scale);
      out.max = range[1] == null ? null : Math.floor(range[1] / scale);
    }
    return out;
  }

  function tokens(el, attr) {
    return String(el.getAttribute(attr) || '')
      .split(/\s+/)
      .filter(Boolean);
  }

  function setToken(el, attr, id, on) {
    const list = tokens(el, attr).filter((x) => x !== id);
    if (on) list.push(id);
    if (list.length) {
      if (el.getAttribute(attr) !== list.join(' ')) el.setAttribute(attr, list.join(' '));
    } else if (el.hasAttribute(attr)) el.removeAttribute(attr);
  }

  function fieldLabel(input) {
    const aria = input.getAttribute('aria-label');
    if (aria) return aria.trim().slice(0, 60);
    const lab = (input.labels && input.labels[0]) || input.closest('label');
    const text = lab ? String(lab.textContent || '').replace(/\s+/g, ' ').trim() : '';
    return (text || input.getAttribute('placeholder') || input.id || '?').slice(0, 60);
  }

  // Pokaż / zdejmij błąd przy polu (bez zmian w DOM, gdy stan ten sam).
  function markField(input, message) {
    const doc = input.ownerDocument;
    let box = input.__ionMsg && input.__ionMsg.isConnected ? input.__ionMsg : null;
    if (!message) {
      if (box) box.remove();
      input.__ionMsg = null;
      if (input.hasAttribute('aria-invalid')) input.removeAttribute('aria-invalid');
      if (input.classList.contains('ion-invalid')) input.classList.remove('ion-invalid');
      if (input.__ionMsgId) setToken(input, 'aria-describedby', input.__ionMsgId, false);
      return;
    }
    if (!input.__ionMsgId) input.__ionMsgId = `ion-vmsg-${++seq}`;
    if (!box) {
      box = doc.createElement('div');
      box.className = 'ion-field-msg';
      box.id = input.__ionMsgId;
      box.setAttribute('aria-live', 'polite');
      const icon = doc.createElement('span');
      icon.className = 'ion-field-msg-icon';
      icon.setAttribute('aria-hidden', 'true');
      icon.textContent = '⚠';
      const text = doc.createElement('span');
      text.className = 'ion-field-msg-text';
      box.append(icon, text);
      const anchor = input.closest('label') || input;
      anchor.insertAdjacentElement('afterend', box);
      input.__ionMsg = box;
    }
    const text = box.querySelector('.ion-field-msg-text');
    if (text.textContent !== message) text.textContent = message;
    if (input.getAttribute('aria-invalid') !== 'true') input.setAttribute('aria-invalid', 'true');
    if (!input.classList.contains('ion-invalid')) input.classList.add('ion-invalid');
    setToken(input, 'aria-describedby', input.__ionMsgId, true);
  }

  // Pole ukryte (zakładka, zwinięta karta, wyłączona sekcja) albo wyłączone
  // nie blokuje akcji — zapisze się tak jak dotąd (normalizacja modułu).
  function isLive(input, root) {
    if (!input.isConnected || input.disabled) return false;
    for (let n = input; n && n !== root.parentNode; n = n.parentElement) {
      if (n.hidden || (n.style && n.style.display === 'none')) return false;
    }
    return true;
  }

  function form(root, { fields = [], actions = [], fallback = true } = {}) {
    if (!root) return null;
    const doc = root.ownerDocument;
    const acts = actions.filter((a) => a && a.el).map((a) => ({ el: a.el, scope: (a.scope && a.scope.length ? a.scope : [root]).filter(Boolean), hint: null }));

    function specFor(input) {
      for (const [sel, spec] of fields) {
        const hit = typeof sel === 'string' ? input.matches && input.matches(sel) : sel === input;
        if (hit) return typeof spec === 'function' ? spec(input) : spec;
      }
      if (fallback && input.type === 'number' && (input.hasAttribute('min') || input.hasAttribute('max'))) {
        const num = (a) => (input.hasAttribute(a) && input.getAttribute(a) !== '' ? Number(input.getAttribute(a)) : null);
        const step = input.getAttribute('step');
        return { min: num('min'), max: num('max'), integer: !(step && /\.|any/.test(step)), optional: true };
      }
      return null;
    }

    function inputsIn(scope) {
      return [...scope.querySelectorAll('input, textarea')].filter((i) => i.type !== 'checkbox' && i.type !== 'radio' && i.type !== 'hidden' && i.type !== 'file');
    }

    function validate(input) {
      const spec = specFor(input);
      if (!spec) return null;
      // Atrybuty min/max zgodne z limitami w kodzie (podpowiedź przeglądarki = ta sama reguła).
      if (spec.kind !== 'text' && input.type === 'number') {
        for (const a of ['min', 'max']) {
          const v = spec[a] == null ? null : String(spec[a]);
          if (v === null ? input.hasAttribute(a) : input.getAttribute(a) !== v) {
            if (v === null) input.removeAttribute(a);
            else input.setAttribute(a, v);
          }
        }
      }
      const msg = isLive(input, root) ? checkValue(input, spec) : null;
      markField(input, msg);
      return msg;
    }

    function invalidIn(act) {
      const out = [];
      for (const scope of act.scope) for (const input of inputsIn(scope)) if (validate(input)) out.push(input);
      return out;
    }

    function setHint(act, bad) {
      const el = act.el;
      if (!bad.length) {
        if (act.hint) act.hint.remove();
        act.hint = null;
        if (el.getAttribute('aria-disabled') === 'true') el.removeAttribute('aria-disabled');
        el.classList.remove('ion-blocked');
        setToken(el, 'aria-describedby', el.__ionHintId || '', false);
        return;
      }
      if (!el.__ionHintId) el.__ionHintId = `ion-vhint-${++seq}`;
      if (!act.hint || !act.hint.isConnected) {
        act.hint = doc.createElement('div');
        act.hint.className = 'ion-action-hint';
        act.hint.id = el.__ionHintId;
        act.hint.setAttribute('aria-live', 'polite');
        el.insertAdjacentElement('afterend', act.hint);
      }
      const names = [...new Set(bad.map(fieldLabel))].slice(0, 3).join(', ');
      const text = `⚠ ${tr('valBlocked', names)}`;
      if (act.hint.textContent !== text) act.hint.textContent = text;
      if (el.getAttribute('aria-disabled') !== 'true') el.setAttribute('aria-disabled', 'true');
      el.classList.add('ion-blocked');
      setToken(el, 'aria-describedby', el.__ionHintId, true);
    }

    function refresh() {
      if (!root.isConnected) return true;
      const seen = new Set();
      let ok = true;
      for (const act of acts) {
        const bad = invalidIn(act);
        for (const b of bad) seen.add(b);
        if (bad.length) ok = false;
        setHint(act, bad);
      }
      // Pola spoza zakresów akcji — sam komunikat.
      for (const input of inputsIn(root)) if (!seen.has(input) && validate(input)) ok = false;
      return ok;
    }

    const onEdit = (e) => {
      const t = e.target;
      if (!t || !t.matches || !t.matches('input, textarea, select')) return;
      refresh();
    };
    root.addEventListener('input', onEdit);
    root.addEventListener('change', onEdit);

    // Blokada: kliknięcie zablokowanej akcji nie dochodzi do jej obsługi
    // (faza przechwytywania na korzeniu — przed handlerem przycisku).
    root.addEventListener(
      'click',
      (e) => {
        const act = acts.find((a) => a.el === e.target || (a.el.contains && a.el.contains(e.target)));
        if (!act) return;
        const bad = invalidIn(act);
        setHint(act, bad);
        if (!bad.length) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        const first = bad[0];
        for (let n = first.parentElement; n; n = n.parentElement) if (n.tagName === 'DETAILS' && !n.open) n.open = true;
        if (typeof first.focus === 'function') first.focus();
      },
      true
    );

    refresh();
    return { refresh, isValid: () => refresh(), validate, specFor, check: (input) => checkValue(input, specFor(input)) };
  }

  const Validate = { form, checkValue, fromLimits, markField };

  // Otwiera Ustawienia (v0.1.47): bez sekcji — chrome.runtime.openOptionsPage
  // (bez uprawnień; skupia już otwartą kartę Ustawień), z sekcją — nowa karta
  // z kotwicą (#history-card itd.; chrome.tabs.create nie wymaga `tabs`).
  function openOptions(section = '') {
    const rt = global.chrome && global.chrome.runtime;
    if (!rt) return false;
    if (!section && typeof rt.openOptionsPage === 'function') {
      try {
        const p = rt.openOptionsPage();
        if (p && typeof p.catch === 'function') p.catch(() => {});
        return true;
      } catch {
        /* spadamy do karty */
      }
    }
    const url = rt.getURL('options/options.html') + (section ? `#${encodeURIComponent(section)}` : '');
    if (global.chrome.tabs && typeof global.chrome.tabs.create === 'function') {
      global.chrome.tabs.create({ url });
      return true;
    }
    return false;
  }

  function buildHeader(title, isTab, fullscreenSearch, settings, brand) {
    const header = document.createElement('header');
    header.className = 'ion-header';

    // Logo ion301 w nagłówku (panel i Ustawienia), przed nazwą — nagłówek ma tło marki
    // w obu motywach, więc wariant „na ciemne tło” (biały napis).
    if (brand) {
      const a = document.createElement('a');
      a.className = 'ion-header-brand ion-brand-link';
      a.href = BRAND_URL.replace('browser-extension-footer', 'browser-extension-options');
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      const img = document.createElement('img');
      img.className = 'ion-brand-logo';
      img.src = LOGO_DARK_BG;
      img.alt = tr('brandLogoAlt');
      img.width = 74;
      img.height = 18;
      a.appendChild(img);
      header.appendChild(a);
    }

    const h1 = document.createElement('h1');
    h1.textContent = title;
    header.appendChild(h1);

    if (settings) {
      const gear = document.createElement('button');
      gear.type = 'button';
      gear.className = 'ion-settings-btn';
      gear.id = 'btn-open-settings';
      const label = tr('ppOpenSettings');
      gear.title = label;
      gear.setAttribute('aria-label', label);
      gear.textContent = '⚙';
      gear.addEventListener('click', () => openOptions());
      header.appendChild(gear);
    }

    if (!isTab) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ion-fullscreen-btn';
      const label = global.IonScrape.t ? global.IonScrape.t('opFullscreen') : 'opFullscreen';
      btn.title = label;
      btn.setAttribute('aria-label', label);
      btn.textContent = '⤢';
      btn.addEventListener('click', async () => {
        const path = location.pathname.replace(/^\//, '');
        // Strona może dostarczyć własne parametry (panel boczny przekazuje tu
        // ?tabId= karty docelowej). Bez tego nowo otwarta karta narzędzia
        // sama stałaby się kartą aktywną i narzędzie celowałoby w siebie.
        const search = fullscreenSearch ? await fullscreenSearch() : location.search;
        chrome.tabs.create({ url: chrome.runtime.getURL(path) + (search || '') });
      });
      header.appendChild(btn);
    }
    return header;
  }

  // Logotyp ion301 (v0.1.47): plik LOKALNY z paczki (assets/, pochodzenie:
  // docs/ion301-logo.md) — nic nie jest ładowane z sieci. Panel i Ustawienia
  // leżą piętro niżej (popup/, options/), stąd ścieżka względna ../assets/.
  // Link = zwykły link do ion301.com, otwierany dopiero kliknięciem.
  const BRAND_URL = 'https://ion301.com/?utm_source=ionscrape&utm_medium=browser-extension-footer';
  const LOGO_LIGHT_BG = '../assets/ion301-logo-light-bg.svg';
  const LOGO_DARK_BG = '../assets/ion301-logo-dark-bg.svg';

  function escAttr(v) {
    return String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  // Zgłoszenie błędu: nic nie wychodzi samo — to zwykłe linki. Do GitHuba trafia
  // tylko wersja wtyczki i przeglądarki (użytkownik widzi je przed wysłaniem),
  // nigdy adres przeglądanej strony.
  function bugReportUrl() {
    let version = '?';
    try {
      version = chrome.runtime.getManifest().version;
    } catch {
      /* jsdom / brak API */
    }
    const body = '\n\n---\nIonScrape ' + version + '\n' + navigator.userAgent;
    return 'https://github.com/nocnystroz/IonScrape/issues/new?body=' + encodeURIComponent(body);
  }

  function buildFooter() {
    const Rating = global.IonScrape.Rating;
    const reviewUrl = Rating ? Rating.reviewUrl() : '';
    const footer = document.createElement('footer');
    footer.className = 'ion-footer';
    const year = new Date().getFullYear();
    // Wariant logo wg motywu (jasne tło → ciemny napis; tryb ciemny → biały).
    const brand =
      '<p class="ion-footer-brand"><a href="' + BRAND_URL + '" target="_blank" rel="noopener noreferrer" class="ion-brand-link">' +
      '<picture><source srcset="' + LOGO_DARK_BG + '" media="(prefers-color-scheme: dark)" />' +
      '<img class="ion-brand-logo" src="' + LOGO_LIGHT_BG + '" alt="' + escAttr(tr('brandLogoAlt')) + '" width="62" height="15" /></picture></a></p>';
    footer.innerHTML =
      brand +
      '<p>© ' + year + ' IonScrape • Built by Michael Slawinski</p>' +
      '<p class="ion-footer-links">' +
        (reviewUrl ? '<a id="ion-rate" href="' + reviewUrl + '" target="_blank" rel="noopener noreferrer">' + escAttr(tr('rateButton')) + '</a>' : '') +
        '<a id="ion-report-bug" href="' + escAttr(bugReportUrl()) + '" target="_blank" rel="noopener noreferrer">' + escAttr(tr('ftReportBug')) + '</a>' +
        '<a href="https://ion301.com/' + (tr('uiLang') === 'pl' ? 'pl/kontakt/' : 'en/contact/') + '" target="_blank" rel="noopener noreferrer">' + escAttr(tr('ftContactAuthor')) + '</a>' +
      '</p>' +
      '<p class="ion-footer-links">' +
        '<a href="https://buymeacoffee.com/m.slawinski" target="_blank" rel="noopener noreferrer">Buy me a coffee ☕</a>' +
        '<a href="https://ion301.com/?utm_source=ionscrape&utm_medium=browser-extension-footer" target="_blank" rel="noopener noreferrer">Website</a>' +
        '<a href="https://linkedin.com/in/michael301" target="_blank" rel="noopener noreferrer">LinkedIn</a>' +
      '</p>';
    mountLanguageSelect(footer);
    const rate = footer.querySelector('#ion-rate');
    if (rate) {
      rate.addEventListener('click', () => Rating.disable());
      rate.addEventListener('auxclick', (e) => e.button === 1 && Rating.disable());
    }
    return footer;
  }

  // Wybór języka interfejsu (v0.1.50). Po zmianie — także zrobionej na innej
  // stronie wtyczki — strona ładuje się od nowa z nowymi napisami.
  function mountLanguageSelect(footer) {
    const IS = global.IonScrape;
    if (!IS.LANGUAGES) return;
    const rendered = IS.uiLangChoice();
    const row = document.createElement('p');
    row.className = 'ion-footer-lang';
    row.innerHTML =
      '<label>🌐 ' + escAttr(tr('ftLanguage')) + ' <select id="ion-ui-lang">' +
      [['', tr('ftLanguageAuto')], ...IS.LANGUAGES]
        .map(([code, name]) => '<option value="' + code + '"' + (code ? ' lang="' + code.split('_')[0] + '"' : '') + '>' + escAttr(name) + '</option>')
        .join('') +
      '</select></label>';
    const select = row.querySelector('select');
    select.value = rendered;
    select.addEventListener('change', async () => {
      await IS.setUiLang(select.value);
      global.location.reload();
    });
    footer.appendChild(row);
    const changed = global.chrome && chrome.storage && chrome.storage.onChanged;
    if (changed) {
      changed.addListener((changes, area) => {
        const c = area === 'local' && changes[IS.UI_LANG_KEY];
        if (c && ((c.newValue && c.newValue.lang) || '') !== rendered) global.location.reload();
      });
    }
  }

  // IonLayout.init({title, fullscreenSearch}) -> zwraca element <main>, do
  // którego strona wstawia swoją właściwą treść (odpowiednik `children`
  // w Layout.tsx). `fullscreenSearch` to opcjonalna funkcja (może być async)
  // zwracająca query string dla przycisku "otwórz w pełnej karcie".
  global.IonLayout = {
    init({ title = 'IonScrape', fullscreenSearch = null, settings = false, brand = true } = {}) {
      const isTab = window.innerWidth > TAB_MODE_BREAKPOINT;
      document.body.classList.toggle('ion-tab-mode', isTab);

      const page = document.createElement('div');
      page.className = 'ion-page';
      page.appendChild(buildHeader(title, isTab, fullscreenSearch, settings, brand));

      const main = document.createElement('main');
      main.id = 'ion-main-slot';
      page.appendChild(main);

      page.appendChild(buildFooter());
      document.body.appendChild(page);
      return main;
    },
    isTabMode() {
      return window.innerWidth > TAB_MODE_BREAKPOINT;
    },
    // Dwuetapowe potwierdzenie operacji destrukcyjnej bez blokującego
    // window.confirm(): pierwsze kliknięcie zmienia napis na „Kliknij
    // ponownie, aby potwierdzić” (na CONFIRM_MS), drugie wykonuje akcję.
    // Esc albo opuszczenie przycisku fokusem anuluje.
    confirmClick(btn, action, { ms = 4000, confirmLabel = '' } = {}) {
      let timer = null;
      let label = null;
      const reset = () => {
        clearTimeout(timer);
        timer = null;
        if (label !== null) btn.textContent = label;
        label = null;
        btn.classList.remove('ion-confirming');
      };
      btn.addEventListener('click', async (e) => {
        if (!btn.classList.contains('ion-confirming')) {
          e.preventDefault();
          label = btn.textContent;
          btn.textContent = confirmLabel || (global.IonScrape.t ? global.IonScrape.t('opConfirmAgain') : 'opConfirmAgain');
          btn.classList.add('ion-confirming');
          timer = setTimeout(reset, ms);
          return;
        }
        reset();
        await action(e);
      });
      btn.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') reset();
      });
      btn.addEventListener('blur', reset);
    },

    // ---------- Powiadomienia (toasty) z „Cofnij” — panel i Ustawienia ----------
    // IonLayout.toast(host, 'tekst', { tone: 'ok'|'info'|'warn'|'error',
    //   actionLabel, onAction, timeout }) → { node, close }. Nie znika spod
    // kursora/fokusu (inaczej „Cofnij” ucieka spod ręki); maks. 3 naraz.
    bugReportUrl,
    UNDO_MS,
    toast,
    toastHost,
    undoToast,
    // Walidacja inline pól formularzy (v0.1.46) — patrz Validate niżej.
    Validate,
    // Ustawienia z panelu (v0.1.47): openOptions() albo openOptions('history-card').
    openOptions,
  };

  function tr(k, ...a) {
    return global.IonScrape && global.IonScrape.t ? global.IonScrape.t(k, ...a) : k;
  }
})(window);
