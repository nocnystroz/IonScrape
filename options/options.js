/*
 * IonScrape — logika strony ustawień: Whitelist Manager + zarządzanie
 * zapisanymi przepisami.
 */
(function () {
  const Storage = IonScrape.Storage;
  const Permissions = IonScrape.Permissions;

  document.addEventListener('DOMContentLoaded', async () => {
    const mainSlot = IonLayout.init({ title: 'IonScrape — Ustawienia' });
    const tpl = document.getElementById('app-template');
    mainSlot.appendChild(tpl.content.cloneNode(true));

    document.getElementById('btn-add-domain').addEventListener('click', onAddDomain);
    document.getElementById('new-domain-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') onAddDomain();
    });

    await renderDomains();
    await renderRecipes();
  });

  async function renderDomains() {
    const container = document.getElementById('domains-list');
    const domains = await Storage.getDomains();
    const entries = Object.entries(domains);
    if (!entries.length) {
      container.innerHTML = '<div class="ion-empty-state">Nie zatwierdzono jeszcze żadnej domeny.</div>';
      return;
    }
    container.innerHTML = '';
    for (const [hostname, info] of entries) {
      const row = document.createElement('div');
      row.className = 'ion-domain-row';
      row.innerHTML = `
        <span>${escapeHtml(hostname)}<span class="ion-badge ${info.active ? 'active' : 'inactive'}">${info.active ? 'aktywna' : 'cofnięto dostęp'}</span></span>
        <button class="ion-btn danger btn-remove-domain" type="button">Usuń dostęp</button>
      `;
      row.querySelector('.btn-remove-domain').addEventListener('click', () => onRemoveDomain(hostname, info.origin));
      container.appendChild(row);
    }
  }

  async function onAddDomain() {
    const input = document.getElementById('new-domain-input');
    const errorEl = document.getElementById('add-domain-error');
    errorEl.textContent = '';
    const hostname = input.value.trim();
    if (!hostname) return;
    const origins = Permissions.originsForHostname(hostname);
    if (!origins.length) {
      errorEl.textContent = 'Nieprawidłowa domena. Podaj konkretną nazwę hosta (np. example.com), bez "*" i bez protokołu.';
      return;
    }
    // Wywołanie bezpośrednio w handlerze kliknięcia — zachowuje user-gesture
    // wymagany przez chrome.permissions.request.
    const granted = await Permissions.request(origins);
    if (!granted) return;
    const clean = hostname.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    await Storage.addDomain(clean, origins[0]);
    input.value = '';
    await renderDomains();
  }

  async function onRemoveDomain(hostname, origin) {
    await Permissions.remove([origin]);
    // Spróbuj usunąć też wariant http/https drugiego protokołu, jeśli istnieje.
    const alt = origin.startsWith('https://') ? origin.replace('https://', 'http://') : origin.replace('http://', 'https://');
    await Permissions.remove([alt]);
    await Storage.deactivateDomain(hostname);
    await renderDomains();
  }

  async function renderRecipes() {
    const container = document.getElementById('recipes-list');
    const all = await Storage.getAllRecipes();
    const domains = Object.keys(all).filter((d) => (all[d] || []).length);
    if (!domains.length) {
      container.innerHTML = '<div class="ion-empty-state">Nie zapisano jeszcze żadnego przepisu.</div>';
      return;
    }
    container.innerHTML = '';
    for (const hostname of domains) {
      const group = document.createElement('div');
      group.className = 'ion-recipe-domain-group';
      group.innerHTML = `<h4>${escapeHtml(hostname)}</h4>`;
      for (const recipe of all[hostname]) {
        const row = document.createElement('div');
        row.className = 'ion-recipe-row';
        row.innerHTML = `
          <span>${escapeHtml(recipe.name || '(bez nazwy)')} — ${recipe.fields.length} pól${recipe.pagination && recipe.pagination.enabled ? ', paginacja' : ''}</span>
          <button class="ion-btn danger btn-remove-recipe" type="button">Usuń</button>
        `;
        row.querySelector('.btn-remove-recipe').addEventListener('click', async () => {
          await Storage.deleteRecipe(hostname, recipe.id);
          await renderRecipes();
        });
        group.appendChild(row);
      }
      container.appendChild(group);
    }
  }

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
})();
