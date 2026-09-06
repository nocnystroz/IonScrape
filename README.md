# IonScrape

Wizualna, w **100% lokalna** wtyczka Chrome (Manifest V3) do scrapowania danych ze stron WWW metodą point-and-click — bez kont, bez płatności, bez chmury.

## 🔒 Prywatność i bezpieczeństwo

- **Zero komunikacji z jakimkolwiek serwerem.** Cała logika, dane i eksporty działają wyłącznie lokalnie w Twojej przeglądarce.
- **Żadna domena nie ma domyślnego dostępu.** Wtyczka nie deklaruje w manifeście stałego dostępu do stron (`content_scripts`/`host_permissions`) — każdy dostęp musisz jawnie zaakceptować przez natywne okno zgody Chrome (`chrome.permissions.request`), zanim jakikolwiek skrypt zostanie wstrzyknięty na daną stronę.
- **Pełna kontrola nad zgodami.** Zatwierdzone domeny widzisz i zarządzasz nimi w Ustawieniach wtyczki (Whitelist Manager) — możesz w każdej chwili cofnąć dostęp do dowolnej domeny.
- **Dane żyją tylko lokalnie.** Zebrane rekordy, zapisane przepisy (recipes) i whitelist domen trzymane są w `chrome.storage.local`/`chrome.storage.session` — nigdzie nie są wysyłane.

## ✨ Funkcje

- Wizualny wybór elementów na stronie (overlay z podświetleniem pod kursorem).
- Wykrywanie list i relacji rodzic-dziecko (kontener + pola potomne).
- Ekstrakcja tekstu, `href`, `src`, `innerHTML` lub dowolnego atrybutu `data-*` — adresy URL zwracane są zawsze w postaci **absolutnej**, nawet gdy strona używa linków względnych.
- Generator selektorów **CSS i XPath** — pole można przełączyć na XPath, gdy struktura strony jest niestabilna.
- **Automatyczna paginacja**: klikanie przycisku „Następna” / „Pokaż więcej” lub tryb **infinite scroll**, z limitami bezpieczeństwa, konfigurowalnymi odstępami czasowymi i deduplikacją wierszy (domyślnie włączoną).
- **Zadokowany panel boczny** (Side Panel API) — nie znika, gdy klikniesz na stronie, więc można spokojnie wskazywać elementy; podąża za aktywną kartą, a szkice zapisywane są per karta.
- **Zapisywane przepisy (recipes)** per domena — wczytujesz raz skonfigurowany zestaw selektorów bez ponownej selekcji.
- Eksport lokalny do **CSV, JSON i XLSX** (biblioteka SheetJS zwendorowana w `/lib`, bez CDN).
- Layout z możliwością powiększenia do pełnej karty przeglądarki (przycisk ⤢) i stopką z kontaktem autora.
- **Weryfikacja selektora pola** na kolejnym elemencie listy — automatyczne uogólnienie selektora, gdy pierwszy element listy strukturalnie odstaje od reszty.
- **Automatyczne wykrywanie list** na stronie („🔎 Wykryj automatycznie”) — bez ręcznego klikania w kontener; najechanie na kandydata podświetla go na żywo na stronie, więc widzisz co wybierasz jeszcze przed kliknięciem.
- **Delikatne podświetlenie wybranej listy** na stronie przez cały czas pracy (można wyłączyć) — od razu widać, co dokładnie zostanie zebrane.
- **Suwak powiększenia strony** (25–200%) w panelu — przydatny, gdy lista nie mieści się na ekranie.
- **Czyszczenie/transformacja wartości pola**: przycinanie białych znaków, usuwanie tagów HTML, find&replace (też jako wyrażenie regularne) — w całości lokalnie, bez AI. Dostępne zarówno dla zwykłych pól, jak i dla pól z podstron.
- **Dane z podstron** (opcjonalnie): dla każdego elementu listy — ze WSZYSTKICH stron paginacji, nie tylko pierwszej — wtyczka może wejść w jego link i dociągnąć dodatkowe pola z podstrony (np. pełny opis, specyfikację). Krok ma wbudowaną instrukcję krok po kroku (ⓘ Jak to działa?) i otwiera kartę podglądu bez przełączania kontekstu panelu.
- **Szybki recheck zapisanego przepisu** — przy wczytaniu przepisu wtyczka od razu sprawdza, czy nadal znajduje tyle samo elementów co przy zapisie, i ostrzega, jeśli strona się zmieniła.

