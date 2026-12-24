"""Rain radar images for the Rain Radar widget (editor preview).

The newest RainViewer frame is drawn over NASA GIBS basemap tiles (city
lights or satellite) into one PNG in the cache folder, centred on the chosen
city; the card shows it like a photo. Basemap tiles never change, so they are kept on disk and fetched
once. ``gnome-extension/lib/radar.js`` does the same on the desktop.
"""

from __future__ import annotations

import hashlib
import os
from pathlib import Path
from typing import Any, Callable

from . import sources

RADAR_ALPHA = 210
BACKGROUND = 0x1E1E1EFF
MAX_TILE = 512 * 1024


def cache_dir() -> Path:
    base = os.environ.get("XDG_CACHE_HOME") or os.path.expanduser("~/.cache")
    return Path(base) / "widgetry"


def _pixbuf(data: bytes | None):
    if not data or len(data) > MAX_TILE:
        return None
    import gi

    gi.require_version("GdkPixbuf", "2.0")
    from gi.repository import GdkPixbuf, GLib

    loader = GdkPixbuf.PixbufLoader()
    try:
        loader.write(data)
        loader.close()
    except GLib.Error:
        return None
    return loader.get_pixbuf()


def _draw(canvas, tile_pixbuf, tile: dict[str, int], alpha: int) -> None:
    from gi.repository import GdkPixbuf

    width, height = canvas.get_width(), canvas.get_height()
    left, top = tile["left"], tile["top"]
    x0, y0 = max(0, left), max(0, top)
    x1 = min(width, left + tile_pixbuf.get_width())
    y1 = min(height, top + tile_pixbuf.get_height())
    if x1 <= x0 or y1 <= y0:
        return
    tile_pixbuf.composite(canvas, x0, y0, x1 - x0, y1 - y0, left, top, 1.0, 1.0,
                          GdkPixbuf.InterpType.NEAREST, alpha)


def basemap_tile(style: str, zoom: int, x: int, y: int, fetch: Callable[[str], bytes | None]) -> bytes | None:
    """A basemap tile from the disk cache, fetched (and cached) the first time."""

    path = cache_dir() / "tiles" / style / str(zoom) / str(x) / f"{y}.img"
    try:
        return path.read_bytes()
    except OSError:
        pass
    data = fetch(sources.basemap_url(style, zoom, x, y))
    if data and _pixbuf(data) is not None:
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            tmp = path.with_suffix(".tmp")
            tmp.write_bytes(data)
            tmp.replace(path)
        except OSError:
            pass
    return data


def compose(frame: dict[str, Any], latitude: float, longitude: float, area: str, style: str,
            fetch: Callable[[str], bytes | None]) -> str | None:
    """Path of the composed radar PNG for one frame, or None when no radar tile loaded."""

    import gi

    gi.require_version("GdkPixbuf", "2.0")
    from gi.repository import GdkPixbuf, GLib

    zoom = sources.RADAR_ZOOM.get(area, 7)
    place = f"{latitude:.4f},{longitude:.4f},{zoom},{style}"
    stem = hashlib.sha256(place.encode()).hexdigest()[:16]
    folder = cache_dir() / "radar"
    target = folder / f"{stem}-{frame['time']}.png"
    if target.exists():
        return str(target)
    tiles = sources.radar_tiles(latitude, longitude, zoom)
    canvas = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, True, 8, sources.RADAR_WIDTH, sources.RADAR_HEIGHT)
    canvas.fill(BACKGROUND)
    for tile in tiles:
        base = _pixbuf(basemap_tile(style, zoom, tile["x"], tile["y"], fetch))
        if base is not None:
            _draw(canvas, base, tile, 255)
    drawn = 0
    for tile in tiles:
        url = sources.radar_tile_url(frame["host"], frame["path"], zoom, tile["x"], tile["y"])
        rain = _pixbuf(fetch(url))
        if rain is not None:
            _draw(canvas, rain, tile, RADAR_ALPHA)
            drawn += 1
    if not drawn:
        return None
    try:
        folder.mkdir(parents=True, exist_ok=True)
        tmp = target.with_suffix(".tmp")
        canvas.savev(str(tmp), "png", [], [])
        tmp.replace(target)
    except (OSError, GLib.Error):
        return None
    for old in folder.glob(f"{stem}-*.png"):
        if old != target:
            try:
                old.unlink()
            except OSError:
                pass
    return str(target)
