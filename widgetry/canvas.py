"""Live, draggable picture of the desktop for the Widgetry editor.

The canvas shows the selected display with your real wallpaper and draws
every enabled widget with the same renderer the GNOME Shell extension uses.
Drag a widget to move it; on release it is re-anchored to the nearest screen
corner so it stays put when the resolution changes.
"""

from __future__ import annotations

import json
import os
import threading
import time
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any, Callable
from urllib.parse import unquote, urlparse

import cairo
import gi

gi.require_version("Gdk", "4.0")
gi.require_version("GdkPixbuf", "2.0")
gi.require_version("Gtk", "4.0")
gi.require_version("Adw", "1")
from gi.repository import Adw, Gdk, GdkPixbuf, Gio, GLib, Gtk

from . import backdrop as backdrops
from .model import Config, Widget
from .render import History, SHADOW, _font_for, draw_card, high_contrast, measure, palette_for, view_model
from .stats import StatsCollector
from . import livecards
from .providers import Providers
from .stats import read_gpu
from .weather import WeatherCache

PANEL_HEIGHT = 32  # GNOME's top bar, in logical pixels.
SNAP = 4
GRID = 32  # visible alignment grid while dragging (monitor pixels)
# Alignment gravity: a dragged card snaps to another card's edges or centre.
# Vertical alignment (shared x) is easier to hit than horizontal (shared y).
GRAVITY_X = 12
GRAVITY_Y = 8
DEFAULT_MONITOR = (1920, 1080)
_WORK_AREA_CACHE: dict[str, Any] = {"signature": None, "areas": None}


@dataclass
class Placement:
    widget: Widget
    x: float  # card top-left in monitor coordinates
    y: float
    width: float
    height: float
    model: dict[str, Any] | None = None


def _settings(schema: str) -> Gio.Settings | None:
    source = Gio.SettingsSchemaSource.get_default()
    if source is None or source.lookup(schema, True) is None:
        return None
    try:
        return Gio.Settings.new(schema)
    except Exception:  # noqa: BLE001 - optional desktop integration
        return None


def card_origin(widget: Widget, card_w: float, card_h: float, area: tuple[float, float, float, float]):
    """Top-left of a card, mirroring the extension's placement maths."""

    ax, ay, aw, ah = area
    x = ax + aw - card_w - widget.x if widget.anchor.endswith("right") else ax + widget.x
    y = ay + ah - card_h - widget.y if widget.anchor.startswith("bottom") else ay + widget.y
    return x, y


def margins_for(anchor: str, x: float, y: float, card_w: float, card_h: float,
                area: tuple[float, float, float, float]) -> tuple[int, int]:
    """Inverse of :func:`card_origin` for a given anchor."""

    ax, ay, aw, ah = area
    margin_x = ax + aw - card_w - x if anchor.endswith("right") else x - ax
    margin_y = ay + ah - card_h - y if anchor.startswith("bottom") else y - ay
    return max(0, int(round(margin_x))), max(0, int(round(margin_y)))


def nearest_anchor(x: float, y: float, card_w: float, card_h: float,
                   area: tuple[float, float, float, float]) -> str:
    ax, ay, aw, ah = area
    vertical = "bottom" if y + card_h / 2 > ay + ah / 2 else "top"
    horizontal = "right" if x + card_w / 2 > ax + aw / 2 else "left"
    return f"{vertical}-{horizontal}"


