from __future__ import annotations

import json
import os
import shutil
import subprocess
import zipfile
from pathlib import Path

import pytest

from widgetry import EXTENSION_UUID, __version__, shell
from widgetry import providers as pv
from widgetry.stats import parse_apt_updates, parse_pacman_updates

PROJECT = Path(__file__).resolve().parents[1]


def test_stage_lays_out_a_system_install(tmp_path):
    subprocess.run([str(PROJECT / "packaging" / "stage.sh"), str(tmp_path)], check=True)
    root = tmp_path / "usr"
    assert os.access(root / "bin" / "widgetry", os.X_OK)
    assert (root / "share" / "widgetry" / "widgetry" / "cli.py").is_file()
    extension = root / "share" / "gnome-shell" / "extensions" / EXTENSION_UUID
    shipped = {str(path.relative_to(extension)) for path in extension.rglob("*")
               if path.is_file()}
    assert shipped == manifest()
    assert {"extension.js", "lib/render.js", "lib/config.js", "shell/desktop.js"} <= shipped
    for name in ("applications/io.github.brent_holden.Widgetry.desktop",
                 "metainfo/io.github.brent_holden.Widgetry.metainfo.xml",
                 "icons/hicolor/scalable/apps/io.github.brent_holden.Widgetry.svg",
                 "licenses/widgetry/LICENSE", "doc/widgetry/README.md"):
        assert (root / "share" / name).is_file(), name
    assert not list(tmp_path.rglob("__pycache__"))


def manifest() -> set[str]:
    """packaging/extension-files.txt: every file the extension ships."""
    lines = (PROJECT / "packaging" / "extension-files.txt").read_text().splitlines()
    return {line for line in lines if line and not line.startswith("#")}


def test_version_file_matches_extension():
    version = (PROJECT / "VERSION").read_text().strip()
    assert version == "0.9.0"
    source = (PROJECT / "gnome-extension" / "lib" / "version.js").read_text()
    assert f"export const VERSION = '{version}';" in source


def test_version_consumers_use_the_shared_source():
    version = (PROJECT / "VERSION").read_text().strip()
    weather = (PROJECT / "gnome-extension" / "lib" / "weather.js").read_text()
    assert "from './version.js'" in weather
    assert "`Widgetry/${VERSION} (GNOME Shell extension)`" in weather
    assert "0.8.3" not in weather
    layouts = (PROJECT / "gnome-extension" / "lib" / "layouts.js").read_text()
    assert "from './version.js'" in layouts
    assert "generator: `Widgetry ${APP_VERSION}`" in layouts
    editor = (PROJECT / "gnome-extension" / "prefs" / "editor.js").read_text()
    assert "from '../lib/version.js'" in editor
    assert "version: VERSION" in editor
    assert version == "0.9.0"


def test_manifest_lists_the_new_shared_libraries():
    assert {"lib/layouts.js", "lib/conky.js", "lib/python.js", "lib/version.js"} <= manifest()


def test_manifest_lists_every_extension_file():
    source = PROJECT / "gnome-extension"
    files = {str(path.relative_to(source)) for path in source.rglob("*") if path.is_file()}
    # A new file must be listed (or it would silently not ship), and a listed
    # file must exist.
    assert files == manifest()


def test_extension_zip_allow_list(tmp_path):
    if shutil.which("gnome-extensions") is None:
        pytest.skip("gnome-extensions is not installed")
    result = subprocess.run([str(PROJECT / "scripts" / "make-zip.sh")], capture_output=True, text=True,
                            env={**os.environ, "WIDGETRY_ZIP_DIR": str(tmp_path)}, timeout=60, check=False)
    assert result.returncode == 0, result.stderr
    path = Path(result.stdout.strip().splitlines()[-1])
    assert path == tmp_path / f"{EXTENSION_UUID}.shell-extension.zip"
    names = zipfile.ZipFile(path).namelist()
    assert {name for name in names if name.endswith("/")} <= {"lib/", "shell/", "prefs/"}
    files = {name for name in names if not name.endswith("/")}
    assert files == manifest()
    assert not [name for name in names
                if "__pycache__" in name or name.startswith("tests/") or name.split("/")[-1].startswith(".")]
    metadata = json.loads(zipfile.ZipFile(path).read("metadata.json"))
    assert metadata["uuid"] == EXTENSION_UUID


def test_staged_launcher_runs(tmp_path):
    subprocess.run([str(PROJECT / "packaging" / "stage.sh"), str(tmp_path)], check=True)
    env = {**os.environ, "PYTHONPATH": str(tmp_path / "usr" / "share" / "widgetry")}
    result = subprocess.run(["python3", "-m", "widgetry", "--version"], env=env,
                            capture_output=True, text=True, check=False, cwd=tmp_path)
    assert result.returncode == 0 and f"Widgetry {__version__}" in result.stdout


