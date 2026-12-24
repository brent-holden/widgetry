from __future__ import annotations

import json
import subprocess
from pathlib import Path

from widgetry import EXTENSION_UUID, shell

PROJECT = Path(__file__).resolve().parents[1]
FLATPAK = PROJECT / "packaging" / "flatpak"


def test_flatpak_manifest_is_scoped_to_our_extension():
    manifest = json.loads((FLATPAK / "io.github.brent_holden.Widgetry.json").read_text())
    assert manifest["app-id"] == "io.github.brent_holden.Widgetry"
    assert manifest["runtime"] == "org.gnome.Platform"
    permissions = manifest["finish-args"]
    own_extension = (
        f"--filesystem=xdg-data/gnome-shell/extensions/{EXTENSION_UUID}:create"
    )
    assert own_extension in permissions
    assert "--talk-name=org.gnome.Shell" in permissions
    # No blanket host command execution or host filesystem access.
    assert not any("org.freedesktop.Flatpak" in item for item in permissions)
    assert not any(item in ("--filesystem=host", "--filesystem=home") for item in permissions)


def test_flatpak_scripts_have_valid_syntax():
    for path in (PROJECT / "packaging" / "build-flatpak.sh",
                 FLATPAK / "widgetry-launcher"):
        result = subprocess.run(["bash", "-n", str(path)], capture_output=True,
                                text=True, check=False)
        assert result.returncode == 0, f"{path}: {result.stderr}"


def test_flatpak_installs_bundled_extension_without_downgrading(
        tmp_path, monkeypatch):
    source = tmp_path / "bundled"
    source.mkdir()
    (source / "metadata.json").write_text('{"version": 5}')
    (source / "extension.js").write_text("// bundled")
    monkeypatch.setattr(shell, "bundled_extension_path", lambda: source)
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path / "data"))

    installed, path = shell.install_extension()
    target = tmp_path / "data" / "gnome-shell" / "extensions" / EXTENSION_UUID
    assert installed, path
    assert Path(path) == target
    assert (target / "extension.js").read_text() == "// bundled"

    # A newer user-installed extension is left alone.
    (target / "metadata.json").write_text('{"version": 6}')
    (source / "metadata.json").write_text('{"version": 5}')
    installed, message = shell.install_extension()
    assert not installed and "newer" in message
    assert json.loads((target / "metadata.json").read_text())["version"] == 6


def test_shell_state_prefers_dbus_and_knows_pending(monkeypatch):
    monkeypatch.setattr(shell.shutil, "which", lambda _name: None)
    monkeypatch.setattr(shell, "_dbus_info", lambda: {"state": 1})
    assert shell.state() == "active"
    monkeypatch.setattr(shell, "_dbus_info", lambda: {"state": 2, "enabled": True})
    assert shell.state() == "enabled"
    monkeypatch.setattr(shell, "_dbus_info", lambda: {})
    monkeypatch.setattr(shell, "installed_path", lambda: Path("/tmp/extension"))
    assert shell.state() == "pending"
    monkeypatch.setattr(shell, "installed_path", lambda: None)
    assert shell.state() == "not-installed"


def test_enable_uses_shell_dbus(monkeypatch):
    monkeypatch.setattr(shell.shutil, "which", lambda _name: None)
    monkeypatch.setattr(shell, "_dbus_info", lambda: {"state": 2})
    monkeypatch.setattr(shell, "_dbus_enable", lambda: True)
    assert shell.enable() == "enabled"