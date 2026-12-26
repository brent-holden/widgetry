"""Temporary Python/JS parity for widgetry/layouts.py (removed with Python).

Run while both implementations exist. The JS side is exercised through
tests/layouts_parity.js; bundles are compared structurally because Python
writes integral floats as 1.0 and JSON.stringify as 1 (plan M9).
"""

from __future__ import annotations

import copy
import getpass
import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest

from widgetry import __version__
from widgetry.layouts import (
    FORMAT,
    SYNC_FILE,
    base_path,
    export_bundle,
    import_bundle,
    merge,
    parse_bundle,
    read_bundle,
    sync,
)
from widgetry.model import Config, Widget

PROJECT = Path(__file__).resolve().parents[1]
GJS = shutil.which("gjs")

pytestmark = pytest.mark.skipif(GJS is None, reason="gjs is not installed")


def layout(*widgets: Widget) -> Config:
    return Config(widgets=list(widgets))


def tasks(widget_id: str = "t1", path: str = "/home/someone/todo.txt") -> Widget:
    widget = Widget.create("tasks", id=widget_id)
    widget.options["file"] = path
    return widget


def bundle_dict(bundle) -> dict:
    return {"appearance": bundle.appearance, "widgets": bundle.widgets}


def report_dict(report) -> dict:
    return {
        "added": report.added,
        "removed": report.removed,
        "updated": report.updated,
        "conflicts": report.conflicts,
        "skipped": report.skipped,
        "sent": report.sent,
        "changed": report.changed,
        "lines": report.lines(),
    }


def bundle_of(config: Config) -> dict:
    return bundle_dict(parse_bundle(json.loads(json.dumps(export_bundle(config)))))


def without_generator(bundle: dict) -> dict:
    return {key: value for key, value in bundle.items() if key != "generator"}


def normalize_fresh(config: dict, notes: list[str], known_ids: set[str]):
    """Replace random 12-hex ids (fresh import ids) with stable placeholders."""
    mapping: dict[str, str] = {}
    for widget in config["widgets"]:
        if widget["id"] not in known_ids:
            mapping.setdefault(widget["id"], f"<fresh{len(mapping)}>")

    def substitute(text: str) -> str:
        for original, placeholder in mapping.items():
            text = text.replace(original, placeholder)
        return text

    normalized = json.loads(substitute(json.dumps(config)))
    return normalized, [substitute(note) for note in notes]


def run_js(tmp_path: Path, request: dict, state: Path | None = None,
           cwd: Path = PROJECT) -> dict:
    tmp_path.mkdir(parents=True, exist_ok=True)
    source = tmp_path / "request.json"
    source.write_text(json.dumps(request), encoding="utf-8")
    env = dict(os.environ)
    env["XDG_STATE_HOME"] = str(state or (tmp_path / "state"))
    result = subprocess.run(
        [GJS, "-m", str(PROJECT / "tests" / "layouts_parity.js"), str(source)],
        cwd=cwd, env=env, capture_output=True, text=True, timeout=60, check=False)
    assert result.returncode == 0, result.stderr
    return json.loads(result.stdout)


def test_export_matches_python(tmp_path):
    command = Widget.create("command", id="c1")
    command.options["argv"] = ["/usr/bin/uptime"]
    config = layout(tasks(), command, Widget.create("clock", id="k1"))
    js = run_js(tmp_path, {"op": "export", "config": config.to_dict()})
    assert js["ok"]
    python = json.loads(json.dumps(export_bundle(config)))
    assert without_generator(js["value"]) == without_generator(python)
    assert js["value"]["generator"] == "Widgetry 0.9.0"
    assert python["generator"] == f"Widgetry {__version__}"


def test_parse_matches_python(tmp_path):
    config = layout(tasks(), Widget.create("clock", id="k1"))
    raw = json.loads(json.dumps(export_bundle(config)))
    js = run_js(tmp_path, {"op": "parse", "raw": raw})
    assert js["ok"]
    assert js["value"] == bundle_dict(parse_bundle(raw))

    cases = [
        {"format": "something-else", "version": 1},
        {"format": FORMAT, "version": 2, "widgets": []},
        {"format": FORMAT, "version": 1, "widgets": [{"id": "x", "type": "nope"}]},
        {"format": FORMAT, "version": 1, "widgets": [
            Widget.create("clock", id="same").to_dict(),
            Widget.create("clock", id="same").to_dict(),
        ]},
        {"format": FORMAT, "version": 0},
        {"format": FORMAT, "version": True},
        {"format": FORMAT, "version": 1, "widgets": {}},
    ]
    for raw in cases:
        js = run_js(tmp_path, {"op": "parse", "raw": raw})
        assert not js["ok"]
        with pytest.raises(Exception) as caught:
            parse_bundle(raw)
        assert js["error"] == type(caught.value).__name__, (raw, js)


