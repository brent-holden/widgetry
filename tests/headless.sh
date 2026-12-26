#!/usr/bin/env bash
# Run the extension's tests with a private Xvfb, private D-Bus buses and
# temporary HOME/XDG directories (PARITY_PLAN.md N17).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# No network for any test: rerun inside a new network namespace (as the same
# user, so file permissions still apply) where the system allows it. The
# helper raises loopback for the hermetic weather tests, then drops the
# capabilities again before the suite starts.
if [[ -z "${WIDGETRY_NETNS:-}" ]] && command -v unshare >/dev/null 2>&1 &&
        command -v capsh >/dev/null 2>&1 && command -v ip >/dev/null 2>&1 &&
        unshare --net --map-current-user --keep-caps true 2>/dev/null; then
    WIDGETRY_NETNS=1 exec unshare --net --map-current-user --keep-caps \
        "$ROOT/tests/netns-run.sh" "$0" "$@"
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

export GSETTINGS_BACKEND=memory GTK_A11Y=none NO_AT_BRIDGE=1
# private_env sets WIDGETRY_WEATHER_OFFLINE and WIDGETRY_NO_HOST_ACCESS: no
# network, ping, package tools or host system bus.

cd "$ROOT"
"$ROOT/tests/tooling_selftest.sh"
out="$WORK/runner.txt"
TZ=America/New_York LC_ALL=C.UTF-8 gjs -m tests/js/runner.js | tee "$out"
# A discovery problem that silently runs only some files must fail.
passed="$(sed -n 's/^# \([0-9]*\) passed, 0 failed$/\1/p' "$out")"
[[ -n "$passed" && "$passed" -ge 250 ]] || { echo "runner: too few tests ($passed)" >&2; exit 1; }
for smoke in "render_smoke.js:RENDER_SMOKE_OK 12 widgets" "cards_smoke.js:CARDS_SMOKE_OK 11 widgets"; do
    script="${smoke%%:*}" marker="${smoke#*:}" png="$WORK/${script%.js}.png"
    TZ=America/New_York LC_ALL=C.UTF-8 gjs -m "tests/$script" "$png" | grep -qF "$marker"
    [[ "$(stat -c %s "$png")" -gt 10000 ]]
done
gjs -m tests/extension_smoke.js | grep -q EXTENSION_STATS_OK
"$ROOT/tests/zip_check.sh"
"$ROOT/tests/install_script.sh"
tests/prefs/host-env.sh