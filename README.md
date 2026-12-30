<p align="left"><a href="https://ion301.com/"><picture><source media="(prefers-color-scheme: dark)" srcset="assets/ion301-logo-dark-bg.svg"><img src="assets/ion301-logo-light-bg.svg" alt="ion301 — autor IonScrape" height="28"></picture></a></p>

# IonScrape

[English version → README.en.md](README.en.md)

Wizualna, **lokalna** wtyczka Chrome (Manifest V3) do zbierania danych ze stron WWW metodą „wskaż i kliknij” — bez kont, płatności i chmury. Wszystko dzieje się w Twojej przeglądarce. Dane opuszczają ją tylko na Twoje żądanie: przy „🌐 Otwórz w r.jina.ai” (adres strony trafia do Jina Reader) i przy 🪝 webhooku (wyniki trafiają na adres, który sam podasz).

## 🔒 Prywatność

Pełna polityka: [PRIVACY.md](PRIVACY.md) · [PRIVACY.en.md](PRIVACY.en.md). W skrócie:

- **Wszystko lokalnie.** Przepisy, wyniki, historia, zadania w tle, zgody, adnotacje i ustawienia leżą w `chrome.storage.local` / `chrome.storage.session` Twojego profilu Chrome. Wtyczka nie ma serwera, kont, telemetrii, analityki, reklam ani kodu ładowanego zdalnie (biblioteki są w `lib/`, CSP `script-src 'self'`, bez `eval` i `new Function`). Autor nie dostaje żadnych Twoich danych.
- **Zgoda per domena.** Żadna strona nie jest dostępna domyślnie: każdą domenę włączasz jawnie — przed pierwszym użyciem domeny Chrome pokazuje swoje okno zgody (`chrome.permissions.request`), a bez niej wtyczka niczego na stronę nie wstrzykuje. Opcjonalny tryb **„Zezwól na wszystkie strony”** (v0.1.48, **domyślnie wyłączony**, cofalny w Ustawieniach) pozwala panelowi widzieć adres każdej karty, ale wtyczka nadal działa — wstrzykuje skrypty, uruchamia przebiegi i harmonogram — tylko na domenach włączonych jawnie przyciskiem w panelu (w tym trybie bez okna Chrome). Zadania w tle, harmonogram i partie URL-i sprawdzają zgodę przed każdym krokiem i **nigdy nie proszą o nią z tła**. Zgodę cofasz w Ustawieniach (**Zatwierdzone domeny** → „Usuń dostęp”, **Webhooki** → „Cofnij zgodę”) albo w `chrome://extensions` → IonScrape → Szczegóły → Dostęp do witryn.
- **Kiedy coś wychodzi z przeglądarki** — zawsze z Twojej inicjatywy:
  1. **„🌐 Otwórz w r.jina.ai”** — po kliknięciu otwiera się karta `https://r.jina.ai/<adres strony>`, więc **adres strony** trafia do Jina Reader (treść strony, ciasteczka i dane wtyczki — nie). Nigdy automatycznie ani z harmonogramu; nie działa dla stron za logowaniem.
  2. **🪝 Webhook** — domyślnie wyłączony. Wysyła kolumny, wiersze i metadane przebiegu metodą POST **wyłącznie na adres, który sam wpiszesz** (`https://`, `http://` tylko dla localhost) i zatwierdzisz w oknie zgody Chrome; ręcznie albo — po osobnym włączeniu — automatycznie po przebiegu w tle. Bez ciasteczek i bez podążania za przekierowaniami.
  3. **Strony, które scrapujesz** — wtyczka otwiera i przegląda adresy, które wskazałeś/aś (adres startowy, paginacja, podstrony, lista URL-i, krok „przejdź do”, endpoint JSON z Twoją sesją). To zwykły ruch Twojej przeglądarki do tych witryn, tylko na domenach ze zgodą.
  4. **Pobieranie obrazów z wyników** — Chrome pobiera pliki spod adresów obrazów (także z innych domen, np. CDN).
  5. **Linki w stopce** (strona autora z parametrami `utm_source=ionscrape`, LinkedIn, „Postaw kawę”) — tylko po kliknięciu.
- **Wrażliwe miejsca:** opcjonalny własny nagłówek webhooka (np. `Authorization`) jest przechowywany **bez szyfrowania** (osobno od przepisu, nigdy w eksporcie przepisów, historii ani skryptach); **migawki diagnostyczne HTML** (domyślnie wyłączone) usuwają skrypty, style, wartości pól i hasła, ale **mogą zawierać dane osobowe** widoczne w treści strony; odpowiedzi z podsłuchu JSON żyją tylko w pamięci karty. Automatyzacja nigdy nie zapisuje ani nie wpisuje haseł i danych płatniczych.
- **Import nie nadaje uprawnień.** Import przepisów lub adnotacji nie daje zgód na domeny, wyłącza harmonogram i automatyzację i nie przenosi webhooka.
- **Usuwanie danych:** Ustawienia → **„🧹 Wyczyść wszystkie dane wtyczki”** (całe `chrome.storage.local` i `chrome.storage.session` wtyczki, zatrzymanie zadań i harmonogramu, cofnięcie zgód); częściowo: „Wyczyść historię”, usuwanie migawek, przepisów, adnotacji i webhooków; odinstalowanie usuwa wszystko. Wyeksportowane pliki w katalogu Pobrane usuwasz sam(a).
- **Twoja odpowiedzialność.** Przestrzegaj regulaminów serwisów, `robots.txt` i rozsądnych odstępów między zapytaniami. Jeśli zbierasz dane osobowe, to Ty decydujesz o celu i podstawie ich przetwarzania (RODO/GDPR). Wtyczka **wykrywa** CAPTCHA i blokady, ale ich nie obchodzi.

Szczegółowe zasady bezpieczeństwa poszczególnych funkcji (automatyzacja, webhook, podsłuch JSON, warstwa nad stroną) opisują ich sekcje w „Funkcjach”.

## 🔑 Uprawnienia

| Uprawnienie | Po co |
|---|---|
| `storage` | Lokalny zapis przepisów, wyników, historii, zadań, ustawień, adnotacji i listy zatwierdzonych domen. |
| `activeTab` | Jednorazowy dostęp do bieżącej karty po kliknięciu ikony albo pozycji menu kontekstowego — potrzebny do zrzutu ekranu (`captureVisibleTab`) i do odczytu adresu karty, zanim domena dostanie zgodę. |
| `scripting` | Wstrzykiwanie skryptów wtyczki na strony z zatwierdzonych domen (wskazywanie, zbieranie, paginacja, nakładka, podsłuch JSON na żądanie). |
| `downloads` | Zapis eksportów, zrzutów, migawek, plików przepisów i pobieranych obrazów do katalogu Pobrane. |
| `sidePanel` | Interfejs w zadokowanym panelu bocznym Chrome. |
| `alarms` | Harmonogram i wznawianie zadań w tle po uśpieniu service workera — nie daje dostępu do żadnej strony. |
| `contextMenus` | Pozycje „Zrzut…” i „Drukuj…” w menu pod prawym przyciskiem (tylko na stronach http/https); kliknięcie otwiera panel, który działa na tych samych zasadach zgody. |
| `optional_host_permissions`: `http://*/*`, `https://*/*` | **Opcjonalne** — wtyczka nie ma stałego dostępu do żadnej strony. O dostęp do konkretnej domeny (lub originu webhooka) prosi natywnym oknem Chrome dopiero wtedy, gdy chcesz jej użyć. Oba wzorce naraz — tylko w opcjonalnym trybie „Zezwól na wszystkie strony” (v0.1.48, domyślnie wyłączony, z potwierdzeniem i z Twojego kliknięcia). |

Wtyczka świadomie **nie używa** uprawnień `tabs`, `webRequest`, `debugger`, `webNavigation`, `notifications`, `unlimitedStorage`, stałych `host_permissions` ani `content_scripts` w manifeście.

## ✨ Funkcje

### Zbieranie danych

- **Zadokowany panel boczny** (Side Panel API) — nie znika przy kliknięciu na stronie, podąża za aktywną kartą, szkic konfiguracji zapisuje się per karta; przycisk ⤢ otwiera narzędzie w pełnej karcie. Suwak powiększenia strony (25–200%).
- **Wskazywanie elementów** (overlay z podświetleniem pod kursorem), **automatyczne wykrywanie list** („🔎 Wykryj automatycznie” z podglądem kandydata na stronie) i stałe, delikatne podświetlenie wybranej listy (do wyłączenia). Kandydaci (v0.1.47) mają etykietę z 2–3 przykładowymi pozycjami (selektor jako drobny szczegół) i ranking, który karze menu, nagłówki, stopki i paski boczne, a premiuje „karty” z linkiem, obrazem i dłuższym tekstem.
- **💡 Autopropozycja kolumn** (v0.1.47): po wybraniu listy panel analizuje kilka pierwszych pozycji i proponuje kolumny z sensownymi nazwami — Tytuł, Cena, Link, Obraz, Data, Ocena, Autor, Kategoria, Opis, Tekst — z podglądem wartości i pokryciem („4/5 pozycji”). Kolumny puste w większości pozycji i stałe napisy (np. „Nowość” w każdej karcie) są pomijane, maks. 12 propozycji. **Nic nie zapisuje się samo**: zaznaczasz, poprawiasz nazwy i klikasz „➕ Dodaj zaznaczone”; „💡 Zaproponuj kolumny” liczy propozycje ponownie.
- **Lista + pola**: kontener i pola potomne; ekstrakcja tekstu, HTML, `href`, `src` albo dowolnego atrybutu — adresy zawsze **absolutne**. Generator selektorów **CSS i XPath** (przełączany per pole), ręczna edycja selektora, weryfikacja na kolejnym elemencie listy z automatycznym uogólnieniem, gdy pierwszy element odstaje.
- **Selektory względne**: „tekst po etykiecie” (np. `Cena:` → wartość obok: ta sama linia, `<b>`, `<dt>→<dd>`, sąsiednia komórka) i „sąsiedni element” (n-ty następny/poprzedni brat).
- **Czyszczenie wartości**: przycinanie, usuwanie tagów HTML, znajdź/zamień (także regex) — lokalnie, bez AI, również dla pól z podstron.
- **Ramki i Shadow DOM**: wybór ramki z zatwierdzonej domeny; selektory przez otwarte shadow rooty (zapis `host >>> element`).
- **Dane z podstron** (krok 4): dla każdego elementu ze **wszystkich** stron paginacji wtyczka wchodzi w jego link i dociąga dodatkowe pola; w tle, z liczbą kart naraz, odstępami i ponowieniami; wbudowana instrukcja „ⓘ Jak to działa?” i karta podglądu.
- **Przepisy (recipes)** per domena; przy wczytaniu szybki recheck („czy strona nadal ma tyle elementów co przy zapisie?”). Od v0.1.47 przepis można **zapisać przed pierwszym przebiegiem** (np. żeby od razu ustawić harmonogram), a wczytany przepis ma „💾 Zapisz zmiany” i „Zapisz jako nowy” (kopia z nowym id i wyłączonym harmonogramem). „🆕 Zacznij od nowa” czyści bieżącą konfigurację, nie ruszając przepisów.

