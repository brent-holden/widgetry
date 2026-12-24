"""View models and drawing for the extended widget set.

``render.py`` dispatches here for: netperf, now_playing, calendar, processes,
gpu, world_clock, cores, disk_io, sky, devices, and updates.  Shared layouts:
"list" (processes, devices, world clock, updates), "gauge" (GPU), and
"network" (disk activity).  Custom layouts: latency, media, calendar, sky,
cores.  ``gnome-extension/cards.js`` mirrors this file.
"""

from __future__ import annotations

import math
import os
import time
from datetime import date, datetime, timedelta, timezone
from typing import Any

from . import livecards
from .astro import moon_phase, sun_times
from .stats import format_bytes, format_rate

EXTENDED = {
    "netperf", "now_playing", "calendar", "processes", "gpu", "world_clock",
    "cores", "disk_io", "sky", "devices", "updates",
} | livecards.TYPES
GOOD = (0.20, 0.70, 0.40)
QUALITY_COLORS = {"Excellent": GOOD, "Good": GOOD, "Fair": (0.929, 0.588, 0.0),
                  "Poor": (0.902, 0.176, 0.259), "Offline": (0.902, 0.176, 0.259)}
# Row value colours for list rows with a ``tone`` (livecards.py).
TONES = {"good": (*GOOD, 1.0), "bad": (0.902, 0.176, 0.259, 1.0)}
SUNDAY_REGIONS = ("US", "CA", "MX", "BR", "JP", "IL", "PH", "KR", "TW", "HK", "IN", "ZA")


def _hm(moment: datetime, twelve: bool) -> str:
    if twelve:
        return moment.strftime("%I:%M %p").lstrip("0")
    return moment.strftime("%H:%M")


def _twelve(option: str, clock_format: str | None) -> bool:
    return option == "12-hour" or (option == "auto" and clock_format == "12h")


def week_starts_sunday(environ: dict[str, str] | None = None) -> bool:
    env = os.environ if environ is None else environ
    for variable in ("LC_ALL", "LC_TIME", "LANG"):
        value = env.get(variable, "")
        if value:
            region = value.split(".", 1)[0].split("@", 1)[0]
            return "_" in region and region.rsplit("_", 1)[1].upper() in SUNDAY_REGIONS
    return False


def _duration(seconds: float) -> str:
    minutes = int(round(seconds / 60))
    return f"{minutes // 60}h {minutes % 60:02d}m"


def _clock(seconds: float) -> str:
    seconds = max(0, int(seconds))
    if seconds >= 3600:
        return f"{seconds // 3600}:{seconds % 3600 // 60:02d}:{seconds % 60:02d}"
    return f"{seconds // 60}:{seconds % 60:02d}"


# -- View models ---------------------------------------------------------
def model(widget: Any, snapshot: dict[str, Any], history: Any, now: datetime,
          data: Any, clock_format: str | None) -> dict[str, Any]:
    kind = widget.type
    options = widget.options
    if kind in livecards.TYPES:
        result = livecards.model(kind, options, snapshot, history, now, data, clock_format)
    else:
        result = globals()[f"_model_{kind}"](widget, options, snapshot, history, now, data, clock_format)
    if kind in REFRESHABLE:
        result["refreshable"] = True
    if is_stale(widget, data, now):
        result["stale"] = True
    return result


# Online cards whose data a click on the title fetches again (on the desktop).
REFRESHABLE = livecards.TYPES - {"pomodoro", "clipboard", "photo", "next_meeting"}


def is_stale(widget: Any, data: Any, now: datetime) -> bool:
    """Data older than three refresh intervals (and at least 15 minutes) is out of date."""

    updated = data.get("updated_at") if isinstance(data, dict) else None
    return isinstance(updated, (int, float)) and not isinstance(updated, bool) and \
        now.timestamp() - updated > max(3 * widget.refresh, 900)


def _model_netperf(widget, options, snapshot, history, now, data, clock_format):
    if not data or data.get("host") is None:
        return {"layout": "big", "value": "No router",
                "primary": "Choose Internet or a host in Widgetry"}
    host = data["host"]
    label = {"gateway": "router", "internet": "internet"}.get(options["target"], host)
    last = data.get("last")
    average = data.get("average")
    detail = (f"jitter {data['jitter']:.1f} ms · loss {data['loss'] * 100:.0f}% · {label}"
              if data.get("samples") else f"measuring {label}…")
    return {
        "layout": "latency",
        "value": "–" if last is None else f"{last:.0f} ms" if last >= 10 else f"{last:.1f} ms",
        "primary": data["quality"],
        "secondary": detail,
        "average": average,
        "history": [sample for sample in data.get("samples", [])],
        "show_graph": options["show_graph"],
    }


def _model_now_playing(widget, options, snapshot, history, now, data, clock_format):
    if not data:
        return {"layout": "big", "value": "Nothing playing",
                "primary": "Play something in any media app"}
    position = data.get("position", 0.0)
    if data.get("status") == "Playing" and data.get("fetched_at"):
        position += max(0.0, now.timestamp() - data["fetched_at"])
    length = data.get("length", 0.0)
    if length:
        position = min(position, length)
    return {
        "layout": "media",
        "value": data.get("title") or "Unknown title",
        "primary": data.get("artist") or data.get("album") or data.get("player", ""),
        "secondary": data.get("player", ""),
        "status": data.get("status", "Stopped"),
        "fraction": position / length if length else None,
        "elapsed": _clock(position) if length else "",
        "remaining": f"−{_clock(length - position)}" if length else "",
        "art_path": data.get("art_path") if options["show_art"] else None,
        "show_art": options["show_art"],
        "bus_name": data.get("bus_name"),
        "actions": ["previous", "playpause", "next"],
    }


