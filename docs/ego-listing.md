# extensions.gnome.org listing and review prep

Status: local preparation done; **submission is blocked** on an EGO account
and human review (see "What remains blocked").

## Upload

- Zip: `scripts/make-zip.sh` writes
  `dist/widgetry@brent-holden.github.io.shell-extension.zip`. Its files are
  exactly `packaging/extension-files.txt` (asserted by
  `tests/test_packaging.py::test_extension_zip_allow_list`): no `cli/`, tests,
  schemas, caches or dotfiles.
- `metadata.json`: UUID `widgetry@brent-holden.github.io`, `shell-version`
  46-51, `version` 13, `version-name` "0.9.0", project URL. No
  `session-modes` (disabled on the lock screen) and no `settings-schema`.

## Listing text

**Name:** Widgetry

**Short description (metadata.json):** Draws clocks, system statistics,
weather, notes, and daily discoveries on the GNOME desktop as frosted-glass
cards. Configure it in the extension's Settings. The optional weather widget
fetches forecasts for your chosen city from Open-Meteo.

**Long description:**

Widgetry puts glanceable cards on your desktop, below your windows: clocks and
world clocks, a calendar, CPU, memory, disk, network and GPU statistics,
weather, sun and moon, now playing, notes, a focus timer, a photo frame, and
more. Everything is set up in the extension's Settings window: add widgets
from a searchable gallery, drag them on a live preview (or on the desktop
while Settings is open), and adjust each card's look. No separate app is
needed.

Most widgets read only this computer. Online widgets (weather, air quality,
radar, feeds, and account widgets) are off until you add them, and send only
what is listed below.

**Screenshots** (in `dist/ego/`, regenerate with the commands below):

| File | Shows |
|---|---|
| `desktop.png` (1280x800) | The desktop with the harness's widget set |
| `settings.png` | The Settings window's widget list |
| `gallery.png` | The Add Widget gallery with a live preview |
| `settings-canvas.png` | The desktop preview canvas |
| `settings-editor.png` | One widget's editor |

```
tests/shell/run.sh            # -> dist/phase0a/harness/desktop.png
tests/prefs/host-env.sh       # -> dist/phase0b1/prefs-{list,gallery,canvas,editor}.png
mkdir -p dist/ego
cp dist/phase0a/harness/desktop.png dist/ego/desktop.png
cp dist/phase0b1/prefs-list.png     dist/ego/settings.png
cp dist/phase0b1/prefs-gallery.png  dist/ego/gallery.png
cp dist/phase0b1/prefs-canvas.png   dist/ego/settings-canvas.png
cp dist/phase0b1/prefs-editor.png   dist/ego/settings-editor.png
```

Both harnesses run headless in a private HOME, private D-Bus buses and (where
available) no network. The desktop shot uses the test configuration and a
fixed weather cache, so it shows realistic but fake data. A shot of a real
desktop with a wallpaper is nicer for the listing; take it by hand with
GNOME's screenshot tool.

## Privacy disclosures (for the listing and reviewer notes)

- **Weather, air quality, stargazing, radar.** The city name is sent once to
  Open-Meteo's geocoding API; after that only the city's coordinates (4
  decimals) and units go to Open-Meteo (at most every 15 minutes per city).
  Radar fetches RainViewer/NASA GIBS tiles around those coordinates. No IP
  geolocation, no identifiers beyond a `Widgetry/<version>` user agent.
- **Network Performance (ping).** One `ping -c 1 -n -W 2 -- <host>` per
  refresh to the default router (stays on the LAN), Cloudflare `1.1.1.1` if
  the user picks Internet, or a validated user host. No shell; the host can
  never be read as an option.
- **Updates (package caches).** `dnf5 --cacheonly`, `apt list --upgradable`,
  `pacman -Qu`, and `flatpak remote-ls --cached`, every 30 minutes. These read
  local caches only; nothing is refreshed, downloaded or installed, and no
  privileges are requested.
- **Approved commands.** The Command widget and plugin command sources run
  only an argument vector that the user approved in Settings (an HMAC-bound
  approval in `~/.local/state/widgetry`, which config.json alone cannot
  grant). No shell, a time limit, 1 MiB output cap, and every child is killed
  on `disable()`.
