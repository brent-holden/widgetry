# Manual tests

The automated suite runs headless. Xvfb exercises GTK's X11 backend, and
`tests/shell/run.sh` runs the extension in a private headless GNOME Shell
(below), but neither proves behaviour on a real Fedora / GNOME 51 / Wayland
session. Run these before calling a release fully verified.

## Headless GNOME Shell harness

`tests/shell/run.sh` needs `gnome-shell`, `gnome-extensions` and `dbus-daemon`
and takes about 20 seconds. It never touches your session: it uses a
temporary HOME, a keyfile GSettings backend and private D-Bus buses, and it
disables ping, package tools, UPower and weather lookups. Exit status 0 means
pass, 1 failure, 77 skipped. It skips only when `gnome-shell` is missing or
exits before loading any extension; a Shell that runs but never lets the test
helper start is a failure. `scripts/verify.sh` treats a skip as a failure
unless `WIDGETRY_ALLOW_HARNESS_SKIP=1` is set.
It also opens Widgetry's Settings through GNOME Shell: the private session
bus may activate only a copy of the `org.gnome.Shell.Extensions` service, the
prefs host records its HOME, runtime directory and Wayland socket (and, once
its pages are built and the configuration loaded, that it finished loading),
and the run fails if any of them is outside the work directory, if it has an
X display, if Settings never finished loading, if the window is narrower than
1000 px, if `config.json` changed after the helper's own last write, or if
the prefs host's service file cannot be found.
It leaves `desktop.png` (a screenshot of all 23 widget types), `shell.log`,
`timing.txt` (per-callback p95 and maximum) and `result.json` in
`dist/phase0a/harness/`. Look at the screenshot after visual changes.
`WIDGETRY_HARNESS_UNSHARE=1` also cuts network access (`unshare -rn`), which
does not work on every system.

`WIDGETRY_HARNESS_MONITORS=2 tests/shell/run.sh` adds a second 1024x768
virtual monitor beside the default 1280x800 one (at x=1280, with its own work
area). The helper verifies both Meta monitors, loads a config with widgets on
monitor 0 and 1, checks each card body against its assigned monitor/work area
(the shadow may intentionally hang past an edge), moves a widget to the other
monitor through the config, and checks that the overview hides the actors on
both monitors and that hiding it shows them again and runs `updateDue`. The
default remains one monitor. Runtime hotplug is not covered:
headless GNOME exposes no public API to add or remove a virtual monitor, so
physical hotplug stays in the blocked real-session checklist below.

## Test isolation (for anyone running experiments)

Every automated test and every experiment must run in a private
environment, never in your real session (`docs/PARITY_PLAN.md` N17):

1. a `mktemp -d` work directory;
2. private `HOME`, every `XDG_*_HOME`, and a private `XDG_RUNTIME_DIR`
   (mode 0700), all inside it;
3. `DISPLAY`, `WAYLAND_DISPLAY`, `DBUS_SESSION_BUS_ADDRESS`,
   `DBUS_SYSTEM_BUS_ADDRESS` and `AT_SPI_BUS_ADDRESS` unset;
4. private session and system buses started **after** those exports (a bus
   gives activated services its own environment), with no service activation
   except an explicit allow-list;
5. `WIDGETRY_NO_HOST_ACCESS=1` and `WIDGETRY_WEATHER_OFFLINE=1`.

`tests/private-env.sh` sets this up, and `tests/isolation_check.sh WORK`
fails unless it holds. `tests/headless.sh` and `tests/shell/run.sh` use both.
Never run a bare `dbus-run-session` from your own session for this.

## Settings window sign-off (before the Python editor is removed)

Run these on a real GNOME session (46–51). Install with `./install.sh` from
a checkout of `main` (it installs `prefs/` from the manifest), log out and
back in once so the Extensions app offers Settings, and close any other
extension's settings window first (one prefs window per host).

- [ ] Settings opens from the Extensions app (and from `gnome-extensions prefs
      widgetry@brent-holden.github.io`).
- [ ] Desktop preview: dragging a card moves the real desktop card, which
      lands where the preview shows it and re-anchors to the nearest corner.
- [ ] With Settings open, the real desktop cards have an accent outline and
      can be dragged directly on the desktop. A drop saves, re-anchors, and
      closing Settings removes the outline and makes cards click-through.
