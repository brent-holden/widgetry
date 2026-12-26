from __future__ import annotations

import os
import subprocess

import pytest
from pathlib import Path

PROJECT = Path(__file__).resolve().parents[1]
VERSION = (PROJECT / "VERSION").read_text(encoding="utf-8").strip()
UUID = "widgetry@brent-holden.github.io"


def _env(home: Path, data: Path, config: Path, fake_bin: Path) -> dict[str, str]:
    env = os.environ.copy()
    env.update(
        {
            "HOME": str(home),
            "XDG_DATA_HOME": str(data),
            "XDG_CONFIG_HOME": str(config),
            "PATH": f"{fake_bin}:{env.get('PATH', '')}",
        }
    )
    return env


def _fake_gnome_extensions(fake_bin: Path, body: str = "exit 0") -> None:
    fake_bin.mkdir(parents=True, exist_ok=True)
    fake = fake_bin / "gnome-extensions"
    fake.write_text(f"#!/bin/sh\n{body}\n", encoding="utf-8")
    fake.chmod(0o755)


def test_user_local_install_and_uninstall(tmp_path):
    home = tmp_path / "home"
    data = tmp_path / "data"
    config = tmp_path / "config"
    fake_bin = tmp_path / "bin"
    for directory in (home, data, config, fake_bin):
        directory.mkdir(parents=True)
    # Keep the test away from the real session's extension manager.
    _fake_gnome_extensions(fake_bin)
    # A pre-GJS install holds only our package, so it is safe to remove.
    legacy = home / ".local" / "lib" / "widgetry" / "widgetry"
    legacy.mkdir(parents=True)
    (legacy / "old.py").write_text("# old\n", encoding="utf-8")
    env = _env(home, data, config, fake_bin)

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
    editor_launcher = home / ".local" / "bin" / "widgetry-editor"
    assert launcher.is_file()
    assert editor_launcher.is_file()
    # The GJS CLI is the `widgetry` command, with its own version source.
    assert (data / "widgetry" / "cli" / "cli.js").is_file()
    assert (data / "widgetry" / "VERSION").read_text(encoding="utf-8").strip() == VERSION
    # The Python editor stays installed and reachable for now.
    assert (data / "widgetry" / "python" / "widgetry" / "__main__.py").is_file()
    assert not (home / ".local" / "lib" / "widgetry").exists()
    # --no-extension leaves no extension files for `widgetry gui` to queue.
    assert not (data / "gnome-shell" / "extensions" / UUID).exists()

    version = subprocess.run(
        [str(launcher), "--version"],
        env=env,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )
    assert version.returncode == 0, version.stderr
    assert f"Widgetry {VERSION}" in version.stdout
    editor_version = subprocess.run(
        [str(editor_launcher), "--version"],
        env=env,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )
    assert editor_version.returncode == 0, editor_version.stderr
    assert "Widgetry" in editor_version.stdout
    desktop = (data / "applications/io.github.brent_holden.Widgetry.desktop").read_text(
        encoding="utf-8")
    # --no-extension must not point the app grid at a GJS gui with no
    # extension behind it; it opens the retained Python editor instead.
    assert "Exec=widgetry-editor" in desktop
    assert "Exec=widgetry gui" not in desktop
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
    assert not editor_launcher.exists()
    assert not (data / "widgetry" / "cli").exists()
    assert not (data / "widgetry" / "python").exists()
    assert not (data / "widgetry" / "VERSION").exists()
    assert config_file.read_text(encoding="utf-8") == '{"keep": true}\n'