- **Clipboard.** Clipboard History keeps recent text in memory only while
  that card is on the desktop; it is never written to disk or sent anywhere,
  and entries marked secret by password managers are skipped. No default
  shortcuts.
- **Online widgets with fixed third-party services** (each only once the
  user adds that widget):
  - Stocks: Yahoo Finance's chart API (`query1.finance.yahoo.com`); sends
    the ticker symbols.
  - Sports Scores: ESPN's public scoreboard API; sends the chosen league.
  - ISS & Aurora: `wheretheiss.at` and NOAA SWPC's planetary Kp index; sends
    nothing about the user (distance is computed locally).
  - Transit Departures: the MBTA, TfL, or Transitous API, as chosen; sends
    the stop ID.
  - Package Tracker: Ship24's tracking API; sends the user's API key and
    tracking numbers.
  - News Feeds: a new feed card is prefilled with Fedora Magazine
    (`https://fedoramagazine.org/feed/`), which it fetches until the user
    changes the list; otherwise each feed address the user entered.
- **User-addressed widgets** (server status, email over IMAP/TLS, GitHub,
  Home Assistant, Pi-hole, Syncthing) contact only the address or account
  the user configured. Secrets live in
  `~/.local/state/widgetry/credentials.json` (0600) and are withheld if the
  widget's address changes.
- **Calendar.** Reads GNOME Shell's own calendar event source; a copy of the
  upcoming titles/times for the Settings preview goes to
  `$XDG_RUNTIME_DIR/widgetry/calendar.json` (0600, gone at logout).

## Review checklist (docs/PARITY_PLAN.md 4.10, checked against the current guidelines)

Current wording checked on 2026-12-26 at
<https://gjs.guide/extensions/review-guidelines/review-guidelines.html>. It
now states extensions "must not be AI-generated"; rejection signs are
excessive unnecessary code, inconsistent style, nonexistent APIs, and comments
that read like LLM prompts. The author must be able to explain every line.

| Item | State |
|---|---|
| Nothing created before `enable()`; everything torn down in `disable()` | Pass. `extension.js` only constructs `Desktop` in `enable()`; `Desktop.destroy()` removes all four main-loop sources, cancels the shared `Gio.Cancellable`, disconnects every signal and bus watch, and destroys every provider. The headless harness checks disable/re-enable cleanup (`disable`, `re-enable` steps). |
| Subprocesses | Pass, with justification. `Gio.SubprocessLauncher`, argv only, `LC_ALL=C`, timeout, 1 MiB cap, `force_exit()` of every child on destroy, `wait_async` reaping. No `pkexec`, no bundled binaries or scripts. |
| No schemas | Pass. No `schemas/`, no `settings-schema`; config is `~/.config/widgetry/config.json`. Reads only system schemas (`org.gnome.desktop.*`, optional `org.gnome.DejaDup`) via `SettingsSchemaSource.lookup`. |
| No session modes | Pass. Disabled on the lock screen. |
| No external-app dependency | Pass. Description and in-code comments updated; Settings (prefs.js) is the only editor needed. |
| Shell code does not import Gtk/Gdk/Adw; prefs does not import Clutter/St/Meta/Shell | Pass (`lib/` is shared and imports only GLib, Gio, Soup, GdkPixbuf, Pango, PangoCairo and cairo). |
| No deprecated `ByteArray`/`Lang`/`Mainloop` | Pass. |
| User commands (Command widget, plugin command sources) | Needs a reviewer note (Executor-style precedent): nothing runs unless the user approved that exact argv in Settings (HMAC-bound approval that config.json cannot forge); argv only, no shell, time limit, 1 MiB output cap, killed on `disable()`. |
| No-commands zip | Deferred by decision until a reviewer asks for one. It would need a staged copy without the command paths (`--extra-source=lib` copies the whole directory); `scripts/make-zip.sh` already stages from the manifest, so this is a manifest variant, not a new pipeline. |
| `_backgroundGroup` | Needs a reviewer note: desktop-widget extensions draw there. |
| `dateMenu._eventSource` | Needs a reviewer note: Calendar reuses the Shell's events instead of a second EDS client. |
| No sync I/O on the Shell main loop | Mostly pass; see "Known remaining items". |
| AI-code scrutiny | Partial. Dead exports removed in this pass; a human read-through is still required before upload (see below). |

