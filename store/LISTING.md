# IonScrape — formularz Chrome Web Store

## Paczka i grafiki
- Paczka: `dist/ionscrape-v0.1.48.zip` (`./scripts/build-zip.sh`)
- Ikona sklepu: `icons/icon128.png`
- Zrzuty 1280×800: `store/assets/en-*.png` (język EN), `store/assets/pl-*.png` (język PL)
- Mały kafelek: `store/assets/promo-tile-440x280.png`
- Film: `store/assets/ionscrape-promo-en.mp4` → YouTube → link w polu „Promo video”

## Ustawienia
- Kategoria: Workflow & Planning (alternatywnie Developer Tools)
- Języki: polski (domyślny), angielski
- Polityka prywatności: https://github.com/nocnystroz/IonScrape/blob/master/PRIVACY.en.md
- Strona: https://ion301.com/ · Wsparcie: https://github.com/nocnystroz/IonScrape/issues

## Opis EN
Point, click and export data from any website — no code, no account, no cloud.

IonScrape lives in Chrome's side panel. It detects repeating items (products, listings, search results), suggests columns, and gives you a clean table.

WHAT YOU CAN DO
• Detect lists automatically or pick elements yourself
• Get suggested columns: title, price, link, image and more
• Follow pagination, "load more" and infinite scroll
• Collect extra fields from detail pages
• Export to CSV, JSON, XLSX, Markdown, or copy to a spreadsheet
• Extract emails, phone numbers, links, images and tables in one click
• Save recipes, run them on a schedule or on a list of URLs
• Save a page as Markdown, take full-page screenshots, print to PDF

PRIVATE BY DESIGN
Everything runs locally. No account, analytics or ads. You grant access site by site. Data leaves your browser only when you ask (your own webhook, or "Open in r.jina.ai").

Please respect each website's terms of service and data protection law. IonScrape does not bypass CAPTCHAs or logins.

## Opis PL
Wskaż, kliknij i wyeksportuj dane ze strony — bez kodu, konta i chmury.

IonScrape działa w panelu bocznym Chrome. Wykrywa powtarzające się elementy (produkty, ogłoszenia, wyniki), proponuje kolumny i daje gotową tabelę.

CO POTRAFI
• Automatyczne wykrywanie list albo wskazywanie elementów
• Propozycje kolumn: tytuł, cena, link, obraz i inne
• Paginacja, „pokaż więcej” i nieskończone przewijanie
• Dodatkowe pola z podstron
• Eksport CSV, JSON, XLSX, Markdown lub kopiowanie do arkusza
• E-maile, telefony, linki, obrazy i tabele jednym kliknięciem
• Przepisy, harmonogram i lista wielu adresów
• Strona jako Markdown, zrzut całej strony, druk do PDF

PRYWATNOŚĆ
Wszystko działa lokalnie. Bez kont, analityki i reklam. Dostęp nadajesz osobno dla każdej strony. Dane wychodzą z przeglądarki tylko na Twoje żądanie (własny webhook lub „Otwórz w r.jina.ai”).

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
