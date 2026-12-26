"""Temporary differential fuzz for the GJS CLI's _parse_scalar port.

Runs 2,000 deterministic random scalars plus targeted edge cases through
both Python's _parse_scalar and the GJS CLI helpers (lib/python.js) and
compares results and error messages. Removed with the Python runtime in D1c.
"""

from __future__ import annotations

import json
import math
import os
import random
import shutil
import subprocess
import sys
import unicodedata
from pathlib import Path

import pytest

from widgetry.cli import _parse_scalar
from widgetry.model import ValidationError

PROJECT = Path(__file__).resolve().parents[1]
GJS = shutil.which("gjs")

pytestmark = pytest.mark.skipif(GJS is None, reason="gjs is not installed")

RUNNER = r"""
import GLib from 'gi://GLib';
import {parseScalar, usePython} from '__COMMANDS__';
import * as python from '__PYTHON__';

usePython(python);
const [input, output] = ARGV;
const [, bytes] = GLib.file_get_contents(input);
const cases = JSON.parse(new TextDecoder().decode(bytes));
const currents = {int: 1, float: 1.5, boolean: true, nullable: null, string: 'x'};
const kinds = {int: 'int', float: 'float', boolean: 'boolean', nullable: 'nullable', string: 'string'};
const results = cases.map(([kind, value]) => {
    try {
        const result = parseScalar(currents[kind], value, kinds[kind]);
        if (result === null)
            return {ok: 'null'};
        if (typeof result === 'number') {
            if (Number.isNaN(result))
                return {ok: 'nan'};
            if (result === Infinity)
                return {ok: 'inf'};
            if (result === -Infinity)
                return {ok: '-inf'};
            return {ok: 'number', value: result};
        }
        return {ok: typeof result, value: result};
    } catch (error) {
        return {error: error.message};
    }
});
GLib.file_set_contents(output, JSON.stringify(results));
"""


REPR_RUNNER = r"""
import GLib from 'gi://GLib';
import {pythonRepr} from '__PYTHON__';

const [input, output] = ARGV;
const [, bytes] = GLib.file_get_contents(input);
const values = JSON.parse(new TextDecoder().decode(bytes));
GLib.file_set_contents(output, JSON.stringify(values.map(value => pythonRepr(value))));
"""


def _private_env(root: Path) -> dict[str, str]:
    """A deterministic, private HOME/XDG environment for the GJS child."""
    env = os.environ.copy()
    paths = {
        "HOME": root / "home",
        "XDG_CONFIG_HOME": root / "config",
        "XDG_DATA_HOME": root / "data",
        "XDG_CACHE_HOME": root / "cache",
        "XDG_STATE_HOME": root / "state",
        "XDG_RUNTIME_DIR": root / "runtime",
        "XDG_DATA_DIRS": root / "data-dirs",
    }
    for path in paths.values():
        path.mkdir(parents=True, exist_ok=True)
    paths["XDG_RUNTIME_DIR"].chmod(0o700)
    for name in (
        "WIDGETRY_CONFIG", "WIDGETRY_CONFIG_DIR", "WIDGETRY_EXTENSION_DIR",
        "WIDGETRY_TEST", "DISPLAY", "WAYLAND_DISPLAY",
        "DBUS_SESSION_BUS_ADDRESS", "DBUS_SYSTEM_BUS_ADDRESS",
        "AT_SPI_BUS_ADDRESS", "XAUTHORITY",
    ):
        env.pop(name, None)
    env.update({name: str(path) for name, path in paths.items()})
    env.update({
        "WIDGETRY_NO_HOST_ACCESS": "1",
        "WIDGETRY_WEATHER_OFFLINE": "1",
        "PYTHONDONTWRITEBYTECODE": "1",
        "LC_ALL": "C.UTF-8",
        "TZ": "UTC",
    })
    return env


def _run_scalars(tmp_path: Path, cases: list[list[object]]) -> list[dict[str, object]]:
    runner = tmp_path / "scalar_runner.js"
    runner.write_text(
        RUNNER.replace("__COMMANDS__", (PROJECT / "cli/commands.js").as_uri())
        .replace("__PYTHON__", (PROJECT / "gnome-extension/lib/python.js").as_uri()),
        encoding="utf-8",
    )
    input_path = tmp_path / "cases.json"
    output_path = tmp_path / "results.json"
    input_path.write_text(json.dumps(cases), encoding="utf-8")
    subprocess.run(
        [GJS, "-m", str(runner), str(input_path), str(output_path)],
        check=True,
        timeout=120,
        env=_private_env(tmp_path),
    )
    return json.loads(output_path.read_text(encoding="utf-8"))


