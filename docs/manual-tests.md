# Manual tests

The automated suite runs headless. Xvfb exercises GTK's X11 backend, and
`tests/shell/run.sh` runs the extension in a private headless GNOME Shell
(below), but neither proves behaviour on a real Fedora / GNOME 51 / Wayland
session. Run these before calling a release fully verified.

## Headless GNOME Shell harness

`tests/shell/run.sh` needs `gnome-shell`, `gnome-extensions`, `dbus-daemon`
and `gjs`, and takes about 20 seconds. It never touches your session: it uses a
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
Coverage comes from `tests/shell/coverage-manifest.json`: it lists every
config and its exact type list, the allowed model layouts for every catalog
type, and the generated files written by `tests/shell/make-coverage.js`.
`tests/js/shellconfig.test.js` runs before GNOME Shell starts, so a missing
type, config, or layout fails immediately; the manifest's coverage union must
equal `config.js` `WIDGET_TYPES` (53 types today).
It leaves `desktop.png` (a screenshot of the main config's widgets),
`shell.log`, `timing.txt` (per-callback p95 and maximum) and `result.json` in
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

## Settings window sign-off

Run these on a real GNOME session (46–51). Install with
`scripts/make-zip.sh && gnome-extensions install --force dist/widgetry@brent-holden.github.io.shell-extension.zip`,
log out and back in once so the Extensions app offers Settings, and close
any other extension's settings window first (one prefs window per host).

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
- [ ] Transit departures: open its editor, type a stop, and change Operator.
      The **Find your stop ID** example/hint and the invalid-stop message
      follow the operator, the typed stop is not cleared, and no browser opens
      until **Open** (or **API docs** / **Stop information**) is clicked.
- [ ] Presets and the Appearance page. The Widgets page has no Layout group.
- [ ] **About Widgetry** opens from the Presets group, shows the metadata
      `version-name`, and has no broken icon.
- [ ] Concurrent edits: with two Settings windows (or Settings and a hand
      edit of `config.json`), change a widget in one, then in the other: the
      second reloads and says its last change was not saved; nothing is lost.
- [ ] Close and reopen Settings within 2 s, and again after 10 s.
- [ ] On a 1366×768 (or smaller) display the window fits with the top bar.
- [ ] Turn the extension off in the Extensions app, open Settings: "Desktop
      widgets are off" with Enable works.

## Checklist


- [ ] Fresh user install: `gnome-extensions install --force` the release zip,
      log out/in once, `gnome-extensions enable widgetry@brent-holden.github.io`,
      and confirm the starter layout appears below windows without Shell
      errors.
- [ ] Add, remove, reorder, disable, and edit every widget type; changes appear
      without restarting Settings or the shell.
- [ ] Drag each widget on the Settings desktop preview: the real desktop card
      follows while dragging, lands where the preview shows it, and re-anchors
      to the nearest corner on release. A grid is visible during the drag.
- [ ] Add several widgets to one corner: they stack vertically with a gap and
      do not overlap. Changing a widget's corner moves it to a free slot there.
- [ ] Minimum drag gap: set Appearance scale to 0.75 and use 250-wide cards.
      In the Settings preview, drag a card toward another from the left,
      right, above and below. During the drag it must stop with at least 4 px
      between the cards, and the coordinate perpendicular to the drag must
      not jump. Release and confirm the saved position keeps the gap. Repeat
      with a direct drag on the desktop.
- [ ] Stack drag gap: with two cards in one stack and a third card below,
      drag the stack so the follower approaches the third card. Start one
      drag on the follower. Every member must stop with at least 4 px
      clearance while the stack keeps its 12 px internal spacing. Check both
      the Settings preview and the desktop.
- [ ] Already-too-close drag: start from a layout with two cards closer than
      4 px. Begin a drag without moving: neither card may jump. Move away and
      confirm the drag is allowed; move closer and confirm the card resolves
      to a legal 4 px gap instead of ending closer. Repeat in the Settings
      preview and on the desktop.
- [ ] Rotating stack: three widgets in one stack, first member Rotate stack
      = 5. With Settings closed, one card shows and advances every 5 s;
      opening Settings shows all three stacked. Click an empty part of the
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
      Settings, and confirm the value is kept as "(not installed)" rather
      than replaced. Choosing Default and 100% removes the overrides.
- [ ] With Settings open, drag each widget on the desktop itself: the card
      follows the pointer, snaps to the 4 px grid, and saves on release.
      Closing Settings makes the cards click-through again.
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
      directory 0700), the Settings preview shows the same events, and
      `~/.cache/widgetry/calendar.json` from 0.3.x is gone.
