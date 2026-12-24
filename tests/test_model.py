from __future__ import annotations

import json
import os
import stat

import pytest

from widgetry.model import (
    MAX_WIDGETS,
    SCHEMA_VERSION,
    Config,
    ConfigStore,
    ConfigUnavailable,
    SchemaError,
    ValidationError,
    Widget,
    default_config,
    preset_config,
    save_config,
)


def test_default_config_is_valid_and_useful():
    config = default_config()
    assert [widget.type for widget in config.widgets] == ["clock", "cpu", "memory"]
    assert config.appearance.theme == "auto"
    assert config.to_dict()["schema_version"] == SCHEMA_VERSION


def test_widget_round_trip_preserves_options():
    original = Widget.create(
        "clock",
        title="Studio clock",
        monitor=1,
        anchor="bottom-left",
        x=100,
        y=80,
        width=320,
        refresh=0.5,
    )
    original.options["show_seconds"] = True
    restored = Widget.from_dict(json.loads(json.dumps(original.to_dict())))
    assert restored == original


def test_widget_rejects_unknown_type_and_options():
    with pytest.raises(ValidationError):
        Widget.create("spreadsheet")
    with pytest.raises(SchemaError):
        Widget.from_dict({"id": "one", "type": "cpu", "options": {"sparkline": True}})


def test_widget_validates_position_and_disk_path():
    with pytest.raises(ValidationError):
        Widget.create("cpu", width=20)
    with pytest.raises(ValidationError):
        Widget.create("disk", options={"path": "relative", "show_bar": True})
    with pytest.raises(ValidationError):
        Widget.create("cpu", anchor="middle")


def test_config_rejects_duplicate_ids():
    first = Widget.create("clock")
    second = Widget.create("cpu")
    second.id = first.id
    raw = {
        "schema_version": 1,
        "widgets": [first.to_dict(), second.to_dict()],
        "appearance": {},
    }
    with pytest.raises(SchemaError, match="unique"):
        Config.from_dict(raw)


def test_config_rejects_newer_schema_without_overwrite(config_file):
    config_file.parent.mkdir(parents=True)
    payload = {"schema_version": 999, "widgets": []}
    config_file.write_text(json.dumps(payload), encoding="utf-8")
    store = ConfigStore(config_file).load()
    assert store.read_only is True
    assert isinstance(store.load_error, ConfigUnavailable)
    with pytest.raises(ConfigUnavailable):
        store.save()
    assert json.loads(config_file.read_text(encoding="utf-8")) == payload


def test_malformed_config_is_preserved_read_only(config_file):
    config_file.parent.mkdir(parents=True)
    config_file.write_text("{not json", encoding="utf-8")
    store = ConfigStore(config_file).load()
    assert store.read_only is True
    assert store.loaded_from_disk is False
    assert config_file.read_text(encoding="utf-8") == "{not json"
    with pytest.raises(ConfigUnavailable):
        store.save()


def test_save_and_load_round_trip(config_file):
    config = preset_config("system")
    save_config(config, config_file)
    store = ConfigStore(config_file).load()
    assert store.load_error is None
    assert store.loaded_from_disk is True
    assert [w.type for w in store.config.widgets] == [
        "clock", "cpu", "memory", "disk", "network", "battery", "uptime"
    ]
    assert store.config.appearance == config.appearance


def test_atomic_save_permissions(config_file):
    save_config(default_config(), config_file)
    mode = stat.S_IMODE(os.stat(config_file).st_mode)
    assert mode == 0o600
    assert not list(config_file.parent.glob("*.tmp"))


def test_resolve_unique_id_prefix():
    config = Config()
    widget = Widget.create("clock")
    config.add(widget)
    assert config.resolve(widget.id[:5]) is widget
    with pytest.raises(ValidationError):
        config.resolve("does-not-exist")


def test_move_clamps_to_ends():
    config = Config()
    first = Widget.create("clock")
    second = Widget.create("cpu")
    config.add(first)
    config.add(second)
    config.move(first.id, -1)
    assert config.widgets[0] is first
    config.move(first.id, 1)
    assert config.widgets[1] is first
    config.move(first.id, 99)
    assert config.widgets[-1] is first