def _model_calendar(widget, options, snapshot, history, now, data, clock_format):
    today = now.date()
    events = (data or {}).get("events", [])
    twelve = _twelve("auto", clock_format)
    horizon = datetime.combine(today + timedelta(days=options["days"]), datetime.min.time())
    start_of_today = datetime.combine(today, datetime.min.time()).timestamp()
    upcoming = sorted(
        (event for event in events
         if event["end"] > now.timestamp() and event["start"] < horizon.timestamp()),
        key=lambda event: event["start"],
    )
    rows = []
    for event in upcoming[:options["max_events"]]:
        start = datetime.fromtimestamp(max(event["start"], start_of_today))
        all_day = (event["end"] - event["start"]) % 86400 == 0 and \
            datetime.fromtimestamp(event["start"]).time() == datetime.min.time()
        delta = (start.date() - today).days
        day = "Today" if delta == 0 else "Tomorrow" if delta == 1 else start.strftime("%a %-d")
        rows.append({"label": event["summary"] or "Untitled event",
                     "detail": f"{day} · {'All day' if all_day else _hm(start, twelve)}"})
    event_days = set()
    for event in events:
        day = datetime.fromtimestamp(event["start"]).date()
        last = datetime.fromtimestamp(max(event["start"], event["end"] - 1)).date()
        while day <= last and len(event_days) < 400:
            event_days.add(day.isoformat())
            day += timedelta(days=1)
    if data is None:
        empty = "Events appear once the desktop extension is running"
    elif not data.get("has_calendars", True):
        empty = "Add a calendar in Settings → Online Accounts"
    else:
        empty = "No upcoming events"
    sunday_first = week_starts_sunday()
    first = today.replace(day=1)
    offset = (first.weekday() + 1) % 7 if sunday_first else first.weekday()
    days_in_month = ((first + timedelta(days=32)).replace(day=1) - first).days
    return {
        "layout": "calendar",
        "link": "app:org.gnome.Calendar",
        "weeks": math.ceil((offset + days_in_month) / 7),
        "value": now.strftime("%B %Y"),
        "today": today.isoformat(),
        "event_days": sorted(event_days),
        "rows": rows,
        "empty": empty,
        "show_month": options["show_month"],
        "sunday_first": sunday_first,
    }


def _model_processes(widget, options, snapshot, history, now, data, clock_format):
    rows = []
    total = snapshot.get("memory", {}).get("total") or 1
    for row in data or []:
        name = row["name"]
        if options["sort"] == "memory":
            value, fraction = format_bytes(row["memory"]), row["memory"] / total
        else:
            value, fraction = f"{row['cpu']:.1f}%", row["cpu"] / 100.0
        detail = f"{row['count']} processes" if options["group"] and row.get("count", 1) > 1 else ""
        rows.append({"label": name, "value": value, "detail": detail, "fraction": fraction,
                     "level": "cpu" if options["sort"] == "cpu" else "memory"})
    return {"layout": "list", "rows": rows, "empty": "Measuring…"}


def _model_gpu(widget, options, snapshot, history, now, data, clock_format):
    if not data:
        return {"layout": "big", "value": "No GPU data", "primary": "No supported graphics card found"}
    name = data.get("name") or f"{data['vendor']} graphics"
    if data.get("asleep"):
        return {"layout": "big", "value": "Asleep", "primary": name}
    if data.get("busy") is not None:
        fraction = data["busy"]
        detail = []
        if data.get("vram_total"):
            detail.append(f"{format_bytes(data['vram_used'] or 0)} of {format_bytes(data['vram_total'])}")
        if data.get("temp") is not None:
            detail.append(f"{data['temp']:.0f}°C")
        secondary = " · ".join(detail) or data.get("driver", "")
    elif data.get("freq_mhz") is not None and data.get("max_mhz"):
        fraction = data["freq_mhz"] / data["max_mhz"]
        secondary = f"{data['freq_mhz'] / 1000:.1f} of {data['max_mhz'] / 1000:.1f} GHz"
    else:
        return {"layout": "big", "value": "No GPU data", "primary": name}
    return {"layout": "gauge", "fraction": max(0.0, min(1.0, fraction)),
            "value": f"{fraction * 100:.0f}%", "primary": name, "secondary": secondary,
            "history": []}


def _model_world_clock(widget, options, snapshot, history, now, data, clock_format):
    from zoneinfo import ZoneInfo

    twelve = _twelve(options["time_format"], clock_format)
    local = now.astimezone() if now.tzinfo else now.replace(tzinfo=None).astimezone()
    rows = []
    for zone in options["zones"]:
        try:
            there = local.astimezone(ZoneInfo(zone))
        except Exception:  # noqa: BLE001
            continue
        delta_days = (there.date() - local.date()).days
        day = {0: "Today", 1: "Tomorrow", -1: "Yesterday"}.get(delta_days, there.strftime("%a"))
        offset = (there.utcoffset() - local.utcoffset()).total_seconds() / 3600
        offset_text = "same time" if offset == 0 else f"{offset:+g}h".replace("-", "−")
        rows.append({
            "label": zone.rsplit("/", 1)[-1].replace("_", " "),
            "value": _hm(there, twelve),
            "detail": f"{day} · {offset_text}",
            "dot": "day" if 6 <= there.hour < 18 else "night",
        })
    return {"layout": "list", "rows": rows, "empty": "Add a city in Widgetry"}