- [ ] GPU on a hybrid laptop with an AMD discrete GPU: while the dGPU is idle,
      `cat /sys/class/drm/card*/device/power/runtime_status` stays
      `suspended` with a GPU widget on the desktop.
- [ ] Weather: search an ambiguous city (e.g. Portland) and pick from the
      list; switch the forecast provider between Open-Meteo and MET Norway and
      confirm the data and click target follow the choice (Windy vs yr.no),
      while Wind, Air Quality, and Stargazing stay on Open-Meteo; check Auto
      units in a US and a non-US locale and the fallback under `LC_ALL=C`; go
      offline and confirm the card keeps the last reading with its age;
      reconnect and confirm it refreshes within 15 minutes for Open-Meteo,
      or by the MET response's `Expires` time for MET Norway.
- [ ] Weather Alerts: add the card and choose a US city; verify active NWS
      event, severity/urgency, effective/expiry times, area, instruction, and
      official alert link; check a city outside US coverage and confirm the
      distinct "Outside coverage" state; go offline and confirm an offline
      state rather than stale "no alerts"; with notifications off, confirm no
      banners; enable a severity threshold, restart Shell or re-add the card,
      and confirm the first sync is silent while a later new alert notifies
      once; a cancelled/expired alert disappears; repeated refreshes do not
      poll faster than the response cache headers allow.
- [ ] Tides: add the card, use the NOAA station lookup link, and enter a valid
      station (for example 9414290); verify the next high and low times and
      heights, the rising/falling state, feet/meters, and the datum choice;
      confirm times follow the station's local standard/daylight clock across
      a DST change rather than the computer's timezone; toggle the 24-hour
      curve; click through to the NOAA station page; enter an invalid station
      and a station/datum with no predictions and confirm distinct states; go
      offline and confirm an offline state rather than stale predictions;
      confirm repeated automatic refreshes and a second card with the same
      station, units, and datum do not fetch again until the daily cache
      rolls over; use the card's manual refresh action and confirm it forces
      a new request; after a transient provider failure, confirm the card
      retries on its own within about five minutes.
- [ ] Domains: add a domain with a real name and verify the RDAP registration
      expiry, registrar, and TLS issuer/subject/expiry; use a host:port with a
      non-443 TLS port; enter a manual expiry for a TLD that does not publish
      one and confirm the source switches to the manual date; check healthy,
      expiring-soon, expired, unknown, and lookup-failed states against a
      fixed clock or short-lived test certificates; confirm an expired or
      self-signed certificate is rejected but still shown as data (no global
      insecure setting and no fallback connection); click the registration row
      to open the RDAP record and the TLS row to open the site; confirm a
      second card with the same domain shares the daily cache and manual
      refresh re-checks; with notifications off, confirm no banners; enable
      notifications, confirm the first sync is silent and a later threshold
      crossing notifies once; confirm notification state contains only opaque
      hashes.
- [ ] Plex: point the card at a real Plex Media Server with a token that can
      see activity and verify movie, episode, music, paused, multiple-session,
      direct-play, direct-stream, and transcode labels; confirm the session
      count, user/player, progress, and Plex Web Activity click target. Confirm
      that Plex Web's `#!/activity` route and Tautulli's `/home` route are the
      right destinations for your versions (the deferred link check). Switch
      the source to Tautulli with an API key and verify the same labels and the
      Tautulli Home/Activity link. Confirm the empty state says "Nobody is
      watching" and is distinct from an unreachable server, a rejected
      token/API key, and stale data. Stop the server between polls and confirm
      the last sessions stay visible with the stale marker, then recover; a
      rejected token must replace them immediately. Switch the source or server
      address and confirm the old secret is withheld until re-entered. Turn off
      Show user names and confirm names disappear; toggle poster art and
      confirm posters appear (Plex should request the 96 px transcode, not the
      original artwork), are cached under
      `$XDG_CACHE_HOME/widgetry/posters` with hashed names, and never put the
      token in a path; delete a cached poster and confirm it is fetched again;
      set refresh below 5 s and above 60 s and confirm the effective poll stays
      within bounds. Live Plex/Tautulli validation is deferred until this
      checklist is run against the real services.
