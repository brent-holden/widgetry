"""tests/isolation_check.sh (PARITY_PLAN.md N17) accepts only a private environment."""

from __future__ import annotations

import os
import subprocess
from pathlib import Path

PROJECT = Path(__file__).resolve().parents[1]
CHECK = PROJECT / "tests" / "isolation_check.sh"


def _private(work: Path) -> dict[str, str]:
    work.mkdir(parents=True, exist_ok=True)
    runtime = work / "runtime"
    runtime.mkdir(mode=0o700)
    env = {key: value for key, value in os.environ.items()
           if key not in ("DISPLAY", "WAYLAND_DISPLAY")}
    env.update(HOME=str(work / "home"), XDG_CONFIG_HOME=str(work / "config"),
               XDG_CACHE_HOME=str(work / "cache"), XDG_DATA_HOME=str(work / "data"),
               XDG_STATE_HOME=str(work / "state"), XDG_RUNTIME_DIR=str(runtime),
               DBUS_SESSION_BUS_ADDRESS=f"unix:path={work}/bus1,guid=x",
               DBUS_SYSTEM_BUS_ADDRESS=f"unix:path={work}/bus2")
    return env


def _check(work, env):
    return subprocess.run([str(CHECK), str(work)], env=env, capture_output=True, text=True, check=False)


def test_private_environment_passes(tmp_path):
    result = _check(tmp_path, _private(tmp_path))
    assert result.returncode == 0, result.stderr
    assert "ISOLATION_OK" in result.stdout


def test_any_leak_fails(tmp_path):
    for name, value in (("XDG_RUNTIME_DIR", "/run/user/1000"), ("HOME", "/home/someone"),
                        ("DBUS_SESSION_BUS_ADDRESS", "unix:path=/run/user/1000/bus"),
                        ("DBUS_SYSTEM_BUS_ADDRESS", None), ("WAYLAND_DISPLAY", "wayland-0"),
                        ("DISPLAY", ":0")):
        env = _private(tmp_path / name)
        if value is None:
            env.pop(name)
        else:
            env[name] = value
        result = _check(tmp_path / name, env)
        assert result.returncode == 1, name
        assert "ISOLATION FAIL" in result.stderr, name
