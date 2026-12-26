"""Cairo renderer shared in spirit with ``gnome-extension/render.js``.

The editor's live desktop preview and the GNOME Shell renderer draw the same
card designs: ring gauges, history sparklines, large typography, soft
shadows, and translucent backgrounds.  Keep the two files in step; the
geometry constants are deliberately identical.
"""

from __future__ import annotations

import math
import sys
from collections import deque
from datetime import datetime
from typing import Any, Iterable

import gi

gi.require_version("Pango", "1.0")
gi.require_version("PangoCairo", "1.0")
from gi.repository import GLib, Pango, PangoCairo

from . import cards
from .facts import daily_fact
from .stats import disk_usage, format_bytes, format_duration, format_rate
from .template import render_template

FONT = "Adwaita Sans, Cantarell, Inter, sans-serif"
PAD = 18
STALE = (0.929, 0.588, 0.0)
RADIUS = 22
SHADOW = 14
HISTORY = 60

ACCENTS = {
    "blue": (0.208, 0.518, 0.894),
    "teal": (0.129, 0.565, 0.643),
    "green": (0.227, 0.580, 0.290),
    "yellow": (0.784, 0.533, 0.000),
    "orange": (0.929, 0.357, 0.000),
    "red": (0.902, 0.176, 0.259),
    "purple": (0.569, 0.255, 0.675),
}
WARN = (0.929, 0.588, 0.000)
CRITICAL = (0.902, 0.176, 0.259)

GAUGE_TYPES = ("cpu", "memory", "disk", "battery", "temperature")
SPARK_TYPES = ("cpu", "memory")


def _lighten(color: tuple[float, float, float], amount: float) -> tuple[float, float, float]:
    return tuple(channel + (1.0 - channel) * amount for channel in color)  # type: ignore[return-value]


def palette(theme: str, accent: str, opacity: float, dark_system: bool = False) -> dict[str, Any]:
    resolved = theme
    if theme == "auto":
        resolved = "dark" if dark_system else "light"
    base_accent = ACCENTS.get(accent, ACCENTS["blue"])
    if resolved == "light":
        return {
            "name": "light",
            "bg": (0.965, 0.965, 0.975, 0.93 * opacity),
            "bg_top": (1.0, 1.0, 1.0, 0.97 * opacity),
            # No outline by default; the accent outline is for selection/edit mode.
            "border": (0.0, 0.0, 0.0, 0.0),
            "fg": (0.11, 0.12, 0.14, 1.0),
            "dim": (0.11, 0.12, 0.14, 0.64),
            "track": (0.0, 0.0, 0.0, 0.09),
            "accent": base_accent,
            "shadow": 0.10,
            "text_shadow": False,
            "tint": (0.97, 0.97, 0.98, 0.50 * opacity),
            "tint_top": (1.0, 1.0, 1.0, 0.62 * opacity),
            "cloud": (0.46, 0.51, 0.59),
            "flake": (0.40, 0.60, 0.92),
        }
    if resolved == "transparent":
        return {
            "name": "transparent",
            "bg": None,
            "bg_top": None,
            "border": None,
            "fg": (1.0, 1.0, 1.0, 1.0),
            "dim": (1.0, 1.0, 1.0, 0.78),
            "track": (1.0, 1.0, 1.0, 0.22),
            "accent": _lighten(base_accent, 0.30),
            "shadow": 0.0,
            "text_shadow": True,
            "tint": None,
            "tint_top": None,
            "cloud": (0.92, 0.94, 0.97),
            "flake": (0.88, 0.94, 1.0),
        }
    return {
        "name": "dark",
        "bg": (0.086, 0.094, 0.118, 0.86 * opacity),
        "bg_top": (0.15, 0.16, 0.20, 0.88 * opacity),
        # No outline by default; the accent outline is for selection/edit mode.
        "border": (1.0, 1.0, 1.0, 0.0),
        "fg": (1.0, 1.0, 1.0, 0.96),
        "dim": (1.0, 1.0, 1.0, 0.64),
        "track": (1.0, 1.0, 1.0, 0.12),
        "accent": _lighten(base_accent, 0.25),
        "shadow": 0.22,
        "text_shadow": False,
        "tint": (0.06, 0.07, 0.09, 0.50 * opacity),
        "tint_top": (0.14, 0.15, 0.19, 0.46 * opacity),
        "cloud": (0.88, 0.90, 0.95),
        "flake": (0.86, 0.93, 1.0),
    }


def _zoom_for(width: float, scale: float) -> float:
    """Whole-card zoom, capped so the logical card stays at least 140px wide."""

    return min(scale, width / 140.0)


def _font_for(widget: Any) -> dict[str, Any] | None:
    """The per-widget font override, or None when it inherits the default."""

    family = getattr(widget, "font_family", None)
    if not isinstance(family, str) or family == "":
        family = None
    scale = getattr(widget, "font_scale", None)
    if not isinstance(scale, (int, float)) or isinstance(scale, bool):
        scale = None
    if family is None and scale is None:
        return None
    return {"family": family, "scale": 1.0 if scale is None else float(scale)}


_ACTIVE_FONT: dict[str, Any] | None = None


def _with_font(font: dict[str, Any] | None, fn):
    """Run ``fn`` with ``font`` active for every Pango layout it builds."""

    global _ACTIVE_FONT
    previous = _ACTIVE_FONT
    _ACTIVE_FONT = font
    try:
        return fn()
    finally:
        _ACTIVE_FONT = previous