- [ ] The form of every widget type changes the desktop card.
- [ ] City search in the Weather and Sun & Moon forms: search, pick one of
      several results, and the card updates (this is the only part that
      contacts Open-Meteo).
- [ ] Presets and the Appearance page.
- [ ] Layout group: **Export Layout…** writes a file with no passwords or
      local paths; **Import Layout…** offers Add Widgets and Replace, keeps
      local settings for a replaced widget of the same type, and notes any
      widget that still needs a local file or command. Removed widgets lose
      their stored secrets.
- [ ] **Import Conky Config…** turns a `.conkyrc` into a Template widget with
      its anchor/size, replaces `exec`/Lua directives with `?exec` rather than
      running them, and reports warnings.
- [ ] **About Widgetry** opens from the Presets group and shows 0.9.0.
- [ ] Concurrent edits: with the Widgetry app open, change a widget in
      Settings, then change something in the app: the app reloads and says
      its last change was not saved; nothing from Settings is lost.
- [ ] Close and reopen Settings within 2 s, and again after 10 s.
- [ ] On a 1366×768 (or smaller) display the window fits with the top bar.
- [ ] Turn the extension off in the Extensions app, open Settings: "Desktop
      widgets are off" with Enable works.

## Checklist


- [ ] Fresh user install: run `./install.sh`, log out/in once, and confirm the
      extension enables automatically and the starter layout appears below
      windows without Shell errors.
- [ ] Add, remove, reorder, disable, and edit every widget type; changes appear
      without restarting the editor or shell.
- [ ] Drag each widget on the editor's desktop preview: the real desktop card
      follows while dragging, lands where the preview shows it, and re-anchors
      to the nearest corner on release. A grid is visible during the drag.
- [ ] Add several widgets to one corner: they stack vertically with a gap and
      do not overlap. Changing a widget's corner moves it to a free slot there.
- [ ] Rotating stack: three widgets in one stack, first member Rotate stack
      = 5. With the editor closed, one card shows and advances every 5 s;
      opening the editor shows all three stacked. Click an empty part of the
      card to advance, Shift+click to go back, and scroll up/down over it. Focus
      the card with Ctrl+Alt+Tab, then PageUp/PageDown turns it and Enter/Space
      on the "Show next widget in stack" target advances it. With animations off
      (or Reduced Motion) auto-rotation stops but every manual control still
      turns the stack.
- [ ] Size: choosing Small/Medium/Large sets the width; editing the width
      flips Size back to Custom.
- [ ] Per-widget Appearance: Custom appearance overrides accent and opacity;
      leaving it off inherits the global Appearance values.
- [ ] Per-widget Font: choose a family and a size from 50-200%; the Settings
      preview and the desktop card both use it, and the card height follows
      the size. Set `font_family` to a family that is not installed, reopen
      the editor, and confirm the value is kept as "(not installed)" rather
      than replaced. Choosing Default and 100% removes the overrides.
- [ ] With the Widgetry app open, drag each widget on the desktop itself: the
      card follows the pointer, snaps to the 4 px grid, and saves on release.
      Closing the app makes the cards click-through again.
- [ ] Theme/accent/scale/opacity and suspend/resume behave cleanly.
- [ ] Disk path on a removable/network mount, missing battery, and missing
      thermal sensor degrade without errors. With a Disk widget on an NFS path,
      stop the server (or block it with a firewall rule): the card keeps its
      last value, other widgets keep updating, and GNOME Shell stays smooth.
- [ ] Main-loop timing: create `~/.config/environment.d/widgetry.conf` with
      `WIDGETRY_DEBUG_TIMING=4`, log out and back in, and add Top Processes and
      a Disk widget on an NFS path to the starter layout. After a few minutes,
      `journalctl --user -b | grep 'Widgetry timing'` should show few or no
      lines (each line is a callback that took 4 ms or more); record the
      largest values. Remove the file and log in again afterwards. The
      variable must be in GNOME Shell's environment, so exporting it in a
      terminal has no effect.
- [ ] Calendar copy: with a Calendar widget on the desktop,
      `$XDG_RUNTIME_DIR/widgetry/calendar.json` exists with mode 0600 (its
      directory 0700), the editor's preview shows the same events, and
      `~/.cache/widgetry/calendar.json` from 0.3.x is gone.
