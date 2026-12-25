// The configurator's small D-Bus surface. The extension watches these names
// to know when desktop widgets may be dragged, and sends a drop back to the
// editor that is open; the extension itself never writes the configuration.

export const CONFIGURATOR_APP_ID = 'io.github.brent_holden.Widgetry';
export const CONFIGURATOR_PREFS_NAME = 'io.github.brent_holden.Widgetry.Configurator';
export const CONFIGURATOR_PATH = '/io/github/brent_holden/Widgetry/Configurator';
export const CONFIGURATOR_INTERFACE = 'io.github.brent_holden.Widgetry.Configurator';

export const CONFIGURATOR_XML = `<node>
  <interface name="${CONFIGURATOR_INTERFACE}">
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
</node>`;