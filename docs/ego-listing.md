# extensions.gnome.org listing and review prep

Status: local preparation done; **submission is blocked** on an EGO account
and human review (see "What remains blocked").

## Upload

- Zip: `scripts/make-zip.sh` writes
  `dist/widgetry@brent-holden.github.io.shell-extension.zip`. Its files are
  exactly `scripts/extension-files.txt` (asserted by `tests/zip_check.sh`):
  no `cli/`, tests, schemas, caches or dotfiles.
- `metadata.json`: UUID `widgetry@brent-holden.github.io`, `shell-version`
  46-51, `version` 35, `version-name` "1.14.0", project URL. No
  `session-modes` (disabled on the lock screen) and no `settings-schema`.
  EGO assigns its own `version` integer on upload; `version-name` is what
  users see.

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
  Open-Meteo's geocoding API. Weather then sends the city's coordinates (4
  decimals) and units to the provider chosen in Settings: Open-Meteo (the
  default, at most every 15 minutes per city) or MET Norway (never before the
  response's `Expires` time, with `If-Modified-Since` for unchanged data).
  Air quality, stargazing cloud cover, and Wind stay on Open-Meteo. Radar
  fetches RainViewer/NASA GIBS tiles around those coordinates. No IP
  geolocation. The only identifier is the `Widgetry/<version>
  (+https://github.com/brent-holden/gnome-ext-widgetry)` user agent (a project URL, not
  a personal email). Forecasts are cached in the private
  `~/.cache/widgetry/weather` directory; the filename contains the rounded
  coordinates and units (with a provider suffix for MET Norway), the one
  intentional coordinate-bearing cache-name exception.
- **Severe Weather Alerts.** The optional US alerts card sends the chosen
  city's coordinates (4 decimals) to `api.weather.gov` with the project user
  agent. No key or account is used. NWS coverage is the US and its territories;
  MeteoAlarm/European coverage is explicitly deferred. Requests are at least
  15 minutes apart and honor `Cache-Control`, `Expires`, and `Retry-After`.
  Alerts stay in memory (no coordinate-bearing alert cache). Cancelled and
  expired alerts are removed. Desktop notifications are off by default;
  `$XDG_STATE_HOME/widgetry/notifications.json` stores only opaque hashes and
  timestamps for deduplication, never alert text or coordinates.
- **Tides.** The optional NOAA tides card sends the configured station ID,
  units, and datum to `api.tidesandcurrents.noaa.gov` with the project user
  agent. No key or account is used, and no coordinates are sent. Station
  metadata and matching `lst`/`lst_ldt` predictions are fetched from the same
  NOAA host to determine the station's actual standard/daylight offset; the
  `observedst` flag alone is not trusted. Successful predictions are cached
  in memory for the day (transient failures retry after about five minutes);
  there is no coordinate-bearing tide cache file. Clicking opens the NOAA
  station page in the browser.
- **Domains.** The optional Domains card sends the configured domain name to
  `rdap.org`, which redirects to the registry's own RDAP service, and opens a
  direct TLS connection to each configured `host:port`. No registrar account
  or credential is used and no registrar page is scraped. A manual expiry
  date can be used when RDAP has no expiration event. The TLS probe records
  the peer certificate and validation errors as card data; an invalid
  certificate is rejected by normal verification, never accepted globally
  and never retried over an insecure fallback connection. Results are cached
  in memory for the day. Notifications are off by default; the shared
  notification state contains only opaque hashes and timestamps, never domain
  or certificate details.
- **Plex Now Playing.** The optional Plex card sends the configured server
  address and the user's Plex token (in the `X-Plex-Token` header) to that
  server's `/status/sessions`, or the Tautulli API key (in the `apikey` query
  parameter, as Tautulli requires) to `cmd=activity`. The secret is stored in
  `~/.local/state/widgetry/credentials.json` (0600), bound to the selected
  source and exact configured server address, and is never written to
  config.json, logs, diagnostics, cache names, or card data. Tautulli query
  URLs are redacted in diagnostics and contribute only a SHA-256 fingerprint
  to cache identity. Requests are pinned to the configured host and poll every
  5-60 seconds (default 10). A transient poll failure keeps the last good
  sessions with a stale marker; auth/configuration errors replace them. Optional
  poster images are fetched from the same server (Plex is asked for a 96 px
  transcode; replies at the 2 MiB HTTP cap are rejected as possibly truncated)
  and cached under `$XDG_CACHE_HOME/widgetry/posters` with SHA-256 filenames
  and no token in the path, bounded to 40 files/32 MiB. Missing or pruned
  posters are fetched again. User names can be hidden. Clicking opens Plex Web
  Activity or Tautulli Home/Activity. Live Plex/Tautulli validation is deferred
  and is not claimed.