### Paginacja i praca w tle

- **Cztery tryby paginacji**: klik „Następna” / „Pokaż więcej” (także z przeładowaniem strony), **adres (href)** przycisku „Następna” (rezerwa: `<link rel="next">`), **wzorzec URL** z licznikiem (`?page={n}`, od/do/krok, podpowiedź z bieżącego adresu) i **infinite scroll**. Limit stron, odstępy, wykrywanie pętli (ten sam URL, strona bez nowych wierszy), komunikat, dlaczego paginacja się skończyła, deduplikacja wierszy (domyślnie włączona).
- **Zadania w tle**: całość (automatyzacja, lista, paginacja, podstrony) wykonuje service worker — panel można zamknąć, postęp wraca po otwarciu. Checkpoint w `chrome.storage` po każdym kroku, wznawianie po uśpieniu workera przez `chrome.alarms`, pauza / wznowienie / anulowanie, ponowienia z backoffem, limit współbieżności zadań i kart. Eksport pojawia się dopiero po zakończeniu całego zadania (także podstron).
- **Wiele URL-i naraz** (karta „6. Wiele URL-i naraz”, „📋 Uruchom na liście URL-i”): ten sam przepis osobno dla każdego adresu (z jego paginacją i podstronami). Lista wklejona albo z pliku `.txt`/`.csv` (pierwsza kolumna, nagłówek `url`/`adres`/`link` pomijany); przycinanie, komentarze `#`, walidacja (tylko http/https, bez loginu w adresie), normalizacja, deduplikacja, limit (domyślnie 500, maks. 2000) i podgląd z domenami i stanem zgody. Zgoda na brakujące domeny — **jednym** oknem Chrome; adres z domeny bez zgody dostaje status „zablokowany” i nic nie jest na niego wstrzykiwane (także po przekierowaniu). 1–4 adresy naraz, odstęp, ponowienia, statusy **ok / błąd / zablokowany / pominięty / odrzucony**, „🔁 Ponów nieudane”. Kolumna techniczna `__zrodlo` (w eksporcie „URL źródłowy”, przełącznik), deduplikacja globalna albo per adres, jeden wpis w historii. Listę można zapamiętać w przepisie.

### Harmonogram i historia

- **Uruchom ponownie** zapisany przepis jednym kliknięciem („🔁 Uruchom w tle” w panelu, „▶️ Uruchom teraz” w Ustawieniach) albo **zaplanuj** (co N minut/godzin/dni, min. 5 minut, opcjonalnie tylko w oknie godzinowym; przy zapisie przepisu albo w Ustawieniach → Zapisane przepisy).
- **Tryb diff**: porównanie z ostatnim pełnym, udanym przebiegiem — wiersze nowe / zmienione / usunięte (kolumna `__zmiana`, klucz wiersza do wyboru), porównanie po wartościach znormalizowanych.
- **Historia przebiegów** w Ustawieniach: czas, przepis, URL, liczba wierszy, status, wynik diff i walidacji, lokalna kopia danych do eksportu, usuwanie i retencja (domyślnie 50 przebiegów, 30 dni, 2000 wierszy i 1 MB na przebieg). W panelu (v0.1.47) zwijana sekcja **„🕘 Ostatnie przebiegi”** — 5 ostatnich przebiegów tej domeny z CSV / JSONL / „Kopiuj (TSV)” i linkami do pełnej historii, zadań w tle i alertów; ⚙ w nagłówku panelu otwiera Ustawienia.
- **Prośba o ocenę** (v0.1.49): mały pasek na dole panelu „Oceń · Zgłoś błąd · ✕”, tylko po udanej akcji (zapis pliku, kopiowanie), po co najmniej 7 dniach i 5 różnych dniach użycia; „✕” i „Zgłoś błąd” odkładają go o 30 dni, „Oceń” (także w stopce) wyłącza na stałe. Stan lokalnie, bez telemetrii.
- **Znacznik na ikonie** (v0.1.47): „…” gdy trwa zadanie w tle, „✓” po zakończeniu (tytuł ikony: przepis i liczba wierszy), „✕” po błędzie/blokadzie; gaśnie po otwarciu panelu. **Alerty danych mają pierwszeństwo** — dopóki są aktywne, badge pokazuje ich liczbę. Bez nowych uprawnień (`chrome.action.setBadgeText`).

### Szybkie ekstraktory i tabele

Karta „⚡ Szybkie wyciąganie” — bez konfigurowania listy i pól, tylko odczyt strony:

- **📧 E-maile** — z `mailto:` (też kilku adresatów, `cc`/`bcc`), z tekstu i z ochrony Cloudflare (`data-cfemail`, `/cdn-cgi/l/email-protection#…` — dekodowane lokalnie); walidacja, odrzucanie trafień typu `logo@2x.png`, normalizacja, deduplikacja z licznikiem i kontekstem; opcjonalnie proste obfuskacje (`jan [at] firma [dot] pl`, `(at)`, `[małpa]`…).
- **📞 Telefony** — z `tel:` i z tekstu: polskie 9-cyfrowe (także `(22) 123 45 67`), `+48`/`0048`, międzynarodowe (E.164); normalizacja (`+48600700800`) z zapisem oryginalnym; odrzucane daty, kody pocztowe, NIP/REGON/KRS/PESEL, konta, kwoty, SKU/EAN, wypełniacze.
- **🔗 Linki** — `<a>`/`<area>`: tekst (lub `alt`/`aria-label`), URL absolutny, typ (wewnętrzny/zewnętrzny, kotwica, mailto, tel, javascript), `rel`, `target`; filtry i deduplikacja.
- **🖼 Obrazy** — `<img>` (największy wariant z `srcset`, leniwe `data-src` itp.), `<picture><source>`, opcjonalnie tła CSS; alt, rozmiary, pomijanie małych obrazów i `data:` URI.
- **📊 Tabele** — `<table>`, tabele ARIA (`role="table"/"grid"/"treegrid"`) i `display: table`, bez tabel układu; lista z podpisem, wymiarami i pierwszym wierszem, podświetlanie na stronie, wybór kilku tabel albo wskazanie kliknięciem. Obsługa `<thead>`/`<th>` (auto / pierwszy wiersz / bez nagłówka), wielowierszowych nagłówków, `colspan`/`rowspan` (także `rowspan="0"`), `<tfoot>` (kolumna `__sekcja`), tabel zagnieżdżonych, ukrytych wierszy, deduplikacji nazw kolumn; opcja „zachowaj link”.
- **Zakres**: cała strona, wskazany element albo wybrana ramka; otwarte shadow rooty. **Wynik**: podgląd z licznikami, eksport CSV/JSON/XLSX/MD, „📋 Kopiuj do schowka” (TSV); kilka tabel → XLSX z arkuszem na tabelę, MD z sekcją na tabelę, CSV/JSON osobny plik na tabelę; opcjonalnie zapis w historii.
- **Tabela jako przepis** (typ „tabela HTML”): uruchamianie w tle, z harmonogramem (także diff), na liście URL-i albo jednorazowo („▶️ Wyciągnij teraz”).

### Typy pól i pola obliczane

- **Typy** (krok 2 → „🔢 Typ”, także dla pól z podstron): tekst, **liczba** (PL/EN/auto, „1 234,56”, „1,234.56”, „(12)”, zaokrąglenie), **cena/waluta** (waluta w kolumnie `<pole>_waluta`), **data/czas** (ISO, `dd.mm.rrrr`, US na żądanie, nazwy miesięcy PL/EN, opcjonalnie daty względne; wynik ISO 8601 ze strefą do wyboru), **procent**, **tak/nie**, **URL**, **e-mail**, **telefon** (E.164), **wyliczenie** (`wartość=etykieta`), **obraz** (największy wariant).
- Kolejność: **odczyt → czyszczenie → typ → pola obliczane**. Wartość niepasująca do typu nie przerywa przebiegu — komórka zostaje pusta (lub z surowym tekstem), a opis trafia do kolumny technicznej **`__bledy`**.
- **Pola obliczane** („➕ Pole obliczane”): szablon `{nazwa}`, łączenie z separatorem, działania + − × ÷ z zaokrągleniem, pierwsze niepuste (coalesce), regex z grupą, podciąg, wielkość liter, kopia pola z czyszczeniem/typem, stała, dane przebiegu (czas startu, URL strony, URL źródłowy, numer wiersza i strony). To operacje wybierane z listy, **nie kod** — bez `eval`/`new Function` (test regresji to pilnuje). Kolejność topologiczna; cykl daje pustą wartość i wpis w `__bledy`. Podgląd na pierwszym wierszu; w tle liczy je ten sam moduł (`shared/computed.js`).
- **Eksport z typami**: XLSX z prawdziwymi typami komórek, JSON z liczbami jako `number`, CSV/MD z liczbami z kropką.

### Walidacja i alerty

- **Reguły per pole** (krok 2 → „✅ Walidacja”): wymagane, wzorzec (regex do 200 znaków z odrzucaniem konstrukcji ReDoS typu `(a+)+`), zakres liczb/dat, dozwolone wartości, długość, unikalność w przebiegu, maks. zmiana względem poprzedniego przebiegu w %, „powinno się zmieniać” i własne progi pustych/niepoprawnych. Reguły sprawdzają wartość po czyszczeniu i typie, nie zmieniają danych.
- **Progi przebiegu** („🛡 Walidacja i alerty przebiegu”): min. liczba wierszy, spadek liczby wierszy o > X%, % pustych i niepoprawnych, N kolejnych przebiegów dla alertów o regresji.
- **Strażnik strony** (content script, heurystyka): ekran logowania, CAPTCHA (reCAPTCHA/hCaptcha/Turnstile), wyzwanie Cloudflare, ściana zgody cookies/RODO, blokada i limit zapytań, strona błędu z kodem 200, pusta strona. Strona odrzucona nie daje wierszy, zatrzymuje paginację, przebieg dostaje status „Odrzucono” z powodem i nie przesuwa linii bazowej diff; gdy lista jest na stronie — najwyżej „podejrzane”. W partii: opcja „po wykryciu blokady pomiń kolejne adresy z tej domeny”. Strażnika można wyłączyć w przepisie.
- **Alerty o regresji**: pole puste / identyczne przez N przebiegów, nagły spadek liczby wierszy, nowe błędy typu, oznaczenie „nowe”. Widać je w historii, w Ustawieniach (🔔 Alerty danych, „Odrzuć”) i jako liczbę na ikonie (`chrome.action.setBadgeText` — bez uprawnień). Uprawnienie `notifications` świadomie pominięte.
- **Podgląd „co by się nie zgadzało”** w panelu przed eksportem (wyróżnione komórki, filtr „tylko wiersze z błędami”); opcjonalna kolumna `__walidacja` w eksporcie.
- **🩺 Migawki diagnostyczne HTML** (Ustawienia, domyślnie wyłączone): przy odrzuconej stronie, błędzie lub alercie — okrojona lokalna kopia HTML (bez skryptów, stylów, `on*`, wartości pól, ukrytych pól i haseł; maks. 200 KB, 20 sztuk, 1 MB łącznie); przegląd, pobranie i usuwanie w Ustawieniach.

