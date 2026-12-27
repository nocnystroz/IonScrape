# Polityka prywatności IonScrape

**Wersja wtyczki:** 0.1.49 · **Data aktualizacji:** 27 grudnia 2026 · [English version](PRIVACY.en.md)

IonScrape to rozszerzenie Chrome do zbierania danych ze stron WWW metodą „wskaż i kliknij”. Działa **lokalnie w Twojej przeglądarce**: nie ma kont użytkowników, serwera wtyczki, telemetrii, analityki, reklam ani kodu ładowanego zdalnie. Autor wtyczki nie otrzymuje żadnych Twoich danych.

## 1. Jakie dane wtyczka przetwarza i gdzie je trzyma

Wszystko poniżej jest zapisywane wyłącznie w pamięci rozszerzenia w Twoim profilu Chrome — `chrome.storage.local` (trwale) albo `chrome.storage.session` (do zamknięcia przeglądarki) — albo tylko w pamięci otwartej karty:

| Dane | Gdzie | Uwagi |
|---|---|---|
| Przepisy (lista, pola, paginacja, podstrony, harmonogram, automatyzacja, walidacja, klasyfikacja) | `storage.local` | Konfiguracja, bez wyników. |
| Wyniki przebiegów i historia (wiersze, statusy, alerty danych, linia bazowa do porównań) | `storage.local` | Retencja ustawiana w Ustawieniach (domyślnie 50 przebiegów, 30 dni, 2000 wierszy na przebieg). |
| Zadania w tle i ich punkty kontrolne | `storage.local` | Usuwane po zakończeniu/retencji. |
| Lista zatwierdzonych domen | `storage.local` + uprawnienia Chrome | Patrz punkt 3. |
| Adnotacje, tagi, oceny, reguły ukrywania („Warstwa nad stroną”) | `storage.local` | Nigdy nie trafiają do webhooka, skryptów ani pliku przepisów. |
| Migawki diagnostyczne HTML | `storage.local` | **Domyślnie wyłączone.** Okrojona kopia strony (bez skryptów, stylów, wartości pól formularzy i haseł) — **może zawierać dane osobowe widoczne w treści strony**. |
| Konfiguracja webhooka i opcjonalny własny nagłówek (np. `Authorization`) | `storage.local` | Wartość nagłówka jest przechowywana **bez szyfrowania**, osobno od przepisu; nie trafia do eksportu przepisów, historii ani skryptów. |
| Szkice konfiguracji panelu, sesja nagrywania automatyzacji, akcja z menu kontekstowego | `storage.session` / `storage.local` | Dane robocze. |
| Stan prośby o ocenę (data pierwszego użycia, do 5 dni użycia, odłożenie lub wyłączenie paska) | `storage.local` | Nigdzie nie wysyłany; kliknięcie „Oceń” otwiera stronę wtyczki w Chrome Web Store. |
| Odpowiedzi JSON z „Podsłuchu ruchu JSON” | tylko pamięć karty | Opt-in, limit 20 MB, znikają po zamknięciu/przeładowaniu karty; nagłówki żądań, ciasteczka i ciała żądań nie są odczytywane. |

Wtyczka **nie zapisuje** haseł ani danych płatniczych: automatyzacja pomija wartości pól wrażliwych (hasła, karty, kody jednorazowe) — takie pole wypełniasz ręcznie.

Pliki, które sam eksportujesz (CSV, JSON, XLSX, Markdown, PNG, PDF, `.json` przepisów, wygenerowane skrypty, pobrane obrazy), zapisują się w Twoim katalogu Pobrane przez `chrome.downloads` albo trafiają do schowka — dalej odpowiadasz za nie Ty.

## 2. Kiedy dane lub adresy opuszczają przeglądarkę

Wtyczka sama nie łączy się z żadnym serwerem autora ani usługą zewnętrzną. Ruch sieciowy powstaje wyłącznie w poniższych sytuacjach — **każda uruchomiona przez Ciebie**:

