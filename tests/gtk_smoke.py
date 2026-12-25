"""Exercise the real GTK/libadwaita editor under the private Xvfb display."""

from __future__ import annotations

import atexit
import os
import shutil
import sys
import tempfile
import time
from pathlib import Path

if not os.environ.get("DISPLAY"):
    print("GTK smoke requires DISPLAY (run via tests/headless.sh)", file=sys.stderr)
    raise SystemExit(2)

PROJECT = Path(__file__).resolve().parents[1]
WORK = Path(tempfile.mkdtemp(prefix="widgetry-gtk-smoke-"))
atexit.register(shutil.rmtree, WORK, ignore_errors=True)
for name in ("home", "cache", "config", "data", "state", "runtime"):
    (WORK / name).mkdir()
(WORK / "runtime").chmod(0o700)
config_path = WORK / "config" / "widgetry" / "config.json"
os.environ.update(
    {
        "HOME": str(WORK / "home"),
        "XDG_CACHE_HOME": str(WORK / "cache"),
        "XDG_CONFIG_HOME": str(WORK / "config"),
        "XDG_DATA_HOME": str(WORK / "data"),
        "XDG_STATE_HOME": str(WORK / "state"),
        "XDG_RUNTIME_DIR": str(WORK / "runtime"),
        "WIDGETRY_CONFIG": str(config_path),
        "WIDGETRY_WEATHER_OFFLINE": "1",
        "WIDGETRY_NO_HOST_ACCESS": "1",
        "GSETTINGS_BACKEND": "memory",
        "GTK_A11Y": "none",
        "NO_AT_BRIDGE": "1",
    }
)
sys.path.insert(0, str(PROJECT))

import gi

gi.require_version("Gtk", "4.0")
gi.require_version("Adw", "1")

from gi.repository import GLib

from widgetry.application import WidgetryApplication
from widgetry.model import WIDGET_TYPES, Config, ConfigStore, Widget, config_lock, preset_config, save_config
from widgetry.window import WidgetryWindow


def pump(seconds: float = 0.0) -> None:
    deadline = time.monotonic() + seconds
    while True:
        context = GLib.MainContext.default()
        while context.pending():
            context.iteration(False)
        if time.monotonic() >= deadline:
            return
        time.sleep(0.01)


save_config(preset_config("starter"), config_path)
app = WidgetryApplication(str(config_path))
app.register(None)
window = WidgetryWindow(application=app, store=app.store)
window.present()
pump(0.3)

assert len(window.config.widgets) == 3
assert window.selected_id == window.config.widgets[0].id
placements = window.canvas.placements()
assert [p.widget.type for p in placements] == ["clock", "cpu", "memory"]
assert all(p.width > 0 and p.height > 0 for p in placements)

# Alignment gravity: a small offset from the clock's column snaps into line.
window.canvas._placements = window.canvas.placements()
clock = next(p for p in placements if p.widget.type == "clock")
cpu = next(p for p in placements if p.widget.type == "cpu")
x, _y = window.canvas.move_by(
    cpu.widget, clock.x + 5, cpu.y, cpu.width, cpu.height, 0, 0)
assert x == clock.x
assert ("x", clock.x) in window.canvas._guides

# Stats sampling and location changes must not block the GTK thread.
real_snapshot = window.canvas.collector.snapshot
def slow_snapshot():
    time.sleep(0.5)
    return real_snapshot()
window.canvas.collector.snapshot = slow_snapshot
started = time.monotonic()
window.canvas.tick_async()
assert time.monotonic() - started < 0.2
pump(1.0)
window.canvas.collector.snapshot = real_snapshot

weather_widget = Widget.create("weather")
window.config.add(weather_widget)
window.selected_id = weather_widget.id
window._save_store()
window._refresh_list(weather_widget.id)
real_tick = window.canvas.tick
def forbidden_tick():
    raise AssertionError("synchronous stats sample during location change")
window.canvas.tick = forbidden_tick
try:
    window.set_weather_place(weather_widget.id, {
        "name": "Testville", "label": "Testville",
        "latitude": 1.0, "longitude": 2.0,
    })
    pump(0.5)
finally:
    window.canvas.tick = real_tick
saved_place = ConfigStore(config_path).load().config.get(weather_widget.id)
assert saved_place.options["latitude"] == 1.0
window.config.remove(weather_widget.id)
window.selected_id = window.config.widgets[0].id
window._save_store()
window._refresh_list(window.selected_id)