def palette_for(widget: Any, appearance: Any, dark_system: bool = False) -> dict[str, Any]:
    """The global palette, with a widget's optional accent/opacity/font overrides."""
    accent = getattr(widget, "accent", None) or appearance.accent
    opacity = getattr(widget, "opacity", None)
    if opacity is None:
        opacity = appearance.opacity
    return {**palette(appearance.theme, accent, opacity, dark_system), "font": _font_for(widget)}


def high_contrast(colors: dict[str, Any]) -> dict[str, Any]:
    """Opaque cards, full-strength text, clear borders, no blur (lib/a11y.js)."""
    dark = colors["name"] != "light"
    ink = (1.0, 1.0, 1.0) if dark else (0.0, 0.0, 0.0)
    paper = (0.0, 0.0, 0.0) if dark else (1.0, 1.0, 1.0)
    return {
        **colors,
        "high_contrast": True,
        "bg": (*paper, 1.0),
        "bg_top": (*paper, 1.0),
        "border": (*ink, 0.9),
        "fg": (*ink, 1.0),
        "dim": (*ink, 0.88),
        "track": (*ink, 0.3),
        "shadow": 0,
        "text_shadow": False,
        "tint": None,
        "tint_top": None,
    }


def level_color(kind: str, fraction: float | None, accent: tuple[float, float, float]):
    if fraction is None:
        return accent
    if kind == "battery":
        if fraction <= 0.10:
            return CRITICAL
        if fraction <= 0.20:
            return WARN
        return accent
    if fraction >= 0.90:
        return CRITICAL
    if fraction >= 0.75:
        return WARN
    return accent


class History:
    """Small per-metric ring buffers used for sparklines."""

    def __init__(self, size: int = HISTORY):
        self.size = size
        self._values: dict[str, deque[float]] = {}

    def push(self, key: str, value: float) -> None:
        self._values.setdefault(key, deque(maxlen=self.size)).append(float(value))

    def get(self, key: str) -> list[float]:
        return list(self._values.get(key, ()))

    def record(self, snapshot: dict[str, Any]) -> None:
        self.push("cpu", snapshot["cpu"]["percent"] / 100.0)
        self.push("memory", snapshot["memory"]["percent"] / 100.0)
        network = snapshot["network"]
        self.push("net_down", network["received_per_second"])
        self.push("net_up", network["transmitted_per_second"])
        disk = snapshot.get("disk_io")
        if disk:
            self.push("disk_read", disk["read_per_second"])
            self.push("disk_write", disk["write_per_second"])


def _history_series(value: Any) -> list[Any]:
    return list(value) if isinstance(value, (list, tuple)) else []


def _aliased(mapping: dict[str, Any], *keys: str) -> Any:
    """The first non-None value, so an explicit null falls through to an alias."""

    for key in keys:
        if key in mapping and mapping[key] is not None:
            return mapping[key]
    return None


def _network_history(network_history: Any, history: History) -> tuple[list[float], list[float]]:
    """The down/up series for a selected-interface network card.

    ``network_history`` is ``{"down": [...], "up": [...]}`` (or a pair of
    lists) when the caller has per-interface history; otherwise the ordinary
    aggregate series is used.
    """

    if network_history is None:
        return history.get("net_down"), history.get("net_up")
    if isinstance(network_history, History):
        return network_history.get("net_down"), network_history.get("net_up")
    if isinstance(network_history, dict):
        down = _aliased(network_history, "down", "net_down", "received")
        up = _aliased(network_history, "up", "net_up", "transmitted")
        return _history_series(down), _history_series(up)
    if isinstance(network_history, (tuple, list)) and len(network_history) == 2:
        return _history_series(network_history[0]), _history_series(network_history[1])
    return [], []


