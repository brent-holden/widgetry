#!/usr/bin/env bash
# Headless GNOME Shell harness: installs Widgetry from its zip into a
# temporary HOME, starts a private `gnome-shell --headless` on private D-Bus
# buses, and lets tests/shell/helper@widgetry.test check every widget,
# reposition-without-rebuild, and disable/re-enable cleanup.
#
#   tests/shell/run.sh        exit 0 pass, 1 failure, 77 skipped (GNOME Shell
#                             exited before loading any extension)
#
# Nothing touches the real session: HOME and XDG directories are temporary,
# GSettings uses a keyfile there, the session and system buses are private
# and activate no services, and WIDGETRY_NO_HOST_ACCESS /
# WIDGETRY_WEATHER_OFFLINE keep the extension away from ping, package tools,
# UPower and the network. Set WIDGETRY_HARNESS_UNSHARE=1 to also run without
# network access (unshare -rn; may not work everywhere).
# Artefacts (screenshot, log, timing table, result) go to dist/phase0a/harness/.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
UUID="widgetry@brent-holden.github.io"
HELPER="helper@widgetry.test"
ARTEFACTS="${WIDGETRY_HARNESS_OUT:-$ROOT/dist/phase0a/harness}"
STARTUP_SECONDS="${WIDGETRY_HARNESS_STARTUP_SECONDS:-45}"
CEILING_MS=16

skip() {
    echo "SKIP: $*" >&2
    exit 77
}

for tool in gnome-shell gnome-extensions dbus-daemon python3; do
    command -v "$tool" >/dev/null 2>&1 || skip "$tool is not installed"
done

WORK="$(mktemp -d -t widgetry-shell.XXXXXX)"
SHELL_PID=""
cleanup() {
    [[ -n "$SHELL_PID" ]] && kill "$SHELL_PID" 2>/dev/null
    [[ -n "${SESSION_BUS_PID:-}" ]] && kill "$SESSION_BUS_PID" 2>/dev/null
    [[ -n "${SYSTEM_BUS_PID:-}" ]] && kill "$SYSTEM_BUS_PID" 2>/dev/null
    rm -rf "$WORK"
}
trap cleanup EXIT INT TERM

mkdir -p "$WORK"/{home,cache,config,data,state,runtime,out,zip}
chmod 700 "$WORK/runtime"
export HOME="$WORK/home" XDG_CACHE_HOME="$WORK/cache" XDG_CONFIG_HOME="$WORK/config"
export XDG_DATA_HOME="$WORK/data" XDG_STATE_HOME="$WORK/state" XDG_RUNTIME_DIR="$WORK/runtime"
unset DISPLAY WAYLAND_DISPLAY DBUS_SESSION_BUS_ADDRESS DBUS_SYSTEM_BUS_ADDRESS AT_SPI_BUS_ADDRESS XAUTHORITY

# 1. Install from the zip, so the zip itself is what gets tested.
zip="$(WIDGETRY_ZIP_DIR="$WORK/zip" "$ROOT/scripts/make-zip.sh" | tail -n 1)" || exit 1
gnome-extensions install --force "$zip" || exit 1
cp -r "$ROOT/tests/shell/$HELPER" "$XDG_DATA_HOME/gnome-shell/extensions/"

# 2. Configuration, a fresh weather cache and GSettings. The helper comes
# first: GNOME Shell re-enables extensions enabled after one it disables.
mkdir -p "$XDG_CONFIG_HOME/widgetry" "$XDG_CACHE_HOME/widgetry/weather" "$XDG_CONFIG_HOME/glib-2.0/settings"
cp "$ROOT/tests/shell/config.json" "$XDG_CONFIG_HOME/widgetry/config.json"
python3 - "$XDG_CACHE_HOME/widgetry/weather/59.910_10.750_celsius.json" <<'PY'
import json, sys, time
day = [{"date": time.strftime("%Y-%m-%d", time.localtime(time.time() + 86400 * n)),
        "code": [3, 61, 0, 71][n], "max": 4.0 - n, "min": -2.0 - n} for n in range(4)]
json.dump({"temperature": 1.5, "apparent": -2.0, "humidity": 80, "wind": 10.0, "code": 3,
           "is_day": True, "units": "celsius", "daily": day, "fetched_at": time.time()},
          open(sys.argv[1], "w"))
PY
cat > "$XDG_CONFIG_HOME/glib-2.0/settings/keyfile" <<EOF
[org/gnome/shell]
enabled-extensions=['$HELPER', '$UUID']
welcome-dialog-last-shown-version='999'

[org/gnome/desktop/interface]
enable-hot-corners=false

[org/gnome/desktop/notifications]
show-banners=false
EOF

# 3. Private buses without service activation: no host services start, and
# the "system bus" is an empty private bus.
cat > "$WORK/bus.conf" <<EOF
<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN"
 "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig>
  <type>session</type>
  <listen>unix:dir=$WORK</listen>
  <auth>EXTERNAL</auth>
  <policy context="default">
    <allow send_destination="*" eavesdrop="true"/>
    <allow eavesdrop="true"/>
    <allow own="*"/>
  </policy>
