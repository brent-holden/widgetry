"""widgetry/optionspec.py must describe the same rows as lib/optionspec.js."""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest

from widgetry.model import OPTION_DEFAULTS, WIDGET_TYPES
from widgetry.optionspec import OPTION_SPEC

PROJECT = Path(__file__).resolve().parents[1]


def _js():
    gjs = shutil.which("gjs")
    if gjs is None:
        pytest.skip("gjs is not installed")
    result = subprocess.run([gjs, "-m", str(PROJECT / "tests" / "optionspec_dump.js")], cwd=PROJECT,
                            capture_output=True, text=True, timeout=60, check=False)
    assert result.returncode == 0, result.stderr
    return json.loads(result.stdout)


def test_python_rows_match_the_prefs_rows():
    js = _js()
    for kind, spec in OPTION_SPEC.items():
        assert js["spec"][kind] == spec, kind


def test_network_interface_row_matches_the_plan():
    js = _js()
    assert OPTION_DEFAULTS["network"]["interfaces"] == []
    row = next(row for row in js["spec"]["network"]["rows"] if row["key"] == "interfaces")
    assert row == {
        "key": "interfaces",
        "kind": "list",
        "label": "Interfaces, one per line (empty = automatic)",
    }


def test_every_option_has_a_row_and_every_type_a_catalog_entry():
    js = _js()
    for kind, info in WIDGET_TYPES.items():
        assert js["types"][kind] == [info["name"], info["description"], info["icon"]], kind
        if kind in OPTION_SPEC:
            keys = {key for row in OPTION_SPEC[kind]["rows"] for key in row.get("keys", [row["key"]])}
            assert keys == set(OPTION_DEFAULTS[kind]), kind
