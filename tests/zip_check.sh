#!/usr/bin/env bash
# The extension zip must contain exactly the manifest and nothing else
# (ported from test_extension_zip_allow_list). No CLI, tests, schemas, caches
# or dotfiles, and only extension source suffixes.
#
#   tests/zip_check.sh        exit 0 pass/skip, 1 failure
#
# Skips when gnome-extensions or unzip is missing. Builds into a temporary
# directory with WIDGETRY_ZIP_DIR, so it never touches dist/.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
fail() {
    echo "ZIP_CHECK FAIL: $*" >&2
    exit 1
}
skip() {
    echo "SKIP: $*"
    exit 0
}

command -v gnome-extensions >/dev/null 2>&1 || skip "gnome-extensions is not installed"
command -v unzip >/dev/null 2>&1 || skip "unzip is not installed"

# Phase 3 moves the manifest from packaging/ to scripts/; accept either.
if [[ -f "$ROOT/packaging/extension-files.txt" ]]; then
    MANIFEST="$ROOT/packaging/extension-files.txt"
else
    MANIFEST="$ROOT/scripts/extension-files.txt"
fi

WORK="$(mktemp -d -t widgetry-zip.XXXXXX)" || exit 1
trap 'rm -rf -- "$WORK"' EXIT

WIDGETRY_ZIP_DIR="$WORK" "$ROOT/scripts/make-zip.sh" >"$WORK/make-zip.out" 2>"$WORK/make-zip.err" || {
    cat "$WORK/make-zip.err" >&2
    fail "scripts/make-zip.sh failed"
}
zip="$(tail -n 1 "$WORK/make-zip.out")"
[[ -f "$zip" ]] || fail "make-zip.sh did not print a zip path (got '$zip')"

mapfile -t entries < <(unzip -Z1 "$zip")
dirs=()
files=()
for entry in "${entries[@]}"; do
    if [[ "$entry" == */ ]]; then
        dirs+=("$entry")
    else
        files+=("$entry")
    fi
done

# Exactly the three extra-source directories, no more.
printf '%s\n' "${dirs[@]}" | sort > "$WORK/dirs.txt"
printf '%s\n' 'lib/' 'prefs/' 'shell/' > "$WORK/dirs.expected"
diff -u "$WORK/dirs.expected" "$WORK/dirs.txt" || fail "directory entries differ"

# Exactly the manifest's files.
manifest=()
while IFS= read -r line; do
    [[ -z "$line" || "$line" == \#* ]] && continue
    manifest+=("$line")
done < "$MANIFEST"
: > "$WORK/files.expected"
for file in "${manifest[@]}"; do
    printf '%s\n' "$file" >> "$WORK/files.expected"
done
sort -o "$WORK/files.expected" "$WORK/files.expected"
: > "$WORK/files.txt"
for file in "${files[@]}"; do
    printf '%s\n' "$file" >> "$WORK/files.txt"
done
sort -o "$WORK/files.txt" "$WORK/files.txt"
diff -u "$WORK/files.expected" "$WORK/files.txt" || fail "zip files differ from $MANIFEST"

# No CLI, tests, schemas, caches or dotfile path component.
for entry in "${entries[@]}"; do
    IFS='/' read -ra parts <<< "$entry"
    for part in "${parts[@]}"; do
        [[ -z "$part" ]] && continue
        case "$part" in
            cli|tests|schemas|__pycache__)
                fail "forbidden path component '$part' in $entry"
                ;;
        esac
        [[ "$part" == .* ]] && fail "dotfile path component '$part' in $entry"
    done
done

# Only extension source, metadata and the stylesheet.
for file in "${files[@]}"; do
    case "$file" in
        *.js|*.json|*.css) ;;
        *) fail "unexpected file type: $file" ;;
    esac
done

# The zipped metadata must be the source metadata (version and version-name).
json_version() {
    gjs -c "const GLib = imports.gi.GLib;
const [ok, bytes] = GLib.file_get_contents('$1');
if (!ok) System.exit(2);
const m = JSON.parse(new TextDecoder().decode(bytes));
print(m.version + ' ' + m['version-name']);"
}
unzip -p "$zip" metadata.json > "$WORK/zip-metadata.json" || fail "could not read metadata.json from the zip"
source_meta="$(json_version "$ROOT/gnome-extension/metadata.json")" || fail "could not read the source metadata"
zip_meta="$(json_version "$WORK/zip-metadata.json")" || fail "could not read the zipped metadata"
[[ "$source_meta" == "$zip_meta" ]] || \
    fail "metadata version mismatch: source '$source_meta', zip '$zip_meta'"

echo "ZIP_CHECK_OK $(basename "$zip") ($(wc -l < "$WORK/files.txt") files, dirs: ${dirs[*]})"
exit 0