def view_model(
    widget: Any,
    snapshot: dict[str, Any],
    history: History | None = None,
    now: datetime | None = None,
    *,
    clock_format: str | None = None,
    weather: dict[str, Any] | None = None,
    data: Any = None,
    network: dict[str, Any] | None = None,
    network_history: Any = None,
) -> dict[str, Any]:
    """Return the text and numbers a card displays (no drawing).

    ``data`` carries provider results for the extended widgets (see cards.py).
    """

    kind = widget.type
    options = widget.options
    history = history or History()
    model: dict[str, Any] = {
        "kind": kind,
        "title": widget.title,
        "layout": "big",
        "value": "",
        "primary": "",
        "secondary": "",
        "fraction": None,
        "history": [],
    }
    if kind in cards.EXTENDED:
        model.update(cards.model(widget, snapshot, history, now or datetime.now(),
                                 data, clock_format))
        return model
    if kind == "clock":
        moment = now or datetime.now()
        twelve = options["time_format"] == "12-hour" or (
            options["time_format"] == "auto" and clock_format == "12h"
        )
        if twelve:
            value = moment.strftime("%I:%M:%S" if options["show_seconds"] else "%I:%M").lstrip("0")
            suffix = moment.strftime("%p")
        else:
            value = moment.strftime("%H:%M:%S" if options["show_seconds"] else "%H:%M")
            suffix = ""
        model.update(
            layout="clock",
            value=value,
            suffix=suffix,
            primary=moment.strftime("%A, %B %-d") if options["show_date"] else "",
        )
    elif kind == "cpu":
        cpu = snapshot["cpu"]
        model.update(
            layout="gauge",
            fraction=cpu["percent"] / 100.0,
            value=f"{cpu['percent']:.0f}%",
            primary=f"{cpu['cores']} cores",
            secondary=f"load {cpu['load'][0]:.2f}",
            history=history.get("cpu"),
        )
    elif kind == "memory":
        memory = snapshot["memory"]
        model.update(
            layout="gauge",
            fraction=memory["percent"] / 100.0,
            value=f"{memory['percent']:.0f}%",
            primary=f"{format_bytes(memory['used'])} used",
            secondary=f"{format_bytes(memory['available'])} free",
            history=history.get("memory"),
        )
    elif kind == "disk":
        try:
            disk = disk_usage(options["path"])
        except OSError:
            model.update(layout="big", value="Unavailable", primary=options["path"])
        else:
            model.update(
                layout="gauge",
                fraction=float(disk["percent"]) / 100.0,
                value=f"{disk['percent']:.0f}%",
                primary=f"{format_bytes(disk['free'])} free",
                secondary=f"of {format_bytes(disk['total'])} · {options['path']}",
            )
    elif kind == "battery":
        battery = snapshot.get("battery")
        if battery:
            model.update(
                layout="gauge",
                fraction=battery["percent"] / 100.0,
                value=f"{battery['percent']}%",
                primary=battery["status"],
                secondary="Plugged in" if battery["charging"] or battery["full"] else "On battery",
            )
        else:
            model.update(layout="big", value="AC power", primary="No battery detected")
    elif kind == "temperature":
        temperature = snapshot.get("temperature")
        if temperature:
            celsius = temperature["celsius"]
            state = "Hot" if celsius >= 85 else "Warm" if celsius >= 70 else "Normal"
            model.update(
                layout="gauge",
                fraction=max(0.0, min(1.0, celsius / 100.0)),
                value=f"{celsius:.0f}°",
                primary=state,
                secondary=temperature["sensor"],
            )
        else:
            model.update(layout="big", value="No sensor", primary="Thermal zones unavailable")
    elif kind == "network":
        selected = network if network is not None else snapshot["network"]
        history_down, history_up = _network_history(network_history, history)
        model.update(
            layout="network",
            value=format_rate(selected.get("received_per_second", 0)),
            primary=format_rate(selected.get("transmitted_per_second", 0)),
            history=history_down,
            history_up=history_up,
        )
    elif kind == "uptime":
        model.update(
            layout="big",
            value=format_duration(snapshot["uptime"]),
            primary="since the system started",
        )
    elif kind == "system":
        system = snapshot["system"]
        model.update(
            layout="system",
            value=system["os"] if options["show_os"] else "Linux",
            primary=system["hostname"] if options["show_host"] else "",
            secondary=f"Kernel {system['kernel']}",
        )
    elif kind == "note":
        model.update(layout="text", value=options["text"] or "Empty note", align=options["align"])
    elif kind == "template":
        model.update(
            layout="text",
            value=render_template(options["template"], snapshot, now),
            align=options["align"],
        )
    elif kind == "weather":
        model.update(weather_model(widget, weather, now))
    elif kind == "wind":
        model.update(wind_model(widget, weather, now))
    elif kind == "command":
        model.update(command_model(widget, data))
    elif kind == "fact":
        model.update(
            layout="text",
            value=daily_fact(options["category"]),
            secondary="A new discovery tomorrow",
            align="left",
        )
    return model


def _degrees(value: float | None) -> str:
    if value is None:
        return "–"
    rounded = round(value)
    # A true minus sign; ASCII hyphens leave a gap with tabular figures.
    return f"−{abs(rounded)}°" if rounded < 0 else f"{rounded}°"


def weather_model(widget: Any, weather: dict[str, Any] | None,
                  now: datetime | None = None) -> dict[str, Any]:
    from .sources import forecast_url
    from .weather import age_text, condition

    options = widget.options
    location = options["location"] or "Weather"
    if options["latitude"] is None:
        return {"layout": "big", "value": "Pick a city",
                "primary": "Open Widgetry to choose a location"}
    link = forecast_url(options["latitude"], options["longitude"])
    if not weather:
        return {"layout": "big", "value": "–", "primary": f"{location} · waiting for data", "link": link}
    description, icon = condition(weather.get("code"))
    days = weather.get("daily") or []
    today = days[0] if days else None
    secondary = location
    if today:
        secondary += f" · H {_degrees(today['max'])}  L {_degrees(today['min'])}"
    moment = (now or datetime.now()).timestamp()
    fetched = weather.get("fetched_at", moment)
    if weather.get("stale") or moment - fetched > 45 * 60:
        secondary = f"{location} · updated {age_text(fetched, moment)}"
    forecast = []
    if options["show_forecast"]:
        for day in days[1:4]:
            try:
                label = datetime.strptime(day["date"], "%Y-%m-%d").strftime("%a")
            except (KeyError, ValueError):
                continue
            forecast.append({
                "day": label,
                "icon": condition(day.get("code"))[1],
                "high": _degrees(day.get("max")),
                "low": _degrees(day.get("min")),
            })
    return {
        "layout": "weather",
        "value": _degrees(weather.get("temperature")),
        "primary": description,
        "secondary": secondary,
        "icon": icon,
        "is_day": bool(weather.get("is_day", True)),
        "forecast": forecast,
        "link": link,
    }


