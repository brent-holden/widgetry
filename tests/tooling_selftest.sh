#!/usr/bin/env bash
# Self-tests for the test tooling itself (ports test_isolation.py and
# test_shell_harness.py). No Python and no real GNOME session.
#
#   tests/tooling_selftest.sh                       isolation checks only
#   WIDGETRY_SELFTEST_HARNESS=1 tests/tooling_selftest.sh
#                                                  + fake gnome-shell cases
#
# The isolation part is instant. The harness part builds/installs the zip
# three times and takes about 10 s, so it is opt-in.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CHECK="$ROOT/tests/isolation_check.sh"
fail=0

WORK="$(mktemp -d -t widgetry-tooling.XXXXXX)" || exit 1
trap 'rm -rf -- "$WORK"' EXIT

note() { echo "tooling_selftest: $*"; }
bad() { echo "tooling_selftest FAIL: $*" >&2; fail=1; }

# Run isolation_check.sh in a private environment, with one optional leak.
# The base environment mirrors test_isolation.py's _private(): everything is
# inherited except the display/bus variables, which are set under WORK.
run_isolated() {
    local work="$1" mode="${2:-private}"
    mkdir -p "$work"/{home,config,cache,data,state,runtime}
    chmod 700 "$work/runtime"
    local -a cmd=(env -u DISPLAY -u WAYLAND_DISPLAY -u DBUS_SYSTEM_BUS_ADDRESS
        "HOME=$work/home"
        "XDG_CONFIG_HOME=$work/config"
        "XDG_CACHE_HOME=$work/cache"
        "XDG_DATA_HOME=$work/data"
        "XDG_STATE_HOME=$work/state"
        "XDG_RUNTIME_DIR=$work/runtime"
        "DBUS_SESSION_BUS_ADDRESS=unix:path=$work/bus1,guid=x")
    if [[ "$mode" != system-bus-unset ]]; then
        cmd+=("DBUS_SYSTEM_BUS_ADDRESS=unix:path=$work/bus2")
    fi
    case "$mode" in
        private) ;;
        runtime-dir) cmd+=("XDG_RUNTIME_DIR=/run/user/1000") ;;
        home) cmd+=("HOME=/home/someone") ;;
        session-bus) cmd+=("DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus") ;;
        system-bus-unset) ;;
        wayland) cmd+=("WAYLAND_DISPLAY=wayland-0") ;;
        display) cmd+=("DISPLAY=:0") ;;
        *) bad "unknown isolation mode $mode"; return 2 ;;
    esac
    "${cmd[@]}" "$CHECK" "$work"
}

# 1. A private environment passes.
pass_dir="$WORK/private"
run_isolated "$pass_dir" >"$pass_dir.out" 2>"$pass_dir.err"
status=$?
[[ $status -eq 0 ]] || bad "private environment: expected exit 0, got $status"
grep -q "ISOLATION_OK" "$pass_dir.out" || bad "private environment: no ISOLATION_OK"

# 2. Each leak fails with ISOLATION FAIL.
for mode in runtime-dir home session-bus system-bus-unset wayland display; do
    dir="$WORK/leak-$mode"
    run_isolated "$dir" "$mode" >"$dir.out" 2>"$dir.err"
    status=$?
    [[ $status -eq 1 ]] || bad "$mode leak: expected exit 1, got $status"
    grep -q "ISOLATION FAIL" "$dir.err" || bad "$mode leak: no ISOLATION FAIL on stderr"
done

# 3. Optional: tests/shell/run.sh must skip (77) only when GNOME Shell cannot
# start at all. A fake gnome-shell stands in for the real one.
if [[ "${WIDGETRY_SELFTEST_HARNESS:-0}" != 1 ]]; then
    note "harness cases skipped (set WIDGETRY_SELFTEST_HARNESS=1)"
elif ! command -v gnome-extensions >/dev/null 2>&1 || ! command -v dbus-daemon >/dev/null 2>&1; then
    note "harness cases skipped (gnome-extensions or dbus-daemon is not installed)"
else
    run_harness_case() {
        local name="$1" body="$2" expected="$3" text="${4:-}" dir status
        dir="$WORK/harness-$name"
        mkdir -p "$dir/bin" "$dir/out"
        printf '#!/bin/sh\n%s\n' "$body" > "$dir/bin/gnome-shell"
        chmod 755 "$dir/bin/gnome-shell"
        PATH="$dir/bin:$PATH" \
        WIDGETRY_HARNESS_STARTUP_SECONDS=3 \
        WIDGETRY_HARNESS_OUT="$dir/out" \
            "$ROOT/tests/shell/run.sh" >"$dir/stdout" 2>"$dir/stderr"
        status=$?
        [[ $status -eq $expected ]] || \
            bad "harness $name: expected exit $expected, got $status"
        if [[ -n "$text" ]]; then
            grep -q "$text" "$dir/stderr" || bad "harness $name: missing '$text' on stderr"
        fi
    }
    run_harness_case exits-immediately 'echo "no display hardware" >&2; exit 1' 77 "could not start"
    run_harness_case never-starts 'sleep 20' 1 "helper never reported startup"
    run_harness_case loaded-then-exits 'echo "GNOME Shell-Message: HELPER loaded"; exit 1' 1 ""
fi

if [[ $fail -eq 0 ]]; then
    echo "TOOLING_SELFTEST_OK"
fi
exit "$fail"