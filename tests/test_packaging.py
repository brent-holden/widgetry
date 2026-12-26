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


def _checkout_copy(tmp_path):
    """A minimal checkout for exercising packaging scripts in isolation."""
    repo = tmp_path / "checkout"
    repo.mkdir()
    for name in ("cli", "widgetry", "gnome-extension", "data", "packaging", "site"):
        shutil.copytree(PROJECT / name, repo / name,
                        ignore=shutil.ignore_patterns("__pycache__"))
    for name in ("VERSION", "LICENSE", "README.md"):
        shutil.copy2(PROJECT / name, repo / name)
    return repo


def _fake_tool(bin_dir: Path, name: str, body: str) -> None:
    bin_dir.mkdir(parents=True, exist_ok=True)
    path = bin_dir / name
    path.write_text("#!/bin/sh\n" + body, encoding="utf-8")
    path.chmod(0o755)


def _tool_env(tmp_path, fake_bin):
    home = tmp_path / "home"
    log_dir = tmp_path / "fake-log"
    home.mkdir(exist_ok=True)
    log_dir.mkdir(exist_ok=True)
    env = os.environ.copy()
    env.update({
        "PATH": f"{fake_bin}:/usr/bin:/bin",
        "HOME": str(home),
        "FAKE_LOG_DIR": str(log_dir),
    })
    return env


def test_stage_lays_out_a_system_install(tmp_path):
    subprocess.run([str(PROJECT / "packaging" / "stage.sh"), str(tmp_path)], check=True)
    root = tmp_path / "usr"
    assert os.access(root / "bin" / "widgetry", os.X_OK)
    assert os.access(root / "bin" / "widgetry-editor", os.X_OK)
    # GJS CLI plus its independent version source.
    assert (root / "share" / "widgetry" / "cli" / "cli.js").is_file()
    assert (root / "share" / "widgetry" / "VERSION").read_text().strip() == \
        (PROJECT / "VERSION").read_text().strip()
    # Retained Python editor/package.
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
    # Exactly the manifest: no CLI, tests, schemas, caches, or dotfiles.
    assert {name for name in names if name.endswith("/")} == {"lib/", "shell/", "prefs/"}
    files = {name for name in names if not name.endswith("/")}
    assert files == manifest()
    assert not [name for name in names if "cli" in name.split("/")]
    assert not [name for name in names if "tests" in name.split("/")]
    assert not [name for name in names if "schemas" in name.split("/")]
    assert not [name for name in names if "__pycache__" in name]
    assert not [name for name in names
                if any(part.startswith(".") for part in name.split("/"))]
    assert not [name for name in names if name.endswith(".gschema.xml")]
    # Only extension source, metadata and the stylesheet ship; no schemas,
    # Python, shell helpers or other build/test payloads.
    assert {Path(name).suffix for name in files} <= {".js", ".json", ".css"}
    metadata = json.loads(zipfile.ZipFile(path).read("metadata.json"))
    assert metadata["uuid"] == EXTENSION_UUID
    assert metadata["version"] == 13
    assert metadata["version-name"] == "0.9.0"


def test_staged_cli_runs_and_python_editor_remains(tmp_path):
    subprocess.run([str(PROJECT / "packaging" / "stage.sh"), str(tmp_path)], check=True)
    root = tmp_path / "usr"
    launcher = (root / "bin" / "widgetry").read_text()
    assert "exec gjs -m /usr/share/widgetry/cli/cli.js" in launcher
    editor = (root / "bin" / "widgetry-editor").read_text()
    assert "python3 -m widgetry" in editor

    env = {
        **os.environ,
        "HOME": str(tmp_path / "home"),
        "XDG_CONFIG_HOME": str(tmp_path / "config"),
        "XDG_DATA_HOME": str(tmp_path / "data"),
    }
    # The staged launcher uses the system prefix, so exercise the staged CLI
    # entry point directly; install.sh covers the launcher end to end.
    result = subprocess.run(
        ["gjs", "-m", str(root / "share" / "widgetry" / "cli" / "cli.js"), "--version"],
        env=env, capture_output=True, text=True, check=False, cwd=tmp_path)
    assert result.returncode == 0, result.stderr
    assert f"Widgetry {(PROJECT / 'VERSION').read_text().strip()}" in result.stdout

    # The retained Python editor is still importable and runnable.
    env["PYTHONPATH"] = str(root / "share" / "widgetry")
    result = subprocess.run(["python3", "-m", "widgetry", "--version"], env=env,
                            capture_output=True, text=True, check=False, cwd=tmp_path)
    assert result.returncode == 0 and f"Widgetry {__version__}" in result.stdout


