from __future__ import annotations

import json
from pathlib import Path

import pytest

from widgetry.cli import main
from widgetry.model import ConfigStore, save_config, default_config


def run(args, capsys):
    status = main(args)
    captured = capsys.readouterr()
    return status, captured.out, captured.err


def test_path_and_validate_missing_config(config_file, capsys):
    status, out, _ = run(["--config", str(config_file), "path"], capsys)
    assert status == 0
    assert out.strip() == str(config_file)
    status, out, _ = run(["--config", str(config_file), "validate"], capsys)
    assert status == 0
    assert "0 widget" in out


def test_add_list_set_move_remove(config_file, capsys):
    status, out, _ = run(
        ["--config", str(config_file), "add", "clock", "--title", "Desk clock"],
        capsys,
    )
    assert status == 0
    widget_id = out.strip().split()[-1]
    assert len(widget_id) == 12

    status, out, _ = run(["--config", str(config_file), "list", "--json"], capsys)
    assert status == 0
    payload = json.loads(out)
    assert len(payload["widgets"]) == 1
    assert payload["widgets"][0]["title"] == "Desk clock"

    status, _, _ = run(
        ["--config", str(config_file), "set", widget_id, "option.show_seconds", "true"],
        capsys,
    )
    assert status == 0
    store = ConfigStore(config_file).load()
    assert store.config.get(widget_id).options["show_seconds"] is True

    status, _, _ = run(
        ["--config", str(config_file), "set", widget_id, "enabled", "false"],
        capsys,
    )
    assert status == 0
    assert ConfigStore(config_file).load().config.get(widget_id).enabled is False

    status, _, _ = run(
        ["--config", str(config_file), "move", widget_id, "down"], capsys
    )
    assert status == 0
    status, out, _ = run(
        ["--config", str(config_file), "remove", widget_id], capsys
    )
    assert status == 0
    assert "Removed" in out


def test_import_conky_and_approve_command(config_file, tmp_path, capsys, monkeypatch):
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "state"))
    source = tmp_path / "demo.conkyrc"
    source.write_text(
        "conky.config = { alignment = 'top_left', gap_x = 12 };\n"
        "conky.text = [[\nCPU ${cpu}%\n]];\n"
    )
    status, out, _ = run(
        ["--config", str(config_file), "import-conky", str(source)], capsys
    )
    assert status == 0, out
    store = ConfigStore(config_file).load()
    assert store.config.widgets[-1].type == "template"
    assert "CPU ${cpu}%" in store.config.widgets[-1].options["template"]

    status, out, _ = run(
        ["--config", str(config_file), "add", "command", "--arg", "printf", "--arg", "hello"],
        capsys,
    )
    assert status == 0, out
    command_id = out.strip().split()[-1]
    status, out, _ = run(
        ["--config", str(config_file), "approve", command_id], capsys
    )
    assert status == 0, out
    assert "Approved" in out


def test_set_rejects_unknown_field_and_bad_bool(config_file, capsys):
    save_config(default_config(), config_file)
    widget_id = ConfigStore(config_file).load().config.widgets[0].id
    status, _, error = run(
        ["--config", str(config_file), "set", widget_id, "sparkline", "yes"], capsys
    )
    assert status == 1
    assert "settable fields" in error
    status, _, error = run(
        ["--config", str(config_file), "set", widget_id, "enabled", "perhaps"], capsys
    )
    assert status == 1
    assert "true or false" in error


def test_preset_requires_replace_for_existing_file(config_file, capsys):
    save_config(default_config(), config_file)
    status, _, error = run(
        ["--config", str(config_file), "preset", "minimal"], capsys
    )
    assert status == 1
    assert "--replace" in error
    status, out, _ = run(
        ["--config", str(config_file), "preset", "minimal", "--replace"], capsys
    )
    assert status == 0
    assert "1 widgets" in out
    assert len(ConfigStore(config_file).load().config.widgets) == 1


def test_snapshot_json_contains_live_sections(capsys):
    status, out, _ = run(["snapshot", "--json", "--interval", "0.05"], capsys)
    assert status == 0
    payload = json.loads(out)
    for key in ("cpu", "memory", "disk", "network", "uptime", "system"):
        assert key in payload
    assert payload["memory"]["total"] > 0


def test_snapshot_selected_types(capsys):
    status, out, _ = run(
        ["snapshot", "--json", "--interval", "0.05", "cpu", "memory"], capsys
    )
    assert status == 0
    assert set(json.loads(out)) == {"cpu", "memory"}


def test_malformed_config_does_not_get_replaced(config_file, capsys):
    config_file.parent.mkdir(parents=True)
    config_file.write_text("not json", encoding="utf-8")
    status, _, error = run(["--config", str(config_file), "add", "clock"], capsys)
    assert status == 1
    assert "read-only" in error
    assert config_file.read_text(encoding="utf-8") == "not json"


def test_version(capsys):
    with pytest.raises(SystemExit) as exit_info:
        main(["--version"])
    assert exit_info.value.code == 0
    assert "Widgetry" in capsys.readouterr().out


def test_desktop_path_notice(config_file, capsys, monkeypatch, tmp_path):
    xdg = tmp_path / "xdg"
    monkeypatch.setenv("XDG_CONFIG_HOME", str(xdg))
    monkeypatch.delenv("WIDGETRY_CONFIG", raising=False)
    monkeypatch.delenv("WIDGETRY_CONFIG_DIR", raising=False)
    desktop = xdg / "widgetry" / "config.json"

    status, out, error = run(["--config", str(config_file), "path"], capsys)
    assert status == 0
    assert out.strip() == str(config_file)
    assert error.strip() == f"the desktop reads {desktop}"

    status, out, error = run(["--config", str(desktop), "path"], capsys)
    assert status == 0
    assert out.strip() == str(desktop)
    assert error == ""

    monkeypatch.setenv("WIDGETRY_CONFIG", str(config_file))
    status, out, error = run(["path"], capsys)
    assert status == 0
    assert out.strip() == str(config_file)
    assert error.strip() == f"the desktop reads {desktop}"

def test_cli_waits_for_the_lock_then_exits_75(config_file, capsys):
    import time

    from widgetry.model import config_lock

    save_config(default_config(), config_file)
    widget_id = ConfigStore(config_file).load().config.widgets[0].id
    with config_lock(config_file, tool="prefs"):
        started = time.monotonic()
        status, _out, err = run(["--config", str(config_file), "set", widget_id, "title", "X"], capsys)
        assert status == 75 and "busy" in err
        assert time.monotonic() - started >= 1.9
    status, _out, _err = run(["--config", str(config_file), "set", widget_id, "title", "X"], capsys)
    assert status == 0
    assert ConfigStore(config_file).load().config.widgets[0].title == "X"
    assert not config_file.with_name("config.json.lock").exists()


def test_city_lookup_happens_before_the_lock(config_file, capsys, monkeypatch):
    from widgetry import weather

    lock = config_file.with_name("config.json.lock")
    seen = []

    def search(name):
        seen.append(lock.exists())
        return [{"name": "Oslo", "label": "Oslo, Norway", "latitude": 59.91, "longitude": 10.75}]

    monkeypatch.setattr(weather, "search", search)
    status, out, _err = run(["--config", str(config_file), "add", "weather", "--city", "Oslo"], capsys)
    assert status == 0 and "Using Oslo, Norway" in out
    assert seen == [False]
    assert ConfigStore(config_file).load().config.widgets[0].options["location"] == "Oslo"
