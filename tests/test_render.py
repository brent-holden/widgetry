from __future__ import annotations

import shutil
import subprocess
from datetime import datetime
from pathlib import Path

import cairo
import pytest

from widgetry.canvas import (
    _WORK_AREA_CACHE,
    Placement,
    card_origin,
    gravity_snap,
    margins_for,
    nearest_anchor,
    next_open_position,
    published_work_areas,
    stack_placements,
)
from widgetry.cards import media_action_rects
from widgetry.model import THEMES, WIDGET_TYPES, Widget, default_config
from widgetry.render import (
    ACCENTS,
    CRITICAL,
    WARN,
    History,
    _zoom_for,
    draw_card,
    high_contrast,
    level_color,
    measure,
    palette,
    palette_for,
    view_model,
    wind_model,
)
from widgetry.stats import format_rate

PROJECT = Path(__file__).resolve().parents[1]

SNAPSHOT = {
    "cpu": {"percent": 34.0, "cores": 16, "load": (1.5, 1.2, 1.0)},
    "memory": {"total": 64e9, "available": 40e9, "used": 24e9, "percent": 37.5},
    "disk": {"path": "/", "total": 1e12, "used": 2.5e11, "free": 7.5e11, "percent": 25.0},
    "network": {"received": 1, "transmitted": 1,
                "received_per_second": 2.4e6, "transmitted_per_second": 1.8e5},
    "battery": {"name": "BAT0", "percent": 82, "status": "Discharging",
                "charging": False, "full": False},
    "temperature": {"sensor": "x86_pkg_temp", "celsius": 58.0, "all": {}},
    "uptime": 376_000.0,
    "system": {"hostname": "fedora", "os": "Fedora Linux 45", "kernel": "7.3.9"},
}


def history() -> History:
    result = History()
    for index in range(70):
        result.record({**SNAPSHOT, "cpu": {**SNAPSHOT["cpu"], "percent": index % 100}})
    return result


def test_network_view_model_uses_explicit_selection_and_history():
    widget = Widget.create("network")
    model = view_model(
        widget, SNAPSHOT, history(),
        network={"received_per_second": 5, "transmitted_per_second": 7},
        network_history={"down": [1, 2], "up": [3, 4]},
    )
    assert model["value"] == format_rate(5)
    assert model["primary"] == format_rate(7)
    assert model["history"] == [1, 2]
    assert model["history_up"] == [3, 4]

    # No override: the aggregate snapshot and ordinary history stay in use.
    aggregate = view_model(widget, SNAPSHOT, history())
    assert aggregate["value"] == format_rate(SNAPSHOT["network"]["received_per_second"])
    assert aggregate["history"] == history().get("net_down")


def test_network_history_shapes_match_the_js_renderer():
    widget = Widget.create("network")
    hist = history()
    from_history = view_model(widget, SNAPSHOT, hist, network_history=hist)
    assert from_history["history"] == hist.get("net_down")
    assert from_history["history_up"] == hist.get("net_up")

    null_aliases = view_model(
        widget, SNAPSHOT, hist,
        network_history={"down": None, "net_down": [1], "up": None, "net_up": [2]},
    )
    assert null_aliases["history"] == [1]
    assert null_aliases["history_up"] == [2]

    for extra in (
        {"down": [1], "up": [2]},
        {"net_down": [1], "net_up": [2]},
        {"received": [1], "transmitted": [2]},
        ([1], [2]),
    ):
        model = view_model(widget, SNAPSHOT, hist, network_history=extra)
        assert model["history"] == [1]
        assert model["history_up"] == [2]
    for extra in ({}, [1, 2], "invalid"):
        model = view_model(widget, SNAPSHOT, hist, network_history=extra)
        assert model["history"] == []
        assert model["history_up"] == []


@pytest.mark.parametrize("kind", list(WIDGET_TYPES))
@pytest.mark.parametrize("theme", list(THEMES))
def test_every_widget_draws_in_every_theme(kind, theme):
    widget = Widget.create(kind)
    model = view_model(widget, SNAPSHOT, history(), datetime(2026, 12, 23, 9, 41))
    surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, 320, 320)
    cr = cairo.Context(surface)
    height = draw_card(cr, model, widget.width, palette(theme, "blue", 0.9, dark_system=True))
    assert height == measure(model, widget.width)
    assert 90 <= height <= 300
    # Something visible was drawn.
    assert any(surface.get_data())


