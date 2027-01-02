# Widgetry

**Friendly, configurable desktop widgets for GNOME.**

Widgetry puts useful cards on your desktop, with a visual Settings window
instead of a configuration language. Add a widget, drag it where you want it,
and watch it move on the real desktop as you drag.

![Widgetry on a GNOME desktop, dark style](docs/desktop-dark.jpg)

## Install

Widgetry is a GNOME Shell extension for GNOME 46–51:

```bash
curl -fsSL https://brent-holden.github.io/gnome-ext-widgetry/install.sh | bash
```

On a first install, log out and back in once, then open **Settings** from the
Extensions app. The zip is also on the
[releases page](https://github.com/brent-holden/gnome-ext-widgetry/releases).

## Widgets

Over fifty widgets, plus community plugins. A few examples:

- **Weather**: current conditions and a three-day forecast from Open-Meteo or
  MET Norway.
- **System**: CPU, memory, and disk gauges with short history graphs.
- **Countdown**: upcoming dates such as trips and birthdays, kept entirely on
  this computer.

| Light style | Settings |
|---|---|
| ![Light style](docs/desktop-light.jpg) | ![Settings with draggable desktop preview](docs/settings.png) |

![More widgets](docs/more-widgets-dark.jpg)

## Download clients

The **Downloads** card watches one download client, either SABnzbd (Usenet) or
qBittorrent (torrents). It is read-only: it never pauses, resumes, adds,
removes, or reprioritizes downloads.

- **SABnzbd**: choose **SABnzbd** in the card's settings and enter its Web UI
  address, including any URL base (for example
  `http://192.0.2.20:8080/sabnzbd`). Paste the API key from SABnzbd's
  **Config → General → Security** (the NZB key is not enough).
- **qBittorrent**: choose **qBittorrent** and enter the Web UI address, user
  name, and password (qBittorrent **Tools → Options → Web UI**). If
  qBittorrent bypasses authentication for localhost or a whitelisted subnet,
  leave the user name and password empty.

The API key or password is stored in
`~/.local/state/widgetry/credentials.json` (mode 0600), bound to the chosen
client and exact address, never in `config.json` or logs. SABnzbd requires its
key in the request query, which is redacted from diagnostics; the
qBittorrent session cookie is kept only in memory. See
[Data sources and privacy](docs/data-sources.md#download-clients-sabnzbd-and-qbittorrent)
for endpoints, refresh and failure behavior, and what leaves this computer.

## Media management

The **Media Management** card combines one or more Sonarr and Radarr servers:
their download queues, upcoming episodes and movies, and health warnings. It
is read-only: it never searches, grabs, removes, or changes anything.

- **Supported versions**: Sonarr v4 and v3, and Radarr v5, v4, and v3, all
  through API v3 (`/api/v3/queue`, `/api/v3/calendar`, `/api/v3/health`).
- **API permissions**: Sonarr and Radarr have one API key per server with
  full access; there is no read-only key, so treat it like a password. Find
  it in **Settings → General → Security → API Key**. Widgetry sends it only
  in the `X-Api-Key` header to its own server.
- **Setup**: add one line per server, for example
  `{"kind":"sonarr","url":"http://192.0.2.30:8989"}` or
  `{"kind":"radarr","url":"http://192.0.2.30:7878","name":"Movies"}`,
  including any URL base. Each line gets a stable id and its own API key row.
  Up to 8 servers; `"enabled":false` pauses one.
- Keys are stored per server in `~/.local/state/widgetry/credentials.json`
  (mode 0600), bound to that server's kind and address, never in
  `config.json`, logs, cache names, or card data. One unreachable server
  never blanks the others.

Lidarr and Prowlarr are planned for the same card but are not supported yet.
See [Data sources and privacy](docs/data-sources.md#media-management-sonarr-and-radarr)
for rows, refresh, failure behavior, and network rules.

## More

- [Data sources and privacy](docs/data-sources.md): where each widget gets its
  data and what leaves this computer.
- [Community plugins](plugins/README.md): add cards from a reviewed
  `manifest.json`.
- Configuration lives in `~/.config/widgetry/config.json`.

## License

MIT. See [LICENSE](LICENSE).