def test_import_add_and_replace_match_python(tmp_path):
    source = layout(tasks(), Widget.create("clock", id="k1"))
    bundle = bundle_of(source)

    mine = layout(tasks())
    before = json.loads(json.dumps(mine.to_dict()))
    python_notes = import_bundle(mine, parse_bundle(json.loads(json.dumps(export_bundle(source)))))
    js = run_js(tmp_path, {"op": "import", "config": before, "bundle": bundle, "replace": False})
    assert js["ok"]
    known = {widget["id"] for widget in before["widgets"]} | {widget["id"] for widget in bundle["widgets"]}
    python_config, python_notes_normalized = normalize_fresh(
        json.loads(json.dumps(mine.to_dict())), python_notes, known)
    js_config, js_notes = normalize_fresh(js["value"]["config"], js["value"]["notes"], known)
    assert js_config == python_config
    assert js_notes == python_notes_normalized

    mine = layout(tasks())
    mine.appearance.scale = 1.5
    other = layout(tasks(path="/elsewhere/todo.txt"), Widget.create("clock", id="k1"))
    other.appearance.accent = "yellow"
    before = json.loads(json.dumps(mine.to_dict()))
    python_notes = import_bundle(
        mine, parse_bundle(json.loads(json.dumps(export_bundle(other)))), replace=True)
    js = run_js(tmp_path, {
        "op": "import", "config": before, "bundle": bundle_of(other), "replace": True,
    })
    assert js["ok"]
    assert js["value"]["config"] == json.loads(json.dumps(mine.to_dict()))
    assert js["value"]["notes"] == python_notes


def test_merge_matches_python(tmp_path):
    base_config = layout(tasks(), Widget.create("clock", id="k1"), Widget.create("cpu", id="u1"))
    base = bundle_of(base_config)
    mine = Config.from_dict(base_config.to_dict())
    theirs = Config.from_dict(base_config.to_dict())
    theirs.widgets[1].title = "Time"
    theirs.widgets[1].x = 999
    mine.widgets[2].refresh = 10.0
    theirs.widgets[0].options["count"] = 9
    theirs.widgets.append(Widget.create("memory", id="m1"))
    python_config, python_report = merge(mine, parse_bundle(json.loads(json.dumps(export_bundle(theirs)))),
                                          parse_bundle(json.loads(json.dumps(export_bundle(base_config)))))
    js = run_js(tmp_path, {
        "op": "merge",
        "config": mine.to_dict(),
        "remote": bundle_of(theirs),
        "base": base,
        "prefer": "local",
    })
    assert js["ok"]
    assert js["value"]["config"] == json.loads(json.dumps(python_config.to_dict()))
    assert js["value"]["report"] == report_dict(python_report)

    # Removals and a conflict, then the remote-wins variant.
    base_config = layout(Widget.create("clock", id="k1"), Widget.create("cpu", id="u1"))
    base = bundle_of(base_config)
    mine = Config.from_dict(base_config.to_dict())
    theirs = Config.from_dict(base_config.to_dict())
    theirs.widgets = [widget for widget in theirs.widgets if widget.id != "u1"]
    mine.widgets[0].title = "Mine"
    theirs.widgets[0].title = "Theirs"
    for prefer in ("local", "remote"):
        python_config, python_report = merge(
            Config.from_dict(mine.to_dict()),
            parse_bundle(json.loads(json.dumps(export_bundle(theirs)))),
            parse_bundle(json.loads(json.dumps(export_bundle(base_config)))),
            prefer=prefer)
        js = run_js(tmp_path, {
            "op": "merge",
            "config": mine.to_dict(),
            "remote": bundle_of(theirs),
            "base": base,
            "prefer": prefer,
        })
        assert js["ok"]
        assert js["value"]["config"] == json.loads(json.dumps(python_config.to_dict()))
        assert js["value"]["report"] == report_dict(python_report)


