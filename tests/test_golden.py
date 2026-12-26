"""Golden view models: the extension's viewModel must match the Python reference.

widgetry.render.view_model is the oracle while Python exists. For every case
in tests/fixtures/model_inputs.json this test

1. builds the Python model, converts it to the display contract
   (tests/fixtures/model_contract.json) and compares it with the committed
   tests/fixtures/models.json, so Python drift is caught too;
2. runs tests/golden_models.js under gjs and requires the JS model to match
   under the same contract, except for keys listed with a reason in
   tests/fixtures/model_known_differences.json.

models.json is written only when missing or with --regen-golden.
"""

from __future__ import annotations

import json
import math
import os
import re
import shutil
import subprocess
import time
from datetime import datetime
from pathlib import Path

import pytest

from widgetry import facts, render
from widgetry.model import Widget, default_options
from widgetry.render import History, view_model

PROJECT = Path(__file__).resolve().parents[1]
FIXTURES = PROJECT / "tests" / "fixtures"
INPUTS = FIXTURES / "model_inputs.json"
CONTRACT = json.loads((FIXTURES / "model_contract.json").read_text())
GOLDEN = FIXTURES / "models.json"
KNOWN = FIXTURES / "model_known_differences.json"
ENV = {"TZ": "America/New_York", "LC_ALL": "C.UTF-8"}


def _snake(key: str) -> str:
    return re.sub(r"(?<!^)([A-Z])", r"_\1", key).lower()


def _plain(value):
    if isinstance(value, float):
        if math.isnan(value) or math.isinf(value):
            return str(value)
        rounded = round(value, 4)
        return 0.0 if rounded == 0 else rounded
    if isinstance(value, bool) or value is None or isinstance(value, (int, str)):
        return value
    if isinstance(value, (set, frozenset)):
        return sorted(_plain(item) for item in value)
    if isinstance(value, (list, tuple)):
        return [_plain(item) for item in value]
    if isinstance(value, dict):
        return {_snake(key): _plain(item) for key, item in value.items()
                if not key.startswith("_") and _snake(key) not in CONTRACT["dropped"]}
    raise TypeError(f"unexpected value in a view model: {value!r}")


def contract(model: dict) -> dict:
    snake = _plain(model)
    keys = CONTRACT["common"] + CONTRACT["layouts"][snake["layout"]]
    return {key: snake[key] for key in keys if key in snake}


def _cases():
    return json.loads(INPUTS.read_text())["cases"]


@pytest.fixture()
def pinned_env(monkeypatch):
    for name, value in ENV.items():
        monkeypatch.setenv(name, value)
    time.tzset()
    yield
    monkeypatch.undo()
    time.tzset()


def python_widget(case: dict, font: dict | None = None) -> Widget:
    """The Widget a fixture case describes, optionally with a font override.

    Font fields are not part of the display contract, so the golden model
    comparison leaves them unset; tests/test_visual_diff.py passes them to
    exercise the per-widget font path.
    """

    font = font or {}
    return Widget(id="golden", type=case["type"], title=case["title"], width=case["width"],
                  options={**default_options(case["type"]), **case["options"]},
                  font_family=font.get("font_family"), font_scale=font.get("font_scale"))


def python_model(case: dict, monkeypatch, font: dict | None = None) -> dict:
    now = datetime.fromisoformat(case["now"])
    widget = python_widget(case, font)
    history = History()
    for key, values in case["history"].items():
        for value in values:
            history.push(key, value)

    def disk_usage(_path):
        if case["disk"] is None:
            raise OSError("unavailable")
        return case["disk"]

    with monkeypatch.context() as patch:
        for name, value in case["env"].items():
            patch.setenv(name, value)
        patch.setattr(render, "disk_usage", disk_usage)
        patch.setattr(render, "daily_fact", lambda category: facts.daily_fact(category, now.date()))
        return view_model(widget, case["snapshot"], history, now, clock_format=case["clock_format"],
                          weather=case["weather"], data=case["data"])