### Dane strukturalne i JSON

Karta „🧬 Dane strukturalne i podsłuch JSON”:

- **Dane strukturalne strony**: JSON-LD (tablice, `@graph`, tolerancja drobnych błędów, duplikaty), microdata, RDFa lite, meta (OpenGraph, Twitter Card, `article:*`, `product:*`, `canonical`, `lang`), stany aplikacji z `<script type="application/json">` (`__NEXT_DATA__`, `__NUXT_DATA__`…) i `data-*` z JSON. **Kod strony nigdy nie jest wykonywany** (`window.__NUXT__ = …` jest pomijane), meta z tokenami CSRF/nonce są pomijane. Drzewo z wyszukiwaniem, zakres strona/element/ramka, pobranie `.json`, kopia, eksport spłaszczonych właściwości do CSV/XLSX/JSON/MD.
- **Pola „ze struktury”**: kliknięcie węzła daje ścieżkę (`Product.offers.price`, `og:title`, `next:props.pageProps.items[]`…) → „➕ Dodaj jako pole”, „📋 Ustaw jako listę” (`ItemList.itemListElement[]`) albo „📄 Cała strona = jeden wiersz” (`@page`). Działają jak pola CSS (czyszczenie, typ, walidacja, diff, tło, harmonogram, lista URL-i, podstrony).
- **🎧 Podsłuch ruchu JSON** (opt-in, przyciskiem; tylko zatwierdzona domena i bieżąca karta): hook `fetch`/`XMLHttpRequest` wstrzyknięty przez `chrome.scripting.executeScript({ world: 'MAIN' })` — bez `debugger`, `webRequest`, `declarativeNetRequest` i `webNavigation`. Kopiuje wyłącznie **odpowiedzi** JSON (metoda, adres, status, rozmiar, czas, treść); **nagłówki żądań, ciasteczka i ciała żądań nie są odczytywane**. Odpowiedzi żyją tylko w pamięci karty (maks. 100 wpisów, 2 MB na odpowiedź, 20 MB łącznie). Kanał hook → wtyczka chroni jednorazowy token; dane są walidowane, czyszczone z `__proto__`/`constructor`/`prototype` i wyświetlane jako tekst. Lista z filtrem i grupowaniem po szablonie URL, drzewo, „📋 Kopiuj URL / cURL / jako fetch / Python requests” (bez nagłówków, z ostrzeżeniem o tokenach w adresie), eksport tablicy rekordów. „⏹ Zatrzymaj” przywraca oryginalne `fetch`/`XHR`.
- **🔗 Endpoint JSON jako źródło przepisu**: adres-szablon (`{n}`/`{offset}`/`{cursor}`), ścieżka rekordów, pola z drzewa, podgląd jednym żądaniem, „📥 Użyj jako przepis”. Przepis zapisuje tylko szablon i ścieżki; żądania (`GET`, ten sam origin) wykonuje content script z sesją użytkownika, po sprawdzeniu zgody, z odstępem ≥ 500 ms i limitem 100 żądań; 401/403/429 zatrzymuje przebieg — logowanie i zabezpieczenia nie są obchodzone.

### Eksport i integracje

- **CSV, JSON, JSONL, XLSX, Markdown** — lokalnie (SheetJS w `lib/`, bez CDN); Markdown to tabela GFM (`|` escapowane, nowe linie jako `<br>`); **JSONL** (v0.1.47) to jeden obiekt JSON na linię (jq, pandas `read_json(lines=True)`, BigQuery). Eksport także z historii.
- **📋 Kopiuj (TSV)** (v0.1.47, krok 5, partia URL-i i „Ostatnie przebiegi”): te same wiersze i kolumny co plik, jako tekst z tabulatorami — wkleja się wprost do Arkuszy Google, Excela i LibreOffice (tabulatory i nowe linie w wartościach zamieniane na spację).
- **🖼️ Pobieranie obrazów z wyników** (krok 5): kolejka `chrome.downloads` do `IonScrape/<przepis>-<data>/`, nazwy ze wzorca (`{nr}`, `{lp}`, `{kolumna}`, `{nazwa}`, `{rozszerzenie}`, `{slug:POLE}`), deduplikacja po URL, limity (liczba, rozmiar, współbieżność 1–4, odstęp), raport, opcjonalna kolumna `<pole> (plik)`; opcja automatyczna po każdym przebiegu (też z harmonogramu). Bez nowych uprawnień i bez zgody na domenę obrazu; w danych zostają tylko adresy i nazwy plików.
- **⬆️⬇️ Import/eksport przepisów** (`.json`; Ustawienia → Zapisane przepisy albo pasek przepisów w panelu): plik zawiera wyłącznie konfigurację (bez historii, wyników, zgód, webhooka i stanu potwierdzenia automatyzacji). Import z podglądem, konfliktami „nadpisz / zachowaj oba / pomiń”, walidacją i migracją starszych schematów; zawsze wyłącza harmonogram i automatyzację.
- **🧩 Eksportuj jako skrypt…** (pasek przepisów): **Playwright JS** (`.mjs`), **Playwright Python** (`.py`), dla przepisu „endpoint JSON” także **fetch Node.js** (`.mjs`) i **curl** (`.sh`), oraz **JSON przepisu dla lokalnego runnera**. Podgląd, pobranie, schowek; nagłówek z wersją i zasadami uczciwego scrapingu.
  - *Odwzorowane*: adres startowy i lista URL-i, selektory (CSS, XPath, shadow DOM, ramka), tekst/HTML/atrybut z absolutyzacją, paginacja klik/href/wzorzec, limity i odstępy, deduplikacja, pola obliczane, kroki automatyzacji (`CONFIG.automation`), zapis CSV (UTF-8 z BOM) i JSON; endpoint z `{n}`/`{offset}`/`{cursor}` i stopem na 401/403/429.
  - *Uproszczone*: typy pól, „tekst po etykiecie”, infinite scroll, tabela HTML (bez colspan/rowspan).
  - *Nie odwzorowane* (lista „NIE ODWZOROWANO” w komentarzu): podstrony, walidacja i strażnik, diff i historia, harmonogram, obrazy, pola „ze struktury”, webhook, klasyfikacja, adnotacje, daty słowne i względne.
  - *Bez sekretów*: skrypt nie zawiera haseł, ciasteczek, nagłówków ani webhooka; parametry adresów wyglądające na tokeny zamienia na `WSTAW_WLASNA_WARTOSC`; wartości z przepisu trafiają do kodu wyłącznie jako dane (bezpieczna serializacja — test regresji).
- **🪝 Webhook** (krok 5; lista w Ustawieniach → Webhooki: wyłącz / usuń / cofnij zgodę). Zasady:
  - domyślnie wyłączony, konfiguracja per przepis; adres tylko `https://`, `http://` wyłącznie dla `localhost` / `127.0.0.1` / `[::1]`; adres z loginem/hasłem odrzucany;
  - zgoda Chrome na ten jeden origin z gestu użytkownika (przez `optional_host_permissions`); wysyłka z tła/harmonogramu **nigdy nie prosi o zgodę** — bez niej jest pomijana ze statusem w historii;
  - tryby: ręcznie („📤 Wyślij na webhook” z podglądem paczek), automatycznie po udanym przebiegu w tle (osobny przełącznik z ostrzeżeniem), „📡 Wyślij testowy ping”;
  - wysyłane są tylko kolumny, wiersze i metadane przebiegu (bez migawek, alertów, adnotacji); `fetch` z `credentials: 'omit'`, `redirect: 'manual'`, `referrerPolicy: 'no-referrer'`, timeout 15 s, maks. 2 ponowienia, paczki po N wierszy (domyślnie 500, maks. 1 MB);
  - opcjonalny własny nagłówek (np. `Authorization`, `X-Api-Key`) — lokalnie, **bez szyfrowania**, pod osobnym kluczem; nigdy w eksporcie przepisów, historii, zadaniach, skryptach i logach;
  - import przepisu nie przenosi webhooka; w historii zostaje tylko wynik wysyłki (status, kod HTTP, liczba paczek, origin) — bez treści odpowiedzi serwera.

#### JSON przepisu dla lokalnego runnera

Cel „JSON przepisu dla lokalnego runnera” daje **ten sam format co eksport przepisów** (`shared/recipeTransfer.js`) — z jednym przepisem, znormalizowanym do aktualnego schematu (v10), bez historii, zgód, stanu harmonogramu, webhooka i stanu potwierdzenia automatyzacji. Plik można zaimportować z powrotem do wtyczki. Najważniejsze pola dla własnego runnera:

```jsonc
{
  "format": "ionscrape-recipes", "schemaVersion": 10, "exportedAt": "2026-12-20T10:00:00.000Z", "generator": "IonScrape 0.1.47",
  "recipes": [{ "hostname": "sklep.example", "recipe": {
    "name": "Produkty", "startUrl": "https://sklep.example/lista", "source": "list",   // 'list' | 'table' | 'endpoint'
    "frame": null,                                    // { url, name, index } — ramka, w której działa przepis
    "list": { "itemSelector": "li.p", "itemSelectorXPath": "//li[@class='p']", "selectorType": "css" },   // aktywny: selectorType
    "fields": [
      { "name": "tytul", "kind": "selector", "selector": "h2", "selectorXPath": "./h2", "selectorType": "css",
        "attribute": "text",                          // 'text' | 'html' | 'href' | 'src' | dowolny atrybut
        "relative": { "mode": "none" },               // 'afterLabel' (label) | 'nextSibling' (offset)
        "transform": { "trim": true, "stripHtml": false, "findReplace": { "find": "", "replace": "", "isRegex": false } },
        "type": "text", "typeOptions": {}, "onError": "empty" },
      { "name": "opis", "kind": "computed", "compute": { "op": "template", "template": "{tytul}" } }
    ],
    "pagination": { "enabled": true, "mode": "click-next", "selector": "a.next", "selectorType": "css",
                    "maxPages": 20, "delayMs": 800, "stepTimeoutMs": 4000,
                    "urlPattern": { "pattern": "https://sklep.example/lista?page={n}", "from": 1, "to": null, "step": 1 } },
    "dedupe": { "enabled": true, "keyFields": ["tytul"] },
    "endpoint": null,                                 // { url: "…{n}|{offset}|{cursor}…", recordsPath, paging: { mode, from, step, cursorPath, maxPages, delayMs } }
    "urlList": { "enabled": false, "urls": [] },
    "webhook": { "enabled": false, "url": "", "headerName": "", "mode": "manual", "batchSize": 500, "configuredAt": null },
    // v9: automatyzacja kliknięć — po imporcie zawsze enabled:false (przegląd i włączenie w panelu)
    "automation": { "enabled": false, "runBefore": "extract", "onError": "stop", "onCaptcha": "stop", "stepDelayMs": 500,
      "maxTotalMs": 600000, "maxClicks": 300, "inputs": { "name": "wartosc", "values": [] },
      "steps": [{ "id": "s-1", "type": "click", "selector": "#zgoda", "selectorType": "css", "text": "Akceptuję", "optional": true,
                  "retry": 0, "timeoutMs": 10000, "waitNav": false }] },
    // v10: klasyfikacja regułami (liczona przy eksporcie) i opcja warstwy „pomijaj elementy ukryte regułą”
    "classify": { "enabled": false, "column": "Klasa", "mode": "first", "separator": ", ", "defaultLabel": "", "rules": [] },
    "layer": { "skipHidden": false }
  } }]
}
```