def _model_cores(widget, options, snapshot, history, now, data, clock_format):
    cores = snapshot.get("cores") or []
    average = sum(cores) / len(cores) if cores else 0.0
    return {
        "layout": "cores",
        "cores": [value / 100.0 for value in cores],
        "value": f"{average:.0f}%",
        "primary": f"{len(cores)} cores · busiest {max(cores, default=0):.0f}%",
        "fraction": average / 100.0,
    }


def _model_disk_io(widget, options, snapshot, history, now, data, clock_format):
    disk = snapshot.get("disk_io") or {"read_per_second": 0, "write_per_second": 0}
    return {
        "layout": "network",
        "symbols": ("Read", "Write"),
        "value": format_rate(disk["read_per_second"]),
        "primary": format_rate(disk["write_per_second"]),
        "history": history.get("disk_read") if options["show_graph"] else [],
        "history_up": history.get("disk_write") if options["show_graph"] else [],
        "show_graph": options["show_graph"],
    }


def _model_sky(widget, options, snapshot, history, now, data, clock_format):
    if options["latitude"] is None:
        return {"layout": "big", "value": "Pick a city", "primary": "Open Widgetry to choose a location"}
    twelve = _twelve("auto", clock_format)
    moment = now.timestamp()
    times = sun_times(now.date(), options["latitude"], options["longitude"])
    rise, set_ = times["sunrise"], times["sunset"]
    if times["polar"]:
        fraction = 0.5 if times["polar"] == "day" else None
        summary = "Midnight sun" if times["polar"] == "day" else "Polar night"
        rise_text = set_text = "—"
    else:
        fraction = (moment - rise) / (set_ - rise) if rise <= moment <= set_ else None
        summary = f"Daylight {_duration(set_ - rise)}"
        rise_text = _hm(datetime.fromtimestamp(rise), twelve)
        set_text = _hm(datetime.fromtimestamp(set_), twelve)
    moon = moon_phase(moment)
    return {
        "layout": "sky",
        "value": options["location"] or "Sun & Moon",
        "sunrise": rise_text,
        "sunset": set_text,
        "primary": summary,
        "sun": fraction,
        "moon_age": moon["age"],
        "moon": f"{moon['name']} · {moon['illumination'] * 100:.0f}% lit",
        "show_moon": options["show_moon"],
    }


def _model_devices(widget, options, snapshot, history, now, data, clock_format):
    rows = []
    for device in data or []:
        state = "Charging" if device.get("charging") else "Charged" if device.get("full") else ""
        rows.append({
            "label": device["name"],
            "value": f"{device['percent']:.0f}%",
            "detail": " · ".join(part for part in (device["kind"], state) if part),
            "fraction": device["percent"] / 100.0,
            "level": "battery",
        })
    empty = "Looking for devices…" if data is None else "No wireless devices with batteries"
    return {"layout": "list", "rows": rows, "empty": empty}


def _model_updates(widget, options, snapshot, history, now, data, clock_format):
    if not data:
        return {"layout": "list", "rows": [], "headline": "–",
                "headline_detail": "checking…", "empty": ""}
    rows = []
    known = []
    for key, label, enabled in (("system", "System packages", options["system"]),
                                ("flatpak", "Flatpak apps", options["flatpak"])):
        if not enabled:
            continue
        count = data.get(key)
        rows.append({"label": label, "value": "–" if count is None else str(count),
                     "detail": "" if count is not None else "Not available"})
        if count is not None:
            known.append(count)
    total = sum(known)
    age = max(0, now.timestamp() - data.get("checked_at", now.timestamp()))
    checked = "just now" if age < 90 else f"{int(age // 60)} min ago" if age < 3600 else f"{int(age // 3600)} h ago"
    return {
        "layout": "list",
        "headline": str(total) if known else "–",
        "headline_detail": ("update available" if total == 1 else "updates available" if total
                            else "Up to date") + f" · checked {checked}",
        "headline_good": bool(known) and total == 0,
        "rows": rows,
        "empty": "",
        "link": "app:org.gnome.Software",
    }


# -- Geometry ------------------------------------------------------------
MEDIA_ACTION_SIZE = 22
MEDIA_ACTION_GAP = 6
MEDIA_ACTION_Y = 134


def media_action_rects(width: float) -> list[dict[str, Any]]:
    total = 3 * MEDIA_ACTION_SIZE + 2 * MEDIA_ACTION_GAP
    x = width - 18 - total  # PAD
    rects = []
    for action_id in ("previous", "playpause", "next"):
        rects.append({
            "id": action_id, "x": x, "y": MEDIA_ACTION_Y,
            "width": MEDIA_ACTION_SIZE, "height": MEDIA_ACTION_SIZE,
        })
        x += MEDIA_ACTION_SIZE + MEDIA_ACTION_GAP
    return rects


def _row_height(row: dict[str, Any]) -> float:
    height = 36 if row.get("detail") else 22
    if row.get("fraction") is not None:
        height += 9
    return height


