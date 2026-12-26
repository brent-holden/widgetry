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

for tool in gnome-shell gnome-extensions dbus-daemon gjs; do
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
cat > "$WORK/weather-cache.js" <<'JS'
import GLib from 'gi://GLib';

// Fresh daily entries: local dates for the next four days.
const now = GLib.get_real_time() / 1e6;
const codes = [3, 61, 0, 71];
const day = [];
for (let n = 0; n < 4; n++) {
    const date = GLib.DateTime.new_from_unix_local(Math.floor(now + 86400 * n));
    day.push({
        date: date.format('%Y-%m-%d'),
        code: codes[n],
        max: 4.0 - n,
        min: -2.0 - n,
    });
}
const cache = {
    temperature: 1.5,
    apparent: -2.0,
    humidity: 80,
    wind: 10.0,
    code: 3,
    is_day: true,
    units: 'celsius',
    daily: day,
    fetched_at: now,
};
GLib.file_set_contents(ARGV[0], JSON.stringify(cache));
JS
gjs -m "$WORK/weather-cache.js" "$XDG_CACHE_HOME/widgetry/weather/59.910_10.750_celsius.json"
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

cat > "$WORK/harness-check.js" <<'JS'
import GLib from 'gi://GLib';

const [outDir, ceilingArg, workDir, helperPrefs] = ARGV;
const ceiling = Number.parseFloat(ceilingArg);
const problems = [];

function pathIn(...parts) {
    return GLib.build_filenamev(parts);
}

function readText(path) {
    const [ok, contents] = GLib.file_get_contents(path);
    if (!ok)
        throw new Error(`could not read ${path}`);
    return new TextDecoder().decode(contents);
}

function exists(path) {
    return GLib.file_test(path, GLib.FileTest.EXISTS);
}

// The harness paths are real directories under /tmp, so normalizing . and ..
// is enough where Python used Path.resolve() (which also follows symlinks).
function resolve(path) {
    return GLib.canonicalize_filename(path, null);
}

function pyRepr(value) {
    if (value === null || value === undefined)
        return 'None';
    if (typeof value === 'string')
        return `'${value}'`;
    if (typeof value === 'boolean')
        return value ? 'True' : 'False';
    if (Array.isArray(value))
        return `[${value.map(pyRepr).join(', ')}]`;
    if (typeof value === 'object') {
        return `{${Object.entries(value).map(([key, item]) =>
            `${pyRepr(key)}: ${pyRepr(item)}`).join(', ')}}`;
    }
    return String(value);
}

// Python's round() is ties-to-even; Math.round() is ties-toward-+infinity.
function pyRound(value) {
    const floor = Math.floor(value);
    const fraction = value - floor;
    if (fraction > 0.5)
        return floor + 1;
    if (fraction < 0.5)
        return floor;
    return floor % 2 === 0 ? floor : floor + 1;
}

// JSON with Python json.dumps()'s default ", " / ": " separators.
function pyJson(value) {
    if (Array.isArray(value))
        return `[${value.map(pyJson).join(', ')}]`;
    if (value !== null && typeof value === 'object') {
        return `{${Object.entries(value).map(([key, item]) =>
            `${JSON.stringify(key)}: ${pyJson(item)}`).join(', ')}}`;
    }
    return JSON.stringify(value);
}

const resultPath = pathIn(outDir, 'result.json');
if (!exists(resultPath)) {
    problems.push('the helper wrote no result.json');
} else {
    const result = JSON.parse(readText(resultPath));
    print(`helper steps: ${result.steps.join(', ')}`);
    if (!result.ok) {
        for (const failure of result.failures)
            problems.push(`helper: ${failure}`);
    }
}

// The prefs host stayed inside the private environment (N17).
const probePath = pathIn(outDir, 'prefs-probe.json');
if (helperPrefs === '1') {
    if (!exists(probePath)) {
        problems.push('the prefs host wrote no environment probe');
    } else {
        const probe = JSON.parse(readText(probePath));
        const work = resolve(workDir);
        for (const key of ['home', 'runtime', 'wayland']) {
            const value = probe[key];
            if (!value || !resolve(String(value)).startsWith(`${work}/`))
                problems.push(`the prefs host's ${key} is ${pyRepr(value)}, outside ${workDir}`);
        }
        if (probe.display)
            problems.push(`the prefs host had an X display: ${pyRepr(probe.display)}`);
        // Written only after the pages are built and the configuration loaded.
        if (probe.loaded !== true || !probe.widgets)
            problems.push(`Settings did not finish loading (probe: ${pyRepr(probe)})`);
        print(`prefs probe: ${pyJson(probe)}`);
    }
}

const log = readText(pathIn(outDir, 'shell.log')).split(/\r\n|[\n\r]/);
for (const pattern of ['JS ERROR', 'Unhandled promise rejection',
    'Widgetry: could not update', 'Widgetry: could not draw']) {
    const hits = log.filter(line => line.includes(pattern));
    for (const line of hits.slice(0, 10))
        problems.push(`log: ${line.trim()}`);
}

// Timing lines between the helper's marks: steady state after warm-up.
let window = false;
const samples = {};
const everything = {};
for (const line of log) {
    if (line.includes('HELPER timing-start'))
        window = true;
    else if (line.includes('HELPER timing-end'))
        window = false;
    const match = /Widgetry timing: (\S+) ([\d.]+)$/.exec(line);
    if (match) {
        const name = match[1].split(':')[0];
        const value = Number.parseFloat(match[2]);
        (everything[name] ??= []).push(value);
        if (window)
            (samples[name] ??= []).push(value);
    }
}

function table(data) {
    const rows = [`${'callback'.padEnd(12)}${'count'.padStart(7)}` +
        `${'p95 ms'.padStart(10)}${'max ms'.padStart(10)}`];
    for (const name of Object.keys(data).sort()) {
        const values = data[name];
        const ordered = [...values].sort((a, b) => a - b);
        const p95 = ordered[Math.min(ordered.length - 1,
            pyRound(0.95 * (ordered.length - 1)))];
        rows.push(`${name.padEnd(12)}${String(values.length).padStart(7)}` +
            `${p95.toFixed(3).padStart(10)}${Math.max(...values).toFixed(3).padStart(10)}`);
    }
    return rows.join('\n');
}

if (Object.keys(samples).length === 0)
    problems.push('no Widgetry timing lines in the steady-state window');
const text = "Steady state (10 s after a warm-up, the main config's widget types;\n" +
    'the supplemental config is checked separately):\n' + table(samples) +
    '\n\nWhole run (includes start-up, reconfiguration, disable and re-enable):\n' +
    table(everything) + '\n';
GLib.file_set_contents(pathIn(outDir, 'timing.txt'), text);
print(text);

let worst = [0, ''];
for (const [name, values] of Object.entries(samples)) {
    const max = Math.max(...values);
    if (max > worst[0] || (max === worst[0] && name > worst[1]))
        worst = [max, name];
}
if (worst[0] > ceiling) {
    problems.push(
        `${worst[1]} took ${worst[0].toFixed(1)} ms (ceiling ${ceiling.toFixed(0)} ms)`);
}

for (const problem of problems)
    print(`FAIL ${problem}`);
print(problems.length === 0 ? 'HARNESS_OK' : 'HARNESS_FAILED');
imports.system.exit(problems.length === 0 ? 0 : 1);
JS
gjs -m "$WORK/harness-check.js" "$ARTEFACTS" "$CEILING_MS" "$WORK" "$HELPER_PREFS"
status=$?
echo "artefacts: $ARTEFACTS"
exit "$status"
