#!/usr/bin/env bash
# N17 self-check: fails unless the environment is private to WORK.
#   tests/isolation_check.sh WORK
# HOME, every XDG_*_HOME and XDG_RUNTIME_DIR must be under WORK (the runtime
# directory with mode 0700), both D-Bus addresses must be unix sockets under
# WORK, and DISPLAY and WAYLAND_DISPLAY must be unset.
set -u
work="${1:?usage: isolation_check.sh WORK}"
work="$(realpath -- "$work")"
fail=0
problem() {
    echo "ISOLATION FAIL: $*" >&2
    fail=1
}
inside() {
    local value="$1"
    [[ -n "$value" ]] && [[ "$(realpath -m -- "$value")" == "$work"/* ]]
}
for name in HOME XDG_CONFIG_HOME XDG_CACHE_HOME XDG_DATA_HOME XDG_STATE_HOME XDG_RUNTIME_DIR; do
    inside "${!name:-}" || problem "$name=${!name:-<unset>} is not inside $work"
done
if [[ -d "${XDG_RUNTIME_DIR:-}" && "$(stat -c %a "$XDG_RUNTIME_DIR")" != 700 ]]; then
    problem "XDG_RUNTIME_DIR is not mode 0700"
fi
for name in DBUS_SESSION_BUS_ADDRESS DBUS_SYSTEM_BUS_ADDRESS; do
    value="${!name:-}"
    path="$(sed -n 's/^unix:path=\([^,]*\).*/\1/p' <<<"$value")"
    inside "$path" || problem "$name=${value:-<unset>} is not a socket inside $work"
done
for name in DISPLAY WAYLAND_DISPLAY; do
    [[ -z "${!name:-}" ]] || problem "$name is set (${!name})"
done
if [[ "$fail" == 0 ]]; then
    echo "ISOLATION_OK $work"
fi
exit "$fail"