def test_staged_layout_discovers_version_from_the_prefix(tmp_path):
    subprocess.run([str(PROJECT / "packaging" / "stage.sh"), str(tmp_path)], check=True)
    root = tmp_path / "usr"
    (root / "share" / "widgetry" / "VERSION").write_text("9.8.7-staged\n", encoding="utf-8")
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
        ["gjs", "-m", str(root / "share" / "widgetry" / "cli" / "cli.js"), "--version"],
        env=env,
        cwd=tmp_path,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == "Widgetry 9.8.7-staged"


def test_staged_launchers_exec_the_gjs_cli_and_python_editor(tmp_path):
    fake_bin = tmp_path / "bin"
    gjs_log = tmp_path / "gjs.log"
    python_args_log = tmp_path / "python-args.log"
    python_path_log = tmp_path / "python-path.log"
    _fake_tool(fake_bin, "gjs", 'printf \'%s\\n\' "$*" > "$GJS_LOG"\n')
    _fake_tool(
        fake_bin,
        "python3",
        'printf \'%s\\n\' "$*" > "$PYTHON_ARGS_LOG"\n'
        'printf \'%s\' "$PYTHONPATH" > "$PYTHON_PATH_LOG"\n',
    )
    env = {
        "PATH": str(fake_bin),
        "HOME": str(tmp_path),
        "GJS_LOG": str(gjs_log),
        "PYTHON_ARGS_LOG": str(python_args_log),
        "PYTHON_PATH_LOG": str(python_path_log),
    }
    cli = subprocess.run(
        ["/bin/sh", str(PROJECT / "packaging" / "widgetry-launcher"), "--version"],
        env=env, capture_output=True, text=True, timeout=20, check=False)
    assert cli.returncode == 0, cli.stderr
    assert gjs_log.read_text(encoding="utf-8").split() == [
        "-m", "/usr/share/widgetry/cli/cli.js", "--version",
    ]

    editor = subprocess.run(
        ["/bin/sh", str(PROJECT / "packaging" / "widgetry-editor-launcher"), "--version"],
        env=env, capture_output=True, text=True, timeout=20, check=False)
    assert editor.returncode == 0, editor.stderr
    assert python_args_log.read_text(encoding="utf-8").split() == [
        "-m", "widgetry", "--version",
    ]
    assert python_path_log.read_text(encoding="utf-8") == "/usr/share/widgetry"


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


@pytest.mark.parametrize("script", [
    "build-rpm.sh", "build-deb.sh", "build-arch.sh", "publish-pages.sh",
])
def test_build_scripts_read_the_shared_version_file(script):
    text = (PROJECT / "packaging" / script).read_text()
    assert "VERSION" in text
    assert "widgetry/__init__.py" not in text
    assert "import widgetry" not in text


def test_build_rpm_reads_the_version_file(tmp_path):
    repo = _checkout_copy(tmp_path)
    (repo / "VERSION").write_text("9.8.7\n", encoding="utf-8")
    fake_bin = tmp_path / "bin"
    _fake_tool(fake_bin, "rpmbuild", r'''
printf '%s\n' "$*" > "$FAKE_LOG_DIR/rpmbuild.args"
top=""
version=""
while [ $# -gt 0 ]; do
    if [ "$1" = "--define" ]; then
        case "$2" in
            _topdir\ *) top="${2#_topdir }" ;;
            widgetry_version\ *) version="${2#widgetry_version }" ;;
        esac
        shift 2
    else
        shift
    fi
done
mkdir -p "$top/RPMS"
touch "$top/RPMS/widgetry-$version-1.noarch.rpm"
''')
    result = subprocess.run(
        [str(repo / "packaging" / "build-rpm.sh")],
        env=_tool_env(tmp_path, fake_bin), cwd=repo,
        capture_output=True, text=True, timeout=60, check=False)
    assert result.returncode == 0, result.stderr
    args = (tmp_path / "fake-log" / "rpmbuild.args").read_text(encoding="utf-8")
    assert "widgetry_version 9.8.7" in args
    assert (repo / "dist" / "widgetry-9.8.7-1.noarch.rpm").is_file()