# Drag the CPU card toward the bottom-left; it must re-anchor to that corner.
cpu = next(p for p in placements if p.widget.type == "cpu")
window._on_canvas_select(cpu.widget.id)
assert window.selected_id == cpu.widget.id
area = window.canvas.work_area(0)
x, y = window.canvas.move_by(
    cpu.widget, cpu.x, cpu.y, cpu.width, cpu.height, -10_000, 10_000
)
assert (x, y) == (area[0], area[1] + area[3] - cpu.height)  # clamped on screen
window.canvas.reanchor(cpu.widget, x, y, cpu.width, cpu.height)
window._on_canvas_moved(cpu.widget.id, True)
pump(0.1)
assert cpu.widget.anchor == "bottom-left"
assert (cpu.widget.x, cpu.widget.y) == (0, 0)
assert ConfigStore(config_path).load().config.get(cpu.widget.id).anchor == "bottom-left"

# Hit-testing maps canvas pixels back to the card under the pointer.
window.canvas.queue_draw()
pump(0.2)
offset_x, offset_y, scale = window.canvas._frame
moved = next(p for p in window.canvas.placements() if p.widget.id == cpu.widget.id)
hit = window.canvas.hit_test(
    offset_x + (moved.x + moved.width / 2) * scale,
    offset_y + (moved.y + moved.height / 2) * scale,
)
assert hit is not None and hit.widget.id == cpu.widget.id

# A drop on the desktop itself comes back through the app's D-Bus method.
assert window.place_widget_from_desktop(cpu.widget.id, 0, "bottom-right", 12, 34)
pump(0.1)
stored_cpu = ConfigStore(config_path).load().config.get(cpu.widget.id)
assert (stored_cpu.anchor, stored_cpu.x, stored_cpu.y) == ("bottom-right", 12, 34)
assert not window.place_widget_from_desktop(cpu.widget.id, 0, "middle", 0, 0)

# A desktop resize goes through the same writer; width changes, size is Custom.
assert window.resize_widget_from_desktop(cpu.widget.id, 333, 12, 34)
pump(0.1)
stored_cpu = ConfigStore(config_path).load().config.get(cpu.widget.id)
assert (stored_cpu.width, stored_cpu.x, stored_cpu.y, stored_cpu.size) == (333, 12, 34, None)
assert not window.resize_widget_from_desktop(cpu.widget.id, 100, 0, 0)
assert (window.config.get(cpu.widget.id).width, window.config.get(cpu.widget.id).x,
        window.config.get(cpu.widget.id).y, window.config.get(cpu.widget.id).size) == (333, 12, 34, None)

# A save failure also rolls the live widget back, so the extension's rollback
# and the configurator's in-memory state stay in step. Use a different x/y and
# a non-null size preset to prove every mutated field is restored.
live_cpu = window.config.get(cpu.widget.id)
live_cpu.size = "large"
window._save_store()
pump(0.1)
assert ConfigStore(config_path).load().config.get(cpu.widget.id).size == "large"
window.store.read_only = True
try:
    assert not window.resize_widget_from_desktop(cpu.widget.id, 300, 44, 55)
finally:
    window.store.read_only = False
assert (window.config.get(cpu.widget.id).width, window.config.get(cpu.widget.id).x,
        window.config.get(cpu.widget.id).y, window.config.get(cpu.widget.id).size) == (333, 12, 34, "large")
stored_cpu = ConfigStore(config_path).load().config.get(cpu.widget.id)
assert (stored_cpu.width, stored_cpu.x, stored_cpu.y, stored_cpu.size) == (333, 12, 34, "large")
live_cpu.size = None
window._save_store()
pump(0.1)

window._refresh_list(window.config.widgets[0].id)
pump(0.1)

# Add, edit, reorder, and persist a real widget through the UI methods.
window.add_widget("disk")
pump(0.1)
assert len(window.config.widgets) == 4
added_id = window.selected_id
assert window.config.get(added_id).type == "disk"
assert (window.config.get(added_id).x, window.config.get(added_id).y) != (32, 32)
window._set_option("path", "/tmp")
window._set_field("width", 310)
window.move_selected(-1)
pump(0.1)
assert window.config.widgets[2].id == added_id

# Return to the clock and exercise option/appearance changes.
window._refresh_list(window.config.widgets[0].id)
pump(0.1)
window._set_option("show_seconds", True)
window._set_appearance("theme", "dark")
window._set_appearance("accent", "purple")
# Per-widget overrides: yellow and more transparent, without changing globals.
window._set_custom_look(True)
window._set_widget_accent(4)  # "Use global" is index 0; yellow is index 4
window._set_widget_opacity(0.5)
pump(0.1)

