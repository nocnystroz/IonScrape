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

  function buildHeader(title, isTab, fullscreenSearch) {
    const header = document.createElement('header');
    header.className = 'ion-header';

    const h1 = document.createElement('h1');
    h1.textContent = title;
    header.appendChild(h1);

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

  function buildFooter() {
    const footer = document.createElement('footer');
    footer.className = 'ion-footer';
    const year = new Date().getFullYear();
    footer.innerHTML =
      '<p>© ' + year + ' IonScrape • Built by Michael Slawinski</p>' +
      '<p class="ion-footer-links">' +
        '<a href="https://buymeacoffee.com/m.slawinski" target="_blank" rel="noopener noreferrer">Buy me a coffee ☕</a>' +
        '<a href="https://ion301.com/?utm_source=ionscrape&utm_medium=browser-extension-footer" target="_blank" rel="noopener noreferrer">Website</a>' +
        '<a href="https://linkedin.com/in/michael301" target="_blank" rel="noopener noreferrer">LinkedIn</a>' +
      '</p>';
    return footer;
  }

  // IonLayout.init({title, fullscreenSearch}) -> zwraca element <main>, do
  // którego strona wstawia swoją właściwą treść (odpowiednik `children`
  // w Layout.tsx). `fullscreenSearch` to opcjonalna funkcja (może być async)
  // zwracająca query string dla przycisku "otwórz w pełnej karcie".
  global.IonLayout = {
    init({ title = 'IonScrape', fullscreenSearch = null } = {}) {
      const isTab = window.innerWidth > TAB_MODE_BREAKPOINT;
      document.body.classList.toggle('ion-tab-mode', isTab);

      const page = document.createElement('div');
      page.className = 'ion-page';
      page.appendChild(buildHeader(title, isTab, fullscreenSearch));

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
    confirmClick(btn, action, { ms = 4000 } = {}) {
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
          btn.textContent = global.IonScrape.t ? global.IonScrape.t('opConfirmAgain') : 'opConfirmAgain';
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
  };
})(window);
