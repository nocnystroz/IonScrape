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
- Ekstrakcja tekstu, `href`, `src`, `innerHTML` lub dowolnego atrybutu `data-*`.
- Generator selektorów **CSS i XPath** — pole można przełączyć na XPath, gdy struktura strony jest niestabilna.
- **Automatyczna paginacja**: klikanie przycisku „Następna” lub tryb **infinite scroll**, z limitami bezpieczeństwa i deduplikacją wierszy.
- **Trwałe okno narzędzia** (nie znika, gdy klikniesz na stronie) + **menu kontekstowe** (PPM na elemencie strony) jako skrót do wskazywania kontenera/pola/paginacji bez klikania w oknie.
- **Zapisywane przepisy (recipes)** per domena — wczytujesz raz skonfigurowany zestaw selektorów bez ponownej selekcji.
- Eksport lokalny do **CSV, JSON i XLSX** (biblioteka SheetJS zwendorowana w `/lib`, bez CDN).
- Layout z możliwością powiększenia do pełnej karty przeglądarki (przycisk ⤢) i stopką z kontaktem autora.

## 🚀 Instalacja (jako rozszerzenie niepakowane)

1. Otwórz `chrome://extensions` w przeglądarce Chrome (lub innej opartej na Chromium).
2. Włącz **Tryb dewelopera** (przełącznik w prawym górnym rogu).
3. Kliknij **„Załaduj rozpakowane”** i wskaż katalog `IonScrape/` (ten, w którym znajduje się `manifest.json`).
4. Ikona IonScrape pojawi się na pasku narzędzi przeglądarki.

## 📖 Jak używać

1. Wejdź na stronę, z której chcesz zebrać dane, i kliknij ikonę IonScrape — otworzy się **osobne okno narzędzia** (nie anchorowany popup, więc nie zniknie, gdy klikniesz na stronie).
2. Jeśli domena nie jest jeszcze zatwierdzona, kliknij **„Zezwól”** — Chrome pokaże natywne okno zgody.
3. Kliknij **„Wskaż listę na stronie”**, przełącz się na kartę ze stroną i zaznacz jeden z powtarzalnych elementów (np. kartę produktu, wiersz tabeli). Alternatywnie: kliknij PPM na elemencie i wybierz **„IonScrape → Ustaw jako kontener listy”**.
4. Kliknij **„Dodaj pole”** dla każdej wartości, którą chcesz wyciągnąć (nazwa, cena, link, obrazek…) — nazwij pole i wybierz atrybut do ekstrakcji. Alternatywnie: PPM na wartości → **„Dodaj jako pole”**.
5. (Opcjonalnie) Włącz automatyczną paginację — wskaż przycisk „Następna” (przyciskiem w oknie lub PPM → **„Ustaw jako przycisk «Następna»”**) lub wybierz tryb infinite scroll, ustaw limit stron.
6. Kliknij **„Rozpocznij scrapowanie”** — podgląd wyników pojawi się na żywo. Zadanie działa niezależnie od okna narzędzia, więc możesz je zamknąć bez przerywania paginacji.
7. Wyeksportuj dane do CSV/JSON/XLSX i/lub zapisz konfigurację jako przepis do ponownego użycia na tej domenie.

Okno narzędzia zamyka się dopiero, gdy klikniesz jego przycisk zamknięcia — kliknięcie ikony IonScrape ponownie tylko je aktywuje/przełącza na aktualną kartę.

Domenami i zapisanymi przepisami zarządzasz w **Ustawieniach** wtyczki (prawy klik na ikonę → Opcje, lub `chrome://extensions` → Szczegóły → Opcje rozszerzenia).

## 🗂 Struktura katalogów

```
IonScrape/
  manifest.json
  background/background.js        # service worker: proaktywny wstrzyk + sync uprawnień
  content/                        # silnik selekcji, ekstrakcji i paginacji (wstrzykiwany dynamicznie)
  popup/                          # UI popupu
  options/                        # Whitelist Manager + zarządzanie przepisami
  shared/                         # kod współdzielony (storage, permissions, layout, eksport)
  lib/xlsx.full.min.js            # zwendorowany SheetJS (eksport XLSX)
  icons/ assets/
```

## ⚠️ Znane ograniczenia (v1)

- Brak wsparcia dla treści wewnątrz Shadow DOM.
- Działa tylko w głównej ramce strony (bez `allFrames`, np. treści w `<iframe>` nie są obsługiwane).
- Silnie wirtualizowane listy (np. nieskończone listy renderujące tylko widoczne elementy) mogą wymagać ręcznego dostrojenia pól deduplikacji.

## 📜 Licencja

MIT — zobacz [LICENSE](./LICENSE). Biblioteka `lib/xlsx.full.min.js` (SheetJS) objęta jest własną licencją Apache-2.0 — patrz `lib/XLSX-LICENSE`.

---

Zbudowane przez **Michael Slawinski** ([ion301.com](https://ion301.com/) · [LinkedIn](https://linkedin.com/in/michael301)).
Jeśli IonScrape Ci się przydał — [postaw mi kawę ☕](https://buymeacoffee.com/m.slawinski).