- **Jellyfin / Emby activity.** The optional Jellyfin/Emby card sends the
  configured server address and the user's API key (in the `X-Emby-Token`
  header) to that server's `/Sessions`. The key is stored in
  `~/.local/state/widgetry/credentials.json` (0600), bound to the selected
  source and exact configured server address, and is never written to
  config.json, logs, diagnostics, cache names, or card data. Requests are
  pinned to the configured host and poll every 5-60 seconds (default 10). A
  transient poll failure keeps the last good sessions with a stale marker;
  auth/configuration errors replace them. Optional poster images are fetched
  from the same server's `/Items/<id>/Images/Primary` endpoint with the header
  token and cached under `$XDG_CACHE_HOME/widgetry/posters` with SHA-256
  filenames, bounded to 40 files/32 MiB. User names can be hidden. Clicking
  opens the Jellyfin or Emby web client. Live Jellyfin/Emby validation is
  deferred and is not claimed.
- **Prometheus / Grafana monitoring.** The optional Prometheus card sends
  each configured PromQL check as an instant query to the configured
  Prometheus server's `/api/v1/query`, and optionally reads `/api/v1/alerts`.
  If a Grafana address is set it reads `/api/health`, and with an optional
  Grafana API token (in the `Authorization` header) the Grafana alert API.
  The token is stored in `~/.local/state/widgetry/credentials.json` (0600),
  bound to the exact Grafana address, and never written to config.json,
  URLs, logs, cache keys, or card data. Requests are pinned to the configured
  hosts (no cross-host or HTTPS-to-HTTP redirects); HTTP is used only for an
  `http://` address the user entered, and HTTPS certificates are always
  verified. Addresses with credentials, a query, or a fragment are refused.
  Query text never leaves the configured Prometheus host. A short per-check
  value history (at most 40 samples) is kept in memory only and cleared on
  disable. Live Prometheus/Grafana validation is deferred and is not claimed.
- **Plex server load.** The optional Plex Server Load card uses the same
  Plex `/status/sessions` or Tautulli activity request, token handling, and
  host pinning as the Plex card, but shows only counts (streams, direct play,
  transcodes) and reported bandwidth: no titles, user names, or posters. Its
  optional host rows send the user's PromQL checks to the configured
  Prometheus address only; without one, no Prometheus request is made.
  Streams/transcodes/bandwidth history (at most 40 samples each) is kept in
  memory only and cleared on disable. Live Plex/Tautulli/Prometheus/Grafana
  validation is deferred and is not claimed.
- **AI inference.** The optional AI Inference card reads only status
  endpoints on the addresses the user entered: the vLLM/llama-server
  `/health`, `/v1/models`, and `/metrics`, LiteLLM's public
  `/health/readiness` or `/health/liveliness`, and optional PromQL checks on
  the user's Prometheus. It never sends a prompt or completion, and never
  calls LiteLLM's `/health` (which queries every model): a backend address
  equal to the LiteLLM address is refused, and each backend address is first
  checked with LiteLLM's harmless `/health/liveliness` so a LiteLLM proxy is
  never sent `/health`. The optional backend
  API key is sent only in the `Authorization` header to `/v1/models` and
  `/metrics` on the backend host. Request/token history (at most 40 samples
  each) is kept in memory only and cleared on disable. The card sends no
  notifications. Live validation is deferred and is not claimed.
- **Download clients.** The optional Downloads card reads only status
  endpoints of the SABnzbd or qBittorrent address the user entered
  (SABnzbd `mode=queue` and `mode=history`; qBittorrent
  `/api/v2/transfer/info` and `/api/v2/torrents/info`). It never pauses,
  resumes, adds, or deletes anything. SABnzbd's API requires the API key in
  the request query: it goes only to the configured host and is redacted
  from diagnostics, and cache keys hold only a fingerprint. qBittorrent
  receives the user name and password in one sign-in form
  (`/api/v2/auth/login`); the session cookie it returns is kept in memory
  only, sent only to that host, and dropped on disable. Live
  SABnzbd/qBittorrent validation is deferred and is not claimed.