def test_full_install_desktop_entry_launches_the_gjs_gui(tmp_path):
    home = tmp_path / "home"
    data = tmp_path / "data"
    config = tmp_path / "config"
    fake_bin = tmp_path / "bin"
    for directory in (home, data, config):
        directory.mkdir(parents=True)
    _fake_gnome_extensions(fake_bin)
    env = _env(home, data, config, fake_bin)
    env["GSETTINGS_BACKEND"] = "keyfile"
    result = subprocess.run(
        [str(PROJECT / "install.sh")],
        env=env,
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    desktop = (data / "applications/io.github.brent_holden.Widgetry.desktop").read_text(
        encoding="utf-8")
    assert "Exec=widgetry gui" in desktop
    assert (data / "gnome-shell" / "extensions" / UUID / "metadata.json").is_file()


def test_install_requires_the_soup_typelib(tmp_path):
    home = tmp_path / "home"
    data = tmp_path / "data"
    config = tmp_path / "config"
    fake_bin = tmp_path / "bin"
    for directory in (home, data, config, fake_bin):
        directory.mkdir(parents=True)
    # `command -v gjs` succeeds, but importing Soup fails. Record the probe so
    # the failure is tied to the Soup typelib check, not a generic gjs error.
    gjs_log = tmp_path / "gjs.log"
    fake_gjs = fake_bin / "gjs"
    fake_gjs.write_text(
        "#!/bin/sh\n"
        'printf \'%s\\n\' "$*" >> "$GJS_LOG"\n'
        'if [ "$1" = "-c" ]; then exit 1; fi\n'
        "exit 0\n",
        encoding="utf-8",
    )
    fake_gjs.chmod(0o755)
    env = _env(home, data, config, fake_bin)
    env["GJS_LOG"] = str(gjs_log)
    result = subprocess.run(
        [str(PROJECT / "install.sh"), "--no-extension"],
        env=env,
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    assert result.returncode == 1
    assert "Soup 3" in result.stderr
    assert "dnf install libsoup3" in result.stderr
    assert "apt install gir1.2-soup-3.0" in result.stderr
    assert "Soup" in gjs_log.read_text(encoding="utf-8")
    # The installer must fail before writing anything.
    assert not (home / ".local" / "bin" / "widgetry").exists()
    assert not (data / "widgetry" / "cli").exists()
    assert not (data / "applications" / "io.github.brent_holden.Widgetry.desktop").exists()


def test_install_leaves_a_legacy_lib_with_foreign_files(tmp_path):
    home = tmp_path / "home"
    data = tmp_path / "data"
    config = tmp_path / "config"
    fake_bin = tmp_path / "bin"
    for directory in (home, data, config):
        directory.mkdir(parents=True)
    _fake_gnome_extensions(fake_bin)
    legacy = home / ".local" / "lib" / "widgetry"
    (legacy / "widgetry").mkdir(parents=True)
    (legacy / "widgetry" / "old.py").write_text("# old\n", encoding="utf-8")
    (legacy / "notes.txt").write_text("keep me\n", encoding="utf-8")
    result = subprocess.run(
        [str(PROJECT / "install.sh"), "--no-extension"],
        env=_env(home, data, config, fake_bin),
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    assert (legacy / "notes.txt").read_text(encoding="utf-8") == "keep me\n"
    assert (legacy / "widgetry" / "old.py").is_file()


def test_user_install_discovers_version_from_its_own_layout(tmp_path):
    home = tmp_path / "home"
    data = tmp_path / "data"
    config = tmp_path / "config"
    fake_bin = tmp_path / "bin"
    for directory in (home, data, config, fake_bin):
        directory.mkdir(parents=True)
    _fake_gnome_extensions(fake_bin)
    env = _env(home, data, config, fake_bin)
    installed = subprocess.run(
        [str(PROJECT / "install.sh"), "--no-extension"],
        env=env,
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    assert installed.returncode == 0, installed.stderr

    # A sentinel proves the launcher reads the installed file, not the
    # checkout's VERSION.
    (data / "widgetry" / "VERSION").write_text("9.8.7-user\n", encoding="utf-8")
    version = subprocess.run(
        [str(home / ".local" / "bin" / "widgetry"), "--version"],
        env=env,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )
    assert version.returncode == 0, version.stderr
    assert version.stdout.strip() == "Widgetry 9.8.7-user"


def test_extension_install_and_uninstall(tmp_path):
    data = tmp_path / "data"
    fake_bin = tmp_path / "bin"
    data.mkdir()
    fake_bin.mkdir()
    _fake_gnome_extensions(fake_bin)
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
    _fake_gnome_extensions(fake_bin, "exit 1")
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


@pytest.mark.skipif(not _has_shell_schema(), reason="needs GNOME Shell's org.gnome.shell schema")
def test_full_install_queues_a_fresh_extension_for_next_login(tmp_path):
    home = tmp_path / "home"
    data = tmp_path / "data"
    config = tmp_path / "config"
    fake_bin = tmp_path / "bin"
    for directory in (home, data, config, fake_bin):
        directory.mkdir(parents=True)
    # The running Shell does not know the freshly installed extension yet.
    _fake_gnome_extensions(fake_bin, "exit 1")
    env = _env(home, data, config, fake_bin)
    env["GSETTINGS_BACKEND"] = "keyfile"
    result = subprocess.run(
        [str(PROJECT / "install.sh")],
        env=env,
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    desktop = (data / "applications/io.github.brent_holden.Widgetry.desktop").read_text(
        encoding="utf-8")
    assert "Exec=widgetry gui" in desktop
    assert (data / "gnome-shell" / "extensions" / UUID / "metadata.json").is_file()
    assert "log out and back in" in result.stdout

    read_settings = (
        "import gi; gi.require_version('Gio', '2.0');"
        "from gi.repository import Gio;"
        "s = Gio.Settings.new('org.gnome.shell');"
        "print('enabled=' + ','.join(s.get_strv('enabled-extensions')));"
        "print('disabled=' + ','.join(s.get_strv('disabled-extensions')))"
    )
    values = subprocess.run(
        ["python3", "-c", read_settings],
        env=env,
        capture_output=True,
        text=True,
        timeout=20,
        check=True,
    ).stdout.splitlines()
    enabled = next(line[8:] for line in values if line.startswith("enabled=")).split(",")
    disabled = next(line[9:] for line in values if line.startswith("disabled=")).split(",")
    assert enabled.count(UUID) == 1
    assert UUID not in disabled


def test_enable_auto_reports_a_clean_queue_error(tmp_path):
    home = tmp_path / "home"
    config = tmp_path / "config"
    fake_bin = tmp_path / "bin"
    empty_data_dirs = tmp_path / "empty-data-dirs"
    empty_data_home = tmp_path / "empty-data-home"
    for directory in (home, config, fake_bin, empty_data_dirs, empty_data_home):
        directory.mkdir(parents=True)
    _fake_gnome_extensions(fake_bin, "exit 1")
    env = os.environ.copy()
    env.update(
        {
            "HOME": str(home),
            "XDG_CONFIG_HOME": str(config),
            "XDG_DATA_HOME": str(empty_data_home),
            "XDG_DATA_DIRS": str(empty_data_dirs),
            "GSETTINGS_BACKEND": "keyfile",
            "PATH": f"{fake_bin}:{env.get('PATH', '')}",
        }
    )
    result = subprocess.run(
        [str(PROJECT / "scripts" / "widgetry-extension.sh"), "enable-auto"],
        env=env,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )
    assert result.returncode == 1
    assert result.stdout == ""
    assert "Could not queue the extension for next login" in result.stderr
    assert "org.gnome.shell schema is not installed" in result.stderr
    assert "printerrln" not in result.stderr
    assert "ReferenceError" not in result.stderr
    assert "Traceback" not in result.stderr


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
