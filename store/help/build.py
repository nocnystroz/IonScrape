#!/usr/bin/env python3
"""Buduje treść pomocy (pl.html, en.html) i obrazy WebP z ujęć store/raw. Uruchom: python3 build.py"""
import os
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
RAW, OUT = os.path.join(HERE, '../raw'), os.path.join(HERE, 'img')
SHOTS = ['detect', 'columns', 'results', 'emails', 'tab2', 'options']

# (id, tytuł, opis, jak użyć, uprawnienia, ograniczenia, zrzut)
PL = [
 ('start', 'Na początek', [
  ('instalacja', 'Instalacja', 'Zainstaluj wtyczkę z <a href="https://chromewebstore.google.com/detail/ionscrape-%E2%80%93-web-scraper-i/aempmmkbemkjaebhlckaeagcabnjdpaj">Chrome Web Store</a> (Chrome 116 lub nowszy).', 'Instalacja ręczna z kodu: pobierz repozytorium z <a href="https://github.com/nocnystroz/IonScrape">GitHuba</a> i rozpakuj. Otwórz <code>chrome://extensions</code>, włącz „Tryb dewelopera”, kliknij „Załaduj rozpakowane” i wskaż katalog z plikiem <code>manifest.json</code>.', None, 'język interfejsu (polski, angielski, francuski, hiszpański, niemiecki, portugalski, włoski, japoński lub turecki) wybiera Chrome według języka przeglądarki.', None),
  ('zgoda', 'Zgoda na stronę', 'Żadna strona nie jest dostępna domyślnie. Każdą domenę włączasz osobno i bez tej zgody wtyczka niczego na stronę nie wstrzykuje.', 'Kliknij ikonę IonScrape, a w panelu bocznym włącz wtyczkę dla bieżącej domeny i potwierdź w oknie Chrome. Zgodę cofniesz w Ustawieniach → Zatwierdzone domeny.', 'opcjonalny dostęp do domeny.', 'opcjonalny tryb „Zezwól na wszystkie strony” jest domyślnie wyłączony i można go cofnąć.', None)]),
 ('lista', 'Zbieranie list', [
  ('wykrywanie', 'Wykrywanie listy', 'IonScrape znajduje powtarzające się elementy (produkty, ogłoszenia, wyniki) i pokazuje kandydatów z przykładowymi pozycjami.', 'Na karcie „Lista” kliknij „Wykryj listy automatycznie” i wybierz kandydata albo użyj „Wskaż listę na stronie”. Selektor CSS lub XPath możesz poprawić ręcznie.', None, 'na nietypowych układach lepiej wskazać listę ręcznie.', 'detect'),
  ('pola', 'Kolumny i pola', 'Po wybraniu listy panel proponuje kolumny: tytuł, cena, link, obraz, data, ocena i inne. Nic nie zapisuje się samo.', 'Zaznacz propozycje, popraw nazwy i kliknij „Dodaj zaznaczone”. Własne pole wskażesz kliknięciem na stronie (tekst, HTML, <code>href</code>, <code>src</code> lub dowolny atrybut).', None, 'propozycje powstają z kilku pierwszych pozycji listy, maksymalnie 12.', 'columns'),
  ('paginacja', 'Paginacja', 'Cztery tryby: przycisk „Następna” lub „Pokaż więcej”, adres z przycisku „Następna”, wzorzec URL z licznikiem i nieskończone przewijanie.', 'Włącz paginację, wybierz tryb, ustaw limit stron i odstęp. Duplikaty wierszy są domyślnie usuwane.', None, 'wtyczka wykrywa pętle i informuje, dlaczego przerwała.', None),
  ('podstrony', 'Dane z podstron', 'Dla każdego elementu listy wtyczka otwiera jego link i dociąga dodatkowe pola.', 'W kroku 4 włącz dane z podstron, wskaż pola na przykładowej podstronie, ustaw liczbę kart i odstępy.', 'zgoda na domenę podstron.', 'im więcej podstron, tym dłużej trwa przebieg.', None),
  ('eksport', 'Uruchomienie i eksport', 'Zadanie działa w tle, więc panel można zamknąć. Wynik pobierzesz jako CSV, JSON, JSONL, XLSX lub Markdown albo skopiujesz do arkusza.', 'Kliknij „Uruchom zbieranie”, sprawdź podgląd i wybierz format albo „Kopiuj (TSV)”. Konfigurację zapiszesz przyciskiem „Zapisz przepis”.', 'pobieranie plików.', 'podgląd w panelu pokazuje tylko część wierszy; eksport zawiera wszystkie.', 'results')]),
 ('szybkie', 'Szybkie wyciąganie i strona', [
  ('wyciaganie', 'E-maile, telefony, linki, obrazy, tabele', 'Jedno kliknięcie, bez konfigurowania listy i pól.', 'Na karcie „Szybkie” wybierz rodzaj danych i zakres: cała strona albo wskazany element.', 'zgoda na domenę.', 'wyniki warto przejrzeć, bo rozpoznawanie telefonów i e-maili opiera się na wzorcach.', 'emails'),
  ('markdown', 'Markdown, zrzuty i druk', 'Stronę lub element zapiszesz jako Markdown. Zrobisz też zrzut całej przewijanej strony i druk do PDF.', 'Otwórz kartę „Strona” albo menu pod prawym przyciskiem myszy → IonScrape.', 'zgoda na domenę.', '„Otwórz w r.jina.ai” pokazuje bieżącą stronę w Jina Reader.', 'tab2')]),
 ('zaawansowane', 'Funkcje zaawansowane', [
  ('typy', 'Typy pól i walidacja', 'Liczby, ceny, daty, adresy i telefony są normalizowane. Reguły i alerty wskazują puste lub podejrzane wyniki.', 'Przy polu ustaw „Typ” i „Walidacja”. Pola obliczane dodasz przyciskiem „Pole obliczane”.', None, 'niepasująca wartość nie przerywa przebiegu; opis błędu trafia do kolumny <code>__bledy</code>.', None),
  ('harmonogram', 'Przepisy, harmonogram, lista URL-i', 'Zapisany przepis uruchomisz ponownie, co określony czas albo na wielu adresach. Tryb porównania pokazuje wiersze nowe, zmienione i usunięte.', 'Zapisz przepis i ustaw harmonogram (min. 5 minut) albo użyj „Uruchom na liście URL-i” (domyślnie do 500 adresów, maks. 2000).', 'zgoda na wszystkie domeny z listy.', 'harmonogram działa tylko przy uruchomionym Chrome.', None),
  ('automatyzacja', 'Automatyzacja kliknięć', 'Kliknięcia, wpisywanie, pętle i warunki bez kodu, z nagrywaniem sekwencji.', 'Na karcie „Automatyzacja” nagraj albo dodaj kroki; zacznij od trybu krok po kroku.', 'zgoda na domenę.', 'nie wpisuje haseł ani danych płatniczych i nie obchodzi CAPTCHA.', None),
  ('dane', 'Dane strukturalne, JSON i webhook', 'Odczyt JSON-LD, microdata i metadanych, opcjonalny podgląd odpowiedzi JSON oraz wysyłka wyników na Twój adres.', 'Karta „Dane strukturalne i podsłuch JSON”; webhook ustawisz w kroku 5.', 'zgoda na domenę, a dla webhooka także na jego adres.', 'webhook jest domyślnie wyłączony.', None),
  ('adnotacje', 'Adnotacje, ukrywanie i klasyfikacja', 'Notatki, tagi i oceny na stronach, reguły ukrywania elementów i przypisywanie klas do wierszy.', 'Karta „Warstwa nad stroną”; klasyfikacja jest w kroku 5.', 'zgoda na domenę.', 'ukrywanie dotyczy tylko widoku.', None)]),
 ('prywatnosc', 'Prywatność i ustawienia', [
  ('ustawienia', 'Twoje dane', 'Przepisy, wyniki i historia zostają w przeglądarce. Bez kont, serwera autora, analityki i reklam.', 'W Ustawieniach zarządzasz domenami, przepisami i historią; „Wyczyść wszystkie dane wtyczki” usuwa całość.', None, 'dane wychodzą z przeglądarki tylko na Twoje żądanie. Przestrzegaj regulaminów serwisów i przepisów o ochronie danych. <a href="https://github.com/nocnystroz/IonScrape/blob/master/PRIVACY.md">Polityka prywatności</a>.', 'options')]),
]
EN = [
 ('start', 'Getting started', [
  ('install', 'Installation', 'Install the extension from the <a href="https://chromewebstore.google.com/detail/ionscrape-%E2%80%93-web-scraper-i/aempmmkbemkjaebhlckaeagcabnjdpaj">Chrome Web Store</a> (Chrome 116 or newer).', 'To install from source instead, download the repository from <a href="https://github.com/nocnystroz/IonScrape">GitHub</a> and unpack it. Open <code>chrome://extensions</code>, turn on “Developer mode”, click “Load unpacked” and choose the folder containing <code>manifest.json</code>.', None, 'the interface language (English, Polish, French, Spanish, German, Portuguese, Italian, Japanese or Turkish) follows your browser language.', None),
  ('access', 'Site access', 'No website is accessible by default. You enable each domain separately; without that the extension injects nothing into the page.', 'Click the IonScrape icon, enable the extension for the current domain in the side panel and confirm in the Chrome prompt. Revoke it in Settings → Approved domains.', 'optional per-domain access.', 'the optional “Allow all sites” mode is off by default and can be revoked.', None)]),
 ('lists', 'Collecting lists', [
  ('detect', 'List detection', 'IonScrape finds repeating items (products, listings, search results) and shows candidates with sample entries.', 'On the “List” tab click “Detect lists automatically” and pick a candidate, or use “Pick list on page”. You can edit the CSS or XPath selector.', None, 'on unusual layouts picking the list by hand works better.', 'detect'),
  ('fields', 'Columns and fields', 'Once a list is selected the panel suggests columns: title, price, link, image, date, rating and more. Nothing is saved on its own.', 'Tick the suggestions, rename them and click “Add selected”. Add your own field by clicking on the page (text, HTML, <code>href</code>, <code>src</code> or any attribute).', None, 'suggestions are based on the first few items, up to 12.', 'columns'),
  ('pagination', 'Pagination', 'Four modes: a “Next” or “Load more” button, the address behind “Next”, a URL pattern with a counter, and infinite scroll.', 'Turn pagination on, choose a mode, set a page limit and delay. Duplicate rows are removed by default.', None, 'the extension detects loops and tells you why it stopped.', None),
  ('detail-pages', 'Detail pages', 'For each list item the extension opens its link and collects extra fields.', 'In step 4 enable detail pages, pick fields on a sample page and set tab count and delays.', 'access to the detail page domain.', 'more pages means a longer run.', None),
  ('export', 'Run and export', 'The task runs in the background, so you can close the panel. Download CSV, JSON, JSONL, XLSX or Markdown, or copy to a spreadsheet.', 'Click “Run collection”, check the preview, then choose a format or “Copy (TSV)”. Keep the setup with “Save recipe”.', 'file downloads.', 'the panel preview shows only some rows; exports contain all of them.', 'results')]),
 ('quick', 'Quick extract and page tools', [
  ('quick-extract', 'Emails, phones, links, images, tables', 'One click, with no list or field setup.', 'On the “Quick” tab choose the data type and scope: whole page or a picked element.', 'access to the domain.', 'review the results: emails and phone numbers are recognised by patterns.', 'emails'),
  ('markdown', 'Markdown, screenshots and print', 'Save a page or element as Markdown, capture a full scrolling page or print to PDF.', 'Open the “Page” tab or the right-click menu → IonScrape.', 'access to the domain.', '“Open in r.jina.ai” shows the current page in Jina Reader.', 'tab2')]),
 ('advanced', 'Advanced features', [
  ('types', 'Field types and validation', 'Numbers, prices, dates, URLs and phones are normalised. Rules and alerts flag empty or suspicious results.', 'Set “Type” and “Validation” on a field; add computed fields as needed.', None, 'a mismatched value does not stop the run; the error goes to the <code>__bledy</code> column.', None),
  ('schedule', 'Recipes, schedules, URL lists', 'Run a saved recipe again, on a schedule or across many addresses. Diff mode shows new, changed and removed rows.', 'Save a recipe and set a schedule (at least 5 minutes) or use “Run on URL list” (500 addresses by default, 2000 maximum).', 'access to every domain on the list.', 'schedules run only while Chrome is running.', None),
  ('automation', 'Click automation', 'Clicks, typing, loops and conditions without code, with sequence recording.', 'On the automation card record or add steps; start in step-by-step mode.', 'access to the domain.', 'it never types passwords or payment data and does not bypass CAPTCHAs.', None),
  ('data', 'Structured data, JSON and webhook', 'Read JSON-LD, microdata and meta tags, optionally inspect JSON responses, and send results to your own address.', 'Use the structured data card; configure the webhook in step 5.', 'access to the domain, plus the webhook address.', 'the webhook is off by default.', None),
  ('annotations', 'Annotations, hiding and classification', 'Notes, tags and ratings on pages, rules that hide elements, and classes assigned to rows.', 'Use the page layer card; classification is in step 5.', 'access to the domain.', 'hiding affects only your view.', None)]),
 ('privacy', 'Privacy and settings', [
  ('settings', 'Your data', 'Recipes, results and history stay in your browser. No accounts, author server, analytics or ads.', 'Manage domains, recipes and history in Settings; “Clear all extension data” removes everything.', None, 'data leaves your browser only when you ask. Respect website terms and data protection law. <a href="https://github.com/nocnystroz/IonScrape/blob/master/PRIVACY.en.md">Privacy policy</a>.', 'options')]),
]
T = {
 'pl': (PL, '<strong>Pomoc do wtyczki IonScrape (wersja 0.1.50):</strong> co robi każda funkcja, jak jej użyć, jakich uprawnień potrzebuje i gdzie ma granice.', '/pl/narzedzia/ionscrape/', '← Wróć do strony IonScrape', 'Spis treści', 'Jak użyć:', 'Uprawnienia:', 'Ograniczenia:', 'Zobacz w 30 sekund', 'IonScrape — film po angielsku z polskimi napisami'),
 'en': (EN, '<strong>IonScrape help (version 0.1.50):</strong> what each feature does, how to use it, which permissions it needs and where its limits are.', '/en/tools/ionscrape/', '← Back to IonScrape', 'Contents', 'How to use:', 'Permissions:', 'Limitations:', 'Watch in 30 seconds', 'IonScrape promo video'),
}
C = '.ionscrape-help'
CSS = (f'<style>{C}{{max-width:1180px;margin:auto}}{C} h2{{margin-top:48px}}{C} h2,{C} h3{{scroll-margin-top:100px}}{C} .ih-toc{{columns:2 240px}}'
       f'{C} .ih-meta{{font-size:14px;color:#526258;border-left:3px solid #3cb538;padding-left:12px}}{C} figure{{margin:18px auto 30px;max-width:420px}}'
       f'{C} img{{display:block;max-width:100%;height:auto;border:1px solid #dce8de;border-radius:12px}}{C} iframe{{width:100%;aspect-ratio:16/9;border:0;border-radius:12px}}</style>')

