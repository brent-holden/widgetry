"""tests/shell/run.sh must skip (77) only when GNOME Shell cannot run at all.

A fake gnome-shell on PATH stands in for the real one; nothing else changes.
"""

from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

import pytest

PROJECT = Path(__file__).resolve().parents[1]


def _run_with_fake_shell(tmp_path, body):
    for tool in ("gnome-extensions", "dbus-daemon"):
        if shutil.which(tool) is None:
            pytest.skip(f"{tool} is not installed")
    fake = tmp_path / "bin" / "gnome-shell"
    fake.parent.mkdir()
    fake.write_text(f"#!/bin/sh\n{body}\n")
    fake.chmod(0o755)
    env = {**os.environ, "PATH": f"{fake.parent}:{os.environ['PATH']}",
           "WIDGETRY_HARNESS_STARTUP_SECONDS": "3", "WIDGETRY_HARNESS_OUT": str(tmp_path / "out")}
    return subprocess.run([str(PROJECT / "tests" / "shell" / "run.sh")], env=env, capture_output=True,
                          text=True, timeout=60, check=False)


def test_shell_that_cannot_start_is_a_skip(tmp_path):
    result = _run_with_fake_shell(tmp_path, 'echo "no display hardware" >&2; exit 1')
    assert result.returncode == 77, result.stderr
    assert "could not start" in result.stderr


def test_running_shell_without_the_helper_is_a_failure(tmp_path):
    result = _run_with_fake_shell(tmp_path, "sleep 20")
    assert result.returncode == 1, result.stderr
    assert "helper never reported startup" in result.stderr


def test_loaded_helper_without_startup_is_a_failure(tmp_path):
    result = _run_with_fake_shell(tmp_path, 'echo "GNOME Shell-Message: HELPER loaded"; exit 1')
    assert result.returncode == 1, result.stderr