Zasady interpretacji (tak działa silnik wtyczki): selektory pól są **względne do elementu listy** (`:scope` = sam element), `selectorType` wskazuje aktywny selektor (`selector` dla CSS — także łańcuch shadow DOM `host >>> element`, `selectorXPath` dla XPath, ścieżka JSON dla `struct`), adresy z `href`/`src` są rozwiązywane do absolutnych, czyszczenie (`transform`) działa przed typem, pola obliczane liczone są po polach z selektorem w porządku zależności, kolumny z prefiksem `__` są techniczne (`__bledy`), a deduplikacja bez `keyFields` porównuje cały wiersz. Pełny opis wartości: komentarze w `shared/recipeSchema.js`, `shared/fieldTypes.js`, `shared/computed.js`, `shared/endpointSource.js`, `shared/automation.js`, `shared/classify.js`.

#### Ładunek webhooka (`ionscrape-webhook/1`)

Każda paczka to jedno żądanie `POST` z `Content-Type: application/json` (opcjonalnie z Twoim nagłówkiem, np. `Authorization`):

```json
{
  "schema": "ionscrape-webhook/1",
  "generator": { "name": "IonScrape", "version": "0.1.47" },
  "sentAt": "2026-12-20T10:00:00.000Z",
  "test": false,
  "run": {
    "recipeId": "id-abc123", "recipeName": "Produkty", "hostname": "sklep.example",
    "url": "https://sklep.example/lista", "startedAt": "2026-12-20T09:59:30.000Z", "finishedAt": "2026-12-20T09:59:58.000Z",
    "status": "done", "source": "schedule", "trigger": "auto", "rowCount": 1234
  },
  "batch": { "id": "wh-m4x1-a1b2c3", "index": 1, "count": 3, "offset": 0, "rows": 500, "totalRows": 1234 },
  "columns": ["tytul", "cena", "cena_waluta"],
  "rows": [{ "tytul": "Kubek", "cena": 12.5, "cena_waluta": "PLN" }]
}
```

`batch.index` liczony od 1; **suma kontrolna**: suma `batch.rows` wszystkich paczek o tym samym `batch.id` = `batch.totalRows`. `trigger`: `manual` (przycisk), `auto` (po przebiegu w tle), `test` (ping — wtedy `test: true` i `rows: [{ "test": true }]`). Odpowiedź 2xx = sukces; 408/425/429/5xx i błędy sieci są ponawiane (maks. 2 razy, backoff 1 s → 2 s albo `Retry-After`), 3xx i pozostałe 4xx — błąd bez ponowień. Treść odpowiedzi nie jest czytana.

#### Google Sheets — bez OAuth (przez schowek albo Apps Script)

Natywnej integracji z Google Sheets **nie ma i nie będzie** w tej postaci: wymagałaby uprawnienia `identity` (OAuth) albo stałego dostępu do `sheets.googleapis.com` i własnego projektu Google Cloud — wbrew zasadzie minimalnych uprawnień. Są dwie drogi, obie bez zmian uprawnień:

1. **Ręcznie, w 10 sekund — schowek TSV.** Po przebiegu kliknij **„📋 Kopiuj (TSV)”** (krok 5, partia albo „🕘 Ostatnie przebiegi”), w arkuszu zaznacz komórkę A1 i wklej (Ctrl+V). Kolumny rozdzielą się same, pierwszy wiersz to nagłówki. Działa tak samo w Excelu i LibreOffice.
2. **Automatycznie — Google Apps Script jako odbiorca webhooka.** Gotowy skrypt: [`docs/google-sheets-webhook.gs`](docs/google-sheets-webhook.gs) (`doGet`/`doPost`, dopisuje wiersze jednym `setValues`, nowe kolumny dokłada na końcu nagłówka, ignoruje testowy ping, blokada `LockService`).
   1. Arkusz Google → *Rozszerzenia → Apps Script* → wklej plik i zmień `SECRET` na długi, losowy ciąg.
   2. *Wdróż → Nowe wdrożenie → Aplikacja internetowa*: „Wykonuj jako: ja”, „Kto ma dostęp: każdy” → skopiuj adres `https://script.google.com/macros/s/…/exec`.
   3. IonScrape → krok 5 → 🪝 Webhook: adres `…/exec?key=TWÓJ_SECRET` (Apps Script nie widzi własnych nagłówków żądania, dlatego sekret w parametrze), „Zapisz”, zgoda Chrome na `script.google.com`, „📡 Wyślij testowy ping”, potem „📤 Wyślij” albo tryb automatyczny po przebiegach w tle.
   - **Uwaga:** Apps Script odpowiada na `POST` przekierowaniem 302, a IonScrape celowo nie podąża za przekierowaniami (`redirect: 'manual'`) — w historii wysyłka będzie oznaczona jako „przekierowanie”, choć wiersze są już w arkuszu. Przekierowanie nie jest ponawiane, więc nie powstają duplikaty. Adres z `?key=` jest zapisany lokalnie w przepisie (jak nagłówek webhooka — bez szyfrowania) i nie trafia do eksportu przepisów.

### Zrzuty i druk

Karta „📸 Zrzuty ekranu i druk / PDF” oraz menu pod prawym przyciskiem → IonScrape. Bez uprawnienia `debugger`: kadry z `chrome.tabs.captureVisibleTab` sklejane na `<canvas>` w panelu, zapis PNG przez `chrome.downloads`.

- **Zrzut całej przewijanej strony** — najpierw doładowanie treści (także infinite scroll, z limitami), potem kadry; elementy `fixed`/`sticky` ukrywane na czas zrzutu; uwzględnia `devicePixelRatio` i powiększenie; bardzo długie strony dzielone na kilka plików (`tytul-01.png`…).
- **Zrzut przewijanego elementu lub ramki** — wskazany w panelu albo kliknięty prawym; przewijany jest sam kontener, kadry przycinane do jego prostokąta (metoda pikselowa działa także dla ramek z innych domen).
- **„Drukuj całą stronę”** — doładowanie treści, rozwinięcie przewijanych kontenerów, ukrycie fixed/sticky i systemowe okno druku Chrome („Zapisz jako PDF”); potem strona wraca do oryginału.
- **„Drukuj element/ramkę”** — tymczasowy styl `@media print`; ramka drukowana przez `print()` w jej wnętrzu (ramka z innej domeny wymaga zgody na jej domenę).
- `captureVisibleTab` wymaga Twojego gestu (kliknięcie ikony lub pozycji menu = grant `activeTab`); przewijanie, ukrywanie belek i druk wymagają content scriptu, więc działają tylko na zatwierdzonych domenach.

### Automatyzacja

Karta „🤖 Automatyzacja (klikanie bez kodu)”:

- **Kroki**: kliknij (CSS/XPath + tekst-etykieta jako rezerwa, „poczekaj na załadowanie”), wpisz tekst (wartość lub szablon `{wartosc}`, `{data}`, `{wiersz}`), wybierz z listy, zaznacz/odznacz, klawisz (biała lista), przewiń, najedź, czekaj (czas, element, tekst, zmiana adresu), przejdź do adresu, zbierz dane, **pętla** (N razy / dopóki element istnieje), **warunek** (wtedy / w przeciwnym razie), komentarz; każdy krok: opis, limit czasu, „opcjonalny”, ponowienia, wł./wył.
- **Nagrywanie** („⏺ Nagrywaj”): wtyczka tylko obserwuje i zapisuje kroki ze stabilnymi selektorami (id, `data-testid`/`data-test`/`data-qa`, `name`, `aria-label`, potem selektor silnika — zweryfikowany jako unikalny; także shadow DOM i ramki); nagrywanie przeżywa przejście na inną stronę.
- **Edytor**: dodawanie ręczne lub „ze wskazania”, ↑/↓, duplikowanie, kroki zagnieżdżone, 🔍 podświetlenie selektora, ▶ „Wykonaj ten krok”, ⏭ „Wykonaj do tego kroku”.
- **Baner „Stop” na stronie** (v0.1.46): podczas odtwarzania karta z automatyzacją pokazuje u góry pigułkę „IonScrape · przepis · Krok 3/12” z przyciskiem **„Zatrzymaj”** (to samo polecenie co „Zatrzymaj” w panelu), a podczas nagrywania — „Nagrywanie… (N kroków)” z **„Zakończ nagrywanie”** (kroki trafiają do przepisu przy następnym kontakcie z panelem). Baner wraca po przeładowaniu strony w trakcie sekwencji, znika po zakończeniu/błędzie/anulowaniu, ucieka spod kursora na dół ekranu, ma `role=status` i działa z klawiatury (Tab, Enter/Spacja). Żyje w zamkniętym shadow DOM — skrypty strony nie dostaną referencji do przycisku, a kliknięcia syntetyczne są ignorowane.
- **Odtwarzanie** w tle: postęp, log (ok / pominięty / błąd z powodem), pauza/wznowienie/przerwanie, tryb **krok po kroku**, reakcja na błąd: zatrzymaj / pomiń / ponów. Tryby: **przed zbieraniem danych** (baner, filtr, „pokaż więcej”, wyszukiwanie — potem zwykły przepis z paginacją i podstronami) albo **tylko automatyzacja**; **lista wartości** (wklejona lub z pliku) z kolumną `__wejscie`. Działa z harmonogramem i w partiach URL-i.
- **Zasady bezpieczeństwa**:
  1. **Bez haseł i danych płatniczych** — pola wrażliwe (`type=password`, `autocomplete` `cc-*`/`current-password`/`new-password`/`one-time-code`, nazwy z `pass`, `card`, `cvv`, `pesel`, `iban`, `otp`…) nagrywane są z **pustą wartością** i znacznikiem 🔒; odtwarzanie się na nich **zatrzymuje** („Wprowadź dane ręcznie i kliknij Wznów”), a content script odmawia wpisania nawet wtedy, gdy przepis twierdzi inaczej. Z harmonogramu/partii taki krok kończy przebieg błędem.
  2. **Bez obchodzenia CAPTCHA, 2FA i zabezpieczeń** — strażnik strony przed każdym krokiem; stały odstęp (min. 200 ms, bez losowego jittera), bez symulacji ruchu myszy i zmiany user-agenta.
  3. **Limity**: maks. 200 kroków, zagnieżdżenie ≤ 3, pętla ≤ 500 iteracji, przebieg ≤ 30 min (domyślnie 10), maks. 300 kliknięć (domyślnie), twardy limit 5000 akcji, brak rekurencji. **Pierwsze uruchomienie** nowej, zmienionej lub zaimportowanej sekwencji wymaga potwierdzenia z podglądem — service worker odmawia uruchomienia niepotwierdzonej automatyzacji.
  4. **Import nie włącza automatyzacji** (biała lista typów i klawiszy, limity, ochrona przed `__proto__`); eksport nie zawiera stanu potwierdzenia ani wartości pól wrażliwych.
  5. **Tylko dane, tylko zatwierdzone domeny** — selektory i teksty nigdy nie są wykonywane jako kod; „przejdź do” tylko `http`/`https`, a na domenę bez zgody zatrzymuje przebieg bez nawigacji. Wartości z listy wejściowej są przycinane (500 znaków, bez znaków sterujących) i kodowane w adresach.
  6. **Odpowiadasz za skutki** — wtyczka nie rozpozna, że kliknięcie oznacza zakup czy usunięcie danych. Zaczynaj od trybu „krok po kroku”, nie automatyzuj płatności ani operacji nieodwracalnych.

