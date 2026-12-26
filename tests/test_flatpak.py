from __future__ import annotations

import json
import os
import shutil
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


def test_flatpak_ships_the_gjs_cli_and_retained_python():
    manifest = json.loads((FLATPAK / "io.github.brent_holden.Widgetry.json").read_text())
    commands = "\n".join(manifest["modules"][0]["build-commands"])
    assert "/app/share/widgetry/cli" in commands
    assert "VERSION" in commands
    # Coexistence: the Python app files stay for the retained editor/tests.
    assert "cp -r widgetry /app/share/widgetry/" in commands
    assert "/app/bin/widgetry-editor" in commands
    launcher = (FLATPAK / "widgetry-launcher").read_text()
    assert "gjs -m /app/share/widgetry/cli/cli.js" in launcher
    assert "WIDGETRY_BUNDLED_EXTENSION=/app/share/widgetry/extension" in launcher
    assert "WIDGETRY_FLATPAK=1" in launcher
    assert "python3 -m widgetry" not in launcher
    editor = (FLATPAK / "widgetry-editor-launcher").read_text()
    assert "PYTHONPATH=/app/share/widgetry" in editor
    assert "python3 -m widgetry" in editor


def test_flatpak_editor_launcher_executes_the_retained_python_editor(tmp_path):
    fake_bin = tmp_path / "bin"
    fake_bin.mkdir()
    args_log = tmp_path / "python-args.log"
    path_log = tmp_path / "python-path.log"
    fake_python = fake_bin / "python3"
    fake_python.write_text(
        "#!/bin/sh\n"
        'printf \'%s\\n\' "$*" > "$PYTHON_ARGS_LOG"\n'
        'printf \'%s\' "$PYTHONPATH" > "$PYTHON_PATH_LOG"\n',
        encoding="utf-8",
    )
    fake_python.chmod(0o755)
    env = {
        "PATH": str(fake_bin),
        "HOME": str(tmp_path),
        "PYTHON_ARGS_LOG": str(args_log),
        "PYTHON_PATH_LOG": str(path_log),
    }
    result = subprocess.run(
        ["/bin/sh", str(FLATPAK / "widgetry-editor-launcher"), "--version"],
        env=env,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    assert args_log.read_text(encoding="utf-8").split() == [
        "-m", "widgetry", "--version",
    ]
    assert path_log.read_text(encoding="utf-8") == "/app/share/widgetry"


def test_flatpak_layout_discovers_version_from_app_share(tmp_path):
    app = tmp_path / "app" / "share" / "widgetry"
    cli = app / "cli"
    cli.mkdir(parents=True)
    for source in (PROJECT / "cli").glob("*.js"):
        shutil.copy2(source, cli / source.name)
    # A sentinel proves the CLI reads the Flatpak layout's VERSION rather than
    # falling back to the checkout.
    (app / "VERSION").write_text("9.8.7-flatpak\n", encoding="utf-8")
    home = tmp_path / "home"
    data = tmp_path / "data"
    config = tmp_path / "config"
    data_dirs = tmp_path / "data-dirs"
    for directory in (home, data, config, data_dirs):
        directory.mkdir()
    env = {
        **os.environ,
        "HOME": str(home),
        "XDG_DATA_HOME": str(data),
        "XDG_CONFIG_HOME": str(config),
        "XDG_DATA_DIRS": str(data_dirs),
        "WIDGETRY_NO_HOST_ACCESS": "1",
        "WIDGETRY_WEATHER_OFFLINE": "1",
    }
    result = subprocess.run(
        ["gjs", "-m", str(cli / "cli.js"), "--version"],
        env=env,
        cwd=tmp_path,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == "Widgetry 9.8.7-flatpak"


def test_flatpak_scripts_have_valid_syntax():
    for path in (PROJECT / "packaging" / "build-flatpak.sh",
                 FLATPAK / "widgetry-launcher",
                 FLATPAK / "widgetry-editor-launcher"):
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
