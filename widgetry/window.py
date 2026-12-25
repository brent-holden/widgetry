"""Widgetry's visual editor.

The editor writes the same JSON file the shell extension watches.  Changes
appear on the desktop immediately; there is no separate daemon to manage.
"""

from __future__ import annotations

import copy
import json
import os
import re
import threading
from datetime import datetime
from pathlib import Path
from typing import Any, Callable

import gi

gi.require_version("Gtk", "4.0")
gi.require_version("Adw", "1")

from gi.repository import Adw, Gio, GLib, Gtk, Pango

from . import __version__
from .model import (
    ACCENTS,
    ANCHORS,
    APP_NAME,
    EXTENSION_UUID,
    SIZES,
    SIZE_WIDTHS,
    THEMES,
    WIDGET_TYPES,
    ConfigBusy,
    ConfigConflict,
    ConfigError,
    ConfigStore,
    Widget,
)
from .canvas import DesktopCanvas, next_open_position
from .render import _font_for, measure

ANCHOR_LABELS = {
    "top-left": "Top left",
    "top-right": "Top right",
    "bottom-left": "Bottom left",
    "bottom-right": "Bottom right",
}

PREVIEW_CSS = b"""
.widgetry-row { padding: 6px 8px; }
.widgetry-canvas-hint { font-size: 0.9em; }
"""


def _host_path(path: str) -> str:
    """The real path of a file chosen through the Flatpak document portal.

    Inside the sandbox the chooser returns /run/user/…/doc/… paths that the
    desktop extension can't use; newer portals record the original path.
    """

    if "/doc/" not in path:
        return path
    try:
        return os.getxattr(path, "user.document-portal.host-path").decode("utf-8").rstrip("\x00") or path
    except (OSError, AttributeError, UnicodeDecodeError):
        return path

