"""GTK4/libadwaita application entry point."""

from __future__ import annotations

import gi

gi.require_version("Gtk", "4.0")
gi.require_version("Adw", "1")

from gi.repository import Adw, Gio, GLib, Gtk

from . import APP_ID, APP_NAME
from .model import ConfigStore
from .window import WidgetryWindow


class WidgetryApplication(Adw.Application):
    def __init__(self, config_path: str | None = None):
        super().__init__(
            application_id=APP_ID,
            flags=Gio.ApplicationFlags.DEFAULT_FLAGS,
        )
        self.store = ConfigStore(config_path).load()
        self.window: WidgetryWindow | None = None
        self.connect("activate", self._on_activate)

    def _on_activate(self, _application: Adw.Application) -> None:
        if self.window is None:
            self.window = WidgetryWindow(application=self, store=self.store)
        self.window.present()


def run_gui(config_path: str | None = None) -> int:
    GLib.set_prgname(APP_ID)
    GLib.set_application_name(APP_NAME)
    Gtk.Window.set_default_icon_name(APP_ID)
    app = WidgetryApplication(config_path)
    return app.run(None)