1. **„🌐 Otwórz w r.jina.ai”** — po kliknięciu wtyczka otwiera kartę `https://r.jina.ai/<adres aktywnej strony>`; **adres strony** trafia do zewnętrznej usługi Jina Reader (treść strony, ciasteczka i dane wtyczki — nie). Nigdy automatycznie ani z harmonogramu.
2. **🪝 Webhook** — domyślnie wyłączony. Po skonfigurowaniu wyniki przebiegu (kolumny, wiersze, metadane: nazwa przepisu, URL, czas, liczba wierszy) są wysyłane metodą POST **wyłącznie na adres, który sam wpiszesz** (`https://`, `http://` tylko dla localhost) i zatwierdzisz w oknie zgody Chrome. Ręcznie przyciskiem albo — po osobnym, jawnym włączeniu — automatycznie po każdym udanym przebiegu w tle. Bez ciasteczek, bez podążania za przekierowaniami. Bez zgody Chrome na ten adres nic nie jest wysyłane.
3. **Strony, które sam scrapujesz.** Wtyczka otwiera i przegląda strony wskazane przez Ciebie (adres startowy przepisu, kolejne strony paginacji, podstrony, lista URL-i, krok automatyzacji „przejdź do”), a przepis „endpoint JSON” pobiera wskazany adres JSON na karcie tej samej domeny, z Twoją sesją. To zwykły ruch Twojej przeglądarki do tych witryn — tak jak przy ręcznym przeglądaniu; nie jest to komunikacja z serwerem wtyczki. Dotyczy wyłącznie domen, na które dałeś/aś zgodę.
4. **Pobieranie obrazów z wyników** — na Twoje żądanie (albo po włączeniu opcji automatycznej w przepisie) Chrome pobiera pliki spod adresów obrazów znalezionych w wynikach; serwery tych obrazów (mogą to być inne domeny niż scrapowana, np. CDN) widzą zwykłe żądanie pobrania z Twojej przeglądarki.
5. **Linki w stopce** (autor, „Postaw kawę”, LinkedIn) — zwykłe linki otwierane tylko po kliknięciu; link do strony autora zawiera parametry `utm_source=ionscrape`. Link „Zgłoś błąd” otwiera formularz zgłoszenia na GitHubie z wpisaną wersją wtyczki i przeglądarki (bez adresu przeglądanej strony); wysyłasz je sam(a). „Napisz do autora” otwiera formularz kontaktowy na ion301.com.

Biblioteki SheetJS (XLSX), Turndown i Readability są dołączone do wtyczki (`lib/`) — nic nie jest ładowane z CDN. Polityka CSP rozszerzenia (`script-src 'self'`) blokuje kod zdalny; wtyczka nie używa `eval` ani `new Function`.

## 3. Uprawnienia i ich uzasadnienie

| Uprawnienie | Do czego służy |
|---|---|
| `storage` | Zapis przepisów, wyników, historii, ustawień, adnotacji i zgód lokalnie (punkt 1). |
| `activeTab` | Jednorazowy dostęp do bieżącej karty po kliknięciu ikony lub pozycji menu kontekstowego — potrzebny do zrzutu ekranu (`captureVisibleTab`) i do odczytu adresu karty, zanim jej domena dostanie zgodę (wtyczka nie ma uprawnienia `tabs`). |
| `scripting` | Wstrzykiwanie skryptów wtyczki na strony z zatwierdzonych domen (wskazywanie elementów, zbieranie danych, paginacja, nakładka, opt-in podsłuch JSON). |
| `downloads` | Zapis eksportów, zrzutów, migawek, przepisów i pobieranych obrazów do katalogu Pobrane. |
| `sidePanel` | Interfejs wtyczki w panelu bocznym Chrome. |
| `alarms` | Harmonogram przebiegów i wznawianie zadań w tle po uśpieniu service workera — nie daje dostępu do stron. |
| `contextMenus` | Pozycje „Zrzut…” i „Drukuj…” w menu pod prawym przyciskiem myszy (tylko na stronach http/https). |
| `optional_host_permissions`: `http://*/*`, `https://*/*` | **Opcjonalne** — wtyczka nie ma stałego dostępu do żadnej strony. O dostęp do konkretnej domeny (albo adresu webhooka) prosi natywnym oknem Chrome dopiero, gdy chcesz jej użyć. Od v0.1.48 możesz też **raz** zezwolić na oba wzorce naraz — opcjonalny tryb „Zezwól na wszystkie strony” (punkt 4), **domyślnie wyłączony**. |

Wtyczka nie używa m.in. `tabs`, `webRequest`, `debugger`, `webNavigation`, `notifications`, `unlimitedStorage`, stałych `host_permissions` ani `content_scripts` w manifeście.

## 4. Zgoda per domena i jak ją cofnąć

