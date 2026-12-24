#!/usr/bin/env bash
# Run unit tests and the GTK smoke test with a private Xvfb, private D-Bus
# buses and temporary HOME/XDG directories (PARITY_PLAN.md N17).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# No network for any test: rerun inside a new network namespace (as the same
# user, so file permissions still apply) where the system allows it.
if [[ -z "${WIDGETRY_NETNS:-}" ]] && command -v unshare >/dev/null 2>&1 &&
        unshare --net --map-current-user true 2>/dev/null; then
    WIDGETRY_NETNS=1 exec unshare --net --map-current-user "$0" "$@"
fi
if [[ -n "${WIDGETRY_NETNS:-}" ]]; then
    echo "NETWORK_NAMESPACE_OK (no network access)"
else
    echo "note: no network namespace available; relying on WIDGETRY_WEATHER_OFFLINE and WIDGETRY_NO_HOST_ACCESS" >&2
fi
# shellcheck source=tests/private-env.sh
source "$ROOT/tests/private-env.sh"
WORK="$(mktemp -d -t widgetry-headless.XXXXXX)"

cleanup() {
    stop_private_xvfb
    stop_private_buses
    rm -rf "$WORK"
}
trap cleanup EXIT INT TERM

# Private environment first, buses second (they inherit it), then check.
private_env "$WORK"
start_private_buses "$WORK"
"$ROOT/tests/isolation_check.sh" "$WORK"

start_private_xvfb "$WORK"

export GSETTINGS_BACKEND=memory
export GTK_A11Y=none
export NO_AT_BRIDGE=1
export PYTHONDONTWRITEBYTECODE=1
# private_env sets WIDGETRY_WEATHER_OFFLINE and WIDGETRY_NO_HOST_ACCESS: no
# network, ping, package tools or host system bus.

cd "$ROOT"
python3 -m pytest
python3 tests/gtk_smoke.py
# The extension's preferences in GNOME Shell's real prefs host code; it sets
# up its own private environment (a skip, exit 77, fails here too).
tests/prefs/host-env.sh