def command_model(widget: Any, data: dict[str, Any] | None) -> dict[str, Any]:
    options = widget.options
    status = (data or {}).get("status", "running")
    if status == "unapproved":
        return {"layout": "list", "headline": "Needs approval",
                "headline_detail": "Approve the exact command in Widgetry",
                "rows": [], "empty": ""}
    if status == "running":
        return {"layout": "list", "headline": "Running…",
                "headline_detail": "Approved command", "rows": [], "empty": ""}
    output = str((data or {}).get("output", "")).strip("\n")
    if status == "error":
        return {"layout": "list", "headline": "Unavailable",
                "headline_detail": f"Command exited {data.get('code', -1)}",
                "rows": [], "empty": ""}
    lines = output.splitlines()
    limit = max(1, int(options.get("max_lines", 6)))
    unit = options.get("unit", "")
    if options.get("parse") == "number":
        first = lines[0].strip() if lines else ""
        try:
            value = float(first)
        except ValueError:
            headline = first[:80] or "No output"
        else:
            headline = f"{value:g}{(' ' + unit) if unit else ''}"
        return {"layout": "list", "headline": headline,
                "headline_detail": "Approved command", "rows": [], "empty": ""}
    if options.get("parse") == "lines":
        shown = lines[:limit]
        return {"layout": "list", "headline": shown[0] if shown else "No output",
                "headline_detail": "Approved command",
                "rows": [{"label": line, "value": "", "detail": ""} for line in shown[1:]],
                "empty": ""}
    shown = lines[:limit]
    return {"layout": "list", "headline": shown[0][:80] if shown else "No output",
            "headline_detail": "Approved command",
            "rows": [{"label": line, "value": "", "detail": ""} for line in shown[1:]],
            "empty": ""}


COMPASS = (
    "N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE",
    "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW",
)


def compass(degrees: float | None) -> str:
    if degrees is None:
        return "–"
    return COMPASS[int((degrees % 360) / 22.5 + 0.5) % 16]


def _hour_label(when: datetime) -> str:
    return when.strftime("%-I %p")


def wind_model(widget: Any, weather: dict[str, Any] | None,
               now: datetime | None = None) -> dict[str, Any]:
    from .sources import wind_map_url

    options = widget.options
    location = options["location"] or "Wind"
    if options["latitude"] is None:
        return {"layout": "list", "headline": "–",
                "headline_detail": "Pick a city", "rows": [], "empty": ""}
    link = wind_map_url(options["latitude"], options["longitude"])
    if not weather:
        return {"layout": "list", "headline": "–",
                "headline_detail": f"{location} · waiting for data",
                "rows": [], "empty": "", "link": link}
    unit = "mph" if weather.get("units") == "fahrenheit" else "km/h"
    speed = weather.get("wind")
    direction = weather.get("wind_direction")
    gusts = weather.get("wind_gusts")
    headline = f"{speed:.0f} {unit}" if speed is not None else "–"
    parts = []
    if direction is not None:
        parts.append(f"From {compass(direction)} ({direction:.0f}°)")
    if gusts is not None:
        parts.append(f"Gusts {gusts:.0f} {unit}")
    detail = " · ".join(parts) or "–"
    moment = (now or datetime.now()).replace(minute=0, second=0, microsecond=0)
    upcoming = []
    for entry in weather.get("wind_hourly") or []:
        try:
            when = datetime.fromisoformat(entry["time"])
        except (KeyError, TypeError, ValueError):
            continue
        if when >= moment:
            upcoming.append((when, entry))
    rows = []
    if options.get("show_peak", True) and upcoming:
        when, peak = max(upcoming, key=lambda item: item[1]["speed"])
        strongest = max((entry["gusts"] for _when, entry in upcoming if entry.get("gusts") is not None),
                        default=None)
        peak_detail = f"{_hour_label(when)} · from {compass(peak.get('direction'))}"
        if strongest is not None:
            peak_detail += f" · gusts up to {strongest:.0f} {unit}"
        rows.append({"label": "Peak, next 24 h", "value": f"{peak['speed']:.0f} {unit}",
                     "detail": peak_detail, "arrow": peak.get("direction")})
    if options.get("show_hourly"):
        for when, entry in upcoming[:int(options.get("hours", 6))]:
            rows.append({
                "label": _hour_label(when),
                "value": f"{entry['speed']:.0f} {unit}",
                "detail": compass(entry.get("direction")),
                "arrow": entry.get("direction"),
            })
    return {
        "layout": "list",
        "headline": headline,
        "headline_detail": detail,
        "compass": direction,
        "rows": rows,
        "empty": "",
        "link": link,
    }


# -- Weather icons -------------------------------------------------------
SUN = (1.0, 0.76, 0.18)
MOON = (0.96, 0.92, 0.74)
RAIN = (0.36, 0.62, 0.96)
BOLT = (1.0, 0.80, 0.16)


def _cloud(cr, x: float, y: float, w: float, color, alpha: float = 1.0) -> None:
    """A cloud whose bounding box is roughly w x 0.6w with top-left at x, y."""

    h = w * 0.6
    cr.new_path()
    cr.arc(x + w * 0.30, y + h * 0.62, w * 0.20, 0, 2 * math.pi)
    cr.new_sub_path()
    cr.arc(x + w * 0.52, y + h * 0.42, w * 0.26, 0, 2 * math.pi)
    cr.new_sub_path()
    cr.arc(x + w * 0.74, y + h * 0.64, w * 0.18, 0, 2 * math.pi)
    cr.new_sub_path()
    _rounded(cr, x + w * 0.10, y + h * 0.55, w * 0.80, h * 0.42, h * 0.21)
    cr.set_source_rgba(*color, alpha)
    cr.set_fill_rule(0)  # winding: the shapes merge into one cloud
    cr.fill()


def _sun(cr, cx: float, cy: float, r: float) -> None:
    cr.set_source_rgba(*SUN, 1.0)
    cr.new_path()
    cr.arc(cx, cy, r, 0, 2 * math.pi)
    cr.fill()
    cr.set_line_width(max(1.2, r * 0.28))
    cr.set_line_cap(1)
    for index in range(8):
        angle = index * math.pi / 4
        cr.move_to(cx + math.cos(angle) * r * 1.45, cy + math.sin(angle) * r * 1.45)
        cr.line_to(cx + math.cos(angle) * r * 1.95, cy + math.sin(angle) * r * 1.95)
    cr.stroke()


