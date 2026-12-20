/*
 * IonScrape — Ustawienia: lista skonfigurowanych webhooków (v0.1.41).
 *
 * Dla każdego przepisu z webhookiem: adres (origin + ścieżka, bez zapytania),
 * tryb (ręcznie / automatycznie / wyłączony), stan zgody Chrome na origin
 * oraz akcje: Wyłącz/Włącz, Usuń (konfiguracja + zapisana wartość
 * nagłówka) i Cofnij zgodę (chrome.permissions.remove na ten origin —
 * wysyłka z harmonogramu będzie wtedy pomijana). Wartość nagłówka nigdy
 * nie jest tu pokazywana.
 *
 * Whitelist Manager (options.js) oznacza domenę webhooka znaczkiem „webhook”
 * (originsOfWebhooks) — cofnięcie dostępu tam działa tak samo.
 */
(function (global) {
  const IS = global.IonScrape;
  const t = (k, ...a) => IS.t(k, ...a);

  function escapeHtml(str) {
    return String(str ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  // Nazwy hostów webhooków (do oznaczenia w Whitelist Managerze).
  async function webhookHostnames() {
    const all = await IS.Storage.getAllRecipes();
    return new Set(IS.Webhook.listConfigured(all).map((w) => IS.Permissions.hostnameFromOrigin(w.origin)));
  }

  async function updateRecipeWebhook(hostname, recipeId, mutate) {
    const all = await IS.Storage.getAllRecipes();
    const r = (all[hostname] || []).find((x) => x.id === recipeId);
    if (!r) return false;
    r.webhook = IS.Webhook.normalizeConfig(mutate(IS.Webhook.normalizeConfig(r.webhook)));
    r.updatedAt = Date.now();
    await IS.Storage.set(IS.Storage.KEYS.RECIPES, all);
    return true;
  }

  async function render({ onChange } = {}) {
    const container = document.getElementById('webhooks-list');
    const status = document.getElementById('webhooks-status');
    if (!container) return [];
    const all = await IS.Storage.getAllRecipes();
    const list = IS.Webhook.listConfigured(all);
    if (!list.length) {
      container.innerHTML = `<div class="ion-empty-state">${escapeHtml(t('whOptEmpty'))}</div>`;
      return list;
    }
    container.innerHTML = '';
    for (const w of list) {
      const granted = await IS.Permissions.contains([w.origin]);
      const mode = !w.config.enabled ? t('whOptOff') : w.config.mode === 'auto' ? t('whOptAuto') : t('whOptManual');
      const row = document.createElement('div');
      row.className = 'ion-webhook-row';
      row.dataset.recipeId = w.recipeId;
      row.innerHTML = `
        <span><strong>${escapeHtml(w.recipeName || t('opUnnamed'))}</strong> <span class="ion-muted">(${escapeHtml(w.hostname)})</span><br />
          <span class="ion-muted ion-wrap-anywhere">${escapeHtml(w.display)}</span>
          <span class="ion-badge ${w.config.enabled ? 'active' : 'inactive'}">${escapeHtml(mode)}</span>
          <span class="ion-badge ${granted ? 'active' : 'inactive'}">${escapeHtml(granted ? t('whOptGranted') : t('whOptNotGranted'))}</span>
          ${w.config.headerName ? `<span class="ion-muted"> · ${escapeHtml(w.config.headerName)}: ••••</span>` : ''}</span>
        <span class="ion-recipe-actions">
          <button class="ion-btn secondary btn-wh-toggle" type="button">${escapeHtml(w.config.enabled ? t('whOptDisable') : t('whOptEnable'))}</button>
          <button class="ion-btn secondary btn-wh-revoke" type="button" ${granted ? '' : 'disabled'}>${escapeHtml(t('whOptRevoke'))}</button>
          <button class="ion-btn danger btn-wh-delete" type="button">${escapeHtml(t('whOptDelete'))}</button>
        </span>`;
      row.querySelector('.btn-wh-toggle').addEventListener('click', async () => {
        // Włączenie z Ustawień zostawia tryb RĘCZNY — automat włącza się tylko w panelu (z ostrzeżeniem).
        await updateRecipeWebhook(w.hostname, w.recipeId, (c) => (c.enabled ? { ...c, enabled: false, mode: 'manual' } : { ...c, enabled: true, mode: 'manual', configuredAt: Date.now() }));
        await render({ onChange });
        if (onChange) await onChange();
      });
      row.querySelector('.btn-wh-delete').addEventListener('click', () => deleteWebhook(w, { onChange }));
      row.querySelector('.btn-wh-revoke').addEventListener('click', async () => {
        await IS.Permissions.remove([w.origin]);
        const hostname = IS.Permissions.hostnameFromOrigin(w.origin);
        // Whitelist: domena ma ten sam wzorzec — oznaczamy cofnięcie także tam.
        const domains = await IS.Storage.getDomains();
        if (domains[hostname] && domains[hostname].origin === w.origin) await IS.Storage.deactivateDomain(hostname);
        if (status) status.textContent = t('opWhRevoked', w.origin.replace(/\/\*$/, ''));
        await render({ onChange });
        if (onChange) await onChange();
      });
      container.appendChild(row);
    }
    return list;
  }

  // Usunięcie webhooka z „Cofnij” (v0.1.46): wraca konfiguracja (adres, tryb,
  // nazwa nagłówka, paczki) TEGO SAMEGO przepisu — ale NIE wartość nagłówka:
  // sekret jest kasowany celowo (bezpieczeństwo) i trzeba go wpisać ponownie.
  async function deleteWebhook(w, { onChange } = {}) {
    const config = JSON.parse(JSON.stringify(w.config));
    const hadSecret = await IS.Webhook.hasSecret(w.recipeId, config.url);
    await updateRecipeWebhook(w.hostname, w.recipeId, () => IS.Webhook.emptyConfig());
    await IS.Webhook.removeSecret(w.recipeId);
    await render({ onChange });
    if (onChange) await onChange();
    const name = w.recipeName || t('opUnnamed');
    return global.IonLayout.undoToast(
      hadSecret ? t('whOptDeletedSecret', name) : t('whOptDeleted', name),
      async () => {
        const ok = await updateRecipeWebhook(w.hostname, w.recipeId, () => config);
        await render({ onChange });
        if (onChange) await onChange();
        return ok ? { ok: true } : { ok: false, error: t('opUndoFailed') };
      },
      { restoredMessage: hadSecret ? t('whOptRestoredNoSecret', name, config.headerName || '') : t('whOptRestored', name) }
    );
  }

  global.IonWebhooksView = { render, webhookHostnames, deleteWebhook };
})(window);