def test_sync_matches_python(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "py-state"))
    py_shared = tmp_path / "py-shared"
    js_shared = tmp_path / "js-shared"
    py_shared.mkdir()
    js_shared.mkdir()
    py_a, py_b = tmp_path / "py-a.json", tmp_path / "py-b.json"
    js_a, js_b = tmp_path / "js-a.json", tmp_path / "js-b.json"
    config_a = layout(tasks(), Widget.create("clock", id="k1"))
    config_b = layout()

    assert run_js(tmp_path, {"op": "basePath", "directory": str(py_shared),
                             "configFile": str(py_a)},
                         state=tmp_path / "py-state")["value"] == str(base_path(py_shared, py_a))

    python_a, python_report_a = sync(Config.from_dict(config_a.to_dict()), py_shared, config_file=py_a)
    js_a_result = run_js(tmp_path, {"op": "sync", "config": config_a.to_dict(),
                                    "directory": str(js_shared), "configFile": str(js_a)},
                         state=tmp_path / "js-state")
    assert js_a_result["ok"]
    assert js_a_result["value"]["config"] == json.loads(json.dumps(python_a.to_dict()))
    assert js_a_result["value"]["report"] == report_dict(python_report_a)

    python_b, python_report_b = sync(Config(), py_shared, config_file=py_b)
    js_b_result = run_js(tmp_path, {"op": "sync", "config": config_b.to_dict(),
                                    "directory": str(js_shared), "configFile": str(js_b)},
                         state=tmp_path / "js-state")
    assert js_b_result["ok"]
    assert js_b_result["value"]["config"] == json.loads(json.dumps(python_b.to_dict()))
    assert js_b_result["value"]["report"] == report_dict(python_report_b)

    def shared_bundle(path: Path) -> dict:
        return without_generator(json.loads((path / SYNC_FILE).read_text()))

    assert shared_bundle(js_shared) == shared_bundle(py_shared)

    # A rename on the second computer reaches the first; local paths stay put.
    renamed = json.loads(json.dumps(python_b.to_dict()))
    renamed["widgets"][1]["title"] = "Renamed"
    python_b2, _ = sync(Config.from_dict(renamed), py_shared, config_file=py_b)
    js_b2 = run_js(tmp_path, {"op": "sync", "config": renamed,
                              "directory": str(js_shared), "configFile": str(js_b)},
                   state=tmp_path / "js-state")
    python_a2, python_report_a2 = sync(Config.from_dict(python_a.to_dict()), py_shared, config_file=py_a)
    js_a2 = run_js(tmp_path, {"op": "sync", "config": js_a_result["value"]["config"],
                              "directory": str(js_shared), "configFile": str(js_a)},
                   state=tmp_path / "js-state")
    assert js_b2["value"]["config"] == json.loads(json.dumps(python_b2.to_dict()))
    assert js_a2["value"]["config"] == json.loads(json.dumps(python_a2.to_dict()))
    assert js_a2["value"]["report"] == report_dict(python_report_a2)
    assert js_a2["value"]["report"]["updated"] == ["Renamed (k1)"]
    assert not js_a2["value"]["report"]["sent"]

    _, python_idle = sync(Config.from_dict(python_a2.to_dict()), py_shared, config_file=py_a)
    js_idle = run_js(tmp_path, {"op": "sync", "config": js_a2["value"]["config"],
                                "directory": str(js_shared), "configFile": str(js_a)},
                     state=tmp_path / "js-state")
    assert js_idle["value"]["report"]["lines"] == python_idle.lines() == []

def test_import_command_note_matches_python(tmp_path):
    command = Widget.create("command", id="c1")
    command.options["argv"] = ["/usr/bin/uptime"]
    source = layout(command)
    bundle = bundle_of(source)
    mine = layout()
    before = json.loads(json.dumps(mine.to_dict()))
    python_notes = import_bundle(mine, parse_bundle(json.loads(json.dumps(export_bundle(source)))))
    js = run_js(tmp_path, {"op": "import", "config": before, "bundle": bundle, "replace": False})
    assert js["ok"]
    assert python_notes == ["Command (c1) needs a local setting in Widgetry"]
    assert js["value"]["notes"] == python_notes
    assert js["value"]["config"] == json.loads(json.dumps(mine.to_dict()))


def test_read_bundle_rejects_non_integer_version(tmp_path):
    for literal in ("1.0", "1e0"):
        path = tmp_path / f"version-{literal}.json"
        path.write_text(
            '{"format": "widgetry-layout", "version": ' + literal + ', "widgets": []}')
        js = run_js(tmp_path, {"op": "read", "path": str(path)})
        assert not js["ok"]
        with pytest.raises(Exception) as caught:
            read_bundle(path)
        assert js["error"] == type(caught.value).__name__ == "SchemaError"
    path = tmp_path / "version-1.json"
    path.write_text('{"format": "widgetry-layout", "version": 1, "widgets": []}')
    assert run_js(tmp_path, {"op": "read", "path": str(path)})["ok"]