os.makedirs(OUT, exist_ok=True)
for lang, (data, lead, back, back_t, toc, how, perm, lim, vid_h, vid_t) in T.items():
    for s in SHOTS:
        im = Image.open(os.path.join(RAW, f'{lang}-options.png' if s == 'options' else f'{lang}-{s}-panel.png')).convert('RGB')
        im.save(os.path.join(OUT, f'ionscrape-help-{lang}-{s}.webp'), 'WEBP', quality=82)
    h = [CSS, f'<div class="ionscrape-help"><p>{lead}</p><p><a href="{back}">{back_t}</a></p><h2>{toc}</h2><ul class="ih-toc">']
    for gid, gt, items in data:
        h.append(f'<li><a href="#{gid}">{gt}</a><ul>' + ''.join(f'<li><a href="#{i[0]}">{i[1]}</a></li>' for i in items) + '</ul></li>')
    h.append(f'</ul><h2>{vid_h}</h2><iframe src="https://www.youtube-nocookie.com/embed/4UlgLsVm3wc" title="{vid_t}" loading="lazy" allowfullscreen></iframe>')
    for gid, gt, items in data:
        h.append(f'<h2 id="{gid}">{gt}</h2>')
        for i, title, desc, use, p, l, shot in items:
            h.append(f'<h3 id="{i}">{title}</h3><p>{desc}</p><p><strong>{how}</strong> {use}</p>')
            meta = [f'<strong>{a}</strong> {b}' for a, b in ((perm, p), (lim, l)) if b]
            h.append(f'<p class="ih-meta">{"<br>".join(meta)}</p>')
            if shot:
                w, ht = Image.open(os.path.join(OUT, f'ionscrape-help-{lang}-{shot}.webp')).size
                h.append(f'<figure><img src="{{{{IMG:{lang}-{shot}}}}}" width="{w//2}" height="{ht//2}" alt="IonScrape: {title}" loading="lazy" decoding="async"></figure>')
    h.append('</div>')
    open(os.path.join(HERE, f'{lang}.html'), 'w').write(''.join(h))