</busconfig>
EOF
start_bus() {
    local info
    info="$(dbus-daemon --config-file="$WORK/bus.conf" --fork --print-address=1 --print-pid=1)" || return 1
    BUS_ADDRESS="$(sed -n 1p <<<"$info")"
    BUS_PID="$(sed -n 2p <<<"$info")"
}
start_bus || skip "could not start a private D-Bus daemon"
export DBUS_SESSION_BUS_ADDRESS="$BUS_ADDRESS"; SESSION_BUS_PID="$BUS_PID"
start_bus || skip "could not start a private D-Bus daemon"
export DBUS_SYSTEM_BUS_ADDRESS="$BUS_ADDRESS"; SYSTEM_BUS_PID="$BUS_PID"

export GSETTINGS_BACKEND=keyfile NO_AT_BRIDGE=1 GTK_A11Y=none
export WIDGETRY_NO_HOST_ACCESS=1 WIDGETRY_WEATHER_OFFLINE=1 WIDGETRY_DEBUG_TIMING=0
export HELPER_OUT="$WORK/out"

# 4. Run the Shell; the helper ends it.
command=(timeout 90 gnome-shell --headless --wayland --no-x11 --virtual-monitor 1280x800)
if [[ "${WIDGETRY_HARNESS_UNSHARE:-}" == 1 ]]; then
    command=(unshare -rn "${command[@]}")
fi
LOG="$WORK/shell.log"
"${command[@]}" >"$LOG" 2>&1 &
SHELL_PID=$!

# Exit 77 only when GNOME Shell itself cannot run here: it exits before the
# helper extension is even loaded. A Shell that is alive, or a helper that
# loaded but never saw startup complete, is a real failure.
started=0
for _ in $(seq 1 $((STARTUP_SECONDS * 10))); do
    if grep -q "HELPER startup-complete" "$LOG"; then
        started=1
        break
    fi
    kill -0 "$SHELL_PID" 2>/dev/null || break
    sleep 0.1
done
if [[ "$started" != 1 ]]; then
    alive=0
    kill -0 "$SHELL_PID" 2>/dev/null && alive=1
    echo "GNOME Shell did not reach startup-complete within ${STARTUP_SECONDS}s" \
        "(running: $alive). First 50 log lines:" >&2
    head -n 50 "$LOG" >&2
    if [[ "$alive" == 0 ]] && ! grep -q "HELPER loaded" "$LOG"; then
        skip "headless GNOME Shell could not start in this environment"
    fi
    echo "FAIL: the Shell ran, but the helper never reported startup" >&2
    exit 1
fi
wait "$SHELL_PID"
SHELL_PID=""

# 5. Artefacts and checks.
rm -rf "$ARTEFACTS"
mkdir -p "$ARTEFACTS"
cp "$LOG" "$ARTEFACTS/shell.log"
cp "$WORK/out/"* "$ARTEFACTS/" 2>/dev/null

python3 - "$ARTEFACTS" "$CEILING_MS" <<'PY'
import json, re, sys
from pathlib import Path

out, ceiling = Path(sys.argv[1]), float(sys.argv[2])
log = (out / "shell.log").read_text(errors="replace").splitlines()
problems = []

result_path = out / "result.json"
if not result_path.exists():
    problems.append("the helper wrote no result.json")
else:
    result = json.loads(result_path.read_text())
    print(f"helper steps: {', '.join(result['steps'])}")
    if not result["ok"]:
        problems.extend(f"helper: {failure}" for failure in result["failures"])

for pattern in ("JS ERROR", "Unhandled promise rejection", "Widgetry: could not update",
                "Widgetry: could not draw"):
    hits = [line for line in log if pattern in line]
    problems.extend(f"log: {line.strip()}" for line in hits[:10])

# Timing lines between the helper's marks: steady state after warm-up.
window, samples, everything = False, {}, {}
for line in log:
    if "HELPER timing-start" in line:
        window = True
    elif "HELPER timing-end" in line:
        window = False
    match = re.search(r"Widgetry timing: (\S+) ([\d.]+)$", line)
    if match:
        name = match.group(1).split(":")[0]
        everything.setdefault(name, []).append(float(match.group(2)))
        if window:
            samples.setdefault(name, []).append(float(match.group(2)))

def table(data):
    rows = [f"{'callback':<12}{'count':>7}{'p95 ms':>10}{'max ms':>10}"]
    for name, values in sorted(data.items()):
        ordered = sorted(values)
        p95 = ordered[min(len(ordered) - 1, int(round(0.95 * (len(ordered) - 1))))]
        rows.append(f"{name:<12}{len(values):>7}{p95:>10.3f}{max(values):>10.3f}")
    return "\n".join(rows)

if not samples:
    problems.append("no Widgetry timing lines in the steady-state window")
text = ("Steady state (10 s after a warm-up, all 23 widget types):\n" + table(samples) +
        "\n\nWhole run (includes start-up, reconfiguration, disable and re-enable):\n" + table(everything) + "\n")
(out / "timing.txt").write_text(text)
print(text)
worst = max((max(values), name) for name, values in samples.items()) if samples else (0, "")
if worst[0] > ceiling:
    problems.append(f"{worst[1]} took {worst[0]:.1f} ms (ceiling {ceiling:.0f} ms)")

for problem in problems:
    print(f"FAIL {problem}")
print("HARNESS_OK" if not problems else "HARNESS_FAILED")
sys.exit(1 if problems else 0)
PY
status=$?
echo "artefacts: $ARTEFACTS"
exit "$status"
