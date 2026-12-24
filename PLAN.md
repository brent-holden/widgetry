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
- [x] Direct desktop dragging while the app or Settings window is open, with
      drops sent back to the editor for validated, conflict-safe saving.
- [x] Per-widget accent and opacity overrides, inheriting the global
      Appearance values by default.
- [x] Vertical auto-stacking for new widgets and corner changes, plus a
      visible alignment grid while dragging in the preview.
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
- [x] Local Flatpak build (`packaging/build-flatpak.sh`) with shared
      config/cache and scoped install/enable of its own user extension.

## In progress: 0b-1 (on `main`, unreleased)

The extension gains its own Settings window (`prefs.js`, `prefs/`), built on
a shared scene (`lib/scene.js`) and a conflict-safe writer (`lib/store.js`).
The Python editor and command line stay, made safe to use next to it. No
release, tag or version change; see [docs/PARITY_PLAN.md](docs/PARITY_PLAN.md)
section 5 for 0b-1b (city search, album art in the preview) and 0b-2 (GJS
command line, packaging, retiring Python).

- [x] Install manifest (`packaging/extension-files.txt`) used by every install path.
- [x] `lib/store.js`: lock file, fresh read, replay, stamp-checked write.
- [x] Python editor and CLI: the same lock, `fstat` signatures, conflict toasts.
- [x] `lib/scene.js`, `lib/calendar-copy.js`, `lib/zones.js`, `lib/optionspec.js`.
- [x] Settings window: canvas, list, forms for all 23 types, presets,
      appearance, outside-change reload, read-only and "widgets are off"
      banners, teardown under the prefs host's 2 s exit.
- [x] 0b-1b: city search in the Weather and Sun & Moon forms (matching
      `weather.py`), and album art in the Settings preview (`lib/art.js`).
- [x] Tests: the real prefs host smoke test (GNOME 51 locally and GNOME 46 in an
      Ubuntu 24.04 job) and a Settings step in the headless Shell harness.

## Delivered in the extension core (Phase 0a)

See [docs/PARITY_PLAN.md](docs/PARITY_PLAN.md) (and the review it answers,
[docs/PARITY_PLAN_REVIEW.md](docs/PARITY_PLAN_REVIEW.md)) for the reasoning
and for the next phases: 0b (preferences inside the extension, a GJS command
line, packaging, retiring the Python editor) and 1 (a Command widget).

- [x] The extension is split into `lib/` (no GNOME Shell imports, shareable
      with a future preferences window) and `shell/`, with an import-boundary
      test. Packaging and `widgetry-extension.sh` install the tree.
- [x] `normalizeConfig` drops widgets with invalid ids (the editor's rule) and
      duplicate ids. The schema stays at version 1. A strict `validateConfig`
      agrees with `model.py` on a 77-config corpus.
- [x] Golden view models: 105 cases over all 23 widget types, generated from
      the Python editor, which the extension must match. This found and fixed
      rounding differences (Python rounds ties to even), a different Daily
      Discovery list, and a World Clock that ignored the given time.
- [x] Nothing waits for the disk on GNOME Shell's main loop: asynchronous
      reads of only the files enabled widgets need, one chosen thermal zone,
      single-flight disk queries (safe on hung NFS mounts), batched process
      scans, a memory-only weather lookup, and an asynchronous config reload.
      Moving a widget no longer rebuilds the desktop, and card updates are
      spread over ticks. `WIDGETRY_DEBUG_TIMING` reports slow callbacks.
- [x] `disable()` kills running subprocesses and never spawns new ones;
      `WIDGETRY_NO_HOST_ACCESS` is honoured in the extension too.
- [x] The calendar copy for the editor moved to `$XDG_RUNTIME_DIR`; the
      weather cache directory is private.
- [x] A sleeping AMD GPU is reported as asleep instead of being woken.
- [x] `scripts/make-zip.sh` builds the extensions.gnome.org zip, checked
      against an allow-list.
- [x] A headless GNOME Shell harness runs the extension from its zip in CI.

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
`python3 -m pytest` for the non-display tests (including the GJS unit tests
and the golden view models). `tests/shell/run.sh` runs the extension in a
private headless GNOME Shell. `scripts/verify.sh` runs both and also checks
installer syntax and desktop/AppStream metadata when the Fedora tools are
installed.

Manual checks that require a real GNOME/Wayland session are recorded in the
README and [docs/manual-tests.md](docs/manual-tests.md).