BUTTON_HEIGHT = 26
BUTTON_GAP = 8
TIMER_BUTTONS_Y = 82  # below the timer layout's top
PHOTO_ASPECT = 2 / 3
_PAD = 18


def list_geometry(model: dict[str, Any], pad: float = _PAD) -> dict[str, Any]:
    """Where a list card's rows and buttons go (cards.js listGeometry)."""

    y = pad + 22
    if model.get("headline") is not None:
        y += 62
    rows = []
    for row in model.get("rows") or []:
        height = _row_height(row)
        rows.append({"y": y, "height": height})
        y += height + 8
    bottom = y
    if rows:
        bottom = y - 8
    elif model.get("empty"):
        bottom = y + 22
    buttons_y = None
    if model.get("buttons"):
        buttons_y = bottom + 12
        bottom = buttons_y + BUTTON_HEIGHT
    return {"rows": rows, "buttons_y": buttons_y, "height": max(96, bottom + pad)}


def button_rects(width: float, y: float, buttons: list[dict[str, Any]], pad: float = _PAD) -> list[dict[str, Any]]:
    inner = width - pad * 2
    each = (inner - BUTTON_GAP * (len(buttons) - 1)) / len(buttons) if buttons else 0
    return [{**button, "x": pad + index * (each + BUTTON_GAP), "y": y, "width": each, "height": BUTTON_HEIGHT}
            for index, button in enumerate(buttons)]


def photo_height(width: float, pad: float = _PAD) -> int:
    return round((width - pad * 2) * PHOTO_ASPECT)


def card_height(model: dict[str, Any], pad: float, width: float = 250) -> float | None:
    layout = model["layout"]
    top = pad + 22
    if layout == "list":
        return list_geometry(model, pad)["height"]
    if layout == "timer":
        return top + TIMER_BUTTONS_Y + BUTTON_HEIGHT + pad
    if layout == "photo":
        return top + photo_height(width, pad) + (26 if model.get("caption") else 0) + pad
    if layout == "latency":
        return 160 if model.get("show_graph") else 112
    if layout == "media":
        return 160
    if layout == "calendar":
        height = top
        if model.get("show_month"):
            height += 22 + model.get("weeks", 6) * 22 + 8
        rows = model.get("rows") or []
        height += (len(rows) * 36 + 6 * max(0, len(rows) - 1)) if rows else 22
        return height + pad
    if layout == "sky":
        return top + 62 + 50 + (36 if model.get("show_moon") else 0) + pad
    if layout == "cores":
        cores = len(model.get("cores") or [])
        rows = max(1, math.ceil(cores / 16))
        return top + 54 + rows * 46 + (rows - 1) * 8 + pad
    return None


# -- Drawing -------------------------------------------------------------
def draw(cr, model: dict[str, Any], width: float, colors: dict[str, Any], top: float, r) -> bool:
    """Draw an extended layout; ``r`` is the render module (shared helpers)."""

    layout = model["layout"]
    drawer = globals().get(f"_draw_{layout}")
    if drawer is None:
        return False
    drawer(cr, model, width, colors, top, r)
    return True


def _bar(cr, x, y, width, fraction, color, colors, height=4):
    r_ = height / 2
    cr.new_path()
    cr.set_source_rgba(*colors["track"])
    _pill(cr, x, y, width, height, r_)
    cr.fill()
    filled = max(0.0, min(1.0, fraction)) * width
    if filled >= 1:
        cr.set_source_rgba(*color, 1.0)
        _pill(cr, x, y, max(height, filled), height, r_)
        cr.fill()


def _pill(cr, x, y, width, height, radius):
    cr.new_sub_path()
    cr.arc(x + width - radius, y + radius, radius, -math.pi / 2, math.pi / 2)
    cr.arc(x + radius, y + radius, radius, math.pi / 2, 3 * math.pi / 2)
    cr.close_path()


def _draw_list(cr, model, width, colors, top, r):
    fg, dim, shadow = colors["fg"], colors["dim"], colors["text_shadow"]
    pad = r.PAD
    inner = width - pad * 2
    y = top
    if model.get("headline") is not None:
        headline = r._layout(cr, model["headline"], 40, 300, tabular=True)
        color = (*GOOD, 1.0) if model.get("headline_good") else fg
        r._show(cr, headline, pad - 1, y - 8, color, shadow)
        has_compass = model.get("compass") is not None
        if has_compass:
            _draw_compass(cr, pad + inner - COMPASS_RADIUS, y + 20, model["compass"], colors, r)
        detail = r._layout(cr, model.get("headline_detail", ""), 12.5, 500,
                           width=inner - (COMPASS_RADIUS * 2 + 10 if has_compass else 0))
        detail.set_ellipsize(r.Pango.EllipsizeMode.END)
        r._show(cr, detail, pad, y + 36, dim, shadow)
        y += 62
    rows = model.get("rows") or []
    if not rows and model.get("empty"):
        empty = r._layout(cr, model["empty"], 13, 500, width=inner)
        r._show(cr, empty, pad, y, dim, shadow)
    if model.get("buttons"):
        _draw_buttons(cr, button_rects(width, list_geometry(model, pad)["buttons_y"], model["buttons"], pad),
                      colors, r)
    for row in rows:
        x = pad
        if row.get("dot"):
            color = r.SUN if row["dot"] == "day" else (0.55, 0.62, 0.95)
            cr.new_path()
            cr.set_source_rgba(*color, 1.0)
            cr.arc(x + 4, y + 9.5, 4, 0, 2 * math.pi)
            cr.fill()
            x += 16
        if row.get("arrow") is not None:
            _arrow(cr, x + 6, y + 10, 12, row["arrow"], (*colors["accent"], 1.0))
            x += 18
        value = r._layout(cr, row.get("value", ""), 14.5, 600, tabular=True)
        value_width = value.get_pixel_extents()[1].width
        r._show(cr, value, pad + inner - value_width, y, TONES.get(row.get("tone"), fg), shadow)
        label = r._layout(cr, row["label"], 14.5, 600, width=max(20, inner - value_width - 10 - (x - pad)))
        label.set_ellipsize(r.Pango.EllipsizeMode.END)
        r._show(cr, label, x, y, fg, shadow)
        height = 22
        if row.get("detail"):
            detail = r._layout(cr, row["detail"], 12, 500, width=inner - (x - pad))
            detail.set_ellipsize(r.Pango.EllipsizeMode.END)
            r._show(cr, detail, x, y + 19, dim, shadow)
            height = 36
        if row.get("fraction") is not None:
            level = r.level_color(row.get("level", "cpu"), row["fraction"], colors["accent"])
            _bar(cr, pad, y + height + 1, inner, row["fraction"], level, colors)
            height += 9
        y += height + 8


