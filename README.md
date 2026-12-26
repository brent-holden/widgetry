# Widgetry

**Friendly, configurable desktop widgets for Fedora and GNOME.**

Widgetry is a new take on the old Conky/gDesklets idea: useful information on
the desktop, but with a visual Settings window instead of a configuration
language. Add a widget, drag it where you want it on a live picture of your
desktop, and watch it move on the real desktop as you drag.

![Widgetry on a GNOME 51 desktop, dark style](docs/desktop-dark.jpg)

## Install

**Widgetry is a GNOME Shell extension** for GNOME 46–51. The easiest install is
one command:

```bash
curl -fsSL https://brent-holden.github.io/widgetry/install.sh | bash
```

It downloads the latest release zip, installs it for your user, and enables
it. No `sudo`, Flatpak, or package manager. If this is your first install,
log out and back in once when the installer finishes so GNOME Shell can load
it; then open **Settings** from the Extensions app.

Prefer to install by hand? Download
`widgetry@brent-holden.github.io.shell-extension.zip` from the
[latest GitHub release](https://github.com/brent-holden/widgetry/releases),
then run:

```bash
gnome-extensions install --force widgetry@brent-holden.github.io.shell-extension.zip
gnome-extensions enable widgetry@brent-holden.github.io
gnome-extensions prefs widgetry@brent-holden.github.io
```

On a first manual install, log out and back in before the `enable` and `prefs`
commands. An [extensions.gnome.org](https://extensions.gnome.org/) listing is
planned once the review is complete.

Requirements: GNOME 46–51. Some widgets use optional system tools: Network
Performance uses `ping` (iputils), Device Batteries uses UPower, and Updates
counts dnf, apt, or pacman updates plus Flatpak apps when those are installed.

## Upgrading from 0.9 or earlier

Version 1.0 is extension-only. The CLI, the Python editor, the RPM, DEB and
Arch packages, and the old Flatpak are retired. Settings no longer
exports/imports layout bundles or imports Conky configs. Remove the old
installation first:

- **Flatpak:**
  `curl -fsSL https://brent-holden.github.io/widgetry/install.sh | bash -s -- --uninstall`,
  or `flatpak uninstall --user io.github.brent_holden.Widgetry`.
- **Packages:** `sudo dnf remove widgetry`, `sudo apt remove widgetry`, or
  `sudo pacman -R widgetry`.
- **Checkout installs:** run `./install.sh --uninstall` from a v0.9.0
  checkout.

Then run the one-command installer above. Your configuration
(`~/.config/widgetry/config.json`), secrets and plugins are untouched. A
per-user extension install overrides a package's system-wide copy.

It is not a Conky skin or a port. It is a separate, smaller project with a
visual-first design.

## Why not just Conky?

Conky is far more flexible, and it remains the better choice if you want to
script arbitrary output. Widgetry aims to be better at the common case:

| | Conky | Widgetry |
|---|---|---|
| Setup | Write a Lua/text config, restart to test | Pick widgets from a catalog |
| Placement | Pixel offsets in a file | Drag on a live preview of your desktop |
| Looks out of the box | Plain text unless you find or write a theme | Frosted-glass cards, ring gauges, history sparklines, drawn weather icons, GNOME light/dark |
| Wayland/GNOME | Runs as a separate window; desktop placement varies by compositor | Drawn by GNOME Shell below your windows |
| Changes | Edit, save, reload | Apply instantly |

Every screenshot here comes from the real extension running headless (GNOME
Shell 51 for the desktop, GNOME's own preferences host for Settings), not a
mockup.

| Light style | Settings |
|---|---|
| ![Light style](docs/desktop-light.jpg) | ![Settings with draggable desktop preview](docs/settings.png) |

## What it can show

Forty-eight widgets, plus community plugins:

![Eleven more widgets on GNOME Shell 51](docs/more-widgets-dark.jpg)

**Time and place**

- Clock and date
- World clock: several cities with day/night markers and offsets
- Calendar: a month view with event markers, plus your upcoming events
- Sun & Moon: sunrise, sunset, daylight, and the moon phase, calculated offline
- Weather: current conditions, today's high and low, and a three-day forecast;
  click it to open the full forecast for your city on [yr.no](https://www.yr.no)
- Wind: current speed and gusts, a compass showing where the wind blows,
  the strongest wind and gusts in the next 24 hours, and an hourly forecast;
  click it for a live wind map on [Windy](https://www.windy.com)
- Rain radar: live rain and snow radar around your city over a city-lights or
  satellite map; click it to open the full radar map
- Air quality: the US or European AQI, particles, ozone, and (in Europe) pollen
- Stargazing: tonight's cloud cover, moonlight, and hours of darkness, as a score
- ISS & Aurora: how far away the space station is, and the Kp index with your
  chance of seeing aurora
- Next meeting: a countdown to your next calendar event, with progress while
  it runs
- Transit departures: the next departures from an MBTA or TfL stop, or from
  stops in many countries through Transitous

**System**

- CPU usage, core count, and load average
- CPU cores: a bar for every core
- Memory use and availability
- GPU: load (clock speed on Intel), video memory, and temperature
- Top processes: the apps using the most CPU or memory, grouped by app
- Disk use for any folder or mount point
- Disk activity: read and write speed with a history graph
- Download and upload rates
- Network performance: latency, jitter, packet loss, and a quality rating
- Battery charge and status
- Device batteries: wireless mice, keyboards, headphones, and controllers
- Thermal-sensor temperature
- System uptime
- Updates: pending dnf and Flatpak updates
- Fedora release, host name, and kernel

**Personal**

- Now Playing: the song or video in any media app, with album art, progress,
  and previous/play-pause/next controls
- A note
- A Conky-style template with live system values
- Output from an approved command, with a time limit and bounded output
- An offline Linux/Fedora "Daily Discovery"
- Tasks: open tasks from a [todo.txt](http://todotxt.org) file, overdue and
  due-soon first (read-only)
- Backup status: when Déjà Dup (or any tool that touches a stamp file) last
  finished, with a warning when it's overdue
- Focus timer: a Pomodoro timer with Start/Pause, Skip and Reset buttons on
  the card, and a notification when a session ends
- Clipboard history: recently copied text; click an entry to copy it again
- Photo frame: pictures from a folder, changing on a schedule; click for the
  next one
- Community widget: a card from an installed plugin (see
  [Community widgets](#community-widgets))

**Online**

- Stocks: prices and the day's change for ticker symbols, indexes, and
  currency pairs (Yahoo Finance, possibly delayed)
- News feeds: the newest headlines across RSS and Atom feeds
- Server status: whether your sites respond, with response times
- Sports scores: live, upcoming, and final games for a league, optionally
  only your teams (ESPN's public scoreboard)

**Accounts and home services**

- Email: unread messages in an IMAP folder (counts only; nothing is downloaded)
- GitHub: unread notifications, with links to the pull request or issue
- Package tracker: where your parcels are and when they're due (Ship24)
- Home Assistant: the state of the sensors, lights, and switches you list
- Pi-hole: whether blocking is on, and today's queries and blocks (Pi-hole 6)
- Syncthing: sync progress for each folder and how many devices are
  connected

Tokens and passwords for these are entered in Settings and stored in
`~/.local/state/widgetry/credentials.json` (readable only by you), never in
`config.json`. Each one is tied to the address it was entered for: change a
widget's server and the old secret is withheld rather than sent to the new
host. Removing a widget deletes its secrets.

Cards are frosted glass: the wallpaper behind each card shows through,
softly blurred, with rounded corners. Turn it off under **Appearance →
Frosted glass** for plain translucent cards. Cards have no outline by
default; while Settings is open, the desktop cards are outlined in your
accent color so you can see and drag them.

Gauges change color as they approach their limits (amber at 75%, red at 90%;
inverted for battery). CPU, memory, and network cards show the last minute of
history.

Cards you can act on take clicks on the desktop: rows open their page
(headlines, servers, pull requests, quotes, parcels), and cards like
Calendar, Updates, Backup Status and Tasks open the matching app or file.
Only `http(s)` and `file://` links and installed apps are opened. Cards
without anything to click let clicks through to the desktop. Rotating stacks
are the exception: they take clicks even when their cards have no links, so
they can be turned by hand. Click an empty part of the card for the next
widget, Shift+click for the previous one, or scroll over it; a click on a
link, button or row still does that action instead. Clicking the title of an
online card fetches its data again right away; when data has not been
refreshed for three refresh intervals (and at least 15 minutes), the title
gets an amber dot and "OUT OF DATE".

With **Save power** on (Appearance, the default), the desktop stops updating
while the session is idle for five minutes or while fullscreen windows cover
every display with cards, and on battery it refreshes and samples three times
less often. Clocks, the focus timer, templates and the next-meeting countdown
keep their pace, and focus-timer alerts always fire. Settings keeps
everything live while it is open.

Accessibility: every card has a screen-reader name describing what it shows.
**Ctrl+Alt+Tab → Desktop Widgets** moves keyboard focus onto the cards; Tab
or the arrow keys step through rows and buttons (a focus ring shows where),
Enter or Space activates, and Escape leaves. With High Contrast on, cards are
opaque with full-strength text and clear borders and are not frosted, on the
desktop and in Settings. With animations off (or Reduced Motion), stacks no
longer turn by themselves; each stack keeps showing its current card. Manual
turning still works: click the card, scroll over it, or focus it and press
PageUp/PageDown; Enter or Space on the "Show next widget in stack" target
also advances it.

Widgets support drag-to-place, per-display placement, corner anchoring,
margins, width, refresh interval, enable/disable, and type-specific options. Global appearance
settings include system/light/dark/transparent themes, accent color, scale,
and opacity.

## How it works

GNOME on Wayland does not allow an ordinary app window to pin itself below
other windows. Widgetry is therefore a single GNOME Shell extension,
`widgetry@brent-holden.github.io`: its Settings window writes
`~/.config/widgetry/config.json` atomically, and the extension reads that
file, watches it, and renders widgets in the desktop background layer.

There is no background daemon. Close Settings and the widgets keep running in
GNOME Shell.

## Settings

- **Add Widget** opens a gallery: widgets grouped by category, a search box
  (try "music", "ram" or "rain"), and up to four suggestions based on what
  this computer has — a calendar or music app, a battery, Syncthing, Déjà Dup,
  a `todo.txt` file or photos in Pictures. Suggestions look only at installed
  apps and local files. Click **+** to add a widget at once; the gallery
  previews each widget with your appearance settings (widgets that go online
  show their empty state until added).
- The top of the window is a live preview of your display, with your real
  wallpaper. **Drag any widget** to move it. On release it attaches to the
  nearest screen corner, so it stays in place if your resolution changes.
- While Settings is open, the widgets on the desktop itself are editable too:
  drag them directly, then drop them where you want. They snap to a 4-pixel
  grid, line up with nearby cards (guide lines show the alignment), and
  re-attach to the nearest corner. Closing Settings makes the desktop widgets
  click-through again.
- Select a widget to fine-tune its title, display, corner, margins, width,
  refresh interval, and options. Its **Appearance** group can override the
  accent color and opacity for that widget; by default it inherits the global
  Appearance settings.
- The **Font** group overrides the typeface for one widget: choose any
  installed Pango family, or leave it on **Default**, and set the size from
  50% to 200% in 5% steps. A family that is not installed on this computer is
  kept as "(not installed)" rather than silently replaced; Pango falls back
  to a similar face until it is available. Font overrides are stored as the
  optional `font_family` and `font_scale` fields in `config.json`.
- **Size** picks a standard card width: Small (180), Medium (250) or Large
  (340). Setting the width by hand switches it back to Custom.
- Widgets that share a **Stack** name flow below the first member. Give the
  first member a **Rotate stack** interval (in seconds) and the stack shows
  one member at a time in that slot, advancing on the interval. Rotation
  pauses while Settings is open, so every member can be dragged. Turn a
  rotating stack by hand with a click (Shift+click backwards), the scroll
  wheel, or PageUp/PageDown while it has keyboard focus.
- New widgets stack vertically in the nearest free spot, and changing a
  widget's corner moves it to a free spot there instead of overlapping. While
  dragging in the preview, a grid appears and cards snap to it. Cards also
  have alignment gravity: they snap to nearby cards' edges and centres, with
  guide lines, vertically first and then horizontally.
- The menu contains Starter, Minimal, and System layout presets and global
  appearance settings. **About Widgetry** is in the **Presets** group.
- Changes are saved immediately; there is no Apply button.
- If a text editor or another Settings window changes the JSON file, the open
  Settings window notices and reloads it instead of overwriting it with stale
  state. If the change lands just before one of your own edits is saved,
  Settings reloads and tells you that your last change was not saved.
- Settings takes a short lock while saving, so two Settings windows cannot
  overwrite each other's changes.

## Where the data comes from

Everything except weather, the city search, an optional internet ping, and
the online and account widgets below is read on this computer.

| Widget | Source | Leaves your computer? |
|---|---|---|
| Network Performance | One `ping` per refresh to your router (default), Cloudflare's `1.1.1.1`, or a host you choose | Only if you pick Internet or an outside host |
| Now Playing | MPRIS over D-Bus: Spotify, Firefox, Chromium, Rhythmbox, and other players | No. Only local (`file://`) album art is shown; remote art is never downloaded |
| Calendar | The event list GNOME Shell already keeps for its calendar menu (your Online Accounts calendars) | No |
| Updates | `dnf5 --cacheonly` (using the system cache kept current by `dnf-makecache.timer`) and `flatpak remote-ls --cached`, checked every 30 minutes | No. It never refreshes metadata, downloads, or installs |
| Device Batteries | UPower | No |
| Command | An approved local argument list, run without a shell | Whatever the approved command itself does |
| GPU | `/sys` for Intel and AMD, `nvidia-smi` for NVIDIA | No |
| Top Processes, CPU Cores, Disk Activity | `/proc` | No |
| Sun & Moon | Calculated from the chosen city's coordinates | Only the one-time city search |
| Next Meeting | The same event list as Calendar | No |
| Stocks | [Yahoo Finance](https://finance.yahoo.com)'s chart API | The ticker symbols you entered |
| News Feeds | Each feed address you entered | A request to each feed's site |
| Server Status | An HTTP request to each address you entered | A request to each address |
| Air Quality | [Open-Meteo](https://open-meteo.com)'s air-quality API | The chosen city's coordinates |
| Rain Radar | [RainViewer](https://www.rainviewer.com)'s public radar tiles over [NASA GIBS](https://earthdata.nasa.gov/gibs) imagery. Map tiles are cached in `~/.cache/widgetry/tiles`; the composed picture in `~/.cache/widgetry/radar` | The map tiles around the chosen city (which reveal its area) |
| Stargazing | Open-Meteo's cloud-cover forecast; darkness and the moon are calculated locally | The chosen city's coordinates |
| Sports Scores | ESPN's public scoreboard for the league | Which league you follow |
| ISS & Aurora | [wheretheiss.at](https://wheretheiss.at) and NOAA's planetary Kp index | Nothing about you; distance is calculated locally |
| Transit Departures | The MBTA or TfL API, or [Transitous](https://transitous.org) | The stop ID you entered |
| Email | Your IMAP server, over TLS (`STATUS` only) | Your user name and password, to your server only |
| GitHub | The GitHub notifications API | Your token, to api.github.com only |
| Package Tracker | [Ship24](https://www.ship24.com)'s tracking API | Your API key and the tracking numbers |
| Home Assistant | Your Home Assistant's REST API | Your token, to your Home Assistant only |
| Pi-hole | Your Pi-hole's API | Your app password, to your Pi-hole only |
| Syncthing | Syncthing's REST API (the key is read from Syncthing's settings on this computer) | Nothing, for this computer; the API key for another device |
| Tasks | The todo.txt file you choose | No |
| Backup Status | Déjà Dup's settings, or a stamp file's change time | No |
| Focus Timer | Kept by the desktop in `$XDG_RUNTIME_DIR/widgetry/pomodoro.json` (gone at logout) so Settings can show it | No |
| Clipboard History | GNOME Shell's clipboard, kept in memory only while the card is on the desktop. Never written to disk; entries password managers mark secret are skipped | No |
| Photo Frame | The pictures in one folder (default: Pictures) | No |

Commands run without a shell, with a time limit and capped output. Hosts for
Network Performance are validated, so an entry such as `-oSomething` can never
be passed to `ping` as an option.

To show calendar events in the Settings preview, the extension saves the
upcoming event titles and times to `$XDG_RUNTIME_DIR/widgetry/calendar.json`
(normally `/run/user/<uid>/widgetry/`), readable only by you and cleared when
you log out. Released versions up to 0.3.1 used
`~/.cache/widgetry/calendar.json`; the extension now deletes that old copy.

Online widgets send only what the table lists, with the same generic
`Widgetry/<version>` user agent as weather. Each reply is capped at 2 MiB and
parsed as data; nothing in it is run. Requests are shared between cards with
the same settings and made at most once a minute (less often for forecasts).

## Weather and privacy

Weather comes from [Open-Meteo](https://open-meteo.com), which is free for
non-commercial use and needs no account or API key.

- You choose the city by name in Widgetry. The name is sent once to
  Open-Meteo's geocoding service to find its coordinates.
- After that, only those coordinates and your unit choice are sent, at most
  once every 15 minutes per city. Widgetry never looks up your location from
  your IP address, and sends no identifiers beyond a generic
  `Widgetry/<version>` user agent.
- Results are cached in `~/.cache/widgetry/weather` (a private directory),
  shared by Settings and the desktop. If you're offline, the card keeps showing the last reading and
  says how old it is.
- **Automatic** units follow your locale (Fahrenheit for US-style regions,
  Celsius elsewhere).
- Clicking the Weather card on the desktop opens yr.no's forecast for the
  city's coordinates in your browser, and clicking the Wind card opens Windy's
  wind map there. Nothing is sent to either site until you click.

## Configuration

The default file is `$XDG_CONFIG_HOME/widgetry/config.json` (normally
`~/.config/widgetry/config.json`). Writes are atomic and the file is private
(`0600`). A malformed or newer configuration is never silently replaced. If
you make the file or its folder read-only, Settings treats the layout as
read-only and leaves the permissions as they are. If `config.json`
is a symbolic link (for example into a dotfiles repository), Widgetry
replaces the file it points to and keeps the link.

`WIDGETRY_CONFIG` overrides the file path; `WIDGETRY_CONFIG_DIR` overrides its
parent directory.

Widgets may carry optional `font_family` (1-100 printable characters) and
`font_scale` (0.5-2.0) fields. Both are omitted when unset, so existing
configurations stay unchanged; the Shell and Settings renderers both honour
them.

## Development and tests

Checks that need a real GNOME/Wayland session are listed in
[docs/manual-tests.md](docs/manual-tests.md).

```bash
gjs -m tests/js/runner.js        # extension unit tests
./tests/headless.sh              # private Xvfb + D-Bus: runner, smokes, zip, Settings
./tests/shell/run.sh             # the extension in a private headless GNOME Shell
WIDGETRY_HARNESS_MONITORS=2 ./tests/shell/run.sh   # two virtual monitors
./tests/ci-ubuntu.sh             # Ubuntu 24.04 / GNOME 46, run via podman
./scripts/verify.sh              # all of the above plus syntax checks
./scripts/make-zip.sh            # extension zip in dist/
```

To install a development build:

```bash
./scripts/make-zip.sh && gnome-extensions install --force dist/widgetry@brent-holden.github.io.shell-extension.zip
```

The test suite covers the schema and failure cases, atomic persistence,
`/proc` and `/sys` parsers with fake roots, metadata, and JavaScript syntax.
The extension has its own tests:

- **GJS unit tests** (`tests/js/`, a small dependency-free runner): config
  normalization, the import boundaries between `lib/` and `shell/`, statistics
  sampling against an in-memory `/proc` and `/sys`, subprocess cleanup on
  cancel and `disable()`, and the asynchronous file helpers.
- **Frozen reference fixtures** (`tests/fixtures/`, read by
  `tests/js/golden.test.js` and `tests/js/config_corpus.test.js`): golden view
  models for every widget type and its empty, error and data states, plus the
  strict config validator's corpus. They are frozen reference outputs and are
  never regenerated; the extension must keep matching them.
- **Settings window** (`tests/prefs/host-env.sh`, run by `tests/headless.sh`):
  loads GNOME Shell's own preferences host code and opens the extension's
  Settings in it under a private X server, then drives the real controls:
  the canvas drag, every form, the city search (with a fake service), About,
  presets, an outside edit, a read-only file, the "widgets are off" banner
  and closing the window. It also checks that those actions add no GLib
  sources or signal handlers. Where the system allows it, it runs in a
  network namespace with no network access at all.
- **GNOME 46** (`tests/ci-ubuntu.sh`, run in an Ubuntu 24.04 container): the
  GJS unit tests, the renderer and the Settings smoke test on gjs 1.80,
  GTK 4.14 and libadwaita 1.5, through GNOME 46's own preferences host.
- **Writers** (`tests/js/store.test.js`): the lock-and-replay writer against
  real files on disk and tmpfs.
- **Headless GNOME Shell** (`tests/shell/run.sh`): installs the extension zip
  into a temporary home, starts `gnome-shell --headless` on private D-Bus
  buses, and checks every widget type, moving a widget without rebuilding it,
  `disable()` cleanup, re-enabling and opening Settings through GNOME Shell
  (inside the private test environment). It fails on any JavaScript error or
  unhandled promise rejection in the Shell log, and if any callback takes
  over 16 ms during a 10-second steady-state window (start-up, rebuilds and
  re-enabling are reported but not held to that limit). CI runs it too, and
  reports a warning instead of a failure only if GNOME Shell cannot start in
  the container at all.

The extension's sources are split into `gnome-extension/lib/` (shared code
with no GNOME Shell imports) and `gnome-extension/shell/` (the parts that
need GNOME Shell). `scripts/extension-files.txt` lists every file the
extension ships; `scripts/make-zip.sh` packs exactly that list, so a new file
must be added there. `tests/js/metadata.test.js` checks that the manifest
matches `gnome-extension/` exactly.

## Community widgets

Plugins add cards without adding code. A plugin is a single `manifest.json`
that says where its data comes from (a JSON address, a file, or an approved
command) and how the card looks (a big value or a list of rows, filled from
templates).

Install one manually (see [plugins/README.md](plugins/README.md)): copy its
`manifest.json` to `~/.local/share/widgetry/plugins/<id>/`, record the file's
SHA-256 in `~/.local/state/widgetry/plugins.json`, then add **Community
Widget** in Settings and pick the plugin; its settings appear under Options.

Plugins are kept in `~/.local/share/widgetry/plugins/<id>/`. What they may do
is limited:

- They fetch only from the hosts they list, and settings can only fill parts
  of the address after the host. They read only the files they list.
- API 1 plugins cannot run commands, see passwords or tokens, or send anything
  but a plain GET request. API 2 command plugins run only an approved static
  argument list; until Settings gains plugin approval, those commands cannot
  be approved and do not run.
- Your review is bound to the manifest's SHA-256 in
  `~/.local/state/widgetry/plugins.json`, so a manifest changed afterwards
  does nothing until you review it again. Removing a plugin leaves its cards
  showing "Plugin not installed".

Examples and how to write one are in [plugins/](plugins/README.md).

## Limitations and safety

- Widgetry is a GNOME Shell extension; a plain Wayland window cannot provide
  the same behavior reliably.
- Command widgets run only after you approve the exact argument list. They
  never use a shell, and their approval is kept outside `config.json` so a
  config edit cannot approve itself.
- Frosted glass blurs the wallpaper, not whatever else is on the desktop (for
  example, desktop-icon extensions). Time-based slideshow wallpapers (`.xml`)
  use the current frame, and "Stretched" wallpapers use separate horizontal
  and vertical scaling.
- The Calendar widget reads GNOME Shell's own calendar list. If you browse to
  another month in GNOME's calendar menu, the widget follows that month until
  the menu resets.
- On Intel graphics, the GPU gauge shows clock speed relative to the maximum,
  because the i915 driver does not report a busy percentage. A powered-down AMD
  graphics card shows "Asleep" instead of being woken up to read it.
- Top Processes sums memory across an app's processes, so shared memory is
  counted more than once, as in most process lists.
- Weather and Wind need a network connection and depend on Open-Meteo being
  available. The city search returns the service's best matches; pick the
  right one from the list when names are ambiguous.
- The Settings preview follows the real work area published by the extension,
  including hidden or moved panels. Without the extension it falls back to a
  standard top bar.
- Network rates skip loopback, VPN tunnels, and common container/VM
  interfaces so virtual links do not double-count physical traffic. Disk usage
  uses the path you configure.
- The daily-fact widget is offline and deterministic; it does not fetch web
  content or track you.
- Widgetry runs inside GNOME Shell, so it shares the desktop's main loop.
  Files are read in the background, and only for widgets that are on the
  desktop. Reading statistics for the starter layout (clock, CPU, memory) costs
  about 0.15 ms of main-loop time per second, measured on a ThinkPad P1 Gen 8;
  0.3.1 took about 7 ms. Drawing the cards costs more, and the cost grows with
  the number of widgets.
- Clipboard History is never shown in the Settings preview, and card buttons
  work on the desktop only.
- Pi-hole support needs Pi-hole 6 or newer. Ship24's free plan tracks a
  limited number of parcels a month, so the tracker checks at most every 30
  minutes (hourly by default).
- Widgetry does not claim feature parity with Conky or macOS widgets.

## Roadmap

- Publish on [extensions.gnome.org](https://extensions.gnome.org/) once the
  review is complete.
- Install and approve community plugins from Settings; until then they are
  installed manually (see [Community widgets](#community-widgets)).
- Polish and broader widget coverage.

## License

MIT. See [LICENSE](LICENSE).