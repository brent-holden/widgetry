#!/usr/bin/env bash
# The GNOME 46 floor on Ubuntu 24.04 (gjs 1.80 / SpiderMonkey 115, GTK 4.14,
# libadwaita 1.5): the GJS unit tests, the renderer smoke test, and the
# preferences smoke test through GNOME 46's real ExtensionPrefsDialog (which
# does not await fillPreferencesWindow, N16).
#
#   podman run --rm -v "$PWD":/src:Z -w /src docker.io/library/ubuntu:24.04 tests/ci-ubuntu.sh
#
# As root on a bare image it installs the packages it needs first.
# Every step runs in a private environment (N17); a skipped prefs smoke test
# (exit 77, the prefs host missing) is a failure here.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
if [[ "$(id -u)" == 0 ]] && command -v apt-get >/dev/null 2>&1 && ! command -v gjs >/dev/null 2>&1; then
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq
    apt-get install -y -qq --no-install-recommends \
        gjs gir1.2-gtk-4.0 gir1.2-adw-1 gir1.2-soup-3.0 gnome-shell-common gnome-shell \
        xvfb dbus tzdata >/dev/null
fi

echo "gjs: $(gjs --version)"
for package in libadwaita-1-0 libgtk-4-1 gnome-shell; do
    dpkg-query -W -f '${Package} ${Version}\n' "$package" 2>/dev/null || true
done

# shellcheck source=tests/private-env.sh
source "$ROOT/tests/private-env.sh"
WORK="$(mktemp -d -t widgetry-ubuntu.XXXXXX)"
cleanup() {
    stop_private_buses
    rm -rf "$WORK"
}
trap cleanup EXIT INT TERM
# In this shell (not a subshell), so the EXIT trap stops the buses even when
# a step fails under set -e.
private_env "$WORK"
start_private_buses "$WORK"
"$ROOT/tests/isolation_check.sh" "$WORK"
cd "$ROOT"
TZ=America/New_York LC_ALL=C.UTF-8 gjs -m tests/js/runner.js
gjs -m tests/render_smoke.js "$WORK/render-smoke.png"
stop_private_buses
"$ROOT/tests/prefs/host-env.sh"
echo "CI_UBUNTU_OK"
