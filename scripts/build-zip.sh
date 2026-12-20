#!/usr/bin/env bash
# Pakuje aktualną wersję wtyczki IonScrape do pliku ZIP gotowego do wgrania
# do Chrome Web Store / załadowania jako rozszerzenie.
#
# Do paczki trafiają WYŁĄCZNIE pliki potrzebne do działania rozszerzenia
# (patrz tablica FILES poniżej) — bez .git, node_modules, testów, skryptów
# (scripts/), materiałów roboczych (temp/, .playwright-mcp/), plików
# developerskich (package*.json) i dokumentacji (README, ROADMAP, PRIVACY —
# polityka prywatności w Chrome Web Store podawana jest jako adres URL, nie
# plik w paczce). Licencje bibliotek wendorowanych są w lib/*-LICENSE.
#
# Użycie:
#   ./scripts/build-zip.sh
#
# Wynik:
#   dist/ionscrape-v<wersja-z-manifest.json>.zip

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DIST_DIR="$ROOT_DIR/dist"
STAGE_DIR="$(mktemp -d)"
trap 'rm -rf "$STAGE_DIR"' EXIT

cd "$ROOT_DIR"

if [ ! -f manifest.json ]; then
  echo "Błąd: nie znaleziono manifest.json w $ROOT_DIR" >&2
  exit 1
fi

VERSION="$(grep -m1 '"version"' manifest.json | sed -E 's/.*"version"\s*:\s*"([^"]+)".*/\1/')"
if [ -z "$VERSION" ]; then
  echo "Błąd: nie udało się odczytać wersji z manifest.json" >&2
  exit 1
fi

# Pliki i katalogi wchodzące w skład wtyczki (to, co faktycznie ładuje Chrome).
FILES=(
  manifest.json
  _locales
  background
  content
  icons
  lib
  options
  popup
  shared
  assets
)

for item in "${FILES[@]}"; do
  if [ ! -e "$item" ]; then
    echo "Błąd: brak spodziewanego pliku/katalogu: $item" >&2
    exit 1
  fi
  cp -R "$item" "$STAGE_DIR/"
done

mkdir -p "$DIST_DIR"
find "$STAGE_DIR" \( -name "*.DS_Store" -o -name "Thumbs.db" -o -name "*.log" -o -name ".merge.lock" \) -print0 | xargs -0 -r rm -f
# W _locales/ zostają wyłącznie katalogi języków z messages.json.
find "$STAGE_DIR/_locales" -mindepth 1 -maxdepth 1 ! -type d -print0 | xargs -0 -r rm -f
for dir in "$STAGE_DIR/_locales"/*/; do
  if [ ! -f "$dir/messages.json" ]; then
    echo "Błąd: brak messages.json w $dir" >&2
    exit 1
  fi
done

ZIP_NAME="ionscrape-v${VERSION}.zip"
ZIP_PATH="$DIST_DIR/$ZIP_NAME"
rm -f "$ZIP_PATH"

(
  cd "$STAGE_DIR"
  zip -r -X -q "$ZIP_PATH" .
)

echo "Gotowe: $ZIP_PATH"
unzip -l "$ZIP_PATH" | tail -n +1
