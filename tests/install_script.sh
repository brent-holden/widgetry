#!/usr/bin/env bash
# The one-command installer must install the release zip into a private,
# per-user extension directory and remove it again. It never touches the
# caller's real session: HOME, every XDG directory and D-Bus are redirected.
#
#   tests/install_script.sh        exit 0 pass/skip, 1 failure
#
# Skips when gnome-extensions or unzip is missing.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
UUID='widgetry@brent-holden.github.io'

skip() {
    echo "SKIP: $*"
    exit 0
}
command -v gnome-extensions >/dev/null 2>&1 || skip "gnome-extensions is not installed"
command -v unzip >/dev/null 2>&1 || skip "unzip is not installed"

WORK="$(mktemp -d -t widgetry-install-test.XXXXXX)"
trap 'rm -rf -- "$WORK"' EXIT
mkdir -p "$WORK/home" "$WORK/data" "$WORK/config" "$WORK/cache" \
    "$WORK/state" "$WORK/runtime"
chmod 700 "$WORK/runtime"
export HOME="$WORK/home" XDG_DATA_HOME="$WORK/data" XDG_CONFIG_HOME="$WORK/config"
export XDG_CACHE_HOME="$WORK/cache" XDG_STATE_HOME="$WORK/state"
export XDG_RUNTIME_DIR="$WORK/runtime"
export GSETTINGS_BACKEND=memory DBUS_SESSION_BUS_ADDRESS=disabled:

WIDGETRY_ZIP_DIR="$WORK" "$ROOT/scripts/make-zip.sh" > "$WORK/make-zip.out"
zip="$WORK/$UUID.shell-extension.zip"
[[ -f "$zip" ]] || { echo "install_script: zip was not built" >&2; exit 1; }

WIDGETRY_ZIP_URL="file://$zip" "$ROOT/install.sh" > "$WORK/install.out" 2>&1 || {
    cat "$WORK/install.out" >&2
    exit 1
}
target="$XDG_DATA_HOME/gnome-shell/extensions/$UUID"
[[ -f "$target/metadata.json" ]] || {
    echo "install_script: metadata.json was not installed" >&2
    cat "$WORK/install.out" >&2
    exit 1
}
version=$(sed -n 's/.*"version-name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' \
    "$ROOT/gnome-extension/metadata.json")
grep -q "\"version-name\": \"$version\"" "$target/metadata.json" || {
    echo "install_script: wrong version installed" >&2
    exit 1
}
grep -q 'Log out and back in' "$WORK/install.out" || {
    echo "install_script: first-install instructions missing" >&2
    exit 1
}

"$ROOT/install.sh" --uninstall > "$WORK/uninstall.out" 2>&1
[[ ! -e "$target" ]] || {
    echo "install_script: uninstall left the extension behind" >&2
    exit 1
}
echo "INSTALL_SCRIPT_OK"