@pytest.mark.parametrize("kind", ["cpu", "memory", "disk", "battery", "temperature", "gpu"])
@pytest.mark.parametrize("theme", list(THEMES))
def test_gauge_ring_has_no_stray_line_from_the_title(kind, theme):
    """arc() must start a new sub-path, not stroke from the title's last point."""

    model = {"layout": "gauge", "kind": kind, "title": kind.title(), "value": "34%",
             "primary": "primary", "secondary": "secondary", "fraction": 0.34,
             "history": []}
    surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, 250, 170)
    draw_card(cairo.Context(surface), model, 250,
              palette(theme, "blue", 0.9, dark_system=True))
    data = bytes(surface.get_data())
    stride = surface.get_stride()

    def pixel(x, y):
        offset = y * stride + x * 4
        return tuple(data[offset:offset + 4])

    # The unfixed renderer stroked a 7px track-coloured line from the title's
    # current point (~31,17.5) to the ring's arc start (~82,74). These points
    # sit on that line; (120, y) is the same background gradient with no ink.
    for x, y in ((44, 33), (45, 33), (46, 33), (60, 50)):
        assert pixel(x, y) == pixel(120, y), (kind, theme, (x, y), pixel(x, y), pixel(120, y))


WEATHER = {
    "temperature": -3.4, "apparent": -7.0, "humidity": 80, "wind": 12.0,
    "code": 2, "is_day": True, "units": "celsius",
    "daily": [
        {"date": "2026-12-23", "code": 2, "max": 9.2, "min": 2.1},
        {"date": "2026-12-24", "code": 61, "max": 8.0, "min": 3.4},
        {"date": "2026-12-25", "code": 71, "max": 1.0, "min": -3.2},
        {"date": "2026-12-26", "code": 0, "max": 4.6, "min": -1.0},
    ],
}


def weather_widget(**options):
    base = {"location": "Berlin", "latitude": 52.52, "longitude": 13.41,
            "units": "celsius", "show_forecast": True}
    base.update(options)
    return Widget.create("weather", options=base)


def test_weather_model_with_forecast():
    now = datetime(2026, 12, 23, 9, 0)
    data = {**WEATHER, "fetched_at": now.timestamp() - 60}
    model = view_model(weather_widget(), SNAPSHOT, now=now, weather=data)
    assert model["layout"] == "weather"
    assert model["value"] == "−3°"  # true minus sign
    assert model["primary"] == "Partly cloudy"
    assert model["secondary"] == "Berlin · H 9°  L 2°"
    assert [day["day"] for day in model["forecast"]] == ["Thu", "Fri", "Sat"]
    assert model["forecast"][1] == {"day": "Fri", "icon": "snow", "high": "1°", "low": "−3°"}


def test_weather_model_states():
    now = datetime(2026, 12, 23, 9, 0)
    assert view_model(Widget.create("weather"), SNAPSHOT)["value"] == "Pick a city"
    assert "waiting" in view_model(weather_widget(), SNAPSHOT, weather=None)["primary"]
    old = {**WEATHER, "fetched_at": now.timestamp() - 3 * 3600}
    assert view_model(weather_widget(), SNAPSHOT, now=now, weather=old)["secondary"] == "Berlin · updated 3 h ago"
    stale = {**WEATHER, "fetched_at": now.timestamp() - 60, "stale": True}
    assert "updated" in view_model(weather_widget(), SNAPSHOT, now=now, weather=stale)["secondary"]
    no_forecast = view_model(weather_widget(show_forecast=False), SNAPSHOT, now=now,
                             weather={**WEATHER, "fetched_at": now.timestamp()})
    assert no_forecast["forecast"] == []


@pytest.mark.parametrize("code", [0, 2, 3, 45, 53, 63, 73, 95])
@pytest.mark.parametrize("is_day", [True, False])
def test_every_weather_icon_draws(code, is_day):
    now = datetime(2026, 12, 23, 9, 0)
    data = {**WEATHER, "code": code, "is_day": is_day, "fetched_at": now.timestamp()}
    model = view_model(weather_widget(), SNAPSHOT, now=now, weather=data)
    surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, 300, 260)
    height = draw_card(cairo.Context(surface), model, 260, palette("dark", "blue", 0.9))
    assert height == measure(model, 260) == 210


