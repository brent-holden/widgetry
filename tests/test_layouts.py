from __future__ import annotations

import json

import pytest

from widgetry import cli
from widgetry.layouts import (
    FORMAT,
    SYNC_FILE,
    base_path,
    export_bundle,
    import_bundle,
    merge,
    parse_bundle,
    sync,
)
from widgetry.model import Config, ConfigUnavailable, SchemaError, ValidationError, Widget


def layout(*widgets: Widget) -> Config:
    return Config(widgets=list(widgets))


def tasks(widget_id: str = "t1", path: str = "/home/someone/todo.txt") -> Widget:
    widget = Widget.create("tasks", id=widget_id)
    widget.options["file"] = path
    return widget


def bundle_of(config: Config):
    return parse_bundle(json.loads(json.dumps(export_bundle(config))))


@pytest.fixture(autouse=True)
def state(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))


def test_export_blanks_local_paths_and_commands():
    command = Widget.create("command", id="c1")
    command.options["argv"] = ["/usr/bin/uptime"]
    bundle = export_bundle(layout(tasks(), command, Widget.create("clock", id="k1")))
    assert bundle["format"] == FORMAT and bundle["version"] == 1
    text = json.dumps(bundle)
    assert "/home/someone" not in text and "uptime" not in text
    assert [w["id"] for w in bundle["widgets"]] == ["t1", "c1", "k1"]


def test_parse_rejects_foreign_newer_and_invalid_files():
    with pytest.raises(SchemaError):
        parse_bundle({"format": "something-else", "version": 1})
    with pytest.raises(ConfigUnavailable):
        parse_bundle({"format": FORMAT, "version": 2, "widgets": []})
    with pytest.raises(SchemaError):
        parse_bundle({"format": FORMAT, "version": 1, "widgets": [{"id": "x", "type": "nope"}]})
    with pytest.raises(SchemaError):
        clock = Widget.create("clock", id="same").to_dict()
        parse_bundle({"format": FORMAT, "version": 1, "widgets": [clock, clock]})


def test_import_adds_with_fresh_ids_and_replace_keeps_local_settings():
    mine = layout(tasks())
    notes = import_bundle(mine, bundle_of(layout(tasks(), Widget.create("clock", id="k1"))))
    assert len(mine.widgets) == 3 and len({w.id for w in mine.widgets}) == 3
    assert mine.widgets[0].options["file"] == "/home/someone/todo.txt"
    assert len(notes) == 1 and "needs a local setting" in notes[0]

    mine = layout(tasks())
    mine.appearance.scale = 1.5
    other = layout(tasks(path="/elsewhere/todo.txt"), Widget.create("clock", id="k1"))
    other.appearance.accent = "yellow"
    import_bundle(mine, bundle_of(other), replace=True)
    assert [w.id for w in mine.widgets] == ["t1", "k1"]
    assert mine.widgets[0].options["file"] == "/home/someone/todo.txt"
    assert (mine.appearance.accent, mine.appearance.scale) == ("yellow", 1.5)


def test_import_respects_the_widget_limit():
    mine = layout(*[Widget.create("clock", id=f"k{i}") for i in range(39)])
    with pytest.raises(ValidationError):
        import_bundle(mine, bundle_of(layout(Widget.create("cpu", id="a"), Widget.create("cpu", id="b"))))


def test_merge_takes_changes_from_either_side_and_keeps_placement_local():
    base_config = layout(tasks(), Widget.create("clock", id="k1"), Widget.create("cpu", id="u1"))
    base = bundle_of(base_config)
    mine = Config.from_dict(base_config.to_dict())
    theirs = Config.from_dict(base_config.to_dict())
    theirs.widgets[1].title = "Time"          # changed there
    theirs.widgets[1].x = 999                 # placement: ignored
    mine.widgets[2].refresh = 10.0            # changed here
    theirs.widgets[0].options["count"] = 9    # option changed there
    theirs.widgets.append(Widget.create("memory", id="m1"))  # added there
    merged, report = merge(mine, bundle_of(theirs), base)
    by_id = {w.id: w for w in merged.widgets}
    assert by_id["k1"].title == "Time" and by_id["k1"].x == mine.widgets[1].x
    assert by_id["u1"].refresh == 10.0
    assert by_id["t1"].options["count"] == 9
    assert by_id["t1"].options["file"] == "/home/someone/todo.txt"
    assert "m1" in by_id and report.added == ["Memory (m1)"]
    assert not report.conflicts


def test_merge_handles_removals_and_conflicts():
    base_config = layout(Widget.create("clock", id="k1"), Widget.create("cpu", id="u1"))
    base = bundle_of(base_config)
    mine = Config.from_dict(base_config.to_dict())
    theirs = Config.from_dict(base_config.to_dict())
    theirs.widgets = [w for w in theirs.widgets if w.id != "u1"]  # removed there
    mine.widgets[0].title = "Mine"
    theirs.widgets[0].title = "Theirs"
    merged, report = merge(mine, bundle_of(theirs), base)
    assert [w.id for w in merged.widgets] == ["k1"] and merged.widgets[0].title == "Mine"
    assert report.removed == ["CPU (u1)"] and report.conflicts == ["Mine (k1)"]
    merged, _ = merge(mine, bundle_of(theirs), base, prefer="remote")
    assert merged.widgets[0].title == "Theirs"
    # Removed here and unchanged there: it stays removed.
    mine.widgets = [w for w in mine.widgets if w.id != "k1"]
    merged, report = merge(mine, bundle_of(base_config), base)
    assert [w.id for w in merged.widgets] == ["u1"] and not report.added


def test_sync_round_trip_between_two_computers(tmp_path, monkeypatch):
    shared = tmp_path / "shared"
    shared.mkdir()
    first, second = tmp_path / "a.json", tmp_path / "b.json"
    a = layout(tasks(), Widget.create("clock", id="k1"))
    a, report = sync(a, shared, config_file=first)
    assert report.sent and (shared / SYNC_FILE).exists()
    assert "/home/someone" not in (shared / SYNC_FILE).read_text()
    b, report = sync(Config(), shared, config_file=second)
    assert [w.id for w in b.widgets] == ["t1", "k1"] and b.widgets[0].options["file"] == ""
    assert base_path(shared, first) != base_path(shared, second)
    b.widgets[1].title = "Renamed"
    b, _ = sync(b, shared, config_file=second)
    a, report = sync(a, shared, config_file=first)
    assert a.widgets[1].title == "Renamed" and a.widgets[0].options["file"] == "/home/someone/todo.txt"
    assert report.updated == ["Renamed (k1)"] and not report.sent
    _, report = sync(a, shared, config_file=first)
    assert report.lines() == []


def test_cli_export_import_and_sync(tmp_path, capsys):
    source, target = tmp_path / "a.json", tmp_path / "b.json"
    assert cli.main(["--config", str(source), "preset", "starter"]) == 0
    out = tmp_path / "layout.json"
    assert cli.main(["--config", str(source), "export", str(out)]) == 0
    assert cli.main(["--config", str(target), "import", str(out)]) == 0
    assert len(json.loads(target.read_text())["widgets"]) == 3
    shared = tmp_path / "shared"
    shared.mkdir()
    capsys.readouterr()
    assert cli.main(["--config", str(source), "sync", str(shared), "--dry-run"]) == 0
    assert "dry run" in capsys.readouterr().out and not (shared / SYNC_FILE).exists()
    assert cli.main(["--config", str(source), "sync", str(shared)]) == 0
    assert (shared / SYNC_FILE).exists()
    assert cli.main(["--config", str(target), "sync", str(tmp_path / "missing")]) == 1