- Żadna strona nie jest dostępna domyślnie. Wtyczkę włączasz jawnie dla każdej domeny osobno: przed pierwszym użyciem domeny Chrome pokazuje okno zgody; bez niej wtyczka niczego na stronę nie wstrzykuje. Zadania w tle i harmonogram sprawdzają zgodę przed każdym krokiem i **nigdy nie proszą o nią z tła**.
- **Opcjonalny tryb „Zezwól na wszystkie strony” (od v0.1.48, domyślnie wyłączony, cofalny).** Bez niego Chrome pokazuje wtyczce adres karty dopiero po kliknięciu ikony IonScrape albo na zatwierdzonej domenie, więc po przełączeniu karty panel prosi o kliknięcie ikony. Jeśli wolisz, możesz w banerze panelu albo w **Ustawieniach → Zatwierdzone domeny → „Dostęp do wszystkich stron”** jednym kliknięciem (po krótkim potwierdzeniu i w natywnym oknie Chrome) zezwolić na `http://*/*` i `https://*/*`. Co to daje: panel widzi adres każdej karty i od razu proponuje włączenie wtyczki na danej domenie. Co się **nie** zmienia: wszystko zostaje lokalnie, bez telemetrii; nic nie jest wstrzykiwane na stronach, dopóki nie włączysz wtyczki na danej domenie przyciskiem w panelu (w tym trybie bez okna Chrome — zapisujemy to jako jawne zatwierdzenie domeny na liście); proaktywne wstrzykiwanie po przeładowaniu strony, harmonogram i zadania w tle działają wyłącznie na domenach włączonych jawnie, a ramki z innych domen nie dostają skryptów; z tła wtyczka nadal o nic nie prosi. Tryb cofasz w tym samym miejscu („Cofnij dostęp do wszystkich stron”) albo w `chrome://extensions` — cofnięcie usuwa tylko szerokie wzorce, zgody per domena zostają; domeny włączone wyłącznie w tym trybie wracają na listę jako „cofnięte”. Uwaga: przy włączonym trybie Chrome technicznie pozwala wtyczce na dostęp do wszystkich stron — powyższe ograniczenia wynikają z kodu wtyczki (otwartego, z testami), nie z mechanizmu Chrome.
- Zgodę cofasz w **Ustawieniach → Zatwierdzone domeny** (przycisk „Usuń dostęp” przy domenie), zgodę na adres webhooka w **Ustawieniach → Webhooki → „Cofnij zgodę”**, a także w ustawieniach rozszerzeń Chrome (`chrome://extensions` → IonScrape → Szczegóły → Dostęp do witryn).
- Import przepisów lub adnotacji z pliku nie nadaje żadnych zgód, wyłącza harmonogram i automatyzację oraz nie przenosi webhooka.

## 5. Jak usunąć dane

- **Ustawienia → „🧹 Wyczyść wszystkie dane wtyczki”** — po potwierdzeniu usuwa całą zawartość `chrome.storage.local` i `chrome.storage.session` wtyczki (przepisy, historię, zadania, adnotacje, migawki, webhooki i ich nagłówki, ustawienia), zatrzymuje zadania i harmonogram oraz cofa zgody na domeny.
- Częściowo: „Wyczyść historię”, usuwanie migawek, przepisów, adnotacji i webhooków w Ustawieniach.
- **Odinstalowanie wtyczki** usuwa wszystkie jej dane z przeglądarki. Pliki wyeksportowane do katalogu Pobrane usuwasz sam(a).

## 6. Twoja odpowiedzialność

Zbierasz dane ze stron na własną odpowiedzialność: przestrzegaj regulaminów serwisów, pliku `robots.txt` i ograniczeń częstotliwości zapytań. Jeśli wyniki zawierają dane osobowe, to Ty decydujesz o celu i sposobie ich przetwarzania (np. w świetle RODO/GDPR). Wtyczka wykrywa CAPTCHA i blokady, ale ich nie obchodzi. Ta polityka nie jest poradą prawną.

## 7. Zmiany polityki i kontakt

Zmiany tej polityki są publikowane w tym pliku w repozytorium wtyczki (z nową datą i wersją); istotne zmiany zasad przetwarzania danych są opisywane także w README i w historii wersji. W razie publikacji w Chrome Web Store ta sama treść jest podawana jako polityka prywatności wtyczki.

Autor: **Michael Slawinski** — [ion301.com](https://ion301.com), [LinkedIn](https://linkedin.com/in/michael301).
