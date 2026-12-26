from __future__ import annotations

import stat

import pytest

from widgetry import approvals


def test_approval_is_exact_and_private(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path))
    argv = ["printf", "hello world"]
    assert not approvals.is_approved("cmd", argv)
    assert approvals.approve("cmd", argv)
    assert approvals.is_approved("cmd", argv)
    assert not approvals.is_approved("cmd", ["printf", "goodbye"])
    assert not approvals.is_approved("other", argv)

    key = tmp_path / "widgetry" / "approval-key"
    store = tmp_path / "widgetry" / "approvals.json"
    assert stat.S_IMODE(key.stat().st_mode) == 0o600
    assert stat.S_IMODE(store.stat().st_mode) == 0o600

    approvals.revoke("cmd")
    assert not approvals.is_approved("cmd", argv)


def test_plugin_approvals_are_namespaced(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path))
    argv = ["my-script", "--json"]
    approval_id = approvals.plugin_id("demo")
    assert approval_id == "plugin:demo"
    assert approvals.approve(approval_id, argv)
    assert approvals.is_approved(approval_id, argv)
    # Neither a widget with the plugin's id nor another argv is approved.
    assert not approvals.is_approved("demo", argv)
    assert not approvals.is_approved(approval_id, ["other"])
    approvals.revoke(approval_id)
    assert not approvals.is_approved(approval_id, argv)


def test_plugin_approval_is_exact_argv_not_prefix_or_substring(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path))
    approval_id = approvals.plugin_id("demo")
    argv = ["my-script", "--json"]
    assert approvals.approve(approval_id, argv)
    assert approvals.is_approved(approval_id, argv)
    for other in (
        ["my-script"],                       # prefix
        ["my-script", "--json", "extra"],    # extension
        ["my-script", "--jso"],              # truncation
        ["my-script", "--json "],            # different bytes
        ["xmy-script", "--json"],            # different command
        ["my-script --json"],                # one joined argument
        ["my-script", "--json\n"],           # no newline aliasing
        [],
    ):
        assert not approvals.is_approved(approval_id, other), other


def test_plugin_approval_id_cannot_collide_with_a_widget_id(tmp_path, monkeypatch):
    from widgetry.model import SchemaError, Widget

    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path))
    argv = ["my-script", "--json"]
    approval_id = approvals.plugin_id("demo")
    assert approval_id == "plugin:demo"
    # The widget schema cannot represent the approval id, so a config can
    # never grant a plugin command through a widget named "plugin:demo".
    with pytest.raises(SchemaError):
        Widget.from_dict({"id": approval_id, "type": "clock"})

    assert approvals.approve(approval_id, argv)
    assert approvals.approve("demo", argv)
    assert approvals.is_approved(approval_id, argv)
    assert approvals.is_approved("demo", argv)
    approvals.revoke("demo")
    assert approvals.is_approved(approval_id, argv)
    assert not approvals.is_approved("demo", argv)