def test_frosted_card_uses_the_backdrop():
    from widgetry.render import frost

    red = cairo.ImageSurface(cairo.FORMAT_ARGB32, 8, 8)
    context = cairo.Context(red)
    context.set_source_rgb(1, 0, 0)
    context.paint()
    model = view_model(Widget.create("uptime"), SNAPSHOT)
    plain = cairo.ImageSurface(cairo.FORMAT_ARGB32, 300, 160)
    frosted = cairo.ImageSurface(cairo.FORMAT_ARGB32, 300, 160)
    colors = palette("dark", "blue", 0.9)
    draw_card(cairo.Context(plain), model, 260, colors)
    draw_card(cairo.Context(frosted), model, 260, colors, backdrop=(frost(red), -10, -10, 40))
    # Sample the card interior, away from text: frosted shows red through.
    def pixel(surface):
        offset = 98 * surface.get_stride() + 240 * 4  # inside the card, below text
        data = bytes(surface.get_data())
        return data[offset + 2], data[offset + 1]
    plain_red, _ = pixel(plain)
    frosted_red, frosted_green = pixel(frosted)
    assert frosted_red > plain_red + 40 and frosted_red > frosted_green


def test_history_is_bounded():
    assert len(history().get("cpu")) == 60


def test_clock_follows_gnome_clock_format_when_automatic():
    widget = Widget.create("clock")
    moment = datetime(2026, 12, 23, 21, 5)
    assert view_model(widget, SNAPSHOT, now=moment, clock_format="24h")["value"] == "21:05"
    twelve = view_model(widget, SNAPSHOT, now=moment, clock_format="12h")
    assert (twelve["value"], twelve["suffix"]) == ("9:05", "PM")
    widget.options["time_format"] = "24-hour"
    assert view_model(widget, SNAPSHOT, now=moment, clock_format="12h")["value"] == "21:05"


def test_missing_hardware_degrades_gracefully():
    snapshot = {**SNAPSHOT, "battery": None, "temperature": None}
    assert view_model(Widget.create("battery"), snapshot)["value"] == "AC power"
    assert view_model(Widget.create("temperature"), snapshot)["value"] == "No sensor"


def test_level_colors_warn_and_battery_is_inverted():
    accent = ACCENTS["blue"]
    assert level_color("cpu", 0.50, accent) == accent
    assert level_color("cpu", 0.80, accent) == WARN
    assert level_color("cpu", 0.95, accent) == CRITICAL
    assert level_color("battery", 0.95, accent) == accent
    assert level_color("battery", 0.15, accent) == WARN
    assert level_color("battery", 0.05, accent) == CRITICAL


def test_transparent_theme_has_no_card_background():
    colors = palette("transparent", "blue", 0.9)
    assert colors["bg"] is None and colors["text_shadow"] is True


def test_cards_have_no_outline_by_default():
    for theme in ("light", "dark"):
        assert palette(theme, "blue", 0.9)["border"][3] == 0
    assert palette("auto", "blue", 0.9, dark_system=True)["border"][3] == 0
    assert palette("auto", "blue", 0.9, dark_system=False)["border"][3] == 0
    assert palette("transparent", "blue", 0.9)["border"] is None
    # High contrast deliberately keeps a clearly visible outline.
    assert high_contrast(palette("dark", "blue", 0.9))["border"][3] == 0.9
    assert high_contrast(palette("light", "blue", 0.9))["border"][3] == 0.9
    assert palette("auto", "blue", 0.9, dark_system=True)["name"] == "dark"
    assert palette("auto", "blue", 0.9, dark_system=False)["name"] == "light"


@pytest.mark.parametrize("anchor", ["top-left", "top-right", "bottom-left", "bottom-right"])
def test_placement_round_trips_for_every_corner(anchor):
    area = (0.0, 32.0, 1920.0, 1048.0)
    widget = Widget.create("cpu", anchor=anchor, x=40, y=60)
    x, y = card_origin(widget, 250, 150, area)
    assert margins_for(anchor, x, y, 250, 150, area) == (40, 60)


def test_nearest_anchor_uses_card_centre():
    area = (0.0, 32.0, 1920.0, 1048.0)
    assert nearest_anchor(10, 40, 250, 150, area) == "top-left"
    assert nearest_anchor(1600, 40, 250, 150, area) == "top-right"
    assert nearest_anchor(10, 900, 250, 150, area) == "bottom-left"
    assert nearest_anchor(1600, 900, 250, 150, area) == "bottom-right"


