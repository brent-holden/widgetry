#!/usr/bin/env bash
# Build the extension zip (the extensions.gnome.org upload format) in dist/.
#   scripts/make-zip.sh        needs: gnome-extensions (ships with gnome-shell)
# Prints the path of the zip.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
out="${WIDGETRY_ZIP_DIR:-$root/dist}"
if ! command -v gnome-extensions >/dev/null 2>&1; then
    echo "gnome-extensions is required (it ships with gnome-shell)" >&2
    exit 1
fi
mkdir -p "$out"
# pack adds metadata.json, extension.js and stylesheet.css itself.
gnome-extensions pack "$root/gnome-extension" --extra-source=lib --extra-source=shell \
    --out-dir="$out" --force
echo "$out/widgetry@brent-holden.github.io.shell-extension.zip"