stored = ConfigStore(config_path).load()
assert stored.load_error is None
assert len(stored.config.widgets) == 4  # before the weather widget is added
assert stored.config.get(added_id).options["path"] == "/tmp"
assert stored.config.get(added_id).width == 310
assert stored.config.widgets[0].options["show_seconds"] is True
assert (stored.config.widgets[0].accent, stored.config.widgets[0].opacity) == ("yellow", 0.5)
assert stored.config.appearance.theme == "dark"
assert stored.config.appearance.accent == "purple"

# A CLI/editor-independent write is picked up instead of being overwritten.
external = ConfigStore(config_path).load()
external.config.widgets[0].title = "External Clock"
external.save()
window._poll_config_file()
pump(0.2)
assert window.config.widgets[0].title == "External Clock"
assert window.selected_id is not None
assert ConfigStore(config_path).load().config.widgets[0].title == "External Clock"

# Weather: a seeded cache renders without any network access.
import json as _json
import time as _time

from widgetry.weather import cache_dir, cache_key

window.add_widget("weather")
pump(0.1)
weather_id = window.selected_id
assert window.canvas._model(window.config.get(weather_id))["value"] == "Pick a city"
cache = cache_dir() / f"{cache_key(52.52, 13.405, 'celsius')}.json"
cache.parent.mkdir(parents=True, exist_ok=True)
cache.write_text(_json.dumps({
    "temperature": 4.6, "code": 2, "is_day": True, "units": "celsius",
    "fetched_at": _time.time(),
    "daily": [{"date": "2026-12-23", "code": 2, "max": 6.1, "min": 0.4},
              {"date": "2026-12-24", "code": 61, "max": 7.0, "min": 3.4}],
}))
window._set_option("units", "celsius")
window.set_weather_place(weather_id, {
    "name": "Berlin", "label": "Berlin, Germany", "latitude": 52.52, "longitude": 13.405,
})
pump(0.2)
weather_widget = ConfigStore(config_path).load().config.get(weather_id)
assert (weather_widget.options["location"], weather_widget.options["latitude"]) == ("Berlin", 52.52)
model = window.canvas._model(window.config.get(weather_id))
assert (model["layout"], model["value"], model["primary"]) == ("weather", "5°", "Partly cloudy")
assert model["link"] == "https://www.yr.no/en/forecast/daily-table/52.520,13.405"
# Make room: the loop below adds every extended type and the config holds at most 40.
window.config.remove(weather_id)
window.selected_id = None
window._save_store()

# Every extended widget: add it, open its settings, and render the preview.
EXTENDED = ["netperf", "now_playing", "calendar", "processes", "gpu", "world_clock",
            "cores", "disk_io", "sky", "devices", "updates", "wind", "template", "command",
            "stocks", "rss", "server_status", "air_quality", "sports", "iss", "stargazing",
            "transit", "next_meeting", "github", "home_assistant", "pihole", "syncthing", "email",
            "packages", "tasks", "backup", "pomodoro", "clipboard", "photo", "plugin", "radar"]
for kind in EXTENDED:
    window.add_widget(kind)
    pump(0.05)
    assert window.config.get(window.selected_id).type == kind
    window._show_selected_widget()  # builds the type-specific settings form
    window.canvas.tick()
    pump(0.05)
    model = window.canvas._model(window.config.get(window.selected_id))
    assert model["layout"], kind

# A community widget: pick an installed plugin, then change one of its settings.
from widgetry import plugins as _plugins

_plugins.install((PROJECT / "plugins" / "hacker-news" / "manifest.json").read_bytes(), "smoke")
plugin_id = next(w.id for w in window.config.widgets if w.type == "plugin")
window._refresh_list(plugin_id)
pump(0.05)
rows = window._plugin_rows(window.config.get(plugin_id))
rows[0].set_selected(0)  # the only installed plugin (after "Choose a plugin")
rows[0].set_selected(1)
pump(0.1)
saved = ConfigStore(config_path).load().config.get(plugin_id)
assert (saved.options["plugin"], saved.title, saved.refresh) == ("hacker-news", "Hacker News", 900.0), saved
rows = window._plugin_rows(window.config.get(plugin_id))
assert len(rows) == 3, rows  # plugin, about, "Stories to show"
rows[2].set_value(7)
assert ConfigStore(config_path).load().config.get(plugin_id).options["settings"] == {"count": 7}

# Settings forms change real options.
clock_id = next(w.id for w in window.config.widgets if w.type == "world_clock")
window._refresh_list(clock_id)
pump(0.05)