COMPASS_RADIUS = 25


def _arrow(cr, cx, cy, length, degrees, color):
    """An arrow centred on (cx, cy) pointing the way a wind *from* `degrees` blows."""

    import cairo

    cr.save()
    cr.translate(cx, cy)
    cr.rotate(math.radians(degrees + 180))
    half = length / 2
    cr.new_path()
    cr.set_source_rgba(*color)
    cr.set_line_width(max(1.5, length / 9))
    cr.set_line_cap(cairo.LINE_CAP_ROUND)
    cr.move_to(0, half)
    cr.line_to(0, -half + length * 0.3)
    cr.stroke()
    cr.move_to(0, -half)
    cr.line_to(length * 0.3, -half + length * 0.4)
    cr.line_to(-length * 0.3, -half + length * 0.4)
    cr.close_path()
    cr.fill()
    cr.restore()


def _draw_compass(cr, cx, cy, degrees, colors, r):
    """A compass dial with N/E/S/W ticks and the wind arrow."""

    fg = colors["fg"]
    cr.new_path()
    cr.set_source_rgba(fg[0], fg[1], fg[2], 0.08)
    cr.arc(cx, cy, COMPASS_RADIUS, 0, 2 * math.pi)
    cr.fill()
    cr.set_source_rgba(fg[0], fg[1], fg[2], 0.35)
    cr.set_line_width(1.2)
    cr.arc(cx, cy, COMPASS_RADIUS - 0.6, 0, 2 * math.pi)
    cr.stroke()
    for index in range(4):
        angle = index * math.pi / 2
        inner_r = COMPASS_RADIUS - (6 if index == 0 else 4)
        cr.move_to(cx + math.sin(angle) * inner_r, cy - math.cos(angle) * inner_r)
        cr.line_to(cx + math.sin(angle) * (COMPASS_RADIUS - 1), cy - math.cos(angle) * (COMPASS_RADIUS - 1))
        cr.stroke()
    north = r._layout(cr, "N", 8.5, 700)
    extent = north.get_pixel_extents()[1]
    r._show(cr, north, cx - extent.width / 2, cy - COMPASS_RADIUS + 6, colors["dim"], False)
    _arrow(cr, cx, cy + 2, COMPASS_RADIUS * 1.15, degrees, (*colors["accent"], 1.0))


def _draw_buttons(cr, rects, colors, r):
    for rect in rects:
        cr.new_path()
        cr.set_source_rgba(*colors["accent"], 0.42 if rect.get("primary") else 0.2)
        _pill(cr, rect["x"], rect["y"], rect["width"], rect["height"], rect["height"] / 2)
        cr.fill()
        label = r._layout(cr, rect["label"], 12.5, 600, width=rect["width"], align="center")
        label.set_ellipsize(r.Pango.EllipsizeMode.END)
        height = label.get_pixel_extents()[1].height
        r._show(cr, label, rect["x"], rect["y"] + (rect["height"] - height) / 2, colors["fg"], colors["text_shadow"])


def _draw_timer(cr, model, width, colors, top, r):
    """A countdown (Pomodoro): time, phase chip, detail, progress, buttons."""

    fg, dim, shadow = colors["fg"], colors["dim"], colors["text_shadow"]
    pad = r.PAD
    inner = width - pad * 2
    r._show(cr, r._layout(cr, model["value"], 40, 300, tabular=True), pad - 1, top - 8, fg, shadow)
    color = colors["accent"] if model.get("phase") == "work" else GOOD
    if model.get("primary"):
        chip = r._layout(cr, model["primary"], 12, 700)
        chip_width = chip.get_pixel_extents()[1].width + 18
        chip_x = width - pad - chip_width
        cr.new_path()
        cr.set_source_rgba(*color, 0.24)
        _pill(cr, chip_x, top + 2, chip_width, 22, 11)
        cr.fill()
        r._show(cr, chip, chip_x + 9, top + 5, fg, shadow)
    detail = r._layout(cr, model.get("secondary", ""), 12.5, 500, width=inner)
    detail.set_ellipsize(r.Pango.EllipsizeMode.END)
    r._show(cr, detail, pad, top + 42, dim, shadow)
    _bar(cr, pad, top + 66, inner, model.get("fraction") or 0.0, color, colors)
    _draw_buttons(cr, button_rects(width, top + TIMER_BUTTONS_Y, model.get("buttons") or [], pad), colors, r)