def test_gravity_snaps_edges_and_centres():
    area = (0.0, 32.0, 1920.0, 1048.0)
    # Equal widths: left, centre and right edges all line up.
    x, y, guides = gravity_snap(105, 400, 250, 150, [(100, 200, 250, 150)], area)
    assert (x, y) == (100, 400)
    assert ("x", 100) in guides and all(axis == "x" for axis, _ in guides)
    # Different widths: centres line up.
    x, y, guides = gravity_snap(140, 400, 100, 150, [(100, 200, 200, 150)], area)
    assert (x, y) == (150, 400)
    assert ("x", 200) in guides
    # Horizontal alignment (shared y).
    x, y, guides = gravity_snap(500, 106, 250, 100, [(100, 100, 250, 100)], area)
    assert (x, y) == (500, 100)
    assert ("y", 100) in guides


def test_gravity_respects_thresholds_and_screen_edges():
    area = (0.0, 32.0, 1920.0, 1048.0)
    # 13 px away is outside the vertical-gravity threshold.
    assert gravity_snap(113, 400, 250, 150, [(100, 200, 250, 150)], area)[:2] == (113, 400)
    # 9 px away is outside the horizontal-gravity threshold.
    assert gravity_snap(500, 109, 250, 100, [(100, 100, 250, 100)], area)[1] == 109
    # The only nearby alignment would push the card off the work area.
    x, y, guides = gravity_snap(195, 400, 300, 150, [(105, 200, 100, 150)],
                                (0.0, 32.0, 500.0, 1048.0))
    assert (x, y) == (195, 400) and guides == []
    # Nothing to align with.
    assert gravity_snap(10, 20, 250, 150, [], area) == (10, 20, [])


def test_gravity_aligns_both_axes_independently():
    area = (0.0, 32.0, 1920.0, 1048.0)
    others = [(100, 500, 250, 100), (700, 300, 250, 100)]
    x, y, guides = gravity_snap(104, 304, 250, 100, others, area)
    assert (x, y) == (100, 300)
    assert ("x", 100) in guides and ("y", 300) in guides


def test_published_work_areas_follow_the_extension(tmp_path, monkeypatch):
    monkeypatch.setenv("XDG_RUNTIME_DIR", str(tmp_path))
    runtime = tmp_path / "widgetry"
    runtime.mkdir()
    (runtime / "workarea.json").write_text(
        '{"monitors": [{"workArea": {"x": 0, "y": 0, "width": 1280, "height": 800}}]}'
    )
    _WORK_AREA_CACHE["signature"] = None
    _WORK_AREA_CACHE["areas"] = None
    areas = published_work_areas()
    assert areas is not None
    assert areas[0]["workArea"]["height"] == 800


def test_stack_placements_flow_from_the_leader():
    area = (0.0, 32.0, 1920.0, 1048.0)
    leader = Widget.create("clock", anchor="top-left", x=32, y=32)
    leader.stack = "s"
    second = Widget.create("cpu", anchor="bottom-right", x=0, y=0)
    second.stack = "s"
    placements = [
        Placement(leader, 0, 0, 250, 100),
        Placement(second, 0, 0, 250, 80),
    ]
    result = stack_placements(placements, lambda _monitor: area, 1.0)
    assert result[leader.id] == (32, 64, 250, 100)
    assert result[second.id] == (32, 176, 250, 80)


def test_next_open_position_stacks_vertically_without_overlap():
    area = (0.0, 32.0, 1920.0, 1048.0)
    first = Widget.create("clock", anchor="top-left", x=32, y=32)
    second = Widget.create("cpu", anchor="top-left")
    heights = {first.id: 100.0, second.id: 80.0}
    position = next_open_position(
        second, heights[second.id], [first, second], area, 1.0,
        lambda widget: heights[widget.id],
    )
    assert position == (32, 144)
    second.y = position[1]
    third = Widget.create("memory", anchor="top-left")
    heights[third.id] = 60.0
    assert next_open_position(
        third, heights[third.id], [first, second, third], area, 1.0,
        lambda widget: heights[widget.id],
    ) == (32, 236)


