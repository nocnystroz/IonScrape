#!/usr/bin/env python3
"""Treść stron IonScrape na ion301.com (5034 PL, 5035 EN). Styl bierze z kopii dotychczasowej treści.
  python3 pages.py <katalog z before-5034.html i before-5035.html>  → page-pl.html, page-en.html
"""
import sys

ZIP = 'https://ion301.com/wp-content/uploads/2026/12/ionscrape-0.1.50.zip'
STORE = 'https://chromewebstore.google.com/detail/ionscrape-%E2%80%93-web-scraper-i/aempmmkbemkjaebhlckaeagcabnjdpaj'
GH = 'https://github.com/nocnystroz/IonScrape'
T = {
 'pl': dict(id=5034, help='/pl/narzedzia/ionscrape/help/', other=('/en/tools/ionscrape/', 'en', 'Read this page in English →'),
  lead='<strong>Bezpłatne rozszerzenie Chrome · działa lokalnie.</strong> Wskaż na stronie listę (produkty, ogłoszenia, wyniki), zbierz wybrane pola i wyeksportuj je do CSV, JSON, XLSX lub Markdown. Bez konta, analityki i reklam. Wtyczka nie wysyła danych bez Twojej wiedzy.',
  add='Zainstaluj z Chrome Web Store', dl='Pobierz wtyczkę · ZIP (v0.1.50)', btn_help='Pomoc i instrukcja', how='Jak zainstalować', code='Kod na GitHubie',
  note='<strong>Instalacja.</strong> Wtyczka jest dostępna w Chrome Web Store (Chrome 116 lub nowszy). Interfejs po polsku, angielsku, francusku, hiszpańsku, niemiecku, portugalsku, włosku, japońsku i turecku. Plik ZIP instalujesz ręcznie, w trybie dewelopera. Zbieraj dane tylko tam, gdzie masz do tego prawo, i przestrzegaj regulaminów serwisów.',
  h2='Scraping bez programowania',
  cards=[('Listy i kolumny', 'Automatyczne wykrywanie list albo wskazywanie elementów. Kolumny (tytuł, cena, link, obraz i inne) wtyczka proponuje sama, a Ty decydujesz, które dodać.'),
         ('Paginacja i podstrony', 'Przycisk „Następna” (także z przeładowaniem strony), „Pokaż więcej”, wzorzec URL i nieskończone przewijanie. Dodatkowe pola z podstrony każdego elementu. Zadanie działa w tle.'),
         ('Szybkie wyciąganie', 'E-maile, telefony, linki, obrazy i tabele jednym kliknięciem. Obsługa ramek i otwartego Shadow DOM.'),
         ('Powtarzanie i kontrola', 'Przepisy, harmonogram, lista wielu adresów, porównanie z poprzednim przebiegiem, walidacja i automatyzacja kliknięć.'),
         ('Eksport i strona', 'CSV, JSON, JSONL, XLSX, Markdown, kopiowanie do arkusza i webhook. Zapis strony jako Markdown, zrzut całej strony, druk do PDF.')],
  h_shots='Jak to wygląda', shots=[('detect', 'Wykrywanie list'), ('columns', 'Propozycje kolumn'), ('results', 'Wynik i eksport')],
  h_priv='Prywatność i kontrola dostępu',
  priv=['Żadna strona nie jest dostępna domyślnie. Dostęp do każdej domeny włączasz osobno i możesz go cofnąć w Ustawieniach. Przepisy, wyniki i historia zostają w przeglądarce; autor wtyczki nie dostaje żadnych danych.',
        'Dane wychodzą z przeglądarki tylko na Twoje życzenie, np. przez webhook albo po otwarciu strony w r.jina.ai.',
        f'<a href="{GH}/blob/master/PRIVACY.md">Pełna polityka prywatności</a>'],
  h_start='Jak zacząć',
  steps=['Pobierz archiwum ZIP i rozpakuj je. Powstanie katalog <code>ionscrape</code> z plikiem <code>manifest.json</code>.', 'Otwórz <code>chrome://extensions</code>, włącz „Tryb dewelopera”, kliknij „Załaduj rozpakowane” i wskaż ten katalog.', 'Wejdź na stronę z danymi, kliknij ikonę IonScrape, włącz wtyczkę dla domeny i kliknij „Wykryj listy automatycznie”.', 'Dodaj proponowane kolumny, kliknij „Uruchom zbieranie” i pobierz wynik.'],
  easy=f'Najprościej zainstalujesz IonScrape z <a href="{STORE}">Chrome Web Store</a>; potem przejdź od razu do kroku 3. Kroki 1 i 2 dotyczą ręcznej instalacji z pliku ZIP.',
  src='Wolisz kod źródłowy? Wtyczka jest na licencji MIT:', h_lim='Ograniczenia',
  lim='Wtyczka wykrywa CAPTCHA i blokady, ale ich nie obchodzi. Nie działa na stronach wewnętrznych Chrome ani w Chrome Web Store. Zamknięty Shadow DOM jest niedostępny. Harmonogram działa tylko przy uruchomionym Chrome.',
  foot=('Zgłoś błąd / Przekaż opinię', 'Repozytorium na GitHubie', 'Postaw autorowi kawę')),
 'en': dict(id=5035, help='/en/tools/ionscrape/help/', other=('/pl/narzedzia/ionscrape/', 'pl', 'Czytaj po polsku →'),
  lead='<strong>Free Chrome extension · runs locally.</strong> Point at a list on a page (products, listings, search results), collect the fields you need and export them to CSV, JSON, XLSX or Markdown. No account, analytics or ads. The extension does not send data without your knowledge.',
  add='Install from Chrome Web Store', dl='Download the extension · ZIP (v0.1.50)', btn_help='Help and user guide', how='How to install', code='Code on GitHub',
  note='<strong>Installation.</strong> The extension is available in the Chrome Web Store (Chrome 116 or newer). Interface in English, Polish, French, Spanish, German, Portuguese, Italian, Japanese and Turkish. The ZIP file is installed manually, in developer mode. Collect data only where you are allowed to and respect website terms.',
  h2='Web scraping without code',
  cards=[('Lists and columns', 'Automatic list detection or point-and-click selection. Columns (title, price, link, image and more) are suggested and you decide which to add.'),
         ('Pagination and detail pages', 'A “Next” button (including full page reloads), “Load more”, URL patterns and infinite scroll. Extra fields from each item’s detail page. The task runs in the background.'),
         ('Quick extract', 'Emails, phone numbers, links, images and tables in one click. Frames and open Shadow DOM are supported.'),
         ('Repeat and verify', 'Recipes, schedules, URL lists, comparison with the previous run, validation and click automation.'),
         ('Export and page tools', 'CSV, JSON, JSONL, XLSX, Markdown, copy to a spreadsheet and webhook. Save a page as Markdown, take full-page screenshots, print to PDF.')],
  h_shots='See it in action', shots=[('detect', 'List detection'), ('columns', 'Column suggestions'), ('results', 'Results and export')],
  h_priv='Privacy and access control',
  priv=['No website is accessible by default. You enable each domain separately and can revoke it in Settings. Recipes, results and history stay in your browser; the author receives no data.',
        'Data leaves your browser only when you want it to, e.g. through a webhook or by opening a page in r.jina.ai.',
        f'<a href="{GH}/blob/master/PRIVACY.en.md">Full privacy policy</a>'],
  h_start='Get started',
  steps=['Download the ZIP and unpack it. You get an <code>ionscrape</code> folder containing <code>manifest.json</code>.', 'Open <code>chrome://extensions</code>, enable “Developer mode”, click “Load unpacked” and select that folder.', 'Open a page with data, click the IonScrape icon, enable the extension for the domain and click “Detect lists automatically”.', 'Add the suggested columns, click “Run collection” and download the result.'],
  easy=f'The easiest way is to install IonScrape from the <a href="{STORE}">Chrome Web Store</a>, then go straight to step 3. Steps 1 and 2 cover manual installation from the ZIP file.',
  src='Prefer the source? The extension is MIT-licensed:', h_lim='Limitations',
  lim='The extension detects CAPTCHAs and blocks but does not bypass them. It does not work on Chrome internal pages or in the Chrome Web Store. Closed Shadow DOM is not accessible. Schedules run only while Chrome is running.',
  foot=('Report a bug / Give feedback', 'Repository on GitHub', 'Buy the author a coffee')),
}

