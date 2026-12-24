"""Blurred wallpaper backdrops for frosted-glass cards.

GNOME Shell 51's own background blur cannot round its corners, so Widgetry
blurs the wallpaper itself.  Widgets live directly on the desktop, so the
wallpaper is exactly what is behind them.  A small copy is decoded, softened
with :func:`render.frost`, and drawn inside each card's rounded shape.

``gnome-extension/backdrop.js`` implements the same placement rules.
"""

from __future__ import annotations

import io
import time
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from datetime import datetime
from urllib.parse import unquote, urlparse

import cairo
import gi

gi.require_version("GdkPixbuf", "2.0")
from gi.repository import GdkPixbuf, GLib

from .render import frost

SMALL_WIDTH = 160  # decode size; the blur comes from upscaling plus box passes


@dataclass
class Backdrop:
    surface: cairo.ImageSurface
    x: float  # top-left of the image in monitor coordinates
    y: float
    scale: float  # monitor pixels per image pixel (horizontal)
    scale_y: float | None = None  # vertical, when stretched

    def for_card(self, card_x: float, card_y: float, app_scale: float):
        """Return the draw_card tuple: (surface, x, y, scale[, scale_y])."""

        result = (
            self.surface,
            (self.x - card_x) / app_scale,
            (self.y - card_y) / app_scale,
            self.scale / app_scale,
        )
        if self.scale_y is None:
            return result
        return (*result, self.scale_y / app_scale)


def _tag(element) -> str:
    return element.tag.rsplit("}", 1)[-1]


def _slideshow_start(root) -> float:
    start = next((child for child in root if _tag(child) == "starttime"), None)
    if start is None:
        return 0.0
    values = {}
    for child in start:
        try:
            values[_tag(child)] = int(child.text or 0)
        except ValueError:
            return 0.0
    try:
        return datetime(
            values.get("year", 2000), values.get("month", 1), values.get("day", 1),
            values.get("hour", 0), values.get("minute", 0), values.get("second", 0),
        ).timestamp()
    except ValueError:
        return 0.0


def slideshow_image(path: str, now: float | None = None) -> str | None:
    """The image a GNOME time-based wallpaper shows right now."""
    try:
        root = ET.parse(path).getroot()
    except (OSError, ET.ParseError):
        return None
    entries = []
    for child in root:
        kind = _tag(child)
        if kind not in ("static", "transition"):
            continue
        try:
            duration = float(child.findtext("duration", "0"))
        except ValueError:
            continue
        if duration <= 0:
            continue
        if kind == "static":
            image = child.findtext("file")
            if image:
                entries.append((kind, duration, image, image))
        else:
            start = child.findtext("from")
            end = child.findtext("to")
            if start and end:
                entries.append((kind, duration, start, end))
    if not entries:
        return None
    total = sum(entry[1] for entry in entries)
    elapsed = ((time.time() if now is None else now) - _slideshow_start(root)) % total
    for kind, duration, first, second in entries:
        if elapsed < duration:
            if kind == "static":
                return first
            return second if elapsed / duration >= 0.5 else first
        elapsed -= duration
    return entries[-1][2]


def wallpaper_path(uri: str) -> str | None:
    parsed = urlparse(uri or "")
    if parsed.scheme not in ("file", ""):
        return None
    path = unquote(parsed.path)
    if not path:
        return None
    if path.endswith(".xml"):
        return slideshow_image(path)
    return path


def placement(option: str, image_w: float, image_h: float,
              monitor_w: float, monitor_h: float) -> tuple[float, float, float, float]:
    """Where GNOME draws the wallpaper: (x, y, scale_x, scale_y)."""

    if option == "stretched":
        return 0.0, 0.0, monitor_w / image_w, monitor_h / image_h
    if option == "scaled":
        scale = min(monitor_w / image_w, monitor_h / image_h)
    elif option == "centered":
        scale = 1.0
    else:  # zoom (GNOME's default), spanned, wallpaper: cover the monitor
        scale = max(monitor_w / image_w, monitor_h / image_h)
    return (monitor_w - image_w * scale) / 2, (monitor_h - image_h * scale) / 2, scale, scale


def _solid(color: str, monitor_w: float, monitor_h: float) -> Backdrop:
    surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, 4, 4)
    context = cairo.Context(surface)
    try:
        value = color.lstrip("#")
        red, green, blue = (int(value[i:i + 2], 16) / 255 for i in (0, 2, 4))
    except (ValueError, IndexError):
        red, green, blue = 0.1, 0.1, 0.15
    context.set_source_rgb(red, green, blue)
    context.paint()
    return Backdrop(surface, 0, 0, max(monitor_w, monitor_h) / 4)


def load(uri: str, option: str, primary_color: str,
         monitor_w: float, monitor_h: float) -> Backdrop | None:
    if option == "none":
        return _solid(primary_color, monitor_w, monitor_h)
    path = wallpaper_path(uri)
    if path is None:
        return None
    try:
        pixbuf = GdkPixbuf.Pixbuf.new_from_file_at_scale(path, SMALL_WIDTH, -1, True)
        ok, data = pixbuf.save_to_bufferv("png", [], [])
    except GLib.Error:
        return None
    if not ok:
        return None
    small = frost(cairo.ImageSurface.create_from_png(io.BytesIO(data)))
    x, y, scale_x, scale_y = placement(
        option, small.get_width(), small.get_height(), monitor_w, monitor_h
    )
    return Backdrop(small, x, y, scale_x, scale_y)