- [ ] GPU on a hybrid laptop with an AMD discrete GPU: while the dGPU is idle,
      `cat /sys/class/drm/card*/device/power/runtime_status` stays
      `suspended` with a GPU widget on the desktop.
- [ ] Weather: search an ambiguous city (e.g. Portland) and pick from the
      list; check units in a US and a non-US locale; go offline and confirm the
      card keeps the last reading with its age; reconnect and confirm it
      refreshes within 15 minutes.
- [ ] Network Performance: router, Internet, and a custom host; unplug or
      disable Wi-Fi and confirm loss and "Offline"; a VPN with no router.
- [ ] Now Playing with Spotify, Firefox, and a local player; pause, seek, and
      switch tracks; local album art appears and remote art is never fetched.
- [ ] Calendar with a real Online Accounts calendar: events and month markers
      match GNOME's calendar menu; browsing another month in the menu.
- [ ] Device Batteries: connect and disconnect Bluetooth headphones and a
      mouse; low battery turns amber, then red.
- [ ] Updates: counts match GNOME Software after `dnf-makecache.timer` runs;
      no network traffic or metadata refresh during checks.
- [ ] GPU on AMD and NVIDIA hardware; Top Processes under load; Disk Activity
      while copying a large file.
- [ ] Frosted glass: change the wallpaper, switch light/dark (different
      wallpaper variants), and try zoom/scaled/centered/none picture options;
      the blur behind each card must match the wallpaper under it. Toggle
      Appearance → Frosted glass off and on.
- [ ] Clicks: a News Feeds headline, a Server Status row and a Stocks row open
      the browser; Calendar and Updates open their apps; a card without links
      (Clock) lets a desktop right-click through. A rotating stack card is the
      exception: it captures clicks to turn even with no links, while clicks on
      its links, buttons and rows still activate them. Nothing opens in edit
      mode.
- [ ] Focus Timer: Start, Pause, Skip and Reset; let a 1-minute session run
      out and confirm one notification; restart GNOME Shell (X11) or
      disable/enable the extension mid-session and confirm the timer resumes.
- [ ] Clipboard History: copy text in two apps, click an older entry and paste
      it; copy a password from a password manager (KeePassXC) and confirm it
      is not listed; remove the card and confirm the history is gone.
- [ ] Photo Frame: a folder with large camera JPEGs; the card changes on
      schedule, a click shows the next picture, and the Shell stays smooth.
- [ ] Account widgets with real services: GitHub (classic token), an IMAP
      mailbox (Gmail app password), Home Assistant, Pi-hole 6, Syncthing on
      this computer (no key entered) and on another device; change a server
      address and confirm the card asks for the secret again.
- [ ] CLI edits while the editor is open are picked up by the extension and do
      not get overwritten by a stale editor save.
- [ ] Disable/uninstall removes every actor and leaves no Shell errors; user
      configuration is preserved unless explicitly removed.

## Real-session multi-monitor, overview and lock (blocked on owner hardware)

This part of the backlog item needs the owner's real GNOME session with two
physical monitors, fractional scaling, a lock screen and an X11 session. It is
**blocked on owner hardware** until that is available. The headless
two-virtual-monitor harness covers placement on two Meta monitors,
config-driven moves between them, and overview actor visibility/`updateDue`;
it cannot cover physical hotplug, fractional scaling, the lock screen or X11.

- [ ] Two monitors: put widgets on each display and in every corner; each
      stays on its assigned monitor's work area, and the Settings preview
      matches the desktop.
- [ ] Hotplug: unplug/replug each monitor (and dock/undock); widgets move to a
      surviving work area without Shell errors and return when it reappears.
- [ ] Fractional scale: 125%/150%/175% on one or both monitors; cards stay
      crisp and inside the work area, and pointer drag/resize lands where the
      preview shows.
- [ ] Overview: open/close the overview and switch workspaces; cards hide in
      the overview, return on the desktop, and refresh once when shown.
- [ ] Lock/unlock: lock and unlock; cards return without duplicates, stale
      data or Shell errors.
- [ ] X11 session (GNOME 46–48 still offer "GNOME on Xorg"): log in to it,
      confirm the starter layout appears below windows, survives the
      overview and a theme switch, and that disabling the extension removes
      every card.