- [ ] Jellyfin / Emby: point the card at a real Jellyfin server with an API key
      that can see sessions and verify movie, episode, music, paused,
      multiple-session, direct-play, direct-stream, and transcode labels;
      confirm the session count, user/player, progress from playback ticks, and
      the Jellyfin web-client click target. Confirm `#!/home` is the right
      destination for your version (the deferred link check). Switch the source
      to Emby with an API key and verify the same labels and the Emby
      web-client (`#!/home.html`) link. Confirm the empty state says "Nobody is
      watching" and is distinct from an unreachable server, a rejected key, and
      stale data. Stop the server between polls and confirm the last sessions
      stay visible with the stale marker, then recover; a rejected key must
      replace them immediately. Switch the source or server address and confirm
      the old key is withheld until re-entered. Turn off Show user names and
      confirm names disappear; toggle poster art and confirm posters appear,
      are fetched from `/Items/<id>/Images/Primary` with the `X-Emby-Token`
      header, are cached under `$XDG_CACHE_HOME/widgetry/posters` with hashed
      names, and never put the key in a path; delete a cached poster and confirm
      it is fetched again; set refresh below 5 s and above 60 s and confirm the
      effective poll stays within bounds. Live Jellyfin/Emby validation is
      deferred until this checklist is run against the real services.
