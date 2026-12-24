from __future__ import annotations

from datetime import datetime

import cairo
import pytest

from widgetry import backdrop
from widgetry.render import frost


def solid_png(path, width, height, rgb):
    surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, width, height)
    context = cairo.Context(surface)
    context.set_source_rgb(*rgb)
    context.paint()
    surface.write_to_png(str(path))


@pytest.mark.parametrize("option, expected", [
    # A 960x405 image on a 1920x1080 monitor.
    ("zoom", (-320.0, 0.0, 1080 / 405)),   # cover: crop the sides
    ("scaled", (0.0, 135.0, 2.0)),         # contain: letterbox
    ("centered", (480.0, 337.5, 1.0)),     # unscaled
    ("stretched", (0.0, 0.0, 2.0)),
])
def test_wallpaper_placement_matches_gnome(option, expected):
    x, y, scale_x, _ = backdrop.placement(option, 960, 405, 1920, 1080)
    assert (x, y, scale_x) == pytest.approx(expected)


def test_frost_preserves_size_and_colour():
    surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, 20, 10)
    context = cairo.Context(surface)
    context.set_source_rgb(0.4, 0.6, 0.8)
    context.paint()
    blurred = frost(surface)
    assert (blurred.get_width(), blurred.get_height()) == (20, 10)
    data = bytes(blurred.get_data())
    blue, green, red = data[0], data[1], data[2]
    # Repeated 1/9 additions round down slightly; colour must stay close.
    assert abs(red - 102) <= 6 and abs(green - 153) <= 6 and abs(blue - 204) <= 6


def test_frost_softens_edges():
    surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, 20, 1)
    context = cairo.Context(surface)
    context.set_source_rgb(0, 0, 0)
    context.paint()
    context.set_source_rgb(1, 1, 1)
    context.rectangle(10, 0, 10, 1)
    context.fill()
    row = bytes(frost(surface).get_data())
    reds = [row[index * 4 + 2] for index in range(20)]
    assert 0 < reds[9] < reds[10] < 255  # a gradient instead of a hard edge


def test_load_file_backdrop_and_card_mapping(tmp_path):
    path = tmp_path / "wall.png"
    solid_png(path, 1600, 900, (0.2, 0.4, 0.6))
    result = backdrop.load(path.as_uri(), "zoom", "#000000", 1920, 1080)
    assert result is not None
    assert result.surface.get_width() == backdrop.SMALL_WIDTH
    assert result.scale == pytest.approx(1920 / backdrop.SMALL_WIDTH)
    surface, x, y, scale, scale_y = result.for_card(card_x=100, card_y=50, app_scale=2.0)
    assert surface is result.surface
    assert (x, y) == pytest.approx(((result.x - 100) / 2, (result.y - 50) / 2))
    assert scale == pytest.approx(result.scale / 2)
    assert scale_y == pytest.approx(result.scale_y / 2)


def test_slideshow_picks_the_current_frame(tmp_path):
    first = tmp_path / "first.png"
    second = tmp_path / "second.png"
    solid_png(first, 20, 10, (1, 0, 0))
    solid_png(second, 20, 10, (0, 0, 1))
    xml = tmp_path / "slideshow.xml"
    xml.write_text(f"""<background>
      <starttime><year>2020</year><month>1</month><day>1</day>
        <hour>0</hour><minute>0</minute><second>0</second></starttime>
      <static><duration>10</duration><file>{first}</file></static>
      <transition><duration>10</duration><from>{first}</from><to>{second}</to></transition>
    </background>""")
    start = datetime(2020, 1, 1).timestamp()
    assert backdrop.slideshow_image(str(xml), start + 5) == str(first)
    assert backdrop.slideshow_image(str(xml), start + 16) == str(second)
    assert backdrop.load(xml.as_uri(), "zoom", "#000", 1920, 1080) is not None


def test_slideshows_missing_files_and_solid_colours(tmp_path):
    assert backdrop.load("file:///does/not/exist.xml", "zoom", "#000", 1920, 1080) is None
    assert backdrop.load((tmp_path / "missing.jpg").as_uri(), "zoom", "#000", 1920, 1080) is None
    assert backdrop.load("https://example.com/wall.jpg", "zoom", "#000", 1920, 1080) is None
    solid = backdrop.load("", "none", "#1A1427", 1920, 1080)
    assert solid is not None and solid.surface.get_width() == 4
