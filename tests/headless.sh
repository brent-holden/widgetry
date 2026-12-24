#!/usr/bin/env bash
# Run unit tests and the GTK smoke test with a private Xvfb, private D-Bus
# buses and temporary HOME/XDG directories (PARITY_PLAN.md N17).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=tests/private-env.sh
source "$ROOT/tests/private-env.sh"
WORK="$(mktemp -d -t widgetry-headless.XXXXXX)"
XVFB_PID=""

cleanup() {
    if [[ -n "$XVFB_PID" ]]; then
        kill "$XVFB_PID" 2>/dev/null || true
        wait "$XVFB_PID" 2>/dev/null || true
    fi
    stop_private_buses
    rm -rf "$WORK"
}
trap cleanup EXIT INT TERM

# Private environment first, buses second (they inherit it), then check.
private_env "$WORK"
start_private_buses "$WORK"
"$ROOT/tests/isolation_check.sh" "$WORK"

display_num=90
while [[ -e "/tmp/.X11-unix/X$display_num" || -e "/tmp/.X$display_num-lock" ]]; do
    display_num=$((display_num + 1))
done
/usr/bin/Xvfb ":$display_num" -screen 0 1280x900x24 -nolisten tcp -noreset \
    >"$WORK/xvfb.log" 2>&1 &
XVFB_PID=$!
export DISPLAY=":$display_num"
ready=0
for _ in $(seq 1 200); do
    if [[ -S "/tmp/.X11-unix/X$display_num" ]]; then
        ready=1
        break
    fi
    sleep 0.05
done
if [[ "$ready" != 1 ]]; then
    echo "private Xvfb did not start" >&2
    cat "$WORK/xvfb.log" >&2
    exit 1
fi

export GSETTINGS_BACKEND=memory
export GTK_A11Y=none
export GDK_BACKEND=x11
export NO_AT_BRIDGE=1
export PYTHONDONTWRITEBYTECODE=1
# private_env sets WIDGETRY_WEATHER_OFFLINE and WIDGETRY_NO_HOST_ACCESS: no
# network, ping, package tools or host system bus.

cd "$ROOT"
python3 -m pytest
python3 tests/gtk_smoke.py