def gravity_snap(x: float, y: float, card_w: float, card_h: float,
                 others: list[tuple[float, float, float, float]],
                 area: tuple[float, float, float, float],
                 threshold_x: float = GRAVITY_X,
                 threshold_y: float = GRAVITY_Y) -> tuple[float, float, list[tuple[str, float]]]:
    """Snap a dragged card into alignment with nearby cards.

    ``others`` are ``(x, y, width, height)`` rects in the same coordinate
    space. Edges and centres are compared on each axis independently, so a
    card can align vertically with one neighbour and horizontally with
    another. Returns the snapped top-left and guide lines as
    ``("x", position)`` / ``("y", position)`` tuples.
    """

    ax, ay, aw, ah = area
    max_x = ax + aw - card_w
    max_y = ay + ah - card_h
    drag_x = (x, x + card_w / 2, x + card_w)
    drag_y = (y, y + card_h / 2, y + card_h)
    other_x = [(ox, ox + ow / 2, ox + ow) for ox, _oy, ow, _oh in others]
    other_y = [(oy, oy + oh / 2, oy + oh) for _ox, oy, _ow, oh in others]

    best_dx: float | None = None
    best_dy: float | None = None
    for lines in other_x:
        for line in lines:
            for dragged in drag_x:
                delta = line - dragged
                if abs(delta) <= threshold_x and ax <= x + delta <= max_x:
                    if best_dx is None or abs(delta) < abs(best_dx):
                        best_dx = delta
    for lines in other_y:
        for line in lines:
            for dragged in drag_y:
                delta = line - dragged
                if abs(delta) <= threshold_y and ay <= y + delta <= max_y:
                    if best_dy is None or abs(delta) < abs(best_dy):
                        best_dy = delta

    snapped_x = x if best_dx is None else x + best_dx
    snapped_y = y if best_dy is None else y + best_dy
    guides: list[tuple[str, float]] = []
    if best_dx is not None:
        positions = {line for lines in other_x for line in lines
                     for dragged in drag_x if abs(dragged + best_dx - line) < 0.01}
        guides.extend(("x", position) for position in sorted(positions))
    if best_dy is not None:
        positions = {line for lines in other_y for line in lines
                     for dragged in drag_y if abs(dragged + best_dy - line) < 0.01}
        guides.extend(("y", position) for position in sorted(positions))
    return snapped_x, snapped_y, guides


def published_work_areas() -> list[dict[str, Any]] | None:
    """Work areas published by the extension, or None when unavailable.

    Cached by the file's stat signature: the preview asks for this every frame.
    """
    runtime = os.environ.get("XDG_RUNTIME_DIR") or str(Path.home() / ".local" / "share")
    path = Path(runtime) / "widgetry" / "workarea.json"
    try:
        info = path.stat()
        signature = (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns)
    except OSError:
        signature = None
    if signature == _WORK_AREA_CACHE["signature"]:
        return _WORK_AREA_CACHE["areas"]
    _WORK_AREA_CACHE["signature"] = signature
    areas = None
    if signature is not None:
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(data.get("monitors"), list):
                areas = data["monitors"]
        except (OSError, ValueError, AttributeError):
            areas = None
    _WORK_AREA_CACHE["areas"] = areas
    return areas


def next_open_position(
    widget: Widget,
    height: float,
    widgets: list[Widget],
    area: tuple[float, float, float, float],
    scale: float,
    height_of: Callable[[Widget], float],
    gap: float = 12,
) -> tuple[int, int]:
    """First free margin position, stacking away from the widget's corner.

    ``height`` and ``height_of`` are unscaled card heights; ``widgets`` is the
    current config. Existing cards are measured so the new one does not overlap.
    """
    ax, ay, aw, ah = area
    card_w = widget.width * scale
    card_h = height * scale
    rects = []
    for other in widgets:
        if other.id == widget.id or not other.enabled or other.monitor != widget.monitor:
            continue
        other_h = height_of(other) * scale
        if other_h <= 0:
            continue
        other_w = other.width * scale
        x, y = card_origin(other, other_w, other_h, area)
        rects.append((x, y, other_w, other_h))
    margin = 32
    max_x = max(margin, aw - card_w - margin)
    x_margin = margin
    while x_margin <= max_x:
        y_margin = margin
        for _ in range(100):
            if y_margin + card_h > ah - margin:
                break
            x = ax + aw - card_w - x_margin if widget.anchor.endswith("right") else ax + x_margin
            y = ay + ah - card_h - y_margin if widget.anchor.startswith("bottom") else ay + y_margin
            clash = next((rect for rect in rects
                          if x < rect[0] + rect[2] + gap and x + card_w + gap > rect[0]
                          and y < rect[1] + rect[3] + gap and y + card_h + gap > rect[1]), None)
            if clash is None:
                return int(round(x_margin)), int(round(y_margin))
            clash_margin = (ay + ah - (clash[1] + clash[3])
                            if widget.anchor.startswith("bottom") else clash[1] - ay)
            y_margin = clash_margin + clash[3] + gap
        x_margin += card_w + gap * 2
    return margin, margin