def test_media_action_rects_fit_the_card():
    rects = media_action_rects(250)
    assert [rect["id"] for rect in rects] == ["previous", "playpause", "next"]
    for rect in rects:
        assert rect["width"] == 22 and rect["height"] == 22
        assert 0 <= rect["x"] <= 250 - rect["width"]
        assert 0 <= rect["y"] <= 160 - rect["height"]


def test_wind_model_shows_current_and_hourly():
    widget = Widget.create("wind", options={
        "location": "Oslo", "latitude": 59.91, "longitude": 10.75,
        "units": "celsius", "show_hourly": True, "hours": 3,
    })
    weather = {
        "units": "celsius",
        "wind": 12.4,
        "wind_direction": 315,
        "wind_gusts": 20,
        "wind_hourly": [
            {"time": "2026-12-24T12:00", "speed": 12, "direction": 315},
            {"time": "2026-12-24T13:00", "speed": 14, "direction": 320},
            {"time": "2026-12-24T14:00", "speed": 16, "direction": 330},
            {"time": "2026-12-24T15:00", "speed": 18, "direction": 340},
        ],
    }
    model = wind_model(widget, weather, datetime(2026, 12, 24, 12, 30))
    assert model["headline"] == "12 km/h"
    assert model["headline_detail"] == "From NW (315°) · Gusts 20 km/h"
    assert model["compass"] == 315
    assert model["link"] == "https://www.windy.com/?59.910,10.750,8"
    assert [row["label"] for row in model["rows"]] == ["Peak, next 24 h", "12 PM", "1 PM", "2 PM"]
    assert (model["rows"][0]["value"], model["rows"][0]["detail"]) == ("18 km/h", "3 PM · from NNW")
    assert (model["rows"][1]["detail"], model["rows"][1]["arrow"]) == ("NW", 315)


def test_widget_palette_overrides_global_appearance():
    appearance = default_config().appearance
    inherited = Widget.create("clock")
    assert palette_for(inherited, appearance) == {
        **palette(appearance.theme, appearance.accent, appearance.opacity),
        "font": None,
    }
    custom = Widget.create("clock", accent="yellow", opacity=0.5)
    assert palette_for(custom, appearance) == {
        **palette("auto", "yellow", 0.5),
        "font": None,
    }


def test_widget_font_reaches_the_palette_and_measure():
    appearance = default_config().appearance
    widget = Widget.create(
        "note", font_family="Cantarell", font_scale=1.5,
        options={"text": "A note that wraps over a few lines at the larger size."},
    )
    colors = palette_for(widget, appearance)
    assert colors["font"] == {"family": "Cantarell", "scale": 1.5}
    model = view_model(widget, SNAPSHOT, history(), datetime(2026, 12, 23, 9, 41))
    scaled = measure(model, widget.width, colors["font"])
    assert scaled > measure(model, widget.width)
    surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, 320, 400)
    cr = cairo.Context(surface)
    assert draw_card(cr, model, widget.width, colors) == scaled


def test_fixed_layout_zooms_as_a_whole_card():
    widget = Widget.create("clock", font_scale=1.5)
    model = view_model(widget, SNAPSHOT, history(), datetime(2026, 12, 23, 9, 41))
    colors = palette_for(widget, default_config().appearance)
    assert measure(model, widget.width) == 128
    assert measure(model, widget.width, colors["font"]) == 192
    surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, 320, 400)
    cr = cairo.Context(surface)
    # The physical width stays 250; only the height grows.
    assert draw_card(cr, model, widget.width, colors) == 192


def test_zoom_is_capped_to_the_minimum_logical_width():
    assert _zoom_for(250, 2.0) == 250 / 140
    assert _zoom_for(140, 2.0) == 1.0
    assert _zoom_for(250, 0.5) == 0.5
    assert 250 / _zoom_for(250, 2.0) == 140

    widget = Widget.create("clock", font_scale=2.0)
    model = view_model(widget, SNAPSHOT, history(), datetime(2026, 12, 23, 9, 41))
    colors = palette_for(widget, default_config().appearance)
    capped = measure(model, 250, colors["font"])
    assert capped == measure(model, 250, {"font_family": None, "scale": 250 / 140})
    surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, 320, 400)
    cr = cairo.Context(surface)
    assert draw_card(cr, model, widget.width, colors) == capped

    # A card already at the 140px minimum does not zoom at all.
    small = Widget.create("clock", width=140, font_scale=2.0)
    small_model = view_model(small, SNAPSHOT, history(), datetime(2026, 12, 23, 9, 41))
    small_colors = palette_for(small, default_config().appearance)
    assert measure(small_model, 140, small_colors["font"]) == measure(small_model, 140)
    small_surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, 200, 400)
    small_cr = cairo.Context(small_surface)
    assert draw_card(small_cr, small_model, 140, small_colors) == measure(small_model, 140)


