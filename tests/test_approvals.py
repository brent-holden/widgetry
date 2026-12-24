from __future__ import annotations

import stat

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