def test_package_versions_follow_the_app():
    spec = (PROJECT / "packaging" / "widgetry.spec").read_text()
    pkgbuild = (PROJECT / "packaging" / "arch" / "PKGBUILD").read_text()
    metadata = json.loads((PROJECT / "gnome-extension" / "metadata.json").read_text())
    assert "%{widgetry_version}" in spec and "pkgver=@VERSION@" in pkgbuild
    # The RPM's GNOME Shell range must match the extension's declared versions.
    newest = max(int(version) for version in metadata["shell-version"])
    oldest = min(int(version) for version in metadata["shell-version"])
    assert f"gnome-shell >= {oldest} with gnome-shell < {newest + 1}" in spec
    deb = (PROJECT / "packaging" / "build-deb.sh").read_text()
    assert f"gnome-shell (>= {oldest}), gnome-shell (<< {newest + 1})" in deb
    assert f"'gnome-shell>=1:{oldest}' 'gnome-shell<1:{newest + 1}'" in pkgbuild


# -- System update sources ------------------------------------------------
def test_apt_and_pacman_parsers():
    apt = ("Listing...\n"
           "firefox/noble-updates 133.0 amd64 [upgradable from: 132.0]\n"
           "libc6/noble-security 2.39-0ubuntu8.4 amd64 [upgradable from: 2.39-0ubuntu8.3]\n")
    assert parse_apt_updates(apt) == 2 and parse_apt_updates("Listing...\n") == 0
    assert parse_pacman_updates("linux 6.17.1-1 -> 6.17.2-1\nmesa 25.2-1 -> 25.2-2\n") == 2


class Runner:
    def __init__(self, table):
        self.table, self.calls = table, []

    def __call__(self, argv, timeout):
        self.calls.append(argv[0])
        return self.table.get(argv[0], (-1, ""))


def test_system_updates_falls_through_missing_tools(tmp_path, monkeypatch):
    monkeypatch.setattr(pv, "DNF_SYSTEM_CACHE", tmp_path / "missing")
    apt = Runner({"apt": (0, "x/y 1 all [upgradable from: 0]\n")})
    assert pv.system_updates(apt) == (1, "apt") and apt.calls == ["dnf5", "apt"]
    pacman = Runner({"pacman": (1, "")})  # nothing out of date
    assert pv.system_updates(pacman) == (0, "pacman")
    broken_dnf = Runner({"dnf5": (1, ""), "apt": (0, "")})  # dnf exists but failed: stop
    assert pv.system_updates(broken_dnf) == (None, "dnf") and broken_dnf.calls == ["dnf5"]
    assert pv.system_updates(Runner({})) == (None, None)


# -- Extension detection --------------------------------------------------
def test_extension_dirs_cover_user_and_system(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("XDG_DATA_DIRS", f"{tmp_path / 'local'}:{tmp_path / 'usr'}")
    dirs = shell.extension_dirs()
    assert dirs[0] == tmp_path / "home" / "gnome-shell" / "extensions" / EXTENSION_UUID
    assert len(dirs) == 3
    assert shell.installed_path() is None
    system = tmp_path / "usr" / "gnome-shell" / "extensions" / EXTENSION_UUID
    system.mkdir(parents=True)
    (system / "metadata.json").write_text("{}")
    assert shell.installed_path() == system


def test_state_reports_pending_package_install(tmp_path, monkeypatch):
    # The Shell does not know the extension yet (fresh package install).
    fake = tmp_path / "bin" / "gnome-extensions"
    fake.parent.mkdir()
    fake.write_text("#!/bin/sh\nexit 2\n")
    fake.chmod(0o755)
    monkeypatch.setenv("PATH", str(fake.parent))
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("XDG_DATA_DIRS", str(tmp_path / "usr"))
    monkeypatch.setattr(shell, "queued_for_login", lambda: False)
    assert shell.state() == "not-installed"
    system = tmp_path / "usr" / "gnome-shell" / "extensions" / EXTENSION_UUID
    system.mkdir(parents=True)
    (system / "metadata.json").write_text("{}")
    assert shell.state() == "pending"
    monkeypatch.setattr(shell, "queued_for_login", lambda: True)
    assert shell.state() == "queued"


@pytest.mark.parametrize("output, expected", [
    ("State: ACTIVE\n", "active"), ("Enabled: Yes\nState: INITIALIZED\n", "enabled"),
    ("Enabled: No\nState: INACTIVE\n", "disabled"),
])
def test_state_parses_gnome_extensions_info(tmp_path, monkeypatch, output, expected):
    fake = tmp_path / "gnome-extensions"
    fake.write_text(f"#!/bin/sh\nprintf '{output}'\n")
    fake.chmod(0o755)
    monkeypatch.setenv("PATH", str(tmp_path))
    assert shell.state() == expected
