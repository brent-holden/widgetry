"""Shared-library parity with the Python reference (lib/zones.js; later geocoding)."""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest

from widgetry.canvas import gravity_snap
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


GRAVITY_CASES = [
    {"x": 105, "y": 400, "w": 250, "h": 150, "others": [[100, 200, 250, 150]],
     "area": [0, 32, 1920, 1048]},
    {"x": 140, "y": 400, "w": 100, "h": 150, "others": [[100, 200, 200, 150]],
     "area": [0, 32, 1920, 1048]},
    {"x": 500, "y": 106, "w": 250, "h": 100, "others": [[100, 100, 250, 100]],
     "area": [0, 32, 1920, 1048]},
    {"x": 113, "y": 400, "w": 250, "h": 150, "others": [[100, 200, 250, 150]],
     "area": [0, 32, 1920, 1048]},
    {"x": 500, "y": 109, "w": 250, "h": 100, "others": [[100, 100, 250, 100]],
     "area": [0, 32, 1920, 1048]},
    {"x": 195, "y": 400, "w": 300, "h": 150, "others": [[105, 200, 100, 150]],
     "area": [0, 32, 500, 1048]},
    {"x": 104, "y": 304, "w": 250, "h": 100,
     "others": [[100, 500, 250, 100], [700, 300, 250, 100]], "area": [0, 32, 1920, 1048]},
    {"x": 10, "y": 20, "w": 250, "h": 150, "others": [], "area": [0, 32, 1920, 1048]},
]


def test_gravity_matches_canvas_py(tmp_path):
    gjs = shutil.which("gjs")
    if gjs is None:
        pytest.skip("gjs is not installed")
    inputs = tmp_path / "gravity.json"
    inputs.write_text(json.dumps(GRAVITY_CASES))
    result = subprocess.run(
        [gjs, "-m", str(PROJECT / "tests" / "gravity_parity.js"), str(inputs)],
        cwd=PROJECT, capture_output=True, text=True, timeout=60, check=False)
    assert result.returncode == 0, result.stderr
    js = json.loads(result.stdout)
    python = []
    for case in GRAVITY_CASES:
        x, y, guides = gravity_snap(
            case["x"], case["y"], case["w"], case["h"],
            [tuple(rect) for rect in case["others"]], tuple(case["area"]))
        python.append([x, y, [list(guide) for guide in guides]])
    assert js == python


GEOCODING_NAMES = ["Portland", "New York", "São Paulo", "St. John's", "a&b=c", "Zürich (CH)", "x*y!"]


def test_geocoding_matches_weather_py(tmp_path):
    from widgetry.weather import geocoding_url, parse_geocoding

    gjs = shutil.which("gjs")
    if gjs is None:
        pytest.skip("gjs is not installed")
    fixtures = sorted((PROJECT / "tests" / "fixtures" / "geocoding").glob("*.json"))
    assert len(fixtures) == 3
    names = tmp_path / "names.json"
    names.write_text(json.dumps(GEOCODING_NAMES))
    result = subprocess.run([gjs, "-m", str(PROJECT / "tests" / "geocode_parse.js"), str(names),
                             *map(str, fixtures)], cwd=PROJECT, capture_output=True, text=True,
                            timeout=60, check=False)
    assert result.returncode == 0, result.stderr
    js = json.loads(result.stdout)
    assert js["urls"] == [geocoding_url(name) for name in GEOCODING_NAMES]
    python = [parse_geocoding(json.loads(path.read_text())) for path in fixtures]
    assert js["places"] == python
    assert [len(places) for places in python] == [1, 3, 3]  # malformed, portland, unicode