- **Media management.** The optional Media Management card reads only
  `GET /api/v3/queue`, `/api/v3/calendar`, and `/api/v3/health` from each
  Sonarr or Radarr address the user entered. It never searches, grabs, or
  removes anything. Each server has its own API key, stored per server
  (`api_key:<server id>`) and bound to that server's address; it is sent only
  in the `X-Api-Key` header to that server, never in a URL, and cache keys
  hold only a fingerprint. Live Sonarr/Radarr validation is deferred and is
  not claimed.
- **Local countdowns and collection schedules.** Countdown events and Trash
  rules/exceptions are stored in `config.json` as validated JSON lines and
  never leave the machine. Trash can also read a municipal ICS **file** chosen
  by the user; there is no calendar URL or network refresh. Parsed VEVENTs
  (including local-time conversion, negative BYMONTHDAY, WKST, BYSETPOS, and
  RECURRENCE-ID overrides) are cached in
  the private `~/.cache/widgetry/trash` directory under a SHA-256 of the file
  path, keyed by size and mtime with microseconds. Notifications are opt-in
  and deduplicated; the shared notification state contains only opaque hashes
  and timestamps, never event titles or schedule details.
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
- **Community plugins.** Installed only from a local manifest the user picks
  in Settings. The review shows the source, declared hosts/files/commands,
  and the exact file's SHA-256 is recorded in
  `~/.local/state/widgetry/plugins.json`; a changed manifest disables the
  plugin until it is reviewed again. Plugins are declarative (no plugin code
  is loaded); an API 2 command source additionally needs the exact-argv
  approval above.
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
  - Domains: public RDAP via `rdap.org` (sends the configured domain name)
    and a direct TLS handshake to the configured host:port; no registrar
    credentials and no registrar scraping.
  - Transit Departures: the MBTA, TfL, or Transitous API, as chosen; sends
    the stop ID. Settings also offers optional stop-ID lookup links; they open
    the operator's website in the browser only when the user clicks them, and
    opening Settings makes no such request.
  - Package Tracker: Ship24's tracking API; sends the user's API key and
    tracking numbers.
  - News Feeds: a new feed card is prefilled with Fedora Magazine
    (`https://fedoramagazine.org/feed/`), which it fetches until the user
    changes the list; otherwise each feed address the user entered.
- **User-addressed widgets** (server status, email over IMAP/TLS, GitHub,
  Home Assistant, Pi-hole, Syncthing, Plex/Tautulli, Plex Server Load,
  Jellyfin/Emby, Prometheus/Grafana, AI Inference/LiteLLM, Downloads
  (SABnzbd/qBittorrent), Media Management (Sonarr/Radarr)) contact only
  the address or account the user configured. Secrets live in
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
  `version` 35, `version-name` "1.14.0".
- Removed the CLI, the Python editor, packaging, and layout/Conky import; the
  extension is self-contained.
- Comments in `extension.js`, `lib/approvals.js`, `lib/online.js` no longer
  describe a separate app.
- Dead exports removed (no references anywhere in the repo):
  `lib/scene.js` `isAnchor` (and its `ANCHORS` constant),
  `lib/sources.js` `SYMBOL_RE`, `TEAM_RE`, `STOP_RE`, `ENTITY_RE`.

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
   `lib/plugins.js` `listPluginsSync`, and `lib/workarea.js`. Acceptable for
   prefs; the old `lib/conky.js`, `lib/layouts.js` and their synchronous
   `getent` helper are gone with the CLI and layout import.
3. **Many `catch (_error)` fallbacks** (about 100). Each returns a defined
   fallback (null, empty list, cached value) for a missing or unreadable
   optional file, a failed parse, or a cancelled GIO call. They are not
   blanket wrappers around large bodies, but a reviewer applying the
   "excessive code" test may still ask. The human pass should collapse
   duplicates (e.g. the readers in `approvals.js`, `credentials.js`,
   `workarea.js`, `plugins.js readSync` could share `lib/io.js`).
4. **`lib/python.js`** — resolved: the file was deleted with the CLI and
   Python editor; no Python `repr`/`float` formatting helpers remain.
5. **`CONFIGURATOR_APP_ID` watch** — resolved: removed in Phase 6. The
   desktop now watches only the Settings prefs name
   (`CONFIGURATOR_PREFS_NAME`).
6. **`prefs/testhooks.js`** ships in the zip; it is inert unless
   `WIDGETRY_TEST=1`. A reviewer may ask; keep or move behind the staged copy.
7. **Six stale `eslint-disable` comments** reported by a plain ESLint run
   (`no-control-regex`, `no-await-in-loop`); harmless, tidy during the human
   pass.
8. **Size.** 51 files; the human read-through should look for duplicated
   helpers and over-long comments.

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
