"""Fetching for the online widgets in the editor's live preview.

Requests run on ``providers.Background`` worker threads, never on the GTK
thread. Replies are size-limited, parsed by ``sources.py``, and cached per
widget settings, so two cards with the same feed share one request.
``gnome-extension/lib/online.js`` does the same with libsoup on the desktop.

Tests set WIDGETRY_WEATHER_OFFLINE or WIDGETRY_NO_HOST_ACCESS: then nothing
is requested at all.
"""

from __future__ import annotations

import hashlib
import imaplib
import json
import os
import socket
import ssl
import string
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Callable

from . import credentials, sources
from .weather import OPEN_METEO, USER_AGENT

TIMEOUT = 15
MAX_REPLY = 2 * 1024 * 1024
MIN_INTERVAL = 60.0
MAX_FILE = 1024 * 1024
SYNCTHING_CONFIGS = ("~/.local/state/syncthing/config.xml", "~/.config/syncthing/config.xml")
LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}

Fetcher = Callable[..., tuple[int | None, bytes]]


class Offline(Exception):
    """Network access is disabled (tests)."""


class RedirectBlocked(Exception):
    """A redirect left the hosts a plugin declared (redirect pinning)."""


_glib = None


def _idna_ascii(host: str) -> str | None:
    """IDNA 2008 ASCII for a host, matching GLib/libsoup (the JS runtime).

    Python's built-in ``idna`` codec is IDNA 2003 (``faß`` -> ``fass``),
    while GLib uses IDNA 2008 (``faß`` -> ``xn--fa-hia``). Use GLib so both
    runtimes accept and request the same name; fall back to the stdlib only
    where PyGObject is unavailable.
    """

    global _glib
    if _glib is None:
        try:
            import gi

            gi.require_version("GLib", "2.0")
            from gi.repository import GLib

            _glib = GLib
        except (ImportError, ValueError):
            _glib = False
    if _glib:
        try:
            return _glib.hostname_to_ascii(host) or None
        except Exception:
            return None
    try:
        return host.encode("idna").decode("ascii")
    except (UnicodeError, ValueError):
        return None


def _host_port(host: str, port: int | None) -> str | None:
    """Normalized host[:port]: IDNA 2008 ASCII, lower-case, numeric port.

    An absent port stays distinct from an explicit one, so a declared
    ``example.com`` does not implicitly allow ``example.com:443``.
    """

    ascii_host = _idna_ascii(host)
    if not ascii_host:
        return None
    ascii_host = ascii_host.lower()
    if ":" in ascii_host:  # IPv6 literal
        ascii_host = f"[{ascii_host}]"
    return f"{ascii_host}:{port}" if port is not None else ascii_host


def _allowed_host(entry) -> str | None:
    """Normalize a host[:port] allow-list entry, or None if it is not one."""

    try:
        parts = urllib.parse.urlsplit(f"//{entry}")
        if parts.username is not None or parts.password is not None:
            return None
        if parts.path not in ("", "/") or parts.query or parts.fragment:
            return None
        if parts.hostname is None:
            return None
        return _host_port(parts.hostname, parts.port)
    except (TypeError, ValueError):
        return None


def _raw_host(parts) -> str:
    """The authority's host as written, without userinfo or port."""

    netloc = parts.netloc.rsplit("@", 1)[-1]
    if netloc.startswith("["):
        end = netloc.find("]")
        return netloc[1:end] if end >= 0 else netloc
    return netloc.rsplit(":", 1)[0] if ":" in netloc else netloc