### Warstwa nad stroną

Karta „🧩 Warstwa nad stroną” i sekcja w Ustawieniach — lokalnie, **bez AI**:

- **Adnotacje** (notatki, tagi ze słownikiem kolorów, ocena 1–5, kolor) dla **domeny**, **strony** (adres bez `utm_*`, `fbclid`, `gclid`, fragmentu, opcjonalnie bez „www.”), **encji** (po adresie linku albo wartości pola klucza przepisu) i awaryjnie **elementu** (selektor + kotwica tekstowa).
- **Znaczniki na stronie**: plakietki przy pasujących linkach/elementach i plakietka domeny/strony, w **zamkniętym shadow DOM** (skrypty strony ich nie odczytają), treść jako tekst; strony dynamiczne (MutationObserver z limitem), ramki ze zgodą, otwarty shadow DOM; włączane per domena i globalnie.
- **Klawiatura w nakładce** (v0.1.46): Tab przechodzi po plakietce domeny i znacznikach w kolejności dokumentu (widoczny pierścień fokusu), Enter/Spacja otwiera podgląd (dialog nie-modalny z ×), Esc zamyka i zwraca fokus na znacznik; czytnik ekranu dostaje opis tagów, oceny i notatki. Klawisze są obsługiwane tylko, gdy fokus jest w nakładce — strona nie traci swoich skrótów. Edycja notatki — w panelu (nakładka tylko czyta).
- **Reguły ukrywania na żywo** per domena lub ścieżka (`*`): po selektorze (wskazanym lub wpisanym, opcja „wszystkie podobne”), po tekście/regexie (z ochroną ReDoS), po tagu adnotacji; tryby ukryj / przyciemnij / zwiń z „👁 pokaż”, „🔎 Sprawdź”, licznik. Ukrywanie dotyczy **tylko widoku** (chyba że w przepisie zaznaczysz „pomijaj elementy ukryte regułą przy zbieraniu”); wyłączenie reguły w pełni przywraca stronę; selektor, który mógłby „wyjść” z reguły CSS, nie trafia do arkusza.
- **Kolumny adnotacji w eksporcie** („Tagi”, „Notatka”, „Ocena”; domyślnie wyłączone) dopasowane po linku, kluczu albo domenie.
- **🏷 Klasyfikacja regułami** (krok 5): warunki zawiera / równa się / regex / porównania / między / puste / ze słownika, łączenie I/LUB, „pierwsza pasująca” albo „wszystkie”; kolumna „Klasa”, kolory i filtr w podglądzie, opcjonalnie tag do adnotacji encji. Kolumna powstaje przy eksporcie (także w webhooku) — diff i deduplikacja jej nie widzą.
- **Ustawienia → Warstwa nad stroną**: lista z filtrem, edycja, słownik tagów (z kaskadą), eksport JSON (`ionscrape-annotations`) / CSV / XLSX, import „scal” lub „zastąp” z walidacją i limitami.
- **Prywatność warstwy**: adnotacje i reguły leżą pod osobnymi kluczami `chrome.storage.local` z budżetem (maks. 5000 adnotacji i 1,5 MB, 1000 reguł) i **nigdy nie opuszczają przeglądarki** — nie trafiają do webhooka, skryptów, pliku przepisów, historii ani linii bazowej diff (kolumny adnotacji są tylko w pliku, który sam eksportujesz). Nakładka działa tylko na domenach ze zgodą (bez `content_scripts`), content script tylko czyta. Import nie nadaje zgód.

### Markdown

- **Karta „📝 Strona lub element jako Markdown”**: wskazany element (Turndown) albo cała strona jako artykuł (Readability → Turndown); adresy absolutne, bez `script`/`style`. Opcja „Usuń popupy i elementy poboczne” (domyślnie włączona) czyści **kopię** strony z banerów cookies, modali, newsletterów, czatów, reklam, przypiętych belek (w trybie strony także `nav`/`aside`/`footer`). Wynik: plik `.md` albo schowek. Konwersja działa w panelu, bez serwera, na zatwierdzonych domenach.
- **„🌐 Otwórz w r.jina.ai”** — otwiera aktywną stronę w Jina Reader w nowej karcie (wyjątek prywatności, tylko po kliknięciu).

## 🌐 Język interfejsu (9 języków)

- Interfejs jest w pełni zlokalizowany przez `chrome.i18n` (`_locales/pl`, `en`, `fr`, `es`, `de`, `it`, `ja`, `tr`, `pt_BR`, `pt_PT`; `default_locale`: `en`). Język wybiera Chrome według języka przeglądarki — zmieniasz go w ustawieniach języka Chrome.
- Ręcznego przełącznika w Ustawieniach świadomie **nie ma**: `chrome.i18n` nie pozwala nadpisać języka, a własny mechanizm musiałby działać spójnie w panelu, Ustawieniach, service workerze, content scriptach i menu kontekstowym (pomysł zapisany w ROADMAP).
- Napisy zapisane w chwili przebiegu (statusy w historii, komunikaty w kolumnie `__bledy`) zostają w języku, w którym powstały.

**Dla deweloperów:**

- Źródło prawdy: `_locales/*/messages.json`. Mapa fallback (dla jsdom i świata MAIN strony) w `shared/strings.js` jest generowana: `node scripts/i18n-build.js` (`--check` tylko sprawdza).
- Nowe napisy: `node scripts/i18n-merge.js fragment.json` — fragment to obiekt `{ "klucz": { "pl": "Zapisano $1 z $2", "en": "Saved $1 of $2", "ph": ["count", "total"], "ex": ["3", "10"], "d": "opis dla tłumacza" } }` (`pl` i `en` wymagane, z tym samym zbiorem `$n`; `ph`/`ex`/`d` opcjonalne; zmiana istniejącego `pl` wymaga `"replace": true`). Skrypt sam regeneruje `shared/strings.js`. Języki inne niż PL i EN trzeba dopisać ręcznie w ich `messages.json` — test wymaga tych samych kluczy co w EN.
- Inwentaryzacja: `node scripts/i18n-scan.js [--all]` wypisuje polskie literały w kodzie produkcyjnym spoza listy wyjątków `scripts/i18n-allowlist.json` (klucze budowane dynamicznie: `scripts/i18n-dynamic-keys.json`).
- `tests/i18n.test.js` pilnuje spójności wszystkich języków (te same klucze i placeholdery, zsynchronizowany fallback, używane klucze istnieją) i regresji — nowy polski literał w kodzie wywala test.

## 🚀 Instalacja

**Jako rozszerzenie niepakowane:**

1. Otwórz `chrome://extensions` (Chrome lub inna przeglądarka Chromium, min. **116** — `minimum_chrome_version` w manifeście; panel otwierany kliknięciem ikony używa `chrome.sidePanel.open`).
2. Włącz **Tryb dewelopera**.
3. Kliknij **„Załaduj rozpakowane”** i wskaż katalog `IonScrape/` (z `manifest.json`).

**Paczka ZIP** (np. do Chrome Web Store): `./scripts/build-zip.sh` → `dist/ionscrape-v<wersja>.zip`. Do paczki trafiają wyłącznie `manifest.json`, `_locales`, `background`, `content`, `icons`, `lib`, `options`, `popup`, `shared`, `assets` — bez testów, skryptów, `node_modules` i dokumentacji.

## 📖 Jak używać

Panel ma u góry **cztery zakładki** (tryby pracy) i przełącznik **Widok: Prosty / Pełny** w nagłówku:

| Zakładka | Do czego |
|---|---|
| **📋 Lista** | zbieranie powtarzalnych elementów krok po kroku: lista → pola → paginacja → podstrony → uruchom i eksportuj (+ wiele URL-i naraz) |
| **⚡ Szybkie** | e-maile, telefony, linki, obrazy i tabele jednym kliknięciem — bez konfiguracji |
| **📄 Strona** | cała strona lub element jako Markdown, zrzut ekranu, druk/PDF |
| **🧰 Narzędzia** | dane strukturalne i podsłuch JSON, automatyzacja kliknięć, warstwa adnotacji (tylko w widoku pełnym) |

**Widok prosty** (domyślny dla nowych użytkowników) chowa narzędzia zaawansowane — zakładkę Narzędzia, webhook, klasyfikację, progi walidacji przebiegu, pola obliczane i „ze struktury”, harmonogram, pobieranie obrazów i eksport jako skrypt, a od v0.1.47 także zaawansowaną część **wiersza pola**: zostają nazwa, „co pobrać”, podgląd wartości i ✕ (≤ 4 kontrolki), a selektor CSS/XPath, weryfikacja, selektor względny, podgląd HTML, czyszczenie, typ i walidacja pola są w widoku pełnym. Niczego nie wyłącza: przepis działa tak samo, a gdy wczytany przepis używa ukrytej funkcji (w tym typów pól, walidacji, selektora względnego, czyszczenia, XPath), panel to mówi i proponuje „Pokaż widok pełny”. Kto ma już zapisane przepisy, startuje w widoku pełnym; przełącznik **Prosty / Pełny** jest zawsze w nagłówku panelu.

