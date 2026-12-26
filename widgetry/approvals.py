"""Per-user approval for Command widgets.

Approvals live outside config.json, so a program that can rewrite the config
cannot approve its own command. The HMAC key is local to this user and
machine; copying a config elsewhere does not carry approval with it.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import secrets
import time
from pathlib import Path
from typing import Any

from .model import atomic_write


def state_dir() -> Path:
    base = os.environ.get("XDG_STATE_HOME")
    return (Path(base) if base else Path.home() / ".local" / "state") / "widgetry"


def _key_path() -> Path:
    return state_dir() / "approval-key"


def _approvals_path() -> Path:
    return state_dir() / "approvals.json"


def _read_key(create: bool = False) -> bytes | None:
    path = _key_path()
    try:
        key = path.read_bytes()
        if len(key) >= 32:
            return key
    except OSError:
        pass
    if not create:
        return None
    try:
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        try:
            return path.read_bytes()
        except OSError:
            return None
    except OSError:
        return None
    key = secrets.token_bytes(32)
    try:
        with os.fdopen(descriptor, "wb") as handle:
            handle.write(key)
    except OSError:
        return None
    return key


def plugin_id(plugin_id: str) -> str:
    """Approval id for a plugin's command source.

    Widget ids cannot contain ':', so this can never collide with a Command
    widget approval.
    """

    return f"plugin:{plugin_id}"


def _message(widget_id: str, argv: list[str]) -> bytes:
    return "\n".join([widget_id, *argv]).encode("utf-8")


def approval_token(widget_id: str, argv: list[str], *, create: bool = False) -> str | None:
    key = _read_key(create=create)
    if key is None:
        return None
    return hmac.new(key, _message(widget_id, argv), hashlib.sha256).hexdigest()


def _load() -> dict[str, Any]:
    try:
        data = json.loads(_approvals_path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {"version": 1, "approvals": {}}
    if not isinstance(data, dict) or not isinstance(data.get("approvals"), dict):
        return {"version": 1, "approvals": {}}
    return data


def _save(data: dict[str, Any]) -> None:
    atomic_write(
        _approvals_path(),
        (json.dumps(data, sort_keys=True) + "\n").encode("utf-8"),
        mode=0o600,
    )


def is_approved(widget_id: str, argv: list[str]) -> bool:
    token = approval_token(widget_id, argv)
    if token is None:
        return False
    entry = _load()["approvals"].get(token)
    return bool(
        isinstance(entry, dict)
        and entry.get("id") == widget_id
        and entry.get("argv") == list(argv)
    )


def approve(widget_id: str, argv: list[str]) -> bool:
    token = approval_token(widget_id, argv, create=True)
    if token is None:
        return False
    data = _load()
    data["approvals"][token] = {
        "id": widget_id,
        "argv": list(argv),
        "approved_at": int(time.time()),
    }
    _save(data)
    return True


def revoke(widget_id: str) -> None:
    data = _load()
    data["approvals"] = {
        token: entry for token, entry in data["approvals"].items()
        if not isinstance(entry, dict) or entry.get("id") != widget_id
    }
    _save(data)