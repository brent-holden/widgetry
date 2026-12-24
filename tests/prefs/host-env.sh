#!/usr/bin/env bash
# Runs tests/prefs/host_smoke.js: the extension's prefs.js inside GNOME
# Shell's real ExtensionPrefsDialog (from the host's gresource), in plain gjs
# under a private Xvfb, private D-Bus buses and a temporary HOME (N17).
#
#   tests/prefs/host-env.sh     exit 0 pass, 1 failure, 77 host files missing
#
# Screenshots go to dist/phase0b1/ (WIDGETRY_PREFS_OUT to override).
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
UUID="widgetry@brent-holden.github.io"
# shellcheck source=tests/private-env.sh
source "$ROOT/tests/private-env.sh"

# The host's resources differ by distribution (R6).
GRESOURCE=""
for candidate in /usr/share/gnome-shell/org.gnome.Shell.Extensions.src.gresource; do
    [[ -f "$candidate" ]] && GRESOURCE="$candidate"
done
TYPELIBS=""
for candidate in /usr/lib64/gnome-shell/girepository-1.0 /usr/lib/*/gnome-shell/girepository-1.0 \
        /usr/lib/gnome-shell/girepository-1.0; do
    [[ -f "$candidate/Shew-0.typelib" ]] && TYPELIBS="$candidate"
done
if [[ -z "$GRESOURCE" || -z "$TYPELIBS" ]]; then
    echo "SKIP: the GNOME Shell prefs host is not installed (gresource '${GRESOURCE}', Shew '${TYPELIBS}')" >&2
    exit 77
fi
for tool in gjs Xvfb dbus-daemon; do
    command -v "$tool" >/dev/null 2>&1 || { echo "SKIP: $tool is not installed" >&2; exit 77; }
done

# Without network access: rerun inside a new user and network namespace when
# the system allows it (a test can then never reach a real server).
if [[ -z "${WIDGETRY_NETNS:-}" ]] && command -v unshare >/dev/null 2>&1 &&
        unshare --net --map-current-user true 2>/dev/null; then
    WIDGETRY_NETNS=1 exec unshare --net --map-current-user "$0" "$@"
fi
if [[ -z "${WIDGETRY_NETNS:-}" ]]; then
    echo "note: no network namespace available; relying on WIDGETRY_WEATHER_OFFLINE" >&2
else
    echo "NETWORK_NAMESPACE_OK (no network access)"
fi

WORK="$(mktemp -d -t widgetry-prefs.XXXXXX)"
cleanup() {
    stop_private_xvfb
    stop_private_buses
    rm -rf "$WORK"
}
trap cleanup EXIT INT TERM

private_env "$WORK"
start_private_buses "$WORK" || exit 1
"$ROOT/tests/isolation_check.sh" "$WORK" || exit 1
start_private_xvfb "$WORK" || exit 1

# The extension as installed: exactly the manifest's files.
EXTENSION="$XDG_DATA_HOME/gnome-shell/extensions/$UUID"
while read -r file; do
    [[ -z "$file" || "$file" == \#* ]] && continue
    install -Dm 0644 "$ROOT/gnome-extension/$file" "$EXTENSION/$file"
done < "$ROOT/packaging/extension-files.txt"

mkdir -p "$XDG_CONFIG_HOME/glib-2.0/settings"
export GSETTINGS_BACKEND=keyfile GTK_A11Y=none NO_AT_BRIDGE=1 ADW_DISABLE_PORTAL=1
export GI_TYPELIB_PATH="$TYPELIBS${GI_TYPELIB_PATH:+:$GI_TYPELIB_PATH}"
export WIDGETRY_TEST=1 WIDGETRY_PREFS_TEST_PROVIDER=sleep
export WIDGETRY_PREFS_GRESOURCE="$GRESOURCE" WIDGETRY_PREFS_EXTENSION="$EXTENSION" WIDGETRY_PREFS_WORK="$WORK"
export WIDGETRY_PREFS_OUT="${WIDGETRY_PREFS_OUT:-$ROOT/dist/phase0b1}"
mkdir -p "$WIDGETRY_PREFS_OUT"

cd "$ROOT"
gjs -m "$ROOT/tests/prefs/host_smoke.js"