def _request_target(target: str) -> str | None:
    """The URL to hand to urllib for a validated redirect target.

    The host is IDNA 2008 ASCII (the form the allow-list uses), the port is
    numeric, and the path/query are UTF-8 percent-encoded like GLib's URI
    serializer. This avoids urllib's iso-8859-1 re-quoting of the Location,
    which used to turn a Unicode IDN into ``b%FCcher...`` before validation.
    """

    try:
        parts = urllib.parse.urlsplit(target)
        if parts.username is not None or parts.password is not None:
            return None
        raw_host = _raw_host(parts)
        # GLib preserves case for plain ASCII host names but lower-cases
        # IDN/punycode; mirror that in the request URL.
        host = raw_host if raw_host.isascii() and not raw_host.lower().startswith("xn--") \
            else _idna_ascii(raw_host)
        if not host:
            return None
        if ":" in host:  # IPv6 literal
            host = f"[{host}]"
        port = parts.port
        netloc = f"{host}:{port}" if port is not None else host
        path = urllib.parse.quote(parts.path, encoding="utf-8", safe=string.punctuation)
        query = urllib.parse.quote(parts.query, encoding="utf-8", safe=string.punctuation)
        fragment = urllib.parse.quote(parts.fragment, encoding="utf-8", safe=string.punctuation)
    except (TypeError, ValueError, UnicodeError):
        return None
    return urllib.parse.urlunsplit((parts.scheme, netloc, path, query, fragment))


def redirect_target(current: str, location: str, allowed_hosts) -> str | None:
    """The URL a redirect may follow, or None when policy refuses it.

    Relative locations resolve against ``current``. The candidate is compared
    as a normalized host[:port] (IDNA 2008 ASCII, lower-case, numeric port),
    so a declared ``example.com`` does not implicitly allow ``example.com:443``.
    Userinfo is refused outright: urllib's ``Request.host`` keeps the whole
    authority, so a multi-``@`` URL must not pass the allow-list while the
    HTTP stack uses a different host. https -> http downgrades are refused.
    The returned URL is the normalized request target (IDNA ASCII host,
    numeric port, UTF-8 quoted path).
    """

    if not isinstance(location, str) or not location.strip():
        return None
    try:
        target = urllib.parse.urljoin(current, location)
        parts = urllib.parse.urlsplit(target)
        base = urllib.parse.urlsplit(current)
        port = parts.port
    except ValueError:
        return None
    if parts.scheme not in ("http", "https"):
        return None
    if base.scheme == "https" and parts.scheme == "http":
        return None
    if parts.username is not None or parts.password is not None:
        return None
    if parts.hostname is None:
        return None
    candidate = _host_port(parts.hostname, port)
    if candidate is None:
        return None
    allowed = {_allowed_host(item) for item in allowed_hosts or []}
    if candidate not in allowed:
        return None
    return _request_target(target)


class _PinnedRedirect(urllib.request.HTTPRedirectHandler):
    """Follow redirects only while every hop stays in ``allowed_hosts``.

    The raw ``Location`` is validated before urllib can quote it, and the
    request uses that validated, normalized target. This keeps the policy
    check and the URL handed to the HTTP stack identical, including for
    Unicode IDNs.
    """

    def __init__(self, allowed_hosts):
        super().__init__()
        self.allowed_hosts = tuple(allowed_hosts)
        self.hops = 0

    def http_error_302(self, req, fp, code, msg, headers):
        location = headers.get("location")
        if location is None:
            location = headers.get("uri")
        if location is None or not location.strip():
            # No redirect: let the default handler surface the 3xx response.
            return None
        target = redirect_target(req.full_url, location, self.allowed_hosts)
        if target is None:
            raise RedirectBlocked(location)
        self.hops += 1
        if self.hops > 5:
            raise RedirectBlocked(target)
        request = super().redirect_request(req, fp, code, msg, headers, target)
        fp.read()
        fp.close()
        return self.parent.open(request, timeout=req.timeout)

    http_error_301 = http_error_303 = http_error_307 = http_error_308 = http_error_302


def offline() -> bool:
    return bool(os.environ.get("WIDGETRY_WEATHER_OFFLINE") or os.environ.get("WIDGETRY_NO_HOST_ACCESS"))