def test_widget_limit():
    config = Config()
    for _ in range(MAX_WIDGETS):
        config.add(Widget.create("clock"))
    with pytest.raises(ValidationError, match="more than"):
        config.add(Widget.create("cpu"))


def test_presets_and_appearance_preserved(config_file):
    store = ConfigStore(config_file)
    store.config.appearance.theme = "dark"
    store.config.appearance.accent = "purple"
    store.save()
    store.replace_with_preset("minimal")
    assert [w.type for w in store.config.widgets] == ["clock"]
    assert store.config.appearance.theme == "dark"
    assert store.config.appearance.accent == "purple"
    assert ConfigStore(config_file).load().config.appearance.theme == "dark"


def test_note_text_is_bounded():
    with pytest.raises(ValidationError):
        Widget.create("note", options={"text": "x" * 2001, "align": "left"})


def test_invalid_refresh_and_opacity_are_rejected():
    with pytest.raises(ValidationError):
        Widget.create("cpu", refresh=0.01)
    config = default_config()
    config.appearance.opacity = 0.0
    with pytest.raises(ValidationError):
        config.appearance.validate()

# -- Conflict safety (PARITY_PLAN.md 5.3) ----------------------------------
from pathlib import Path  # noqa: E402

from widgetry import model as model_module  # noqa: E402

VECTORS = json.loads((Path(__file__).parent / "fixtures" / "lock_vectors.json").read_text())


def test_lock_vectors_shared_with_javascript(tmp_path):
    (tmp_path / "sys" / "kernel" / "random").mkdir(parents=True)
    (tmp_path / "sys" / "kernel" / "random" / "boot_id").write_text(VECTORS["boot_id"] + "\n")
    for pid, text in VECTORS["proc"].items():
        (tmp_path / pid).mkdir()
        (tmp_path / pid / "stat").write_text(text)
    for vector in VECTORS["vectors"]:
        stale = model_module.lock_is_stale(vector["lock"], vector["age"], proc_root=tmp_path)
        assert ("stale" if stale else "live") == vector["expected"], vector["name"]


def test_signature_is_taken_before_the_rename_and_survives_it(config_file):
    store = ConfigStore(config_file)
    store.save()
    info = config_file.stat()
    assert store.signature == (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns)
    reloaded = ConfigStore(config_file).load()
    assert reloaded.signature == store.signature


def test_save_refuses_to_overwrite_an_outside_change(config_file):
    first = ConfigStore(config_file)
    first.save()
    second = ConfigStore(config_file).load()
    second.config.widgets[0].title = "From prefs"
    second.save(tool="prefs")
    first.config.widgets[1].title = "Stale edit"
    with pytest.raises(model_module.ConfigConflict):
        first.save()
    on_disk = ConfigStore(config_file).load().config
    assert on_disk.widgets[0].title == "From prefs" and on_disk.widgets[1].title != "Stale edit"
    # A fresh load then saves normally.
    first.load()
    first.config.widgets[1].title = "Retried"
    first.save()
    assert ConfigStore(config_file).load().config.widgets[1].title == "Retried"


def test_save_takes_and_releases_the_lock(config_file):
    store = ConfigStore(config_file)
    store.save()
    assert not config_file.with_name("config.json.lock").exists()
    with model_module.config_lock(config_file, tool="prefs"):
        with pytest.raises(model_module.ConfigBusy):
            store.save()  # our own pid holds a live lock: busy after the timeout
        store.save(locked=True)  # the holder may write
    assert not config_file.with_name("config.json.lock").exists()


def test_stale_locks_are_broken(config_file):
    store = ConfigStore(config_file)
    lock = config_file.with_name("config.json.lock")
    config_file.parent.mkdir(parents=True, exist_ok=True)
    lock.write_text(json.dumps({"pid": 2 ** 22 + 5, "boot_id": "x", "start_time": "1", "tool": "dead"}))
    store.save()
    assert not lock.exists()
    lock.write_text("")
    os.utime(lock, (0, 0))  # unreadable and old
    store.save()
    assert sorted(path.name for path in config_file.parent.iterdir()) == ["config.json"]


def test_lock_directory_is_private(tmp_path):
    path = tmp_path / "new" / "widgetry" / "config.json"
    with model_module.config_lock(path):
        assert stat.S_IMODE(path.parent.stat().st_mode) == 0o700
