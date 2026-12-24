"""Find and enable the Widgetry GNOME Shell extension.

The extension may be installed per user (install.sh) or for everyone by a
distribution package. GNOME Shell only discovers newly installed extensions
at login, so "installed but not yet seen by the Shell" is a normal state
right after installing a package.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path

from . import EXTENSION_UUID


def extension_dirs() -> list[Path]:
    """Every place GNOME Shell looks for extensions, user directory first."""

    data_home = os.environ.get("XDG_DATA_HOME") or str(Path.home() / ".local" / "share")
    data_dirs = os.environ.get("XDG_DATA_DIRS") or "/usr/local/share:/usr/share"
    roots = [data_home, *[part for part in data_dirs.split(":") if part]]
    return [Path(root) / "gnome-shell" / "extensions" / EXTENSION_UUID for root in roots]


def installed_path() -> Path | None:
    for path in extension_dirs():
        if (path / "metadata.json").is_file():
            return path
    return None


def bundled_extension_path() -> Path | None:
    """The extension shipped inside a Flatpak, if this is that build."""
    candidate = Path(__file__).resolve().parent.parent / "extension"
    return candidate if (candidate / "metadata.json").is_file() else None


def _extension_version(path: Path) -> int:
    try:
        return int(json.loads((path / "metadata.json").read_text()).get("version", 0))
    except (OSError, ValueError, TypeError, json.JSONDecodeError):
        return 0


def install_extension() -> tuple[bool, str]:
    """Install the bundled extension into the user's GNOME extension folder.

    Flatpak grants write access only to our own UUID directory. A newer
    user-installed extension is never replaced by the bundled copy.
    """
    source = bundled_extension_path()
    if source is None:
        return False, "This build does not bundle the desktop extension"
    target = extension_dirs()[0]
    try:
        target.parent.mkdir(parents=True, exist_ok=True)
        if (target.exists() or target.is_symlink()) and \
                _extension_version(target) > _extension_version(source):
            return False, "A newer desktop extension is already installed"
        temporary = target.with_name(f".{target.name}.new-{os.getpid()}")
        backup = target.with_name(f".{target.name}.old-{os.getpid()}")
        for path in (temporary, backup):
            if path.is_symlink() or path.is_file():
                path.unlink()
            elif path.exists():
                shutil.rmtree(path)
        shutil.copytree(source, temporary)
        if target.is_symlink() or target.exists():
            target.rename(backup)
        try:
            temporary.rename(target)
        except OSError:
            if backup.is_symlink() or backup.exists():
                backup.rename(target)
            raise
        if backup.is_symlink() or backup.is_file():
            backup.unlink()
        elif backup.exists():
            shutil.rmtree(backup)
        return True, str(target)
    except OSError as exc:
        return False, str(exc)


def _dbus_call(method: str, reply_type: str):
    import gi

    gi.require_version("Gio", "2.0")
    from gi.repository import Gio, GLib

    bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    reply = bus.call_sync(
        "org.gnome.Shell", "/org/gnome/Shell", "org.gnome.Shell.Extensions",
        method, GLib.Variant("(s)", (EXTENSION_UUID,)),
        GLib.VariantType(reply_type), Gio.DBusCallFlags.NONE, 2000, None,
    )
    return reply.unpack()[0]


def _dbus_info() -> dict | None:
    """GetExtensionInfo, or None when the Shell D-Bus API is unavailable."""
    try:
        return _dbus_call("GetExtensionInfo", "(a{sv})")
    except Exception:  # noqa: BLE001 - no Shell, or Flatpak without permission
        return None


def _dbus_enable() -> bool:
    return bool(_dbus_call("EnableExtension", "(b)"))


def _in_flatpak() -> bool:
    return Path("/.flatpak-info").is_file()


def _shell_settings():
    import gi

    gi.require_version("Gio", "2.0")
    from gi.repository import Gio

    source = Gio.SettingsSchemaSource.get_default()
    if source is None or source.lookup("org.gnome.shell", True) is None:
        return None
    return Gio.Settings.new("org.gnome.shell")


def queued_for_login() -> bool:
    if _in_flatpak():
        return False
    settings = _shell_settings()
    return settings is not None and EXTENSION_UUID in settings.get_strv("enabled-extensions")


def queue_for_login() -> bool:
    """Ask GNOME Shell to enable the extension at the next login."""

    if _in_flatpak():
        # The sandbox cannot write the host's dconf database. The caller
        # reports "pending" and asks the user to enable after logging back in.
        return False
    settings = _shell_settings()
    if settings is None:
        return False
    enabled = list(settings.get_strv("enabled-extensions"))
    if EXTENSION_UUID not in enabled:
        enabled.append(EXTENSION_UUID)
        if not settings.set_strv("enabled-extensions", enabled):
            return False
    disabled = [uuid for uuid in settings.get_strv("disabled-extensions") if uuid != EXTENSION_UUID]
    settings.set_strv("disabled-extensions", disabled)
    settings.sync()
    return True


def state() -> str:
    """One of: active, enabled, disabled, pending, queued, not-installed,
    missing-tool, unknown."""

    executable = shutil.which("gnome-extensions")
    if executable is not None:
        try:
            result = subprocess.run([executable, "info", EXTENSION_UUID],
                                    capture_output=True, text=True, timeout=3,
                                    check=False)
        except (OSError, subprocess.SubprocessError):
            result = None
        if result is not None:
            if result.returncode != 0:
                # The Shell has not seen it yet: freshly installed, or not installed.
                if installed_path() is None:
                    return "not-installed"
                return "queued" if queued_for_login() else "pending"
            output = result.stdout.upper().replace(" ", "")
            if "STATE:ACTIVE" in output:
                return "active"
            if "STATE:ENABLED" in output or "ENABLED:YES" in output:
                return "enabled"
            return "disabled"

    # Flatpak has no gnome-extensions CLI; ask the Shell directly.
    info = _dbus_info()
    if info is not None:
        if not info:
            return "pending" if installed_path() is not None else "not-installed"
        if info.get("state") == 1:
            return "active"
        if info.get("enabled"):
            return "enabled"
        return "disabled"
    if executable is None:
        return "missing-tool" if installed_path() is None else "pending"
    return "unknown"


def enable() -> str:
    """Enable now if the Shell knows the extension, otherwise at next login."""

    executable = shutil.which("gnome-extensions")
    if executable:
        try:
            result = subprocess.run([executable, "enable", EXTENSION_UUID],
                                    capture_output=True, timeout=5, check=False)
            if result.returncode == 0:
                return "enabled"
        except (OSError, subprocess.SubprocessError):
            pass

    if _dbus_info() is not None:
        try:
            if _dbus_enable():
                return "enabled"
        except Exception:  # noqa: BLE001 - fall back to the login queue
            pass

    if _in_flatpak():
        # Shell has not seen a freshly installed extension yet. It cannot be
        # enabled until the next login; the UI says so.
        return "pending" if installed_path() is not None else "failed"
    return "queued" if queue_for_login() else "failed"