## 🚀 Instalacja (jako rozszerzenie niepakowane)

1. Otwórz `chrome://extensions` w przeglądarce Chrome (lub innej opartej na Chromium).
2. Włącz **Tryb dewelopera** (przełącznik w prawym górnym rogu).
3. Kliknij **„Załaduj rozpakowane”** i wskaż katalog `IonScrape/` (ten, w którym znajduje się `manifest.json`).
4. Ikona IonScrape pojawi się na pasku narzędzi przeglądarki.

## 📖 Jak używać

1. Wejdź na stronę, z której chcesz zebrać dane, i kliknij ikonę IonScrape — otworzy się **panel boczny zadokowany w przeglądarce** (nie znika przy kliknięciu na stronie). Panel podąża za aktywną kartą; przyciskiem ⤢ możesz otworzyć narzędzie w pełnej karcie, gdy potrzebujesz więcej miejsca.
2. **Przy pierwszym uruchomieniu** panel pokaże krótkie zasady prywatności (zero sieci, zgoda per domena, dane tylko lokalnie) — to nie jest regulamin usługi (wtyczka nie ma kont ani usługi), tylko jasne przedstawienie, jak wtyczka działa. Kliknij **„Rozumiem i akceptuję”**, żeby przejść dalej; ten krok pojawia się tylko raz.
3. Jeśli domena nie jest jeszcze zatwierdzona, kliknij **„Zezwól”** — Chrome pokaże natywne okno zgody.
4. Kliknij **„Wskaż listę na stronie”**, przełącz się na kartę ze stroną i zaznacz jeden z powtarzalnych elementów (np. kartę produktu, wiersz tabeli).
5. Kliknij **„Dodaj pole”** dla każdej wartości, którą chcesz wyciągnąć (nazwa, cena, link, obrazek…) — nazwij pole i wybierz atrybut do ekstrakcji. Selektor każdego pola możesz też poprawić ręcznie (np. gdy strona jest dynamiczna) i zweryfikować na kolejnym elemencie listy.
6. (Opcjonalnie) Włącz automatyczną paginację — wskaż przycisk „Następna” lub wybierz tryb infinite scroll, ustaw limit stron i odstępy czasowe.
7. Kliknij **„Rozpocznij scrapowanie”** — podgląd wyników pojawi się na żywo. Zadanie działa niezależnie od panelu, więc możesz go zamknąć bez przerywania paginacji. Jeśli masz włączone „Dane z podstron”, przyciski eksportu pojawią się dopiero PO zakończeniu dociągania podstron (nie wcześniej) — żeby nie wyeksportować danych w połowie wzbogacania.
8. Wyeksportuj dane do CSV/JSON/XLSX i/lub zapisz konfigurację jako przepis do ponownego użycia na tej domenie.
9. Chcesz zebrać coś innego? Kliknij **„🆕 Zacznij od nowa”** — czyści bieżącą konfigurację i wyniki (zapisane przepisy zostają nietknięte).

Panel pozostaje otwarty, dopóki sam go nie zamkniesz — kliknięcie na stronie go nie zamyka. Po przełączeniu karty panel przełącza się na nową stronę, a Twój dotychczasowy postęp na poprzedniej karcie zostaje zapisany i wraca po powrocie na nią.

Jeśli panel poprosi o kliknięcie ikony IonScrape, to znaczy, że wtyczka nie ma jeszcze prawa odczytać adresu tej karty — to celowe: dopóki jej o to nie poprosisz, nie widzi nawet URL-i Twoich kart. Po jednym kliknięciu ikony (i ewentualnym zatwierdzeniu domeny) działa już normalnie, także przy przełączaniu kart.