def test_zoomed_text_measure_matches_draw():
    widget = Widget.create(
        "note",
        font_scale=2.0,
        options={
            "text": "Linux memory marked as cache or buffers can usually be "
                    "reclaimed for applications.",
            "align": "left",
        },
    )
    model = view_model(widget, SNAPSHOT, history(), datetime(2026, 12, 23, 9, 41))
    colors = palette_for(widget, default_config().appearance)
    surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, 800, 2000)
    cr = cairo.Context(surface)
    assert draw_card(cr, model, widget.width, colors) == measure(
        model, widget.width, colors["font"]
    )


def test_zoomed_text_measure_matches_draw_with_output_scale():
    for output_scale, zoom in ((1.5, 1.5), (2.0, 0.5), (0.75, 1.25)):
        widget = Widget.create(
            "note",
            font_scale=zoom,
            options={
                "text": "Linux memory marked as cache or buffers can usually be "
                        "reclaimed for applications.",
                "align": "left",
            },
        )
        model = view_model(widget, SNAPSHOT, history(), datetime(2026, 12, 23, 9, 41))
        colors = palette_for(widget, default_config().appearance)
        font = {**colors["font"], "output_scale": output_scale}
        surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, 800, 2000)
        cr = cairo.Context(surface)
        cr.scale(output_scale, output_scale)
        assert draw_card(cr, model, widget.width, colors) == measure(
            model, widget.width, font
        ), (output_scale, zoom)


def test_measure_matches_draw_for_fixed_and_text_layouts_at_multiple_sizes():
    surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, 800, 2400)
    cr = cairo.Context(surface)
    cases = [
        ("clock", {}),
        ("note", {
            "text": "Linux memory marked as cache or buffers can usually be "
                    "reclaimed for applications.",
            "align": "left",
        }),
    ]
    for kind, options in cases:
        for family in (None, "Cantarell"):
            for width in (140, 180, 250, 340):
                for scale in (0.5, 0.75, 1.0, 1.25, 1.5, 2.0):
                    widget = Widget.create(
                        kind, width=width, font_family=family, font_scale=scale,
                        options=options,
                    )
                    model = view_model(
                        widget, SNAPSHOT, history(), datetime(2026, 12, 23, 9, 41)
                    )
                    colors = palette_for(widget, default_config().appearance)
                    measured = measure(model, width, colors["font"])
                    assert measured > 0, (kind, family, width, scale, measured)
                    assert draw_card(cr, model, width, colors) == measured, (
                        kind, family, width, scale,
                    )


def test_font_scope_does_not_leak_between_cards():
    import widgetry.render as render

    text = "A plain note that wraps consistently across measurements."
    plain = view_model(
        Widget.create("note", options={"text": text, "align": "left"}),
        SNAPSHOT, history(), datetime(2026, 12, 23, 9, 41),
    )
    styled_widget = Widget.create(
        "note", font_family="Cantarell", font_scale=1.5,
        options={"text": "A styled note with a different family and scale.", "align": "left"},
    )
    styled = view_model(
        styled_widget, SNAPSHOT, history(), datetime(2026, 12, 23, 9, 41)
    )
    baseline = measure(plain, 250)
    styled_height = measure(styled, 250, {"family": "Cantarell", "scale": 1.5})
    assert measure(plain, 250) == baseline

    surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, 800, 2400)
    cr = cairo.Context(surface)
    colors = palette_for(styled_widget, default_config().appearance)
    assert draw_card(cr, styled, 250, colors) == styled_height
    assert measure(plain, 250) == baseline

    plain_colors = palette_for(Widget.create("note"), default_config().appearance)
    assert draw_card(cr, plain, 250, plain_colors) == baseline
    assert measure(plain, 250) == baseline
    assert render._ACTIVE_FONT is None