def http(url: str, *, method: str = "GET", headers: dict[str, str] | None = None,
         body: bytes | None = None, timeout: float = TIMEOUT,
         allowed_hosts=None) -> tuple[int | None, bytes]:
    """(HTTP status, body) for an http(s) URL; status None when unreachable.

    With ``allowed_hosts``, redirects are followed manually (at most five
    hops) and only while every hop stays on one of those hosts; a refused
    hop raises :class:`RedirectBlocked`.
    """

    if offline():
        raise Offline(url)
    if not sources.is_http_url(url):
        return None, b""
    if allowed_hosts is not None:
        # Use the same IDNA 2008/normalized target for the request as for the
        # policy check (urllib would otherwise use IDNA 2003 for the socket).
        target = _request_target(url)
        if target is None:
            return None, b""
        url = target
    request = urllib.request.Request(url, data=body, method=method,
                                     headers={"User-Agent": USER_AGENT, **(headers or {})})
    try:
        if allowed_hosts is None:
            response = urllib.request.urlopen(request, timeout=timeout)  # noqa: S310 - http(s) only
        else:
            response = urllib.request.build_opener(_PinnedRedirect(allowed_hosts)).open(
                request, timeout=timeout)
        with response:
            return response.status, response.read(MAX_REPLY)
    except urllib.error.HTTPError as error:
        try:
            return error.code, error.read(MAX_REPLY)
        except OSError:
            return error.code, b""
    except (OSError, ValueError):
        return None, b""


def sandboxed() -> bool:
    """True inside Flatpak, where the preview can't read the user's files."""

    return os.path.exists("/.flatpak-info")


def _fingerprint(secret: str | None) -> str:
    """Part of a cache key that changes when a secret does (never the secret itself)."""

    return hashlib.sha256(secret.encode()).hexdigest()[:12] if secret else "-"


def _error(code: str) -> dict[str, Any]:
    return {"error": code, "updated_at": time.time()}


def _status_error(status: int | None) -> dict[str, Any]:
    if status is None:
        return _error("unreachable")
    if status in (401, 403):
        return _error("auth")
    if status == 404:
        return _error("not-found")
    return _error("bad-reply")


def read_local(path: str, limit: int = MAX_FILE) -> bytes | None:
    """At most `limit` bytes of a regular file, or None."""

    path = os.path.expanduser(path)
    if not os.path.isfile(path):  # never open FIFOs or devices
        return None
    try:
        with open(path, "rb") as handle:
            return handle.read(limit)
    except OSError:
        return None


def _ok(status: int | None) -> bool:
    return status is not None and 200 <= status < 300