def test_build_deb_reads_the_version_file(tmp_path):
    repo = _checkout_copy(tmp_path)
    (repo / "VERSION").write_text("9.8.7\n", encoding="utf-8")
    fake_bin = tmp_path / "bin"
    _fake_tool(fake_bin, "dpkg-deb", r'''
printf '%s\n' "$*" > "$FAKE_LOG_DIR/dpkg-deb.args"
root=""
out=""
for arg in "$@"; do
    root="$out"
    out="$arg"
done
cp "$root/DEBIAN/control" "$FAKE_LOG_DIR/control"
touch "$out"
''')
    result = subprocess.run(
        [str(repo / "packaging" / "build-deb.sh")],
        env=_tool_env(tmp_path, fake_bin), cwd=repo,
        capture_output=True, text=True, timeout=60, check=False)
    assert result.returncode == 0, result.stderr
    control = (tmp_path / "fake-log" / "control").read_text(encoding="utf-8")
    assert "Version: 9.8.7" in control
    assert (repo / "dist" / "widgetry_9.8.7_all.deb").is_file()


def test_build_arch_reads_the_version_file(tmp_path):
    repo = _checkout_copy(tmp_path)
    (repo / "VERSION").write_text("9.8.7\n", encoding="utf-8")
    fake_bin = tmp_path / "bin"
    _fake_tool(fake_bin, "makepkg", r'''
cp PKGBUILD "$FAKE_LOG_DIR/PKGBUILD"
version=$(sed -n 's/^pkgver=//p' PKGBUILD)
mkdir -p "$PKGDEST"
touch "$PKGDEST/widgetry-$version-1-any.pkg.tar.zst"
''')
    result = subprocess.run(
        [str(repo / "packaging" / "build-arch.sh")],
        env=_tool_env(tmp_path, fake_bin), cwd=repo,
        capture_output=True, text=True, timeout=60, check=False)
    assert result.returncode == 0, result.stderr
    pkgbuild = (tmp_path / "fake-log" / "PKGBUILD").read_text(encoding="utf-8")
    assert "pkgver=9.8.7" in pkgbuild
    assert (repo / "dist" / "widgetry-9.8.7-1-any.pkg.tar.zst").is_file()


def test_publish_pages_reads_the_version_file(tmp_path):
    repo = _checkout_copy(tmp_path)
    (repo / "VERSION").write_text("9.8.7\n", encoding="utf-8")
    fake_bin = tmp_path / "bin"
    _fake_tool(fake_bin, "git", r'''
printf '%s\n' "$*" >> "$FAKE_LOG_DIR/git.log"
if [ "$1" = "ls-remote" ]; then
    exit 1
fi
exit 0
''')
    result = subprocess.run(
        [str(repo / "packaging" / "publish-pages.sh"), "--site-only"],
        env=_tool_env(tmp_path, fake_bin), cwd=repo,
        capture_output=True, text=True, timeout=60, check=False)
    assert result.returncode == 0, result.stderr
    assert "Published 9.8.7" in result.stdout


def test_packages_depend_on_gjs_and_keep_the_python_editor():
    spec = (PROJECT / "packaging" / "widgetry.spec").read_text()
    assert "Requires:       gjs" in spec
    assert "Requires:       libsoup3" in spec
    assert "Requires:       python3" in spec
    assert "%{_bindir}/widgetry-editor" in spec
    deb = (PROJECT / "packaging" / "build-deb.sh").read_text()
    assert "gjs" in deb and "gir1.2-soup-3.0" in deb
    assert "python3-gi" in deb
    pkgbuild = (PROJECT / "packaging" / "arch" / "PKGBUILD").read_text()
    assert "'gjs'" in pkgbuild and "'libsoup3'" in pkgbuild
    assert "'python'" in pkgbuild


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
