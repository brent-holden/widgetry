"""The extension's strict validateConfig must agree with widgetry/model.py.

Each corpus entry is run through Config.from_dict (the oracle) and through
lib/config.js validateConfig under gjs; both must accept or both reject.
"""

from __future__ import annotations

import copy
import json
import shutil
import subprocess
from pathlib import Path

import pytest

from widgetry.model import Config, ConfigError, default_config

PROJECT = Path(__file__).resolve().parents[1]


def _base():
    return {"schema_version": 1, "appearance": {}, "widgets": []}


def _with(*widgets, **root):
    config = _base()
    config["widgets"] = list(widgets)
    config.update(root)
    return config


def _w(id_="w1", type_="clock", **fields):
    return {"id": id_, "type": type_, **fields}


STARTER = default_config().to_dict()

CORPUS = [
    # Valid
    ("starter", STARTER),
    ("empty widgets", _base()),
    ("widgets missing", {"schema_version": 1}),
    ("appearance missing", {"schema_version": 1, "widgets": []}),
    ("minimal widget", _with(_w())),
    ("full appearance", _with(appearance={"theme": "transparent", "accent": "purple",
                                          "scale": 2, "opacity": 0.25, "blur": False})),
    ("every type with defaults", _with(*[_w(f"t{i}", kind) for i, kind in enumerate([
        "clock", "cpu", "memory", "disk", "network", "battery", "temperature", "uptime",
        "system", "note", "fact", "weather", "netperf", "now_playing", "calendar",
        "processes", "gpu", "world_clock", "cores", "disk_io", "sky", "devices", "updates"])])),
    ("bounds", _with(_w(monitor=15, x=0, y=8192, width=140, refresh=0.25))),
    ("unknown top-level widget key ignored", _with(_w(colour="red"))),
    ("unknown root key ignored", _with(_w(), extra={"a": 1})),
    ("64-char id", _with(_w("a" * 64))),
    ("weather with city", _with(_w(type_="weather", options={
        "location": "Oslo", "latitude": 59.9, "longitude": 10.7, "units": "celsius"}))),
    ("netperf custom host", _with(_w(type_="netperf", options={"target": "custom", "host": "example.org"}))),
    ("netperf host with spaces stripped", _with(_w(type_="netperf", options={"host": " 10.0.0.1 "}))),
    ("world clock zones", _with(_w(type_="world_clock", options={"zones": ["UTC", "Asia/Tokyo"]}))),
    ("note 2000 chars", _with(_w(type_="note", options={"text": "é" * 2000}))),
    ("title 80 astral chars", _with(_w(title="😀" * 80))),
    ("disk absolute path", _with(_w(type_="disk", options={"path": "/home"}))),
    ("processes options", _with(_w(type_="processes", options={"sort": "memory", "count": 10, "group": False}))),
    ("calendar options", _with(_w(type_="calendar", options={"days": 31, "max_events": 1}))),
    ("forty widgets", _with(*[_w(f"w{i}") for i in range(40)])),
    ("sky null coordinates", _with(_w(type_="sky", options={"latitude": None, "longitude": None}))),
    ("network interfaces", _with(_w(type_="network", options={
        "interfaces": ["eth0", "wg0", "enp0s31f6"]}))),
    ("network interfaces eight", _with(_w(type_="network", options={
        "interfaces": ["a", "A-1_b.c", "x" * 32, "__proto__", "eth0.100",
                       "wg-0", "-", "eth7"]}))),
    ("font family", _with(_w(font_family="Cantarell"))),
    ("font family 100 chars", _with(_w(font_family="F" * 100))),
    ("font family empty means inherit", _with(_w(font_family=""))),
    ("font scale", _with(_w(font_scale=1.25))),
    ("font scale bounds", _with(_w(font_scale=0.5), _w("w2", font_scale=2.0))),
    ("font family and scale", _with(_w(font_family="Inter", font_scale=1.5))),
    # Invalid: root
    ("root is a list", []),
    ("root is a string", "config"),
    ("schema missing", {"widgets": []}),
    ("schema 2", _with(schema_version=2)),
    ("schema 0", _with(schema_version=0)),
    ("schema string", _with(schema_version="1")),
    ("schema bool", _with(schema_version=True)),
    ("widgets not a list", _with(widgets={"a": 1})),
    ("forty-one widgets", _with(*[_w(f"w{i}") for i in range(41)])),
    ("duplicate ids", _with(_w("a"), _w("a", "cpu"))),
    ("appearance not an object", _with(appearance=[])),
    ("bad theme", _with(appearance={"theme": "neon"})),
    ("bad accent", _with(appearance={"accent": "pink"})),
    ("scale too big", _with(appearance={"scale": 2.5})),
    ("opacity string", _with(appearance={"opacity": "0.5"})),
    ("blur number", _with(appearance={"blur": 1})),
    # Invalid: widget
    ("widget not an object", _with("clock")),
    ("id missing", _with({"type": "clock"})),
    ("id with slash", _with(_w("../x"))),
    ("id with newline", _with(_w("abc\n"))),
    ("id leading dash", _with(_w("-a"))),
    ("id 65 chars", _with(_w("a" * 65))),
    ("id number", _with(_w(7))),
    ("unknown type", _with(_w(type_="command"))),
    ("prototype type", _with(_w(type_="toString"))),
    ("title empty", _with(_w(title="   "))),
    ("title null", _with(_w(title=None))),
    ("title 81 chars", _with(_w(title="t" * 81))),
    ("title with NUL", _with(_w(title="a\x00b"))),
    ("monitor 16", _with(_w(monitor=16))),
    ("x negative", _with(_w(x=-1))),
    ("x fraction", _with(_w(x=1.5))),
    ("width too small", _with(_w(width=139))),
    ("refresh too small", _with(_w(refresh=0.1))),
    ("refresh bool", _with(_w(refresh=True))),
    ("enabled string", _with(_w(enabled="yes"))),
    ("bad anchor", _with(_w(anchor="center"))),
    ("font family 101 chars", _with(_w(font_family="F" * 101))),
    ("font family number", _with(_w(font_family=5))),
    ("font family newline", _with(_w(font_family="Bad\nFamily"))),
    ("font family soft hyphen", _with(_w(font_family="Bad­Family"))),
    ("font scale too small", _with(_w(font_scale=0.49))),
    ("font scale too big", _with(_w(font_scale=2.01))),
    ("font scale string", _with(_w(font_scale="1.0"))),
    ("font scale bool", _with(_w(font_scale=True))),
    # Invalid: options
    ("options not an object", _with(_w(options=[]))),
    ("unknown option", _with(_w(options={"colour": "red"}))),
    ("boolean option as number", _with(_w(options={"show_date": 1}))),
    ("bad time format", _with(_w(options={"time_format": "36-hour"}))),
    ("count 11", _with(_w(type_="processes", options={"count": 11}))),
    ("days fraction", _with(_w(type_="calendar", options={"days": 2.5}))),
    ("host looks like an option", _with(_w(type_="netperf", options={"host": "-f"}))),
    ("custom target without host", _with(_w(type_="netperf", options={"target": "custom"}))),
    ("zones empty", _with(_w(type_="world_clock", options={"zones": []}))),
    ("zones seven", _with(_w(type_="world_clock", options={"zones": ["UTC"] * 7}))),
    ("zone unknown", _with(_w(type_="world_clock", options={"zones": ["Mars/Olympus"]}))),
    ("zone without slash", _with(_w(type_="world_clock", options={"zones": ["EST5EDT"]}))),
    ("relative disk path", _with(_w(type_="disk", options={"path": "home"}))),
    ("empty disk path", _with(_w(type_="disk", options={"path": ""}))),
    ("note too long", _with(_w(type_="note", options={"text": "n" * 2001}))),
    ("latitude without longitude", _with(_w(type_="weather", options={"latitude": 10.0}))),
    ("latitude out of range", _with(_w(type_="sky", options={"latitude": 91.0, "longitude": 0.0}))),
    ("bad units", _with(_w(type_="weather", options={"units": "kelvin"}))),
    ("network interface with a space", _with(_w(type_="network", options={
        "interfaces": ["eth 0"]}))),
    ("network interface too long", _with(_w(type_="network", options={
        "interfaces": ["a" * 33]}))),
    ("network interfaces nine", _with(_w(type_="network", options={
        "interfaces": [f"eth{i}" for i in range(9)]}))),
    ("network interfaces not a list", _with(_w(type_="network", options={
        "interfaces": "eth0"}))),
    ("network interface empty", _with(_w(type_="network", options={
        "interfaces": [""]}))),
    ("network interface slash", _with(_w(type_="network", options={
        "interfaces": ["eth/0"]}))),
    ("network interface unicode", _with(_w(type_="network", options={
        "interfaces": ["ethé"]}))),
    ("network interface newline", _with(_w(type_="network", options={
        "interfaces": ["eth0\n"]}))),
    ("network interface number", _with(_w(type_="network", options={
        "interfaces": [3]}))),
    # Shared command-argv policy: one code point per case.
    ("command argv ascii", _with(_w(type_="command", options={"argv": ["printf", "hello"]}))),
    ("command argv soft hyphen", _with(_w(type_="command", options={"argv": ["printf", "a­b"]}))),
    ("command argv arabic letter mark", _with(_w(type_="command", options={"argv": ["printf", "a؜b"]}))),
    ("command argv mongolian vowel separator", _with(_w(type_="command", options={
        "argv": ["printf", "a᠎b"]}))),
    ("command argv zero width space", _with(_w(type_="command", options={"argv": ["printf", "a​b"]}))),
    ("command argv bidi override", _with(_w(type_="command", options={"argv": ["printf", "a‮b"]}))),
    ("command argv bom", _with(_w(type_="command", options={"argv": ["printf", "a﻿b"]}))),
    ("command argv lone surrogate", _with(_w(type_="command", options={"argv": ["printf", "a\ud800b"]}))),
    ("command argv 512 astral", _with(_w(type_="command", options={"argv": ["😀" * 512]}))),
    ("command argv 513 astral", _with(_w(type_="command", options={"argv": ["😀" * 513]}))),
]