def _cases() -> list[list[object]]:
    rng = random.Random(20261225)
    alphabet = list("0123456789abcdefxXoObBeE+-. _\t\n\r\v\f") + [
        "\u0085", "\ufeff", "\x1c", "\x1d", "\x1e", "\x1f", "\u00a0", "\u2003",
        "\u2028", "\u2029",
        "٠", "١", "٢", "٣", "٤", "٥", "٦", "٧", "٨", "٩",
        "۰", "۱", "۲", "۳", "۴", "۵", "۶", "۷", "۸", "۹",
        "०", "१", "२", "३", "४", "५", "६", "७", "८", "९",
        "０", "１", "２", "３", "４", "５", "６", "７", "８", "９",
        "inf", "nan", "INF", "NaN", "Infinity", "none", "None", "NULL",
    ]
    # Python float()/int() trim exactly the 25 Unicode White_Space code
    # points, not U+FEFF or U+001C-U+001F (which str.isspace() includes).
    float_whitespace = [
        0x09, 0x0A, 0x0B, 0x0C, 0x0D, 0x20, 0x85, 0xA0, 0x1680,
        *range(0x2000, 0x200B), 0x2028, 0x2029, 0x202F, 0x205F, 0x3000,
    ]
    targeted = [
        "", "none", "null", "None", "NONE", "inf", "+inf", "-inf", "infinity",
        "nan", "+nan", "-nan", "0x10", "0b10", "0o10", "1_0", "1__0", "_1",
        "1_", "1.", ".5", "1.5e2", "1_0.5_0", "١٢", "١_٠", "１.٥",
        "\u00851\u0085", "\ufeff1", "\x1c1", "\u00a01\u00a0", "1e1_0", "1_0e2",
    ]
    targeted += [f"{chr(cp)}1{chr(cp)}" for cp in float_whitespace]
    targeted += [f"{chr(cp)}1{chr(cp)}" for cp in (0xFEFF, *range(0x1C, 0x20))]
    cases = [
        [rng.choice(["int", "float", "boolean", "nullable", "string"]),
         "".join(rng.choice(alphabet) for _ in range(rng.randrange(0, 9)))]
        for _ in range(2000)
    ]
    cases += [
        [kind, value]
        for value in targeted
        for kind in ("int", "float", "boolean", "nullable", "string")
    ]
    return cases


def _expected(cases: list[list[object]]) -> list[dict[str, object]]:
    currents = {"int": 1, "float": 1.5, "boolean": True, "nullable": None, "string": "x"}
    expected = []
    for kind, value in cases:
        try:
            result = _parse_scalar(currents[kind], value)
            if result is None:
                expected.append({"ok": "null"})
            elif isinstance(result, bool):
                expected.append({"ok": "boolean", "value": result})
            elif isinstance(result, int):
                expected.append({"ok": "number", "value": result})
            elif isinstance(result, float):
                if math.isnan(result):
                    expected.append({"ok": "nan"})
                elif result == math.inf:
                    expected.append({"ok": "inf"})
                elif result == -math.inf:
                    expected.append({"ok": "-inf"})
                else:
                    expected.append({"ok": "number", "value": result})
            else:
                expected.append({"ok": "string", "value": result})
        except ValidationError as exc:
            expected.append({"error": str(exc)})
    return expected


def test_scalar_fuzz_matches_python(tmp_path: Path) -> None:
    cases = _cases()
    actual = _run_scalars(tmp_path, cases)
    expected = _expected(cases)
    assert len(actual) == len(expected)
    mismatches = [
        (case, want, got)
        for case, want, got in zip(cases, expected, actual, strict=True)
        if want != got
    ]
    assert not mismatches, "\n".join(
        f"{case!r}: expected {want}, got {got}" for case, want, got in mismatches[:20]
    )


def test_every_unicode_decimal_digit_matches_python(tmp_path: Path) -> None:
    """Every Nd code point maps to its CPython int/float value."""
    cases = []
    for codepoint in range(0x110000):
        char = chr(codepoint)
        if unicodedata.category(char) == "Nd":
            cases.extend((("int", char), ("float", char)))
    assert cases
    actual = _run_scalars(tmp_path, [list(case) for case in cases])
    expected = _expected([list(case) for case in cases])
    mismatches = [
        (case, want, got)
        for case, want, got in zip(cases, expected, actual, strict=True)
        if want != got
    ]
    assert not mismatches, "\n".join(
        f"U+{ord(case[1]):04X} {case[0]}: expected {want}, got {got}"
        for case, want, got in mismatches[:20]
    )


def test_repr_matches_cpython_for_unicode_corpus(tmp_path: Path) -> None:
    """pythonRepr is CPython repr() for controls, quotes and Unicode."""
    rng = random.Random(20261226)
    values = [chr(codepoint) for codepoint in range(0x100)]
    values += [
        "'\"\\", "a'b", 'a"b', "'\"", "\\",
        "\u0085", "\ufeff", "\u2028", "\U0001f600", "\U0010ffff",
        "\ud800", "a\ud800b", "\ue000", "\U000e0001",
    ]
    values += [
        "".join(chr(rng.randrange(0x110000)) for _ in range(rng.randrange(12)))
        for _ in range(2000)
    ]
    runner = tmp_path / "repr_runner.js"
    runner.write_text(
        REPR_RUNNER.replace(
            "__PYTHON__", (PROJECT / "gnome-extension/lib/python.js").as_uri()
        ),
        encoding="utf-8",
    )
    input_path = tmp_path / "repr-input.json"
    output_path = tmp_path / "repr-output.json"
    input_path.write_text(json.dumps(values), encoding="utf-8")
    subprocess.run(
        [GJS, "-m", str(runner), str(input_path), str(output_path)],
        check=True,
        timeout=120,
        env=_private_env(tmp_path),
    )
    actual = json.loads(output_path.read_text(encoding="utf-8"))
    expected = [repr(value) for value in values]
    mismatches = [
        (value, want, got)
        for value, want, got in zip(values, expected, actual, strict=True)
        if want != got
    ]
    assert not mismatches, "\n".join(
        f"{value!r}: expected {want!r}, got {got!r}"
        for value, want, got in mismatches[:20]
    )
