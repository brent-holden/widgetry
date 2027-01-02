# Data sources and privacy

This page describes where Widgetry widgets get their data, what leaves this computer, and the privacy behavior of the weather, alerts, tides, domains, and local-countdown features.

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
| Weather | [Open-Meteo](https://open-meteo.com) (default) or [MET Norway](https://www.met.no/), your choice | The chosen city's coordinates and units, to the selected provider only |
| Severe Weather Alerts | [US National Weather Service](https://www.weather.gov/documentation/services-web-api) active alerts for the chosen point | The chosen city's coordinates (4 decimals), to api.weather.gov only. US and territories only |
| Tides | [NOAA CO-OPS](https://tidesandcurrents.noaa.gov/) high/low and hourly predictions for the configured station | The NOAA station ID, units, and datum, to api.tidesandcurrents.noaa.gov only. No key or account |
| Next Meeting | The same event list as Calendar | No |
| Countdown | The local events you enter in Settings | No |
| Trash | Local weekly/biweekly/monthly rules, exception dates, and an optional ICS file you choose | No. The ICS file is read from disk, never from a URL |
| Stocks | [Yahoo Finance](https://finance.yahoo.com)'s chart API | The ticker symbols you entered |
| News Feeds | Each feed address you entered | A request to each feed's site |
| Server Status | An HTTP request to each address you entered | A request to each address |
| Domains | Public [RDAP](https://rdap.org) for registration expiry and a direct TLS handshake to each configured host:port | The domain name to rdap.org, which redirects to the registry's own RDAP service; a TLS connection to the configured host. No registrar credentials; certificate details stay local |
| Air Quality | [Open-Meteo](https://open-meteo.com)'s air-quality API | The chosen city's coordinates |
| Rain Radar | [RainViewer](https://www.rainviewer.com)'s public radar tiles over [NASA GIBS](https://earthdata.nasa.gov/gibs) imagery. Map tiles are cached in `~/.cache/widgetry/tiles`; the composed picture in `~/.cache/widgetry/radar` | The map tiles around the chosen city (which reveal its area) |
| Stargazing | Open-Meteo's cloud-cover forecast; darkness and the moon are calculated locally | The chosen city's coordinates |
| Sports Scores | ESPN's public scoreboard for the league | Which league you follow |
| ISS & Aurora | [wheretheiss.at](https://wheretheiss.at) and NOAA's planetary Kp index | Nothing about you; distance is calculated locally |
| Transit Departures | The MBTA or TfL API, or [Transitous](https://transitous.org) | The stop ID you entered. The optional Settings lookup links open the operator's website only when you click them |
| Email | Your IMAP server, over TLS (`STATUS` only) | Your user name and password, to your server only |
| GitHub | The GitHub notifications API | Your token, to api.github.com only |
| Package Tracker | [Ship24](https://www.ship24.com)'s tracking API | Your API key and the tracking numbers |
| Home Assistant | Your Home Assistant's REST API | Your token, to your Home Assistant only |
| Pi-hole | Your Pi-hole's API | Your app password, to your Pi-hole only |
| Syncthing | Syncthing's REST API (the key is read from Syncthing's settings on this computer) | Nothing, for this computer; the API key for another device |
| Plex | Your Plex Media Server `/status/sessions`, or Tautulli's activity API | Your Plex token or Tautulli API key, to the configured server only. Plex uses the `X-Plex-Token` header; Tautulli requires `apikey` in the API query, which is redacted from diagnostics |
| Jellyfin / Emby | Your server's `/Sessions` API | Your Jellyfin/Emby API key, to the configured server only, in the `X-Emby-Token` header |
| Prometheus | Your Prometheus `/api/v1/query` (one instant query per check) and `/api/v1/alerts`; optionally your Grafana `/api/health` and alert API | Your PromQL queries, to your Prometheus only. An optional Grafana API token, to your Grafana only, in the `Authorization` header |
| Plex Server Load | The same Plex `/status/sessions` or Tautulli activity API as the Plex card; optionally your Prometheus `/api/v1/query` for host checks | Your Plex token or Tautulli API key, to the configured server only (as for the Plex card). Optional PromQL host checks, to your Prometheus only |
| AI Inference | Your vLLM or llama-server `/health`, `/v1/models`, and `/metrics`; optionally LiteLLM's public `/health/readiness` (or `/health/liveliness`) and your Prometheus `/api/v1/query` | An optional backend API key, to the configured backend only, in the `Authorization` header (only for `/v1/models` and `/metrics`). No prompts or completions are ever sent. Optional PromQL checks, to your Prometheus only |
| Downloads | Your SABnzbd API (`mode=queue`, `mode=history`), or your qBittorrent Web UI API (`/api/v2/auth/login`, `/api/v2/transfer/info`, `/api/v2/torrents/info`) | Your SABnzbd API key, or your qBittorrent user name and password, to the configured client only. SABnzbd requires `apikey` in the API query, which is redacted from diagnostics; the qBittorrent session cookie is kept only in memory |
| Media Management | Your Sonarr and Radarr API v3: `/api/v3/queue`, `/api/v3/calendar`, `/api/v3/health` | Each server's own API key, to that server only, in the `X-Api-Key` header |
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
`Widgetry/<version> (+https://github.com/brent-holden/gnome-ext-widgetry)` user agent as
weather. Each reply is capped at 2 MiB and parsed as data; nothing in it is
run. Requests are shared between cards with the same settings and made at most
once a minute (less often for forecasts, alerts, tides, and domains).

## Weather and privacy

Weather comes from the provider you choose in Settings:

- [Open-Meteo](https://open-meteo.com) (the default), free for non-commercial
  use and needing no account or API key. Its card opens a
  [Windy](https://www.windy.com) forecast map for the city.
- [MET Norway](https://www.met.no/)'s Locationforecast API, which is free and
  needs no key. Its card opens the [yr.no](https://www.yr.no) forecast for the
  city. MET Norway asks clients to identify themselves, so requests carry the
  `Widgetry/<version> (+https://github.com/brent-holden/gnome-ext-widgetry)` user agent
  above; no personal email address is sent. MET Norway data is licensed
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

City search, air quality, stargazing cloud cover, and Wind always use
Open-Meteo, even when the Weather card uses MET Norway.

- You choose the city by name in Widgetry. The name is sent once to
  Open-Meteo's geocoding service to find its coordinates.
- After that, only those coordinates and your unit choice are sent to the
  selected weather provider. Open-Meteo is asked at most once every 15
  minutes per city; MET Norway is never asked before the `Expires` time in its
  last response and uses `If-Modified-Since` so an unchanged forecast is not
  downloaded again. Widgetry never looks up your location from your IP
  address, and sends no identifiers beyond the user agent above.
- Results are cached in `~/.cache/widgetry/weather` (a private directory),
  shared by Settings and the desktop. The cache filename contains the rounded
  coordinates and units (for example `52.520_13.405_celsius.json`, with a
  provider suffix for MET Norway). This coordinate-bearing filename is the
  intentional compatibility exception to the hashed/fingerprinted cache names
  used by other online widgets, and it is why the directory is private. If
  you're offline, the card keeps showing the last reading and says how old it
  is.
- **Automatic** units follow your locale (Fahrenheit for US-style regions,
  Celsius elsewhere). C/POSIX or unknown locales use the explicit **Fallback
  for Automatic units** setting. That fallback itself defaults from your
  locale where it identifies a region (Fahrenheit for US-style regions,
  Celsius elsewhere), and you can change it.
- Clicking the Weather card opens the selected provider's forecast for the
  city's coordinates in your browser: Windy for Open-Meteo or yr.no for MET
  Norway. Clicking the Wind card opens Windy's wind map. Nothing is sent to
  either site until you click.

### Severe weather alerts (United States)

The Weather Alerts card uses the [National Weather Service API](https://www.weather.gov/documentation/services-web-api)
at `api.weather.gov`, which needs no API key. It covers the United States and
its territories; **it does not provide European or worldwide alerts**. The
selected city's coordinates (four decimal places) are sent to NWS with the
same project user agent as the other online widgets. Alert text and geometry
are never executed. Responses stay in memory; there is no coordinate-bearing
alert cache file.

NWS alerts are checked about every 15 minutes, and later when the response's
`Cache-Control`/`Expires` says the data is fresh for longer. HTTP 429/503
`Retry-After` is honored. Cancelled and expired alerts are removed, and
updates replace the alerts they reference. The card distinguishes no alerts,
being outside NWS coverage, offline mode, and provider errors. Clicking an
alert opens its official NWS alert record.

Desktop notifications are **off by default**. If you turn them on, choose a
severity threshold (moderate, severe, or extreme). The first successful check
only establishes a baseline, so alerts already active when the card starts do
not announce themselves. Later alerts are deduplicated by event, area, start
time, and notification eligibility; the small state file
`$XDG_STATE_HOME/widgetry/notifications.json` stores only opaque hashes and
timestamps, never alert text or coordinates.

**European follow-up decision:** [MeteoAlarm](https://www.meteoalarm.org/) was
evaluated as a possible second provider. Its legacy country Atom feeds need a
region-mapping and feed-parser design. The newer MeteoGate EDR API does offer
GeoJSON spatio-temporal queries, but it requires an API key and a separate
provider/authentication and terms design. MeteoAlarm support is therefore
deferred to a follow-up task; this release does not claim European coverage.

### NOAA tides

The Tides card uses [NOAA CO-OPS](https://tidesandcurrents.noaa.gov/) predictions
for a station you choose by ID. Settings links to NOAA's station map and shows
an example ID; no account or API key is needed. Enter a US coastal, Great Lakes,
or territorial station that offers tide predictions.

- **Units and datum** are explicit: feet or meters, and a choice of MLLW, MSL,
  MTL, MHW, MLW, NAVD88, or station datum. Heights are shown exactly in the
  selected datum; the default is MLLW.
- **Station time zone and DST** are handled from NOAA's own data. Prediction
  times are requested in local standard time (`lst`, which never includes
  DST) and compared with NOAA's `lst_ldt` product to detect whether the
  station actually applies daylight time. This avoids trusting the
  `observedst` metadata flag alone: some stations, including Pearl Harbor,
  report it while staying on standard time year-round. The card shows the
  next high and low with heights, the current rising/falling state when it
  can be derived, and an optional 24-hour curve.
- **Caching** is daily per station, units, and datum, so opening Settings or
  adding a second card does not repeatedly download the same predictions. The
  card keeps recomputing the next tide from the cached predictions as the day
  advances. A transient provider failure is retried after about five minutes;
  the card's manual refresh action always forces a new request. There is no
  coordinate-bearing tide cache: only the station ID is sent to NOAA.
- **Failures are distinct**: an unknown station, a station without predictions
  for the chosen datum, an empty response, offline mode, and provider errors
  each have their own state. Clicking the card opens the NOAA station page.

### Domain expiry and TLS health

The Domains card tracks registration expiry and the TLS certificate of each
configured `host:port`.

- **Registration expiry** comes from public [RDAP](https://rdap.org), which
  redirects to the registry's own RDAP service; no registrar account is used
  and no registrar page is scraped. Where a TLD or registrar does not publish
  an expiration event, enter a manual `expires` date (`YYYY-MM-DD`) in the
  domain's JSON line. RDAP is used when available, the manual date is the
  fallback, and the row says which source it is showing. An unsupported or
  missing record is "unknown"; a network/server failure is "lookup failed".
- **TLS health** is a direct, one-shot diagnostic connection to the configured
  host and port (443 unless set). It records the peer certificate's issuer,
  subject, fingerprint, and expiry, plus any validation errors. A certificate
  that fails normal verification is rejected and reported as data; the probe
  never disables verification globally and never makes an insecure fallback
  connection. No application request is sent over the probe.
- **Caching** is daily per domain and per TLS endpoint, so one failing
  registry or host does not blank another's last good data. Warning
  thresholds are configurable separately for registration and TLS. The
  registration row opens the RDAP record; the TLS row opens the site.
- **Notifications** are off by default. When enabled, an expiring or expired
  registration/certificate notifies once per threshold; the shared
  notification state contains only opaque hashes and timestamps, never domain
  details.

### Plex Now Playing

The Plex card shows active sessions from your own Plex Media Server or from
Tautulli. It is read-only: it never controls playback.

- **Source and sign-in.** Choose Plex or Tautulli and enter the server address.
  Plex uses `/status/sessions` and sends the token in the `X-Plex-Token`
  header; use a Plex account that can see the server's activity (normally the
  server owner/admin). Tautulli uses `cmd=activity` with the API key from
  Tautulli's Settings → Web Interface → API. The secret is stored in
  `~/.local/state/widgetry/credentials.json` (mode 0600), bound to the chosen
  source and exact server address, never in `config.json`, logs, cache names,
  or card data. Changing the source or address withholds the old secret rather
  than sending it to a different service. Tautulli requires `apikey` in the
  request query: it is on the wire, but diagnostics redact it and the cache
  identity contains only a fingerprint.
- **What it shows.** The session count and one row per session: movie title
  and year, `Series · SxxEyy · Episode`, or `Artist · Track · Album`; the
  user and player; Playing/Paused/Buffering; progress; and Direct play,
  Direct stream, or Transcode. "Nobody is watching" is distinct from an
  unreachable server, a rejected token/API key, and stale data. Turn off
  **Show user names** to keep names out of the card and its model.
- **Refresh and failures.** The refresh interval is clamped to 5-60 seconds
  (default 10 s) so a hand-edited config cannot turn it into a per-frame
  request. A title click refreshes immediately. A transient poll failure
  (unreachable server, offline, rate limit, or an unreadable reply) keeps the
  last good session list and marks it stale; the next successful poll replaces
  it. A rejected token/API key, a missing credential, or a blocked redirect is
  shown immediately instead. Data older than the normal stale window (three
  refresh intervals, at least 15 minutes) is marked out of date.
- **Posters and clicks.** Optional poster art is fetched from the configured
  server and cached in the private `$XDG_CACHE_HOME/widgetry/posters`
  directory. Plex is asked for a small 96 px transcode instead of the original
  artwork. Downloads that reach the HTTP layer's 2 MiB cap are rejected rather
  than cached as a truncated image. Filenames are SHA-256 hashes of provider,
  server, and thumbnail path, so no token appears in a path; the cache is
  bounded to 40 files and 32 MiB, and missing/pruned files are fetched again.
  Clicking the card or a session opens Plex Web's Activity view, or Tautulli's
  Home/Activity page, in your browser.
- **Live validation remains a manual residual.** The parsers and states are
  fixture-tested, and the implementation is complete and released (v1.8.0).
  The owner's reconciliation decision closes the Asana task; the live
  checklist in [manual-tests.md](manual-tests.md) remains as residual
  validation. Validate your server URL, token/API-key permissions, session
  labels, posters, and click targets before relying on it.

### Jellyfin / Emby activity

The Jellyfin / Emby card reuses the Plex activity card and model. It is
read-only: it never controls playback.

- **Source and sign-in.** Choose Jellyfin or Emby and enter the server address.
  Both use `/Sessions` and send the API key in the `X-Emby-Token` header, so it
  is not in the request URL. Create the key in the server's API Keys settings
  (Jellyfin: Dashboard → Advanced → API Keys; Emby: Manage Emby Server → API
  Keys). The key is stored in `~/.local/state/widgetry/credentials.json`
  (mode 0600), bound to the selected source and exact server address, never in
  `config.json`, logs, cache names, or card data. Changing the source or
  address withholds the old key rather than sending it to a different service.
- **What it shows.** The session count and one row per session: movie title
  and year, `Series · SxxEyy · Episode`, or `Artist · Track · Album`; the user
  and player; Playing/Paused; progress from `PositionTicks`/`RunTimeTicks`;
  and Direct play, Direct stream, or Transcode from `PlayState.PlayMethod`
  (with `TranscodingInfo` as a fallback). "Nobody is watching" is distinct from
  an unreachable server, a rejected key, and stale data. Turn off **Show user
  names** to keep names out of the card and its model.
- **Refresh and failures.** The same 5-60 second clamp (default 10 s), stale
  last-good behavior, and immediate auth/redirect errors as the Plex card
  apply. A title click refreshes immediately.
- **Posters and clicks.** Optional poster art is fetched from the configured
  server's `/Items/<id>/Images/Primary` endpoint with the key in the
  `X-Emby-Token` header and cached under
  `$XDG_CACHE_HOME/widgetry/posters` with hashed names, bounded to 40 files
  and 32 MiB. Clicking the card or a session opens the Jellyfin web client
  (`#!/home`) or Emby web client (`#!/home.html`) in your browser.
- **Live validation remains a manual residual.** The parsers and states are
  fixture-tested against Jellyfin and Emby response shapes, and the
  implementation is complete and released (v1.9.0). The owner's
  reconciliation decision closes the Asana task; the live checklist in
  [manual-tests.md](manual-tests.md) remains as residual validation. Validate
  your server URL, API-key permissions, session labels, posters, and
  web-client links before relying on it.

### Prometheus / Grafana monitoring

The Prometheus card runs a small list of your own checks against your
Prometheus server. It is read-only: it never writes rules, silences, or
dashboards.

- **Checks.** Enter the Prometheus address (default
  `http://127.0.0.1:9091`, the port used by the `nomad-mediaserver-packs`
  Prometheus job) and up to 12 checks, one JSON object per line:
  `{"label": "...", "query": "...", "unit": "...", "warn": 1, "critical": 0,
  "link": "https://..."}`. Only `label` and `query` are required. Each check
  is one instant query to `/api/v1/query`. If `critical` is below `warn`, low
  values are bad (an "is it up" check); otherwise high values are bad, and a
  lone threshold is an upper limit. When a query returns several series, the
  worst one sets the state and value. `unit` is a display suffix; `bytes` or
  `B` is scaled to KiB/MiB/GiB.
- **States.** Every check has its own row and its own cache entry, so one bad
  query, timeout, or auth failure never blanks the card. A row shows OK,
  Warning, Critical, No data (the query matched nothing, or only NaN/Inf),
  or the failure (Unreachable, Timed out, Bad query with Prometheus's own
  message, Auth failed, Unexpected reply, Redirect blocked). A timeout or an
  unreachable server keeps the last good value with a "stale" marker for at
  most 10 minutes (or three refresh intervals, if longer) after it last
  succeeded; after that the row shows the failure. A stale check is never
  summarized as OK: the headline shows the failure and counts stale checks.
  Bad PromQL and auth failures replace the value at once, and every failure
  still shows when the check last succeeded. Each row also shows when it
  last evaluated successfully and a short sparkline of recent values. The
  history is kept in memory only (at most 40 samples per check), is never
  written to disk, and is cleared when the extension is disabled. Editing a
  check's label, query, unit, or thresholds starts its history afresh.
- **Alerts.** With **Alert summary** on, the card reads `/api/v1/alerts` and
  adds an Alerts row with the firing and pending counts and the firing alert
  names. Prometheus serves this only when it has alerting rules loaded.
- **Grafana (optional).** Enter the Grafana address to add a Grafana row from
  the unauthenticated `/api/health` endpoint (version and database state; a
  503 with `"database": "failing"` is shown as critical). With a Grafana API
  token (a service-account token with Viewer access is enough), the row also
  counts firing and pending Grafana-managed alerts from
  `/api/alertmanager/grafana/api/v2/alerts`; without a token, alert counts are
  skipped rather than shown as an auth failure. The token is stored in
  `~/.local/state/widgetry/credentials.json` (mode 0600), bound to the exact
  Grafana address, and sent only in the `Authorization` header. It never
  appears in `config.json`, URLs, logs, cache keys, or card data, and changing
  the address withholds it.
- **Network rules.** Requests go only to the Prometheus and Grafana addresses
  you entered, and redirects are followed only on the same host (never from
  HTTPS to HTTP). Plain HTTP is used only when you typed an `http://` address,
  for example a LAN host; HTTPS certificates are always verified. Addresses
  with a user name/password, query string, or fragment are refused and shown
  as "Invalid address" (nothing is fetched from them), so credentials cannot
  ride in a URL. A reverse-proxy path prefix
  (`https://host/prometheus`) is fine.
- **Clicks.** A check row opens its own `link` (for example a Grafana panel)
  or the Prometheus graph for its query. The Alerts row opens Prometheus's
  alerts page. The card and the Grafana row open the dashboard URL you set, or
  the Prometheus graph page and Grafana's dashboard list.

#### Example checks

These are derived from the local `nomad-mediaserver-packs` and
`ai-deployment` repositories. That Prometheus scrapes `nomad`, `consul`,
`podman-exporter`, `prometheus`, and `grafana`; vLLM, llama-server, and
LiteLLM are Nomad jobs with Consul health checks but are not scraped
directly, so their checks use Nomad's job-summary metrics. **The metric and
label names have not yet been verified against a live server**; check each
query in the Prometheus graph page first.

```json
{"label": "Down targets", "query": "count(up == 0) or vector(0)", "warn": 1, "critical": 3}
{"label": "Grafana up", "query": "min(up{job=\"grafana\"})", "warn": 1, "critical": 0}
{"label": "Failed Nomad allocs", "query": "sum(nomad_nomad_job_summary_failed) or vector(0)", "warn": 1}
{"label": "fileflows-health failures", "query": "sum(nomad_nomad_job_summary_failed{exported_job=~\"fileflows-health.*\"}) or vector(0)", "warn": 1}
{"label": "vLLM running", "query": "sum(nomad_nomad_job_summary_running{exported_job=\"vllm\"}) or vector(0)", "warn": 1, "critical": 0}
{"label": "llama-server running", "query": "sum(nomad_nomad_job_summary_running{exported_job=\"llama-server\"}) or vector(0)", "warn": 1, "critical": 0}
{"label": "LiteLLM running", "query": "sum(nomad_nomad_job_summary_running{exported_job=\"litellm\"}) or vector(0)", "warn": 1, "critical": 0}
{"label": "Unhealthy containers", "query": "count(podman_container_health == 1) or vector(0)", "warn": 1, "critical": 2}
```

Notes on the examples:

- Nomad's job-summary gauges are published by the Nomad servers with the job
  name in `exported_job` (Prometheus's own `job` label holds the scrape job,
  `nomad`). The `fileflows-health` README in `nomad-mediaserver-packs` relies
  on `job_summary.failed` for alerting. `job_summary_failed` counts failed
  allocations kept in the job summary, so it stays raised until Nomad
  garbage-collects them; use `increase(...[4h])` if you want a check that
  clears by itself.
- `podman_container_health` comes from prometheus-podman-exporter (0 healthy,
  1 unhealthy, 2 starting) and needs containers with health checks.
- If you add scrape jobs for vLLM (`/metrics`) or llama-server (started with
  `--metrics`), their own gauges work too, for example
  `sum(vllm:num_requests_running)` or `sum(llamacpp:requests_processing)`.
  LiteLLM's `/health/liveliness` is a plain HTTP check; use the Server Status
  card for it, or the Nomad job-summary check above.
- `or vector(0)` turns "nothing matched" into 0, so a healthy cluster shows OK
  rather than No data.

- **Live validation is still required.** URL building, response parsing,
  thresholds, alert counting, stale handling, and history are fixture-tested,
  but the card has not been exercised against your live Prometheus or Grafana
  from this environment. The owner's reconciliation decision keeps the Asana
  task open until the checklist in [manual-tests.md](manual-tests.md) has been
  run, including verification of the example metric names above.

### Plex server load

The Plex Server Load card is a second Plex card for how busy the server is.
It reuses the Plex card's source, sign-in, and fetch path; it shows no titles,
user names, or posters.

- **What it shows.** Active streams (playing/paused), a **Direct** row
  (direct play plus direct stream, in green) and a separate **Transcoding**
  row (hardware and software counts), and the total reported bandwidth with
  its LAN/WAN split. Plex reports bandwidth per session in `Session.bandwidth`
  (kilobits per second); Tautulli reports server-wide `total_bandwidth`,
  `lan_bandwidth`, `wan_bandwidth`, and `stream_count_*` totals, which are used
  when present. Bandwidth is shown in decimal kbps/Mbps/Gbps. An idle server
  shows **Idle** and `0 kbps`; a server that does not report bandwidth shows
  `–` and "Not reported", never a made-up zero. If only some Plex sessions
  report bandwidth, the sum is shown as a lower bound (`≥ 26.2 Mbps`) with
  "partial: N of M streams reporting". A transcode is counted as
  hardware only when Plex names the decoder/encoder it used or reports a full
  hardware pipeline (Tautulli: `transcode_hw_decoding`/`encoding`), not when
  hardware was merely requested.
- **Thresholds.** Transcode count and bandwidth (Mbps) each have a warning
  and critical limit; 0 turns a limit off. Both are always "higher is worse":
  entering critical below warning never makes low values (or an idle server)
  bad. Defaults: transcodes warn at 2 and
  are critical at 4, bandwidth limits off. Crossing one colours that row amber
  or red and says so in the row text.
- **History.** Streams, transcodes, and bandwidth each keep a short sparkline
  (at most 40 samples, one per successful poll) in memory only. It is never
  written to disk and is cleared when the extension is disabled or the server
  address/source changes.
- **Host CPU, memory, and GPU.** Plex does not expose host utilization, so
  the card does not pretend to. To add host rows, enter a Prometheus address
  and up to 12 checks in the same JSON-line format as the Prometheus card
  (label, query, optional unit, warn, critical, link). Each check is evaluated
  under its own cache key with the same OK/warning/critical/no-data/failure
  states, stale cap, and history as the Prometheus card. Without a Prometheus
  address the card is Plex-only and makes no Prometheus requests. A refused
  address (with credentials, a query, or a fragment) shows "Invalid address"
  and is never contacted.
- **Independence.** A Plex failure (sign-in, unreachable, bad reply) replaces
  only the Plex rows; the host rows keep working, and a Prometheus failure
  never hides the Plex numbers. When Plex is briefly unreachable the last good
  numbers stay, marked "stale (…)", for at most 10 minutes; after that the
  failure itself is shown. Sign-in and redirect failures replace them at once.
- **Clicks.** The card and the Plex rows open Plex Web's Activity view (or
  Tautulli's Home). A host row opens its own `link` if set, otherwise the
  configured Grafana dashboard, otherwise the Prometheus graph for its query.
- **Network rules.** The Plex token is sent only in the `X-Plex-Token` header;
  the Tautulli API key must be in the query string and is redacted from
  diagnostics, with only a fingerprint in cache keys. Every request is pinned
  to its configured host (no cross-host or HTTPS-to-HTTP redirects), HTTP is
  used only for an `http://` address you entered, and HTTPS certificates are
  always verified. The token is stored per card, bound to the source and
  server address, so a new Plex Server Load card needs the token entered once.

#### Example host checks

The `nomad-mediaserver-packs` Prometheus (port 9091) scrapes Nomad, Consul,
podman-exporter, Prometheus, and Grafana. Host CPU and memory are available
from Nomad's client host gauges when the Nomad client has
`telemetry { publish_node_metrics = true }`; the Prometheus job adds a `node`
label. **These names come from Nomad's source and the scrape config, not from
a live server**; check each query in the Prometheus graph page first.

```json
{"label": "CPU", "query": "avg(nomad_client_host_cpu_total_percent)", "unit": "%", "warn": 80, "critical": 95}
{"label": "Memory", "query": "100 * sum(nomad_client_host_memory_used) / sum(nomad_client_host_memory_total)", "unit": "%", "warn": 85, "critical": 95}
{"label": "Plex container CPU", "query": "100 * sum(rate(podman_container_cpu_seconds_total{name=~\"plex.*\"}[5m]))", "unit": "%", "warn": 200}
```

- On a multi-node cluster, add `{node="<name>"}` to the Nomad queries to show
  only the Plex host.
- The podman-exporter container metrics need the exporter's container
  collectors enabled; the container name filter depends on how Nomad names the
  Plex container on your host.
- No GPU exporter is scraped by that Prometheus, so there is no GPU example.
  If you add one (for example an Intel GPU exporter for the Arc card used for
  hardware transcoding), add its utilization gauge as another check.

- **Live validation is still required.** Parsing, counting, bandwidth
  formatting, thresholds, history, stale handling, and the Plex-only and
  Plex+Prometheus paths are fixture-tested, but the card has not been run
  against a live Plex, Tautulli, Prometheus, or Grafana from this environment.
  The owner's reconciliation decision keeps the Asana task open until the
  checklist in [manual-tests.md](manual-tests.md) has been run, including
  verification of the example host metric names above.

### AI inference server status

The AI Inference card watches one self-hosted LLM backend (vLLM or
llama.cpp's llama-server), optionally the LiteLLM proxy in front of it, and
optionally GPU/host checks from Prometheus. It reads status endpoints only:
it never sends a prompt, completion, or embedding request to make the card
look alive.

- **Backend and detection.** One backend address is probed (default
  `http://127.0.0.1:8000`). In the reference deployment vLLM and llama-server
  share port 8000 and only one runs at a time, so the card reports the one it
  finds there; it never assumes both. With Backend set to **Detect
  automatically**, the backend is recognised from `/v1/models` (`owned_by`
  `vllm` or `llamacpp`), then from `/health` (vLLM answers an empty 200,
  llama-server `{"status":"ok"}`), then from the `vllm:`/`llamacpp:` metric
  prefix. Choosing vLLM or llama-server explicitly fixes the label and the
  startup hint; if the detected backend differs, the row says "found …".
- **Never LiteLLM as a backend.** LiteLLM's `/health` sends a real request
  to every model, so the card never probes a LiteLLM address as a backend. A
  backend address on the same origin (scheme, host, port) as the LiteLLM
  address is refused with "This is LiteLLM" and no request. Before the first
  `/health` on any backend address, and again after every failure, the card
  sends one `GET /health/liveliness` (no key). vLLM answers that path 404 and
  llama-server 404/401/503; a LiteLLM "I'm alive!" answer means `/health` is
  never called on that address and the card shows "This is LiteLLM"
  (rechecked with the same safe probe at most every 10 minutes). If the probe
  gets no answer at all, `/health` is not sent that round either.
- **Health and model.** `/health` decides Ready. The model name (and vLLM's
  `max_model_len`, shown as e.g. `655K ctx`) comes from `/v1/models`, read
  after every restart and at most every 5 minutes while the backend stays up.
  vLLM started with `--api-key` requires that key for `/v1/models`; without
  it the backend still shows Ready, with "Model list needs the API key".
- **Slow starts.** vLLM can take 15–20 minutes to load a large model and does
  not answer at all meanwhile; llama-server answers 503 "Loading model". A
  backend that is not answering is shown as **Starting** (amber, with how long
  it has been and a backend-specific hint) for the **startup grace** (default
  25 minutes, 1–120), counted from the first failed check the card saw, and
  only then as **Down** (or **Stalled** if it is still explicitly loading).
  The outage start is not reset by each failed poll, so the card changes
  state at most once per outage instead of flapping. A backend that was ready
  and misses a poll or two keeps showing Ready, marked stale, for about a
  minute. A backend that drops three or more times within 10 minutes is
  shown as **Restarting** (red) instead of alternating Ready/stale, until it
  has been stable for 10 minutes. This card sends no desktop notifications. Wrong addresses (404),
  refused sign-in, and cross-host redirects are shown at once, not as
  Starting.
- **Metrics, only when real.** While the backend is ready, `/metrics` is read
  (at most every 15 seconds). Rows appear only for series the backend
  actually reports:
  - **Requests:** running and waiting requests (vLLM
    `vllm:num_requests_running`/`_waiting`; llama-server
    `llamacpp:requests_processing`/`_deferred`), plus finished requests per
    minute from `vllm:request_success_total` (vLLM only).
  - **Latency:** mean end-to-end latency and time to first token from vLLM's
    `vllm:e2e_request_latency_seconds` and `vllm:time_to_first_token_seconds`
    histograms, over the last poll window when requests finished in it,
    otherwise the average since the backend started (labelled so).
    llama-server reports neither, so it has no Latency row.
  - **Tokens:** generated and prompt tokens per second from the token
    counters between two scrapes (the first scrape shows "Waiting for a
    second sample"; a counter reset after a restart skips one window), plus
    llama-server's own average `llamacpp:predicted_tokens_seconds`.
  - **KV cache:** `vllm:kv_cache_usage_perc` (or the older
    `vllm:gpu_cache_usage_perc`) or `llamacpp:kv_cache_usage_ratio`. This is
    the share of the KV cache in use, **not** total VRAM.
  Active requests and tokens per second keep a short in-memory sparkline (at
  most 40 samples), cleared on disable and restarted after every outage (a
  scrape from before an outage is never shown as current, and no rate spans
  one). With several engines (data parallel), KV cache shows the fullest
  engine. If `/metrics` is missing
  (llama-server without `--metrics` answers 501) the card stays health-only
  with a "Metrics: Not available" row whose hint fits the backend;
  llama-server started with `--api-key`
  needs the key for `/metrics` too.
- **GPU and VRAM.** Neither backend exposes GPU utilization or total VRAM, so
  the card does not invent them. To add them, enter a Prometheus address and
  checks in the same JSON-line format as the Prometheus card, for whatever GPU
  exporter you run. Each check has its own cache key, stale cap, and history,
  exactly as on the Plex Server Load card.
- **LiteLLM.** With a LiteLLM address, the card reads the public
  `/health/readiness` (falling back to `/health/liveliness` on older proxies)
  and shows OK with the proxy version, Unhealthy with its reason, or the
  failure. It needs no key. LiteLLM's `/health` endpoint is **never** called,
  because it sends a real request to every configured model. A LiteLLM
  failure keeps the headline from turning green and adds "LiteLLM …" to it,
  but never hides the backend rows, and a backend failure never hides the
  LiteLLM row.
- **Clicks.** The card opens Open WebUI if its address is set, otherwise the
  Grafana dashboard, otherwise LiteLLM's docs page (the proxy root). Backend
  and metric rows open the Grafana dashboard (or Open WebUI); the LiteLLM row
  opens LiteLLM's docs page.
- **Network rules.** The optional API key is stored per card, bound to the
  backend address, sent only in the `Authorization` header and only to
  `/v1/models` and `/metrics` on that host, never to `/health`, LiteLLM, or
  Prometheus. Cache keys contain only a fingerprint of it. Every request is
  pinned to its configured host (no cross-host or HTTPS-to-HTTP redirects),
  HTTP is used only for an `http://` address you entered, and HTTPS
  certificates are always verified. Addresses with a user name, password,
  query, or `#` part are refused and never contacted.

#### The ai-deployment layout

For the reference Nomad deployment (`ai-deployment` repo): backend
`http://<gpu-node>:8000` (vLLM, or llama-server as the fallback, never both),
LiteLLM `http://<proxy-node>:4000`, Open WebUI `http://<gpu-node>:3000`.
Both backends there run with `--api-key no-key-required`; enter that value as
the backend API key so the model list and llama-server's metrics are readable.
llama-server there runs with `--metrics`; vLLM always serves `/metrics`.

- **Live validation remains a manual residual.** Both backends' health,
  model-list, and metrics shapes, the startup and outage states, and the
  LiteLLM failure states are fixture-tested, and the implementation is
  complete and released (v1.12.0). The owner's reconciliation decision closes
  the Asana task; the live checklist in [manual-tests.md](manual-tests.md)
  remains as residual validation. The card has not been run against the live
  ai-deployment services from this environment.

### Download clients (SABnzbd and qBittorrent)

The Downloads card shows one download client: SABnzbd (Usenet) or
qBittorrent (torrents). It is read-only: it never pauses, resumes, adds,
removes, or reprioritizes anything. Transmission is not supported yet.

- **Setup.** Choose the client and enter its Web UI address, including any
  URL base (for example `http://192.0.2.20:8080/sabnzbd`). For SABnzbd, paste
  the API key from SABnzbd's Config → General → Security (API Key; the NZB key
  is not enough). For qBittorrent, enter the Web UI user name and password
  (Tools → Options → Web UI). If qBittorrent is set to bypass authentication
  for clients on localhost or a whitelisted subnet, leave both empty and the
  card reads the API without signing in. In the nomad-mediaserver-packs layout
  SABnzbd listens on port 8080; qBittorrent's own default Web UI port is also
  8080, so give each its own address.
- **Secrets.** The API key or password is stored in
  `~/.local/state/widgetry/credentials.json` (mode 0600), bound to the chosen
  client and exact address, never in `config.json`, logs, cache names, or card
  data. Changing the client or address withholds the old secret rather than
  sending it elsewhere. SABnzbd's API requires `apikey` in the request query:
  it is on the wire, but diagnostics redact it and the cache identity contains
  only a fingerprint. qBittorrent receives the password once in a sign-in form
  (`POST /api/v2/auth/login`) and answers with a session cookie. The cookie is
  kept only in memory, sent only to the same host, and dropped when the
  extension is disabled; the card signs in again when qBittorrent rejects it.
  A rejected sign-in is not repeated: qBittorrent bans an address after a
  few failures (five by default, for an hour), so after "Sign-in failed" or
  "Sign-in blocked" the card stops signing in with those credentials until
  you change the password, user name, or address, or click the card's title
  to refresh it (one more attempt).
- **What it shows.** The headline is the current download speed while
  something is downloading, otherwise the state: Idle, Queued, Paused,
  Stalled, Checking, Seeding, Error, or Disk full. SABnzbd's detail line shows
  the queue length, remaining size, and time left; qBittorrent's shows how
  many torrents are downloading, stalled, seeding, or errored, the time left,
  and the upload speed. Rows show up to the chosen number of items (errors and
  active downloads first) with progress, remaining size, speed, and ETA. Sizes
  and speeds use binary units (KiB, MiB, GiB), as qBittorrent does; SABnzbd's
  own "MB"/"GB" are binary too. An unknown or infinite ETA is shown as `∞`.
- **SABnzbd specifics.** A queue reporting Downloading at 0 B/s is shown as
  Stalled, and a running queue whose items are all paused individually as
  Paused. When SABnzbd pauses the queue and less than 1 GiB is free in its
  download or complete folder, the card shows Disk full and a Disk space row
  (SABnzbd pauses itself below its own "Minimum free space" setting); with
  less than 1 GiB free while running, the row is a warning. Up to two recent
  failures from the history (last 10 entries) are shown with SABnzbd's failure
  message. A history failure keeps the queue and the last good history.
- **qBittorrent specifics.** qBittorrent 4 and 5 state names are both
  understood (`pausedDL`/`stoppedDL`, `pausedUP`/`stoppedUP`); completed,
  stopped torrents are counted but not listed. The full torrent list gives
  exact counts. If it reaches the 2 MiB reply cap (roughly a thousand or more
  torrents), the card falls back to the incomplete torrents only and marks the
  list Partial (seeding counts are then unknown). qBittorrent does not report
  free disk space in these endpoints, so a full disk appears as errored
  torrents rather than "Disk full".
- **Refresh and failures.** The refresh interval is clamped to 5-300 seconds
  (default 15 s). A transient failure (unreachable, offline, rate limited, or
  an unreadable reply) keeps the last good status and marks it stale for up
  to ten minutes (or three refresh intervals, if longer), then shows the
  failure itself so an old speed does not linger; a
  rejected key or password, a missing credential, or a blocked redirect is
  shown immediately. Each client address has its own cache entry (cards
  with identical settings share it), so one unreachable client never blanks
  another card.
- **Clicks and network rules.** Clicking the card or a row opens the client's
  own web UI. Every request is pinned to the configured host (no cross-host or
  HTTPS-to-HTTP redirects), HTTP is used only for an `http://` address you
  entered, and HTTPS certificates are always verified. Addresses with a user
  name, password, query, or `#` part are refused and never contacted.
- **Live validation remains a manual residual.** The parsers, states,
  sign-in flow, and redaction are fixture-tested, and the implementation is
  complete and released (v1.13.0). The owner's reconciliation decision closes
  the Asana task; the live checklist in [manual-tests.md](manual-tests.md)
  remains as residual validation. The card has not been run against a live
  SABnzbd or qBittorrent from this environment.

### Media management (Sonarr and Radarr)

The Media Management card combines one or more Sonarr and Radarr servers:
their download queues, what is coming up, and their health warnings. It is
read-only: it never searches, grabs, removes, blocklists, or changes anything.
It is the *arr view of wanted and queued media; the Downloads card is the
download-client view. Lidarr and Prowlarr are planned for the same card.

- **Supported versions and permissions.** Sonarr v4 (and v3) and Radarr v5
  (and v3/v4), all through API v3: `GET /api/v3/queue`, `/api/v3/calendar`,
  and `/api/v3/health`. Sonarr and Radarr have a single API key per server
  with full access; there is no read-only key, so treat it like a password.
  The card only reads.
- **Setup.** Add one line per server in **Servers**, for example
  `{"kind":"sonarr","url":"http://192.0.2.30:8989"}` and
  `{"kind":"radarr","url":"http://192.0.2.30:7878","name":"Movies"}`. Include
  any URL base (`https://media.example.test/sonarr`). `name` is optional (the
  default is the app name), and `"enabled":false` pauses a server without
  deleting it or its key. Up to 8 servers. In the nomad-mediaserver-packs
  layout Sonarr listens on 8989 and Radarr on 7878.
- **Per-server API keys.** When a line is valid, Widgetry adds a stable
  `"id"` at the end of it, leaving your text and cursor where they were (the
  default is the kind plus a short hash of the address, for example
  `sonarr-1ad8653a`; you may choose your own, 1-32 characters starting
  with a lower-case letter or digit, then lower-case letters, digits, `-`
  or `_`), and shows a password row for that server below the
  list. Paste the key from Settings → General → Security → API Key. Each
  key is stored in `~/.local/state/widgetry/credentials.json` (mode 0600) as
  `api_key:<id>`, bound to that line's kind and exact address, never in
  `config.json`, logs, cache names, or card data. Editing a server's address
  or kind withholds its key (enter it again for the new address); reordering,
  adding, or removing other lines does not move a key to another server. Two
  lines with the same id are refused. Keys are sent only in the `X-Api-Key`
  header, never in a URL, and only to their own server. Keys of removed lines
  stay in the credentials file, unused, until the card is deleted.
- **What it shows.** The headline is the total queue length across servers
  (or "Queue empty"); the detail line counts downloads in progress, upcoming
  items, health errors and warnings, unavailable servers, and stale data.
  Rows, in order: a row per server that cannot be read (with the reason),
  up to two health errors/warnings per server (notices are ignored), queue
  items (failed and warning first, then downloading with progress, size left,
  and time left, importing, queued, paused), then upcoming episodes and
  movies. **Rows to show** (1-10) covers all of these: problem and health
  rows take at most half of it when there is queue or calendar content (the
  rest collapse into one "N more issues" row; the headline still counts
  them all), and the remainder is shared between the queue and the calendar
  so neither hides the other. Upcoming covers monitored items in a local
  window of **Upcoming days** (1-31) days starting at midnight today (so 7
  means today plus the next six days): Sonarr episodes at their local air
  time ("Today 21:00"), Radarr movies on the date of the earliest
  cinema, digital, or physical release in that window (Radarr is asked for
  one extra day on each side, because it stores release dates as midnight
  UTC, and the reply is cut to your local dates). Items already downloaded
  are marked, and items from before today are never shown, even from data
  kept across midnight.
- **Refresh and failures.** The refresh interval is clamped to 30-3600
  seconds (default 60 s); each poll makes three requests per server (the
  queue first; calendar and health only after the queue answered). Every
  server has its own cache entry, keyed by card, server id, kind, and
  fingerprints of the address and key, so one unreachable or misconfigured
  server never blanks the others. A transient failure keeps that server's
  last good data, marked stale, for up to ten minutes (or three refresh
  intervals, if longer); a rejected key (401), a missing key, "not found"
  (usually a wrong URL base), or a blocked redirect is shown at once. A
  failed calendar or health request keeps the queue and the last good
  calendar/health.
- **Clicks and network rules.** Queue rows open the server's Activity →
  Queue, upcoming rows its Calendar, health rows System → Status, and a
  failing server's row its web UI. Every request is pinned to that server's
  host (no cross-host or HTTPS-to-HTTP redirects), HTTP is used only for an
  `http://` address you entered, and HTTPS certificates are always verified.
  Addresses with a user name, password, query, or `#` part are refused.
- **Live validation is still required.** The parsers, states, per-server
  keys, and isolation are fixture-tested, but the card has not been run
  against a live Sonarr or Radarr from this environment. The Asana task
  stays open until the checklist in [manual-tests.md](manual-tests.md) has
  been run (and Lidarr/Prowlarr are added and validated).

### Local countdowns and collection schedules

Countdown and Trash are entirely local. Their events, rules, and exceptions
are stored in `config.json` as one JSON object per line; Settings shows the
format and marks invalid lines instead of saving them. If a hand-edited file
contains a malformed line, the card keeps the valid entries and shows a
warning row instead of silently presenting a partial schedule. No event,
schedule, or location data is sent anywhere.

- **Countdown** accepts a title, a real date, an optional 24-hour time
  (midnight when omitted), optional yearly repeat, an optional `http(s)` link,
  and a per-event `notify` flag. A one-shot event stays visible through its
  local day and then archives. Yearly events repeat on the same month/day;
  **Feb 29 events happen only in leap years** and are skipped in other years,
  not moved to Feb 28 or Mar 1. Remaining time is elapsed time, so a countdown
  across a DST change can show a 23- or 25-hour day. Notifications fire once
  when the event's time arrives, deduplicated per event and occurrence.
- **Trash** accepts weekly weekday rules, an every-other-week rule anchored to
  a date, and monthly days (a 31st is skipped in shorter months). Exception
  dates can skip a collection, replace its types, or add a make-up day. The
  optional municipal calendar is an ICS **file on disk**, never a URL. Single
  VEVENTs and yearly/monthly/weekly recurrence rules are expanded locally,
  including `BYMONTH`, negative `BYMONTHDAY` (for example `-1` for the last
  day), `WKST` week starts, `BYSETPOS`, and `BYMONTHDAY`+`BYDAY`
  intersections; `RDATE` additions (with their own time/zone) and `EXDATE`
  exclusions are honored. A `RECURRENCE-ID` override replaces the original
  occurrence (or removes it when cancelled), so a moved holiday does not
  appear on both dates. Unreasonable `INTERVAL` values and oversized `BYxxx`
  lists are treated as malformed instead of being expanded. Parsed events are
  cached in
  the private `~/.cache/widgetry/trash` directory under a hash of the file
  path, keyed by the file's size and modification time (including
  microseconds).
- **Collection notifications** are off by default. Choose evening-before,
  morning-of, or both; each trigger is deduplicated per collection date and
  type. The shared notification state file stores only opaque hashes and
  timestamps, never event titles or schedule details.