def _draw_photo(cr, model, width, colors, top, r):
    """A picture filling the card (cover fit), with an optional caption."""

    fg, dim, shadow = colors["fg"], colors["dim"], colors["text_shadow"]
    pad = r.PAD
    inner = width - pad * 2
    height = photo_height(width, pad)
    cr.save()
    r._rounded(cr, pad, top, inner, height, 14)
    cr.clip()
    surface = _load_art(model.get("art_path"), 360, 64 * 1024 * 1024)
    if surface is not None:
        scale = max(inner / surface.get_width(), height / surface.get_height())
        cr.translate(pad + (inner - surface.get_width() * scale) / 2,
                     top + (height - surface.get_height() * scale) / 2)
        cr.scale(scale, scale)
        cr.set_source_surface(surface, 0, 0)
        cr.paint()
        cr.restore()
        cr.save()
        _photo_overlay(cr, model, pad, top, inner, height, colors, r)
    else:
        cr.set_source_rgba(*colors["accent"], 0.18)
        cr.paint()
        label = r._layout(cr, model.get("value", ""), 13, 500, width=inner - 24, align="center")
        r._show(cr, label, pad + 12, top + height / 2 - label.get_pixel_extents()[1].height / 2, dim, shadow)
    cr.restore()
    if model.get("caption"):
        caption = r._layout(cr, model["caption"], 12, 500, width=inner)
        caption.set_ellipsize(r.Pango.EllipsizeMode.END)
        r._show(cr, caption, pad, top + height + 8, fg, shadow)


def _photo_overlay(cr, model, left, top, inner, height, colors, r):
    """The place marker and image credit drawn over a radar picture."""

    if model.get("marker"):
        x, y = left + inner / 2, top + height / 2
        cr.new_path()
        cr.arc(x, y, 6, 0, 2 * math.pi)
        cr.set_source_rgba(1, 1, 1, 0.95)
        cr.fill()
        cr.arc(x, y, 4, 0, 2 * math.pi)
        cr.set_source_rgba(*colors["accent"], 1)
        cr.fill()
    if model.get("credit"):
        credit = r._layout(cr, model["credit"], 9, 500, width=inner - 12, align="right")
        extent = credit.get_pixel_extents()[1]
        r._show(cr, credit, left + 6, top + height - extent.height - 5, (1, 1, 1, 0.9), True)


def _draw_latency(cr, model, width, colors, top, r):
    fg, dim, shadow = colors["fg"], colors["dim"], colors["text_shadow"]
    pad = r.PAD
    inner = width - pad * 2
    value = r._layout(cr, model["value"], 40, 300, tabular=True)
    r._show(cr, value, pad - 1, top - 8, fg, shadow)
    quality = model["primary"]
    color = QUALITY_COLORS.get(quality, dim[:3])
    chip = r._layout(cr, quality, 12, 700)
    chip_width = chip.get_pixel_extents()[1].width + 18
    chip_x = width - pad - chip_width
    cr.new_path()
    cr.set_source_rgba(*color, 0.22)
    _pill(cr, chip_x, top + 2, chip_width, 22, 11)
    cr.fill()
    text_color = r._lighten(color, 0.35) if colors["name"] != "light" else tuple(c * 0.70 for c in color)
    r._show(cr, chip, chip_x + 9, top + 5, (*text_color, 1.0), shadow)
    detail = r._layout(cr, model["secondary"], 12.5, 500, width=inner)
    detail.set_ellipsize(r.Pango.EllipsizeMode.END)
    r._show(cr, detail, pad, top + 42, dim, shadow)
    if not model.get("show_graph"):
        return
    samples = model.get("history") or []
    y, height = top + 66, 40
    replies = [sample for sample in samples if sample is not None]
    peak = max([20.0, *replies]) * 1.15
    r._sparkline(cr, [sample if sample is not None else 0.0 for sample in samples],
                 pad, y, inner, height, colors["accent"], peak=peak)
    step = inner / (r.HISTORY - 1)
    start = pad + inner - step * (len(samples) - 1)
    for index, sample in enumerate(samples):
        if sample is None:  # lost packet: a red tick on the baseline
            cr.set_source_rgba(*QUALITY_COLORS["Poor"], 1.0)
            cr.rectangle(start + index * step - 1, y + height - 10, 2, 10)
            cr.fill()


def _load_art(path: str | None, size: int, max_bytes: int = 8 * 1024 * 1024):
    if not path:
        return None
    import io

    import cairo
    import gi

    gi.require_version("GdkPixbuf", "2.0")
    from gi.repository import GdkPixbuf, GLib

    cache = _load_art.__dict__.setdefault("cache", {})
    key = (path, size)
    if key in cache:
        return cache[key]
    try:
        if os.path.getsize(path) > max_bytes:
            raise OSError("too large")
        pixbuf = GdkPixbuf.Pixbuf.new_from_file_at_scale(path, size * 2, size * 2, True)
        ok, data = pixbuf.save_to_bufferv("png", [], [])
        surface = cairo.ImageSurface.create_from_png(io.BytesIO(data)) if ok else None
    except (GLib.Error, OSError):
        surface = None
    if len(cache) > 32:
        cache.clear()
    cache[key] = surface
    return surface