def test_base_path_matches_python_for_symlinks_and_users(tmp_path, monkeypatch):
    state = tmp_path / "state"
    monkeypatch.setenv("XDG_STATE_HOME", str(state))
    real = tmp_path / "real" / "sub"
    real.mkdir(parents=True)
    link = tmp_path / "link"
    link.symlink_to(real, target_is_directory=True)
    user = getpass.getuser()
    cases = [
        (str(link / ".." / "x"), str(link / ".." / "x" / "config.json")),
        (f"~{user}", f"~{user}/.config/widgetry/config.json"),
    ]
    for directory, config in cases:
        js = run_js(tmp_path, {"op": "basePath", "directory": directory,
                               "configFile": config}, state=state)
        assert js["ok"]
        assert js["value"] == str(base_path(directory, config))


def test_sync_empty_path_matches_python(tmp_path, monkeypatch):
    py_cwd = tmp_path / "py-cwd"
    js_cwd = tmp_path / "js-cwd"
    py_cwd.mkdir()
    js_cwd.mkdir()
    config = layout(Widget.create("clock", id="k1"))
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "py-state"))
    monkeypatch.chdir(py_cwd)
    python_config, python_report = sync(
        Config.from_dict(config.to_dict()), "", config_file=tmp_path / "py.json")
    js = run_js(tmp_path, {"op": "sync", "config": config.to_dict(), "directory": "",
                           "configFile": str(tmp_path / "js.json")},
                state=tmp_path / "js-state", cwd=js_cwd)
    assert js["ok"]
    assert js["value"]["config"] == json.loads(json.dumps(python_config.to_dict()))
    assert js["value"]["report"] == report_dict(python_report)
    assert (py_cwd / SYNC_FILE).is_file()
    assert (js_cwd / SYNC_FILE).is_file()


def raw_bundle(config: Config) -> dict:
    return json.loads(json.dumps(export_bundle(config)))


def check_merge(tmp_path: Path, config: dict, remote_config: Config,
                base_config: Config | None = None, prefer: str = "local") -> None:
    """One merge scenario through both implementations, comparing config and report."""
    remote_raw = raw_bundle(remote_config)
    base_raw = raw_bundle(base_config) if base_config is not None else None
    python_config, python_report = merge(
        Config.from_dict(copy.deepcopy(config)),
        parse_bundle(copy.deepcopy(remote_raw)),
        parse_bundle(copy.deepcopy(base_raw)) if base_raw is not None else None,
        prefer=prefer)
    js = run_js(tmp_path, {
        "op": "merge",
        "config": copy.deepcopy(config),
        "remote": bundle_dict(parse_bundle(copy.deepcopy(remote_raw))),
        "base": bundle_dict(parse_bundle(copy.deepcopy(base_raw))) if base_raw is not None else None,
        "prefer": prefer,
    })
    assert js["ok"]
    assert js["value"]["config"] == json.loads(json.dumps(python_config.to_dict()))
    assert js["value"]["report"] == report_dict(python_report)


def test_export_blanks_every_local_option_match_python(tmp_path):
    command = Widget.create("command", id="c1")
    command.options["argv"] = ["/usr/bin/uptime", "--secret"]
    backup = Widget.create("backup", id="b1")
    backup.options["file"] = "/home/someone/backup.tar"
    photo = Widget.create("photo", id="p1")
    photo.options["directory"] = "/home/someone/Pictures"
    config = layout(command, tasks(), backup, photo)
    js = run_js(tmp_path, {"op": "export", "config": config.to_dict()})
    assert js["ok"]
    python = raw_bundle(config)
    assert without_generator(js["value"]) == without_generator(python)
    assert not any("/home/someone" in json.dumps(widget) for widget in js["value"]["widgets"])
    assert js["value"]["widgets"][0]["options"]["argv"] == []
    assert js["value"]["widgets"][1]["options"]["file"] == ""
    assert js["value"]["widgets"][2]["options"]["file"] == ""
    assert js["value"]["widgets"][3]["options"]["directory"] == ""