def _moon(cr, cx: float, cy: float, r: float) -> None:
    cr.save()
    cr.new_path()
    cr.arc(cx, cy, r, 0, 2 * math.pi)
    cr.clip()
    cr.new_path()
    cr.arc(cx, cy, r, 0, 2 * math.pi)
    cr.new_sub_path()
    cr.arc(cx + r * 0.55, cy - r * 0.35, r * 0.85, 0, 2 * math.pi)
    cr.set_fill_rule(1)  # even-odd leaves a crescent
    cr.set_source_rgba(*MOON, 1.0)
    cr.fill()
    cr.set_fill_rule(0)
    cr.restore()


def draw_weather_icon(cr, kind: str, x: float, y: float, size: float,
                      colors: dict[str, Any], is_day: bool = True) -> None:
    cloud = colors["cloud"]
    s = size
    if kind == "clear":
        (_sun if is_day else _moon)(cr, x + s / 2, y + s / 2, s * (0.21 if is_day else 0.32))
        return
    if kind == "partly":
        if is_day:
            _sun(cr, x + s * 0.36, y + s * 0.34, s * 0.15)
        else:
            _moon(cr, x + s * 0.36, y + s * 0.32, s * 0.22)
        _cloud(cr, x + s * 0.22, y + s * 0.40, s * 0.74, cloud)
        return
    if kind == "fog":
        cr.set_line_cap(1)
        cr.set_line_width(s * 0.07)
        cr.set_source_rgba(*colors["dim"][:3], 0.85)
        for index, (left, right) in enumerate(((0.18, 0.82), (0.10, 0.70), (0.26, 0.90), (0.16, 0.66))):
            yy = y + s * (0.30 + index * 0.15)
            cr.move_to(x + s * left, yy)
            cr.line_to(x + s * right, yy)
            cr.stroke()
        return
    darker = tuple(channel * 0.78 for channel in cloud)
    if kind == "cloudy":
        _cloud(cr, x + s * 0.30, y + s * 0.14, s * 0.62, darker, 0.9)
        _cloud(cr, x + s * 0.08, y + s * 0.32, s * 0.78, cloud)
        return
    cloud_color = darker if kind in ("rain", "thunder") else cloud
    _cloud(cr, x + s * 0.12, y + s * 0.10, s * 0.76, cloud_color)
    base = y + s * 0.60
    if kind in ("rain", "drizzle"):
        cr.set_line_cap(1)
        cr.set_line_width(s * (0.06 if kind == "rain" else 0.05))
        cr.set_source_rgba(*RAIN, 1.0)
        length = 0.18 if kind == "rain" else 0.09
        for offset in (0.32, 0.50, 0.68):
            cr.move_to(x + s * offset, base + s * 0.06)
            cr.line_to(x + s * (offset - 0.06), base + s * (0.06 + length))
            cr.stroke()
    elif kind == "snow":
        cr.set_source_rgba(*colors["flake"], 1.0)
        for offset, drop in ((0.32, 0.12), (0.50, 0.22), (0.68, 0.12)):
            cr.new_path()
            cr.arc(x + s * offset, base + s * drop, s * 0.045, 0, 2 * math.pi)
            cr.fill()
    elif kind == "thunder":
        cr.new_path()
        points = ((0.54, 0.02), (0.38, 0.22), (0.50, 0.22), (0.42, 0.40), (0.64, 0.14), (0.52, 0.14), (0.60, 0.02))
        cr.move_to(x + s * points[0][0], base + s * points[0][1])
        for px, py in points[1:]:
            cr.line_to(x + s * px, base + s * py)
        cr.close_path()
        cr.set_source_rgba(*BOLT, 1.0)
        cr.fill()


# -- Frosted backdrop ----------------------------------------------------
def frost(surface, passes: int = 3):
    """Soften a small wallpaper image with repeated 3x3 box blurs."""

    import cairo

    width, height = surface.get_width(), surface.get_height()
    current = surface
    for _ in range(passes):
        out = cairo.ImageSurface(cairo.FORMAT_ARGB32, width, height)
        context = cairo.Context(out)
        context.set_operator(cairo.OPERATOR_ADD)
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                context.set_source_surface(current, dx, dy)
                context.get_source().set_extend(cairo.EXTEND_PAD)
                context.paint_with_alpha(1 / 9)
        current = out
    return current


def _zoomed_backdrop(backdrop, scale: float):
    """The wallpaper tuple in logical coordinates for a zoomed draw."""

    if backdrop is None:
        return None
    if len(backdrop) == 5:
        surface, x, y, scale_x, scale_y = backdrop
    else:
        surface, x, y, scale_x = backdrop
        scale_y = scale_x
    return (surface, x / scale, y / scale, scale_x / scale, scale_y / scale)


def _paint_backdrop(cr, backdrop, width: float, height: float) -> None:
    """Draw the blurred wallpaper inside the card's rounded rectangle.

    ``backdrop`` is ``(surface, x, y, scale)`` in card-local units: the
    surface's top-left sits at (x, y) and each surface pixel spans ``scale``.
    """

    import cairo

    if len(backdrop) == 5:
        surface, x, y, scale_x, scale_y = backdrop
    else:
        surface, x, y, scale_x = backdrop
        scale_y = scale_x
    cr.save()
    _rounded(cr, 0, 0, width, height, RADIUS)
    cr.clip()
    cr.translate(x, y)
    cr.scale(scale_x, scale_y)
    cr.set_source_surface(surface, 0, 0)
    cr.get_source().set_filter(cairo.FILTER_BILINEAR)
    cr.get_source().set_extend(cairo.EXTEND_PAD)
    cr.paint()
    cr.restore()


