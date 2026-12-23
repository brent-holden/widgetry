"""Run the GJS unit tests in tests/js (skipped when gjs is missing)."""

from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

import pytest

PROJECT = Path(__file__).resolve().parents[1]


def test_gjs_unit_tests():
    gjs = shutil.which("gjs")
    if gjs is None:
        pytest.skip("gjs is not installed")
    env = {**os.environ, "TZ": "America/New_York", "LC_ALL": "C.UTF-8"}
    result = subprocess.run([gjs, "-m", str(PROJECT / "tests" / "js" / "runner.js")],
                            cwd=PROJECT, env=env, capture_output=True, text=True,
                            timeout=300, check=False)
    assert result.returncode == 0, result.stdout + result.stderr
    assert "# 0 failed" in result.stdout or " 0 failed" in result.stdout
