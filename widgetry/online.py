"""Fetching for the online widgets in the editor's live preview.

Requests run on ``providers.Background`` worker threads, never on the GTK
thread. Replies are size-limited, parsed by ``sources.py``, and cached per
widget settings, so two cards with the same feed share one request.
``gnome-extension/lib/online.js`` does the same with libsoup on the desktop.

Tests set WIDGETRY_WEATHER_OFFLINE or WIDGETRY_NO_HOST_ACCESS: then nothing
is requested at all.
"""

from __future__ import annotations

import os
import time
import urllib.error
import urllib.request
from typing import Any, Callable

from . import sources
from .weather import USER_AGENT

TIMEOUT = 15
MAX_REPLY = 2 * 1024 * 1024
MIN_INTERVAL = 60.0

Fetcher = Callable[..., tuple[int | None, bytes]]


class Offline(Exception):
    """Network access is disabled (tests)."""


def offline() -> bool:
    return bool(os.environ.get("WIDGETRY_WEATHER_OFFLINE") or os.environ.get("WIDGETRY_NO_HOST_ACCESS"))


def http(url: str, *, method: str = "GET", headers: dict[str, str] | None = None,
         body: bytes | None = None, timeout: float = TIMEOUT) -> tuple[int | None, bytes]:
    """(HTTP status, body) for an http(s) URL; status None when unreachable."""

    if offline():
        raise Offline(url)
    if not sources.is_http_url(url):
        return None, b""
    request = urllib.request.Request(url, data=body, method=method,
                                     headers={"User-Agent": USER_AGENT, **(headers or {})})
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:  # noqa: S310 - http(s) only
            return response.status, response.read(MAX_REPLY)
    except urllib.error.HTTPError as error:
        try:
            return error.code, error.read(MAX_REPLY)
        except OSError:
            return error.code, b""
    except (OSError, ValueError):
        return None, b""


def _ok(status: int | None) -> bool:
    return status is not None and 200 <= status < 300


class Online:
    """Data for every type in livecards.TYPES except next_meeting."""

    def __init__(self, background: Any, fetch: Fetcher = http):
        self._background = background
        self._fetch = fetch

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
        url = sources.air_quality_url(options["latitude"], options["longitude"])
        return self._get(f"air_quality:{url}", widget,
                         lambda: sources.parse_air_quality(self._body(url)), minimum=600.0)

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
        url = sources.clouds_url(options["latitude"], options["longitude"])
        return self._get(f"clouds:{url}", widget, lambda: sources.parse_clouds(self._body(url)), minimum=900.0)

    def _transit(self, widget, options):
        provider, stop = options["provider"], options["stop"]
        if not stop:
            return None
        url = sources.transit_url(provider, stop)
        return self._get(f"transit:{url}", widget,
                         lambda: sources.parse_transit(provider, self._body(url)), minimum=30.0)
