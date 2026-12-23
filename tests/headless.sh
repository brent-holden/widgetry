#!/usr/bin/env bash
# Run unit tests and the GTK smoke test with a private Xvfb and D-Bus session.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d -t widgetry-headless.XXXXXX)"
XVFB_PID=""

cleanup() {
    if [[ -n "$XVFB_PID" ]]; then
        kill "$XVFB_PID" 2>/dev/null || true
        wait "$XVFB_PID" 2>/dev/null || true
    fi
    rm -rf "$WORK"
}
trap cleanup EXIT INT TERM

unset WAYLAND_DISPLAY DBUS_SESSION_BUS_ADDRESS DBUS_SYSTEM_BUS_ADDRESS
unset AT_SPI_BUS_ADDRESS XAUTHORITY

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

mkdir -p "$WORK/home" "$WORK/cache" "$WORK/config" "$WORK/data" \
    "$WORK/state" "$WORK/runtime"
chmod 700 "$WORK/runtime"
export HOME="$WORK/home"
export XDG_CACHE_HOME="$WORK/cache"
export XDG_CONFIG_HOME="$WORK/config"
export XDG_DATA_HOME="$WORK/data"
export XDG_STATE_HOME="$WORK/state"
export XDG_RUNTIME_DIR="$WORK/runtime"
export GSETTINGS_BACKEND=memory
export GTK_A11Y=none
export GDK_BACKEND=x11
export NO_AT_BRIDGE=1
export PYTHONDONTWRITEBYTECODE=1
# Tests must never reach the network; weather uses fakes and seeded caches.
export WIDGETRY_WEATHER_OFFLINE=1
# ...and must not ping, run package tools, or query the host's system bus.
export WIDGETRY_NO_HOST_ACCESS=1

cd "$ROOT"
dbus-run-session -- bash -euo pipefail -c '
    python3 -m pytest
    python3 tests/gtk_smoke.py
'