1. Wejdź na stronę i kliknij ikonę IonScrape (🧩 → IonScrape; warto ją przypiąć) — otworzy się **panel boczny**. Po przełączeniu karty przy otwartym panelu możesz zobaczyć prośbę „Kliknij ikonę IonScrape…”: Chrome nie pokazuje wtyczce adresu karty, dopóki nie klikniesz ikony (albo domena nie ma zgody). Po kliknięciu panel odświeża się sam. Kto nie chce klikać za każdym razem, może w tym banerze albo w Ustawieniach włączyć opcjonalny tryb **„Zezwól na wszystkie strony…”** (v0.1.48): po krótkim potwierdzeniu i oknie Chrome panel widzi adres każdej karty i od razu proponuje włączenie domeny; cofasz go w **Ustawieniach → Zatwierdzone domeny → „Dostęp do wszystkich stron”** (zgody per domena zostają).
2. **Przy pierwszym uruchomieniu** panel pokazuje krótkie zasady prywatności (lokalnie, zgoda per domena, wyjątki r.jina.ai i webhook) — **„Rozumiem i akceptuję”** (tylko raz).
3. Jeśli domena nie ma zgody, kliknij **„Zezwól na tej domenie”** — Chrome pokaże natywne okno zgody. Do tego czasu zakładki pokazują, dlaczego są puste.
4. **📋 Lista → „Zacznij tutaj”**: główny przycisk **„🔎 Wykryj listy automatycznie”** (najedź na kandydata, by zobaczyć go na stronie; kliknij, by wybrać) albo „🖱️ Wskaż listę na stronie”. Na stronie pojawia się pasek z instrukcją („kliknij jeden element listy · Esc anuluje”), a ramka podpisuje wskazywany element (np. `li.product`).
5. **2. Pola do zebrania** — zaraz po wyborze listy pojawiają się **„💡 Proponowane kolumny”**: zaznacz, popraw nazwy, „➕ Dodaj zaznaczone”. Brakujące wartości dodasz „➕ Dodaj pole”; nazwa (= kolumna), co pobrać (tekst, link…) i podgląd wartości z pierwszej pozycji, a w widoku pełnym także podgląd HTML, czyszczenie, typ i walidacja.
6. **3. Paginacja** i **4. Dane z podstron** są opcjonalne — nagłówek każdego kroku pokazuje jego stan („✓ 24 elementy”, „✓ 3 pola”, „wyłączone”), a każdą kartę można zwinąć (panel zapamiętuje zwinięcie).
7. **5. Uruchomienie i eksport** — „▶️ Uruchom zbieranie”; zadanie działa w tle (panel można zamknąć). Gdy krok 5 jest poza ekranem, na dole panelu pojawia się **pasek akcji** (Uruchom / Zatrzymaj / CSV / Pokaż wyniki). Podgląd wyników pokazuje do 200 wierszy (z informacją „Pokazano 200 · łącznie N”) — eksport CSV/JSON/JSONL/XLSX/MD i „📋 Kopiuj (TSV)” zawierają wszystko. Zapis przepisu jest dostępny już przed przebiegiem (w widoku pełnym także ⏱ harmonogram i porównanie z poprzednim przebiegiem, webhook, klasyfikacja, obrazy). Akcja, której nie da się wykonać (Uruchom bez listy lub pól, Zapisz bez nazwy, Wczytaj/Uruchom w tle/Usuń bez wybranego przepisu), mówi dlaczego — komunikat przy statusie, powiadomienie i fokus na tym, co trzeba poprawić.
8. **Wiele URL-i naraz** — „📋 Uruchom na liście URL-i”, wklej adresy lub wczytaj plik, „Sprawdź listę”, „▶️ Start partii” (jedno okno zgody na nowe domeny).
9. „🆕 Zacznij od nowa” czyści konfigurację tej karty (przepisy zostają) — przez kilka sekund możesz to **cofnąć** z powiadomienia na dole. Tak samo „🗑 Usuń przepis” w pasku przepisów.

**Walidacja pól** (v0.1.46): wartość spoza limitu (np. „Maks. stron” 500, odstęp 70 000 ms, harmonogram co 2 min, regex z zagnieżdżonym kwantyfikatorem) jest od razu opisana pod polem („⚠ Poza zakresem: dozwolone 1–300.”), a przyciski, które z niej korzystają (Uruchom, Zapisz przepis, Start partii, Zapisz w Ustawieniach…), są zablokowane z powodem obok. Limity pochodzą z tych samych reguł, które normalizują przepis — zapisywane wartości się nie zmieniają; puste pole liczbowe w panelu oznacza wartość domyślną.

**Klawiatura:** Tab/Shift+Tab po kontrolkach (widoczny fokus), ←/→/Home/End między zakładkami, Enter/Spacja zwija i rozwija karty, Esc anuluje wskazywanie na stronie. **Pełna karta** (⤢ w nagłówku) ma ten sam układ w szerszym oknie. **Tryb ciemny** włącza się sam według ustawień systemu (`prefers-color-scheme`), animacje znikają przy `prefers-reduced-motion`.

Po przełączeniu karty przeglądarki panel przełącza się na nową stronę (wraz z ostatnio używaną zakładką tej karty), a postęp na poprzedniej wraca po powrocie. Stan interfejsu (widok, zwinięte karty, ostatnia zakładka per karta) leży w `chrome.storage.local` pod osobnym kluczem `ionscrape_ui_v1` — nie w przepisie. **Ustawienia** (⚙ w nagłówku panelu albo prawy klik na ikonę → Opcje; linki głębokie z panelu: `options.html#history-card`, `#tasks-card`, `#alerts-card`) mają spis sekcji u góry: zatwierdzone domeny, zadania w tle, zapisane przepisy (harmonogram, import/eksport), webhooki, warstwa nad stroną, alerty danych, historia przebiegów, migawki diagnostyczne, czyszczenie danych. Usunięcie pojedynczej pozycji — przepisu, przebiegu w historii, migawki, adnotacji, reguły ukrywania, tagu (z kaskadą), konfiguracji webhooka, odrzucenie alertu — dzieje się od razu, a powiadomienie na dole daje ok. **8 s na „Cofnij”** (wraca dokładnie ten sam rekord, z tym samym id i na tę samą pozycję). **Wyjątki:** wartość nagłówka webhooka nie wraca nigdy (jest kasowana celowo — powiadomienie o tym mówi; wpisz ją ponownie w panelu); usunięcie domeny z listy zgód zostaje **dwuetapowe** (ponowna zgoda wymaga okna Chrome); operacje zbiorcze — cała historia, wszystkie migawki, „Wyczyść wszystkie dane” — mają potwierdzenie i są opisane wprost jako **nieodwracalne**.

## 🗂 Struktura katalogów

```
IonScrape/
  manifest.json                  # MV3: uprawnienia, panel boczny, default_locale pl
  _locales/pl|en/messages.json   # napisy interfejsu (źródło prawdy dla chrome.i18n)
  background/
    background.js                # service worker: panel boczny, proaktywny wstrzyk, sync uprawnień, routing poleceń
    taskRunner.js                # zadania w tle: paginacja, podstrony, checkpointy, retry, partie URL-i
    scheduler.js                 # harmonogram przepisów (chrome.alarms), „uruchom ponownie”
    captureMenu.js               # menu kontekstowe „Zrzut / Drukuj”
    runValidation.js             # walidacja przebiegów w tle: strażnik, alerty, stan, migawki
    endpointRunner.js            # przepis „endpoint JSON” w tle
    webhookRunner.js             # automatyczna wysyłka na webhook (tylko sprawdza zgodę)
    automationRunner.js          # automatyzacja kliknięć: faza przed zbieraniem, checkpoint po kroku
  content/                       # wstrzykiwane dynamicznie (tylko domeny ze zgodą)
    content.js                   # odbiornik poleceń i koordynacja w karcie
    contentStyles.css            # style podświetleń i overlay
    selectorEngine.js            # generowanie i walidacja selektorów CSS/XPath
    overlay.js                   # wskazywanie elementów
    listDetector.js              # wykrywanie list
    extractor.js                 # ekstrakcja wartości z listy i podstron
    paginator.js                 # paginacja i infinite scroll
    pageCleaner.js               # czyszczenie kopii strony z popupów (Markdown)
    htmlSnapshot.js              # migawka HTML z absolutnymi URL-ami
    quickExtract.js              # szybkie ekstraktory i tryb tabeli
    pageGuard.js                 # strażnik strony (logowanie/CAPTCHA/blokada/błąd)
    structuredData.js            # JSON-LD, microdata, RDFa, meta, JSON w <script>
    netCapture.js                # odbiornik podsłuchu JSON + żądania endpointu
    screenshot.js                # przewijanie, doładowanie, ukrywanie fixed/sticky do zrzutu
    print.js                     # druk / PDF strony i elementu
    automation.js                # wykonanie kroków automatyzacji, nagrywanie
    runBanner.js                 # baner „Stop” na stronie (automatyzacja/nagrywanie, v0.1.46)
    pageLayer.js                 # warstwa nad stroną: znaczniki, reguły ukrywania
  popup/                         # panel boczny (i tryb pełnej karty)
    popup.html  popup.css  popup.js   # szablon, style, bootstrap i zdarzenia
    modules/
      core.js                    # stan panelu, komunikacja z kartą i workerem
      uxShell.js                 # zakładki, zwijane karty, widok prosty/pełny, pasek akcji, toasty z „Cofnij” (v0.1.45)
      inlineValidation.js        # walidacja inline pól panelu → limity z shared/* (v0.1.46)
      recipes.js                 # pasek przepisów, zapis/wczytanie (także przed przebiegiem), harmonogram
      recentRuns.js              # „Ostatnie przebiegi” i linki do Ustawień (v0.1.47)
      listStep.js  fieldsStep.js  paginationStep.js  detailStep.js  runStep.js   # kroki 1–5
      batchStep.js               # 6. Wiele URL-i naraz
      quickStep.js               # szybkie wyciąganie i tabele
      fieldTypesUI.js            # typy pól i pola obliczane
      validationUI.js            # reguły walidacji i podgląd błędów
      imagesStep.js              # pobieranie obrazów
      structStep.js  jsonTree.js # dane strukturalne, podsłuch, endpoint; drzewo JSON
      bridgeStep.js              # eksport jako skrypt i webhook
      automationStep.js          # edytor i odtwarzanie automatyzacji
      layerStep.js               # warstwa nad stroną, kolumny adnotacji
      classifyStep.js            # klasyfikacja regułami
      markdownStep.js            # strona/element jako Markdown
      captureStep.js             # zrzuty i druk
  options/
    options.html  options.css  options.js   # domeny, zadania, przepisy, historia
    dataAlertsView.js            # alerty danych i migawki
    webhooksView.js              # lista webhooków
    annotationsView.js           # adnotacje, tagi, reguły ukrywania, import/eksport
  shared/                        # kod współdzielony (panel, Ustawienia, worker, content)
    storage.js  messaging.js  permissions.js  layout.js  layout.css   # podstawy
    broadAccess.js               # opcjonalny tryb „wszystkie strony”: potwierdzenie, status, cofnięcie (v0.1.48)
    strings.js                   # i18n: t() + wygenerowana mapa fallback
    recipeSchema.js              # schemat przepisu (v10) i migracje
    fieldSuggest.js              # autopropozycja kolumn: role, nazwy, filtry (v0.1.47)
    recipeTransfer.js  recipeTransferView.js   # import/eksport przepisów .json
    tasks.js  history.js  diff.js  schedule.js  scheduleForm.js   # zadania, historia, diff, harmonogram
    urlPattern.js  urlList.js  frames.js       # wzorzec URL, lista URL-i, ramki
    extractors.js                # wzorce e-mail/telefon, srcset, linki, siatka tabel
    fieldTypes.js  computed.js   # typy pól, pola obliczane (bez eval)
    validation.js  dataAlerts.js  diagSnapshots.js   # walidacja, alerty + badge, migawki
    structuredData.js  netHook.js  endpointSource.js # ścieżki i sanityzacja, hook MAIN world, endpoint
    webhook.js                   # walidacja, paczki, wysyłka, sekret nagłówka
    automation.js                # model kroków, walidacja, limity, interpreter
    annotations.js  classify.js  # adnotacje i reguły ukrywania; klasyfikacja regułami
    htmlToMarkdown.js  screenshot.js  imageDownload.js   # Markdown, sklejanie zrzutu, kolejka obrazów
    codegen/                     # codegen.js, jsRuntime.js, pyRuntime.js, playwright.js, http.js, automation.js
    export/                      # csv.js, json.js, xlsx.js, markdown.js, columns.js, download.js
  lib/                           # SheetJS, Turndown (+ GFM), Readability + pliki *-LICENSE
  scripts/
    build-zip.sh                 # paczka dist/ionscrape-v<wersja>.zip
    i18n-build.js                # generuje mapę fallback w shared/strings.js
    i18n-merge.js                # dopisuje napisy z fragmentu do _locales
    i18n-scan.js                 # inwentaryzacja polskich literałów w kodzie
    i18n-allowlist.json          # dozwolone wyjątki dla skanu
    i18n-dynamic-keys.json       # klucze używane poza skanowanym kodem (wyjątki testu sierot)
  tests/                         # testy jsdom — `npm test`
    run.js  helpers.js           # runner i ładowarka prawdziwych plików wtyczki
    fakeBrowser.js               # „fałszywa przeglądarka”: karty, nawigacja, scripting, permissions, storage, alarms
    i18nMock.js                  # atrapa chrome.i18n na prawdziwych messages.json
    i18n.test.js                 # spójność lokalizacji, render PL/EN, regresja literałów, PRIVACY ↔ manifest
    wipe.test.js                 # „Wyczyść wszystkie dane wtyczki” (worker + Ustawienia)
    *.test.js                    # pozostałe zestawy (silnik, panel, worker, eksport, funkcje)
  icons/  assets/
  PRIVACY.md  PRIVACY.en.md      # polityka prywatności (PL/EN)
  README.md  README.en.md        # dokumentacja (PL / skrót EN)
  ROADMAP.md                     # historia wersji i plany
```