# Known gap, not in the corpus: JSON cannot tell 2 from 2.0 in GJS, so
# validateConfig accepts "x": 2.0 while Python rejects it as a float.


def _python_ok(raw) -> bool:
    try:
        Config.from_dict(copy.deepcopy(raw))
    except ConfigError:
        return False
    return True


def test_corpus_is_large_enough():
    assert len(CORPUS) >= 60
    assert len({name for name, _ in CORPUS}) == len(CORPUS)


def test_validate_config_agrees_with_model_py(tmp_path):
    gjs = shutil.which("gjs")
    if gjs is None:
        pytest.skip("gjs is not installed")
    corpus = tmp_path / "corpus.json"
    corpus.write_text(json.dumps([raw for _, raw in CORPUS]))
    result = subprocess.run([gjs, "-m", str(PROJECT / "tests" / "js_validate_config.js"),
                             str(corpus)], cwd=PROJECT, capture_output=True, text=True,
                            timeout=60, check=False)
    assert result.returncode == 0, result.stderr
    verdicts = json.loads(result.stdout)
    disagreements = []
    for (name, raw), js_error in zip(CORPUS, verdicts, strict=True):
        if _python_ok(raw) != (js_error is None):
            disagreements.append(f"{name}: python={'ok' if _python_ok(raw) else 'reject'} "
                                 f"js={js_error or 'ok'}")
    assert not disagreements, "\n".join(disagreements)