- [ ] Prometheus / Grafana: point the card at the real Prometheus
      (`http://<host>:9091`) and paste the example checks from
      [data-sources.md](data-sources.md#example-checks). First run each query
      in the Prometheus graph page and confirm the metric and label names
      exist (`up`, `nomad_nomad_job_summary_failed` and
      `nomad_nomad_job_summary_running` with `exported_job`,
      `podman_container_health`); fix any example that returns nothing and
      record the corrected query. Confirm OK, Warning, Critical, and No data
      rows (temporarily lower a threshold, or query a missing metric), each
      with its last-success time, and that the sparkline fills in over a few
      refreshes. Enter a deliberately bad query and confirm only that row says
      Bad query with Prometheus's message. Stop Prometheus (or block the port)
      and confirm rows keep their last value with "stale (Unreachable)", then
      recover. Turn Alert summary on and confirm the firing/pending counts and
      alert names match `/alerts`, and that the row opens that page. Click a
      check row and confirm it opens the Prometheus graph for its query, and
      a check with `link` opens that Grafana panel. Add the Grafana address
      and confirm the Grafana row shows its version and database state;
      without a token it must not show an auth error. Add a Viewer
      service-account token and confirm firing/pending Grafana alert counts;
      enter a wrong token and confirm "alerts Auth failed" while the
      Prometheus rows are unaffected. Change the Grafana address and confirm
      the token is withheld until re-entered. If either service is behind
      HTTPS with a self-signed certificate, confirm the card reports it as
      unreachable rather than silently accepting it. Live Prometheus/Grafana
      validation is deferred until this checklist is run against the real
      services.
- [ ] Plex Server Load: add the card with Source Plex, the real server address,
      and a token. With nobody watching, confirm **Idle**, `0 kbps`, and a green
      headline. Start a direct-play stream on the LAN, a direct stream, and a
      forced transcode (lower the client's quality) from outside the LAN;
      confirm the Streams, Direct (green), and Transcoding counts, that the
      hardware/software split matches Plex Web's Activity (hardware only when
      Plex shows "(hw)"), and that the bandwidth total and LAN/WAN split match
      Plex Web's Activity bandwidth within rounding. Lower Transcodes warning to
      1 and confirm the Transcoding row turns amber and says "warning"; set a
      bandwidth limit below the current rate and confirm the Bandwidth row.
      Watch the sparklines fill over several polls. Switch Source to Tautulli
      with its API key and confirm the same counts from Tautulli's totals and
      that clicks open Tautulli Home. Enter a wrong token and confirm only the
      Plex rows show "Sign-in failed". Stop Plex briefly and confirm "stale
      (Offline/Unreachable)" for up to 10 minutes, then the failure. Add the
      Prometheus address (`http://<host>:9091`) and the example host checks
      from [data-sources.md](data-sources.md#example-host-checks); first run
      each query in the Prometheus graph page and confirm
      `nomad_client_host_cpu_total_percent` and
      `nomad_client_host_memory_used`/`_total` exist (Nomad
      `publish_node_metrics`), recording any corrected query. Confirm the host
      rows, that a host row opens the configured Grafana dashboard (or its own
      `link`, or the Prometheus graph without either), and that stopping
      Prometheus marks only the host rows stale/unreachable while the Plex
      rows keep updating. Enter a Prometheus address with `user:pass@` and
      confirm "Invalid address" with no request made. If a GPU exporter is
      added later, add its utilization check and confirm it. Live validation
      is deferred until this checklist is run against the real services.
- [ ] AI Inference (ai-deployment): add the card with Backend **Detect
      automatically**, the GPU node's `http://<host>:8000`, API key
      `no-key-required`, LiteLLM `http://<proxy>:4000`, and Open WebUI
      `http://<host>:3000`. With vLLM running, confirm the row is labelled
      vLLM, **Ready**, `qwen4-35b-a3b 655K ctx`, and that LiteLLM shows OK
      with its version. Confirm Requests, Latency, Tokens (after the second
      poll), and KV cache rows; run a chat in Open WebUI and confirm active
      requests rise, tokens/s roughly matches the benchmark decode speed, and
      the latency row switches from "average since start" to "last …". Clear
      the API key and confirm "Model list needs the API key" while the card
      stays Ready. With `journalctl -f` or a proxy log, confirm only GET
      `/health/liveliness`, `/health`, `/v1/models`, `/metrics`, and
      `/health/readiness` requests
      are made (no `/v1/chat/completions`, no LiteLLM `/health`). Stop vLLM
      and start llama-server (`nomad job stop vllm && nomad job run
      jobs/llama-server.nomad.hcl`); confirm the card shows **Starting**
      ("Loading model"), then llama-server **Ready** with no Latency row and a
      Tokens row with "decode avg". Switch back to vLLM and confirm the card
      stays **Starting** (not Down, no flapping) for the whole 15–20 minute
      cold start, then Ready; record the actual start time and adjust the
      grace if needed. Set the grace to 1 minute with the backend stopped and
      confirm **Down** after a minute. Stop LiteLLM and confirm only its row
      turns red and the headline says "LiteLLM unreachable". Confirm the card
      click opens Open WebUI and the LiteLLM row opens LiteLLM's docs page;
      add a Grafana dashboard URL and confirm backend rows open it. Enter a
      LiteLLM address with `user:pass@` and confirm "Invalid address" with no
      request made. Enter the LiteLLM address as the backend address and
      confirm "This is LiteLLM" with no request to the proxy's `/health`; then
      clear the LiteLLM field (backend still the proxy) and confirm the proxy
      log shows only `GET /health/liveliness`, never `/health`, and the card
      says "This is LiteLLM". Live validation is deferred until this checklist is run
      against the real services.
- [ ] Downloads (SABnzbd): add the card with Client **SABnzbd**, the
      SABnzbd address (`http://<host>:8080`, plus the URL base if one is
      set), and the API key from Config → General → Security. With a
      download running, confirm the headline speed roughly matches SABnzbd's
      own speed (both binary units), the detail shows the queue length,
      remaining size, and time left, and rows show progress, size left,
      speed, and ETA. Pause the queue and confirm **Paused** with no ETA;
      resume and confirm it returns. Let a download fail (or use an NZB with
      missing articles) and confirm a red **Failed** row with SABnzbd's
      message. If practical, set SABnzbd's "Minimum free space" above the
      current free space and confirm **Disk full** and a red Disk space row.
      Enter a wrong key and confirm **Sign-in failed**; stop SABnzbd and
      confirm the last status is kept and marked stale, then **Offline**
      after a restart of the extension. With SABnzbd's own log (or a proxy
      log) confirm only `GET /api?mode=queue` and `mode=history` requests
      are made, and check `journalctl --user -b` and
      `~/.config/widgetry/config.json` for the API key: it must not appear.
      Confirm the card and row clicks open the SABnzbd web UI. Live
      validation is deferred until this checklist is run against the real
      service.
- [ ] Downloads (qBittorrent): add a second card with Client
      **qBittorrent**, its Web UI address, user name, and password. Confirm
      the headline speed and the downloading/stalled/seeding counts match
      qBittorrent's status bar and filters, the upload speed is shown, and
      rows list errored and downloading torrents first. Pause (stop) a
      torrent and confirm it shows **Paused**; with only seeding torrents
      confirm **Seeding**. Enter a wrong password and confirm **Sign-in
      failed** and that qBittorrent's log shows a single failed sign-in
      however long the card stays on screen (no ban); click the title and
      confirm exactly one more attempt; then fix the password and confirm
      the card signs in. Restart
      qBittorrent (invalidating the session) and confirm the card signs in
      again without user action. If qBittorrent bypasses authentication for
      localhost, clear the user name and password and confirm the card still
      works with no `/api/v2/auth/login` request. Confirm the password and
      the SID cookie never appear in `journalctl --user -b`,
      `~/.config/widgetry/config.json`, or `~/.cache/widgetry`, and that the
      clicks open the qBittorrent web UI. Stop qBittorrent and confirm the
      SABnzbd card is unaffected. Live validation is deferred until this
      checklist is run against the real service.
- [ ] Media Management (Sonarr and Radarr): add the card and enter one
      line per server, for example
      `{"kind":"sonarr","url":"http://<host>:8989"}` and
      `{"kind":"radarr","url":"http://<host>:7878"}` (plus any URL base).
      Confirm Widgetry adds an `"id"` to each line and shows one API key row
      per server; paste each server's key from Settings → General → Security
      and confirm the row says "(saved)". Confirm the headline queue count
      matches the two Activity → Queue pages combined, queue rows show
      progress, size left, and time left, and a failed or import-blocked
      item is red/amber with Sonarr's or Radarr's message. Confirm upcoming
      episodes show their local air time and movies the cinema/digital/
      physical release date, and items already downloaded are marked.
      Trigger a health warning (for example disable an indexer's host or
      remove a root folder) and confirm an amber row that opens System →
      Status. Click queue, upcoming, and health rows and confirm they open
      the right page of the right server. Stop Radarr and confirm only its
      row turns stale, then **Offline**, while Sonarr's data stays. Enter a
      wrong key for one server and confirm **Key rejected** for that server
      only. Edit one server's address and confirm its key row loses
      "(saved)" and nothing is sent to the new address until a key is
      entered; reorder the lines and confirm both keys still work. Add
      `"enabled":false` to one line and confirm it is skipped. Check that
      only `GET /api/v3/queue`, `/api/v3/calendar`, and `/api/v3/health` are
      requested (server logs or a proxy), the key travels in `X-Api-Key`,
      and neither key appears in `journalctl --user -b`,
      `~/.config/widgetry/config.json`, or `~/.cache/widgetry`. Record the
      Sonarr and Radarr versions tested. Live validation is deferred until
      this checklist is run against the real services.
- [ ] Countdown: add events with a title, date, time, optional yearly repeat,
      URL, and per-event notification; verify days/hours count down and the
      row opens the URL; confirm a one-shot event stays visible through its
      day and archives the next day; add a yearly Feb 29 event and confirm it
      appears only in leap years; check the countdown across a DST change;
      enable notifications and confirm the first sync is silent, the event
      notifies once at its time, and repeated refreshes do not duplicate it;
      confirm no network access is needed.
- [ ] Trash: add weekly, anchored biweekly, and monthly rules and verify the
      next collection and types; add a skipped holiday and a replacement or
      make-up exception; choose a local municipal ICS file and verify single
      and yearly VEVENTs, EXDATE exclusions, a moved RECURRENCE-ID holiday
      (only the new date appears), and a cached reload after restart; confirm
      no network access is needed; check empty and malformed schedules are
      obvious in Settings and on the card; enable evening-before and/or morning-of
      notifications and confirm each collection notifies once per trigger,
      with the first sync silent.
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
- [ ] Hand edits to `config.json` while Settings is open are picked up and
      not overwritten.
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