# -- Pango helpers -------------------------------------------------------
def _layout(cr, text: str, size: float, weight: int = 400, *, width: float | None = None,
            align: str = "left", tabular: bool = False, spacing: float = 0.0,
            markup: bool = False) -> Pango.Layout:
    layout = PangoCairo.create_layout(cr)
    description = Pango.FontDescription.from_string(FONT)
    if _ACTIVE_FONT and _ACTIVE_FONT.get("family"):
        description.set_family(_ACTIVE_FONT["family"])
    scale = _ACTIVE_FONT.get("scale", 1.0) if _ACTIVE_FONT else 1.0
    description.set_absolute_size(size * scale * Pango.SCALE)
    description.set_weight(Pango.Weight(weight))
    layout.set_font_description(description)
    if width is not None:
        layout.set_width(int(width * Pango.SCALE))
        layout.set_wrap(Pango.WrapMode.WORD_CHAR)
    layout.set_alignment(
        {"center": Pango.Alignment.CENTER, "right": Pango.Alignment.RIGHT}.get(
            align, Pango.Alignment.LEFT
        )
    )
    attributes = Pango.AttrList()
    if tabular:
        attributes.insert(Pango.attr_font_features_new("tnum"))
    if spacing:
        attributes.insert(Pango.attr_letter_spacing_new(int(spacing * Pango.SCALE)))
    layout.set_attributes(attributes)
    if markup:
        layout.set_markup(text, -1)
    else:
        layout.set_text(text, -1)
    return layout


def _text_height(cr, text: str, size: float, weight: int, width: float) -> float:
    layout = _layout(cr, text, size, weight, width=width)
    return layout.get_pixel_extents()[1].height


def _show(cr, layout: Pango.Layout, x: float, y: float, color, shadow: bool = False) -> None:
    if shadow:
        cr.set_source_rgba(0, 0, 0, 0.55)
        cr.move_to(x, y + 1.2)
        PangoCairo.show_layout(cr, layout)
    cr.set_source_rgba(*color)
    cr.move_to(x, y)
    PangoCairo.show_layout(cr, layout)


def _rounded(cr, x: float, y: float, width: float, height: float, radius: float) -> None:
    radius = min(radius, width / 2, height / 2)
    cr.new_sub_path()
    cr.arc(x + width - radius, y + radius, radius, -math.pi / 2, 0)
    cr.arc(x + width - radius, y + height - radius, radius, 0, math.pi / 2)
    cr.arc(x + radius, y + height - radius, radius, math.pi / 2, math.pi)
    cr.arc(x + radius, y + radius, radius, math.pi, 3 * math.pi / 2)
    cr.close_path()


def _sparkline(cr, values: Iterable[float], x: float, y: float, width: float, height: float,
               color, *, peak: float | None = None, fill: bool = True, line: float = 1.6) -> None:
    points = list(values)
    # A faint baseline keeps the chart area legible while history fills in.
    cr.new_path()
    cr.set_source_rgba(*color, 0.18)
    cr.set_line_width(1)
    cr.move_to(x, y + height - 0.5)
    cr.line_to(x + width, y + height - 0.5)
    cr.stroke()
    if len(points) < 2:
        return
    top = peak if peak is not None else max(max(points), 1e-9)
    step = width / (HISTORY - 1)
    start = x + width - step * (len(points) - 1)
    coords = [
        (start + index * step, y + height - max(0.0, min(1.0, value / top)) * height)
        for index, value in enumerate(points)
    ]
    cr.new_path()
    cr.move_to(*coords[0])
    for previous, current in zip(coords, coords[1:]):
        middle = (previous[0] + current[0]) / 2
        cr.curve_to(middle, previous[1], middle, current[1], current[0], current[1])
    if fill:
        path = cr.copy_path()
        cr.line_to(coords[-1][0], y + height)
        cr.line_to(coords[0][0], y + height)
        cr.close_path()
        import cairo

        gradient = cairo.LinearGradient(0, y, 0, y + height)
        gradient.add_color_stop_rgba(0, *color, 0.38)
        gradient.add_color_stop_rgba(1, *color, 0.0)
        cr.set_source(gradient)
        cr.fill()
        cr.new_path()
        cr.append_path(path)
    cr.set_source_rgba(*color, 1.0)
    cr.set_line_width(line)
    cr.set_line_cap(1)  # round
    cr.stroke()


# -- Geometry ------------------------------------------------------------
def card_height(cr, model: dict[str, Any], width: float) -> float:
    layout = model["layout"]
    inner = width - PAD * 2
    if layout == "clock":
        return 128 if model["primary"] else 104
    if layout == "gauge":
        return 154 if model["history"] or model["kind"] in SPARK_TYPES else 118
    if layout == "network":
        return 146 if model.get("show_graph", True) else 100
    extended = cards.card_height(model, PAD, width)
    if extended is not None:
        return extended
    if layout == "system":
        return 116
    if layout == "weather":
        return 210 if model.get("forecast") else 146
    if layout == "text":
        height = PAD + 22 + _text_height(cr, model["value"], 15, 500, inner)
        if model.get("secondary"):
            height += 24
        return max(96, height + PAD)
    return 108


_MEASURE_SURFACE = None
_MEASURE_CONTEXT = None


