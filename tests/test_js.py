"""Run the GJS unit tests in tests/js (skipped when gjs is missing)."""

from __future__ import annotations

import os
import re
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
    summary = re.search(r"^# (\d+) passed, (\d+) failed$", result.stdout, re.MULTILINE)
    assert summary, result.stdout
    # Catches a discovery problem that silently runs only some of the files.
    assert int(summary.group(1)) >= 50 and summary.group(2) == "0", summary.group(0)


def _png_smoke(tmp_path, script: str, marker: str) -> None:
    """Run a retained Cairo PNG smoke script (no Python renderer involved)."""
    gjs = shutil.which("gjs")
    if gjs is None:
        pytest.skip("gjs is not installed")
    output = tmp_path / "smoke.png"
    env = {**os.environ, "TZ": "America/New_York", "LC_ALL": "C.UTF-8"}
    result = subprocess.run([gjs, "-m", str(PROJECT / "tests" / script), str(output)],
                            cwd=PROJECT, env=env, capture_output=True, text=True,
                            timeout=60, check=False)
    assert result.returncode == 0, result.stdout + result.stderr
    assert marker in result.stdout, result.stdout
    assert output.stat().st_size > 10_000


def test_render_smoke(tmp_path):
    """tests/render_smoke.js stays covered after tests/test_render.py goes."""
    _png_smoke(tmp_path, "render_smoke.js", "RENDER_SMOKE_OK 12 widgets")


def test_cards_smoke(tmp_path):
    """tests/cards_smoke.js stays covered after tests/test_extended.py goes."""
    _png_smoke(tmp_path, "cards_smoke.js", "CARDS_SMOKE_OK 11 widgets")
