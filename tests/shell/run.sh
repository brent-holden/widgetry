#!/usr/bin/env bash
# Headless GNOME Shell harness: installs Widgetry from its zip into a
# temporary HOME, starts a private `gnome-shell --headless` on private D-Bus
# buses, and lets tests/shell/helper@widgetry.test check every widget,
# reposition-without-rebuild, and disable/re-enable cleanup.
#
#   tests/shell/run.sh        exit 0 pass, 1 failure, 77 skipped (GNOME Shell
#                             exited before loading any extension)
#
# WIDGETRY_HARNESS_MONITORS=2 adds a second 1024x768 virtual monitor beside
# the default 1280x800 one and runs the dual-monitor placement/overview checks.
# The default stays one monitor.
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
MONITORS="${WIDGETRY_HARNESS_MONITORS:-1}"
CEILING_MS=16

case "$MONITORS" in
    1|2) ;;
    *)
        echo "WIDGETRY_HARNESS_MONITORS must be 1 or 2 (got '$MONITORS')" >&2
        exit 1
        ;;
esac

skip() {
    echo "SKIP: $*" >&2
    exit 77
}

for tool in gnome-shell gnome-extensions dbus-daemon python3; do
    command -v "$tool" >/dev/null 2>&1 || skip "$tool is not installed"
done

# shellcheck source=tests/private-env.sh
source "$ROOT/tests/private-env.sh"
WORK="$(mktemp -d -t widgetry-shell.XXXXXX)"
SHELL_PID=""
cleanup() {
    [[ -n "$SHELL_PID" ]] && kill "$SHELL_PID" 2>/dev/null
    stop_private_buses
    rm -rf "$WORK"
}
trap cleanup EXIT INT TERM

private_env "$WORK"
mkdir -p "$WORK"/{out,zip}

# 1. Install from the zip, so the zip itself is what gets tested.
zip="$(WIDGETRY_ZIP_DIR="$WORK/zip" "$ROOT/scripts/make-zip.sh" | tail -n 1)" || exit 1
gnome-extensions install --force "$zip" || exit 1
cp -r "$ROOT/tests/shell/$HELPER" "$XDG_DATA_HOME/gnome-shell/extensions/"

# 2. Configuration, a fresh weather cache and GSettings. The helper comes
# first: GNOME Shell re-enables extensions enabled after one it disables.
mkdir -p "$XDG_CONFIG_HOME/widgetry" "$XDG_CACHE_HOME/widgetry/weather" "$XDG_CONFIG_HOME/glib-2.0/settings"
cp "$ROOT/tests/shell/config.json" "$XDG_CONFIG_HOME/widgetry/config.json"
cp "$ROOT/tests/shell/extra-config.json" "$WORK/extra-config.json"
cp "$ROOT/tests/shell/dual-monitor-config.json" "$WORK/dual-monitor-config.json"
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

# 3. Private buses (started after the private environment, so anything they
# activate inherits it), then the N17 self-check.
# Everything is exported first: the session bus activates the prefs host
# (org.gnome.Shell.Extensions) with its own environment, so it must already
# be the private one. Its service directory holds only a copy of that one
# service file.
export GSETTINGS_BACKEND=keyfile NO_AT_BRIDGE=1 GTK_A11Y=none
export WIDGETRY_DEBUG_TIMING=0
export HELPER_OUT="$WORK/out"
export HELPER_EXTRA_CONFIG="$WORK/extra-config.json"
export HELPER_DUAL_CONFIG="$WORK/dual-monitor-config.json"
export HELPER_MONITORS="$MONITORS"
export WIDGETRY_TEST=1 WIDGETRY_PREFS_PROBE="$WORK/out/prefs-probe.json"
SERVICES="$WORK/services"
mkdir -p "$SERVICES"
PREFS_SERVICE=""
for candidate in /usr/share/dbus-1/services/org.gnome.Shell.Extensions.service; do
    [[ -f "$candidate" ]] && PREFS_SERVICE="$candidate"
done
if [[ -z "$PREFS_SERVICE" ]]; then
    # Never drop the Settings step silently (on another layout, find the file).
    echo "FAIL: org.gnome.Shell.Extensions.service not found; cannot check Settings" >&2
    exit 1
fi
cp "$PREFS_SERVICE" "$SERVICES/"
export HELPER_PREFS=1
start_private_buses "$WORK" "$SERVICES" || skip "could not start a private D-Bus daemon"
"$ROOT/tests/isolation_check.sh" "$WORK" || exit 1

# 4. Run the Shell; the helper ends it.
command=(timeout 90 gnome-shell --headless --wayland --no-x11 --virtual-monitor 1280x800)
if [[ "$MONITORS" == 2 ]]; then
    command+=(--virtual-monitor 1024x768)
fi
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

python3 - "$ARTEFACTS" "$CEILING_MS" "$WORK" "$HELPER_PREFS" <<'PY'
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

# The prefs host stayed inside the private environment (N17).
work = Path(sys.argv[3])
probe_path = out / "prefs-probe.json"
if sys.argv[4] == "1":
    if not probe_path.exists():
        problems.append("the prefs host wrote no environment probe")
    else:
        probe = json.loads(probe_path.read_text())
        for key in ("home", "runtime", "wayland"):
            value = probe.get(key)
            if not value or not str(Path(value).resolve()).startswith(str(work.resolve()) + "/"):
                problems.append(f"the prefs host's {key} is {value!r}, outside {work}")
        if probe.get("display"):
            problems.append(f"the prefs host had an X display: {probe['display']!r}")
        # Written only after the pages are built and the configuration loaded.
        if probe.get("loaded") is not True or not probe.get("widgets"):
            problems.append(f"Settings did not finish loading (probe: {probe})")
        print(f"prefs probe: {json.dumps(probe)}")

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
text = ("Steady state (10 s after a warm-up, the main config's widget types;\n" +
        "the supplemental config is checked separately):\n" + table(samples) +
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
