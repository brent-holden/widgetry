# Private test environment (PARITY_PLAN.md N17). Source it, then:
#
#   private_env WORK                 HOME, XDG_* (and XDG_RUNTIME_DIR, 0700) under
#                                    WORK; display and bus variables unset
#   start_private_buses WORK [DIR]   session and system buses listening in WORK,
#                                    started only after private_env; DIR is the only
#                                    service directory the session bus may activate
#   stop_private_buses               kill them (call from the EXIT trap)
#
# Then run tests/isolation_check.sh WORK before anything else.

private_env() {
    local work="$1"
    mkdir -p "$work"/{home,cache,config,data,state,runtime}
    chmod 700 "$work/runtime"
    export HOME="$work/home" XDG_CACHE_HOME="$work/cache" XDG_CONFIG_HOME="$work/config"
    export XDG_DATA_HOME="$work/data" XDG_STATE_HOME="$work/state" XDG_RUNTIME_DIR="$work/runtime"
    unset DISPLAY WAYLAND_DISPLAY DBUS_SESSION_BUS_ADDRESS DBUS_SYSTEM_BUS_ADDRESS \
        AT_SPI_BUS_ADDRESS XAUTHORITY
    export WIDGETRY_NO_HOST_ACCESS=1 WIDGETRY_WEATHER_OFFLINE=1
}

_private_bus() {
    local work="$1" conf="$2" info
    info="$(dbus-daemon --config-file="$conf" --fork --print-address=1 --print-pid=1)" || return 1
    PRIVATE_BUS_ADDRESS="$(sed -n 1p <<<"$info")"
    PRIVATE_BUS_PID="$(sed -n 2p <<<"$info")"
}

start_private_buses() {
    local work="$1" services="${2:-}" servicedir=""
    if [[ -z "${XDG_RUNTIME_DIR:-}" || "$XDG_RUNTIME_DIR" != "$work"/* ]]; then
        echo "start_private_buses: call private_env first" >&2
        return 1
    fi
    [[ -n "$services" ]] && servicedir="<servicedir>$services</servicedir>"
    cat > "$work/bus.conf" <<EOF
<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN"
 "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig>
  <type>session</type>
  <listen>unix:dir=$work</listen>
  <auth>EXTERNAL</auth>
  $servicedir
  <policy context="default">
    <allow send_destination="*" eavesdrop="true"/>
    <allow eavesdrop="true"/>
    <allow own="*"/>
  </policy>
</busconfig>
EOF
    sed 's|<servicedir>.*</servicedir>||' "$work/bus.conf" > "$work/system-bus.conf"
    _private_bus "$work" "$work/bus.conf" || return 1
    export DBUS_SESSION_BUS_ADDRESS="$PRIVATE_BUS_ADDRESS"
    PRIVATE_SESSION_BUS_PID="$PRIVATE_BUS_PID"
    _private_bus "$work" "$work/system-bus.conf" || return 1
    export DBUS_SYSTEM_BUS_ADDRESS="$PRIVATE_BUS_ADDRESS"
    PRIVATE_SYSTEM_BUS_PID="$PRIVATE_BUS_PID"
}

stop_private_buses() {
    [[ -n "${PRIVATE_SESSION_BUS_PID:-}" ]] && kill "$PRIVATE_SESSION_BUS_PID" 2>/dev/null
    [[ -n "${PRIVATE_SYSTEM_BUS_PID:-}" ]] && kill "$PRIVATE_SYSTEM_BUS_PID" 2>/dev/null
    PRIVATE_SESSION_BUS_PID="" PRIVATE_SYSTEM_BUS_PID=""
    return 0
}

# start_private_xvfb WORK: a private X server for GTK (sets DISPLAY and
# PRIVATE_XVFB_PID). Call it after tests/isolation_check.sh, which requires
# DISPLAY to be unset.
start_private_xvfb() {
    local work="$1" display_num=90
    while [[ -e "/tmp/.X11-unix/X$display_num" || -e "/tmp/.X$display_num-lock" ]]; do
        display_num=$((display_num + 1))
    done
    Xvfb ":$display_num" -screen 0 1600x1000x24 -nolisten tcp -noreset >"$work/xvfb.log" 2>&1 &
    PRIVATE_XVFB_PID=$!
    for _ in $(seq 1 200); do
        if [[ -S "/tmp/.X11-unix/X$display_num" ]]; then
            export DISPLAY=":$display_num" GDK_BACKEND=x11
            return 0
        fi
        sleep 0.05
    done
    echo "private Xvfb did not start" >&2
    cat "$work/xvfb.log" >&2
    return 1
}

stop_private_xvfb() {
    if [[ -n "${PRIVATE_XVFB_PID:-}" ]]; then
        kill "$PRIVATE_XVFB_PID" 2>/dev/null
        wait "$PRIVATE_XVFB_PID" 2>/dev/null
    fi
    PRIVATE_XVFB_PID=""
    return 0
}
