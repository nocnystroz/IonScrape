# IonScrape — formularz Chrome Web Store

## Paczka i grafiki
- Paczka: `dist/ionscrape-v0.1.48.zip` (`./scripts/build-zip.sh`)
- Ikona sklepu: `icons/icon128.png`
- Zrzuty 1280×800: `store/assets/en-*.png` (język EN), `store/assets/pl-*.png` (język PL)
- Mały kafelek: `store/assets/promo-tile-440x280.png`
- Baner 1400×560 (opcjonalny): `store/assets/promo-marquee-1400x560.png` (lub `.jpg`)
- Film (niepubliczny na YouTube, pole „Promo video”): https://youtu.be/4UlgLsVm3wc

## Ustawienia
- Kategoria: Workflow & Planning (alternatywnie Developer Tools)
- Języki: polski (domyślny), angielski
- Polityka prywatności: https://github.com/nocnystroz/IonScrape/blob/master/PRIVACY.en.md
- Strona: https://ion301.com/pl/narzedzia/ionscrape/ (EN: https://ion301.com/en/tools/ionscrape/) · Wsparcie: https://github.com/nocnystroz/IonScrape/issues

## Opis EN
🔎 Point, click and export data from any website — no code, no account, no cloud.

IonScrape is a web scraper in Chrome's side panel. It detects repeating items (products, listings, search results), suggests columns and gives you a clean table.

⚡ WHAT YOU CAN DO
🎯 Detect lists automatically or pick elements yourself
💡 Get suggested columns: title, price, link, image and more
🔁 Follow pagination, "load more" and infinite scroll
📄 Collect extra fields from detail pages
📧 Extract emails, phone numbers, links, images and tables in one click
⏰ Save recipes, schedule runs, process lists of URLs
📸 Save pages as Markdown, take full-page screenshots, print to PDF

📊 EXPORT ANYWHERE
CSV • JSON • XLSX • Markdown • copy to a spreadsheet

🔒 PRIVATE BY DESIGN
✅ Runs locally, no account, analytics or ads
✅ You grant access site by site
✅ The extension does not send data without your knowledge

🔗 LINKS
🌐 Extension page: https://ion301.com/en/tools/ionscrape/
❓ Help: https://ion301.com/en/tools/ionscrape/help/
📝 Changelog: https://github.com/nocnystroz/IonScrape/blob/master/CHANGELOG.md
💻 Source code: https://github.com/nocnystroz/IonScrape

⚠️ GOOD TO KNOW
Please respect each website's terms of service and data protection law. IonScrape does not bypass CAPTCHAs or logins.

## Opis PL
🔎 Wskaż, kliknij i wyeksportuj dane ze strony — bez kodu, konta i chmury.

IonScrape to web scraper w panelu bocznym Chrome. Wykrywa powtarzające się elementy (produkty, ogłoszenia, wyniki), proponuje kolumny i daje gotową tabelę.

⚡ CO POTRAFI
🎯 Automatycznie wykrywa listy albo pozwala wskazać elementy
💡 Proponuje kolumny: tytuł, cena, link, obraz i inne
🔁 Obsługuje paginację, „pokaż więcej” i nieskończone przewijanie
📄 Zbiera dodatkowe pola z podstron
📧 Wyciąga e-maile, telefony, linki, obrazy i tabele jednym kliknięciem
⏰ Zapisuje przepisy, działa według harmonogramu i na listach adresów
📸 Zapisuje stronę jako Markdown, robi zrzut całej strony i druk do PDF

📊 EKSPORT DOKĄD CHCESZ
CSV • JSON • XLSX • Markdown • kopiowanie do arkusza

🔒 PRYWATNOŚĆ
✅ Działa lokalnie, bez konta, analityki i reklam
✅ Dostęp nadajesz osobno dla każdej strony
✅ Wtyczka nie wysyła danych bez Twojej wiedzy

🔗 LINKI
🌐 Strona wtyczki: https://ion301.com/pl/narzedzia/ionscrape/
❓ Pomoc: https://ion301.com/pl/narzedzia/ionscrape/help/
📝 Lista zmian: https://github.com/nocnystroz/IonScrape/blob/master/CHANGELOG.md
💻 Kod źródłowy: https://github.com/nocnystroz/IonScrape

⚠️ WARTO WIEDZIEĆ
Przestrzegaj regulaminów serwisów i przepisów o ochronie danych. IonScrape nie obchodzi CAPTCHA ani logowania.

## Zakładka „Privacy practices” (po angielsku)
**Single purpose:** Extract data and content from web pages the user chooses and export it locally.

| Permission | Justification |
|---|---|
| storage | Stores recipes, results, history and settings locally. |
| activeTab | Temporary access to the current tab after the user clicks the toolbar icon or context menu (screenshots, reading the tab address). |
| scripting | Injects the picker and extraction scripts into sites the user has approved. |
| downloads | Saves exports, screenshots and images to the Downloads folder. |
| sidePanel | The whole user interface lives in the side panel. |
| alarms | Runs user-scheduled jobs and resumes background tasks. |
| contextMenus | Adds "Screenshot" and "Print" items to the right-click menu. |
| Host permissions (optional) | Users pick which sites to extract from, so the list cannot be known in advance. Requested per site at runtime; an off-by-default "all sites" option requires explicit confirmation. |

- **Remote code:** No.
- **Data usage:** zaznacz „Website content” (ostrożnie: webhook i r.jina.ai mogą wysłać treść lub adres na życzenie użytkownika). Pozostałych kategorii nie zaznaczaj.
- Potwierdź wszystkie trzy oświadczenia (brak sprzedaży danych, brak użycia niezwiązanego z funkcją, brak oceny zdolności kredytowej).

## Ryzyko przy przeglądzie
Zrzuty, druk i adnotacje mogą zostać uznane za wykraczające poza „single purpose”. Jeśli sklep odrzuci zgłoszenie z tego powodu, najprościej usunąć te funkcje z pierwszego wydania.