class Online:
    """Data for every type in livecards.TYPES except next_meeting."""

    def __init__(self, background: Any, fetch: Fetcher = http,
                 imap: Callable[..., Any] | None = None,
                 provider: dict[str, Any] = OPEN_METEO,
                 command: Callable[[list[str], float], tuple[int, str]] | None = None):
        self._background = background
        self._fetch = fetch
        self._imap = imap or imap_status
        self._weather_provider = OPEN_METEO if provider is None else provider
        if command is None:
            from .providers import run_command

            command = run_command
        self._command = command
        self._pihole_sids: dict[str, str] = {}
        self._plugin_refresh: dict[str, int] = {}

    def _get(self, key: str, widget: Any, function: Callable[[], Any], minimum: float = MIN_INTERVAL) -> Any:
        if offline():
            return None
        return self._background.get(key, max(minimum, widget.refresh), function)

    def _body(self, url: str, headers: dict[str, str] | None = None) -> bytes | None:
        status, body = self._fetch(url, headers=headers)
        return body if _ok(status) else None

    def data(self, widget: Any) -> Any:
        return getattr(self, f"_{widget.type}")(widget, widget.options)

    def _stocks(self, widget, options):
        symbols = tuple(options["symbols"])
        if not symbols:
            return None

        def fetch():
            quotes = []
            for symbol in symbols:
                body = self._body(sources.stock_url(symbol))
                quotes.append(sources.parse_stock(body) if body is not None else None)
            return {"quotes": quotes, "updated_at": time.time()}

        return self._get(f"stocks:{symbols}", widget, fetch)

    def _rss(self, widget, options):
        feeds, count = tuple(options["feeds"]), options["count"]
        if not feeds:
            return None

        def fetch():
            parsed = []
            for url in feeds:
                body = self._body(url, {"Accept": "application/rss+xml, application/atom+xml, text/xml;q=0.9"})
                parsed.append(sources.parse_feed(body) if body is not None else None)
            failed = sum(1 for feed in parsed if feed is None)
            return {"items": sources.merge_feeds(parsed, count), "failed": failed,
                    "updated_at": time.time()}

        return self._get(f"rss:{feeds}:{count}", widget, fetch)

    def _server_status(self, widget, options):
        urls = tuple(options["urls"])
        if not urls:
            return None

        def fetch():
            results = []
            for url in urls:
                started = time.monotonic()
                status, _body = self._fetch(url, headers={"Accept": "*/*"})
                elapsed = (time.monotonic() - started) * 1000
                results.append({"status": status, "ms": elapsed if status is not None else None,
                                "error": "" if status is not None else "No response"})
            return {"results": results, "updated_at": time.time()}

        return self._get(f"server_status:{urls}", widget, fetch, minimum=30.0)

    def _air_quality(self, widget, options):
        if options["latitude"] is None:
            return None
        provider = self._weather_provider
        url = provider["air_quality_url"](options["latitude"], options["longitude"])
        return self._get(f"air_quality:{url}", widget,
                         lambda: provider["parse_air_quality"](self._body(url)), minimum=600.0)

    def _radar(self, widget, options):
        if options["latitude"] is None:
            return None
        from .radar import compose

        latitude, longitude = options["latitude"], options["longitude"]
        area, style = options["area"], options["basemap"]

        def fetch():
            status, body = self._fetch(sources.RADAR_MAPS_URL)
            if not _ok(status):
                return _status_error(status)
            frame = sources.parse_radar_maps(body)
            if frame is None:
                return _error("bad-reply")
            path = compose(frame, latitude, longitude, area, style, lambda url: self._body(url))
            if path is None:
                return _error("unreachable")
            return {"path": path, "time": frame["time"], "updated_at": time.time()}

        return self._get(f"radar:{latitude:.4f},{longitude:.4f}:{area}:{style}", widget, fetch, minimum=300.0)

    def _sports(self, widget, options):
        url = sources.scoreboard_url(options["league"])
        return self._get(f"sports:{url}", widget, lambda: sources.parse_scoreboard(self._body(url)))

    def _iss(self, widget, options):
        if options["latitude"] is None:
            return None

        def fetch():
            iss = self._body(sources.ISS_URL)
            kp = self._body(sources.KP_URL)
            return {"iss": sources.parse_iss(iss) if iss else None,
                    "kp": sources.parse_kp(kp) if kp else None}

        return self._get("iss", widget, fetch)

    def _stargazing(self, widget, options):
        if options["latitude"] is None:
            return None
        provider = self._weather_provider
        url = provider["clouds_url"](options["latitude"], options["longitude"])
        return self._get(f"clouds:{url}", widget,
                         lambda: provider["parse_clouds"](self._body(url)), minimum=900.0)

    def _transit(self, widget, options):
        provider, stop = options["provider"], options["stop"]
        if not stop:
            return None
        url = sources.transit_url(provider, stop)
        return self._get(f"transit:{url}", widget,
                         lambda: sources.parse_transit(provider, self._body(url)), minimum=30.0)

    # -- Account widgets: secrets come from credentials.py, never config.json --------
    def _github(self, widget, options):
        if offline():
            return None
        token = credentials.get(widget.id, "token", sources.GITHUB_API)
        if not token:
            return _error("no-token")
        url = sources.github_url(options["participating"])
        headers = {"Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json",
                   "X-GitHub-Api-Version": "2022-11-28"}

        def fetch():
            status, body = self._fetch(url, headers=headers)
            if not _ok(status):
                return _status_error(status)
            items = sources.parse_github_notifications(body)
            return _error("bad-reply") if items is None else {"items": items, "updated_at": time.time()}

        return self._get(f"github:{widget.id}:{url}:{_fingerprint(token)}", widget, fetch)

    def _home_assistant(self, widget, options):
        if offline():
            return None
        base, entities = options["url"], tuple(options["entities"])
        if not entities:
            return None
        token = credentials.get(widget.id, "token", base)
        if not base or not token:
            return _error("no-token")
        headers = {"Authorization": f"Bearer {token}", "Accept": "application/json"}

        def fetch():
            states = []
            for entity in entities:
                status, body = self._fetch(sources.ha_state_url(base, entity), headers=headers)
                if status is None or status in (401, 403):
                    return _status_error(status)
                states.append(sources.parse_ha_state(body) if _ok(status) else None)
            return {"states": states, "updated_at": time.time()}

        return self._get(f"ha:{widget.id}:{base}:{entities}:{_fingerprint(token)}", widget, fetch, minimum=10.0)

    def _pihole(self, widget, options):
        if offline():
            return None
        base = options["url"].rstrip("/")
        if not base:
            return _error("no-token")
        password = credentials.get(widget.id, "password", options["url"])

        def call(path):
            sid = self._pihole_sids.get(widget.id)
            return self._fetch(f"{base}{path}", headers={"X-FTL-SID": sid} if sid else {})

        def login():
            status, body = self._fetch(f"{base}/api/auth", method="POST",
                                       headers={"Content-Type": "application/json"},
                                       body=json.dumps({"password": password or ""}).encode())
            sid = sources.parse_pihole_auth(body) if _ok(status) else None
            if sid:
                self._pihole_sids[widget.id] = sid
            return status, sid

        def fetch():
            status, body = call("/api/stats/summary")
            if status == 401:
                if not password:
                    return _error("no-token")
                login_status, sid = login()
                if not sid:
                    return _status_error(login_status if login_status != 200 else 401)
                status, body = call("/api/stats/summary")
            if not _ok(status):
                return _status_error(status)
            summary = sources.parse_pihole_summary(body)
            if summary is None:
                return _error("bad-reply")
            blocking_status, blocking = call("/api/dns/blocking")
            return {"summary": summary, "updated_at": time.time(),
                    "blocking": sources.parse_pihole_blocking(blocking) if _ok(blocking_status) else "unknown"}

        return self._get(f"pihole:{widget.id}:{base}:{_fingerprint(password)}", widget, fetch, minimum=30.0)

    def _syncthing_key(self, widget, base):
        key = credentials.get(widget.id, "api_key", base)
        if key or sources.hostname_of(base).lower() not in LOCAL_HOSTS:
            return key
        for path in SYNCTHING_CONFIGS:
            found = sources.syncthing_api_key((read_local(path) or b"").decode("utf-8", "replace"))
            if found:
                return found
        return None

    def _syncthing(self, widget, options):
        if offline():
            return None
        base = options["url"].rstrip("/")
        if not base:
            return _error("no-token")
        # The key may come from Syncthing's own config, so look it up on the
        # worker thread rather than on every repaint.
        secret = credentials.get(widget.id, "api_key", options["url"])
        state = {}

        def get(path):
            status, body = self._fetch(f"{base}{path}", headers={"X-API-Key": state["key"]})
            return status, (body if _ok(status) else None)

        def fetch():
            state["key"] = self._syncthing_key(widget, options["url"])
            if not state["key"]:
                local = sources.hostname_of(base).lower() in LOCAL_HOSTS
                return _error("sandboxed" if local and sandboxed() else "no-token")
            status, body = get("/rest/config/folders")
            folders = sources.parse_syncthing_folders(body) if body is not None else None
            if folders is None:
                return _status_error(status) if not _ok(status) else _error("bad-reply")
            for folder in folders:
                if not folder["paused"]:
                    _status, raw = get(f"/rest/db/status?folder={urllib.parse.quote(folder['id'], safe='')}")
                    folder["status"] = sources.parse_syncthing_status(raw) if raw is not None else None
            _status, system = get("/rest/system/status")
            my_id = sources.parse_syncthing_my_id(system)
            _status, raw = get("/rest/system/connections")
            connections = (sources.parse_syncthing_connections(raw, my_id) if raw is not None else None) or {}
            return {"folders": folders, "devices": connections.get("devices", 0),
                    "connected": connections.get("connected", 0), "updated_at": time.time()}

        return self._get(f"syncthing:{widget.id}:{base}:{_fingerprint(secret)}", widget, fetch, minimum=30.0)

    def _email(self, widget, options):
        if offline():
            return None
        host, port, username = options["host"], options["port"], options["username"]
        folder = options["folder"] or "INBOX"
        if not host or not username:
            return None
        password = credentials.get(widget.id, "password", f"{username}|{host}|{port}")
        if not password:
            return _error("no-token")

        def fetch():
            result = self._imap(host, port, username, password, folder)
            return {**result, "updated_at": time.time()}

        return self._get(f"email:{widget.id}:{username}|{host}|{port}|{folder}:{_fingerprint(password)}",
                         widget, fetch, minimum=120.0)

    def _packages(self, widget, options):
        if offline():
            return None
        parcels = tuple(parsed for parsed in map(sources.parse_parcel, options["parcels"]) if parsed)
        if not parcels:
            return None
        key = credentials.get(widget.id, "api_key", "https://api.ship24.com")
        if not key:
            return _error("no-token")
        headers = {"Authorization": f"Bearer {key}", "Content-Type": "application/json; charset=utf-8"}

        def fetch():
            results = []
            for _label, number in parcels:
                status, body = self._fetch(sources.SHIP24_URL, method="POST", headers=headers,
                                           body=json.dumps({"trackingNumber": number}).encode())
                if status is None or status in (401, 403):
                    return _status_error(status)
                results.append(sources.parse_ship24(body) if _ok(status) else None)
            return {"parcels": results, "updated_at": time.time()}

        return self._get(f"packages:{widget.id}:{parcels}:{_fingerprint(key)}", widget, fetch, minimum=1800.0)

    # -- Local files and settings (read on worker threads too) ----------------------
    def _local_get(self, key, widget, function, minimum=30.0):
        if os.environ.get("WIDGETRY_NO_HOST_ACCESS"):
            return None
        return self._background.get(key, max(minimum, widget.refresh), function)

    def _plugin(self, widget, options):
        from . import plugins

        plugin_id = options["plugin"]
        if not plugin_id:
            return None
        key = f"plugin:{widget.id}:{plugin_id}:{json.dumps(options['settings'], sort_keys=True)}"

        def fetch():
            manifest, error = plugins.load(plugin_id)
            if manifest is None:
                return _error(error)
            self._plugin_refresh[plugin_id] = manifest["refresh"]
            settings = plugins.effective_settings(manifest, options["settings"])
            source = manifest["source"]
            if source["type"] == "command":
                from . import approvals

                argv = source["argv"]
                if not approvals.is_approved(approvals.plugin_id(plugin_id), argv):
                    return _error("command-not-approved")
                status, output = self._command(argv, 15)
                if status != 0:
                    return _error("bad-reply")
                if source["format"] == "text":
                    return {"manifest": manifest, "json": plugins.text_data(output),
                            "updated_at": time.time()}
                text = output
            elif source["type"] == "file":
                raw = read_local(source["path"])
                if raw is None:
                    return _error("sandboxed" if sandboxed() else "no-file")
                text = raw.decode("utf-8", errors="replace")
                if source["format"] == "text":
                    return {"manifest": manifest, "json": plugins.text_data(text), "updated_at": time.time()}
            else:
                try:
                    url = plugins.source_url(manifest, settings)
                except plugins.PluginError:
                    return _error("bad-reply")
                try:
                    status, body = self._fetch(url, headers={"Accept": "application/json"},
                                               allowed_hosts=manifest["permissions"]["hosts"])
                except RedirectBlocked:
                    return _error("blocked")
                if not _ok(status):
                    return _status_error(status)
                text = body.decode("utf-8", errors="replace") if isinstance(body, bytes) else body
            try:
                return {"manifest": manifest, "json": json.loads(text), "updated_at": time.time()}
            except ValueError:
                return _error("bad-reply")

        return self._get(key, widget, fetch, minimum=max(MIN_INTERVAL, self._plugin_refresh.get(plugin_id, 60)))

    def _tasks(self, widget, options):
        path = options["file"]
        if not path:
            return None

        def fetch():
            raw = read_local(path)
            if raw is None:
                return _error("sandboxed" if sandboxed() else "no-file")
            return {"tasks": sources.parse_todo(raw), "updated_at": time.time()}

        return self._local_get(f"tasks:{path}", widget, fetch, minimum=10.0)

    def _backup(self, widget, options):
        path = options["file"]

        def fetch():
            if path:
                try:
                    stamp = os.stat(os.path.expanduser(path)).st_mtime
                except OSError:
                    return _error("sandboxed" if sandboxed() else "no-file")
                return {"source": "file", "name": os.path.basename(path), "last": stamp,
                        "last_run": None, "period_days": None, "updated_at": time.time()}
            dejadup = deja_dup_state()
            if dejadup is None and sandboxed():
                return _error("sandboxed")
            return {**(dejadup or {"source": None}), "updated_at": time.time()}

        return self._local_get(f"backup:{path}", widget, fetch, minimum=60.0)

    # -- Desktop-only state -----------------------------------------------------
    def _pomodoro(self, widget, options):
        """The desktop's timer for this widget ($XDG_RUNTIME_DIR, written by the extension)."""

        path = pomodoro_path()
        if path is None or os.environ.get("WIDGETRY_NO_HOST_ACCESS"):
            return None
        try:
            data = json.loads(read_local(path, 65536) or b"null")
        except ValueError:
            return None
        timers = data.get("timers") if isinstance(data, dict) else None
        state = timers.get(widget.id) if isinstance(timers, dict) else None
        return state if isinstance(state, dict) else None

    def _clipboard(self, widget, options):
        return None  # kept in the desktop's memory only; the editor never sees it

    def _photo(self, widget, options):
        directory = options["directory"] or pictures_dir()

        def fetch():
            names = list_photos(directory)
            if names is None:
                return _error("sandboxed" if sandboxed() else "no-folder")
            return {"directory": directory, "names": names, "offset": 0}

        return self._local_get(f"photo:{directory}", widget, fetch, minimum=60.0)