Domenami i zapisanymi przepisami zarządzasz w **Ustawieniach** wtyczki (prawy klik na ikonę → Opcje, lub `chrome://extensions` → Szczegóły → Opcje rozszerzenia).

## 🗂 Struktura katalogów

```
IonScrape/
  manifest.json
  background/background.js        # service worker: panel boczny, proaktywny wstrzyk, sync uprawnień
  content/                        # silnik selekcji, ekstrakcji i paginacji (wstrzykiwany dynamicznie)
    selectorEngine.js             #   generowanie i walidacja selektorów CSS/XPath
    overlay.js  listDetector.js   #   wskazywanie elementów, wykrywanie list
    extractor.js  paginator.js    #   ekstrakcja wartości, paginacja/infinite scroll
  popup/                          # UI panelu bocznego (i trybu pełnej karty)
    popup.js                      #   bootstrap + podpięcie zdarzeń (cienkie)
    modules/                      #   logika kroków (core, recipes, list/fields/pagination/detail/run)
  options/                        # Whitelist Manager + zarządzanie przepisami
  shared/                         # kod współdzielony (storage, permissions, layout, eksport)
  lib/xlsx.full.min.js            # zwendorowany SheetJS (eksport XLSX)
  tests/                          # testy jednostkowe (jsdom) — `npm test`
  icons/ assets/
```

## 🧪 Testy

```bash
npm install   # jednorazowo (tylko jsdom, wyłącznie do testów)
npm test
```

Testy ładują **prawdziwe pliki wtyczki** do jsdom — tą samą metodą, którą
`chrome.scripting.executeScript` wstrzykuje je na stronę — więc sprawdzają kod
produkcyjny, a nie jego kopię. Pokrywają m.in. wszystkie błędy, które
wystąpiły w praktyce (kruche selektory, urwana paginacja, duplikaty wierszy,
względne adresy URL), oraz smoke test całego UI panelu na zamockowanym API
Chrome. Same testy nie wymagają przeglądarki ani sieci.

## ⚠️ Znane ograniczenia (v1)

- Brak wsparcia dla treści wewnątrz Shadow DOM.
- Działa tylko w głównej ramce strony (bez `allFrames`, np. treści w `<iframe>` nie są obsługiwane).
- Silnie wirtualizowane listy (np. nieskończone listy renderujące tylko widoczne elementy) mogą wymagać ręcznego dostrojenia pól deduplikacji.
- **Dane z podstron** wymagają, żeby panel pozostał otwarty przez cały czas trwania tego etapu (w przeciwieństwie do podstawowej ekstrakcji/paginacji, która działa autonomicznie w tle nawet po zamknięciu panelu) — to z natury wolniejszy etap (jedna nawigacja na wiersz), więc dla dużych list może potrwać długo.
- **Panel boczny wymaga Chrome 114+** (API `chrome.sidePanel`). We wcześniejszych wersjach przeglądarki wtyczka się nie uruchomi.
- **Paginacja „klikaj Następna” zakłada, że klik aktualizuje listę w miejscu** (typowe SPA/AJAX). Jeśli przycisk „Następna” powoduje PRAWDZIWĄ nawigację (zwykły `<a href>`, pełne przeładowanie strony), zbieranie zatrzyma się na tej stronie — wtyczka to wykrywa i jasno to zgłasza („⚠️ Przerwano — paginacja spowodowała przeładowanie strony”) zamiast wisieć bez końca na „Trwa scrapowanie…”, ale nie potrafi automatycznie kontynuować przez kolejne przeładowania. Dla takich stron użyj trybu **infinite scroll**, jeśli strona go wspiera, albo zbieraj strona po stronie ręcznie.

## 📜 Licencja

MIT — zobacz [LICENSE](./LICENSE). Biblioteka `lib/xlsx.full.min.js` (SheetJS) objęta jest własną licencją Apache-2.0 — patrz `lib/XLSX-LICENSE`.

---

Zbudowane przez **Michael Slawinski** ([ion301.com](https://ion301.com/) · [LinkedIn](https://linkedin.com/in/michael301)).
Jeśli IonScrape Ci się przydał — [postaw mi kawę ☕](https://buymeacoffee.com/m.slawinski).