d = sys.argv[1]
for lang, t in T.items():
    old = open(f"{d}/before-{t['id']}.html").read()
    css = old[:old.index('</style>') + 8]
    css += '<style>.ionscrape-project .is-shots{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:20px;align-items:start}.ionscrape-project iframe{width:100%;aspect-ratio:16/9;border:0;border-radius:12px}.ionscrape-project .is-shots img{border:1px solid #dce8de;border-radius:12px}</style>'
    cards = ''.join(f'<div class="is-card"><h3>{a}</h3><p>{b}</p></div>' for a, b in t['cards'])
    shots = ''.join(f'<figure><img src="{{{{IMG:{lang}-{s}}}}}" width="420" height="680" alt="IonScrape: {c}" loading="lazy"><figcaption>{c}</figcaption></figure>' for s, c in t['shots'])
    html = f'''{css}
<div class="ionscrape-project" id="ionscrape">
<p>{t['lead']}</p>
<div class="is-actions"><a class="is-button" href="{STORE}">{t['add']}</a><a class="is-button" href="{ZIP}" download>{t['dl']}</a><a class="is-button is-secondary" href="{t['help']}">{t['btn_help']}</a><a class="is-button is-secondary" href="#get-started">{t['how']}</a><a class="is-button is-secondary" href="{GH}">{t['code']}</a></div>
<p><a href="{t['other'][0]}" lang="{t['other'][1]}">{t['other'][2]}</a></p>
<p class="is-note">{t['note']}</p>
<iframe src="https://www.youtube-nocookie.com/embed/4UlgLsVm3wc" title="IonScrape video" loading="lazy" allowfullscreen></iframe>
<h2>{t['h2']}</h2><div class="is-grid">{cards}</div>
<h2>{t['h_shots']}</h2><div class="is-shots">{shots}</div>
<h2>{t['h_priv']}</h2>{''.join(f'<p>{p}</p>' for p in t['priv'])}
<h2 id="get-started">{t['h_start']}</h2>
<p>{t['easy']}</p>
<ol>{''.join(f'<li>{s}</li>' for s in t['steps'])}</ol>
<p>{t['src']}</p>
<pre>git clone {GH}.git</pre>
<h2>{t['h_lim']}</h2><p>{t['lim']}</p>
<p><a href="{GH}/issues/new">{t['foot'][0]}</a> · <a href="{GH}">{t['foot'][1]}</a> · <a href="https://buymeacoffee.com/m.slawinski">{t['foot'][2]}</a></p>
</div>'''
    open(f'{d}/page-{lang}.html', 'w').write(html)
