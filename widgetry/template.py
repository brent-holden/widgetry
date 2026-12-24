"""Conky-style text templates for the Template widget.

Only a safe, read-only subset is supported: variables are looked up in the
current statistics snapshot. Commands are never executed here; the Conky
importer reports them so they can become approved Command widgets instead.
"""

from __future__ import annotations

import re
from datetime import datetime
from typing import Any

from .stats import format_bytes, format_duration, format_rate

TOKEN = re.compile(r"\$\$|\$\{([^}]+)\}|\$([A-Za-z_][A-Za-z0-9_]*)")


def _number(value: Any, digits: int = 0) -> str:
    if value is None:
        return "–"
    try:
        return f"{float(value):.{digits}f}"
    except (TypeError, ValueError):
        return "–"


def _lookup(name: str, args: str, snapshot: dict[str, Any], now: datetime) -> str:
    cpu = snapshot.get("cpu") or {}
    memory = snapshot.get("memory") or {}
    network = snapshot.get("network") or {}
    battery = snapshot.get("battery") or {}
    temperature = snapshot.get("temperature") or {}
    system = snapshot.get("system") or {}
    disk = snapshot.get("disk") or {}
    if name == "cpu":
        return _number(cpu.get("percent"))
    if name == "memperc":
        return _number(memory.get("percent"))
    if name == "mem":
        return format_bytes(memory.get("used", 0))
    if name == "memmax":
        return format_bytes(memory.get("total", 0))
    if name == "memfree":
        return format_bytes(memory.get("available", 0))
    if name in ("downspeed", "downspeedf"):
        return format_rate(network.get("received_per_second", 0))
    if name in ("upspeed", "upspeedf"):
        return format_rate(network.get("transmitted_per_second", 0))
    if name in ("uptime", "uptime_short"):
        return format_duration(snapshot.get("uptime", 0))
    if name == "time":
        fmt = args.strip() or "%H:%M"
        try:
            return now.strftime(fmt)
        except (ValueError, TypeError):
            return now.strftime("%H:%M")
    if name in ("kernel",):
        return str(system.get("kernel", ""))
    if name in ("nodename", "hostname"):
        return str(system.get("hostname", ""))
    if name == "battery_percent":
        return _number(battery.get("percent"))
    if name == "battery_status":
        return str(battery.get("status", "Unknown"))
    if name == "acpitemp":
        return _number(temperature.get("celsius"))
    if name == "loadavg":
        load = cpu.get("load") or [0, 0, 0]
        return " ".join(_number(value, 2) for value in load[:3])
    if name in ("fs_used", "fs_free", "fs_size"):
        path = args.strip() or "/"
        if path != "/" or not disk:
            return f"?{name}"
        key = {"fs_used": "used", "fs_free": "free", "fs_size": "total"}[name]
        return format_bytes(disk.get(key, 0))
    if name in ("processes", "running_processes"):
        return "–"
    return f"?{name}"


def render_template(text: str, snapshot: dict[str, Any],
                    now: datetime | None = None) -> str:
    """Render a Conky-style template against a statistics snapshot."""
    moment = now or datetime.now()

    def replace(match: re.Match) -> str:
        if match.group(0) == "$$":
            return "$"
        body = match.group(1)
        if body is None:
            name, args = match.group(2), ""
        else:
            parts = body.split(None, 1)
            name, args = parts[0], parts[1] if len(parts) > 1 else ""
        lowered = name.lower()
        if lowered in ("color", "font", "alignr", "alignc", "alignl", "offset",
                       "voffset", "goto", "image", "lua", "lua_parse", "texeci"):
            return ""
        if lowered == "hr":
            return "─" * 24
        if lowered in ("exec", "execi", "execpi", "execbar", "execibar"):
            return "?exec"
        return _lookup(lowered, args, snapshot, moment)

    return TOKEN.sub(replace, text or "")