## Audit findings and fixes in this pass

Fixed (low-risk):

- `metadata.json` description no longer points at "the Widgetry app";
  `version` 13, `version-name` "0.9.0".
- Comments in `extension.js`, `lib/approvals.js`, `lib/online.js` no longer
  describe a separate app.
- Dead exports removed (no references anywhere in the repo):
  `lib/scene.js` `isAnchor` (and its `ANCHORS` constant),
  `lib/sources.js` `SYMBOL_RE`, `TEAM_RE`, `STOP_RE`, `ENTITY_RE` (Python
  keeps its own copies).

Known remaining items (not changed; each needs a reviewer note or a
follow-up that is larger than a cleanup):

1. **Small synchronous reads in the Shell process.**
   `lib/credentials.js` (`GLib.file_get_contents` of a small 0600 file, cached
   5 s) and `lib/approvals.js` (`isApproved` reads the key and approvals file)
   are reached from `Online`/`Providers` refreshes for account widgets and
   approved commands only. `Desktop._publishWorkAreas` calls
   `GLib.mkdir_with_parents` on `$XDG_RUNTIME_DIR` (tmpfs) on monitor
   changes. Converting the credential/approval readers to the async
   `lib/io.js` helpers would change their sync call sites in prefs forms;
   recommended before upload if a reviewer objects.
2. **Synchronous I/O in the prefs process** (separate process, not the Shell
   main loop): `prefs/dialogs.js` `hasBattery`/`hasPhotos`,
   `lib/plugins.js` `listPluginsSync`, `lib/workarea.js`, `lib/conky.js`
   `parseFile`, `lib/layouts.js` `userHome` (`GLib.spawn_command_line_sync`
   of `getent`, only for `~user` paths in layout sync) and `atomicWrite`.
   Acceptable for prefs, but `getent` via `spawn_command_line_sync` is the
   one most likely to draw a comment; it is only used by the CLI's layout
   sync path, not by prefs UI.
3. **Many `catch (_error)` fallbacks** (about 100). Each returns a defined
   fallback (null, empty list, cached value) for a missing or unreadable
   optional file, a failed parse, or a cancelled GIO call. They are not
   blanket wrappers around large bodies, but a reviewer applying the
   "excessive code" test may still ask. The human pass should collapse
   duplicates (e.g. the readers in `approvals.js`, `credentials.js`,
   `workarea.js`, `plugins.js readSync` could share `lib/io.js`).
4. **`lib/python.js`** name: pure JS that reproduces Python `repr`/`float`
   formatting for files shared with the Python CLI. Rename or explain once
   the Python runtime is deleted (Item 1c).
5. **`CONFIGURATOR_APP_ID` watch** in `shell/desktop.js`: the desktop also
   accepts drags while the legacy Python editor's bus name is present. Not a
   dependency (Settings owns its own name), but drop it with Item 1c.
6. **`prefs/testhooks.js`** ships in the zip; it is inert unless
   `WIDGETRY_TEST=1`. A reviewer may ask; keep or move behind the staged copy.
7. **Six stale `eslint-disable` comments** reported by a plain ESLint run
   (`no-control-regex`, `no-await-in-loop`); harmless, tidy during the human
   pass.
8. **Size.** About 50 files; the human read-through should look for
   duplicated helpers and over-long comments.

## What remains blocked (external)

1. Create or sign in to an extensions.gnome.org account (no credentials are
   available to the agent).
2. Upload `dist/widgetry@brent-holden.github.io.shell-extension.zip`, paste
   the listing text and screenshots above, and add reviewer notes for
   `_backgroundGroup`, `dateMenu._eventSource`, subprocess use, and the
   clipboard disclosure.
3. Answer reviewer questions (the AI-generated-code rule is the main risk;
   do the human read-through first).
4. Publish once approved, then link the EGO page from the README.
