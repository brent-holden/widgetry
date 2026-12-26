#!/usr/bin/env bash
# Per-user install/enable/disable/uninstall for the Widgetry GNOME extension.
set -euo pipefail

UUID="widgetry@brent-holden.github.io"
SOURCE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../gnome-extension" && pwd)"
MANIFEST="$SOURCE_DIR/../packaging/extension-files.txt"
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
    if ! command -v gjs >/dev/null 2>&1; then
        echo "gjs is required to queue the extension for next login" >&2
        return 1
    fi
    local script
    script="$(cat <<'JS'
const Gio = imports.gi.Gio;

const uuid = ARGV[0];
try {
    const source = Gio.SettingsSchemaSource.get_default();
    const schema = source ? source.lookup("org.gnome.shell", true) : null;
    if (schema === null)
        throw new Error("org.gnome.shell schema is not installed");
    const settings = new Gio.Settings({schema_id: "org.gnome.shell"});
    if (schema.has_key("enabled-extensions")) {
        const enabled = settings.get_strv("enabled-extensions");
        if (!enabled.includes(uuid)) {
            enabled.push(uuid);
            if (!settings.set_strv("enabled-extensions", enabled))
                throw new Error("enabled-extensions is not writable");
        }
    }
    if (schema.has_key("disabled-extensions")) {
        const current = settings.get_strv("disabled-extensions");
        if (current.includes(uuid)) {
            const disabled = current.filter(item => item !== uuid);
            if (!settings.set_strv("disabled-extensions", disabled))
                throw new Error("disabled-extensions is not writable");
        }
    }
    Gio.Settings.sync();
} catch (exc) {
    printerr(`Could not queue the extension for next login: ${exc.message ?? exc}\n`);
    imports.system.exit(1);
}
JS
)"
    gjs -c "$script" "$UUID"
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
        while read -r file; do
            [[ -z "$file" || "$file" == \#* ]] && continue
            mkdir -p "$(dirname "$staging/$file")"
            install -m 0644 "$SOURCE_DIR/$file" "$staging/$file"
        done < "$MANIFEST"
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