def test_merge_field_union_and_removal_matrix_match_python(tmp_path):
    base_config = layout(Widget.create("clock", id="k1"), Widget.create("cpu", id="u1"))

    # Different fields changed on each side: union, no conflict.
    mine = Config.from_dict(base_config.to_dict())
    theirs = Config.from_dict(base_config.to_dict())
    mine.widgets[0].title = "Mine"
    theirs.widgets[0].refresh = 10
    check_merge(tmp_path, mine.to_dict(), theirs, base_config)

    # The same change on both sides is not a conflict.
    mine = Config.from_dict(base_config.to_dict())
    theirs = Config.from_dict(base_config.to_dict())
    mine.widgets[0].title = "Same"
    theirs.widgets[0].title = "Same"
    check_merge(tmp_path, mine.to_dict(), theirs, base_config)

    # Removed there but edited here: the local edit survives.
    mine = Config.from_dict(base_config.to_dict())
    theirs = Config.from_dict(base_config.to_dict())
    theirs.widgets = [widget for widget in theirs.widgets if widget.id != "u1"]
    mine.widgets[1].refresh = 10
    check_merge(tmp_path, mine.to_dict(), theirs, base_config)

    # Removed here but edited there: the remote edit comes back as added.
    mine = Config.from_dict(base_config.to_dict())
    theirs = Config.from_dict(base_config.to_dict())
    mine.widgets = [widget for widget in mine.widgets if widget.id != "u1"]
    theirs.widgets[1].refresh = 10
    check_merge(tmp_path, mine.to_dict(), theirs, base_config)


def test_merge_same_id_additions_and_type_reuse_match_python(tmp_path):
    mine = layout()
    local = Widget.create("clock", id="x")
    local.title = "Mine"
    mine.widgets.append(local)
    theirs = layout()
    remote = Widget.create("clock", id="x")
    remote.title = "Theirs"
    theirs.widgets.append(remote)
    for prefer in ("local", "remote"):
        check_merge(tmp_path, mine.to_dict(), theirs, None, prefer)

    base_config = layout(Widget.create("clock", id="x"))
    mine = Config.from_dict(base_config.to_dict())
    mine.widgets[0].title = "Mine"
    command = Widget.create("command", id="x")
    command.options["argv"] = ["/bin/true"]
    check_merge(tmp_path, mine.to_dict(), layout(command), base_config)


def test_merge_widget_limit_skip_matches_python(tmp_path):
    mine = layout(*[Widget.create("clock", id=f"k{index}") for index in range(40)])
    theirs = layout(Widget.create("memory", id="m1"))
    check_merge(tmp_path, mine.to_dict(), theirs)


@pytest.mark.parametrize("literal", [
    "1.0", "1e0", "1.00", "1E0", "-1", "0", "2", '"1"', "true", "null", "1",
])
def test_version_literals_match_python(tmp_path, literal):
    path = tmp_path / f"version-{abs(hash(literal))}.json"
    path.write_text(
        '{"format": "widgetry-layout", "version": ' + literal + ', "widgets": []}')
    js = run_js(tmp_path, {"op": "read", "path": str(path)})
    try:
        read_bundle(path)
        python_ok, python_error = True, None
    except Exception as caught:  # noqa: BLE001 - comparing the public failure
        python_ok, python_error = False, type(caught).__name__
    assert js["ok"] == python_ok
    if not python_ok:
        assert js["error"] == python_error


@pytest.mark.parametrize("text", [
    '{"format":"widgetry-layout","widgets":[],"version":1.0}',
    '{"format":"widgetry-layout","version":1,"version":1.0,"widgets":[]}',
    '{"format":"widgetry-layout","version":1.0,"version":1,"widgets":[]}',
])
def test_version_key_order_and_duplicates_match_python(tmp_path, text):
    path = tmp_path / "duplicate.json"
    path.write_text(text)
    js = run_js(tmp_path, {"op": "read", "path": str(path)})
    try:
        read_bundle(path)
        python_ok, python_error = True, None
    except Exception as caught:  # noqa: BLE001 - comparing the public failure
        python_ok, python_error = False, type(caught).__name__
    assert js["ok"] == python_ok
    if not python_ok:
        assert js["error"] == python_error


def test_base_path_relative_and_missing_matches_python(tmp_path, monkeypatch):
    state = tmp_path / "state"
    monkeypatch.setenv("XDG_STATE_HOME", str(state))
    monkeypatch.chdir(tmp_path)
    (tmp_path / "a" / "b").mkdir(parents=True)
    cases = [
        ("a/../b", "a/../b/config.json"),
        ("", "config.json"),
        (".", "./config.json"),
        ("missing/child", None),
    ]
    for directory, config in cases:
        js = run_js(tmp_path, {"op": "basePath", "directory": directory,
                               "configFile": config}, state=state, cwd=tmp_path)
        assert js["ok"]
        assert js["value"] == str(base_path(directory, config))


def test_read_bundle_invalid_utf8_matches_python(tmp_path):
    path = tmp_path / "invalid-utf8.json"
    path.write_bytes(b'\xff\xfe{}')
    js = run_js(tmp_path, {"op": "read", "path": str(path)})
    assert not js["ok"]
    assert js["error"] == "SchemaError"
    with pytest.raises(Exception) as caught:
        read_bundle(path)
    assert type(caught.value).__name__ == "SchemaError"
