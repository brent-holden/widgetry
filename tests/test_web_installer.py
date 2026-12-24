"""site/install.sh (the one-command installer) against stub flatpak,
gsettings and gnome-extensions commands in a private HOME."""

from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path

import pytest

PROJECT = Path(__file__).resolve().parents[1]
SCRIPT = PROJECT / "site" / "install.sh"
UUID = "widgetry@brent-holden.github.io"


def stub(bin_dir: Path, name: str, body: str) -> None:
    path = bin_dir / name
    path.write_text("#!/usr/bin/env bash\n" + body)
    path.chmod(0o755)


@pytest.fixture
def env(tmp_path):
    home = tmp_path / "home"
    home.mkdir()
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    flatpak_root = tmp_path / "flatpak-app"
    bundled = flatpak_root / "files" / "share" / "widgetry" / "extension"
    bundled.mkdir(parents=True)
    (bundled / "metadata.json").write_text(json.dumps({"uuid": UUID, "version": 8}))
    (bundled / "extension.js").write_text("// bundled\n")
    log = tmp_path / "calls.log"
    state = tmp_path / "state"
    state.mkdir()
    stub(bin_dir, "flatpak", f'''echo "flatpak $*" >> "{log}"
case "$1 $2" in
  "info --user")
    if [ "$3" = "--show-location" ]; then echo "{flatpak_root}"; exit 0; fi
    [ -f "{state}/installed" ] || exit 1
    echo "  Origin: $(cat "{state}/installed")" ;;
  "install --user") echo widgetry > "{state}/installed" ;;
  "update --user") ;;
  "uninstall --user") rm -f "{state}/installed" ;;
esac
''')
    stub(bin_dir, "gsettings", f'''echo "gsettings $*" >> "{log}"
key="{state}/$3"
if [ "$1" = get ]; then cat "$key" 2>/dev/null || echo "@as []"; else printf '%s' "$4" > "$key"; fi
''')
    stub(bin_dir, "gnome-extensions", f'''echo "gnome-extensions $*" >> "{log}"
[ -f "{state}/shell-knows" ] || exit 1
''')
    stub(bin_dir, "gnome-shell", "exit 0\n")
    environ = {"HOME": str(home), "PATH": f"{bin_dir}:/usr/bin:/bin", "XDG_DATA_HOME": str(home / ".local/share")}
    return {"home": home, "env": environ, "log": log, "state": state}


def run(env, *args):
    return subprocess.run(["bash", str(SCRIPT), *args], env=env["env"], capture_output=True, text=True,
                          timeout=30, check=False)


def test_fresh_install_copies_the_extension_and_enables_it_at_login(env):
    (env["state"] / "enabled-extensions").write_text("['other@example.org']")
    (env["state"] / "disabled-extensions").write_text(f"['{UUID}']")
    result = run(env)
    assert result.returncode == 0, result.stderr
    target = env["home"] / ".local/share/gnome-shell/extensions" / UUID
    assert (target / "extension.js").read_text() == "// bundled\n"
    assert (env["state"] / "enabled-extensions").read_text() == f"['other@example.org', '{UUID}']"
    assert UUID not in (env["state"] / "disabled-extensions").read_text()
    assert "flatpak install --user -y --noninteractive --reinstall https://brent-holden.github.io/widgetry/widgetry.flatpakref" \
        in env["log"].read_text()
    assert "Log out and back in" in result.stdout and "drag the widgets" in result.stdout


def test_rerun_updates_from_the_repository_and_keeps_a_newer_extension(env):
    assert run(env).returncode == 0
    target = env["home"] / ".local/share/gnome-shell/extensions" / UUID
    (target / "metadata.json").write_text(json.dumps({"uuid": UUID, "version": 99}))
    (env["state"] / "shell-knows").write_text("")
    result = run(env)
    assert result.returncode == 0, result.stderr
    assert "flatpak update --user -y --noninteractive io.github.brent_holden.Widgetry" in env["log"].read_text()
    assert "keeping it" in result.stdout
    assert json.loads((target / "metadata.json").read_text())["version"] == 99
    assert f"gnome-extensions enable {UUID}" in env["log"].read_text()
    assert (env["state"] / "enabled-extensions").read_text().count(UUID) == 1


def test_a_bundle_install_is_switched_to_the_repository(env):
    (env["state"] / "installed").write_text("widgetry-origin")
    assert run(env).returncode == 0
    assert "--reinstall" in env["log"].read_text()


def test_missing_flatpak_explains_what_to_install(env):
    env["env"]["PATH"] = "/nonexistent"
    result = subprocess.run(["/bin/bash", str(SCRIPT)], env=env["env"], capture_output=True, text=True, timeout=30)
    assert result.returncode == 1 and "Flatpak is needed first" in result.stderr


def test_uninstall_removes_the_app_and_extension(env):
    assert run(env).returncode == 0
    result = run(env, "--uninstall")
    assert result.returncode == 0, result.stderr
    assert not (env["home"] / ".local/share/gnome-shell/extensions" / UUID).exists()
    assert "flatpak uninstall --user" in env["log"].read_text()