def _draw_media(cr, model, width, colors, top, r):
    fg, dim, shadow = colors["fg"], colors["dim"], colors["text_shadow"]
    pad = r.PAD
    size = 64
    x = pad
    if model.get("show_art"):
        art = _load_art(model.get("art_path"), size)
        cr.save()
        r._rounded(cr, pad, top, size, size, 12)
        cr.clip()
        if art is not None:
            scale = size / max(art.get_width(), art.get_height())
            cr.translate(pad, top)
            cr.scale(scale, scale)
            cr.set_source_surface(art, 0, 0)
            cr.paint()
        else:
            cr.set_source_rgba(*colors["accent"], 0.85)
            cr.paint()
            cr.set_source_rgba(1, 1, 1, 0.92)  # a simple music note
            cr.new_path()
            cr.arc(pad + 26, top + 42, 7, 0, 2 * math.pi)
            cr.fill()
            cr.rectangle(pad + 31, top + 16, 3.5, 27)
            cr.fill()
            cr.move_to(pad + 31, top + 16)
            cr.curve_to(pad + 40, top + 18, pad + 44, top + 24, pad + 42, top + 31)
            cr.set_line_width(3.5)
            cr.stroke()
        cr.restore()
        x = pad + size + 14
    text_width = width - x - pad
    title = r._layout(cr, model["value"], 15.5, 600, width=text_width)
    title.set_ellipsize(r.Pango.EllipsizeMode.END)
    r._show(cr, title, x, top + 4, fg, shadow)
    artist = r._layout(cr, model["primary"], 13, 500, width=text_width)
    artist.set_ellipsize(r.Pango.EllipsizeMode.END)
    r._show(cr, artist, x, top + 26, dim, shadow)
    status = model.get("status", "")
    label = model.get("secondary", "") + ("" if status == "Playing" else f" · {status}")
    player = r._layout(cr, label, 11.5, 600, width=text_width)
    player.set_ellipsize(r.Pango.EllipsizeMode.END)
    r._show(cr, player, x, top + 46, dim, shadow)
    y = top + size + 14
    inner = width - pad * 2
    if model.get("fraction") is not None:
        _bar(cr, pad, y, inner, model["fraction"], colors["accent"], colors)
        elapsed = r._layout(cr, model["elapsed"], 11.5, 600, tabular=True)
        r._show(cr, elapsed, pad, y + 9, dim, shadow)
        remaining = r._layout(cr, model["remaining"], 11.5, 600, tabular=True)
        r._show(cr, remaining, pad + inner - remaining.get_pixel_extents()[1].width, y + 9, dim, shadow)
    for action in media_action_rects(width):
        label = ("❚❚" if model.get("status") == "Playing" else "▶") \
            if action["id"] == "playpause" else {"previous": "◀", "next": "▶"}[action["id"]]
        cr.set_source_rgba(*colors["accent"], 0.22)
        r._rounded(cr, action["x"], action["y"], action["width"], action["height"], 8)
        cr.fill()
        r._show(cr, r._layout(cr, label, 11, 700), action["x"] + 5, action["y"] + 2, fg, shadow)


def _draw_calendar(cr, model, width, colors, top, r):
    fg, dim, shadow = colors["fg"], colors["dim"], colors["text_shadow"]
    pad = r.PAD
    inner = width - pad * 2
    y = top
    if model.get("show_month"):
        today = date.fromisoformat(model["today"])
        sunday_first = model.get("sunday_first", False)
        names = ["S", "M", "T", "W", "T", "F", "S"] if sunday_first else ["M", "T", "W", "T", "F", "S", "S"]
        cell = inner / 7
        for column, name in enumerate(names):
            label = r._layout(cr, name, 11, 700, width=cell, align="center")
            r._show(cr, label, pad + column * cell, y, dim, shadow)
        y += 22
        first = today.replace(day=1)
        offset = (first.weekday() + 1) % 7 if sunday_first else first.weekday()
        event_days = set(model.get("event_days") or [])
        day = first
        while day.month == today.month:
            index = offset + day.day - 1
            row, column = divmod(index, 7)
            cx = pad + column * cell + cell / 2
            cy = y + row * 22 + 9
            is_today = day == today
            if is_today:
                cr.new_path()
                cr.set_source_rgba(*colors["accent"], 1.0)
                cr.arc(cx, cy, 10, 0, 2 * math.pi)
                cr.fill()
            number = r._layout(cr, str(day.day), 12, 700 if is_today else 500, width=cell,
                               align="center", tabular=True)
            r._show(cr, number, cx - cell / 2, cy - 8,
                    (1, 1, 1, 1) if is_today else fg, shadow and not is_today)
            if day.isoformat() in event_days and not is_today:
                cr.new_path()
                cr.set_source_rgba(*colors["accent"], 1.0)
                cr.arc(cx, cy + 9, 1.8, 0, 2 * math.pi)
                cr.fill()
            day += timedelta(days=1)
        y += model.get("weeks", 6) * 22 + 8
    rows = model.get("rows") or []
    if not rows:
        empty = r._layout(cr, model.get("empty", ""), 13, 500, width=inner)
        r._show(cr, empty, pad, y, dim, shadow)
        return
    for row in rows:
        cr.new_path()
        cr.set_source_rgba(*colors["accent"], 1.0)
        r._rounded(cr, pad, y + 2, 3, 30, 1.5)
        cr.fill()
        label = r._layout(cr, row["label"], 14, 600, width=inner - 12)
        label.set_ellipsize(r.Pango.EllipsizeMode.END)
        r._show(cr, label, pad + 12, y, fg, shadow)
        detail = r._layout(cr, row["detail"], 12, 500, width=inner - 12)
        r._show(cr, detail, pad + 12, y + 18, dim, shadow)
        y += 42


