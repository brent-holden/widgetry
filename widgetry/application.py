"""GTK4/libadwaita application entry point."""

from __future__ import annotations

import gi

gi.require_version("Gtk", "4.0")
gi.require_version("Adw", "1")

from gi.repository import Adw, Gio, GLib, Gtk

from . import APP_ID, APP_NAME
from .model import ConfigStore
from .window import WidgetryWindow

CONFIGURATOR_PATH = "/io/github/brent_holden/Widgetry/Configurator"
CONFIGURATOR_INTERFACE = "io.github.brent_holden.Widgetry.Configurator"
CONFIGURATOR_XML = f"""
<node>
  <interface name="{CONFIGURATOR_INTERFACE}">
    <method name="PlaceWidget">
      <arg type="s" name="widget_id" direction="in"/>
      <arg type="i" name="monitor" direction="in"/>
      <arg type="s" name="anchor" direction="in"/>
      <arg type="i" name="x" direction="in"/>
      <arg type="i" name="y" direction="in"/>
      <arg type="b" name="saved" direction="out"/>
    </method>
    <method name="ResizeWidget">
      <arg type="s" name="widget_id" direction="in"/>
      <arg type="i" name="width" direction="in"/>
      <arg type="i" name="x" direction="in"/>
      <arg type="i" name="y" direction="in"/>
      <arg type="b" name="saved" direction="out"/>
    </method>
  </interface>
</node>
"""


class WidgetryApplication(Adw.Application):
    def __init__(self, config_path: str | None = None):
        super().__init__(
            application_id=APP_ID,
            flags=Gio.ApplicationFlags.DEFAULT_FLAGS,
        )
        self.store = ConfigStore(config_path).load()
        self.window: WidgetryWindow | None = None
        self._configurator_registration = 0
        self.connect("startup", self._on_startup)
        self.connect("activate", self._on_activate)
        self.connect("shutdown", self._on_shutdown)

    def _on_startup(self, _application: Adw.Application) -> None:
        # The extension watches our application name: while it is owned, the
        # desktop widgets are draggable and drops come back through this object.
        connection = self.get_dbus_connection()
        if connection is None:
            return
        info = Gio.DBusNodeInfo.new_for_xml(CONFIGURATOR_XML)
        self._configurator_registration = connection.register_object(
            CONFIGURATOR_PATH,
            info.interfaces[0],
            self._on_configurator_call,
            None,
            None,
        )

    def _on_shutdown(self, _application: Adw.Application) -> None:
        connection = self.get_dbus_connection()
        if connection is not None and self._configurator_registration:
            connection.unregister_object(self._configurator_registration)
            self._configurator_registration = 0

    def _on_configurator_call(
        self,
        _connection: Gio.DBusConnection,
        _sender: str,
        _path: str,
        _interface: str,
        method: str,
        parameters: GLib.Variant,
        invocation: Gio.DBusMethodInvocation,
    ) -> None:
        if method == "PlaceWidget":
            widget_id, monitor, anchor, x, y = parameters.unpack()
            apply = lambda window: window.place_widget_from_desktop(  # noqa: E731
                widget_id, monitor, anchor, x, y
            )
            failure = "place"
        elif method == "ResizeWidget":
            widget_id, width, x, y = parameters.unpack()
            apply = lambda window: window.resize_widget_from_desktop(  # noqa: E731
                widget_id, width, x, y
            )
            failure = "resize"
        else:
            invocation.return_dbus_error(
                "org.freedesktop.DBus.Error.UnknownMethod", f"No such method: {method}"
            )
            return
        saved = False
        try:
            window = self.window or self.get_active_window()
            saved = bool(window is not None and apply(window))
        except Exception as exc:  # noqa: BLE001 - report over D-Bus, never crash
            print(f"Widgetry: could not {failure} {widget_id}: {exc}")
        invocation.return_value(GLib.Variant("(b)", (saved,)))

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