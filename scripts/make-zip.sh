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
# Pack a staged copy of exactly packaging/extension-files.txt: --extra-source
# copies whole directories, so packing gnome-extension/ itself could ship
# stray files. pack adds metadata.json, extension.js, prefs.js and
# stylesheet.css itself; every subdirectory in the list is an extra source.
stage="$(mktemp -d)"
trap 'rm -rf -- "$stage"' EXIT
extra=()
while read -r file; do
    [[ -z "$file" || "$file" == \#* ]] && continue
    install -Dm 0644 "$root/gnome-extension/$file" "$stage/$file"
    if [[ "$file" == */* ]]; then
        directory="${file%%/*}"
        [[ " ${extra[*]} " == *" --extra-source=$directory "* ]] || extra+=("--extra-source=$directory")
    fi
done < "$root/packaging/extension-files.txt"
gnome-extensions pack "$stage" "${extra[@]}" --out-dir="$out" --force
echo "$out/widgetry@brent-holden.github.io.shell-extension.zip"
