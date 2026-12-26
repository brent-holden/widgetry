#!/usr/bin/env bash
# Run unit tests and the GTK smoke test with a private Xvfb, private D-Bus
# buses and temporary HOME/XDG directories (PARITY_PLAN.md N17).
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

export GSETTINGS_BACKEND=memory
export GTK_A11Y=none
export NO_AT_BRIDGE=1
export PYTHONDONTWRITEBYTECODE=1
# private_env sets WIDGETRY_WEATHER_OFFLINE and WIDGETRY_NO_HOST_ACCESS: no
# network, ping, package tools or host system bus.

cd "$ROOT"
# The visual diff runs on its own after the suite (which includes the golden
# model tests), so its pass/fail and report are visible in the log.
python3 -m pytest --ignore=tests/test_visual_diff.py
# Python vs Shell renderer pixel diff (Item 4): 234 golden cases plus font
# cases, dark and light. Writes dist/visual-diff/ (report.json, diff images).
# The drift self-check overrides must never redirect the real gate.
unset WIDGETRY_VISUAL_DIFF_DRIFT WIDGETRY_VISUAL_DIFF_SCRIPT WIDGETRY_VISUAL_DIFF_OUT
python3 -m pytest -rs tests/test_visual_diff.py
if command -v gjs >/dev/null 2>&1; then
    python3 - "$ROOT/dist/visual-diff/report.json" <<'EOF'
import json, sys
report = json.load(open(sys.argv[1]))
assert report["failures"] == 0, report["failures"]
print(f"VISUAL_DIFF_OK {report['renders']} renders, "
      f"max mean_abs_error {report['max_mean_abs_error']}, max bad_pixels {report['max_bad_pixels']}")
EOF
fi
python3 tests/gtk_smoke.py
# The extension's preferences in GNOME Shell's real prefs host code; it sets
# up its own private environment (a skip, exit 77, fails here too).
tests/prefs/host-env.sh
