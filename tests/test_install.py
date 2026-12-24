from __future__ import annotations

import os
import subprocess

import pytest
from pathlib import Path

from widgetry import __version__

PROJECT = Path(__file__).resolve().parents[1]


def test_user_local_install_and_uninstall(tmp_path):
    home = tmp_path / "home"
    data = tmp_path / "data"
    config = tmp_path / "config"
    fake_bin = tmp_path / "bin"
    for directory in (home, data, config, fake_bin):
        directory.mkdir(parents=True)
    # Keep the test away from the real session's extension manager.
    fake_extensions = fake_bin / "gnome-extensions"
    fake_extensions.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    fake_extensions.chmod(0o755)
    env = os.environ.copy()
    env.update(
        {
            "HOME": str(home),
            "XDG_DATA_HOME": str(data),
            "XDG_CONFIG_HOME": str(config),
            "PATH": f"{fake_bin}:{env.get('PATH', '')}",
        }
    )

    installed = subprocess.run(
        [str(PROJECT / "install.sh"), "--no-extension"],
        env=env,
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    assert installed.returncode == 0, installed.stderr
    launcher = home / ".local" / "bin" / "widgetry"
    assert launcher.is_file()
    version = subprocess.run(
        [str(launcher), "--version"],
        env=env,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )
    assert version.returncode == 0, version.stderr
    assert f"Widgetry {__version__}" in version.stdout
    assert (data / "applications/io.github.brent_holden.Widgetry.desktop").is_file()
    assert (data / "icons/hicolor/scalable/apps/io.github.brent_holden.Widgetry.svg").is_file()

    config_file = config / "widgetry" / "config.json"
    config_file.parent.mkdir(parents=True)
    config_file.write_text('{"keep": true}\n', encoding="utf-8")
    removed = subprocess.run(
        [str(PROJECT / "install.sh"), "--uninstall"],
        env=env,
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    assert removed.returncode == 0, removed.stderr
    assert not launcher.exists()
    assert config_file.read_text(encoding="utf-8") == '{"keep": true}\n'


def test_extension_install_and_uninstall(tmp_path):
    data = tmp_path / "data"
    fake_bin = tmp_path / "bin"
    data.mkdir()
    fake_bin.mkdir()
    fake_extensions = fake_bin / "gnome-extensions"
    fake_extensions.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    fake_extensions.chmod(0o755)
    env = os.environ.copy()
    env.update(
        {
            "HOME": str(tmp_path / "home"),
            "XDG_DATA_HOME": str(data),
            "PATH": f"{fake_bin}:{env.get('PATH', '')}",
        }
    )
    (tmp_path / "home").mkdir()
    script = PROJECT / "scripts" / "widgetry-extension.sh"
    installed = subprocess.run(
        [str(script), "install"],
        env=env,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )
    assert installed.returncode == 0, installed.stderr
    destination = (
        data / "gnome-shell" / "extensions" / "widgetry@brent-holden.github.io"
    )
    assert (destination / "metadata.json").is_file()
    assert (destination / "extension.js").is_file()
    from test_packaging import manifest

    installed = {str(path.relative_to(destination)) for path in destination.rglob("*") if path.is_file()}
    assert installed == manifest()
    assert (destination / "stylesheet.css").is_file()
    removed = subprocess.run(
        [str(script), "uninstall"],
        env=env,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )
    assert removed.returncode == 0, removed.stderr
    assert not destination.exists()


def _has_shell_schema() -> bool:
    import gi

    gi.require_version("Gio", "2.0")
    from gi.repository import Gio

    source = Gio.SettingsSchemaSource.get_default()
    return source is not None and source.lookup("org.gnome.shell", True) is not None


@pytest.mark.skipif(not _has_shell_schema(), reason="needs GNOME Shell's org.gnome.shell schema")
def test_enable_auto_queues_once_for_next_login(tmp_path):
    home = tmp_path / "home"
    config = tmp_path / "config"
    fake_bin = tmp_path / "bin"
    for directory in (home, config, fake_bin):
        directory.mkdir(parents=True)
    # Simulate a running shell that has not discovered the new extension yet.
    fake_extensions = fake_bin / "gnome-extensions"
    fake_extensions.write_text("#!/bin/sh\nexit 1\n", encoding="utf-8")
    fake_extensions.chmod(0o755)
    env = os.environ.copy()
    env.update(
        {
            "HOME": str(home),
            "XDG_CONFIG_HOME": str(config),
            "GSETTINGS_BACKEND": "keyfile",
            "PATH": f"{fake_bin}:{env.get('PATH', '')}",
        }
    )
    script = PROJECT / "scripts" / "widgetry-extension.sh"
    for _ in range(2):
        result = subprocess.run(
            [str(script), "enable-auto"],
            env=env,
            capture_output=True,
            text=True,
            timeout=20,
            check=False,
        )
        assert result.returncode == 0, result.stderr
        assert "log out and back in" in result.stdout

    read_settings = (
        "import gi; gi.require_version('Gio', '2.0');"
        "from gi.repository import Gio;"
        "print('\\n'.join(Gio.Settings.new('org.gnome.shell')"
        ".get_strv('enabled-extensions')))"
    )
    values = subprocess.run(
        ["python3", "-c", read_settings],
        env=env,
        capture_output=True,
        text=True,
        timeout=20,
        check=True,
    ).stdout.splitlines()
    assert values.count("widgetry@brent-holden.github.io") == 1

def _script_copy(tmp_path):
    """A throwaway checkout: the script finds gnome-extension/ next to itself."""
    import shutil

    repo = tmp_path / "repo"
    (repo / "scripts").mkdir(parents=True)
    shutil.copy(PROJECT / "scripts" / "widgetry-extension.sh", repo / "scripts")
    shutil.copytree(PROJECT / "gnome-extension", repo / "gnome-extension")
    (repo / "packaging").mkdir()
    shutil.copy(PROJECT / "packaging" / "extension-files.txt", repo / "packaging")
    return repo


def _run_install(repo, data):
    env = {**os.environ, "HOME": str(data.parent / "home"), "XDG_DATA_HOME": str(data)}
    return subprocess.run([str(repo / "scripts" / "widgetry-extension.sh"), "install"], env=env,
                          capture_output=True, text=True, timeout=20, check=False)


def test_install_through_a_symlink_to_the_checkout_keeps_the_source(tmp_path):
    repo = _script_copy(tmp_path)
    before = sorted(str(p.relative_to(repo)) for p in (repo / "gnome-extension").rglob("*"))
    data = tmp_path / "data"
    extensions = data / "gnome-shell" / "extensions"
    extensions.mkdir(parents=True)
    (extensions / "widgetry@brent-holden.github.io").symlink_to(repo / "gnome-extension")
    result = _run_install(repo, data)
    assert result.returncode == 0, result.stderr
    assert "already points at" in result.stdout
    after = sorted(str(p.relative_to(repo)) for p in (repo / "gnome-extension").rglob("*"))
    assert after == before and (repo / "gnome-extension" / "lib" / "stats.js").is_file()


def test_install_refuses_a_symlink_elsewhere(tmp_path):
    repo = _script_copy(tmp_path)
    other = tmp_path / "other"
    other.mkdir()
    (other / "keep.js").write_text("// keep\n")
    data = tmp_path / "data"
    extensions = data / "gnome-shell" / "extensions"
    extensions.mkdir(parents=True)
    (extensions / "widgetry@brent-holden.github.io").symlink_to(other)
    result = _run_install(repo, data)
    assert result.returncode == 1 and "Refusing" in result.stderr
    assert (other / "keep.js").read_text() == "// keep\n"


def test_install_replaces_a_0_3_flat_install(tmp_path):
    repo = _script_copy(tmp_path)
    data = tmp_path / "data"
    dest = data / "gnome-shell" / "extensions" / "widgetry@brent-holden.github.io"
    dest.mkdir(parents=True)
    for name in ("metadata.json", "extension.js", "stats.js", "render.js"):
        (dest / name).write_text("old")
    result = _run_install(repo, data)
    assert result.returncode == 0, result.stderr
    assert not (dest / "stats.js").exists() and (dest / "lib" / "stats.js").is_file()
    assert (dest / "extension.js").read_text() == (repo / "gnome-extension" / "extension.js").read_text()
    assert not [p for p in dest.parent.iterdir() if p.name.startswith(".")]
