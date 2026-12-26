from __future__ import annotations

import json
import re
import shutil
import subprocess
import xml.etree.ElementTree as ET
from pathlib import Path

from widgetry import __version__
from widgetry.model import APP_ID, EXTENSION_UUID

PROJECT = Path(__file__).resolve().parents[1]
DATA = PROJECT / "data"
EXTENSION = PROJECT / "gnome-extension"


def test_desktop_entry_matches_app_id():
    desktop = (DATA / f"{APP_ID}.desktop").read_text(encoding="utf-8")
    assert "Name=Widgetry" in desktop
    # The app grid launches the GJS CLI's `gui` command.
    assert "Exec=widgetry gui" in desktop
    assert f"Icon={APP_ID}" in desktop
    assert "Terminal=false" in desktop


def test_appstream_metadata_is_well_formed():
    root = ET.parse(DATA / f"{APP_ID}.metainfo.xml").getroot()
    assert root.findtext("id") == APP_ID
    assert root.findtext("name") == "Widgetry"
    assert root.findtext("launchable") == f"{APP_ID}.desktop"
    assert root.find("releases/release").get("version") == __version__


def test_svg_icon_is_well_formed():
    root = ET.parse(DATA / f"{APP_ID}.svg").getroot()
    assert root.tag.endswith("svg")
    assert root.get("viewBox") == "0 0 128 128"


def test_extension_metadata_and_files():
    metadata = json.loads((EXTENSION / "metadata.json").read_text(encoding="utf-8"))
    assert metadata["uuid"] == EXTENSION_UUID
    assert metadata["shell-version"] == [str(version) for version in range(46, 52)]
    assert all(isinstance(version, str) for version in metadata["shell-version"])
    assert metadata["version"] == 13
    assert isinstance(metadata["version"], int)
    assert metadata["version-name"] == "0.9.0"
    assert metadata["version-name"] == (PROJECT / "VERSION").read_text(encoding="utf-8").strip()
    description = metadata["description"]
    assert "Settings" in description
    assert "Configure it in the extension's Settings" in description
    assert "Widgetry app" not in description
    assert not re.search(r"\b(app|application)\b", description, re.IGNORECASE)
    assert "51" in metadata["shell-version"]
    for name in ("extension.js", "lib/render.js", "lib/stats.js", "lib/weather.js",
                 "lib/backdrop.js", "lib/config.js", "shell/desktop.js", "stylesheet.css"):
        assert (EXTENSION / name).is_file()
    for path in EXTENSION.rglob("*.js"):
        assert EXTENSION_UUID not in path.read_text(encoding="utf-8")  # The Shell supplies it.
    desktop = (EXTENSION / "shell" / "desktop.js").read_text(encoding="utf-8")
    assert "_backgroundGroup" in desktop
    assert "Gio.Settings" in desktop


def test_javascript_syntax_when_node_is_available():
    node = shutil.which("node")
    if node is None:
        return
    for path in EXTENSION.rglob("*.js"):
        result = subprocess.run(
            [node, "--check", str(path)], capture_output=True, text=True, check=False
        )
        assert result.returncode == 0, f"{path.name}: {result.stderr}"


def test_gjs_statistics_runtime_when_available():
    gjs = shutil.which("gjs")
    if gjs is None:
        return
    result = subprocess.run(
        [gjs, "-m", "tests/extension_smoke.js"],
        cwd=PROJECT,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    assert "EXTENSION_STATS_OK" in result.stdout


def test_shell_scripts_have_valid_syntax():
    paths = [
        PROJECT / "install.sh",
        PROJECT / "scripts/widgetry-extension.sh",
        PROJECT / "scripts/make-zip.sh",
        PROJECT / "packaging/stage.sh",
        PROJECT / "packaging/build-rpm.sh",
        PROJECT / "packaging/build-deb.sh",
        PROJECT / "packaging/build-arch.sh",
        PROJECT / "packaging/publish-pages.sh",
        PROJECT / "packaging/widgetry-launcher",
        PROJECT / "packaging/widgetry-editor-launcher",
        PROJECT / "packaging/flatpak/widgetry-launcher",
        PROJECT / "packaging/flatpak/widgetry-editor-launcher",
    ]
    for path in paths:
        result = subprocess.run(
            ["bash", "-n", str(path)], capture_output=True, text=True, check=False
        )
        assert result.returncode == 0, f"{path}: {result.stderr}"
