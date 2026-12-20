/*
 * Testy „Zapisz stronę lub element jako Markdown”:
 *  - content/pageCleaner.js — usuwanie popupów i elementów pobocznych
 *    z KLONU (każda kategoria, bezpieczniki, nietknięty oryginał),
 *  - content/htmlSnapshot.js — absolutne adresy, wycięcie script/style,
 *  - shared/htmlToMarkdown.js — konwersja na PRAWDZIWYCH, zwendorowanych
 *    bibliotekach z /lib (Turndown + GFM, Readability) załadowanych do jsdom.
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const { suite, assertEqual, assertTrue, loadContentScripts, CONTENT_FILES } = require('./helpers');

const ROOT = path.join(__dirname, '..');

const LIB_FILES = ['lib/turndown.min.js', 'lib/turndown-plugin-gfm.min.js', 'lib/readability.min.js'];

// Środowisko „panelu”: dokument rozszerzenia z bibliotekami i konwerterem.
function loadPanelConverter() {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    runScripts: 'outside-only',
    url: 'chrome-extension://test/popup/popup.html',
  });
  const { window } = dom;
  // window.eval = wykonanie w kontekście okna, jak <script src> w przeglądarce
  // (top-level `var TurndownService` staje się window.TurndownService).
  for (const f of LIB_FILES) window.eval(fs.readFileSync(path.join(ROOT, f), 'utf8'));
  for (const f of ['shared/strings.js', 'shared/htmlToMarkdown.js']) {
    new Function('window', 'self', fs.readFileSync(path.join(ROOT, f), 'utf8'))(window, window);
  }
  return window;
}

function cleanerFixture(html, opts = {}) {
  const { window, IonScrape } = loadContentScripts(html, CONTENT_FILES, opts.url);
  return { window, doc: window.document, Cleaner: IonScrape.PageCleaner, Snapshot: IonScrape.HtmlSnapshot };
}

const LONG = 'Treść artykułu, która jest właściwą zawartością strony. '.repeat(12);

module.exports = function run() {
  suite('markdown — biblioteki z /lib ładują się w jsdom');

  const panel = loadPanelConverter();
  assertEqual(typeof panel.TurndownService, 'function', 'Turndown (lib/turndown.min.js) dostępny jako window.TurndownService');
  assertTrue(panel.turndownPluginGfm && typeof panel.turndownPluginGfm.gfm === 'function', 'turndown-plugin-gfm dostępny');
  assertEqual(typeof panel.Readability, 'function', 'Readability (lib/readability.min.js) dostępny');
  for (const lic of ['lib/TURNDOWN-LICENSE', 'lib/TURNDOWN-PLUGIN-GFM-LICENSE', 'lib/READABILITY-LICENSE']) {
    assertTrue(fs.existsSync(path.join(ROOT, lic)), `plik licencji ${lic} istnieje`);
  }
  for (const f of LIB_FILES) {
    const head = fs.readFileSync(path.join(ROOT, f), 'utf8').slice(0, 300);
    assertTrue(/^\/\*!/.test(head) && /licencja: lib\//.test(head), `${f} ma baner z licencją`);
    assertTrue(!/https?:\/\/(cdn|unpkg|jsdelivr)/i.test(fs.readFileSync(path.join(ROOT, f), 'utf8')), `${f} nie odwołuje się do CDN`);
  }

  suite('markdown — czyszczenie klonu: każda kategoria');

  const CATEGORY_HTML = `
    <style>.pinned { position: fixed; top: 0; } .stuck-nav { position: sticky; top: 0; } .css-hidden { display: none; }
           th.sticky-th { position: sticky; top: 0; } .layer { position: absolute; z-index: 9999; }</style>
    <div id="onetrust-banner-sdk">Akceptuję cookies</div>
    <div class="cookie-notice">Ta strona używa ciasteczek</div>
    <div class="rodo-info">Informacja RODO</div>
    <div role="dialog">Okno dialogowe</div>
    <div aria-modal="true">Modal ARIA</div>
    <div class="site-modal">Modal klasą</div>
    <div class="popup-box">Popup</div>
    <div class="lightbox">Galeria</div>
    <div class="page-overlay">Nakładka</div>
    <form class="newsletter-signup">Zapisz się do newslettera</form>
    <div class="smart-banner">Zainstaluj aplikację</div>
    <div id="intercom-container">Czat na żywo</div>
    <div class="live-chat">Porozmawiaj z nami</div>
    <div class="pinned">Przypięta belka</div>
    <header class="stuck-nav">Przyklejony nagłówek</header>
    <div class="layer">Nakładka z-index</div>
    <ins class="adsbygoogle">Reklama Google</ins>
    <div class="ad-slot">Boks reklamowy</div>
    <div class="advertisement">Reklama</div>
    <div class="sponsored-box">Sponsorowane</div>
    <iframe src="https://googleads.g.doubleclick.net/pagead/ads"></iframe>
    <div class="share-buttons">Udostępnij</div>
    <a href="https://www.facebook.com/sharer/sharer.php?u=x">FB</a>
    <div hidden>Ukryte atrybutem</div>
    <div aria-hidden="true">Ukryte ARIA</div>
    <div class="css-hidden">Ukryte CSS</div>
    <nav>Menu</nav>
    <aside>Panel boczny</aside>
    <footer>Stopka</footer>
    <main>
      <article>
        <h1>Tytuł</h1>
        <p class="lead-paragraph">Lead artykułu (klasa zawiera „ad-” w środku słowa)</p>
        <p class="thread-reply">Odpowiedź w wątku</p>
        <p>${LONG}</p>
        <table><thead><tr><th class="sticky-th">Kolumna</th></tr></thead><tbody><tr><td>wartość</td></tr></tbody></table>
        <p>Polecam przepis na <span class="cookie-name-inline">x</span></p>
      </article>
    </main>`;

  {
    const { window, doc, Cleaner } = cleanerFixture(CATEGORY_HTML);
    const before = doc.documentElement.outerHTML;
    const clone = doc.documentElement.cloneNode(true);
    const res = Cleaner.clean(clone, doc.documentElement, { mode: 'page', view: window });
    const text = clone.textContent;
    const gone = (needle, label) => assertTrue(!text.includes(needle), label);

    gone('Akceptuję cookies', 'cookies: baner OneTrust usunięty');
    gone('używa ciasteczek', 'cookies: baner z klasą cookie-* usunięty');
    gone('Informacja RODO', 'cookies: informacja RODO usunięta');
    gone('Okno dialogowe', 'modale: role=dialog usunięty');
    gone('Modal ARIA', 'modale: aria-modal=true usunięty');
    gone('Modal klasą', 'modale: klasa *modal* usunięta');
    gone('Popup', 'modale: klasa *popup* usunięta');
    gone('Galeria', 'modale: klasa *lightbox* usunięta');
    assertTrue(!clone.querySelector('.page-overlay'), 'modale: klasa *overlay* usunięta');
    gone('newslettera', 'newsletter: formularz zapisu usunięty');
    gone('Zainstaluj aplikację', 'pasek „zainstaluj aplikację” usunięty');
    gone('Czat na żywo', 'czat: widget Intercom usunięty');
    gone('Porozmawiaj z nami', 'czat: klasa live-chat usunięta');
    gone('Przypięta belka', 'przypięte: position:fixed usunięty');
    gone('Przyklejony nagłówek', 'przypięte: sticky <header> usunięty');
    gone('Nakładka z-index', 'heurystyka z-index: absolutna nakładka z z-index ≥ 1000 usunięta');
    gone('Reklama Google', 'reklamy: ins.adsbygoogle usunięty');
    gone('Boks reklamowy', 'reklamy: klasa ad-* usunięta');
    gone('Sponsorowane', 'reklamy: klasa sponsor* usunięta');
    assertTrue(!clone.querySelector('iframe[src*="doubleclick"]'), 'reklamy: iframe reklamowy usunięty');
    gone('Udostępnij', 'social: przyciski share usunięte');
    assertTrue(!clone.querySelector('a[href*="facebook.com/sharer"]'), 'social: link „udostępnij na Facebooku” usunięty');
    gone('Ukryte atrybutem', 'ukryte: atrybut hidden');
    gone('Ukryte ARIA', 'ukryte: aria-hidden=true');
    gone('Ukryte CSS', 'ukryte: display:none (styl policzony na oryginale)');
    gone('Menu', 'tryb strony: <nav> usunięty');
    gone('Panel boczny', 'tryb strony: <aside> usunięty');
    gone('Stopka', 'tryb strony: <footer> usunięty');

    assertTrue(text.includes('Tytuł') && text.includes('właściwą zawartością'), 'treść artykułu zostaje');
    assertTrue(text.includes('Lead artykułu'), '„lead-paragraph” NIE jest traktowany jak reklama (tokeny, nie podciągi)');
    assertTrue(text.includes('Odpowiedź w wątku'), '„thread-reply” NIE jest traktowany jak reklama');
    assertTrue(clone.querySelector('th.sticky-th'), 'sticky nagłówek TABELI zostaje');
    assertTrue(res.removed > 20 && res.byCategory.cookies >= 3 && res.byCategory.structural === 3, 'wynik zawiera liczniki per kategoria');

    assertEqual(doc.documentElement.outerHTML, before, 'ORYGINALNY DOM strony pozostaje nietknięty');
  }

  suite('markdown — czyszczenie: bezpieczniki');

  {
    // Wrapper z „podejrzaną” klasą, ale zawierający treść główną, zostaje.
    const html = `<div class="page-overlay-wrapper"><main><p>${LONG}</p></main></div>
      <div class="modal-backdrop-container"><p>${LONG}${LONG}</p></div><div class="popup">mały popup</div>`;
    const { window, doc, Cleaner } = cleanerFixture(html);
    const clone = doc.documentElement.cloneNode(true);
    Cleaner.clean(clone, doc.documentElement, { mode: 'page', view: window });
    assertTrue(clone.querySelector('main'), 'przodek <main> nie jest usuwany mimo klasy *overlay*');
    assertTrue(clone.querySelector('.modal-backdrop-container'), 'element z większością tekstu strony nie jest usuwany');
    assertTrue(!clone.querySelector('.popup'), 'mały popup obok i tak jest usuwany');
  }

  {
    // Tryb elementu: wskazany element nie znika, nawet gdy sam pasuje do reguł
    // (np. użytkownik wskazał modal albo stopkę), a nav/aside/footer w środku zostają.
    const html = `<div role="dialog" class="modal" id="picked"><h2>Wybrany modal</h2>
        <nav>Spis treści</nav><footer>Stopka sekcji</footer>
        <div class="share-buttons">Udostępnij</div><p>Ważna treść</p></div>`;
    const { window, doc, Cleaner } = cleanerFixture(html);
    const picked = doc.getElementById('picked');
    const before = doc.body.innerHTML;
    const clone = picked.cloneNode(true);
    Cleaner.clean(clone, picked, { mode: 'element', view: window });
    assertTrue(clone.id === 'picked' && clone.textContent.includes('Wybrany modal'), 'wskazany element nie jest usuwany (choć to modal)');
    assertTrue(clone.textContent.includes('Ważna treść'), 'zawartość wskazanego elementu zostaje');
    assertTrue(clone.querySelector('nav') && clone.querySelector('footer'), 'tryb elementu: nav/footer wewnątrz NIE są usuwane');
    assertTrue(!clone.textContent.includes('Udostępnij'), 'tryb elementu: przyciski share wewnątrz są usuwane');
    assertEqual(doc.body.innerHTML, before, 'tryb elementu: oryginalny DOM nietknięty');
  }

  suite('markdown — migawka HTML (htmlSnapshot.js)');

  {
    const html = `<head><title>Mój artykuł</title><style>p{color:red}</style><link rel="stylesheet" href="/s.css"></head>
      <body><article><h1>Nagłówek</h1><p>${LONG}<a href="/inna/strona">link</a> <a href="javascript:alert(1)">js</a>
      <img src="obraz.png" srcset="a.png 1x, /b.png 2x"> <img src="data:image/gif;base64,R0lG" data-src="/lazy.jpg"></p>
      <script>window.zle = 1;</script><noscript>bez JS</noscript></article>
      <div class="cookie-banner">Cookies!</div></body>`;
    const { doc, Snapshot } = cleanerFixture(html, { url: 'https://przyklad.test/katalog/strona' });
    const before = doc.documentElement.outerHTML;
    const snap = Snapshot.snapshotDocument({ clean: true });
    assertEqual(snap.title, 'Mój artykuł', 'migawka zawiera tytuł strony');
    assertEqual(snap.url, 'https://przyklad.test/katalog/strona', 'migawka zawiera adres strony');
    assertTrue(snap.html.includes('href="https://przyklad.test/inna/strona"'), 'href zamieniony na absolutny');
    assertTrue(snap.html.includes('src="https://przyklad.test/katalog/obraz.png"'), 'src zamieniony na absolutny');
    assertTrue(snap.html.includes('https://przyklad.test/b.png 2x'), 'srcset zamieniony na absolutny');
    assertTrue(snap.html.includes('src="https://przyklad.test/lazy.jpg"'), 'leniwy obrazek: data-src zastępuje placeholder');
    assertTrue(!/javascript:/i.test(snap.html), 'href="javascript:…" usunięty');
    assertTrue(!/<script|<style|<noscript|rel="stylesheet"/i.test(snap.html), 'script/style/noscript/arkusze wycięte');
    assertTrue(!snap.html.includes('Cookies!') && snap.removed >= 1, 'popupy usunięte z migawki (domyślnie włączone)');
    assertEqual(doc.documentElement.outerHTML, before, 'migawka nie zmienia oryginalnej strony');

    const raw = Snapshot.snapshotDocument({ clean: false });
    assertTrue(raw.html.includes('Cookies!') && raw.removed === 0, 'przełącznik wyłączony → nic nie jest usuwane');
  }

  suite('markdown — konwersja w panelu (Readability + Turndown)');

  {
    const { doc, Snapshot } = cleanerFixture(
      `<head><title>Przepis na pierogi</title></head><body>
      <nav><a href="/">Start</a> <a href="/o-nas">O nas</a></nav>
      <article><h1>Przepis na pierogi</h1><p>${LONG}</p><h2>Składniki</h2>
      <ul><li>mąka</li><li>woda</li></ul><p>Zobacz <a href="/inne">inne przepisy</a>.</p>
      <table><thead><tr><th>Składnik</th><th>Ilość</th></tr></thead><tbody><tr><td>mąka</td><td>500 g</td></tr></tbody></table>
      <p>${LONG}</p></article><div class="newsletter">Zapisz się!</div></body>`,
      { url: 'https://przyklad.test/przepisy/pierogi' }
    );
    const snap = Snapshot.snapshotDocument({ clean: true });
    const out = panel.IonScrape.HtmlToMarkdown.convert(snap);
    const md = out.markdown;
    assertTrue(out.usedReadability, 'tryb strony używa Readability');
    assertTrue(md.startsWith('# Przepis na pierogi'), 'Markdown zaczyna się od tytułu (H1)');
    assertTrue(md.includes('Źródło: <https://przyklad.test/przepisy/pierogi>'), 'Markdown zawiera adres źródła');
    assertTrue(/^## Składniki$/m.test(md), 'nagłówki w stylu ATX');
    assertTrue(/^-\s+mąka$/m.test(md), 'listy jako „- ”');
    assertTrue(md.includes('[inne przepisy](https://przyklad.test/inne)'), 'linki absolutne względem strony, nie panelu');
    assertTrue(!md.includes('chrome-extension://'), 'żaden adres nie wskazuje na wtyczkę');
    assertTrue(/\| Składnik \| Ilość \|/.test(md), 'tabele jako GFM (turndown-plugin-gfm)');
    assertTrue(!md.includes('Zapisz się!') && !md.includes('O nas'), 'popupy/nawigacja nie trafiają do .md');
  }

  {
    const out = panel.IonScrape.HtmlToMarkdown.convert({
      mode: 'element',
      html: '<div><h3>Karta</h3><p><strong>Pogrubione</strong> i <a href="https://przyklad.test/x">link</a></p><pre><code>kod()</code></pre></div>',
      url: 'https://przyklad.test/a',
      title: 'Strona',
    });
    assertTrue(!out.usedReadability, 'tryb elementu: samo Turndown, bez Readability');
    assertTrue(out.markdown.includes('### Karta') && out.markdown.includes('**Pogrubione**'), 'tryb elementu: nagłówek i pogrubienie');
    assertTrue(out.markdown.includes('```\nkod()\n```'), 'bloki kodu jako fenced');
    assertTrue(!out.markdown.startsWith('# Strona'), 'tryb elementu nie dokleja tytułu strony jako H1');
  }

  {
    // Strona bez artykułu: Readability nic nie znajduje → Turndown na <body>.
    const out = panel.IonScrape.HtmlToMarkdown.convert({
      mode: 'page',
      html: '<html><head><title>Krótka</title></head><body><p>Tylko jedno zdanie.</p></body></html>',
      url: 'https://przyklad.test/k',
      title: 'Krótka',
    });
    assertTrue(out.markdown.includes('Tylko jedno zdanie.'), 'bez artykułu: zapasowo cała treść <body>');
  }
};
