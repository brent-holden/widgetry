#!/usr/bin/env bash
# Per-user install/enable/disable/uninstall for the Widgetry GNOME extension.
set -euo pipefail

UUID="widgetry@brent-holden.github.io"
SOURCE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../gnome-extension" && pwd)"
DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
DEST="$DATA_HOME/gnome-shell/extensions/$UUID"

usage() {
    cat <<EOF
Usage: $(basename "$0") install|enable|enable-auto|disable|status|uninstall

  install      Copy the extension to $DEST
  enable       Enable it now with gnome-extensions
  enable-auto  Enable now if possible, otherwise queue for next login
  disable      Disable the desktop renderer
  status       Show GNOME Shell's extension status
  uninstall    Disable and remove only $DEST
EOF
}

queue_for_next_login() {
    python3 - "$UUID" <<'PY'
import sys

try:
    import gi
    gi.require_version("Gio", "2.0")
    from gi.repository import Gio
except Exception as exc:
    print(f"Gio is unavailable: {exc}", file=sys.stderr)
    raise SystemExit(1)

uuid = sys.argv[1]
try:
    source = Gio.SettingsSchemaSource.get_default()
    schema = source.lookup("org.gnome.shell", True) if source else None
    if schema is None:
        raise RuntimeError("org.gnome.shell schema is not installed")
    settings = Gio.Settings.new("org.gnome.shell")
    if schema.has_key("enabled-extensions"):
        enabled = list(settings.get_strv("enabled-extensions"))
        if uuid not in enabled:
            enabled.append(uuid)
            if not settings.set_strv("enabled-extensions", enabled):
                raise RuntimeError("enabled-extensions is not writable")
    if schema.has_key("disabled-extensions"):
        disabled = list(settings.get_strv("disabled-extensions"))
        if uuid in disabled:
            disabled = [item for item in disabled if item != uuid]
            if not settings.set_strv("disabled-extensions", disabled):
                raise RuntimeError("disabled-extensions is not writable")
    Gio.Settings.sync()
except Exception as exc:
    print(f"Could not queue the extension for next login: {exc}", file=sys.stderr)
    raise SystemExit(1)
PY
}

require_shell_tool() {
    if ! command -v gnome-extensions >/dev/null 2>&1; then
        echo "gnome-extensions not found; install GNOME's extension tools." >&2
        exit 1
    fi
}

case "${1:-}" in
    install)
        # A developer checkout is often linked in place; copying onto itself
        # (or deleting through the link) would destroy the source tree.
        if [[ -L "$DEST" || "$(realpath -m -- "$DEST")" == "$(realpath -- "$SOURCE_DIR")" ]]; then
            if [[ "$(realpath -m -- "$DEST")" == "$(realpath -- "$SOURCE_DIR")" ]]; then
                echo "$DEST already points at $SOURCE_DIR; nothing to copy."
                exit 0
            fi
            echo "Refusing to install over the symbolic link $DEST; remove it first." >&2
            exit 1
        fi
        # Build the new tree next to the old one, then swap it in: a failed
        # copy never leaves a half-installed extension, and 0.3.x flat files
        # disappear with the old directory.
        mkdir -p "$(dirname "$DEST")"
        staging="$(mktemp -d "$(dirname "$DEST")/.$UUID.new.XXXXXX")"
        trap 'rm -rf -- "$staging"' EXIT
        for path in "$SOURCE_DIR"/metadata.json "$SOURCE_DIR"/stylesheet.css "$SOURCE_DIR"/*.js \
                "$SOURCE_DIR"/lib/*.js "$SOURCE_DIR"/shell/*.js; do
            file="${path#"$SOURCE_DIR"/}"
            mkdir -p "$(dirname "$staging/$file")"
            install -m 0644 "$path" "$staging/$file"
        done
        chmod 755 "$staging"
        if [[ -d "$DEST" ]]; then
            old="$(mktemp -d "$(dirname "$DEST")/.$UUID.old.XXXXXX")"
            mv -- "$DEST" "$old/extension"
            mv -- "$staging" "$DEST"
            rm -rf -- "$old"
        else
            mv -- "$staging" "$DEST"
        fi
        trap - EXIT
        echo "Installed $UUID to $DEST"
        echo "Use '$(basename "$0") enable-auto' to enable now or queue for next login."
        ;;
    enable)
        require_shell_tool
        gnome-extensions enable "$UUID"
        ;;
    enable-auto)
        queued=0
        if queue_for_next_login; then
            queued=1
        fi
        if command -v gnome-extensions >/dev/null 2>&1 && \
                gnome-extensions enable "$UUID" >/dev/null 2>&1; then
            echo "Widgetry desktop widgets are enabled."
            exit 0
        fi
        if [[ "$queued" == 1 ]]; then
            echo "Widgetry will start automatically after you log out and back in."
            exit 0
        fi
        echo "Widgetry is installed, but could not be enabled automatically." >&2
        echo "After logging back in, run: gnome-extensions enable $UUID" >&2
        exit 1
        ;;
    disable)
        require_shell_tool
        gnome-extensions disable "$UUID" || true
        ;;
    status)
        require_shell_tool
        gnome-extensions info "$UUID"
        ;;
    uninstall)
        if command -v gnome-extensions >/dev/null 2>&1; then
            gnome-extensions disable "$UUID" 2>/dev/null || true
        fi
        if [[ -d "$DEST" ]]; then
            if [[ "$DEST" != */gnome-shell/extensions/"$UUID" ]]; then
                echo "Refusing to remove unexpected path: $DEST" >&2
                exit 1
            fi
            if [[ ! -f "$DEST/metadata.json" ]]; then
                echo "Refusing to remove $DEST (no metadata.json)" >&2
                exit 1
            fi
            rm -rf -- "$DEST"
            echo "Removed $DEST"
        else
            echo "Not installed: $DEST"
        fi
        ;;
    -h|--help|help|"")
        usage
        ;;
    *)
        usage >&2
        exit 2
        ;;
esac