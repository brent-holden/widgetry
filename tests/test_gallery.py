"""widgetry/gallery.py and lib/gallery.js must sort, search and suggest alike."""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest

from widgetry import gallery
from widgetry.model import WIDGET_TYPES

PROJECT = Path(__file__).resolve().parents[1]
QUERIES = ["", "music", "time", "RAM", "rain", "nvidia", "to do", "zzz", "home assist", "pi", "copy paste"]
SIGNALS = [([], []), (["battery", "media_app"], ["clock"]), (["calendar_app", "nvidia", "pictures"], []),
           (["syncthing", "deja_dup", "bluetooth", "todo_txt"], ["syncthing", "weather"])]
APPS = [(["org.gnome.Calendar.desktop", "spotify.desktop"], {}),
        (["org.gnome.DejaDup.desktop"], {"battery": True, "pictures": True}),
        ([], {"syncthing": True, "nvidia": False})]


def test_every_type_is_in_exactly_one_category_with_keywords():
    order = gallery.gallery_order()
    assert sorted(order) == sorted(WIDGET_TYPES) and len(order) == len(set(order))
    assert set(gallery.KEYWORDS) == set(WIDGET_TYPES)
    assert {rule[0] for rule in gallery.RULES} <= set(WIDGET_TYPES)


def test_search_and_suggestions():
    assert gallery.search("music") == ["now_playing"]
    assert gallery.search("ram") == ["memory"]
    assert gallery.search("") == gallery.gallery_order()
    assert gallery.search("zzz") == []
    assert gallery.suggest([], []) == [("weather", "Popular"), ("clock", "Popular"), ("cpu", "Popular")]
    picks = gallery.suggest(["battery", "calendar_app", "media_app", "nvidia"], ["calendar"])
    assert [t for t, _ in picks] == ["next_meeting", "battery", "now_playing", "gpu"]
    assert gallery.signals_from(["org.gnome.Calendar.desktop"], battery=True) == {"calendar_app", "battery"}


def test_gather_signals_reads_only_local_facts(tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    (tmp_path / "todo.txt").write_text("(A) Write tests\n")
    (tmp_path / "state" / "syncthing").mkdir(parents=True)
    (tmp_path / "state" / "syncthing" / "config.xml").write_text("<configuration/>")
    found = gallery.gather_signals(["org.gnome.Music.desktop"])
    assert {"todo_txt", "syncthing", "media_app"} <= found


def test_python_and_javascript_agree():
    gjs = shutil.which("gjs")
    if gjs is None:
        pytest.skip("gjs is not installed")
    payload = json.dumps([QUERIES, SIGNALS, APPS])
    result = subprocess.run([gjs, "-m", str(PROJECT / "tests" / "gallery_dump.js"), payload], cwd=PROJECT,
                            capture_output=True, text=True, timeout=60, check=False)
    assert result.returncode == 0, result.stderr
    js = json.loads(result.stdout)
    assert js["categories"] == [[c, label, types] for c, label, types in gallery.CATEGORIES]
    assert js["keywords"] == gallery.KEYWORDS
    assert js["rules"] == [list(rule) for rule in gallery.RULES]
    assert js["apps"] == [list(gallery.CALENDAR_APPS), list(gallery.MEDIA_APPS), list(gallery.PHOTO_SUFFIXES)]
    assert js["max"] == gallery.MAX_SUGGESTIONS
    assert js["search"] == [gallery.search(query) for query in QUERIES]
    assert js["suggest"] == [[list(pair) for pair in gallery.suggest(s, e)] for s, e in SIGNALS]
    assert js["signals"] == [sorted(gallery.signals_from(apps, **facts)) for apps, facts in APPS]