def pomodoro_path() -> str | None:
    runtime = os.environ.get("XDG_RUNTIME_DIR")
    return os.path.join(runtime, "widgetry", "pomodoro.json") if runtime else None


def pictures_dir() -> str:
    """The folder a photo frame with no folder chosen shows."""

    try:
        import gi

        gi.require_version("GLib", "2.0")
        from gi.repository import GLib

        found = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES)
    except (ImportError, ValueError, AttributeError):
        found = None
    return found or os.path.expanduser("~/Pictures")


def list_photos(directory: str, limit: int = 1000) -> list[str] | None:
    """Picture file names in one folder (not subfolders), or None when unreadable."""

    names = []
    try:
        with os.scandir(directory) as entries:
            for entry in entries:
                if len(names) >= limit:
                    break
                if sources.is_photo(entry.name) and entry.is_file():
                    names.append(entry.name)
    except OSError:
        return None
    return sorted(names)


def deja_dup_state() -> dict[str, Any] | None:
    """Last backup, last attempt and schedule from Déjà Dup's settings, if installed."""

    import gi

    gi.require_version("Gio", "2.0")
    from gi.repository import Gio

    source = Gio.SettingsSchemaSource.get_default()
    schema = source.lookup("org.gnome.DejaDup", True) if source else None
    if schema is None:
        return None
    settings = Gio.Settings.new_full(schema, None, None)

    def key(name):
        return settings.get_value(name).unpack() if schema.has_key(name) else None

    return sources.deja_dup_state(key("last-backup"), key("last-run"), key("periodic"),
                                  key("periodic-period"))


def imap_status(host: str, port: int, username: str, password: str, folder: str) -> dict[str, Any]:
    """{unread, total} for one IMAP folder over TLS, or {error}."""

    if offline():
        return {"error": "unreachable"}
    try:
        client = imaplib.IMAP4_SSL(host, port, ssl_context=ssl.create_default_context(), timeout=TIMEOUT)
    except (OSError, imaplib.IMAP4.error, ssl.SSLError, socket.timeout):
        return {"error": "unreachable"}
    try:
        try:
            client.login(username, password)
        except imaplib.IMAP4.error:
            return {"error": "auth"}
        status, reply = client.status(sources.imap_quote(folder), "(MESSAGES UNSEEN)")
        if status != "OK" or not reply:
            return {"error": "not-found"}
        line = reply[0].decode("utf-8", "replace") if isinstance(reply[0], bytes) else str(reply[0])
        parsed = sources.parse_imap_status(f"* STATUS {line}")
        return parsed if parsed else {"error": "bad-reply"}
    except (OSError, imaplib.IMAP4.error, ssl.SSLError):
        return {"error": "unreachable"}
    finally:
        try:
            client.logout()
        except (OSError, imaplib.IMAP4.error, ssl.SSLError):
            pass