def stack_placements(
    placements: list[Placement],
    area_for: Callable[[int], tuple[float, float, float, float]],
    scale: float,
    gap: float = 12,
) -> dict[str, tuple[float, float, float, float]]:
    """Vertical flow groups: the first member leads, the rest follow."""
    groups: dict[str, list[Placement]] = {}
    for placement in placements:
        if placement.widget.stack:
            groups.setdefault(placement.widget.stack, []).append(placement)
    result: dict[str, tuple[float, float, float, float]] = {}
    for members in groups.values():
        leader = members[0]
        area = area_for(leader.widget.monitor)
        ax, ay, aw, ah = area
        anchor = leader.widget.anchor
        width = leader.width
        x_margin = leader.widget.x
        y_margin = leader.widget.y
        for member in members:
            height = member.height
            x = ax + aw - width - x_margin if anchor.endswith("right") else ax + x_margin
            y = ay + ah - height - y_margin if anchor.startswith("bottom") else ay + y_margin
            result[member.widget.id] = (x, y, width, height)
            y_margin += height + gap
    return result


class DesktopCanvas(Gtk.DrawingArea):
    def __init__(
        self,
        get_config: Callable[[], Config],
        on_select: Callable[[str], None],
        on_moved: Callable[[str, bool], None],
    ):
        super().__init__()
        self._get_config = get_config
        self._on_select = on_select
        self._on_moved = on_moved
        self.selected_id: str | None = None
        self.collector = StatsCollector()
        self._sample_lock = threading.Lock()
        self._tick_inflight = False
        self.history = History()
        self.snapshot: dict[str, Any] = self.collector.snapshot()
        self._placements: list[Placement] = []
        self._frame = (0.0, 0.0, 1.0)  # x offset, y offset, scale
        self._drag: dict[str, Any] | None = None
        self._guides: list[tuple[str, float]] = []
        self._wallpaper_uri: str | None = None
        self._wallpaper: GdkPixbuf.Pixbuf | None = None
        self._backdrop_key: tuple | None = None
        self._backdrop: backdrops.Backdrop | None = None
        self.weather = WeatherCache(self.queue_draw, GLib.idle_add)
        self.providers = Providers(self.queue_draw, GLib.idle_add)
        self._interface = _settings("org.gnome.desktop.interface")
        self._background = _settings("org.gnome.desktop.background")

        self.set_hexpand(True)
        self.set_content_height(340)
        self.set_draw_func(self._draw)
        self.set_focusable(True)
        self.update_property(
            [Gtk.AccessibleProperty.LABEL],
            ["Desktop preview. Drag widgets to move them."],
        )

        drag = Gtk.GestureDrag()
        drag.connect("drag-begin", self._on_drag_begin)
        drag.connect("drag-update", self._on_drag_update)
        drag.connect("drag-end", self._on_drag_end)
        self.add_controller(drag)
        motion = Gtk.EventControllerMotion()
        motion.connect("motion", self._on_motion)
        self.add_controller(motion)

    # -- data ------------------------------------------------------------
    def tick(self) -> None:
        """Sample system statistics now (synchronous; tests and CLI use)."""

        with self._sample_lock:
            try:
                snapshot = self.collector.snapshot()
            except (OSError, ValueError):
                snapshot = None
        if snapshot is not None:
            self.snapshot = snapshot
            self.history.record(snapshot)
        self.queue_draw()

    def tick_async(self) -> None:
        """Sample on a worker thread, coalescing while one is in flight.

        Reading /proc, /sys and thermal zones can stall for seconds on some
        machines; the editor's timer must never do that on the GTK thread.
        """

        if self._tick_inflight:
            return
        self._tick_inflight = True

        def worker() -> None:
            with self._sample_lock:
                try:
                    snapshot = self.collector.snapshot()
                except (OSError, ValueError):
                    snapshot = None
            GLib.idle_add(self._finish_tick, snapshot)

        threading.Thread(target=worker, name="widgetry-stats", daemon=True).start()

    def _finish_tick(self, snapshot: dict[str, Any] | None) -> bool:
        self._tick_inflight = False
        if snapshot is not None:
            self.snapshot = snapshot
            self.history.record(snapshot)
        self.queue_draw()
        return False  # one-shot when used with GLib.idle_add

    def set_selected(self, widget_id: str | None) -> None:
        self.selected_id = widget_id
        self.queue_draw()

    def _dark(self) -> bool:
        try:
            return Adw.StyleManager.get_default().get_dark()
        except Exception:  # noqa: BLE001
            return False

    def _high_contrast(self) -> bool:
        try:
            return Adw.StyleManager.get_default().get_high_contrast()
        except Exception:  # noqa: BLE001
            return False

    def _clock_format(self) -> str | None:
        if self._interface is None:
            return None
        try:
            return self._interface.get_string("clock-format")
        except Exception:  # noqa: BLE001
            return None

    def monitor_size(self, index: int) -> tuple[int, int]:
        display = self.get_display() or Gdk.Display.get_default()
        if display is not None:
            monitors = display.get_monitors()
            count = monitors.get_n_items()
            if count:
                monitor = monitors.get_item(min(index, count - 1))
                geometry = monitor.get_geometry()
                if geometry.width > 0 and geometry.height > 0:
                    return geometry.width, geometry.height
        return DEFAULT_MONITOR

    def current_monitor(self) -> int:
        config = self._get_config()
        for widget in config.widgets:
            if widget.id == self.selected_id:
                return widget.monitor
        return 0

    def work_area(self, index: int) -> tuple[float, float, float, float]:
        width, height = self.monitor_size(index)
        areas = published_work_areas()
        if areas is not None and 0 <= index < len(areas):
            area = areas[index].get("workArea", {})
            try:
                x, y = float(area["x"]), float(area["y"])
                w, h = float(area["width"]), float(area["height"])
            except (KeyError, TypeError, ValueError):
                pass
            else:
                if w > 0 and h > 0:
                    return (x, y, w, h)
        return (0.0, float(PANEL_HEIGHT), float(width), float(height - PANEL_HEIGHT))

    def placements(self) -> list[Placement]:
        config = self._get_config()
        monitor = self.current_monitor()
        area = self.work_area(monitor)
        scale = config.appearance.scale
        result = []
        for widget in config.widgets:
            if not widget.enabled or widget.monitor != monitor:
                continue
            model = self._model(widget)
            card_w = widget.width * scale
            # _draw applies the frame scale on top of the appearance scale.
            font = {**(_font_for(widget) or {}),
                    "output_scale": self._frame[2] * scale}
            card_h = measure(model, widget.width, font) * scale
            x, y = card_origin(widget, card_w, card_h, area)
            result.append(Placement(widget, x, y, card_w, card_h, model))
        stacks = stack_placements(result, self.work_area, scale)
        for placement in result:
            stacked = stacks.get(placement.widget.id)
            if stacked is not None:
                placement.x, placement.y, placement.width, placement.height = stacked
        return result

    def _model(self, widget: Widget) -> dict[str, Any]:
        return view_model(
            widget, self.snapshot, self.history, datetime.now(),
            clock_format=self._clock_format(),
            weather=self.weather.get(widget) if widget.type in ("weather", "wind") else None,
            data=self._data(widget),
        )

    def _data(self, widget: Widget) -> Any:
        kind = widget.type
        if kind == "netperf":
            return self.providers.netperf.get(widget)
        if kind == "now_playing":
            return self.providers.now_playing(widget)
        if kind == "calendar":
            return self.providers.calendar(widget)
        if kind == "processes":
            return self.collector.processes(**{key: widget.options[key] for key in ("sort", "count", "group")})
        if kind == "gpu":
            return self.providers.nvidia() or read_gpu()
        if kind == "devices":
            return self.providers.devices(widget)
        if kind == "updates":
            return self.providers.updates(widget)
        if kind == "command":
            return self.providers.command(widget)
        if kind == "next_meeting":
            return self.providers.calendar(widget)
        if kind in livecards.TYPES:
            return self.providers.online.data(widget)
        return None

    def _wallpaper_settings(self) -> tuple[str, str, str]:
        if self._background is None:
            return "", "zoom", "#000000"
        key = "picture-uri-dark" if self._dark() else "picture-uri"
        try:
            uri = self._background.get_string(key) or self._background.get_string("picture-uri")
            return (uri, self._background.get_string("picture-options"),
                    self._background.get_string("primary-color"))
        except Exception:  # noqa: BLE001
            return "", "zoom", "#000000"

    def backdrop(self, monitor_w: float, monitor_h: float) -> backdrops.Backdrop | None:
        uri, option, color = self._wallpaper_settings()
        slideshow_tick = int(time.time() // 60) if uri.endswith(".xml") else 0
        key = (uri, option, color, monitor_w, monitor_h, slideshow_tick)
        if key != self._backdrop_key:
            self._backdrop_key = key
            self._backdrop = backdrops.load(uri, option, color, monitor_w, monitor_h)
        return self._backdrop

    # -- drawing ---------------------------------------------------------
    def _load_wallpaper(self) -> GdkPixbuf.Pixbuf | None:
        if self._background is None:
            return None
        key = "picture-uri-dark" if self._dark() else "picture-uri"
        try:
            uri = self._background.get_string(key) or self._background.get_string("picture-uri")
        except Exception:  # noqa: BLE001
            return None
        if uri == self._wallpaper_uri:
            return self._wallpaper
        self._wallpaper_uri = uri
        self._wallpaper = None
        parsed = urlparse(uri)
        path = unquote(parsed.path) if parsed.scheme in ("file", "") else ""
        if path and not path.endswith(".xml"):
            try:
                self._wallpaper = GdkPixbuf.Pixbuf.new_from_file_at_scale(path, 1600, -1, True)
            except GLib.Error:
                self._wallpaper = None
        return self._wallpaper

    def _draw_grid(self, cr: cairo.Context, ox: float, oy: float,
                 width: float, height: float, scale: float) -> None:
        """A subtle monitor-space grid, shown only while placing a card."""
        step = GRID * scale
        if step < 6:
            return
        cr.save()
        cr.set_source_rgba(1, 1, 1, 0.14)
        cr.set_line_width(1)
        x = ox
        while x <= ox + width + 0.5:
            cr.move_to(x, oy)
            cr.line_to(x, oy + height)
            x += step
        y = oy
        while y <= oy + height + 0.5:
            cr.move_to(ox, y)
            cr.line_to(ox + width, y)
            y += step
        cr.stroke()
        cr.restore()

    def _draw_guides(self, cr: cairo.Context, ox: float, oy: float,
                     width: float, height: float, scale: float,
                     accent: tuple[float, float, float]) -> None:
        """Alignment lines while a card is snapped to another card."""

        cr.save()
        cr.set_source_rgba(*accent, 0.9)
        cr.set_line_width(1)
        for axis, at in self._guides:
            if axis == "x":
                px = ox + at * scale
                cr.move_to(px, oy)
                cr.line_to(px, oy + height)
            else:
                py = oy + at * scale
                cr.move_to(ox, py)
                cr.line_to(ox + width, py)
        cr.stroke()
        cr.restore()

    def _draw(self, _area: Gtk.DrawingArea, cr: cairo.Context, width: int, height: int) -> None:
        config = self._get_config()
        monitor = self.current_monitor()
        mon_w, mon_h = self.monitor_size(monitor)
        margin = 6
        scale = min((width - margin * 2) / mon_w, (height - margin * 2) / mon_h)
        offset_x = (width - mon_w * scale) / 2
        offset_y = (height - mon_h * scale) / 2
        self._frame = (offset_x, offset_y, scale)

        # Screen with rounded corners.
        cr.save()
        radius = 12
        w, h = mon_w * scale, mon_h * scale
        cr.new_sub_path()
        cr.arc(offset_x + w - radius, offset_y + radius, radius, -1.5708, 0)
        cr.arc(offset_x + w - radius, offset_y + h - radius, radius, 0, 1.5708)
        cr.arc(offset_x + radius, offset_y + h - radius, radius, 1.5708, 3.1416)
        cr.arc(offset_x + radius, offset_y + radius, radius, 3.1416, 4.7124)
        cr.close_path()
        cr.clip()
        wallpaper = self._load_wallpaper()
        if wallpaper is not None:
            cover = max(w / wallpaper.get_width(), h / wallpaper.get_height())
            cr.save()
            cr.translate(
                offset_x + (w - wallpaper.get_width() * cover) / 2,
                offset_y + (h - wallpaper.get_height() * cover) / 2,
            )
            cr.scale(cover, cover)
            Gdk.cairo_set_source_pixbuf(cr, wallpaper, 0, 0)
            cr.paint()
            cr.restore()
        else:
            gradient = cairo.LinearGradient(offset_x, offset_y, offset_x + w, offset_y + h)
            gradient.add_color_stop_rgb(0, 0.14, 0.20, 0.40)
            gradient.add_color_stop_rgb(1, 0.42, 0.24, 0.44)
            cr.set_source(gradient)
            cr.paint()

        # Panels/docks around the real work area (hidden or on another edge).
        area = self.work_area(monitor)
        left = max(0.0, area[0])
        top = max(0.0, area[1])
        right = max(0.0, mon_w - (area[0] + area[2]))
        bottom = max(0.0, mon_h - (area[1] + area[3]))
        cr.set_source_rgba(0, 0, 0, 0.92)
        for rx, ry, rw, rh in (
            (0, 0, mon_w, top),
            (0, mon_h - bottom, mon_w, bottom),
            (0, top, left, area[3]),
            (mon_w - right, top, right, area[3]),
        ):
            if rw > 0 and rh > 0:
                cr.rectangle(offset_x + rx * scale, offset_y + ry * scale,
                             rw * scale, rh * scale)
                cr.fill()

        if self._drag is not None:
            self._draw_grid(cr, offset_x, offset_y, w, h, scale)

        self._placements = self.placements()
        contrast = self._high_contrast()
        backdrop = self.backdrop(mon_w, mon_h) if config.appearance.blur and not contrast else None
        for placement in self._placements:
            colors = palette_for(placement.widget, config.appearance, self._dark())
            if contrast:
                colors = high_contrast(colors)
            cr.save()
            cr.translate(offset_x + placement.x * scale, offset_y + placement.y * scale)
            factor = scale * config.appearance.scale
            cr.scale(factor, factor)
            model = (placement.model if placement.model is not None
                     else self._model(placement.widget))
            draw_card(
                cr, model, placement.widget.width, colors,
                selected=placement.widget.id == self.selected_id,
                backdrop=backdrop.for_card(placement.x, placement.y, config.appearance.scale)
                if backdrop else None,
            )
            cr.restore()
        if self._drag is not None and self._guides:
            dragged = self._widget(self._drag["id"])
            accent = (palette_for(dragged, config.appearance, self._dark())["accent"]
                      if dragged is not None else (0.2, 0.5, 0.9))
            self._draw_guides(cr, offset_x, offset_y, w, h, scale, accent)
        cr.restore()

    # -- interaction -----------------------------------------------------
    def _to_monitor(self, x: float, y: float) -> tuple[float, float]:
        offset_x, offset_y, scale = self._frame
        return (x - offset_x) / scale, (y - offset_y) / scale

    def hit_test(self, x: float, y: float) -> Placement | None:
        mx, my = self._to_monitor(x, y)
        for placement in reversed(self._placements):
            if (placement.x <= mx <= placement.x + placement.width
                    and placement.y <= my <= placement.y + placement.height):
                return placement
        return None

    def _on_motion(self, _controller, x: float, y: float) -> None:
        if self._drag is not None:
            return
        self.set_cursor_from_name("grab" if self.hit_test(x, y) else None)

    def _on_drag_begin(self, _gesture, x: float, y: float) -> None:
        self.grab_focus()
        placement = self.hit_test(x, y)
        if placement is None:
            self._drag = None
            return
        self._drag = {
            "id": placement.widget.id,
            "x": placement.x,
            "y": placement.y,
            "w": placement.width,
            "h": placement.height,
            "moved": False,
        }
        self.set_cursor_from_name("grabbing")
        self._on_select(placement.widget.id)

    def move_by(self, widget: Widget, start_x: float, start_y: float, card_w: float,
                card_h: float, dx: float, dy: float) -> tuple[float, float]:
        """Move a card by a monitor-space delta, keeping it on screen."""

        area = self.work_area(widget.monitor)
        ax, ay, aw, ah = area
        # Snap first, then clamp, so a card dropped at an edge stays on screen.
        x = round((start_x + dx) / SNAP) * SNAP
        y = round((start_y + dy) / SNAP) * SNAP
        x = min(max(x, ax), ax + aw - card_w)
        y = min(max(y, ay), ay + ah - card_h)
        x, y, self._guides = gravity_snap(
            x, y, card_w, card_h, self._gravity_rects(widget), area)
        widget.x, widget.y = margins_for(widget.anchor, x, y, card_w, card_h, area)
        return x, y

    def _gravity_rects(self, widget: Widget) -> list[tuple[float, float, float, float]]:
        """Other cards' rendered rects on this monitor, for alignment gravity."""

        rects = []
        for placement in self._placements:
            other = placement.widget
            if other.id == widget.id or other.monitor != widget.monitor:
                continue
            if widget.stack and other.stack == widget.stack:
                continue  # the whole stack moves together
            rects.append((placement.x, placement.y, placement.width, placement.height))
        return rects

    def _on_drag_update(self, _gesture, dx: float, dy: float) -> None:
        if self._drag is None:
            return
        widget = self._widget(self._drag["id"])
        if widget is None:
            return
        scale = self._frame[2]
        if abs(dx) + abs(dy) > 2:
            self._drag["moved"] = True
        self.move_by(widget, self._drag["x"], self._drag["y"], self._drag["w"],
                     self._drag["h"], dx / scale, dy / scale)
        self.queue_draw()
        self._on_moved(widget.id, False)

    def _on_drag_end(self, _gesture, dx: float, dy: float) -> None:
        drag, self._drag = self._drag, None
        self.set_cursor_from_name(None)
        if drag is None or not drag["moved"]:
            self._guides = []
            return
        widget = self._widget(drag["id"])
        if widget is None:
            return
        scale = self._frame[2]
        x, y = self.move_by(widget, drag["x"], drag["y"], drag["w"], drag["h"],
                            dx / scale, dy / scale)
        self.reanchor(widget, x, y, drag["w"], drag["h"])
        self._guides = []
        self.queue_draw()
        self._on_moved(widget.id, True)

    def reanchor(self, widget: Widget, x: float, y: float, card_w: float, card_h: float) -> None:
        area = self.work_area(widget.monitor)
        widget.anchor = nearest_anchor(x, y, card_w, card_h, area)
        widget.x, widget.y = margins_for(widget.anchor, x, y, card_w, card_h, area)

    def _widget(self, widget_id: str) -> Widget | None:
        for widget in self._get_config().widgets:
            if widget.id == widget_id:
                return widget
        return None