def test_font_scope_nests_and_restores_after_exceptions():
    import widgetry.render as render

    surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, 1, 1)
    cr = cairo.Context(surface)
    baseline = render._layout(cr, "Hello", 20).get_font_description().get_family()

    def outer_scope():
        outer = render._layout(cr, "Hello", 20).get_font_description()
        assert outer.get_family() == "Cantarell"

        def inner_scope():
            inner = render._layout(cr, "Hello", 20).get_font_description()
            assert inner.get_family() == baseline

        render._with_font(None, inner_scope)
        restored = render._layout(cr, "Hello", 20).get_font_description()
        assert restored.get_family() == "Cantarell"

    render._with_font({"family": "Cantarell", "scale": 1.5}, outer_scope)
    assert render._ACTIVE_FONT is None
    assert render._layout(cr, "Hello", 20).get_font_description().get_family() == baseline

    def boom():
        raise RuntimeError("boom")

    with pytest.raises(RuntimeError, match="boom"):
        render._with_font({"family": "Cantarell", "scale": 1.5}, boom)
    assert render._ACTIVE_FONT is None
    assert render._layout(cr, "Hello", 20).get_font_description().get_family() == baseline


def test_javascript_weather_helpers_match_python():
    from widgetry.weather import cache_key, forecast_url, resolve_units

    gjs = shutil.which("gjs")
    if gjs is None:
        pytest.skip("gjs is not installed")
    script = (
        "import {cacheKey, forecastUrl, condition} from './gnome-extension/lib/weather.js';"
        "print(cacheKey(52.52, -13.405, 'celsius'));"
        "print(forecastUrl(52.52, -13.405, 'fahrenheit'));"
        "print(condition(96).join('|'));"
    )
    module = PROJECT / "tests" / ".weather_parity.js"
    module.write_text(script.replace("./gnome-extension", "../gnome-extension"))
    try:
        result = subprocess.run([gjs, "-m", str(module)], cwd=PROJECT,
                                capture_output=True, text=True, timeout=30, check=False)
    finally:
        module.unlink()
    assert result.returncode == 0, result.stderr
    key, url, described = result.stdout.splitlines()
    assert key == cache_key(52.52, -13.405, "celsius")
    assert url == forecast_url(52.52, -13.405, "fahrenheit")
    assert described == "Thunderstorm, hail|thunder"


def test_javascript_palette_has_no_outline_by_default():
    gjs = shutil.which("gjs")
    if gjs is None:
        pytest.skip("gjs is not installed")
    script = (
        "import {palette} from './gnome-extension/lib/render.js';"
        "print(['light', 'dark', 'auto'].map(theme =>"
        " palette(theme, 'blue', 0.9, true).border[3]).join(','));"
        "print(palette('transparent', 'blue', 0.9).border === null);"
    )
    module = PROJECT / "tests" / ".palette_parity.js"
    module.write_text(script.replace("./gnome-extension", "../gnome-extension"))
    try:
        result = subprocess.run([gjs, "-m", str(module)], cwd=PROJECT,
                                capture_output=True, text=True, timeout=30, check=False)
    finally:
        module.unlink()
    assert result.returncode == 0, result.stderr
    assert result.stdout.splitlines() == ["0,0,0", "true"]


def test_shell_renderer_matches_when_gjs_is_available(tmp_path):
    gjs = shutil.which("gjs")
    if gjs is None:
        pytest.skip("gjs is not installed")
    output = tmp_path / "render.png"
    result = subprocess.run(
        [gjs, "-m", "tests/render_smoke.js", str(output)],
        cwd=PROJECT, capture_output=True, text=True, timeout=30, check=False,
    )
    assert result.returncode == 0, result.stderr
    assert "RENDER_SMOKE_OK 12 widgets" in result.stdout
    assert output.stat().st_size > 10_000

def test_high_contrast_palette_matches_the_extension():
    from widgetry.render import high_contrast, palette

    dark = high_contrast(palette("dark", "blue", 0.4))
    assert (dark["bg"], dark["fg"], dark["tint"], dark["high_contrast"]) == ((0, 0, 0, 1), (1, 1, 1, 1), None, True)
    light = high_contrast(palette("light", "yellow", 0.4))
    assert (light["bg"], light["fg"]) == ((1, 1, 1, 1), (0, 0, 0, 1))
    assert light["accent"] == palette("light", "yellow", 0.4)["accent"]
    assert high_contrast(palette("transparent", "blue", 1))["bg"] == (0, 0, 0, 1)