## 🧪 Testy

```bash
npm install   # jednorazowo (jsdom i Playwright — wyłącznie do testów, nie trafiają do ZIP-a)
npm test      # testy jsdom
npx playwright install chromium   # jednorazowo, dla testu E2E
npm run test:e2e                  # dymny test E2E: wtyczka w prawdziwym Chromium
```

**E2E** (v0.1.47, `e2e/smoke.spec.js`): Chromium z Playwrighta (markowy Chrome od 137 ignoruje `--load-extension`) z wtyczką skopiowaną do katalogu tymczasowego; okna zgody Chrome nie da się kliknąć z automatyzacji, więc **kopia** manifestu dostaje `host_permissions` wyłącznie dla `http://127.0.0.1/*` (manifest w repo bez zmian). Panel jest otwierany w trybie pełnej karty `popup/popup.html?tabId=N`. Scenariusz: lokalna strona z listą produktów → „Wykryj listy” → kandydat → „Dodaj zaznaczone” → „Uruchom” → CSV — w ≤ 5 kliknięciach i < 60 s, z ≥ 3 nazwanymi kolumnami. Drugi scenariusz (v0.1.48): karta z hostem bez zgody (`localhost`) → prawdziwy Chrome nie podaje `tab.url` → baner „Kliknij ikonę IonScrape…” z „Dlaczego?”, bez mylącego zdania, a „Zezwól na wszystkie strony…” tylko otwiera potwierdzenie (okna zgody Chrome automatyzacja nie kliknie — prośbę i jej skutki sprawdzają testy jsdom). **CI** (`.github/workflows/ci.yml`): `npm test`, `i18n-build --check`, E2E i budowa ZIP-a ze sprawdzeniem, że paczka nie zawiera testów, `node_modules`, `.github` ani Playwrighta.

Testy jsdom (3313 asercji w v0.1.48) ładują **prawdziwe pliki wtyczki** do jsdom — tą samą metodą, którą `chrome.scripting.executeScript` wstrzykuje je na stronę — więc sprawdzają kod produkcyjny, a nie kopię. Obejmują silnik selekcji, ekstrakcji i paginacji (także błędy z praktyki: kruche selektory, urwana paginacja, duplikaty, względne URL-e), service worker end-to-end na „fałszywej przeglądarce” (zadania, partie, harmonogram, zgody), wszystkie funkcje z listy powyżej, smoke test panelu i Ustawień, podstawy dostępności i nawigacji (zakładki, nazwy kontrolek, regiony na żywo, liczba mnoga), eksport, generowane skrypty (`node --check`, `python3 -m py_compile` — pomijany bez `python3`), uprawnienia (manifest bez nowych uprawnień, README i PRIVACY je opisują) oraz lokalizację. Nie wymagają przeglądarki ani sieci.

## ⚠️ Znane ograniczenia

Rzeczy, których testy w jsdom nie potwierdzą (zachowanie na prawdziwych stronach i w prawdziwym Chrome), zebrane są w [ROADMAP.md](ROADMAP.md) → „Weryfikacja ręczna w Chrome”.

**Przeglądarka i dostęp**
- Wymagany Chrome 116+ (`minimum_chrome_version`; `chrome.sidePanel.open` po kliknięciu ikony i z menu kontekstowego).
- Zgody dotyczą dokładnego hosta i protokołu (`https://sklep.pl` i `https://www.sklep.pl` to dwie domeny); okno zgody jest „wszystko albo nic”.
- **Dostęp do adresu karty (v0.1.48):** bez trybu „wszystkie strony” panel po przełączeniu karty nie zna jej adresu (Chrome nie pozwala go poznać bez uprawnienia, a `chrome.permissions.request` wymaga gestu) — stąd baner „Kliknij ikonę IonScrape”. Tryb „wszystkie strony” jest opcjonalny i domyślnie wyłączony; przy włączonym Chrome technicznie pozwala wtyczce na dostęp do wszystkich stron, a ograniczenie do domen włączonych jawnie (brak proaktywnego wstrzyku, ramki tylko z zatwierdzonych domen, harmonogram i zadania w tle tylko na nich) wynika z kodu wtyczki. Domeny włączone tylko w tym trybie (bez własnej zgody Chrome) po jego cofnięciu wracają na listę jako „cofnięte” i wymagają ponownej zgody. Webhooki sprawdzają samą zgodę Chrome na origin (adres zawsze wpisujesz i zatwierdzasz sam).
- Pozycja menu „Zrzut tego elementu/ramki” zna kliknięty element tylko, gdy content script był już na stronie — tuż po pierwszym zatwierdzeniu domeny kliknij prawym jeszcze raz.
- Brak ręcznego przełącznika języka (decyduje język Chrome); napisy zapisane w historii i w `__bledy` zostają w języku, w którym powstały.

**Strona: ramki, Shadow DOM, dynamiczne listy**
- Tylko **otwarte** shadow rooty; **XPath nie przechodzi przez shadow DOM** (tam działa tylko CSS); podświetlenie listy nie odświeża się samo przy zmianach wewnątrz shadow root.
- Ramka z innej domeny wymaga osobnej zgody; ramka w przepisie jest odnajdywana po adresie i nazwie (zmiana adresu = wybierz ponownie); lista i jej pola muszą leżeć w tej samej ramce.
- Listy wirtualizowane (renderujące tylko widoczne elementy) mogą wymagać dostrojenia deduplikacji; w automatyzacji — kroku „przewiń” + „czekaj na element”.

**Zadania w tle, harmonogram, historia**
- W trybach bez przeładowania (AJAX „Pokaż więcej”, infinite scroll) stanu strony nie da się odtworzyć po uśpieniu workera — zbieranie kontynuuje od bieżącego DOM; zamknięta karta kończy zadanie z zachowaniem danych. Tryby z nawigacją wznawiają się dokładnie.
- Harmonogram działa tylko przy otwartej przeglądarce (przegapiony termin nadrabiany raz), co najmniej co 5 minut, w nowej karcie w tle. Infinite scroll w karcie w tle może doładować mniej treści.
- Historia mieści się w budżecie `chrome.storage.local` (ok. 10 MB, bez `unlimitedStorage`); większe przebiegi zapisują się jako przycięta kopia — pełne dane eksportuj od razu z panelu. Duże partie URL-i mogą nie zmieścić się w budżecie — podziel listę.
- Diff porównuje z ostatnim pełnym, udanym przebiegiem; bez klucza wiersza zmiana wartości wygląda jak „usunięty + nowy”. Zmiana typu pola, opcji typu lub pola obliczanego unieważnia linię bazową. Pola zmienne (data, numer wiersza, URL strony) są pomijane w porównaniu.

**Wiele URL-i**
- Selektory muszą pasować do struktury strony wzorcowej; adres bez elementów kończy się „ok” z 0 wierszy.
- Paginacja „wzorzec URL” i przepis „endpoint JSON” nie działają z listą URL-i.
- Adres bez `http(s)://` jest odrzucany (schemat nie jest dopisywany); w wklejonej liście kolumny rozdziela tab, średnik lub spacja; plik maks. 2 MB.
- Maks. 4 adresy naraz; partia zajmuje jedno miejsce w limicie 2 równoległych zadań. Bez klucza wiersza identyczne wiersze z różnych adresów są w diffie jednym wierszem.

**Szybkie ekstraktory i tabele**
- E-maile i telefony z tekstu to heurystyka: rzadkie poprawne zapisy mogą odpaść (numer bez separatorów i bez „tel.”, IDN), a nietypowe liczby przejść jako telefon — pomaga kolumna „Kontekst”. Numery bez prefiksu są traktowane jako polskie.
- Linki: subdomena liczy się jako zewnętrzna. Obrazy: rozmiar niezaładowanych obrazów z atrybutów; tła CSS dla maks. 20 tys. elementów; `image-set()`, pseudo-elementy i SVG `<image>` nie są zbierane.
- Tabele `display: table` tylko na `div`/`section`/`ul`/`ol`/`dl`/`article`/`main`; ARIA tylko z `role="row"`; limit 10 000 wierszy i 100 tabel. Eksport kilku tabel do CSV/JSON może wywołać pytanie Chrome o „pobieranie wielu plików”.
- Przepis „tabela HTML” pamięta selektor tabeli (przebudowa strony = ostrzeżenie) i nie ma w UI paginacji ani podstron; e-maile/telefony/linki/obrazy działają tylko jednorazowo.