def python_models(monkeypatch) -> dict:
    return {case["id"]: contract(python_model(case, monkeypatch)) for case in _cases()}


def js_raw_models() -> dict:
    gjs = shutil.which("gjs")
    if gjs is None:
        pytest.skip("gjs is not installed")
    result = subprocess.run([gjs, "-m", str(PROJECT / "tests" / "golden_models.js"), str(INPUTS)],
                            cwd=PROJECT, env={**os.environ, **ENV}, capture_output=True, text=True,
                            timeout=120, check=False)
    assert result.returncode == 0, result.stderr
    return json.loads(result.stdout)


def js_models() -> dict:
    return {key: contract(model) for key, model in js_raw_models().items()}


def _snake_keys(value, path=""):
    """Paths of snake_case keys in a JS model; its drawers only read camelCase."""

    if isinstance(value, list):
        return [found for index, item in enumerate(value) for found in _snake_keys(item, f"{path}[{index}]")]
    if isinstance(value, dict):
        found = [f"{path}.{key}" for key in value if "_" in key.lstrip("_")]
        return found + [item for key, child in value.items() for item in _snake_keys(child, f"{path}.{key}")]
    return []


def test_js_models_use_camel_case_keys(pinned_env):
    # The golden comparison snake-cases both sides, so a JS builder that
    # returns headline_detail would match Python yet never be drawn.
    problems = {case: keys for case, model in js_raw_models().items() if (keys := _snake_keys(model))}
    assert problems == {}


def known_differences() -> dict:
    if not KNOWN.exists():
        return {}
    return {key: entry for key, entry in json.loads(KNOWN.read_text()).items()
            if not key.startswith("_")}


def test_inputs_cover_every_widget_type():
    from widgetry.model import WIDGET_TYPES

    assert {case["type"] for case in _cases()} == set(WIDGET_TYPES)
    ids = [case["id"] for case in _cases()]
    assert len(ids) == len(set(ids))


def test_python_reference_matches_committed_models(pinned_env, monkeypatch, request):
    models = python_models(monkeypatch)
    if request.config.getoption("--regen-golden") or not GOLDEN.exists():
        GOLDEN.write_text(json.dumps(models, indent=1, ensure_ascii=False, sort_keys=True) + "\n")
    committed = json.loads(GOLDEN.read_text())
    assert sorted(committed) == sorted(models)
    changed = [key for key in models if models[key] != committed[key]]
    assert not changed, f"Python output drifted from models.json: {changed}"


def _describe(case_id, js, py) -> str:
    lines = [f"{case_id}:"]
    for key in sorted(set(js) | set(py)):
        if js.get(key, "<missing>") != py.get(key, "<missing>"):
            lines.append(f"  {key}: js={json.dumps(js.get(key, '<missing>'), ensure_ascii=False)}")
            lines.append(f"  {' ' * len(key)}  py={json.dumps(py.get(key, '<missing>'), ensure_ascii=False)}")
    return "\n".join(lines)


def test_javascript_view_models_match_python(pinned_env):
    golden = json.loads(GOLDEN.read_text())
    js = js_models()
    known = known_differences()
    assert sorted(js) == sorted(golden)
    mismatches = []
    for case_id, expected in golden.items():
        ignored = set(known.get(case_id, {}).get("keys", []))
        actual = {key: value for key, value in js[case_id].items() if key not in ignored}
        wanted = {key: value for key, value in expected.items() if key not in ignored}
        if actual != wanted:
            mismatches.append(_describe(case_id, actual, wanted))
    assert not mismatches, f"{len(mismatches)} of {len(golden)} cases differ:\n" + "\n".join(mismatches)


def test_known_differences_are_justified():
    for case_id, entry in known_differences().items():
        assert entry.get("reason"), case_id
        assert entry.get("keys"), case_id
