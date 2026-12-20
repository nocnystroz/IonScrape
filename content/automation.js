/*
 * IonScrape — automatyzacja kliknięć W STRONIE (content script, v0.1.42):
 * wykonanie POJEDYNCZEGO kroku (sekwencją steruje service worker —
 * background/automationRunner.js), ocena warunków `if`/pętli, nagrywanie
 * kroków, wskazanie elementu dla edytora i podświetlenie selektora.
 *
 * Działa wyłącznie tam, gdzie wtyczka ma zgodę domeny (content script jest
 * wstrzykiwany dopiero po zgodzie). Zasady:
 *  - NAGRYWANIE tylko obserwuje: nasłuch w fazie capture, `passive`, bez
 *    preventDefault/stopPropagation — strona działa normalnie. Zdarzenia
 *    syntetyczne (isTrusted=false, np. z odtwarzania) są ignorowane.
 *  - Pola wrażliwe (password, autocomplete z „cc-…”, hasła, OTP, nazwy z
 *    pass/pwd/card/cvv/pesel…) — wartość NIGDY nie opuszcza strony: krok
 *    `type` powstaje z pustą wartością i znacznikiem „wprowadź ręcznie”,
 *    a przy odtwarzaniu content script ODMAWIA wpisania (needsUser) — także
 *    gdy przepis (np. złośliwy) twierdzi, że pole nie jest wrażliwe.
 *  - Zdarzenia są syntetyczne (isTrusted=false): klik = pointer/mouse down/up
 *    + element.click(); wpisywanie przez natywny setter wartości (pola
 *    sterowane przez React) + `input`/`change`. Niektóre strony ignorują
 *    nie-zaufane zdarzenia — to ograniczenie opisane w README.
 *  - Przed akcją: scrollIntoView, sprawdzenie widoczności, zasłonięcia
 *    (elementFromPoint), disabled/readonly/aria-disabled — z jasnym powodem.
 *  - Strażnik strony (content/pageGuard.js): CAPTCHA/wyzwanie/blokada =
 *    krok NIE jest wykonywany (status 'captcha'), wtyczka niczego nie obchodzi.
 *  - Selektory i teksty to wyłącznie dane (querySelector/XPath), brak eval.
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};
  if (global.IonScrape.AutoContent) return; // ponowne wstrzyknięcie — moduł już działa

  const IS = global.IonScrape;
  const A = () => IS.Automation;
  const Sel = () => IS.Selector;
  const MSG = () => IS.MSG || {};
  // Napisy UI (shared/strings.js, wstrzykiwany przed tym plikiem). Nazwa „i18n”,
  // bo „t” jest tu zmienną celu kroku (readyTarget).
  const i18n = (k, ...a) => (IS.t ? IS.t(k, ...a) : k);

  const docId = 'd-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  const applied = new Map(); // klucz idempotencji → wynik (ten sam dokument)
  let trustSynthetic = false; // TYLKO testy (świat izolowany — strona tego nie ustawi)

  const INTERACTIVE =
    'a,button,[role="button"],[role="link"],[role="tab"],[role="menuitem"],[role="option"],[role="checkbox"],[role="switch"],[role="radio"],input,select,textarea,label,summary,[onclick],[contenteditable=""],[contenteditable="true"]';
  const TEXT_CANDIDATES =
    'a,button,[role="button"],[role="link"],[role="tab"],[role="menuitem"],[role="option"],input[type="submit"],input[type="button"],summary,label,[aria-label]';

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  function norm(s) {
    return String(s || '').replace(/\s+/g, ' ').trim();
  }

  function win(el) {
    return (el && el.ownerDocument && el.ownerDocument.defaultView) || global;
  }

  function isOverlay(el) {
    return !!(el && el.closest && el.closest('[id^="ionscrape-"]'));
  }

  // ---------- Selektory: rozwiązywanie i generowanie ----------

  function labelOf(el) {
    if (!el) return '';
    const aria = el.getAttribute && el.getAttribute('aria-label');
    if (aria) return norm(aria).slice(0, 80);
    if (el.tagName === 'INPUT' && ['submit', 'button'].includes(String(el.type).toLowerCase())) return norm(el.value).slice(0, 80);
    return norm(el.innerText !== undefined && el.innerText !== '' ? el.innerText : el.textContent).slice(0, 80);
  }

  function byText(text) {
    const want = norm(text).toLowerCase();
    if (!want) return [];
    const all = Sel().collectElementsDeep(document.body || document.documentElement, 20000).filter((el) => el.matches && el.matches(TEXT_CANDIDATES));
    const exact = all.filter((el) => labelOf(el).toLowerCase() === want);
    if (exact.length) return exact;
    return all.filter((el) => labelOf(el).toLowerCase().includes(want));
  }

  // { el, count, how: 'selector'|'text'|null, error? }
  function resolve(step) {
    let list = [];
    let error = null;
    if (step.selector) {
      try {
        if (step.selectorType === 'xpath') {
          const n = Sel().resolveXPath(step.selector);
          list = n && n.nodeType === 1 ? [n] : [];
        } else list = Sel().querySelectorAllDeep(step.selector, document);
      } catch (err) {
        error = i18n('axRtBadSelector', String((err && err.message) || err).slice(0, 80));
      }
    }
    if (list.length) return { el: list[0], count: list.length, how: 'selector' };
    if (step.text) {
      const t = byText(step.text);
      if (t.length) return { el: t[0], count: t.length, how: 'text' };
    }
    return { el: null, count: 0, how: null, error };
  }

  function looksGenerated(id) {
    return /\d{4,}|[a-f0-9]{8,}|^(?:ember|react|radix|headlessui|mui|rc-|:r)|:/i.test(id);
  }

  function cssIdent(v) {
    if (global.CSS && typeof global.CSS.escape === 'function') return global.CSS.escape(v);
    return String(v).replace(/([^\w-])/g, '\\$1').replace(/^(\d)/, '\\3$1 ');
  }

  function cssStr(v) {
    return String(v).replace(/[\r\n]+/g, ' ').replace(/["\\]/g, '\\$&');
  }

  function uniqueIn(root, sel, el) {
    try {
      const all = root.querySelectorAll(sel);
      return all.length === 1 && all[0] === el;
    } catch {
      return false;
    }
  }

  // Stabilny selektor: id → data-testid/test/qa/cy → name → aria-label,
  // każdy zweryfikowany jako UNIKALNY w swoim drzewie; inaczej selektor
  // z istniejącego silnika (selectorEngine, także przez shadow DOM „>>>”).
  function stableSelector(el) {
    const S = Sel();
    const tree = el.getRootNode ? el.getRootNode() : document;
    const inShadow = S.isShadowRoot(tree);
    const root = inShadow ? tree : document;
    const tag = el.tagName.toLowerCase();
    const cands = [];
    if (el.id && !looksGenerated(el.id)) cands.push(`#${cssIdent(el.id)}`);
    for (const a of ['data-testid', 'data-test', 'data-qa', 'data-cy', 'data-test-id']) {
      const v = el.getAttribute(a);
      if (v) cands.push(`[${a}="${cssStr(v)}"]`);
    }
    const name = el.getAttribute('name');
    if (name && ['input', 'select', 'textarea', 'button'].includes(tag)) cands.push(`${tag}[name="${cssStr(name)}"]`);
    const aria = el.getAttribute('aria-label');
    if (aria) cands.push(`${tag}[aria-label="${cssStr(aria)}"]`);
    const role = el.getAttribute('role');
    if (role && aria) cands.push(`[role="${cssStr(role)}"][aria-label="${cssStr(aria)}"]`);
    const found = cands.find((c) => uniqueIn(root, c, el));
    if (!found) return S.getCssSelector(el);
    return inShadow ? `${S.getCssSelector(tree.host)} >>> ${found}` : found;
  }

  function frameDescriptor() {
    let top = true;
    try {
      top = global.top === global;
    } catch {
      top = false;
    }
    if (top) return null;
    return { key: `${global.location.origin}${global.location.pathname}`, url: global.location.href, name: global.name || '', index: 0 };
  }

  // ---------- Stan elementu ----------

  function hasLayout() {
    const r = document.documentElement.getBoundingClientRect();
    return r.height > 0 || r.width > 0;
  }

  function styleHidden(el) {
    for (let n = el; n && n.nodeType === 1; n = Sel().composedParent(n)) {
      if (n.hidden) return true;
      const cs = win(n).getComputedStyle(n);
      if (cs.display === 'none') return true;
      if (n === el && (cs.visibility === 'hidden' || cs.visibility === 'collapse')) return true;
    }
    return false;
  }

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    if (styleHidden(el)) return false;
    if (hasLayout()) {
      const rects = el.getClientRects();
      if (!rects.length) return false;
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) return false;
    }
    return true;
  }

  // Zasłonięcie: elementFromPoint w środku elementu (tylko z prawdziwym layoutem).
  function obscuredBy(el) {
    if (!hasLayout() || typeof document.elementFromPoint !== 'function') return null;
    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    const vw = global.innerWidth || document.documentElement.clientWidth;
    const vh = global.innerHeight || document.documentElement.clientHeight;
    if (x < 0 || y < 0 || x > vw || y > vh) return null; // poza ekranem — nie oceniamy
    let hit = document.elementFromPoint(x, y);
    while (hit && hit.shadowRoot && hit.shadowRoot.elementFromPoint) {
      const inner = hit.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    if (!hit || hit === el) return null;
    const C = Sel().containsDeep;
    if (C(el, hit) || C(hit, el)) return null;
    const lab = hit.closest && hit.closest('label');
    if (lab && lab.control === el) return null;
    if (isOverlay(hit)) return null;
    return hit;
  }

  function isDisabled(el) {
    if (el.disabled === true) return true;
    for (let n = el; n && n.nodeType === 1; n = Sel().composedParent(n)) {
      if (n.getAttribute('aria-disabled') === 'true') return true;
      if (n.tagName === 'FIELDSET' && n.disabled) return true;
    }
    return false;
  }

  function describeEl(el) {
    if (!el) return '';
    const id = el.id ? `#${el.id}` : '';
    const cls = el.classList && el.classList.length ? `.${[...el.classList].slice(0, 2).join('.')}` : '';
    return `<${el.tagName.toLowerCase()}${id}${cls}>`;
  }

  function fieldDescriptor(el) {
    return {
      tag: el.tagName,
      inputType: el.tagName === 'INPUT' ? String(el.getAttribute('type') || el.type || 'text').toLowerCase() : '',
      name: el.getAttribute('name') || '',
      id: el.id || '',
      autocomplete: el.getAttribute('autocomplete') || '',
      ariaLabel: el.getAttribute('aria-label') || '',
      placeholder: el.getAttribute('placeholder') || '',
    };
  }

  function isSensitiveElement(el) {
    if (!el || el.nodeType !== 1) return false;
    if (A().isSensitiveDescriptor(fieldDescriptor(el))) return true;
    // Etykieta pola (<label for>) z „hasło/password/karta”.
    const labels = el.labels ? [...el.labels] : [];
    return labels.some((l) => /has(?:ł|l)o|password|karty|card|cvv|pesel/i.test(l.textContent || ''));
  }

  function isTextEntry(el) {
    if (!el) return false;
    if (el.isContentEditable || el.getAttribute('contenteditable') === 'true' || el.getAttribute('contenteditable') === '') return true;
    if (el.tagName === 'TEXTAREA') return true;
    if (el.tagName !== 'INPUT') return false;
    return !A().NO_TEXT_INPUT_TYPES.includes(String(el.getAttribute('type') || 'text').toLowerCase()) || String(el.getAttribute('type') || '').toLowerCase() === 'password';
  }

  // ---------- Podświetlenie i etykiety na stronie ----------

  let flashTimer = null;
  function flash(el, label, color) {
    try {
      let box = document.getElementById('ionscrape-auto-box');
      if (!box) {
        box = document.createElement('div');
        box.id = 'ionscrape-auto-box';
        const tag = document.createElement('span');
        tag.className = 'ionscrape-auto-tag';
        box.appendChild(tag);
        document.documentElement.appendChild(box);
      }
      const r = el.getBoundingClientRect();
      box.style.cssText = `top:${r.top - 3}px;left:${r.left - 3}px;width:${r.width + 6}px;height:${r.height + 6}px;display:block;border-color:${color || '#7c3aed'};`;
      box.firstChild.textContent = label || '';
      box.firstChild.style.background = color || '#7c3aed';
      clearTimeout(flashTimer);
      flashTimer = setTimeout(() => {
        box.style.display = 'none';
      }, 1200);
    } catch {
      /* podświetlenie jest opcjonalne */
    }
  }

  // ---------- Zdarzenia ----------

  function fire(el, type, Ctor, init) {
    const w = win(el);
    const C = (Ctor && w[Ctor]) || w.Event;
    try {
      return el.dispatchEvent(new C(type, { bubbles: true, cancelable: true, composed: true, ...(init || {}) }));
    } catch {
      return el.dispatchEvent(new w.Event(type, { bubbles: true, cancelable: true }));
    }
  }

  function pointerCtor(el) {
    return win(el).PointerEvent ? 'PointerEvent' : 'MouseEvent';
  }

  function center(el) {
    try {
      const r = el.getBoundingClientRect();
      return { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
    } catch {
      return {};
    }
  }

  function doClick(el) {
    const pos = { ...center(el), button: 0, view: win(el) };
    const P = pointerCtor(el);
    fire(el, 'pointerdown', P, { ...pos, pointerType: 'mouse', isPrimary: true });
    fire(el, 'mousedown', 'MouseEvent', pos);
    if (typeof el.focus === 'function') el.focus();
    fire(el, 'pointerup', P, { ...pos, pointerType: 'mouse', isPrimary: true });
    fire(el, 'mouseup', 'MouseEvent', pos);
    if (typeof el.click === 'function') el.click();
    else fire(el, 'click', 'MouseEvent', pos);
  }

  function doHover(el) {
    const pos = { ...center(el), view: win(el) };
    const P = pointerCtor(el);
    fire(el, 'pointerover', P, pos);
    fire(el, 'pointerenter', P, { ...pos, bubbles: false });
    fire(el, 'mouseover', 'MouseEvent', pos);
    fire(el, 'mouseenter', 'MouseEvent', { ...pos, bubbles: false });
    fire(el, 'pointermove', P, pos);
    fire(el, 'mousemove', 'MouseEvent', pos);
  }

  // Natywny setter wartości (prototyp z okna elementu) — pola sterowane
  // przez React śledzą wartość przez setter instancji; ominięcie go sprawia,
  // że zdarzenie `input` zostaje rozpoznane jako zmiana.
  function setNativeValue(el, value) {
    const w = win(el);
    const proto = el.tagName === 'TEXTAREA' ? w.HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? w.HTMLSelectElement.prototype : w.HTMLInputElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc && desc.set) desc.set.call(el, value);
    else el.value = value;
  }

  const KEY_CODES = { Enter: 13, Tab: 9, Escape: 27, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, Backspace: 8, Delete: 46, Home: 36, End: 35, PageUp: 33, PageDown: 34, Space: 32 };

  function focusables() {
    return [...document.querySelectorAll('a[href],button,input,select,textarea,[tabindex]')].filter((e) => !e.disabled && e.tabIndex >= 0 && isVisible(e));
  }

  function doPress(el, key) {
    const k = key === 'Space' ? ' ' : key;
    const init = { key: k, code: key === 'Space' ? 'Space' : key, keyCode: KEY_CODES[key], which: KEY_CODES[key] };
    const notPrevented = fire(el, 'keydown', 'KeyboardEvent', init);
    if (key === 'Enter') fire(el, 'keypress', 'KeyboardEvent', { ...init, charCode: 13 });
    let effect = '';
    if (notPrevented) {
      if (key === 'Enter') {
        const form = el.form || (el.closest && el.closest('form'));
        if (el.tagName === 'INPUT' && form) {
          // Niejawne wysłanie formularza (jak przeglądarka dla Enter w polu).
          const btn = form.querySelector('button:not([type]),button[type="submit"],input[type="submit"]');
          if (btn) btn.click();
          else if (typeof form.requestSubmit === 'function') form.requestSubmit();
          effect = i18n('axRtFormSubmitted');
        } else if (el.matches && el.matches('button,a[href],[role="button"],[role="link"],summary')) {
          el.click();
          effect = i18n('axRtActivated');
        }
      } else if (key === 'Tab') {
        const list = focusables();
        const i = list.indexOf(document.activeElement);
        const next = list[(i + 1) % Math.max(1, list.length)];
        if (next && next.focus) next.focus();
      }
    }
    fire(el, 'keyup', 'KeyboardEvent', init);
    return effect;
  }

  // ---------- Wykonanie kroku ----------

  function ok(extra) {
    return { status: 'ok', docId, url: global.location.href, ...(extra || {}) };
  }

  function fail(code, message, extra) {
    return { status: 'error', code, message, docId, url: global.location.href, ...(extra || {}) };
  }

  const REASON_KEYS = { notFound: 'axRtNotFound', hidden: 'axRtHidden', obscured: 'axRtObscured', disabled: 'axRtDisabled' };
  const reason = (code) => i18n(REASON_KEYS[code]);

  // Czeka (do timeoutMs) na element gotowy do akcji. Zwraca { el } albo błąd z powodem.
  async function readyTarget(step, { needVisible = true, timeoutMs, shouldStop } = {}) {
    const deadline = Date.now() + Math.max(0, timeoutMs != null ? timeoutMs : step.timeoutMs || 10000);
    let last = { code: 'notFound', detail: '' };
    for (;;) {
      const r = resolve(step);
      if (r.error) return fail('badSelector', r.error);
      if (r.el) {
        if (needVisible && !isVisible(r.el)) last = { code: 'hidden', detail: describeEl(r.el) };
        else if (isDisabled(r.el)) last = { code: 'disabled', detail: describeEl(r.el) };
        else {
          if (needVisible && typeof r.el.scrollIntoView === 'function') {
            try {
              r.el.scrollIntoView({ block: 'center', inline: 'center' });
            } catch {
              /* ignoruj */
            }
          }
          const cover = needVisible ? obscuredBy(r.el) : null;
          if (cover) last = { code: 'obscured', detail: i18n('axRtObscuredDetail', describeEl(r.el), describeEl(cover)) };
          else return { el: r.el, how: r.how, count: r.count };
        }
      } else last = { code: 'notFound', detail: step.selector || step.text || '' };
      if (Date.now() >= deadline || (shouldStop && shouldStop())) break;
      await sleep(100);
    }
    const waited = Math.round((step.timeoutMs || 10000) / 1000);
    return fail(last.code, last.detail ? i18n('axRtWaitedDetail', reason(last.code), last.detail, waited) : i18n('axRtWaited', reason(last.code), waited));
  }

  async function waitUntil(pred, timeoutMs) {
    const deadline = Date.now() + Math.max(0, timeoutMs);
    for (;;) {
      if (pred()) return true;
      if (Date.now() >= deadline) return false;
      await sleep(100);
    }
  }

  function guardCheck() {
    if (!IS.PageGuard || !IS.PageGuard.automationCheck) return null;
    const g = IS.PageGuard.automationCheck(document, global.location);
    if (!g.blocked) return null;
    return { status: 'captcha', category: g.category, message: i18n('axRtCaptcha', g.reason), docId, url: global.location.href };
  }

  async function execute(step, opts) {
    const vars = opts.vars || {};
    const label = opts.label || A().TYPE_LABELS[step.type] || step.type;
    const color = '#7c3aed';
    const prep = async (target) => {
      if (opts.highlight) {
        flash(target.el, label, color);
        await sleep(250);
      }
      return target.el;
    };
    switch (step.type) {
      case 'click': {
        const t = await readyTarget(step);
        if (t.status) return t;
        doClick(await prep(t));
        return ok({ how: t.how });
      }
      case 'hover': {
        const t = await readyTarget(step);
        if (t.status) return t;
        doHover(await prep(t));
        return ok();
      }
      case 'type': {
        const t = await readyTarget(step);
        if (t.status) return t;
        const el = t.el;
        // Pole wrażliwe — także gdy przepis twierdzi inaczej: nie wpisujemy.
        if (step.sensitive || step.manual || isSensitiveElement(el)) {
          flash(el, i18n('axRtFlashManual'), '#dc2626');
          if (el.focus) el.focus();
          return { status: 'needsUser', code: 'sensitive', message: i18n('axRtSensitiveType'), docId, url: global.location.href };
        }
        if (!isTextEntry(el)) return fail('notEditable', i18n('axRtNotEditable', describeEl(el)));
        if (el.readOnly) return fail('readonly', i18n('axRtReadonly', describeEl(el)));
        await prep(t);
        const value = A().renderTemplate(step.value, vars).slice(0, A().LIMITS.text);
        if (el.focus) el.focus();
        if (el.tagName !== 'INPUT' && el.tagName !== 'TEXTAREA') {
          el.textContent = step.clear ? value : el.textContent + value;
          fire(el, 'input', 'InputEvent', { inputType: 'insertText', data: value });
        } else {
          setNativeValue(el, step.clear ? value : el.value + value);
          fire(el, 'input', 'InputEvent', { inputType: 'insertText', data: value });
          fire(el, 'change', 'Event');
        }
        return ok();
      }
      case 'select': {
        const t = await readyTarget(step);
        if (t.status) return t;
        const el = t.el;
        if (el.tagName !== 'SELECT') return fail('notSelect', i18n('axRtNotSelect', describeEl(el)));
        if (isSensitiveElement(el)) return { status: 'needsUser', code: 'sensitive', message: i18n('axRtSensitiveSelect'), docId, url: global.location.href };
        const want = A().renderTemplate(step.value, vars);
        const opts2 = [...el.options];
        const opt =
          step.by === 'label'
            ? opts2.find((o) => norm(o.text) === norm(want)) || opts2.find((o) => norm(o.text).toLowerCase() === norm(want).toLowerCase())
            : opts2.find((o) => o.value === want);
        if (!opt) return fail('noOption', i18n(step.by === 'label' ? 'axRtNoOptionLabel' : 'axRtNoOptionValue', want));
        await prep(t);
        setNativeValue(el, opt.value);
        opt.selected = true;
        fire(el, 'input', 'Event');
        fire(el, 'change', 'Event');
        return ok();
      }
      case 'check':
      case 'uncheck': {
        const t = await readyTarget(step);
        if (t.status) return t;
        const el = t.el;
        const want = step.type === 'check';
        const isInput = el.tagName === 'INPUT' && ['checkbox', 'radio'].includes(String(el.type).toLowerCase());
        const role = el.getAttribute('role');
        if (!isInput && !['checkbox', 'switch', 'radio'].includes(role)) return fail('notCheckable', i18n('axRtNotCheckable', describeEl(el)));
        const state = () => (isInput ? !!el.checked : el.getAttribute('aria-checked') === 'true');
        if (state() === want) return ok({ note: i18n(want ? 'axRtAlreadyChecked' : 'axRtAlreadyUnchecked') });
        if (!want && (String(el.type).toLowerCase() === 'radio' || role === 'radio')) return fail('radioUncheck', i18n('axRtRadioUncheck'));
        doClick(await prep(t));
        if (state() !== want) return fail('notToggled', i18n('axRtNotToggled'));
        return ok();
      }
      case 'press': {
        if (!A().KEYS.includes(step.key)) return fail('badKey', i18n('axRtBadKey', step.key));
        let el = document.activeElement || document.body;
        if (step.selector || step.text) {
          const t = await readyTarget(step);
          if (t.status) return t;
          el = await prep(t);
          if (el.focus) el.focus();
        }
        const effect = doPress(el, step.key);
        return ok({ note: effect });
      }
      case 'scroll': {
        try {
          if (step.mode === 'element') {
            const t = await readyTarget(step, { needVisible: false });
            if (t.status) return t;
            if (t.el.scrollIntoView) t.el.scrollIntoView({ block: 'center' });
            if (opts.highlight) flash(t.el, label, color);
          } else {
            let box = null;
            if (step.selector) {
              const r = resolve(step);
              box = r.el;
              if (!box) return fail('notFound', `${reason('notFound')}: ${step.selector}`);
            }
            const se = document.scrollingElement || document.documentElement;
            if (step.mode === 'end') {
              if (box) box.scrollTop = box.scrollHeight;
              else global.scrollTo(0, se.scrollHeight);
            } else if (box) box.scrollTop += step.px;
            else global.scrollBy(0, step.px);
          }
        } catch (err) {
          return fail('scroll', i18n('axRtScrollFailed', String((err && err.message) || err).slice(0, 80)));
        }
        return ok();
      }
      case 'wait': {
        const tm = step.timeoutMs || 10000;
        if (step.mode === 'time') {
          await sleep(Math.min(step.ms || 0, A().LIMITS.waitMs[1]));
          return ok();
        }
        if (step.mode === 'url') {
          const start = global.location.href;
          const okUrl = await waitUntil(() => (step.value ? global.location.href.includes(step.value) : global.location.href !== start), tm);
          return okUrl ? ok() : fail('timeout', i18n('axRtUrlTimeout', Math.round(tm / 1000)));
        }
        if (step.mode === 'text') {
          const want = norm(A().renderTemplate(step.value, vars)).toLowerCase();
          const scope = () => (step.selector ? resolve(step).el : document.body);
          const okText = await waitUntil(() => {
            const s = scope();
            return !!s && norm(s.textContent).toLowerCase().includes(want);
          }, tm);
          return okText ? ok() : fail('timeout', i18n('axRtTextTimeout', step.value, Math.round(tm / 1000)));
        }
        const pred = {
          exists: () => !!resolve(step).el,
          visible: () => isVisible(resolve(step).el),
          hidden: () => !isVisible(resolve(step).el),
        }[step.mode];
        const done = await waitUntil(pred, tm);
        const whatKey = { exists: 'axRtElNotAppeared', visible: 'axRtElNotVisible', hidden: 'axRtElNotHidden' }[step.mode];
        return done ? ok() : fail('timeout', i18n(whatKey, Math.round(tm / 1000), step.selector));
      }
      default:
        return fail('unsupported', i18n('axRtUnsupported', step.type));
    }
  }

  async function runStep(step, opts = {}) {
    const s = A().normalizeStep(step);
    if (!s) return fail('badStep', i18n('axRtBadStep'));
    if (opts.key && applied.has(opts.key)) return { ...applied.get(opts.key), repeated: true };
    if (opts.guard !== false) {
      const g = guardCheck();
      if (g) return g;
    }
    let res;
    try {
      res = await execute(s, opts);
    } catch (err) {
      res = fail('exception', i18n('axRtException', String((err && err.message) || err).slice(0, 160)));
    }
    if (opts.key && res.status === 'ok') {
      applied.set(opts.key, res);
      if (applied.size > 500) applied.delete(applied.keys().next().value);
    }
    return res;
  }

  // Warunek `if` / pętli „dopóki” — bez czekania, bez wyrażeń.
  function evaluate(step, opts = {}) {
    const s = A().normalizeStep(step);
    if (!s) return fail('badStep', i18n('axRtBadStep'));
    if (opts.guard !== false) {
      const g = guardCheck();
      if (g) return g;
    }
    const r = resolve(s);
    if (r.error) return fail('badSelector', r.error);
    let value;
    const cond = s.type === 'loop' ? (s.mode === 'whileVisible' ? 'visible' : 'exists') : s.cond;
    if (cond === 'exists') value = !!r.el;
    else if (cond === 'notExists') value = !r.el;
    else if (cond === 'visible') value = !!r.el && isVisible(r.el);
    else if (cond === 'containsText') {
      const scope = s.selector ? r.el : document.body;
      value = !!scope && norm(scope.textContent).toLowerCase().includes(norm(A().renderTemplate(s.value, opts.vars || {})).toLowerCase());
    }
    return ok({ value: !!value, count: r.count });
  }

  // ---------- Nagrywanie ----------

  const rec = { active: false, count: 0, lastType: null, listeners: [] };

  function recBadge() {
    // v0.1.46: baner „Nagrywanie… (N kroków)” z „Zakończ nagrywanie”
    // (content/runBanner.js); stary znacznik tylko bez modułu banera.
    if (IS.RunBanner) {
      IS.RunBanner.setRecording(rec.active ? { count: rec.count } : null);
      return;
    }
    let b = document.getElementById('ionscrape-auto-rec');
    if (!rec.active) {
      if (b) b.remove();
      return;
    }
    if (!b) {
      b = document.createElement('div');
      b.id = 'ionscrape-auto-rec';
      b.setAttribute('role', 'status');
      document.documentElement.appendChild(b);
    }
    b.textContent = i18n('axRtRecBadge', rec.count);
  }

  function send(msg) {
    try {
      chrome.runtime.sendMessage(msg, () => void chrome.runtime.lastError);
    } catch {
      /* kontekst wtyczki unieważniony — ignoruj */
    }
  }

  function emit(step, op = 'add') {
    const s = A().normalizeStep(step);
    if (!s) return null;
    if (op === 'add') rec.count++;
    recBadge();
    send({ type: MSG().AUTO_REC_EVENT, op, step: s });
    return s;
  }

  function eventTarget(e) {
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
    const t = path.length ? path[0] : e.target;
    return t && t.nodeType === 1 ? t : t && t.parentElement;
  }

  function interactiveOf(el) {
    let n = el;
    while (n) {
      if (n.matches && n.matches(INTERACTIVE)) return n;
      n = Sel().composedParent(n);
    }
    return el;
  }

  function baseFor(el) {
    return { selector: stableSelector(el), selectorType: 'css', text: labelOf(el), frame: frameDescriptor() };
  }

  function typeStepFor(el) {
    const sensitive = isSensitiveElement(el);
    const value = sensitive ? '' : el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' ? el.value : el.textContent;
    return { type: 'type', ...baseFor(el), text: '', value: sensitive ? '' : String(value || '').slice(0, A().LIMITS.text), sensitive, manual: sensitive };
  }

  function onRecEvent(e, trusted) {
    if (!rec.active || !trusted) return;
    const raw = eventTarget(e);
    if (!raw || isOverlay(raw)) return;
    if (e.type === 'click') {
      const el = interactiveOf(raw);
      if (isTextEntry(el) || el.tagName === 'SELECT' || el.tagName === 'OPTION') return; // fokus / wybór — rejestruje change/input
      if (el.tagName === 'INPUT' && ['checkbox', 'radio'].includes(String(el.type).toLowerCase())) return;
      if (el.tagName === 'LABEL' && el.control && ['checkbox', 'radio'].includes(String(el.control.type).toLowerCase())) return;
      rec.lastType = null;
      const s = emit({ type: 'click', ...baseFor(el) });
      if (s) flash(el, i18n('axRtRecClick', rec.count), '#dc2626');
      return;
    }
    if (e.type === 'change' || e.type === 'input') {
      const el = raw.closest ? raw.closest('input,select,textarea,[contenteditable]') || raw : raw;
      if (el.tagName === 'SELECT') {
        if (e.type !== 'change') return;
        const opt = el.options[el.selectedIndex];
        rec.lastType = null;
        emit({ type: 'select', ...baseFor(el), text: '', by: 'value', value: opt ? opt.value : el.value, description: opt ? i18n('axRtRecOption', norm(opt.text).slice(0, 60)) : '' });
        return;
      }
      if (el.tagName === 'INPUT' && ['checkbox', 'radio'].includes(String(el.type).toLowerCase())) {
        if (e.type !== 'change') return;
        rec.lastType = null;
        emit({ type: el.checked ? 'check' : 'uncheck', ...baseFor(el), text: labelOf(el.labels && el.labels[0]) });
        return;
      }
      if (!isTextEntry(el)) return;
      const step = typeStepFor(el);
      // Kolejne znaki w tym samym polu aktualizują JEDEN krok „wpisz tekst”.
      if (rec.lastType && rec.lastType === step.selector) emit(step, 'replaceLast');
      else {
        rec.lastType = step.selector;
        const s = emit(step);
        if (s) flash(el, i18n(step.sensitive ? 'axRtRecSensitive' : 'axRtRecType', rec.count), '#dc2626');
      }
      return;
    }
    if (e.type === 'keydown') {
      const key = e.key === ' ' ? 'Space' : e.key;
      const el = raw;
      const textEntry = isTextEntry(el);
      const allowed = key === 'Enter' || key === 'Escape' || (!textEntry && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(key));
      if (!allowed) return;
      rec.lastType = null;
      const target = el === document.body || el === document.documentElement ? {} : baseFor(el);
      emit({ type: 'press', key, ...target, text: '' });
    }
  }

  function startRecording({ count = 0 } = {}) {
    if (rec.active) return;
    rec.active = true;
    rec.count = count;
    rec.lastType = null;
    const handler = (e) => onRecEvent(e, e.isTrusted === true || trustSynthetic);
    // capture + passive: tylko obserwacja, bez blokowania strony.
    for (const type of ['click', 'change', 'input', 'keydown']) {
      document.addEventListener(type, handler, { capture: true, passive: true });
      rec.listeners.push([type, handler]);
    }
    recBadge();
  }

  function stopRecording() {
    for (const [type, h] of rec.listeners) document.removeEventListener(type, h, { capture: true });
    rec.listeners = [];
    rec.active = false;
    rec.lastType = null;
    recBadge();
  }

  // ---------- Wskazanie elementu (edytor kroków) ----------

  function pickInfo(el) {
    const info = {
      selector: stableSelector(el),
      selectorXPath: Sel().getXPath(el),
      text: labelOf(el),
      tag: el.tagName.toLowerCase(),
      inputType: el.tagName === 'INPUT' ? String(el.type || 'text').toLowerCase() : '',
      sensitive: isSensitiveElement(el),
      textEntry: isTextEntry(el),
      frame: frameDescriptor(),
    };
    if (el.tagName === 'SELECT') info.options = [...el.options].slice(0, 50).map((o) => ({ value: o.value, label: norm(o.text).slice(0, 80) }));
    if (el.tagName === 'INPUT' && ['checkbox', 'radio'].includes(info.inputType)) info.checked = !!el.checked;
    return info;
  }

  function handlePick(sendResponse) {
    if (!IS.Overlay) {
      sendResponse({ cancelled: true });
      return false;
    }
    IS.Overlay.start('pagination', {}, (el, mode, cancelled) => {
      IS.Overlay.stop();
      if (cancelled || !el) sendResponse({ cancelled: true });
      else sendResponse(pickInfo(interactiveOf(el)));
    });
    return true;
  }

  function highlight(step) {
    const s = A().normalizeStep(step);
    if (!s) return { found: false, count: 0 };
    const r = resolve(s);
    if (r.el) flash(r.el, `${r.count > 1 ? `${r.count}× ` : ''}${A().TYPE_LABELS[s.type] || ''}`, '#2563eb');
    return { found: !!r.el, count: r.count, visible: r.el ? isVisible(r.el) : false, how: r.how, error: r.error || null };
  }

  // ---------- Wiadomości ----------

  function handle(message, sendResponse) {
    const M = MSG();
    switch (message.type) {
      case M.AUTO_STEP:
        runStep(message.step, { vars: message.vars, highlight: !!message.highlight, key: message.key, label: message.label, guard: message.guard !== false }).then(sendResponse, (err) =>
          sendResponse(fail('exception', String(err)))
        );
        return true;
      case M.AUTO_COND:
        sendResponse(evaluate(message.step, { vars: message.vars, guard: message.guard !== false }));
        return false;
      case M.AUTO_HIGHLIGHT:
        sendResponse(highlight(message.step));
        return false;
      case M.AUTO_PICK:
        return handlePick(sendResponse);
      case M.AUTO_REC_START:
        startRecording({ count: message.count || 0 });
        sendResponse({ ok: true, docId });
        return false;
      case M.AUTO_REC_STOP:
        stopRecording();
        sendResponse({ ok: true });
        return false;
      case M.AUTO_DOC:
        sendResponse({ docId, url: global.location.href, guard: guardCheck() });
        return false;
      case M.AUTO_BANNER:
        // Stan banera „Stop” (service worker → ramka główna).
        if (IS.RunBanner) IS.RunBanner.update(message.state || null);
        sendResponse({ ok: !!IS.RunBanner });
        return false;
      default:
        return false;
    }
  }

  // Wznowienie nagrywania po nawigacji: service worker wie, czy ta karta
  // nagrywa (stan w chrome.storage.session) — pytamy go przy starcie.
  function resumeIfRecording() {
    try {
      chrome.runtime.sendMessage({ type: MSG().AUTO_REC_QUERY }, (res) => {
        void chrome.runtime.lastError;
        if (res && res.active) startRecording({ count: res.count || 0 });
      });
    } catch {
      /* brak kanału — ignoruj */
    }
  }

  IS.AutoContent = {
    docId,
    handle,
    runStep,
    evaluate,
    resolve,
    stableSelector,
    isVisible,
    obscuredBy,
    isSensitiveElement,
    isTextEntry,
    setNativeValue,
    startRecording,
    stopRecording,
    isRecording: () => rec.active,
    pickInfo,
    highlight,
    _testTrustSynthetic: (v) => {
      trustSynthetic = !!v;
    },
  };

  if (MSG().AUTO_REC_QUERY && typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) resumeIfRecording();
})(typeof window !== 'undefined' ? window : self);
