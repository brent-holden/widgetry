"""Find and enable the Widgetry GNOME Shell extension.

The extension may be installed per user (install.sh) or for everyone by a
distribution package. GNOME Shell only discovers newly installed extensions
at login, so "installed but not yet seen by the Shell" is a normal state
right after installing a package.
"""

from __future__ import annotations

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


def _shell_settings():
    import gi

    gi.require_version("Gio", "2.0")
    from gi.repository import Gio

    source = Gio.SettingsSchemaSource.get_default()
    if source is None or source.lookup("org.gnome.shell", True) is None:
        return None
    return Gio.Settings.new("org.gnome.shell")


def queued_for_login() -> bool:
    settings = _shell_settings()
    return settings is not None and EXTENSION_UUID in settings.get_strv("enabled-extensions")


def queue_for_login() -> bool:
    """Ask GNOME Shell to enable the extension at the next login."""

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
    if executable is None:
        return "missing-tool" if installed_path() is None else "pending"
    try:
        result = subprocess.run([executable, "info", EXTENSION_UUID], capture_output=True,
                                text=True, timeout=3, check=False)
    except (OSError, subprocess.SubprocessError):
        return "unknown"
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
    return "queued" if queue_for_login() else "failed"