def measure(model: dict[str, Any], width: float,
            font: dict[str, Any] | None = None) -> float:
    import cairo

    global _MEASURE_SURFACE, _MEASURE_CONTEXT
    if _MEASURE_SURFACE is None:
        _MEASURE_SURFACE = cairo.ImageSurface(cairo.FORMAT_ARGB32, 1, 1)
        _MEASURE_CONTEXT = cairo.Context(_MEASURE_SURFACE)
    scale = (font or {}).get("scale", 1.0) or 1.0
    zoom = _zoom_for(width, scale)
    # The caller applies the global appearance scale on top of the card.
    # Pango hints at device-pixel resolution, so measure under the same
    # combined CTM as the real draw; otherwise wrapped text can pick
    # different line breaks and the measured height is wrong.
    output_scale = (font or {}).get("output_scale", 1.0) or 1.0
    ctm_scale = zoom * output_scale
    if zoom == 1 and scale == 1 and output_scale == 1:
        return _with_font(font, lambda: card_height(_MEASURE_CONTEXT, model, width))
    # Whole-card zoom: measure the logical card, then scale its height. The
    # physical width stays `width`, so placement does not move. _zoom_for caps
    # the logical width at 140px, so narrow cards cannot overflow sideways.
    logical_font = {**font, "scale": 1.0}

    def zoomed_height() -> float:
        _MEASURE_CONTEXT.save()
        try:
            _MEASURE_CONTEXT.scale(ctm_scale, ctm_scale)
            return zoom * card_height(_MEASURE_CONTEXT, model, width / zoom)
        finally:
            _MEASURE_CONTEXT.restore()

    return _with_font(logical_font, zoomed_height)


# -- Drawing -------------------------------------------------------------
def draw_card(cr, model: dict[str, Any], width: float, colors: dict[str, Any],
              *, selected: bool = False, backdrop=None) -> float:
    """Draw a card at the current origin; return its height in card pixels."""

    font = colors.get("font")
    scale = (font or {}).get("scale", 1.0) or 1.0
    zoom = _zoom_for(width, scale)
    if zoom == 1 and scale == 1:
        return _with_font(font, lambda: _draw_card_body(
            cr, model, width, colors, selected=selected, backdrop=backdrop))
    # Whole-card zoom: draw the logical card at width/zoom, then scale the
    # result so fixed-layout cards keep their proportions. _zoom_for caps the
    # logical width at 140px, so narrow cards cannot overflow sideways.
    zoomed = {**colors, "font": {**font, "scale": 1.0}}
    cr.save()
    try:
        cr.scale(zoom, zoom)
        logical_height = _with_font(zoomed["font"], lambda: _draw_card_body(
            cr, model, width / zoom, zoomed, selected=selected,
            backdrop=_zoomed_backdrop(backdrop, zoom)))
    finally:
        cr.restore()
    return logical_height * zoom