**Typy pól i pola obliczane**
- Tryb automatyczny czyta „1.234” i „1,234” jako tysiące — przy niejednoznacznych danych wybierz format PL lub EN; z tekstu brana jest pierwsza liczba.
- Daty liczbowe domyślnie dzień.miesiąc.rok; nazwy miesięcy tylko PL/EN; XLSX nie zna stref czasowych.
- Pola obliczane liczone są przed deduplikacją (pola z podstron są wtedy puste — klucz z nich nie zadziała) i ponownie po podstronach; w partii numer wiersza/strony liczy się per adres.
- Brak dowolnych wyrażeń (tylko lista operacji); limity regex (200 znaków wzorca, 10 000 znaków tekstu) ograniczają, ale nie eliminują ryzyka wolnego wyrażenia. „Tekst po etykiecie” bierze pierwsze dopasowanie.

**Walidacja i alerty**
- Strażnik strony to heurystyka DOM (kod HTTP nie jest dostępny); możliwe fałszywe trafienia; teksty rozpoznawane po polsku i angielsku. Gdy lista coś znalazła, strona nie jest odrzucana (najwyżej „podejrzane”). Po CAPTCHA/blokadzie wtyczka nie ponawia sama — rozwiąż sytuację w zwykłej karcie i uruchom ponownie.
- Reguła „zmiana względem poprzedniego przebiegu” wymaga klucza wiersza i pamięta maks. 2000 wartości na pole. Badge pokazuje alerty ze wszystkich przepisów (maks. 200 na liście); powiadomień systemowych nie ma.
- Migawka obejmuje tylko dokument główny i nie usuwa danych osobowych widocznych w treści ani tokenów w linkach; maks. 10 migawek na przebieg.

**Dane strukturalne, podsłuch, endpoint**
- Dane strukturalne mogą różnić się od widocznej treści; microdata bez `itemref`, RDFa tylko „lite”; stany zapisane jako kod JS (`window.__INITIAL_STATE__ = …`) nie są czytane. Limity: 4 MB na skrypt, 300 bloków, głębokość 40.
- Podsłuch widzi tylko `fetch`/`XHR` wywołane po wstrzyknięciu (tryb „od początku” — tylko ramka główna); nie widzi zasobów statycznych, WebSocket, SSE, `sendBeacon` ani żądań z workerów strony. Hook żyje do „Zatrzymaj” lub przeładowania; strona może go zablokować albo podać sobie fałszywe dane (token chroni tylko wtyczkę).
- Endpoint: tylko `GET`, ten sam origin, bez własnych nagłówków (API wymagające `Authorization` ustawianego skryptem nie zadziała), bez podstron. Adres-szablon może zawierać tokeny — sprawdź przed eksportem przepisu.

**Eksport jako skrypt i webhook**
- Skrypt to **szkielet** (patrz „Nie odwzorowane”); regexy w Pythonie działają przez `re` (drobne różnice składni); klik „Następna” w Playwright czeka na `domcontentloaded` — przy długim doładowaniu dodaj `waitForSelector`. fetch/curl działają bez sesji przeglądarki (dane uwierzytelniające przez `API_AUTH_HEADER`); tryb kursora w curl to TODO. Zastępowanie tokenów w adresach działa po nazwie parametru (heurystyka).
- Wysyłka automatyczna może zostać przerwana przez limity życia service workera MV3 (wpis „w toku”, bez powtórki). Zgoda na origin webhooka obejmuje cały host — pozwala też wstrzykiwać content script na tę domenę. Wartość nagłówka nie jest szyfrowana — używaj tokenu o minimalnych uprawnieniach. Webhook nie wysyła ponownie przebiegów z historii.

**Pobieranie obrazów i import**
- `chrome.downloads` nie ustawia `Referer` — serwery z ochroną przed hotlinkowaniem mogą zwrócić błąd lub obrazek zastępczy. Limit rozmiaru działa tylko, gdy serwer go poda. Pobieranie z harmonogramu zapisuje pliki od nowa w każdym przebiegu.
- Przepisy z pliku nie mają zgody na domenę (pierwsze uruchomienie poprosi o nią w panelu; z tła — „zablokowany”). Lista URL-i z przepisu jest importowana — sprawdź, czy adresy nie zawierają tokenów, zanim udostępnisz plik. Nadpisanie przepisu czyści jego linię bazową diff.

**Markdown, zrzuty, druk**
- Czyszczenie popupów to heurystyka (klasy, role, style) — może usunąć treść albo przepuścić nietypowy popup; `<main>`/`<article>` i wskazany element nigdy nie znikają. Gdy wynik jest niekompletny, wyłącz „Usuń popupy”. Treść shadow DOM i ramek z innych domen nie trafia do Markdown.
- Zrzut i druk działają tylko dla aktywnej, widocznej karty; grant `activeTab` wygasa po przeładowaniu. `captureVisibleTab` ma limit 2 wywołań na sekundę (zrzut długiej strony trwa ok. 0,6–1 s na ekran) — nie przewijaj i nie przełączaj karty w trakcie. Limit kadrów (80) i wysokości (30 000 px); płótno do ok. 16 384 px na bok.
- Animacje, wideo, elementy przyklejane skryptem i listy wirtualizowane mogą dać szwy lub braki. Ramkę z innej domeny bez zgody widać tylko w jej widocznej części; ramki zagnieżdżone głębiej mogą nie zostać odnalezione.
- Druk elementu przez `@media print` może wyglądać inaczej przy shadow DOM i nietypowych układach; strony z własnym arkuszem druku mogą nadpisać efekt.

**Automatyzacja**
- Zdarzenia są syntetyczne (`isTrusted=false`) — strony ignorujące takie zdarzenia (część zabezpieczeń, edytory, pola plików, schowek, `alert/confirm`) nie zareagują; canvas/WebGL/mapy nie mają elementów do kliknięcia.
- Wykrywanie zasłonięcia działa tylko w obrębie ekranu. Po przerwaniu workera w trakcie kroku klik/klawisz nie jest powtarzany; zamknięcie karty kończy przebieg.
- „Zbierz dane” w środku sekwencji i lista wartości zbierają bieżącą stronę (bez paginacji przepisu); deduplikacja nie rozróżnia wartości wejściowych. Nagrywanie nie rejestruje przewijania, najechania, przeciągania ani czekania.

**Pierwszy sukces (v0.1.47)**
- Autopropozycja kolumn to heurystyka na 5 pierwszych pozycjach listy: na nietypowym układzie może zaproponować kolumnę zbędną albo pominąć potrzebną (dodasz ją „➕ Dodaj pole”). Nazwy ról rozpoznaje z wartości (waluta, data, ocena) i z klas CSS/`itemprop` w języku angielskim. Dla list „ze struktury” (JSON-LD) i endpointów propozycji nie ma.
- Ranking kandydatów listy uwzględnia powierzchnię na ekranie tylko tam, gdzie przeglądarka ją zna; listy wewnątrz `<nav>`/`<header>`/`<footer>`/`<aside>` (i ról ARIA nawigacji) są oznaczone „menu / nawigacja” i spadają w rankingu, ale nadal są do wybrania.
- „Kopiuj (TSV)” korzysta ze schowka panelu (pozycja na liście weryfikacji ręcznej). Bardzo duże wyniki (dziesiątki tysięcy wierszy) wkleja się wolniej — wtedy lepszy jest CSV/XLSX.
- Znacznik „✓/✕” na ikonie dotyczy ostatniego zakończonego zadania (nie listy wszystkich) i nie przeżywa restartu przeglądarki tak samo jak liczba alertów — jest odtwarzany ze storage przy starcie workera.

**Baner „Stop”, klawiatura, walidacja, cofanie (v0.1.46)**
- Baner pokazuje się tylko w ramce głównej karty zadania i tylko tam, gdzie jest content script (domena ze zgodą); na stronie bez zgody (np. po przekierowaniu) banera nie ma — zatrzymasz w panelu. Strona widzi pusty element `#ionscrape-run-banner` i może go usunąć z DOM (zadanie działa dalej).
- Nakładka adnotacji nie ma globalnego skrótu klawiszowego (wymagałby nasłuchu klawiszy strony albo nowego wpisu w manifeście); znaczniki daleko poza ekranem są ukryte, więc Tab dochodzi do nich po przewinięciu. Znaczniki są za treścią strony w kolejności Tab.
- Walidacja inline nie zmienia normalizacji: wartość spoza zakresu nadal zapisuje się do szkicu przepisu jako przycięta (jak dotąd), ale akcje są zablokowane, dopóki pole nie jest poprawne. Pola w schowanych sekcjach (wyłączona paginacja, inna zakładka, zwinięta karta) nie blokują akcji.
- „Cofnij” działa tylko w otwartej karcie Ustawień (ok. 8 s); po zamknięciu karty usunięcie jest ostateczne.

**Warstwa nad stroną**
- Nakładka ładuje się po załadowaniu strony (możliwe krótkie „mignięcie” ukrywanych elementów); czyste `history.pushState` bez zmiany DOM odświeży się przy kolejnej zmianie.
- Znacznik encji „po kluczu” na stronie wymaga zapamiętanego lokalizatora z przepisu; element (selektor + kotwica) może przestać pasować po przebudowie strony.
- Strona widzi pusty host nakładki, arkusz `#ionscrape-hide-style` i atrybut `data-ionscrape-hidden` (nie odczyta jednak notatek). Obserwator robi przerwę przy ciągłych zmianach; maks. 300 znaczników i 5000 skanowanych linków na stronę.
- Klasyfikacja i adnotacje nie są odwzorowane w skryptach; klasyfikacja trafia do webhooka, adnotacje — nigdy.

## 📜 Licencja

MIT — zobacz [LICENSE](./LICENSE). Zwendorowane biblioteki mają własne licencje:
- `lib/xlsx.full.min.js` (SheetJS) — Apache-2.0, patrz `lib/XLSX-LICENSE`,
- `lib/turndown.min.js` (Turndown 7.2.5) — MIT, patrz `lib/TURNDOWN-LICENSE`,
- `lib/turndown-plugin-gfm.min.js` (turndown-plugin-gfm 1.0.2) — MIT, patrz `lib/TURNDOWN-PLUGIN-GFM-LICENSE`,
- `lib/readability.min.js` (@mozilla/readability 0.6.0) — Apache-2.0, patrz `lib/READABILITY-LICENSE`.

Pliki `*.min.js` Turndown i Readability zostały zminifikowane (terser) z oficjalnych pakietów npm; każdy zaczyna się banerem z nazwą, wersją, licencją i prawami autorskimi.

---

Zbudowane przez **Michael Slawinski** ([ion301.com](https://ion301.com/) · [LinkedIn](https://linkedin.com/in/michael301)).
Jeśli IonScrape Ci się przydał — [postaw mi kawę ☕](https://buymeacoffee.com/m.slawinski).
