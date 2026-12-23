# Widgetry implementation plan

## Goal

Build a friendly Fedora/GNOME successor to the old desktop-widget workflow:
add useful widgets without editing a configuration file, then see changes on
the real desktop immediately.

## Architecture decision

GNOME on Wayland intentionally prevents ordinary clients from positioning
windows on the desktop background. Widgetry therefore has two parts:

1. **GTK4/libadwaita editor (`widgetry`)** — the only normal configuration
   writer. It provides a widget catalog, placement controls, live preview,
   appearance settings, presets, and a CLI.
2. **GNOME Shell extension (`widgetry@brent-holden.github.io`)** — a read-only
   renderer in the background actor. It reads the same versioned JSON file,
   watches it for changes, and draws widgets below application windows.

There is no always-running Python daemon. GNOME Shell loads the renderer, and
the editor can be closed after configuration.

## Delivered in 0.1.0

- [x] Versioned, atomic JSON configuration under XDG_CONFIG_HOME.
- [x] Clock, CPU, memory, disk, network, battery, temperature, uptime, system,
      note, and offline daily-fact widgets.
- [x] Per-widget display, corner, margins, width, refresh interval, enable
      switch, title, and type-specific options.
- [x] Global theme, accent, scale, and opacity.
- [x] Starter, minimal, and system-monitoring presets.
- [x] GTK4/libadwaita editor with live preview.
- [x] GNOME Shell extension for GNOME 46–51, including multi-monitor placement.
- [x] CLI: `list`, `add`, `remove`, `set`, `move`, `preset`, `snapshot`,
      `validate`, and `path`.
- [x] User-local installer and extension management script.
- [x] Unit tests for schema, persistence, parsing, statistics, CLI, metadata,
      and JavaScript syntax.
- [x] Headless GTK smoke test.

## Delivered in the visual refresh

- [x] Cairo-drawn cards shared by the editor and the extension
      (`widgetry/render.py` and `gnome-extension/render.js`): ring gauges,
      one-minute history sparklines, threshold colors, large tabular figures,
      soft shadows, and light/dark/transparent styles.
- [x] Drag-to-place desktop canvas with the user's wallpaper, hit-testing,
      on-screen clamping, grid snapping, and nearest-corner re-anchoring.
- [x] Clock follows GNOME's 12/24-hour setting when set to automatic.
- [x] Screenshots captured from a headless GNOME Shell 51 session.

## Delivered in the weather and glass update

- [x] Weather widget backed by Open-Meteo (no key or account): city search,
      current conditions, today's range, three-day forecast, hand-drawn
      icons, locale-aware units, a 15-minute shared cache, stale-data
      fallback, and a 5-minute retry back-off.
- [x] Privacy: only the chosen city's name (once) and coordinates are sent;
      no IP geolocation; generic user agent.
- [x] Frosted-glass cards. GNOME 51's `Shell.BlurEffect` cannot round its
      corners and the shell no longer exposes a GLSL effect, so Widgetry
      blurs the wallpaper itself (decoded off the main thread at 160 px,
      softened with three box-blur passes) and draws it inside each card's
      rounded shape. Follows GNOME's zoom/scaled/centered/none options and
      light/dark wallpaper variants.
- [x] CLI: `weather search`, `weather show`, and `add weather --city`.

## Delivered in the widget expansion (0.3.0)

- [x] Network Performance: ping latency, jitter, loss, and quality to the
      router, 1.1.1.1, or a validated custom host.
- [x] Now Playing (MPRIS, local album art only), Calendar (GNOME Shell's own
      event list, never the shared calendar-server range), Top Processes,
      GPU (Intel/AMD sysfs, NVIDIA via nvidia-smi), World Clock, CPU Cores,
      Disk Activity, Sun & Moon (offline astronomy), Device Batteries (UPower),
      and Updates (cache-only dnf5 and per-remote Flatpak).
- [x] Shared "list" layout plus custom latency, media, calendar, sky, and
      cores layouts in both renderers; Python/JavaScript parity tests.
- [x] Editor settings for every new widget; city search shared with weather.

## Delivered in native packaging (0.3.1)

- [x] RPM (Fedora), DEB (Ubuntu), and Arch packages built from one
      `packaging/stage.sh` layout; the extension installs system-wide and is
      never enabled by the package.
- [x] The editor recognises a package-installed extension that GNOME Shell has
      not loaded yet and queues it for the next login with one click.
- [x] Updates reads apt and pacman caches as well as dnf.
- [x] CI builds all three packages and install-tests each on a clean system;
      a release workflow attaches them to GitHub Releases.

## Deliberately deferred

- Resize handles (width is set in the form today).
- Stocks, mail, RSS, and other network-backed widgets.
- Arbitrary shell-command widgets (they need a careful trust/sandbox design).
- Per-widget fonts and custom CSS.
- Flatpak packaging (a Shell extension cannot be delivered inside a Flatpak
  sandbox) and an extensions.gnome.org listing.
- Importing Conky configuration files.

## Verification

Run `tests/headless.sh` for the hermetic suite and GTK smoke test, or
`python3 -m pytest` for the non-display tests. `scripts/verify.sh` also checks
installer syntax and desktop/AppStream metadata when the Fedora tools are
installed.

Manual checks that require a real GNOME/Wayland session are recorded in the
README and [docs/manual-tests.md](docs/manual-tests.md).