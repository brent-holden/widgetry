#!/usr/bin/env bash
# Widgetry installer: desktop widgets for GNOME.
#
#   curl -fsSL https://brent-holden.github.io/widgetry/install.sh | bash
#
# What it does, all for the current user (no sudo):
#   1. installs or updates the Widgetry Flatpak from
#      https://brent-holden.github.io/widgetry/ (the GNOME runtime comes from
#      Flathub);
#   2. copies the desktop extension bundled in that Flatpak to
#      ~/.local/share/gnome-shell/extensions/widgetry@brent-holden.github.io
#      (a newer copy already there is left alone);
#   3. turns the extension on, now if GNOME Shell already knows it, otherwise
#      at your next login.
#
# Run it again at any time to update. To remove Widgetry:
#   curl -fsSL https://brent-holden.github.io/widgetry/install.sh | bash -s -- --uninstall
set -euo pipefail

APP=io.github.brent_holden.Widgetry
UUID=widgetry@brent-holden.github.io
REF=https://brent-holden.github.io/widgetry/widgetry.flatpakref
REMOTE=widgetry
DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
TARGET="$DATA_HOME/gnome-shell/extensions/$UUID"

say() { printf '\033[1m==> %s\033[0m\n' "$*"; }
fail() { printf 'widgetry: %s\n' "$*" >&2; exit 1; }

need_flatpak() {
    command -v flatpak >/dev/null 2>&1 && return
    local hint="install Flatpak with your package manager"
    if command -v dnf >/dev/null 2>&1; then hint="sudo dnf install flatpak"
    elif command -v apt >/dev/null 2>&1; then hint="sudo apt install flatpak"
    elif command -v pacman >/dev/null 2>&1; then hint="sudo pacman -S flatpak"
    fi
    fail "Flatpak is needed first: $hint, then run this again."
}

metadata_version() {
    [ -f "$1/metadata.json" ] || return 0
    sed -n 's/.*"version"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\).*/\1/p' "$1/metadata.json" | head -n1
}

# Adds the extension to GNOME's list of enabled extensions (applied at login).
queue_enable() {
    command -v gsettings >/dev/null 2>&1 || return 1
    local current
    current=$(gsettings get org.gnome.shell enabled-extensions 2>/dev/null) || return 1
    case "$current" in
        *"'$UUID'"*) ;;
        "@as []"|"[]") gsettings set org.gnome.shell enabled-extensions "['$UUID']" || return 1 ;;
        *) gsettings set org.gnome.shell enabled-extensions "${current%]}, '$UUID']" || return 1 ;;
    esac
    current=$(gsettings get org.gnome.shell disabled-extensions 2>/dev/null) || return 0
    case "$current" in
        *"'$UUID'"*)
            local kept
            kept=$(printf '%s' "$current" | sed "s/'$UUID',\{0,1\} *//; s/, *]/]/")
            gsettings set org.gnome.shell disabled-extensions "$kept" || true ;;
    esac
}

uninstall() {
    say "Removing Widgetry"
    if command -v gnome-extensions >/dev/null 2>&1; then
        gnome-extensions disable "$UUID" >/dev/null 2>&1 || true
    fi
    rm -rf -- "$TARGET"
    flatpak uninstall --user -y --noninteractive "$APP" >/dev/null 2>&1 || true
    echo "Removed. Your widget layout stays in ~/.config/widgetry (delete it to start fresh)."
}

install() {
    need_flatpak
    command -v gnome-shell >/dev/null 2>&1 || \
        echo "Note: GNOME Shell was not found. Widgetry's desktop widgets need GNOME 46 or newer." >&2

    say "Installing the Widgetry app (Flatpak)"
    local origin=""
    if flatpak info --user "$APP" >/dev/null 2>&1; then
        origin=$(flatpak info --user "$APP" | sed -n 's/^[[:space:]]*Origin:[[:space:]]*//p')
    fi
    if [ "$origin" = "$REMOTE" ]; then
        flatpak update --user -y --noninteractive "$APP"
    else
        # Not installed, or installed from a downloaded bundle: switch to the
        # repository so future updates arrive with `flatpak update`.
        flatpak install --user -y --noninteractive --reinstall "$REF"
    fi

    say "Installing the desktop extension"
    local location source
    location=$(flatpak info --user --show-location "$APP")
    source="$location/files/share/widgetry/extension"
    [ -f "$source/metadata.json" ] || fail "the Flatpak has no bundled extension at $source"
    local have new
    have=$(metadata_version "$TARGET"); new=$(metadata_version "$source")
    if [ -n "$have" ] && [ "${have:-0}" -gt "${new:-0}" ]; then
        echo "A newer extension (version $have) is already installed; keeping it."
    else
        mkdir -p "$(dirname "$TARGET")"
        rm -rf -- "$TARGET.new"
        cp -R "$source" "$TARGET.new"
        rm -rf -- "$TARGET"
        mv "$TARGET.new" "$TARGET"
    fi

    say "Turning it on"
    local running=no
    if command -v gnome-extensions >/dev/null 2>&1 && gnome-extensions info "$UUID" >/dev/null 2>&1; then
        gnome-extensions enable "$UUID" >/dev/null 2>&1 && running=yes
    fi
    [ "$running" = yes ] || queue_enable || \
        echo "Could not turn the extension on automatically; open Widgetry after logging in and choose Enable." >&2

    echo
    if [ "$running" = yes ] && [ -z "$have" ]; then
        echo "Done. Open Widgetry from your app grid and drag the widgets where you want them."
    elif [ -n "$have" ]; then
        echo "Updated. Log out and back in to load the new desktop widgets."
    else
        echo "Done. Two steps left:"
        echo "  1. Log out and back in (GNOME loads new extensions at login)."
        echo "  2. Open Widgetry from your app grid and drag the widgets where you want them."
    fi
}

case "${1:-}" in
    --uninstall) need_flatpak; uninstall ;;
    ""|--install) install ;;
    -h|--help) sed -n '2,17p' "$0" 2>/dev/null || echo "See https://brent-holden.github.io/widgetry/" ;;
    *) fail "unknown option: $1 (use --uninstall)" ;;
esac
