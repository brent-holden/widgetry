"""Shared-library parity with the Python reference (lib/zones.js; later geocoding)."""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest

from widgetry.model import resolve_zone

PROJECT = Path(__file__).resolve().parents[1]

ZONE_INPUTS = [
    "Asia/Tokyo", "Europe/London", "America/New_York", "UTC", "Etc/UTC", "US/Eastern",
    "America/Indianapolis", "America/Indiana/Indianapolis", "tokyo", "TOKYO", " tokyo ",
    "New York", "new_york", "los angeles", "London", "paris", "berlin", "Kolkata", "calcutta",
    "indianapolis", "honolulu", "sydney", "Lord Howe", "st johns", "kiritimati", "pago pago",
    "Sao Paulo", "Zulu", "GMT", "Etc/GMT+5", "asia/tokyo", "Mars/Olympus", "Atlantis", "",
    "   ", "/etc/localtime", "../etc/passwd", "Europe", "EST5EDT", "Kyiv",
]


def test_zone_resolution_matches_model_py(tmp_path):
    gjs = shutil.which("gjs")
    if gjs is None:
        pytest.skip("gjs is not installed")
    assert len(ZONE_INPUTS) == 40
    inputs = tmp_path / "zones.json"
    inputs.write_text(json.dumps(ZONE_INPUTS))
    result = subprocess.run([gjs, "-m", str(PROJECT / "tests" / "zone_resolve.js"), str(inputs)],
                            cwd=PROJECT, capture_output=True, text=True, timeout=60, check=False)
    assert result.returncode == 0, result.stderr
    js = json.loads(result.stdout)
    python = [resolve_zone(text) for text in ZONE_INPUTS]
    mismatches = [(text, a, b) for text, a, b in zip(ZONE_INPUTS, js, python, strict=True) if a != b]
    assert not mismatches, mismatches
    assert dict(zip(ZONE_INPUTS, js))["indianapolis"] == "America/Indiana/Indianapolis"