def _moon_icon(cr, cx, cy, radius, age, colors):
    cr.new_path()
    cr.set_source_rgba(*colors["track"])
    cr.arc(cx, cy, radius, 0, 2 * math.pi)
    cr.fill()
    phase = math.cos(2 * math.pi * age)  # 1 new, -1 full
    if phase > 0.995:
        return
    cr.save()
    cr.translate(cx, cy)
    if age > 0.5:
        cr.scale(-1, 1)  # waning: lit on the left
    cr.new_path()
    cr.arc(0, 0, radius, -math.pi / 2, math.pi / 2)  # lit right half
    if abs(phase) < 0.01:
        cr.close_path()
    else:
        cr.save()
        cr.scale(phase, 1)
        cr.arc_negative(0, 0, radius, math.pi / 2, -math.pi / 2)  # terminator
        cr.restore()
    cr.set_source_rgba(0.96, 0.92, 0.74, 1.0)
    cr.fill()
    cr.restore()


def _draw_sky(cr, model, width, colors, top, r):
    fg, dim, shadow = colors["fg"], colors["dim"], colors["text_shadow"]
    pad = r.PAD
    inner = width - pad * 2
    horizon = top + 62
    radius = min(inner / 2 - 6, 56)
    cx = pad + inner / 2
    # Horizon line and the day's arc.
    cr.set_source_rgba(*colors["track"])
    cr.rectangle(pad, horizon, inner, 1)
    cr.fill()
    cr.new_path()
    cr.set_dash([3, 4])
    cr.set_line_width(1.5)
    cr.arc(cx, horizon, radius, math.pi, 2 * math.pi)
    cr.set_source_rgba(*dim[:3], 0.55)
    cr.stroke()
    cr.set_dash([])
    sun = model.get("sun")
    if sun is not None:
        angle = math.pi + math.pi * max(0.0, min(1.0, sun))
        cr.new_path()
        cr.set_line_width(2.5)
        cr.set_source_rgba(*r.SUN, 1.0)
        cr.arc(cx, horizon, radius, math.pi, angle)
        cr.stroke()
        r._sun(cr, cx + math.cos(angle) * radius, horizon + math.sin(angle) * radius, 6)
    else:
        night = r._layout(cr, "Night", 11.5, 700, width=inner, align="center")
        r._show(cr, night, pad, horizon - 22, dim, shadow)
    rise = r._layout(cr, f"↑ {model['sunrise']}", 13.5, 600, tabular=True)
    r._show(cr, rise, pad, horizon + 8, fg, shadow)
    set_ = r._layout(cr, f"↓ {model['sunset']}", 13.5, 600, tabular=True)
    r._show(cr, set_, pad + inner - set_.get_pixel_extents()[1].width, horizon + 8, fg, shadow)
    summary = r._layout(cr, model["primary"], 12, 500, width=inner, align="center")
    r._show(cr, summary, pad, horizon + 30, dim, shadow)
    if model.get("show_moon"):
        y = horizon + 58
        cr.set_source_rgba(*colors["track"])
        cr.rectangle(pad, y - 6, inner, 1)
        cr.fill()
        _moon_icon(cr, pad + 14, y + 16, 13, model["moon_age"], colors)
        moon = r._layout(cr, model["moon"], 13, 600, width=inner - 40)
        moon.set_ellipsize(r.Pango.EllipsizeMode.END)
        r._show(cr, moon, pad + 38, y + 7, fg, shadow)


def _draw_cores(cr, model, width, colors, top, r):
    fg, dim, shadow = colors["fg"], colors["dim"], colors["text_shadow"]
    pad = r.PAD
    inner = width - pad * 2
    value = r._layout(cr, model["value"], 30, 600, tabular=True)
    r._show(cr, value, pad - 1, top - 4, fg, shadow)
    detail = r._layout(cr, model["primary"], 12.5, 500, width=inner)
    r._show(cr, detail, pad, top + 34, dim, shadow)
    cores = model.get("cores") or []
    per_row = min(16, max(1, len(cores)))
    gap = 3 if per_row > 8 else 5
    bar_width = (inner - gap * (per_row - 1)) / per_row
    y = top + 56
    for index, load in enumerate(cores):
        row, column = divmod(index, per_row)
        x = pad + column * (bar_width + gap)
        y0 = y + row * 54
        height = 46
        cr.new_path()
        cr.set_source_rgba(*colors["track"])
        r._rounded(cr, x, y0, bar_width, height, min(3, bar_width / 2))
        cr.fill()
        filled = max(2.0, height * max(0.0, min(1.0, load)))
        cr.new_path()
        cr.set_source_rgba(*r.level_color("cpu", load, colors["accent"]), 1.0)
        r._rounded(cr, x, y0 + height - filled, bar_width, filled, min(3, bar_width / 2))
        cr.fill()