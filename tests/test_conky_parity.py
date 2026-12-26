"""Temporary Python/JS parity for widgetry/conky.py (removed with Python)."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest

from widgetry import conky

PROJECT = Path(__file__).resolve().parents[1]
GJS = shutil.which("gjs")

pytestmark = pytest.mark.skipif(GJS is None, reason="gjs is not installed")

CASES = [
    # tests/test_template.py
    """
        conky.config = {
            alignment = 'bottom_right',
            gap_x = 24,
            gap_y = 48,
            minimum_width = 300,
            update_interval = 3,
        };
        conky.text = [[
        ${color white}$time
        CPU $cpu%
        ${exec echo no}
        ]];
    """,
    "alignment top_left\nTEXT\nhello $cpu\n",
    # tests/test_cli.py
    "conky.config = { alignment = 'top_left', gap_x = 12 };\n"
    "conky.text = [[\nCPU ${cpu}%\n]];\n",
    # Warnings and clamps
    "conky.config = { alignment = 'top_right' };",
    "alignment = 'somewhere_odd'\nTEXT\nx",
    "TEXT\n${exec echo one}\n${execi 5 echo two}\n${execpi 5 x}\n${texeci 5 y}\n${lua f}\n${lua_parse g}\n",
    "alignment = 'middle_right'\ngap_x = -5\ngap_y = 12.9\nminimum_width = 9999\n"
    "update_interval = 0.01\nconky.text = [=[\nhello\n]=]\n",
    "alignment='bottom_middle'\ngap_x=1.9\ngap_y=2.1\nminimum_width=100\n"
    "update_interval=999999\nTEXT\n${cpu}\n",
    "alignment = \"top_right\"\ngap_x = 0x10\nupdate_interval = 1e2\nTEXT\nx\n",
    "TEXT\nno trailing newline",
    "TEXT\r\nwindows\r\nlines\r\n",
    # Review edge cases: prototype anchors, float syntax, Python whitespace.
    "alignment = 'constructor'\nTEXT\nx",
    "alignment = '__proto__'\nTEXT\nx",
    "alignment = 'toString'\nTEXT\nx",
    "gap_x = '1._0'\nTEXT\nx",
    "gap_x = '1._0_1'\nTEXT\nx",
    "gap_x = '١٢'\nTEXT\nx",
    "gap_x\u0085=\u00855\nTEXT\nx",
    "gap_x\ufeff=\ufeff5\nTEXT\nx",
    "gap_x = '\u00855\u0085'\nTEXT\nx",
    "gap_x = '\ufeff5\ufeff'\nTEXT\nx",
    "gap_x = '1_0.5'\nTEXT\nx",
    "gap_x = '1.5_5'\nTEXT\nx",
    "gap_x = '1.'\nTEXT\nx",
    "gap_x = '.5'\nTEXT\nx",
    # CPython float() whitespace: White_Space only, not U+001C-U+001F.
    "gap_x = '\x1c1'\nTEXT\nx",
    "gap_x = '\x1cinf'\nTEXT\nx",
    "gap_x = '\x1c5\x1c'\nTEXT\nx",
    "gap_x\x1c=\x1c5\nTEXT\nx",
    "\x1cTEXT\x1c\nhello\n",
    "gap_x = '\x1d5\x1d'\nTEXT\nx",
    "gap_x = '\x1f5\x1f'\nTEXT\nx",
    "gap_x = '\x85'\nTEXT\nx",
    "gap_x = '\xa0'\nTEXT\nx",
    "gap_x = '\u2000'\nTEXT\nx",
    "gap_x = '\u3000'\nTEXT\nx",
    "gap_x = '\x855\x85'\nTEXT\nx",
    "gap_x = '\xa05\xa0'\nTEXT\nx",
    "gap_x = '\u20005\u2000'\nTEXT\nx",
    "gap_x = '\u30005\u3000'\nTEXT\nx",
    # Python repr() for alignment warnings.
    "alignment = '\x00'\nTEXT\nx",
    "alignment = '\x1b'\nTEXT\nx",
    "alignment = '\xad'\nTEXT\nx",
    "alignment = '\u2028'\nTEXT\nx",
    "alignment = 'é'\nTEXT\nx",
    "alignment = '中'\nTEXT\nx",
    "alignment = \"a'b\"\nTEXT\nx",
    "alignment = 'a\"b'\nTEXT\nx",
    "alignment = 'a\\\\b'\nTEXT\nx",
    "alignment = 'a\nb'\nTEXT\nx",
    "alignment = 'é\xad'\nTEXT\nx",
    # Additional whitespace, non-finite interval and repr coverage.
    "gap_x = '\x1d5\x1d'\nTEXT\nx",
    "gap_x = '\x1e5\x1e'\nTEXT\nx",
    "gap_x = '\x1f5\x1f'\nTEXT\nx",
    "gap_x = '\v5\v'\nTEXT\nx",
    "gap_x = '\f5\f'\nTEXT\nx",
    "gap_x = '\u20285\u2028'\nTEXT\nx",
    "gap_x = '\u20295\u2029'\nTEXT\nx",
    "gap_x = '  +1_0.5_0  '\nTEXT\nx",
    "update_interval = nan\nTEXT\nx",
    "update_interval = inf\nTEXT\nx",
    "alignment = 'a\tb'\nTEXT\nx",
    "alignment = 'a\rb'\nTEXT\nx",
    "alignment = '\x7f'\nTEXT\nx",
    "alignment = '\x85'\nTEXT\nx",
    "alignment = '\xa0'\nTEXT\nx",
    "alignment = '\ufeff'\nTEXT\nx",
    "alignment = '😀'\nTEXT\nx",
]

BYTE_CASES = [
    [],
    [0x41],
    [0xCB, 0xF5, 0xA7],
    [0xE2, 0x82],
    [0xE2, 0x82, 0x41],
    [0xED, 0xA0, 0x80],
    [0xF4, 0x90, 0x80, 0x80],
    [0xE2, 0x82, 0xAC],
    [0xC0, 0xAF],
    [0xE0, 0x80, 0xAF],
    [0xF0, 0x80, 0x80, 0xAF],
    [0xF5, 0x80, 0x80, 0x80],
    [0x80],
    [0xBF],
    [0xE2, 0x82, 0xAC, 0x41],
    [0xF0, 0x9F, 0x98, 0x80],
    [0xE0, 0xA0],
    [0xF0, 0x9F, 0x98],
    [0xC2, 0x41],
    [0xDF, 0xBF],
    [0xE1, 0x80, 0x41],
    [0xF4, 0x8F, 0xBF, 0xBF],
    [0xFE],
    [0xFF],
]

NON_FINITE_CASES = [
    "gap_x = 'nan'\nTEXT\nx",
    "gap_x = 'inf'\nTEXT\nx",
    "gap_x = '-inf'\nTEXT\nx",
    "gap_x = 'Infinity'\nTEXT\nx",
    "gap_x = '1e999'\nTEXT\nx",
    "gap_x = '-1e999'\nTEXT\nx",
]


def run_js(tmp_path: Path, request: dict) -> dict:
    source = tmp_path / "conky-request.json"
    source.write_text(json.dumps(request), encoding="utf-8")
    env = dict(os.environ)
    env["XDG_STATE_HOME"] = str(tmp_path / "state")
    result = subprocess.run(
        [GJS, "-m", str(PROJECT / "tests" / "conky_parity.js"), str(source)],
        cwd=PROJECT, env=env, capture_output=True, text=True, timeout=60, check=False)
    assert result.returncode == 0, result.stderr
    return json.loads(result.stdout)


def test_parse_conky_matches_python(tmp_path):
    js = run_js(tmp_path, {"texts": CASES})
    python = [conky.parse_conky(text) for text in CASES]
    assert js["texts"] == python


def test_parse_file_matches_python(tmp_path):
    paths = []
    good = tmp_path / "demo.conkyrc"
    good.write_text("alignment = 'bottom_left'\nTEXT\nCPU $cpu\n", encoding="utf-8")
    paths.append(good)
    bom = tmp_path / "bom.conkyrc"
    bom.write_bytes(b"\xef\xbb\xbfTEXT\nhello\n")
    paths.append(bom)
    invalid = tmp_path / "invalid.conkyrc"
    invalid.write_bytes(b"TEXT\n\xff\xfe\x80\n")
    paths.append(invalid)
    malformed = tmp_path / "malformed.conkyrc"
    malformed.write_bytes(b"TEXT\n\xcb\xf5\xa7\n")
    paths.append(malformed)

    js = run_js(tmp_path, {"files": [str(path) for path in paths]})
    python = [conky.parse_file(path) for path in paths]
    assert js["files"] == python


def test_decode_utf8_matches_cpython(tmp_path):
    js = run_js(tmp_path, {"bytes": BYTE_CASES})
    expected = [bytes(values).decode("utf-8", errors="replace") for values in BYTE_CASES]
    assert js["bytes"] == expected


def test_non_finite_geometry_errors_match_python(tmp_path):
    js = run_js(tmp_path, {"attempts": NON_FINITE_CASES})
    for text, attempt in zip(NON_FINITE_CASES, js["attempts"]):
        try:
            conky.parse_conky(text)
        except (ValueError, OverflowError):
            assert not attempt["ok"], text
            assert attempt["message"] == "cannot convert non-finite number to int"
        else:  # pragma: no cover - Python must reject these too
            raise AssertionError(f"Python accepted {text!r}")