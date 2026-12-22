/*
 * IonScrape — opcjonalny tryb „Zezwól na wszystkie strony” (v0.1.48):
 * wspólne UI dla panelu (baner braku dostępu do adresu karty) i Ustawień
 * (sekcja „Zatwierdzone domeny”).
 *
 * Zasady (patrz też shared/permissions.js → BROAD_ORIGINS):
 *  - tryb jest DOMYŚLNIE WYŁĄCZONY; nic tu nie prosi o zgodę samo z siebie,
 *  - przed prośbą zawsze pokazujemy krótkie, uczciwe potwierdzenie (co to
 *    daje / co się NIE zmienia),
 *  - chrome.permissions.request pada WYŁĄCZNIE w obsłudze kliknięcia
 *    „Zezwól na wszystkie strony” w potwierdzeniu — synchronicznie, przed
 *    jakimkolwiek await (inaczej Chrome odrzuci prośbę jako bez gestu),
 *  - cofnięcie usuwa tylko szerokie wzorce; zgody per domena zostają.
 */
(function (global) {
  global.IonScrape = global.IonScrape || {};
  const IS = global.IonScrape;
  const t = (k, ...a) => (IS.t ? IS.t(k, ...a) : k);
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // Potwierdzenie przed prośbą do Chrome. onResult(granted) po odpowiedzi
  // Chrome, onCancel() po „Anuluj”.
  function renderConfirm(slot, { onResult, onCancel } = {}) {
    const li = (k) => `<li>${esc(t(k))}</li>`;
    slot.innerHTML = `
      <div class="ion-broad-confirm" role="group" aria-labelledby="ion-broad-confirm-title">
        <div id="ion-broad-confirm-title" class="ion-broad-confirm-title"><strong>${esc(t('baConfirmTitle'))}</strong></div>
        <div>${esc(t('baConfirmGives'))}</div>
        <ul>${li('baConfirmGives1')}${li('baConfirmGives2')}</ul>
        <div>${esc(t('baConfirmKeeps'))}</div>
        <ul>${li('baConfirmKeeps1')}${li('baConfirmKeeps2')}${li('baConfirmKeeps3')}${li('baConfirmKeeps4')}</ul>
        <div class="ion-broad-confirm-actions">
          <button type="button" class="ion-btn btn-broad-allow">${esc(t('baConfirmAllow'))}</button>
          <button type="button" class="ion-btn secondary btn-broad-cancel">${esc(t('baConfirmCancel'))}</button>
        </div>
        <div class="ion-muted ion-broad-status" aria-live="polite"></div>
      </div>`;
    const status = slot.querySelector('.ion-broad-status');
    const allow = slot.querySelector('.btn-broad-allow');
    allow.addEventListener('click', () => {
      // Gest użytkownika: prośba MUSI paść synchronicznie, tu i teraz.
      const pending = IS.Permissions.requestBroad();
      allow.disabled = true;
      return Promise.resolve(pending).then((granted) => {
        allow.disabled = false;
        if (!granted) status.textContent = t('baDenied');
        if (onResult) return onResult(!!granted);
        return undefined;
      });
    });
    slot.querySelector('.btn-broad-cancel').addEventListener('click', () => {
      slot.innerHTML = '';
      if (onCancel) onCancel();
    });
    allow.focus && allow.focus();
  }

  // Przycisk „Zezwól na wszystkie strony…” + miejsce na potwierdzenie.
  // Pierwsze kliknięcie TYLKO pokazuje potwierdzenie — o nic nie prosi.
  function mountOffer(container, { onGranted } = {}) {
    container.innerHTML = `
      <button type="button" class="ion-btn secondary btn-broad-offer">${esc(t('baBroadButton'))}</button>
      <div class="ion-broad-confirm-slot"></div>`;
    const btn = container.querySelector('.btn-broad-offer');
    const slot = container.querySelector('.ion-broad-confirm-slot');
    btn.addEventListener('click', () => {
      btn.style.display = 'none';
      renderConfirm(slot, {
        onResult: (granted) => (granted && onGranted ? onGranted() : undefined),
        onCancel: () => {
          btn.style.display = '';
          btn.focus && btn.focus();
        },
      });
    });
    return { button: btn, slot };
  }

  // Ustawienia: status „włączony/wyłączony”, włączenie (z potwierdzeniem)
  // i cofnięcie. onChange() po każdej zmianie (np. odświeżenie whitelisty).
  async function mountSettings(container, { onChange } = {}) {
    const on = await IS.Permissions.hasBroadAccess();
    container.innerHTML = `
      <div class="ion-broad-settings">
        <div><strong class="ion-broad-state">${esc(t(on ? 'baStatusOn' : 'baStatusOff'))}</strong>
          <span class="ion-badge ${on ? 'active' : 'inactive'}">${esc(t(on ? 'baBadgeOn' : 'baBadgeOff'))}</span></div>
        <p class="ion-muted">${esc(t(on ? 'baStatusHintOn' : 'baStatusHintOff'))}</p>
        <div class="ion-broad-actions"></div>
        <div class="ion-muted ion-broad-result" aria-live="polite"></div>
      </div>`;
    const actions = container.querySelector('.ion-broad-actions');
    const result = container.querySelector('.ion-broad-result');
    const rerender = async (message) => {
      await mountSettings(container, { onChange });
      if (message) container.querySelector('.ion-broad-result').textContent = message;
      if (onChange) await onChange();
    };
    if (!on) {
      mountOffer(actions, { onGranted: () => rerender(t('baGranted')) });
      return { on };
    }
    actions.innerHTML = `<button type="button" class="ion-btn danger btn-broad-revoke">${esc(t('baRevoke'))}</button>`;
    const revoke = actions.querySelector('.btn-broad-revoke');
    const doRevoke = async () => {
      revoke.disabled = true;
      const removed = await IS.Permissions.removeBroad();
      if (!removed && (await IS.Permissions.hasBroadAccess())) {
        revoke.disabled = false;
        result.textContent = t('baRevokeFailed');
        return;
      }
      // Domeny włączone TYLKO w trybie szerokim tracą dostęp (to samo robi
      // worker w permissions.onRemoved — operacja jest idempotentna).
      const lost = await IS.Permissions.reconcileDomains();
      await rerender(lost.length ? t('baRevokedLost', lost.map((d) => d.hostname).join(', ')) : t('baRevokedDone'));
    };
    if (global.IonLayout && global.IonLayout.confirmClick) global.IonLayout.confirmClick(revoke, doRevoke);
    else revoke.addEventListener('click', doRevoke);
    return { on };
  }

  IS.BroadAccess = { renderConfirm, mountOffer, mountSettings };
})(typeof window !== 'undefined' ? window : self);
