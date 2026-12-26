#!/usr/bin/env bash
# Install Widgetry as a per-user GNOME Shell extension. No sudo, no Flatpak,
# no package manager: just the extension zip from the latest GitHub release.
#
#   curl -fsSL https://brent-holden.github.io/widgetry/install.sh | bash
#
# Options:
#   --uninstall   remove the extension (your configuration is kept)
#   --help        show this help
#
# WIDGETRY_ZIP_URL overrides the download URL (for testing or mirrors).
set -euo pipefail

UUID='widgetry@brent-holden.github.io'
ZIP_NAME="$UUID.shell-extension.zip"
URL="${WIDGETRY_ZIP_URL:-https://github.com/brent-holden/widgetry/releases/latest/download/$ZIP_NAME}"
DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
TARGET="$DATA_HOME/gnome-shell/extensions/$UUID"

say() { printf '\033[1m==> %s\033[0m\n' "$*"; }
fail() { printf 'widgetry: %s\n' "$*" >&2; exit 1; }

usage() {
    sed -n '2,13p' "$0" 2>/dev/null || cat <<'EOF'
Install Widgetry as a per-user GNOME Shell extension:
  curl -fsSL https://brent-holden.github.io/widgetry/install.sh | bash
Use --uninstall to remove it (configuration is kept).
EOF
}

# Add the extension to GNOME's enabled list for the next login. Used when
# GNOME Shell has not discovered a first-time install yet (Wayland needs a
# fresh login for that).
queue_enable() {
    command -v gsettings >/dev/null 2>&1 || return 1
    local current
    current=$(gsettings get org.gnome.shell enabled-extensions 2>/dev/null) || return 1
    case "$current" in
        *"'$UUID'"*) ;;
        "@as []"|"[]")
            gsettings set org.gnome.shell enabled-extensions "['$UUID']" || return 1
            ;;
        *)
            gsettings set org.gnome.shell enabled-extensions "${current%]}, '$UUID']" || return 1
            ;;
    esac
    current=$(gsettings get org.gnome.shell disabled-extensions 2>/dev/null) || return 0
    case "$current" in
        *"'$UUID'"*)
            local kept
            kept=$(printf '%s' "$current" | sed "s/'$UUID',\{0,1\} *//; s/, *\]]/]")
            gsettings set org.gnome.shell disabled-extensions "$kept" || true
            ;;
    esac
}

uninstall() {
    say "Removing Widgetry"
    if command -v gnome-extensions >/dev/null 2>&1; then
        gnome-extensions disable "$UUID" >/dev/null 2>&1 || true
        gnome-extensions uninstall "$UUID" >/dev/null 2>&1 || true
    fi
    rm -rf -- "$TARGET"
    # 0.9 and earlier also installed a Flatpak app. Remove it if present;
    # user configuration, secrets and plugins are deliberately kept.
    if command -v flatpak >/dev/null 2>&1 &&
            flatpak info --user io.github.brent_holden.Widgetry >/dev/null 2>&1; then
        flatpak uninstall --user -y --noninteractive \
            io.github.brent_holden.Widgetry >/dev/null 2>&1 || true
        echo "Removed the legacy Widgetry Flatpak."
    fi
    echo "Removed. Your widget layout stays in ~/.config/widgetry."
}

case "${1:-}" in
    --uninstall)
        uninstall
        exit 0
        ;;
    -h|--help)
        usage
        exit 0
        ;;
    "")
        ;;
    *)
        fail "unknown option: $1 (use --uninstall or --help)"
        ;;
esac

command -v gnome-extensions >/dev/null 2>&1 || \
    fail "gnome-extensions was not found. Install GNOME Shell's extension tools first."
if command -v curl >/dev/null 2>&1; then
    download() { curl -fsSL "$URL" -o "$1"; }
elif command -v wget >/dev/null 2>&1; then
    download() { wget -qO "$1" "$URL"; }
else
    fail "curl or wget is needed to download Widgetry."
fi

WORK="$(mktemp -d -t widgetry-install.XXXXXX)" || fail "could not create a temporary directory"
trap 'rm -rf -- "$WORK"' EXIT
zip="$WORK/$ZIP_NAME"

say "Downloading Widgetry"
download "$zip" || fail "could not download $URL"

# Remember whether the running Shell has the old version active. Replacing
# the files is not enough: the Shell must reload them at the next login.
was_active=no
if info=$(gnome-extensions info "$UUID" 2>/dev/null) &&
        grep -q 'Enabled: Yes' <<<"$info"; then
    was_active=yes
fi

say "Installing the GNOME Shell extension"
installed=$(gnome-extensions install --force --print-uuid "$zip") || \
    fail "gnome-extensions could not install the downloaded bundle"
[[ "$installed" == "$UUID" ]] || \
    fail "downloaded bundle has UUID '$installed', expected '$UUID'"

if [[ "$was_active" == yes ]]; then
    queue_enable || true
    say "Widgetry is updated"
    cat <<EOF
Log out and back in to load the new version. Then open Settings from the
Extensions app, or run:
  gnome-extensions prefs $UUID
EOF
    exit 0
fi

# On a running session GNOME Shell may already know a disabled extension.
# A first install is discovered at the next login on Wayland.
if gnome-extensions info "$UUID" >/dev/null 2>&1 &&
        gnome-extensions enable "$UUID" >/dev/null 2>&1; then
    say "Widgetry is installed and enabled"
    echo "Open Settings from the Extensions app, or run:"
    echo "  gnome-extensions prefs $UUID"
    exit 0
fi

queue_enable || true
say "Widgetry is installed"
cat <<EOF
Log out and back in once so GNOME Shell can load it. Widgetry will be
enabled automatically at login. Then open Settings from the Extensions app,
or run:
  gnome-extensions prefs $UUID
EOF