class WidgetryWindow(Adw.ApplicationWindow):
    def __init__(self, *, application: Adw.Application, store: ConfigStore):
        super().__init__(application=application)
        self.store = store
        self.config = store.config
        self.selected_id: str | None = None
        self._loading = False
        self._banner_action = ""
        self._preview_source = 0
        self._drag_save_source = 0
        self._config_monitor: Gio.FileMonitor | None = None
        self._config_poll_source = 0
        self._config_reload_source = 0
        # The file this window last loaded or wrote (from the store, never a later stat).
        self._last_disk_signature = store.signature
        # UI edits save on a worker; explicit operations use _save_store().
        self._save_lock = threading.Lock()
        self._save_inflight = False
        self._save_pending = False

        self.set_title(APP_NAME)
        self.set_default_size(1120, 860)
        self._install_css()
        self._build_actions()
        self._build_ui()
        self._refresh_list()
        self._update_extension_banner()
        self._preview_source = GLib.timeout_add_seconds(1, self._refresh_preview)
        self._start_config_watch()
        self.connect("close-request", self._on_close_request)
        if self.store.load_error is not None:
            self.toast(str(self.store.load_error))

    # -- UI construction -------------------------------------------------
    def _install_css(self) -> None:
        display = self.get_display()
        if display is None:
            return
        provider = Gtk.CssProvider()
        if hasattr(provider, "load_from_string"):
            provider.load_from_string(PREVIEW_CSS.decode("utf-8"))
        else:
            provider.load_from_data(PREVIEW_CSS)
        Gtk.StyleContext.add_provider_for_display(
            display, provider, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION
        )

    def _build_actions(self) -> None:
        def add(name: str, callback: Callable, parameter: str | None = None):
            action = Gio.SimpleAction.new(
                name, GLib.VariantType.new(parameter) if parameter else None
            )
            action.connect(
                "activate",
                lambda _action, value: callback(value.get_string() if value else None),
            )
            self.add_action(action)

        add("add-widget", lambda _value: self.show_add_dialog())
        add("import-conky", lambda _value: self.show_import_conky())
        add("export-layout", lambda _value: self.show_export_layout())
        add("import-layout", lambda _value: self.show_import_layout())
        add("remove-widget", lambda _value: self.remove_selected())
        add("move-up", lambda _value: self.move_selected(-1))
        add("move-down", lambda _value: self.move_selected(1))
        add("appearance", lambda _value: self.show_appearance())
        add("open-config", lambda _value: self.open_config_folder())
        add("about", lambda _value: self.show_about())
        add("preset", self.apply_preset, "s")

    def _build_ui(self) -> None:
        self.toast_overlay = Adw.ToastOverlay()
        self.set_content(self.toast_overlay)
        self.split = Adw.NavigationSplitView()
        self.split.set_min_sidebar_width(230)
        self.split.set_max_sidebar_width(330)
        self.split.set_sidebar_width_fraction(0.30)
        self.toast_overlay.set_child(self.split)

        # Sidebar: the user's current layout.
        sidebar_toolbar = Adw.ToolbarView()
        sidebar_header = Adw.HeaderBar()
        sidebar_header.set_title_widget(
            Adw.WindowTitle(title=APP_NAME, subtitle="Desktop widgets")
        )
        add_button = Gtk.Button.new_from_icon_name("list-add-symbolic")
        add_button.set_tooltip_text("Add Widget")
        add_button.update_property([Gtk.AccessibleProperty.LABEL], ["Add widget"])
        add_button.connect("clicked", lambda _button: self.show_add_dialog())
        sidebar_header.pack_start(add_button)
        sidebar_toolbar.add_top_bar(sidebar_header)

        self.widget_list = Gtk.ListBox()
        self.widget_list.set_selection_mode(Gtk.SelectionMode.SINGLE)
        self.widget_list.set_activate_on_single_click(True)
        self.widget_list.add_css_class("navigation-sidebar")
        self.widget_list.connect("row-selected", self._on_row_selected)
        sidebar_scroll = Gtk.ScrolledWindow()
        sidebar_scroll.set_policy(Gtk.PolicyType.NEVER, Gtk.PolicyType.AUTOMATIC)
        sidebar_scroll.set_child(self.widget_list)
        sidebar_toolbar.set_content(sidebar_scroll)
        self.split.set_sidebar(
            Adw.NavigationPage(child=sidebar_toolbar, title="Widgets")
        )

        # Content: live preview and a form for the selected widget.
        content_toolbar = Adw.ToolbarView()
        self.content_header = Adw.HeaderBar()
        self.window_title = Adw.WindowTitle(title="Your desktop", subtitle="")
        self.content_header.set_title_widget(self.window_title)
        self.menu_button = Gtk.MenuButton()
        self.menu_button.set_icon_name("open-menu-symbolic")
        self.menu_button.set_tooltip_text("Main Menu")
        self.menu_button.update_property(
            [Gtk.AccessibleProperty.LABEL], ["Main menu"]
        )
        self.content_header.pack_end(self.menu_button)
        content_toolbar.add_top_bar(self.content_header)

        content = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=14)
        content.set_margin_top(14)
        content.set_margin_bottom(14)
        content.set_margin_start(14)
        content.set_margin_end(14)

        self.banner = Adw.Banner()
        self.banner.set_revealed(False)
        self.banner.connect("button-clicked", self._on_banner_clicked)
        content.append(self.banner)

        self.canvas = DesktopCanvas(
            lambda: self.config, self._on_canvas_select, self._on_canvas_moved
        )
        canvas_frame = Gtk.Frame()
        canvas_frame.add_css_class("view")
        canvas_frame.set_child(self.canvas)
        content.append(canvas_frame)
        hint = Gtk.Label(
            label="Drag widgets to place them. Your desktop updates as you move them.",
            xalign=0.5,
        )
        hint.add_css_class("dim-label")
        hint.add_css_class("widgetry-canvas-hint")
        content.append(hint)

        self.editor_box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=18)
        self.editor_box.set_margin_top(4)
        self.editor_box.set_margin_bottom(20)
        self.editor_scroll = Gtk.ScrolledWindow()
        self.editor_scroll.set_policy(Gtk.PolicyType.NEVER, Gtk.PolicyType.AUTOMATIC)
        self.editor_scroll.set_vexpand(True)
        self.editor_scroll.set_child(self.editor_box)
        content.append(self.editor_scroll)

        content_toolbar.set_content(content)
        self.split.set_content(
            Adw.NavigationPage(child=content_toolbar, title="Widget")
        )
        self._build_menu()

    def _build_menu(self) -> None:
        menu = Gio.Menu()
        section = Gio.Menu()
        section.append("Add Widget…", "win.add-widget")
        section.append("Import Conky Config…", "win.import-conky")
        section.append("Appearance…", "win.appearance")
        menu.append_section(None, section)

        section = Gio.Menu()
        section.append("Export Layout…", "win.export-layout")
        section.append("Import Layout…", "win.import-layout")
        menu.append_section(None, section)

        presets = Gio.Menu()
        for preset in ("starter", "minimal", "system"):
            presets.append(preset.title(), f"win.preset::{preset}")
        menu.append_section("Layout Presets", presets)

        section = Gio.Menu()
        section.append("Open Config Folder", "win.open-config")
        section.append("About Widgetry", "win.about")
        menu.append_section(None, section)
        self.menu_button.set_menu_model(menu)

    # -- Sidebar ---------------------------------------------------------
    def _make_row(self, widget: Widget) -> Gtk.ListBoxRow:
        row = Gtk.ListBoxRow()
        row.widget_id = widget.id
        row.add_css_class("widgetry-row")
        box = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=10)
        icon = Gtk.Image.new_from_icon_name(
            WIDGET_TYPES[widget.type]["icon"]
        )
        box.append(icon)
        labels = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=2)
        labels.set_hexpand(True)
        title = Gtk.Label(label=widget.title, xalign=0)
        title.set_ellipsize(Pango.EllipsizeMode.END)
        labels.append(title)
        subtitle = Gtk.Label(label=self._row_subtitle(widget), xalign=0)
        subtitle.add_css_class("dim-label")
        subtitle.add_css_class("caption")
        labels.append(subtitle)
        box.append(labels)
        toggle = Gtk.Switch()
        toggle.set_valign(Gtk.Align.CENTER)
        toggle.set_active(widget.enabled)
        toggle.update_property(
            [Gtk.AccessibleProperty.LABEL], [f"Enable {widget.title}"]
        )
        toggle.connect("state-set", self._on_row_toggle, widget.id)
        box.append(toggle)
        row.set_child(box)
        row._widget_title = title
        row._widget_subtitle = subtitle
        return row

    @staticmethod
    def _row_subtitle(widget: Widget) -> str:
        corner = ANCHOR_LABELS[widget.anchor]
        kind = WIDGET_TYPES[widget.type]["name"]
        if widget.title != kind:
            return f"{kind} · {corner}"
        return corner

    def _refresh_list(self, select_id: str | None = None) -> None:
        wanted = select_id or self.selected_id
        self._loading = True
        self.widget_list.remove_all()
        selected_row = None
        for widget in self.config.widgets:
            row = self._make_row(widget)
            self.widget_list.append(row)
            if widget.id == wanted:
                selected_row = row
        if selected_row is None:
            selected_row = self.widget_list.get_row_at_index(0)
        if selected_row is not None:
            self.widget_list.select_row(selected_row)
            self.selected_id = selected_row.widget_id
        else:
            self.selected_id = None
        self._loading = False
        self._show_selected_widget()
        self._update_window_title()

    def _on_row_selected(
        self, _listbox: Gtk.ListBox, row: Gtk.ListBoxRow | None
    ) -> None:
        if self._loading or row is None:
            return
        self.selected_id = row.widget_id
        self._show_selected_widget()
        self._update_window_title()

    def _on_row_toggle(
        self, _switch: Gtk.Switch, state: bool, widget_id: str
    ) -> bool:
        try:
            widget = self.config.get(widget_id)
        except Exception:
            return False
        widget.enabled = bool(state)
        self._commit()
        return False

    def _update_window_title(self) -> None:
        count = len(self.config.widgets)
        self.window_title.set_title(APP_NAME)
        self.window_title.set_subtitle(
            f"{count} widget{'s' if count != 1 else ''} · changes apply live"
        )

    # -- Editor ----------------------------------------------------------
    def _clear_editor(self) -> None:
        child = self.editor_box.get_first_child()
        while child is not None:
            following = child.get_next_sibling()
            self.editor_box.remove(child)
            child = following

    def selected_widget(self) -> Widget | None:
        if self.selected_id is None:
            return None
        try:
            return self.config.get(self.selected_id)
        except Exception:
            return None

    def _show_selected_widget(self) -> None:
        self._clear_editor()
        widget = self.selected_widget()
        self.canvas.set_selected(self.selected_id)
        if widget is None:
            status = Adw.StatusPage(
                title="No widgets yet",
                description="Add a widget or choose a layout preset from the menu.",
                icon_name="view-grid-symbolic",
            )
            button = Gtk.Button(label="Add Widget")
            button.add_css_class("pill")
            button.add_css_class("suggested-action")
            button.set_halign(Gtk.Align.CENTER)
            button.connect("clicked", lambda _button: self.show_add_dialog())
            status.set_child(button)
            self.editor_box.append(status)
            return
        self._build_editor(widget)
        # The 1 Hz timer refreshes stats; a selection change only needs a
        # redraw. Sampling /proc and /sys synchronously here froze the editor
        # for seconds after changing a widget's location.
        self.canvas.queue_draw()

    def _group(self, title: str, description: str = "") -> Adw.PreferencesGroup:
        return Adw.PreferencesGroup(title=title, description=description)

    def _combo_row(
        self,
        title: str,
        labels: list[str],
        selected: int,
        callback: Callable[[int], None],
    ) -> Adw.ComboRow:
        row = Adw.ComboRow(title=title)
        row.set_model(Gtk.StringList.new(labels))
        row.set_selected(max(0, selected))
        row.connect("notify::selected", lambda obj, _pspec: callback(obj.get_selected()))
        return row

    def _spin_row(
        self,
        title: str,
        low: float,
        high: float,
        step: float,
        value: float,
        callback: Callable[[float], None],
        *,
        digits: int = 0,
    ) -> Adw.SpinRow:
        row = Adw.SpinRow.new_with_range(low, high, step)
        row.set_title(title)
        row.set_digits(digits)
        row.set_value(value)
        row.connect("notify::value", lambda obj, _pspec: callback(obj.get_value()))
        return row

    def _switch_row(
        self, title: str, active: bool, callback: Callable[[bool], None]
    ) -> Adw.SwitchRow:
        row = Adw.SwitchRow(title=title)
        row.set_active(active)
        row.connect("notify::active", lambda obj, _pspec: callback(obj.get_active()))
        return row

    def _build_editor(self, widget: Widget) -> None:
        identity = self._group("Widget")
        title_row = Adw.EntryRow(title="Title")
        title_row.set_text(widget.title)
        title_row.connect("changed", self._on_title_changed)
        identity.add(title_row)
        identity.add(
            self._switch_row("Show on desktop", widget.enabled, self._set_enabled)
        )
        self.editor_box.append(identity)

        placement = self._group(
            "Placement",
            "Margins are measured from the selected corner of the display.",
        )
        monitor_labels = [f"Display {index + 1}" for index in range(8)]
        if widget.monitor >= len(monitor_labels):
            monitor_labels.extend(
                f"Display {index + 1}"
                for index in range(len(monitor_labels), widget.monitor + 1)
            )
        placement.add(
            self._combo_row(
                "Display",
                monitor_labels,
                widget.monitor,
                lambda index: self._set_field("monitor", index),
            )
        )
        placement.add(
            self._combo_row(
                "Corner",
                [ANCHOR_LABELS[anchor] for anchor in ANCHORS],
                ANCHORS.index(widget.anchor),
                lambda index: self._set_field("anchor", ANCHORS[index]),
            )
        )
        stack_row = Adw.EntryRow(title="Stack (optional)")
        stack_row.set_text(widget.stack or "")
        stack_row.set_tooltip_text(
            "Widgets with the same stack name flow vertically from the first one."
        )
        stack_row.connect(
            "changed",
            lambda row: self._set_field("stack", row.get_text().strip() or None),
        )
        placement.add(stack_row)
        placement.add(
            self._spin_row(
                "Rotate stack (seconds, 0 = off)", 0, 3600, 5, widget.stack_rotate,
                lambda value: self._set_field("stack_rotate", int(value)),
            )
        )
        placement.add(
            self._combo_row(
                "Size",
                ["Custom", "Small", "Medium", "Large"],
                0 if widget.size is None else SIZES.index(widget.size) + 1,
                self._set_size,
            )
        )
        placement.add(
            self._spin_row(
                "Horizontal margin", 0, 4096, 4, widget.x,
                lambda value: self._set_field("x", int(value)),
            )
        )
        placement.add(
            self._spin_row(
                "Vertical margin", 0, 4096, 4, widget.y,
                lambda value: self._set_field("y", int(value)),
            )
        )
        placement.add(
            self._spin_row(
                "Width", 140, 640, 10, widget.width,
                lambda value: self._set_field("width", int(value)),
            )
        )
        placement.add(
            self._spin_row(
                "Refresh interval (seconds)", 0.25, 3600, 0.25, widget.refresh,
                lambda value: self._set_field("refresh", float(value)),
                digits=2,
            )
        )
        self.editor_box.append(placement)

        look = self._group(
            "Appearance",
            "Overrides for this widget. The global defaults are in the Appearance menu.",
        )
        custom = widget.accent is not None or widget.opacity is not None
        look.add(self._switch_row("Custom appearance", custom, self._set_custom_look))
        accent_row = self._combo_row(
            "Accent",
            ["Use global"] + [accent.title() for accent in ACCENTS],
            0 if widget.accent is None else ACCENTS.index(widget.accent) + 1,
            self._set_widget_accent,
        )
        accent_row.set_sensitive(custom)
        look.add(accent_row)
        opacity_row = self._spin_row(
            "Opacity", 0.25, 1.0, 0.05,
            widget.opacity if widget.opacity is not None else self.config.appearance.opacity,
            self._set_widget_opacity,
            digits=2,
        )
        opacity_row.set_sensitive(custom)
        look.add(opacity_row)
        self.editor_box.append(look)

        options = self._option_group(widget)
        if options is not None:
            self.editor_box.append(options)

        actions = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8)
        up_button = Gtk.Button(label="Move Up")
        up_button.connect("clicked", lambda _button: self.move_selected(-1))
        down_button = Gtk.Button(label="Move Down")
        down_button.connect("clicked", lambda _button: self.move_selected(1))
        remove_button = Gtk.Button(label="Remove Widget")
        remove_button.add_css_class("destructive-action")
        remove_button.connect("clicked", lambda _button: self.remove_selected())
        actions.append(up_button)
        actions.append(down_button)
        spacer = Gtk.Box()
        spacer.set_hexpand(True)
        actions.append(spacer)
        actions.append(remove_button)
        self.editor_box.append(actions)

    def _option_group(self, widget: Widget) -> Adw.PreferencesGroup | None:
        kind = widget.type
        options = widget.options
        group = self._group("Options")
        if kind == "clock":
            group.add(
                self._switch_row(
                    "Show date", options["show_date"],
                    lambda value: self._set_option("show_date", value),
                )
            )
            group.add(
                self._switch_row(
                    "Show seconds", options["show_seconds"],
                    lambda value: self._set_option("show_seconds", value),
                )
            )
            formats = ["auto", "12-hour", "24-hour"]
            group.add(
                self._combo_row(
                    "Time format",
                    ["Automatic", "12-hour", "24-hour"],
                    formats.index(options["time_format"]),
                    lambda index: self._set_option("time_format", formats[index]),
                )
            )
        elif kind in ("cpu", "memory", "disk", "battery", "temperature"):
            if kind == "disk":
                path_row = Adw.EntryRow(title="Folder or mount point")
                path_row.set_text(options["path"])
                path_row.connect("changed", self._on_disk_path_changed)
                group.add(path_row)
            group.add(
                self._switch_row(
                    "Show usage bar", options["show_bar"],
                    lambda value: self._set_option("show_bar", value),
                )
            )
        elif kind == "system":
            group.add(
                self._switch_row(
                    "Show Fedora release", options["show_os"],
                    lambda value: self._set_option("show_os", value),
                )
            )
            group.add(
                self._switch_row(
                    "Show host name", options["show_host"],
                    lambda value: self._set_option("show_host", value),
                )
            )
        elif kind == "note":
            text_row = Adw.EntryRow(title="Note text")
            text_row.set_text(options["text"])
            text_row.connect(
                "changed", lambda row: self._set_option("text", row.get_text())
            )
            group.add(text_row)
            alignments = ["left", "center", "right"]
            group.add(
                self._combo_row(
                    "Alignment",
                    ["Left", "Center", "Right"],
                    alignments.index(options["align"]),
                    lambda index: self._set_option("align", alignments[index]),
                )
            )
        elif kind == "fact":
            categories = ["mixed", "fedora", "linux"]
            group.add(
                self._combo_row(
                    "Topics",
                    ["Fedora and Linux", "Fedora", "Linux"],
                    categories.index(options["category"]),
                    lambda index: self._set_option("category", categories[index]),
                )
            )
        elif kind == "weather":
            group.set_description(
                "Weather comes from Open-Meteo. Only the coordinates of the city "
                "you choose are sent; no account or key is needed."
            )
            group.add(self._city_row_for(options))
            units = ["auto", "celsius", "fahrenheit"]
            group.add(
                self._combo_row(
                    "Units",
                    ["Automatic", "Celsius", "Fahrenheit"],
                    units.index(options["units"]),
                    lambda index: self._set_option("units", units[index]),
                )
            )
            group.add(
                self._switch_row(
                    "Three-day forecast", options["show_forecast"],
                    lambda value: self._set_option("show_forecast", value),
                )
            )
        elif kind == "wind":
            group.set_description(
                "Wind comes from Open-Meteo. Only the coordinates of the city "
                "you choose are sent; no account or key is needed."
            )
            group.add(self._city_row_for(options))
            units = ["auto", "celsius", "fahrenheit"]
            group.add(
                self._combo_row(
                    "Units",
                    ["Automatic", "km/h", "mph"],
                    units.index(options["units"]),
                    lambda index: self._set_option("units", units[index]),
                )
            )
            group.add(
                self._switch_row(
                    "Peak wind in the next 24 hours", options["show_peak"],
                    lambda value: self._set_option("show_peak", value),
                )
            )
            group.add(
                self._switch_row(
                    "Hourly forecast", options["show_hourly"],
                    lambda value: self._set_option("show_hourly", value),
                )
            )
            group.add(
                self._spin_row(
                    "Hours to show", 3, 12, 1, options["hours"],
                    lambda value: self._set_option("hours", int(value)),
                )
            )
        elif kind == "sky":
            group.set_description(
                "Sunrise, sunset, and the moon are calculated on this computer. "
                "Only the city search contacts Open-Meteo."
            )
            group.add(self._city_row_for(options))
            group.add(self._switch_row(
                "Moon phase", options["show_moon"],
                lambda value: self._set_option("show_moon", value)))
        elif kind == "netperf":
            group.set_description(
                "Pings once per refresh. The router stays on your network; "
                "Internet pings Cloudflare's 1.1.1.1."
            )
            targets = ["gateway", "internet", "custom"]
            group.add(self._combo_row(
                "Measure to", ["Your router", "Internet (1.1.1.1)", "A host you choose"],
                targets.index(options["target"]), self._on_netperf_target))
            host = Adw.EntryRow(title="Host name or IP address")
            host.set_text(options["host"])
            host.set_show_apply_button(True)
            host.set_sensitive(options["target"] == "custom")
            host.connect("apply", self._on_netperf_host)
            self._netperf_host_row = host
            group.add(host)
            group.add(self._switch_row(
                "Latency graph", options["show_graph"],
                lambda value: self._set_option("show_graph", value)))
        elif kind == "now_playing":
            group.set_description("Works with any app that supports MPRIS media controls.")
            group.add(self._switch_row(
                "Album art", options["show_art"],
                lambda value: self._set_option("show_art", value)))
        elif kind == "calendar":
            group.set_description(
                "Shows the calendars you added in Settings → Online Accounts, "
                "as listed in GNOME's own calendar menu."
            )
            group.add(self._switch_row(
                "Month view", options["show_month"],
                lambda value: self._set_option("show_month", value)))
            group.add(self._spin_row(
                "Days ahead", 1, 31, 1, options["days"],
                lambda value: self._set_option("days", int(value))))
            group.add(self._spin_row(
                "Events to show", 1, 8, 1, options["max_events"],
                lambda value: self._set_option("max_events", int(value))))
        elif kind == "processes":
            sorts = ["cpu", "memory"]
            group.add(self._combo_row(
                "Sort by", ["CPU", "Memory"], sorts.index(options["sort"]),
                lambda index: self._set_option("sort", sorts[index])))
            group.add(self._spin_row(
                "Processes to show", 1, 10, 1, options["count"],
                lambda value: self._set_option("count", int(value))))
            group.add(self._switch_row(
                "Group by app", options["group"],
                lambda value: self._set_option("group", value)))
        elif kind == "world_clock":
            zones = Adw.EntryRow(title="Cities or time zones, separated by commas")
            zones.set_text(", ".join(zone.rsplit("/", 1)[-1].replace("_", " ")
                                     for zone in options["zones"]))
            zones.set_show_apply_button(True)
            zones.connect("apply", self._on_zones_apply)
            group.add(zones)
            formats = ["auto", "12-hour", "24-hour"]
            group.add(self._combo_row(
                "Time format", ["Automatic", "12-hour", "24-hour"],
                formats.index(options["time_format"]),
                lambda index: self._set_option("time_format", formats[index])))
        elif kind == "disk_io":
            group.add(self._switch_row(
                "Activity graph", options["show_graph"],
                lambda value: self._set_option("show_graph", value)))
        elif kind == "devices":
            group.set_description("Wireless mice, keyboards, headphones, and controllers.")
            group.add(self._switch_row(
                "Include this computer's battery", options["include_system"],
                lambda value: self._set_option("include_system", value)))
        elif kind == "updates":
            group.set_description(
                "Reads the package lists dnf, apt, or pacman already keep. "
                "It never downloads anything or installs updates."
            )
            group.add(self._switch_row(
                "System packages", options["system"],
                lambda value: self._set_option("system", value)))
            group.add(self._switch_row(
                "Flatpak apps", options["flatpak"],
                lambda value: self._set_option("flatpak", value)))
        elif kind == "template":
            group.set_description(
                "Conky-style variables such as ${cpu}, ${memperc}, ${time %H:%M}, "
                "${downspeed}, and ${upspeed}. Commands are not run."
            )
            view = Gtk.TextView()
            view.set_wrap_mode(Gtk.WrapMode.WORD_CHAR)
            view.set_monospace(True)
            view.set_left_margin(8)
            view.set_right_margin(8)
            view.set_top_margin(8)
            view.set_bottom_margin(8)
            buffer = view.get_buffer()
            buffer.set_text(options["template"])
            buffer.connect(
                "changed",
                lambda buf: self._set_option(
                    "template",
                    buf.get_text(buf.get_start_iter(), buf.get_end_iter(), False),
                ),
            )
            frame = Gtk.Frame()
            frame.set_child(view)
            group.add(frame)
            alignments = ["left", "center", "right"]
            group.add(
                self._combo_row(
                    "Alignment",
                    ["Left", "Center", "Right"],
                    alignments.index(options["align"]),
                    lambda index: self._set_option("align", alignments[index]),
                )
            )
        elif kind == "command":
            group.set_description(
                "Runs without a shell, with a time limit and bounded output. "
                "The exact argument list must be approved before it runs."
            )
            view = Gtk.TextView()
            view.set_wrap_mode(Gtk.WrapMode.WORD_CHAR)
            view.set_monospace(True)
            view.set_left_margin(8)
            view.set_right_margin(8)
            view.set_top_margin(8)
            view.set_bottom_margin(8)
            buffer = view.get_buffer()
            buffer.set_text("\n".join(options["argv"]))
            buffer.connect(
                "changed",
                lambda buf: self._set_command_argv(
                    buf.get_text(buf.get_start_iter(), buf.get_end_iter(), False)
                ),
            )
            frame = Gtk.Frame()
            frame.set_child(view)
            group.add(frame)
            group.add(
                self._spin_row(
                    "Time limit (seconds)", 1, 30, 1, options["timeout"],
                    lambda value: self._set_option("timeout", int(value)),
                )
            )
            parses = ["text", "number", "lines"]
            group.add(
                self._combo_row(
                    "Output",
                    ["Text", "Number", "Lines"],
                    parses.index(options["parse"]),
                    lambda index: self._set_option("parse", parses[index]),
                )
            )
            group.add(
                self._spin_row(
                    "Lines to show", 1, 12, 1, options["max_lines"],
                    lambda value: self._set_option("max_lines", int(value)),
                )
            )
            unit = Adw.EntryRow(title="Unit suffix")
            unit.set_text(options["unit"])
            unit.connect("changed", lambda row: self._set_option("unit", row.get_text()))
            group.add(unit)
            approval = Adw.ActionRow(title="Approval")
            button = Gtk.Button(label="Approve")
            button.set_valign(Gtk.Align.CENTER)
            button.connect("clicked", lambda _button: self.approve_command())
            approval.add_suffix(button)
            self._approval_row = approval
            self._refresh_approval_row()
            group.add(approval)
        else:
            from .optionspec import OPTION_SPEC

            spec = OPTION_SPEC.get(kind)
            if spec is None:
                return None
            if spec.get("description"):
                group.set_description(spec["description"])
            for row in spec["rows"]:
                made = self._spec_row(widget, row)
                for item in made if isinstance(made, list) else [made]:
                    group.add(item)
        return group

    # -- Data-driven option rows (optionspec.py) ---------------------------
    def _spec_row(self, widget: Widget, row: dict) -> Gtk.Widget:
        key, kind, label = row["key"], row["kind"], row["label"]
        options = widget.options
        if kind == "switch":
            return self._switch_row(label, options[key], lambda value: self._set_option(key, value))
        if kind == "choice":
            values = [value for value, _label in row["choices"]]
            return self._combo_row(
                label, [text for _value, text in row["choices"]],
                values.index(options[key]) if options[key] in values else 0,
                lambda index: self._set_option(key, values[index]))
        if kind == "int":
            return self._spin_row(label, row["min"], row["max"], 1, options[key],
                                  lambda value: self._set_option(key, int(value)))
        if kind == "place":
            return self._city_row_for(options)
        if kind == "text":
            entry = Adw.EntryRow(title=label)
            entry.set_text(options[key])
            entry.set_show_apply_button(True)
            entry.connect("apply", lambda item: self._set_checked_option(
                key, item.get_text().strip(), row.get("invalid")))
            return entry
        if kind == "list":
            return self._list_editor(key, label, options[key])
        if kind == "server":
            entry = Adw.EntryRow(title=label)
            entry.set_text(options[key])
            entry.set_show_apply_button(True)
            entry.connect("apply", lambda item: self._set_checked_option(
                key, item.get_text().strip(), row.get("invalid")))
            return entry
        if kind == "file":
            return self._file_row(key, label, options[key], row.get("invalid"), folder=row.get("folder", False))
        if kind == "secret":
            return self._secret_row(widget, row)
        if kind == "plugin":
            return self._plugin_rows(widget)
        raise ValueError(f"unknown option row kind: {kind}")

    def _plugin_rows(self, widget: Widget) -> list[Gtk.Widget]:
        """A choice of reviewed plugins, then the chosen plugin's settings."""
        from . import plugins

        available = [item["manifest"] for item in plugins.installed() if item["manifest"]]
        current = widget.options["plugin"]
        if not available:
            row = Adw.ActionRow(title="No plugins installed",
                                subtitle="Install one with: widgetry plugin install hacker-news")
            row.set_subtitle_selectable(True)
            return [row]
        ids = [manifest["id"] for manifest in available]
        labels = [manifest["name"] for manifest in available]
        if current not in ids:
            ids.insert(0, current)
            labels.insert(0, f"{current} (not installed)" if current else "Choose a plugin")

        def choose(index: int) -> None:
            chosen = ids[index]
            target = self.selected_widget()
            if target is None or chosen == target.options["plugin"] or not chosen:
                return
            manifest = next(item for item in available if item["id"] == chosen)
            target.options["plugin"] = chosen
            target.options["settings"] = {}
            if target.title in ("Community Widget",) or target.title in [item["name"] for item in available]:
                target.title = manifest["name"]
            target.refresh = float(max(manifest["refresh"], 60))
            if self._commit():
                GLib.idle_add(lambda: self._refresh_list(target.id) or False)

        rows: list[Gtk.Widget] = [self._combo_row("Plugin", labels, ids.index(current), choose)]
        manifest = next((item for item in available if item["id"] == current), None)
        if manifest is None:
            return rows
        about = Adw.ActionRow()
        about.set_use_markup(False)  # before the text: addresses contain "&"
        about.set_title(f"{manifest['name']} {manifest['version']}")
        about.set_subtitle("; ".join(plugins.review_lines(manifest)[1:]))
        about.set_subtitle_lines(4)
        rows.append(about)
        values = plugins.effective_settings(manifest, widget.options["settings"])

        def store(key: str, value: Any) -> bool:
            target = self.selected_widget()
            if target is None:
                return False
            settings = dict(target.options["settings"])
            settings[key] = value
            return self._set_checked_option("settings", settings)

        for setting in manifest["settings"]:
            key, kind, label = setting["key"], setting["kind"], setting["label"]
            if kind == "switch":
                rows.append(self._switch_row(label, values[key], lambda value, key=key: store(key, value)))
            elif kind == "int":
                rows.append(self._spin_row(label, setting["min"], setting["max"], 1, values[key],
                                           lambda value, key=key: store(key, int(value))))
            elif kind == "choice":
                choices = setting["choices"]
                rows.append(self._combo_row(
                    label, [text for _value, text in choices],
                    [value for value, _text in choices].index(values[key]),
                    lambda index, key=key, choices=choices: store(key, choices[index][0])))
            else:
                entry = Adw.EntryRow(title=label)
                entry.set_text(values[key])
                entry.set_show_apply_button(True)

                def apply(item, key=key, setting=setting):
                    text = item.get_text().strip()
                    if not plugins.text_setting_ok(setting, text):
                        self.toast(f"{setting['label']}: not a valid value")
                        return
                    store(key, text)

                entry.connect("apply", apply)
                rows.append(entry)
        return rows

    @staticmethod
    def _secret_bound(widget: Widget, row: dict) -> str:
        if "bound" in row:
            return row["bound"]
        return "|".join(str(widget.options[name]) for name in row["bind"])

    def _secret_row(self, widget: Widget, row: dict) -> Gtk.Widget:
        """A password row; the value goes to credentials.py, never config.json."""

        from . import credentials

        entry = Adw.PasswordEntryRow()
        entry.set_show_apply_button(True)

        def title() -> None:
            current = self.selected_widget() or widget
            saved = credentials.has(current.id, row["key"], self._secret_bound(current, row))
            entry.set_title(f"{row['label']} (saved)" if saved else row["label"])

        def apply(item: Adw.PasswordEntryRow) -> None:
            current = self.selected_widget()
            if current is None:
                return
            value = item.get_text()
            try:
                credentials.put(current.id, row["key"], value, self._secret_bound(current, row))
            except OSError as exc:
                self.toast(f"Could not save the {row['label'].lower()}: {exc.strerror or exc}")
                return
            item.set_text("")
            title()
            self.toast(f"{row['label']} saved" if value else f"{row['label']} removed")
            self.canvas.queue_draw()

        entry.connect("apply", apply)
        title()
        return entry

    def _file_row(self, key: str, label: str, value: str, invalid: str | None, *, folder: bool = False) -> Gtk.Widget:
        entry = Adw.EntryRow(title=label)
        entry.set_text(value)
        entry.set_show_apply_button(True)
        entry.connect("apply", lambda item: self._set_checked_option(
            key, os.path.expanduser(item.get_text().strip()), invalid))
        button = Gtk.Button(icon_name="folder-open-symbolic" if folder else "document-open-symbolic",
                            tooltip_text="Choose a folder" if folder else "Choose a file")
        button.set_valign(Gtk.Align.CENTER)
        button.add_css_class("flat")

        def chosen(dialog: Gtk.FileDialog, result: Gio.AsyncResult) -> None:
            try:
                file = dialog.select_folder_finish(result) if folder else dialog.open_finish(result)
            except GLib.Error:
                return  # cancelled
            path = _host_path(file.get_path() or "")
            if path and self._set_checked_option(key, path, invalid):
                entry.set_text(path)

        def choose(_button: Gtk.Button) -> None:
            dialog = Gtk.FileDialog(title=label, modal=True)
            (dialog.select_folder if folder else dialog.open)(self, None, chosen)

        button.connect("clicked", choose)
        entry.add_suffix(button)
        return entry

    def _set_checked_option(self, key: str, value: Any, invalid: str | None = None) -> bool:
        widget = self.selected_widget()
        if widget is None:
            return False
        previous = widget.options.get(key)
        widget.options[key] = value
        try:
            widget.validate()
        except ConfigError as exc:
            widget.options[key] = previous
            self.toast(invalid or str(exc))
            return False
        self._commit()
        return True

    def _list_editor(self, key: str, label: str, items: list[str]) -> Gtk.Widget:
        from .model import _LIST_OPTIONS, MAX_LIST_ITEMS

        box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=6)
        caption = Gtk.Label(label=label, xalign=0)
        caption.add_css_class("caption-heading")
        box.append(caption)
        view = Gtk.TextView()
        view.set_wrap_mode(Gtk.WrapMode.WORD_CHAR)
        view.set_monospace(True)
        for side in ("left", "right", "top", "bottom"):
            getattr(view, f"set_{side}_margin")(8)
        view.get_buffer().set_text("\n".join(items))
        view.update_property([Gtk.AccessibleProperty.LABEL], [label])
        pattern = _LIST_OPTIONS[key][0]

        def changed(buffer: Gtk.TextBuffer) -> None:
            lines = buffer.get_text(buffer.get_start_iter(), buffer.get_end_iter(), False).splitlines()
            values = [line.strip() for line in lines if line.strip()]
            valid = [value for value in values if re.fullmatch(pattern, value)][:MAX_LIST_ITEMS]
            if valid != self.selected_widget().options.get(key):
                self._set_option(key, valid)

        view.get_buffer().connect("changed", changed)
        frame = Gtk.Frame()
        frame.set_child(view)
        box.append(frame)
        return box

    # -- Extended widget settings ----------------------------------------
    def _on_netperf_target(self, index: int) -> None:
        target = ("gateway", "internet", "custom")[index]
        widget = self.selected_widget()
        row = getattr(self, "_netperf_host_row", None)
        if row is not None:
            row.set_sensitive(target == "custom")
        if widget is None:
            return
        if target == "custom" and not widget.options["host"]:
            self.toast("Enter a host name, then press Enter")
            return  # wait until a host is entered
        self._set_option("target", target)

    def _on_netperf_host(self, row: Adw.EntryRow) -> None:
        widget = self.selected_widget()
        if widget is None:
            return
        host = row.get_text().strip()
        previous = dict(widget.options)
        widget.options.update(host=host, target="custom")
        try:
            widget.validate()
        except ConfigError as exc:
            widget.options = previous
            self.toast(str(exc))
            return
        self._commit()

    def _on_zones_apply(self, row: Adw.EntryRow) -> None:
        from .model import MAX_ZONES, resolve_zone

        widget = self.selected_widget()
        if widget is None:
            return
        zones, unknown = [], []
        for part in row.get_text().split(","):
            if not part.strip():
                continue
            zone = resolve_zone(part)
            (zones if zone else unknown).append(zone or part.strip())
        if unknown:
            self.toast(f"Unknown city or time zone: {', '.join(unknown)}")
            return
        if not zones:
            self.toast("Add at least one city")
            return
        if len(zones) > MAX_ZONES:
            self.toast(f"Up to {MAX_ZONES} cities fit on one card")
            return
        self._set_option("zones", zones)

    def _city_row_for(self, options: dict) -> Adw.EntryRow:
        city = Adw.EntryRow(title="City")
        city.set_text(options["location"])
        city.set_show_apply_button(True)
        city.connect("apply", self._on_city_apply)
        self._city_row = city
        return city

    # -- Weather location ------------------------------------------------
    def _on_city_apply(self, row: Adw.EntryRow) -> None:
        import threading

        from .weather import WeatherError, search

        query = row.get_text().strip()
        widget_id = self.selected_id
        if not query or widget_id is None:
            return
        row.set_sensitive(False)

        def worker() -> None:
            try:
                result: list | str = search(query)
            except WeatherError as exc:
                result = str(exc)
            GLib.idle_add(self._on_city_results, widget_id, query, result)

        threading.Thread(target=worker, name="widgetry-geocode", daemon=True).start()

    def _on_city_results(self, widget_id: str, query: str, result) -> bool:
        row = getattr(self, "_city_row", None)
        if row is not None:
            row.set_sensitive(True)
        if isinstance(result, str):
            self.toast(f"Could not look up “{query}”: {result}")
        elif not result:
            self.toast(f"No place called “{query}” was found")
        elif len(result) == 1:
            self.set_weather_place(widget_id, result[0])
        else:
            self._choose_place(widget_id, result)
        return GLib.SOURCE_REMOVE

    def _choose_place(self, widget_id: str, places: list[dict]) -> None:
        dialog = Adw.MessageDialog(
            transient_for=self, heading="Which one?",
            body="Several places match. Pick the one you mean.",
        )
        dialog.add_response("cancel", "Cancel")
        dialog.add_response("use", "Use Place")
        dialog.set_response_appearance("use", Adw.ResponseAppearance.SUGGESTED)
        dialog.set_default_response("use")
        dialog.set_close_response("cancel")
        listbox = Gtk.ListBox()
        listbox.add_css_class("boxed-list")
        for place in places:
            row = Adw.ActionRow(title=place["name"], subtitle=place["region"])
            row.set_activatable(True)
            row.place = place
            listbox.append(row)
        listbox.select_row(listbox.get_row_at_index(0))
        dialog.set_extra_child(listbox)

        def on_response(_dialog, response: str) -> None:
            selected = listbox.get_selected_row()
            if response == "use" and selected is not None:
                self.set_weather_place(widget_id, selected.place)
            dialog.destroy()

        dialog.connect("response", on_response)
        dialog.present()

    def set_weather_place(self, widget_id: str, place: dict) -> None:
        try:
            widget = self.config.get(widget_id)
        except ConfigError:
            return
        widget.options.update(
            location=place["name"][:120],
            latitude=round(float(place["latitude"]), 4),
            longitude=round(float(place["longitude"]), 4),
        )
        self._commit_async()
        if widget_id == self.selected_id:
            self._show_selected_widget()
        self.toast(f"Location set to {place.get('label', place['name'])}")

    def _on_title_changed(self, row: Adw.EntryRow) -> None:
        widget = self.selected_widget()
        if widget is None:
            return
        title = row.get_text().strip()
        if not title:
            return
        widget.title = title[:80]
        self.window_title.set_title(widget.title)
        for index in range(len(self.config.widgets)):
            list_row = self.widget_list.get_row_at_index(index)
            if list_row is not None and list_row.widget_id == widget.id:
                list_row._widget_title.set_text(widget.title)
                break
        self._commit(refresh_preview=False)

    def _on_disk_path_changed(self, row: Adw.EntryRow) -> None:
        path = row.get_text().strip()
        if path.startswith("/"):
            self._set_option("path", path)

    def _set_enabled(self, enabled: bool) -> None:
        widget = self.selected_widget()
        if widget is None:
            return
        widget.enabled = enabled
        for index in range(len(self.config.widgets)):
            row = self.widget_list.get_row_at_index(index)
            if row is not None and row.widget_id == widget.id:
                switch = row.get_child().get_last_child()
                if isinstance(switch, Gtk.Switch) and switch.get_active() != enabled:
                    switch.set_active(enabled)
                break
        self._commit()

    def _next_open_position(self, widget: Widget) -> tuple[int, int]:
        scale = self.config.appearance.scale
        area = self.canvas.work_area(widget.monitor)

        def height_of(item: Widget) -> float:
            frame_scale = getattr(self.canvas, "_frame", (0, 0, 1))[2]
            font = {**(_font_for(item) or {}),
                    "output_scale": frame_scale * scale}
            return measure(self.canvas._model(item), item.width, font)

        return next_open_position(
            widget, height_of(widget), self.config.widgets, area, scale, height_of
        )

    def _set_size(self, index: int) -> None:
        widget = self.selected_widget()
        if widget is None:
            return
        if index == 0:
            widget.size = None
        else:
            widget.size = SIZES[index - 1]
            widget.width = SIZE_WIDTHS[widget.size]
        self._commit()

    def _set_field(self, field: str, value: Any) -> None:
        widget = self.selected_widget()
        if widget is None:
            return
        previous = getattr(widget, field)
        setattr(widget, field, value)
        if field == "width" and widget.size is not None:
            widget.size = None
        if field == "anchor" and value != previous:
            widget.x, widget.y = self._next_open_position(widget)
        self._commit()

    def _set_option(self, key: str, value: Any) -> None:
        widget = self.selected_widget()
        if widget is None:
            return
        widget.options[key] = value
        self._commit()

    def _set_custom_look(self, custom: bool) -> None:
        widget = self.selected_widget()
        if widget is None:
            return
        if custom:
            widget.accent = widget.accent or self.config.appearance.accent
            if widget.opacity is None:
                widget.opacity = self.config.appearance.opacity
        else:
            widget.accent = None
            widget.opacity = None
        self._commit()
        self._show_selected_widget()

    def _set_widget_accent(self, index: int) -> None:
        widget = self.selected_widget()
        if widget is None:
            return
        widget.accent = None if index == 0 else ACCENTS[index - 1]
        self._commit()

    def _set_widget_opacity(self, value: float) -> None:
        widget = self.selected_widget()
        if widget is None:
            return
        widget.opacity = float(value)
        self._commit()

    def _set_command_argv(self, text: str) -> None:
        widget = self.selected_widget()
        if widget is None:
            return
        argv = [line for line in text.split("\n") if line.strip()]
        if not argv:
            return  # wait until there is something to approve
        widget.options["argv"] = argv[:16]
        self._commit()
        self._refresh_approval_row()

    def _refresh_approval_row(self) -> None:
        row = getattr(self, "_approval_row", None)
        widget = self.selected_widget()
        if row is None or widget is None or widget.type != "command":
            return
        from . import approvals

        argv = list(widget.options.get("argv") or [])
        approved = bool(argv) and approvals.is_approved(widget.id, argv)
        row.set_subtitle("Approved" if approved else "Not approved")

    def approve_command(self) -> None:
        widget = self.selected_widget()
        if widget is None or widget.type != "command":
            return
        argv = list(widget.options.get("argv") or [])
        if not argv:
            self.toast("Add the command and its arguments first")
            return
        from . import approvals

        dialog = Adw.MessageDialog(
            transient_for=self,
            heading="Approve this command?",
            body="It will run without a shell, with a time limit and bounded output.",
        )
        dialog.add_response("cancel", "Cancel")
        dialog.add_response("approve", "Approve")
        dialog.set_response_appearance("approve", Adw.ResponseAppearance.SUGGESTED)
        dialog.set_default_response("cancel")
        dialog.set_close_response("cancel")
        label = Gtk.Label(label=json.dumps(argv, ensure_ascii=False, indent=2), xalign=0)
        label.set_selectable(True)
        label.add_css_class("monospace")
        dialog.set_extra_child(label)

        def on_response(_dialog, response: str) -> None:
            if response == "approve":
                if approvals.approve(widget.id, argv):
                    self.toast("Command approved")
                else:
                    self.toast("Could not save the approval")
                self._refresh_approval_row()
            dialog.destroy()

        dialog.connect("response", on_response)
        dialog.present()

    def _save_store(self) -> None:
        # Serialized with the worker so a synchronous save never races one.
        with self._save_lock:
            self.store.save()
            self._last_disk_signature = self.store.signature

    def _save_store_async(self) -> None:
        """Save a snapshot off the GTK thread, coalescing rapid edits.

        Lock waits and fsync can stall for seconds on a busy or slow disk;
        neither belongs on the UI thread.
        """

        if self._save_inflight:
            self._save_pending = True
            return
        snapshot = copy.deepcopy(self.store.config)
        self._save_inflight = True

        def worker() -> None:
            error: ConfigError | None = None
            try:
                with self._save_lock:
                    self.store.save_snapshot(snapshot)
            except ConfigError as exc:
                error = exc
            except Exception as exc:  # noqa: BLE001 - never strand the queue
                error = ConfigError(f"cannot save {self.store.path}: {exc}")
            GLib.idle_add(self._save_finished, error)

        threading.Thread(target=worker, name="widgetry-save", daemon=True).start()

    def _save_finished(self, error: ConfigError | None) -> bool:
        self._save_inflight = False
        if error is not None:
            self._save_pending = False
            self._report_save_error(error)
        else:
            self._last_disk_signature = self.store.signature
            if self._save_pending:
                self._save_pending = False
                self._save_store_async()
        return False  # one-shot when used with GLib.idle_add

    def _report_save_error(self, exc: ConfigError) -> None:
        """Toast a failed save. Prefs or the CLI may have written the file
        since it was loaded: reload it rather than overwrite their change."""

        if isinstance(exc, ConfigConflict):
            self._reload_external_config(force=True, announce=False)
            self.toast("Changed elsewhere. Your last change was not saved.")
        elif isinstance(exc, ConfigBusy):
            # The in-memory change stays and is saved by the next commit.
            self.toast("Another Widgetry window is saving; try again")
        else:
            self.toast(str(exc))

    def _commit(self, *, refresh_preview: bool = True) -> bool:
        try:
            self._save_store()
        except ConfigError as exc:
            self._report_save_error(exc)
            return False
        if refresh_preview:
            self.canvas.queue_draw()
        return True

    def _commit_async(self, *, refresh_preview: bool = True) -> None:
        """Commit without blocking the GTK thread (location updates).

        Other edits keep the synchronous _commit() semantics their callers
        expect; location changes are the path that used to freeze.
        """

        self._save_store_async()
        if refresh_preview:
            self.canvas.queue_draw()

    # -- External configuration changes ---------------------------------
    def _file_signature(self) -> tuple[int, int, int, int] | None:
        try:
            info = self.store.path.stat()
        except OSError:
            return None
        return (
            info.st_dev,
            info.st_ino,
            info.st_size,
            info.st_mtime_ns,
        )

    def _start_config_watch(self) -> None:
        try:
            self.store.path.parent.mkdir(parents=True, exist_ok=True)
            self._config_monitor = Gio.File.new_for_path(
                str(self.store.path)
            ).monitor_file(Gio.FileMonitorFlags.NONE, None)
            self._config_monitor.connect(
                "changed", lambda *_args: self._schedule_config_reload()
            )
        except (OSError, GLib.Error):
            self._config_monitor = None
        self._config_poll_source = GLib.timeout_add_seconds(
            2, self._poll_config_file
        )

    def _schedule_config_reload(self) -> None:
        if self._config_reload_source:
            GLib.source_remove(self._config_reload_source)
        self._config_reload_source = GLib.timeout_add(
            180, self._run_scheduled_config_reload
        )

    def _run_scheduled_config_reload(self) -> bool:
        self._config_reload_source = 0
        self._reload_external_config()
        return GLib.SOURCE_REMOVE

    def _poll_config_file(self) -> bool:
        signature = self._file_signature()
        if signature != self._last_disk_signature:
            self._reload_external_config()
        return GLib.SOURCE_CONTINUE

    def _reload_external_config(self, *, force: bool = False, announce: bool = True) -> None:
        signature = self._file_signature()
        if signature == self._last_disk_signature and not force:
            return
        loaded = ConfigStore(self.store.path, use_starter=False).load()
        # The loaded file's own signature (fstat of what was read), so a write
        # that lands after this read is still seen as a change.
        self._last_disk_signature = loaded.signature
        self.store.signature = loaded.signature
        if loaded.load_error is not None:
            self.store.read_only = True
            self.store.load_error = loaded.load_error
            self.toast(
                "The configuration changed on disk but is invalid; "
                "saving is disabled to protect it"
            )
            return
        current = json.dumps(self.config.to_dict(), sort_keys=True)
        incoming = json.dumps(loaded.config.to_dict(), sort_keys=True)
        self.store.read_only = False
        self.store.load_error = None
        self.store.loaded_from_disk = loaded.loaded_from_disk
        if current == incoming:
            return
        self.store.config = loaded.config
        self.config = self.store.config
        self.selected_id = None
        self._refresh_list()
        if announce:
            self.toast("Configuration reloaded after an external change")

    # -- Live desktop canvas ---------------------------------------------
    def _refresh_preview(self) -> bool:
        self.canvas.tick_async()
        return GLib.SOURCE_CONTINUE

    def _select_row_for(self, widget_id: str) -> None:
        self._loading = True
        index = 0
        while (row := self.widget_list.get_row_at_index(index)) is not None:
            if row.widget_id == widget_id:
                self.widget_list.select_row(row)
                break
            index += 1
        self._loading = False

    def _on_canvas_select(self, widget_id: str) -> None:
        if widget_id == self.selected_id:
            return
        self.selected_id = widget_id
        self._select_row_for(widget_id)
        self._show_selected_widget()

    def _on_canvas_moved(self, widget_id: str, final: bool) -> None:
        if final:
            if self._drag_save_source:
                GLib.source_remove(self._drag_save_source)
                self._drag_save_source = 0
            self._commit()
            # Refresh the placement controls and sidebar with the new corner.
            self._refresh_list(widget_id)
            return
        if not self._drag_save_source:
            # Throttle saves while dragging so the desktop follows smoothly.
            self._drag_save_source = GLib.timeout_add(120, self._flush_drag_save)

    def _flush_drag_save(self) -> bool:
        self._drag_save_source = 0
        self._commit(refresh_preview=False)
        return GLib.SOURCE_REMOVE

    def place_widget_from_desktop(
        self, widget_id: str, monitor: int, anchor: str, x: int, y: int
    ) -> bool:
        """Apply a drop on the desktop itself (the extension calls this).

        The extension only moves its actor while dragging; this window remains
        the writer, so the normal validation, locking and conflict handling
        apply to the final placement.
        """
        if anchor not in ANCHORS:
            return False
        try:
            widget = self.config.get(widget_id)
            widget.monitor = int(monitor)
            widget.anchor = anchor
            widget.x = int(x)
            widget.y = int(y)
            widget.validate()
        except (ConfigError, TypeError, ValueError):
            return False
        self.selected_id = widget_id
        if not self._commit():
            return False
        self._refresh_list(widget_id)
        return True

    def resize_widget_from_desktop(self, widget_id: str, width: int, x: int, y: int) -> bool:
        """Apply a desktop resize (the extension calls this on release).

        Width is the only sizeable dimension; height stays content-driven.
        The extension restores its actor if this returns false.
        """
        try:
            widget = self.config.get(widget_id)
        except (ConfigError, TypeError, ValueError):
            return False
        previous = (widget.width, widget.x, widget.y, widget.size)
        try:
            widget.width = int(width)
            widget.x = int(x)
            widget.y = int(y)
            widget.size = None
            widget.validate()
        except (ConfigError, TypeError, ValueError):
            # Validation mutates the dataclass; do not leave an invalid
            # width behind in the live config (the canvas would draw it).
            widget.width, widget.x, widget.y, widget.size = previous
            return False
        self.selected_id = widget_id
        if not self._commit():
            # The extension rolls its actor back when we return false, so
            # the live config must not keep the refused resize either.
            try:
                current = self.config.get(widget_id)
            except ConfigError:
                current = None
            if current is widget:
                widget.width, widget.x, widget.y, widget.size = previous
            self._refresh_list(widget_id)
            self.canvas.queue_draw()
            return False
        self._refresh_list(widget_id)
        return True

    # -- Widget operations ----------------------------------------------
    def show_import_conky(self) -> None:
        dialog = Gtk.FileDialog(title="Import Conky Config")
        dialog.open(self, None, self._on_conky_file)

    def _on_conky_file(self, dialog: Gtk.FileDialog, result) -> None:
        from . import conky

        try:
            file = dialog.open_finish(result)
        except GLib.Error:
            return  # cancelled
        path = file.get_path() if file is not None else None
        if not path:
            return
        try:
            parsed = conky.parse_file(path)
            widget = Widget.create(
                "template",
                title=Path(path).stem[:80] or "Conky",
                anchor=parsed["anchor"],
                x=parsed["x"],
                y=parsed["y"],
                width=parsed["width"],
                refresh=parsed["refresh"],
                options={"template": parsed["template"], "align": "left"},
            )
            self.config.add(widget)
            self._commit()
        except (OSError, ConfigError) as exc:
            self.toast(f"Could not import Conky config: {exc}")
            return
        self.selected_id = widget.id
        self._refresh_list(widget.id)
        message = f"Imported {widget.title}"
        if parsed["warnings"]:
            message += f" ({len(parsed['warnings'])} warning(s))"
        self.toast(message)

    def show_export_layout(self) -> None:
        dialog = Gtk.FileDialog(title="Export Layout", initial_name="widgetry-layout.json")
        dialog.save(self, None, self._on_export_file)

    def _on_export_file(self, dialog: Gtk.FileDialog, result) -> None:
        from .layouts import dumps, export_bundle

        try:
            file = dialog.save_finish(result)
        except GLib.Error:
            return  # cancelled
        if file is None:
            return
        payload = dumps(export_bundle(self.config)).encode("utf-8")
        try:
            file.replace_contents(payload, None, False, Gio.FileCreateFlags.REPLACE_DESTINATION, None)
        except GLib.Error as exc:
            self.toast(f"Could not export the layout: {exc.message}")
            return
        self.toast(f"Exported {len(self.config.widgets)} widget(s), without passwords or local files")

    def show_import_layout(self) -> None:
        dialog = Gtk.FileDialog(title="Import Layout")
        dialog.open(self, None, self._on_import_layout_file)

    def _on_import_layout_file(self, dialog: Gtk.FileDialog, result) -> None:
        from .layouts import MAX_BUNDLE_BYTES, parse_bundle

        try:
            file = dialog.open_finish(result)
        except GLib.Error:
            return  # cancelled
        if file is None:
            return
        try:
            _ok, payload, _etag = file.load_contents(None)
            if len(payload) > MAX_BUNDLE_BYTES:
                raise ValidationError("the file is too large")
            bundle = parse_bundle(json.loads(bytes(payload).decode("utf-8")))
        except (GLib.Error, UnicodeDecodeError, json.JSONDecodeError, ConfigError) as exc:
            self.toast(f"Could not read the layout: {getattr(exc, 'message', exc)}")
            return
        ask = Adw.MessageDialog(
            transient_for=self,
            heading="Import Layout",
            body=f"The file has {len(bundle.widgets)} widget(s). Add them to this layout, "
                 "or replace this layout and its appearance?",
        )
        ask.add_response("cancel", "Cancel")
        ask.add_response("replace", "Replace")
        ask.add_response("add", "Add Widgets")
        ask.set_response_appearance("replace", Adw.ResponseAppearance.DESTRUCTIVE)
        ask.set_response_appearance("add", Adw.ResponseAppearance.SUGGESTED)
        ask.set_default_response("add")
        ask.set_close_response("cancel")
        ask.connect("response", lambda _dialog, response: self._import_layout(bundle, response))
        ask.present()

    def _import_layout(self, bundle, response: str) -> None:
        from .layouts import import_bundle

        if response not in ("add", "replace"):
            return
        widgets, appearance = list(self.config.widgets), self.config.appearance
        try:
            notes = import_bundle(self.config, bundle, replace=response == "replace")
        except ConfigError as exc:
            self.config.widgets, self.config.appearance = widgets, appearance
            self.toast(f"Could not import the layout: {exc}")
            return
        if not self._commit():
            return
        kept = {widget.id for widget in self.config.widgets}
        for widget in widgets:
            if widget.id not in kept:
                self._forget_secrets(widget.id)
        if self.selected_id not in kept:
            self.selected_id = self.config.widgets[0].id if self.config.widgets else None
        self._refresh_list(self.selected_id)
        message = f"Imported {len(bundle.widgets)} widget(s)"
        if notes:
            message += f"; {len(notes)} need a local file or command"
        self.toast(message)

    def show_add_dialog(self) -> None:
        from .gallery import CATEGORIES, gather_signals, search, suggest

        dialog = Adw.Window(transient_for=self, modal=True, title="Add a Widget",
                            default_width=820, default_height=620)
        self._gallery = dialog
        toolbar = Adw.ToolbarView()
        header = Adw.HeaderBar()
        entry = Gtk.SearchEntry(placeholder_text="Search widgets", hexpand=True)
        entry.update_property([Gtk.AccessibleProperty.LABEL], ["Search widgets"])
        header.set_title_widget(entry)
        toolbar.add_top_bar(header)

        page = Adw.PreferencesPage(hexpand=True)
        rows: dict[str, list[Adw.ActionRow]] = {}
        groups: list[tuple[Adw.PreferencesGroup, list[str]]] = []
        state = {"kind": None}

        preview = Gtk.DrawingArea(content_width=300, content_height=240, valign=Gtk.Align.START)
        name = Gtk.Label(xalign=0, wrap=True, css_classes=["title-3"])
        about = Gtk.Label(xalign=0, wrap=True, css_classes=["dim-label"])
        add_button = Gtk.Button(label="Add Widget", css_classes=["suggested-action", "pill"],
                                halign=Gtk.Align.START, sensitive=False)
        side = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=12, width_request=332,
                       margin_top=18, margin_bottom=18, margin_start=6, margin_end=18)
        for item in (preview, name, about, add_button):
            side.append(item)

        def add(kind: str) -> None:
            dialog.close()
            self.add_widget(kind)

        def show(kind: str) -> None:
            state["kind"] = kind
            info = WIDGET_TYPES[kind]
            name.set_label(info["name"])
            about.set_label(info["description"])
            add_button.set_sensitive(True)
            preview.queue_draw()

        def draw(_area, cr, width: int, _height: int) -> None:
            kind = state["kind"]
            if kind is None:
                return
            height = self._draw_preview(cr, kind, width)
            if height and preview.get_content_height() != height:
                GLib.idle_add(lambda: preview.set_content_height(height) or False)

        preview.set_draw_func(draw)
        add_button.connect("clicked", lambda _button: state["kind"] and add(state["kind"]))

        def make_row(kind: str, subtitle: str | None = None) -> Adw.ActionRow:
            info = WIDGET_TYPES[kind]
            row = Adw.ActionRow(title=info["name"], subtitle=subtitle or info["description"],
                                activatable=True, use_markup=False)
            row.add_prefix(Gtk.Image.new_from_icon_name(info["icon"]))
            plus = Gtk.Button(icon_name="list-add-symbolic", valign=Gtk.Align.CENTER,
                              css_classes=["flat"], tooltip_text=f"Add {info['name']}")
            plus.update_property([Gtk.AccessibleProperty.LABEL], [f"Add {info['name']}"])
            plus.connect("clicked", lambda _button: add(kind))
            row.add_suffix(plus)
            row.connect("activated", lambda _row: show(kind))
            rows.setdefault(kind, []).append(row)
            return row

        existing = [widget.type for widget in self.config.widgets]
        try:
            apps = [app.get_id() for app in Gio.AppInfo.get_all() if app.get_id()]
        except GLib.Error:
            apps = []
        picks = suggest(gather_signals(apps), existing)
        suggested = Adw.PreferencesGroup(title="Suggested for You")
        for kind, reason in picks:
            suggested.add(make_row(kind, reason))
        if picks:
            page.add(suggested)
        for _category, label, types in CATEGORIES:
            group = Adw.PreferencesGroup(title=GLib.markup_escape_text(label))
            for kind in types:
                group.add(make_row(kind))
            page.add(group)
            groups.append((group, types))

        empty = Adw.StatusPage(icon_name="edit-find-symbolic", title="No Widgets Found",
                               description="Try another word, such as weather, music or disk.",
                               visible=False, vexpand=True)

        def on_search(_entry) -> None:
            query = entry.get_text()
            found = set(search(query))
            for kind, items in rows.items():
                for row in items:
                    row.set_visible(kind in found)
            suggested.set_visible(not query.strip() and bool(picks))
            for group, types in groups:
                group.set_visible(any(kind in found for kind in types))
            page.set_visible(bool(found))
            empty.set_visible(not found)

        entry.connect("search-changed", on_search)

        def on_activate(_entry) -> None:
            found = search(entry.get_text())
            if found and entry.get_text().strip():
                add(found[0])

        entry.connect("activate", on_activate)

        body = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL)
        lists = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, hexpand=True)
        lists.append(page)
        lists.append(empty)
        body.append(lists)
        body.append(Gtk.Separator(orientation=Gtk.Orientation.VERTICAL))
        body.append(side)
        toolbar.set_content(body)
        dialog.set_content(toolbar)
        first = picks[0][0] if picks else CATEGORIES[0][2][0]
        show(first)
        dialog.connect("close-request", lambda _window: setattr(self, "_gallery", None) or False)
        dialog.present()
        entry.grab_focus()

    # Data a gallery preview may show: local readings only. Types that would
    # go online or run something show their empty state instead.
    _PREVIEW_OFFLINE = {"weather", "wind", "netperf", "command", "updates", "devices"}

    def _draw_preview(self, cr, kind: str, width: int) -> int:
        """Draws `kind` as it would look with this layout's appearance;
        returns the height it needs."""
        from datetime import datetime as _datetime

        from . import livecards
        from .render import draw_card, high_contrast, palette_for, view_model

        widget = Widget.create(kind)
        widget.width = min(widget.width, width - 2 * 16)
        canvas = self.canvas
        offline = kind in self._PREVIEW_OFFLINE or kind in livecards.TYPES
        try:
            model = view_model(
                widget, canvas.snapshot, canvas.history, _datetime.now(),
                clock_format=canvas._clock_format(), weather=None,
                data=None if offline else canvas._data(widget),
            )
        except Exception:  # noqa: BLE001 - a preview must never break the dialog
            return 0
        colors = palette_for(widget, self.config.appearance, canvas._dark())
        if canvas._high_contrast():
            colors = high_contrast(colors)
        cr.translate(16, 12)
        return int(draw_card(cr, model, widget.width, colors)) + 24

    def add_widget(self, kind: str) -> None:
        if self.store.read_only:
            self.toast("The configuration is read-only; fix it before adding widgets")
            return
        try:
            widget = Widget.create(kind)
            widget.x, widget.y = self._next_open_position(widget)
            self.config.add(widget)
            self._save_store()
        except ConfigError as exc:
            self._report_save_error(exc)
            return
        self.selected_id = widget.id
        self._refresh_list(widget.id)
        self.toast(f"Added {widget.title}")

    @staticmethod
    def _forget_secrets(widget_id: str) -> None:
        from . import credentials

        try:
            credentials.forget(widget_id)
        except OSError:
            pass  # nothing stored, or the file is unreadable: nothing to leak either way

    def remove_selected(self) -> None:
        widget = self.selected_widget()
        if widget is None:
            return
        dialog = Adw.MessageDialog(
            transient_for=self,
            heading="Remove Widget?",
            body=f"“{widget.title}” will be removed from your desktop.",
        )
        dialog.add_response("cancel", "Cancel")
        dialog.add_response("remove", "Remove")
        dialog.set_response_appearance(
            "remove", Adw.ResponseAppearance.DESTRUCTIVE
        )
        dialog.set_default_response("cancel")
        dialog.set_close_response("cancel")

        def on_response(_dialog: Adw.MessageDialog, response: str) -> None:
            if response == "remove":
                self.config.remove(widget.id)
                self._forget_secrets(widget.id)
                self.selected_id = None
                try:
                    self._save_store()
                except ConfigError as exc:
                    self._report_save_error(exc)
                self._refresh_list()
            dialog.destroy()

        dialog.connect("response", on_response)
        dialog.present()

    def move_selected(self, offset: int) -> None:
        widget = self.selected_widget()
        if widget is None:
            return
        self.config.move(widget.id, offset)
        try:
            self._save_store()
        except ConfigError as exc:
            self._report_save_error(exc)
            return
        self._refresh_list(widget.id)

    def apply_preset(self, name: str) -> None:
        dialog = Adw.MessageDialog(
            transient_for=self,
            heading=f"Apply the {name.title()} preset?",
            body="This replaces the current widget layout. Your appearance settings stay the same.",
        )
        dialog.add_response("cancel", "Cancel")
        dialog.add_response("apply", "Apply Preset")
        dialog.set_response_appearance("apply", Adw.ResponseAppearance.SUGGESTED)
        dialog.set_default_response("cancel")
        dialog.set_close_response("cancel")

        def on_response(_dialog: Adw.MessageDialog, response: str) -> None:
            if response == "apply":
                try:
                    self.store.replace_with_preset(name)
                    self._last_disk_signature = self.store.signature
                except ConfigError as exc:
                    self._report_save_error(exc)
                else:
                    self.config = self.store.config
                    self.selected_id = None
                    self._refresh_list()
                    self.toast(f"Applied the {name} preset")
            dialog.destroy()

        dialog.connect("response", on_response)
        dialog.present()

    # -- Appearance ------------------------------------------------------
    def show_appearance(self) -> None:
        dialog = Adw.MessageDialog(
            transient_for=self,
            heading="Appearance",
            body="These settings apply to every widget on the desktop.",
        )
        dialog.add_response("close", "Done")
        dialog.set_default_response("close")
        dialog.set_close_response("close")
        box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=12)
        group = Adw.PreferencesGroup()
        appearance = self.config.appearance
        group.add(
            self._combo_row(
                "Theme",
                ["Follow system", "Light", "Dark", "Transparent"],
                THEMES.index(appearance.theme),
                lambda index: self._set_appearance("theme", THEMES[index]),
            )
        )
        group.add(
            self._combo_row(
                "Accent",
                [accent.title() for accent in ACCENTS],
                ACCENTS.index(appearance.accent),
                lambda index: self._set_appearance("accent", ACCENTS[index]),
            )
        )
        group.add(
            self._spin_row(
                "Scale", 0.75, 2.0, 0.05, appearance.scale,
                lambda value: self._set_appearance("scale", round(value, 2)),
                digits=2,
            )
        )
        group.add(
            self._spin_row(
                "Opacity", 0.25, 1.0, 0.05, appearance.opacity,
                lambda value: self._set_appearance("opacity", round(value, 2)),
                digits=2,
            )
        )
        group.add(
            self._switch_row(
                "Frosted glass", appearance.blur,
                lambda value: self._set_appearance("blur", value),
            )
        )
        power = self._switch_row(
            "Save power", appearance.power_saving,
            lambda value: self._set_appearance("power_saving", value),
        )
        power.set_subtitle("Update less often on battery; pause while idle or under a fullscreen app")
        group.add(power)
        box.append(group)
        dialog.set_extra_child(box)
        dialog.connect("response", lambda d, _r: d.destroy())
        dialog.present()

    def _set_appearance(self, key: str, value: Any) -> None:
        setattr(self.config.appearance, key, value)
        self._commit()

    # -- Extension integration ------------------------------------------
    def _extension_state(self) -> str:
        from . import shell

        return shell.state()

    def _update_extension_banner(self) -> None:
        from . import shell

        state = self._extension_state()
        self.banner.set_revealed(state != "active")
        self.banner.set_button_label("")
        self._banner_action = ""
        if state == "active":
            return
        messages = {
            "disabled": ("Desktop widgets are installed but turned off.", "Enable", "enable"),
            "pending": ("Desktop widgets are installed. Enable them, then log out and back in once.",
                        "Enable", "enable"),
            "queued": ("Desktop widgets will start after you log out and back in.", "", ""),
            "enabled": ("Desktop widgets are enabled. Log out and back in to start them.", "", ""),
            "not-installed": ("The desktop part of Widgetry is not installed.", "Setup Help", "help"),
            "missing-tool": ("GNOME extension tools are unavailable; desktop widgets cannot run yet.", "", ""),
        }
        if state in ("not-installed", "missing-tool") and \
                shell.bundled_extension_path() is not None:
            title, label, action = (
                "The desktop extension is not installed.", "Install", "install"
            )
        else:
            title, label, action = messages.get(
                state, ("Could not tell whether desktop widgets are running.", "Retry", "retry"))
        self.banner.set_title(title)
        self.banner.set_button_label(label)
        self._banner_action = action

    def _on_banner_clicked(self, _banner: Adw.Banner) -> None:
        from . import shell

        if self._banner_action == "enable":
            result = shell.enable()
            if result == "queued":
                self.toast("Desktop widgets will start after you log out and back in")
            elif result == "pending":
                self.toast("Log out and back in, then choose Enable again")
            elif result == "failed":
                self.toast("Could not enable desktop widgets")
            self._update_extension_banner()
        elif self._banner_action == "install":
            installed, message = shell.install_extension()
            if installed:
                self.toast("Desktop extension installed. Log out and back in, then choose Enable.")
            else:
                self.toast(f"Could not install the desktop extension: {message}")
            self._update_extension_banner()
        elif self._banner_action == "retry":
            self._update_extension_banner()
        elif self._banner_action == "help":
            dialog = Adw.MessageDialog(
                transient_for=self,
                heading="Set Up Desktop Widgets",
                body=(
                    "Install the widgetry package for your distribution, or run "
                    "./install.sh from a Widgetry checkout. Then log out and back "
                    "in once so GNOME Shell can find the desktop extension, and "
                    "choose Enable here."
                ),
            )
            dialog.add_response("close", "Close")
            dialog.set_close_response("close")
            dialog.connect("response", lambda d, _r: d.destroy())
            dialog.present()

    # -- Miscellaneous ---------------------------------------------------
    def open_config_folder(self) -> None:
        folder = self.store.path.parent
        try:
            folder.mkdir(parents=True, exist_ok=True)
            Gio.AppInfo.launch_default_for_uri(folder.as_uri(), None)
        except (OSError, GLib.Error) as exc:
            self.toast(f"Could not open the config folder: {exc}")

    def show_about(self) -> None:
        about = Adw.AboutWindow(
            transient_for=self,
            application_name=APP_NAME,
            application_icon="io.github.brent_holden.Widgetry",
            version=__version__,
            developer_name="Widgetry contributors",
            comments="Friendly, configurable desktop widgets for Fedora and GNOME.",
            website="https://github.com/brent-holden/widgetry",
            issue_url="https://github.com/brent-holden/widgetry/issues",
            license_type=Gtk.License.MIT_X11,
        )
        about.present()

    def toast(self, message: str) -> None:
        self.toast_overlay.add_toast(Adw.Toast.new(message))

    def _on_close_request(self, _window: Gtk.Window) -> bool:
        if self._preview_source:
            GLib.source_remove(self._preview_source)
            self._preview_source = 0
        if self._drag_save_source:
            GLib.source_remove(self._drag_save_source)
            self._drag_save_source = 0
            self._commit(refresh_preview=False)
        if self._config_poll_source:
            GLib.source_remove(self._config_poll_source)
            self._config_poll_source = 0
        if self._config_reload_source:
            GLib.source_remove(self._config_reload_source)
            self._config_reload_source = 0
        if self._config_monitor is not None:
            self._config_monitor.cancel()
            self._config_monitor = None
        return False