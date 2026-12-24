"""Tokens and passwords for online widgets, kept out of config.json.

config.json is shared, readable, and may be copied between machines, so
secrets live in ``~/.local/state/widgetry/credentials.json`` (mode 0600),
keyed by widget id. Each secret is bound to the address it was entered for:
if the widget's URL or server later changes (by any writer of config.json),
the secret is withheld instead of being sent to the new host.
``gnome-extension/lib/credentials.js`` reads and writes the same file.
"""

from __future__ import annotations

import json
import time
from typing import Any

from .approvals import state_dir
from .model import atomic_write

VERSION = 1


def _path():
    return state_dir() / "credentials.json"


def _load() -> dict[str, Any]:
    try:
        data = json.loads(_path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {"version": VERSION, "widgets": {}}
    if not isinstance(data, dict) or not isinstance(data.get("widgets"), dict):
        return {"version": VERSION, "widgets": {}}
    return data


def _save(data: dict[str, Any]) -> None:
    atomic_write(_path(), (json.dumps(data, sort_keys=True) + "\n").encode("utf-8"), mode=0o600)


# Cards ask for secrets on every refresh; keep the parsed file for a few seconds.
CACHE_SECONDS = 5.0
_cache: dict[str, Any] = {"data": None, "at": 0.0, "path": None}


def _load_cached() -> dict[str, Any]:
    now = time.monotonic()
    path = _path()
    if _cache["data"] is None or _cache["path"] != path or now - _cache["at"] > CACHE_SECONDS:
        _cache.update(data=_load(), at=now, path=path)
    return _cache["data"]


def get(widget_id: str, name: str, bound: str = "") -> str | None:
    """The secret, or None when missing or entered for a different address."""

    entry = _load_cached()["widgets"].get(widget_id, {}).get(name)
    if not isinstance(entry, dict) or not isinstance(entry.get("value"), str):
        return None
    if entry.get("bound", "") != bound:
        return None
    return entry["value"] or None


def has(widget_id: str, name: str, bound: str = "") -> bool:
    return get(widget_id, name, bound) is not None


def put(widget_id: str, name: str, value: str, bound: str = "") -> None:
    _cache["data"] = None
    data = _load()
    secrets = data["widgets"].setdefault(widget_id, {})
    if value:
        secrets[name] = {"value": value, "bound": bound}
    else:
        secrets.pop(name, None)
        if not secrets:
            data["widgets"].pop(widget_id, None)
    _save(data)


def forget(widget_id: str) -> None:
    _cache["data"] = None
    data = _load()
    if data["widgets"].pop(widget_id, None) is not None:
        _save(data)