def _draw_card_body(cr, model: dict[str, Any], width: float, colors: dict[str, Any],
                    *, selected: bool = False, backdrop=None) -> float:
    height = card_height(cr, model, width)
    if colors["bg"] is not None:
        for layer in range(6, 0, -1):
            spread = layer * 2.2
            _rounded(cr, -spread / 2, -spread / 2 + 3, width + spread, height + spread, RADIUS + spread / 2)
            cr.set_source_rgba(0, 0, 0, colors["shadow"] / 9)
            cr.fill()
        import cairo

        frosted = backdrop is not None and colors.get("tint") is not None
        if frosted:
            _paint_backdrop(cr, backdrop, width, height)
        _rounded(cr, 0, 0, width, height, RADIUS)
        gradient = cairo.LinearGradient(0, 0, 0, height)
        gradient.add_color_stop_rgba(0, *(colors["tint_top"] if frosted else colors["bg_top"]))
        gradient.add_color_stop_rgba(1, *(colors["tint"] if frosted else colors["bg"]))
        cr.set_source(gradient)
        cr.fill_preserve()
        cr.set_source_rgba(*colors["border"])
        cr.set_line_width(2 if colors.get("high_contrast") else 1)
        cr.stroke()
    if selected:
        _rounded(cr, -3, -3, width + 6, height + 6, RADIUS + 3)
        cr.set_source_rgba(*colors["accent"], 0.95)
        cr.set_line_width(2.5)
        cr.stroke()

    shadow = colors["text_shadow"]
    fg, dim, accent = colors["fg"], colors["dim"], colors["accent"]
    inner = width - PAD * 2
    color = level_color(model["kind"], model["fraction"], accent)

    # Header: accent dot + spaced uppercase title.
    # Out-of-date data: an amber dot and a note after the title.
    stale = bool(model.get("stale"))
    cr.set_source_rgba(*(STALE if stale else color), 1.0)
    cr.arc(PAD + 3.5, PAD + 6.5, 3.5, 0, 2 * math.pi)
    cr.fill()
    title = model["title"].upper() + (" · OUT OF DATE" if stale else "")
    header = _layout(cr, title, 10.5, 700, width=inner - 13, spacing=1.1)
    header.set_ellipsize(Pango.EllipsizeMode.END)
    _show(cr, header, PAD + 13, PAD - 0.5, dim, shadow)
    top = PAD + 22

    layout = model["layout"]
    if layout == "clock":
        text = model["value"]
        time_layout = _layout(cr, text, 46, 300, tabular=True)
        _show(cr, time_layout, PAD - 2, top - 8, fg, shadow)
        if model.get("suffix"):
            extent = time_layout.get_pixel_extents()[1]
            suffix = _layout(cr, model["suffix"], 16, 600)
            _show(cr, suffix, PAD + extent.width + 6, top + 22, dim, shadow)
        if model["primary"]:
            date = _layout(cr, model["primary"], 13.5, 500)
            _show(cr, date, PAD, top + 50, dim, shadow)
    elif layout == "gauge":
        radius = 32
        cx, cy = PAD + radius, top + radius + 2
        cr.set_line_width(7)
        cr.set_line_cap(1)
        cr.set_source_rgba(*colors["track"])
        # new_path: the title's show_layout leaves a current point, and arc()
        # would otherwise stroke a line from it (lib/render.js does the same).
        cr.new_path()
        cr.arc(cx, cy, radius, 0, 2 * math.pi)
        cr.stroke()
        fraction = max(0.0, min(1.0, model["fraction"] or 0.0))
        if fraction > 0.004:
            cr.set_source_rgba(*color, 1.0)
            cr.new_path()
            cr.arc(cx, cy, radius, -math.pi / 2, -math.pi / 2 + 2 * math.pi * fraction)
            cr.stroke()
        value = _layout(cr, model["value"], 17, 700, width=radius * 2, align="center", tabular=True)
        extent = value.get_pixel_extents()[1]
        _show(cr, value, cx - radius, cy - extent.height / 2 - extent.y, fg, shadow)
        text_x = PAD + radius * 2 + 16
        text_width = width - text_x - PAD
        primary = _layout(cr, model["primary"], 15.5, 600, width=text_width)
        primary.set_ellipsize(Pango.EllipsizeMode.END)
        _show(cr, primary, text_x, cy - 20, fg, shadow)
        secondary = _layout(cr, model["secondary"], 12.5, 500, width=text_width)
        secondary.set_ellipsize(Pango.EllipsizeMode.END)
        _show(cr, secondary, text_x, cy + 2, dim, shadow)
        if model["kind"] in SPARK_TYPES:
            _sparkline(cr, model["history"], PAD, top + 80, inner, 30, color, peak=1.0)
    elif cards.draw(cr, model, width, colors, top, sys.modules[__name__]):
        pass
    elif layout == "network":
        first, second = model.get("symbols", ("↓", "↑"))
        down = _layout(cr, f"{first}  {model['value']}", 22, 600, tabular=True)
        _show(cr, down, PAD, top - 2, fg, shadow)
        up = _layout(cr, f"{second}  {model['primary']}", 13.5, 500, tabular=True)
        _show(cr, up, PAD + 1, top + 28, dim, shadow)
        if not model.get("show_graph", True):
            return height
        peak = max(
            [1024.0, *model["history"], *model.get("history_up", [])]
        )
        _sparkline(cr, model.get("history_up", []), PAD, top + 54, inner, 44, dim[:3],
                   peak=peak, fill=False, line=1.2)
        _sparkline(cr, model["history"], PAD, top + 54, inner, 44, accent, peak=peak)
    elif layout == "system":
        name = _layout(cr, model["value"], 17, 600, width=inner)
        name.set_ellipsize(Pango.EllipsizeMode.END)
        _show(cr, name, PAD, top, fg, shadow)
        if model["primary"]:
            host = _layout(cr, model["primary"], 13.5, 500, width=inner)
            host.set_ellipsize(Pango.EllipsizeMode.END)
            _show(cr, host, PAD, top + 28, dim, shadow)
        kernel = _layout(cr, model["secondary"], 12, 500, width=inner)
        kernel.set_ellipsize(Pango.EllipsizeMode.END)
        _show(cr, kernel, PAD, top + 50, dim, shadow)
    elif layout == "weather":
        temperature = _layout(cr, model["value"], 44, 300, tabular=True)
        _show(cr, temperature, PAD - 2, top - 8, fg, shadow)
        draw_weather_icon(cr, model["icon"], width - PAD - 58, top - 14, 58, colors, model["is_day"])
        condition_layout = _layout(cr, model["primary"], 14.5, 600, width=inner)
        condition_layout.set_ellipsize(Pango.EllipsizeMode.END)
        _show(cr, condition_layout, PAD, top + 48, fg, shadow)
        detail = _layout(cr, model["secondary"], 12.5, 500, width=inner)
        detail.set_ellipsize(Pango.EllipsizeMode.END)
        _show(cr, detail, PAD, top + 69, dim, shadow)
        forecast = model.get("forecast") or []
        if forecast:
            divider = 146 - 6
            cr.set_source_rgba(*colors["track"])
            cr.rectangle(PAD, divider, inner, 1)
            cr.fill()
            column = inner / len(forecast)
            for index, day in enumerate(forecast):
                left = PAD + column * index
                label = _layout(cr, day["day"], 11.5, 700, width=column, align="center")
                _show(cr, label, left, divider + 8, dim, shadow)
                draw_weather_icon(cr, day["icon"], left + column / 2 - 13, divider + 24, 26, colors)
                temps = _layout(
                    cr,
                    f"{GLib.markup_escape_text(day['high'])}  "
                    f"<span alpha=\"60%\">{GLib.markup_escape_text(day['low'])}</span>",
                    12.5, 600, width=column, align="center", tabular=True, markup=True,
                )
                _show(cr, temps, left, divider + 50, fg, shadow)
    elif layout == "text":
        body = _layout(cr, model["value"], 15, 500, width=inner, align=model.get("align", "left"))
        _show(cr, body, PAD, top, fg, shadow)
        if model.get("secondary"):
            body_height = body.get_pixel_extents()[1].height
            footer = _layout(cr, model["secondary"], 12, 500, width=inner)
            _show(cr, footer, PAD, top + body_height + 8, dim, shadow)
    else:
        value = _layout(cr, model["value"], 30, 700, width=inner, tabular=True)
        value.set_ellipsize(Pango.EllipsizeMode.END)
        _show(cr, value, PAD, top - 4, fg, shadow)
        if model["primary"]:
            primary = _layout(cr, model["primary"], 13, 500, width=inner)
            _show(cr, primary, PAD, top + 38, dim, shadow)
    return height