class _Entry:
    def __init__(self, text):
        self._text = text

    def get_text(self):
        return self._text


window._on_zones_apply(_Entry("tokyo, New York, Europe/Berlin"))
assert window.config.get(clock_id).options["zones"] == ["Asia/Tokyo", "America/New_York", "Europe/Berlin"]
window._on_zones_apply(_Entry("Atlantis"))  # rejected with a toast, unchanged
assert window.config.get(clock_id).options["zones"][0] == "Asia/Tokyo"
net_id = next(w.id for w in window.config.widgets if w.type == "netperf")
window._refresh_list(net_id)
pump(0.05)
window._on_netperf_host(_Entry("-oBadOption"))  # unsafe host is refused
assert window.config.get(net_id).options["target"] == "gateway"
window._on_netperf_host(_Entry("example.org"))
assert window.config.get(net_id).options == {"target": "custom", "host": "example.org", "show_graph": True}
sky_id = next(w.id for w in window.config.widgets if w.type == "sky")
window.set_weather_place(sky_id, {"name": "Oslo", "latitude": 59.91, "longitude": 10.75})
assert window.canvas._model(window.config.get(sky_id))["layout"] == "sky"
stored_types = [w.type for w in ConfigStore(config_path).load().config.widgets]
assert all(kind in stored_types for kind in EXTENDED)

# Frosted glass can be switched off and is persisted.
window._set_appearance("blur", False)
window.canvas.queue_draw()
pump(0.2)
assert ConfigStore(config_path).load().config.appearance.blur is False
window._set_appearance("blur", True)
pump(0.2)

# Conflict safety (PARITY_PLAN.md 5.3): prefs or the CLI writes the file
# while this window is open, before it notices. Its next save must not
# overwrite that change: it reloads and says the last change was not saved.
toasts = []
window.toast = toasts.append
outside = ConfigStore(config_path).load()
outside.config.widgets[0].title = "Changed in prefs"
outside.save(tool="prefs")
window._set_appearance("blur", False)  # saved against the old file: a conflict
on_disk = ConfigStore(config_path).load().config
assert on_disk.widgets[0].title == "Changed in prefs" and on_disk.appearance.blur is True
assert window.config.widgets[0].title == "Changed in prefs"
assert toasts[-1] == "Changed elsewhere. Your last change was not saved.", toasts
window._set_appearance("blur", False)  # after the reload the change saves
assert ConfigStore(config_path).load().config.appearance.blur is False
# A writer holding the lock: the save waits 2 s, then says so; nothing is lost.
with config_lock(config_path, tool="prefs"):
    window._set_appearance("blur", True)
assert toasts[-1] == "Another Widgetry window is saving; try again", toasts
assert ConfigStore(config_path).load().config.appearance.blur is False
window._set_appearance("blur", True)
assert ConfigStore(config_path).load().config.appearance.blur is True
assert not config_path.with_name("config.json.lock").exists()

# Importing a layout: add with fresh ids, or replace; both save.
from widgetry.layouts import export_bundle, parse_bundle

assert window.lookup_action("export-layout") and window.lookup_action("import-layout")
shared = parse_bundle(export_bundle(window.config))
window._import_layout(parse_bundle(export_bundle(Config(widgets=window.config.widgets[:5]))), "replace")
assert len(ConfigStore(config_path).load().config.widgets) == 5, toasts[-1]
window._import_layout(parse_bundle(export_bundle(Config(widgets=window.config.widgets[:1]))), "add")
assert len(ConfigStore(config_path).load().config.widgets) == 6, toasts[-1]
window._import_layout(shared, "replace")
assert [w.id for w in ConfigStore(config_path).load().config.widgets] == [w["id"] for w in shared.widgets]
window._import_layout(shared, "cancel")

# The gallery opens, and every type draws a preview without going online.
import cairo

surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, 340, 900)
for kind in WIDGET_TYPES:
    assert window._draw_preview(cairo.Context(surface), kind, 332) > 0, kind
window.show_add_dialog()
pump(0.2)
assert window._gallery is not None
window._gallery.close()
pump(0.1)

# The About dialog opens (regression: Gtk.License.MIT does not exist).
window.show_about()
pump(0.1)
for extra in app.get_windows():
    if extra is not window:
        extra.destroy()

window._on_close_request(window)
window.destroy()
pump(0.1)
print(f"GTK_SMOKE_OK widgets={len(window.config.widgets)} theme=dark weather=ok blur=ok conflict=ok")