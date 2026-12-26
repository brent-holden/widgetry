"""Weather from Open-Meteo (https://open-meteo.com).

Open-Meteo is free for non-commercial use and needs no API key or account.
Only the coordinates of the city the user picks are sent; Widgetry never
looks up the user's location from their IP address.

The editor and the GNOME Shell extension share one cache directory so the
service is contacted at most once per location every 15 minutes.
"""

from __future__ import annotations

import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Callable

from . import __version__, sources

FORECAST_URL = "https://api.open-meteo.com/v1/forecast"
GEOCODING_URL = "https://geocoding-api.open-meteo.com/v1/search"
USER_AGENT = f"Widgetry/{__version__} (+https://github.com/brent-holden/widgetry)"
FRESH_SECONDS = 15 * 60
RETRY_SECONDS = 5 * 60
TIMEOUT_SECONDS = 15
MAX_RESPONSE_BYTES = 512 * 1024
FAHRENHEIT_REGIONS = ("US", "LR", "MM", "BS", "BZ", "KY", "PW", "FM", "MH")

# WMO weather interpretation codes -> (description, icon kind).
CONDITIONS: dict[int, tuple[str, str]] = {
    0: ("Clear", "clear"),
    1: ("Mainly clear", "partly"),
    2: ("Partly cloudy", "partly"),
    3: ("Overcast", "cloudy"),
    45: ("Fog", "fog"),
    48: ("Freezing fog", "fog"),
    51: ("Light drizzle", "drizzle"),
    53: ("Drizzle", "drizzle"),
    55: ("Heavy drizzle", "drizzle"),
    56: ("Freezing drizzle", "drizzle"),
    57: ("Freezing drizzle", "drizzle"),
    61: ("Light rain", "rain"),
    63: ("Rain", "rain"),
    65: ("Heavy rain", "rain"),
    66: ("Freezing rain", "rain"),
    67: ("Freezing rain", "rain"),
    71: ("Light snow", "snow"),
    73: ("Snow", "snow"),
    75: ("Heavy snow", "snow"),
    77: ("Snow grains", "snow"),
    80: ("Rain showers", "rain"),
    81: ("Rain showers", "rain"),
    82: ("Violent showers", "rain"),
    85: ("Snow showers", "snow"),
    86: ("Snow showers", "snow"),
    95: ("Thunderstorm", "thunder"),
    96: ("Thunderstorm, hail", "thunder"),
    99: ("Thunderstorm, hail", "thunder"),
}


class WeatherError(Exception):
    """A weather lookup failed; the message is safe to show to users."""


def condition(code: Any) -> tuple[str, str]:
    try:
        return CONDITIONS.get(int(code), ("Unknown", "cloudy"))
    except (TypeError, ValueError):
        return ("Unknown", "cloudy")


def resolve_units(units: str, environ: dict[str, str] | None = None) -> str:
    """Return "celsius" or "fahrenheit"; "auto" follows the locale's region."""

    if units in ("celsius", "fahrenheit"):
        return units
    env = os.environ if environ is None else environ
    for variable in ("LC_ALL", "LC_MEASUREMENT", "LANG"):
        value = env.get(variable, "")
        if value:
            region = value.split(".", 1)[0].split("@", 1)[0]
            if "_" in region and region.rsplit("_", 1)[1].upper() in FAHRENHEIT_REGIONS:
                return "fahrenheit"
            return "celsius"
    return "celsius"


def cache_dir() -> Path:
    override = os.environ.get("WIDGETRY_CACHE_DIR")
    if override:
        return Path(override) / "weather"
    base = os.environ.get("XDG_CACHE_HOME")
    return (Path(base) if base else Path.home() / ".cache") / "widgetry" / "weather"


def cache_key(latitude: float, longitude: float, units: str,
              provider: dict[str, Any] | None = None) -> str:
    provider = OPEN_METEO if provider is None else provider
    key = f"{latitude:.3f}_{longitude:.3f}_{units}".replace("-", "m")
    provider_id = provider.get("id") if isinstance(provider, dict) else None
    if not provider_id or provider_id == OPEN_METEO["id"]:
        return key
    return f"{key}_{provider_id}"


def _test_endpoint(name: str, default: str) -> str:
    """Test-only endpoint override, active only with WIDGETRY_TEST=1.

    Production lookups always use the Open-Meteo defaults above.
    """

    if os.environ.get("WIDGETRY_TEST") == "1":
        override = os.environ.get(name)
        if override:
            return override
    return default


def _open_meteo_forecast_url(latitude: float, longitude: float, units: str) -> str:
    query = {
        "latitude": f"{latitude:.4f}",
        "longitude": f"{longitude:.4f}",
        "current": "temperature_2m,apparent_temperature,relative_humidity_2m,"
        "weather_code,is_day,wind_speed_10m,wind_direction_10m,wind_gusts_10m",
        "hourly": "wind_speed_10m,wind_direction_10m,wind_gusts_10m",
        "daily": "weather_code,temperature_2m_max,temperature_2m_min",
        "timezone": "auto",
        "forecast_days": "4",
        "forecast_hours": "24",
        "temperature_unit": units,
        "wind_speed_unit": "mph" if units == "fahrenheit" else "kmh",
    }
    return f"{_test_endpoint('WIDGETRY_FORECAST_URL', FORECAST_URL)}?{urllib.parse.urlencode(query)}"


def _open_meteo_geocoding_url(name: str, count: int = 6) -> str:
    query = {"name": name, "count": str(count), "language": "en", "format": "json"}
    return f"{_test_endpoint('WIDGETRY_GEOCODING_URL', GEOCODING_URL)}?{urllib.parse.urlencode(query)}"


def _number(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value)


def _open_meteo_parse_forecast(payload: Any, units: str, fetched_at: float | None = None) -> dict[str, Any]:
    """Convert an Open-Meteo forecast response into Widgetry's weather dict."""

    if not isinstance(payload, dict) or not isinstance(payload.get("current"), dict):
        raise WeatherError("unexpected response from the weather service")
    current = payload["current"]
    temperature = _number(current.get("temperature_2m"))
    if temperature is None:
        raise WeatherError("the weather service returned no temperature")
    daily_raw = payload.get("daily") if isinstance(payload.get("daily"), dict) else {}
    days = []
    dates = daily_raw.get("time") or []
    codes = daily_raw.get("weather_code") or []
    highs = daily_raw.get("temperature_2m_max") or []
    lows = daily_raw.get("temperature_2m_min") or []
    for index, date in enumerate(dates[:4]):
        try:
            days.append(
                {
                    "date": str(date),
                    "code": int(codes[index]),
                    "max": float(highs[index]),
                    "min": float(lows[index]),
                }
            )
        except (IndexError, TypeError, ValueError):
            break
    hourly_raw = payload.get("hourly") if isinstance(payload.get("hourly"), dict) else {}
    hours = []
    times = hourly_raw.get("time") or []
    speeds = hourly_raw.get("wind_speed_10m") or []
    directions = hourly_raw.get("wind_direction_10m") or []
    gusts = hourly_raw.get("wind_gusts_10m") or []
    for index, moment_text in enumerate(times[:24]):
        speed = _number(speeds[index] if index < len(speeds) else None)
        direction = _number(directions[index] if index < len(directions) else None)
        if speed is None or direction is None:
            break
        gust = _number(gusts[index] if index < len(gusts) else None)
        hours.append(
            {"time": str(moment_text), "speed": speed, "direction": direction, "gusts": gust}
        )
    return {
        "temperature": temperature,
        "apparent": _number(current.get("apparent_temperature")),
        "humidity": _number(current.get("relative_humidity_2m")),
        "wind": _number(current.get("wind_speed_10m")),
        "wind_direction": _number(current.get("wind_direction_10m")),
        "wind_gusts": _number(current.get("wind_gusts_10m")),
        "wind_hourly": hours,
        "code": int(current.get("weather_code") or 0),
        "is_day": bool(current.get("is_day", 1)),
        "units": units,
        "daily": days,
        "fetched_at": time.time() if fetched_at is None else fetched_at,
    }


def _open_meteo_parse_geocoding(payload: Any) -> list[dict[str, Any]]:
    results = payload.get("results") if isinstance(payload, dict) else None
    places = []
    for item in results or []:
        latitude = _number(item.get("latitude"))
        longitude = _number(item.get("longitude"))
        name = item.get("name")
        if latitude is None or longitude is None or not isinstance(name, str):
            continue
        region = ", ".join(
            part for part in (item.get("admin1"), item.get("country"))
            if isinstance(part, str) and part
        )
        places.append(
            {
                "name": name,
                "region": region,
                "label": f"{name}, {region}" if region else name,
                "latitude": latitude,
                "longitude": longitude,
            }
        )
    return places


# The provider interface, mirroring lib/weatherproviders.js. Open-Meteo is the
# only shipped backend and remains the default; the module-level functions
# below are compatibility wrappers around it.
OPEN_METEO: dict[str, Any] = {
    "id": "open-meteo",
    "name": "Open-Meteo",
    "forecast_url": _open_meteo_forecast_url,
    "parse_forecast": _open_meteo_parse_forecast,
    "geocoding_url": _open_meteo_geocoding_url,
    "parse_geocoding": _open_meteo_parse_geocoding,
    "air_quality_url": sources.air_quality_url,
    "parse_air_quality": sources.parse_air_quality,
    "clouds_url": sources.clouds_url,
    "parse_clouds": sources.parse_clouds,
}


def forecast_url(latitude: float, longitude: float, units: str) -> str:
    return OPEN_METEO["forecast_url"](latitude, longitude, units)


def geocoding_url(name: str, count: int = 6) -> str:
    return OPEN_METEO["geocoding_url"](name, count)


def parse_forecast(payload: Any, units: str, fetched_at: float | None = None) -> dict[str, Any]:
    return OPEN_METEO["parse_forecast"](payload, units, fetched_at)


def parse_geocoding(payload: Any) -> list[dict[str, Any]]:
    return OPEN_METEO["parse_geocoding"](payload)


Fetcher = Callable[[str], bytes]


def http_get(url: str) -> bytes:
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT_SECONDS) as response:
            data = response.read(MAX_RESPONSE_BYTES + 1)
    except urllib.error.HTTPError as exc:
        raise WeatherError(f"the weather service answered HTTP {exc.code}") from exc
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise WeatherError("could not reach the weather service") from exc
    if len(data) > MAX_RESPONSE_BYTES:
        raise WeatherError("the weather service response was too large")
    return data


def _offline() -> bool:
    """WIDGETRY_WEATHER_OFFLINE (tests): refuse every lookup. Tests that use
    fake fetchers patch this function, never the environment variable."""

    return bool(os.environ.get("WIDGETRY_WEATHER_OFFLINE"))


def _json(fetch: Fetcher | None, url: str) -> Any:
    if _offline():
        raise WeatherError("weather lookups are disabled (offline mode)")
    # Resolved at call time, so a test that replaces http_get catches any
    # lookup that would otherwise reach the network.
    fetch = fetch or http_get
    try:
        return json.loads(fetch(url).decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise WeatherError("unexpected response from the weather service") from exc


def search(name: str, fetch: Fetcher | None = None, *args,
           provider: dict[str, Any] = OPEN_METEO) -> list[dict[str, Any]]:
    # ``provider`` may also be passed positionally after ``fetch``.
    if args:
        if len(args) > 1:
            raise TypeError(f"search() takes at most 3 arguments ({len(args) + 2} given)")
        provider = args[0]
    provider = OPEN_METEO if provider is None else provider
    name = name.strip()
    if not name:
        raise WeatherError("enter a city name")
    if len(name) > 120:
        raise WeatherError("the city name is too long")
    return provider["parse_geocoding"](_json(fetch, provider["geocoding_url"](name, 6)))


def read_cache(latitude: float, longitude: float, units: str,
               provider: dict[str, Any] | None = None) -> dict[str, Any] | None:
    provider = OPEN_METEO if provider is None else provider
    path = cache_dir() / f"{cache_key(latitude, longitude, units, provider)}.json"
    try:
        if path.stat().st_size > MAX_RESPONSE_BYTES:
            return None
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        return None
    if not isinstance(data, dict) or not isinstance(data.get("temperature"), (int, float)):
        return None
    return data


def write_cache(latitude: float, longitude: float, units: str, data: dict[str, Any],
                provider: dict[str, Any] | None = None) -> None:
    from .model import atomic_write

    provider = OPEN_METEO if provider is None else provider
    path = cache_dir() / f"{cache_key(latitude, longitude, units, provider)}.json"
    try:
        atomic_write(path, (json.dumps(data) + "\n").encode("utf-8"), mode=0o644)
    except OSError:
        pass  # The cache is an optimisation only.


def _is_default_provider(provider: dict[str, Any] | None) -> bool:
    return provider is None or (
        isinstance(provider, dict) and provider.get("id") == OPEN_METEO["id"]
    )


def _read_cache(latitude: float, longitude: float, units: str,
                provider: dict[str, Any] | None = None) -> dict[str, Any] | None:
    # Keep the historical three-argument call for Open-Meteo (tests replace it).
    if _is_default_provider(provider):
        return read_cache(latitude, longitude, units)
    return read_cache(latitude, longitude, units, provider)


def _write_cache(latitude: float, longitude: float, units: str, data: dict[str, Any],
                 provider: dict[str, Any] | None = None) -> None:
    if _is_default_provider(provider):
        write_cache(latitude, longitude, units, data)
    else:
        write_cache(latitude, longitude, units, data, provider)


def current(latitude: float, longitude: float, units: str, *args,
            fetch: Fetcher | None = None, now: float | None = None,
            force: bool = False,
            provider: dict[str, Any] = OPEN_METEO) -> dict[str, Any]:
    """Fresh cached weather, or a new lookup. Raises WeatherError."""

    if args:
        if len(args) > 1:
            raise TypeError(f"current() takes at most 4 arguments ({len(args) + 3} given)")
        provider = args[0]
    provider = OPEN_METEO if provider is None else provider
    moment = time.time() if now is None else now
    cached = _read_cache(latitude, longitude, units, provider)
    if not force and cached and moment - cached.get("fetched_at", 0) < FRESH_SECONDS:
        return cached
    try:
        data = provider["parse_forecast"](
            _json(fetch, provider["forecast_url"](latitude, longitude, units)), units, moment
        )
    except WeatherError:
        if cached:
            cached["stale"] = True
            return cached
        raise
    _write_cache(latitude, longitude, units, data, provider)
    return data


def age_text(fetched_at: float, now: float | None = None) -> str:
    seconds = max(0, int((time.time() if now is None else now) - fetched_at))
    if seconds < 90:
        return "just now"
    if seconds < 3600:
        return f"{seconds // 60} min ago"
    if seconds < 86400:
        return f"{seconds // 3600} h ago"
    return f"{seconds // 86400} d ago"

class WeatherCache:
    """Non-blocking weather lookups for the editor.

    ``get`` returns the best data available immediately and refreshes stale
    entries on a worker thread.  ``dispatch`` hands results back to the UI
    thread (``GLib.idle_add`` in the editor).
    """

    def __init__(self, on_update: Callable[[], None],
                 dispatch: Callable[..., Any] | None = None,
                 fetch: Fetcher | None = None,
                 provider: dict[str, Any] = OPEN_METEO):
        self._on_update = on_update
        self._dispatch = dispatch or (lambda function, *args: function(*args))
        self._fetch = fetch
        self._provider = OPEN_METEO if provider is None else provider
        self._data: dict[str, dict[str, Any]] = {}
        self._inflight: set[str] = set()
        self._cache_loading: set[str] = set()
        self._retry_at: dict[str, float] = {}
        self._refresh_after: dict[str, float] = {}

    def get(self, widget: Any) -> dict[str, Any] | None:
        """Memory-only lookup: never touches the disk on the UI thread.

        A cache file is read on a worker the first time a place is needed;
        until it arrives the caller gets None and is redrawn when it lands.
        """

        options = widget.options
        latitude, longitude = options.get("latitude"), options.get("longitude")
        if latitude is None or longitude is None:
            return None
        units = resolve_units(options.get("units", "auto"))
        key = cache_key(latitude, longitude, units, self._provider)
        self._refresh_after[key] = max(
            FRESH_SECONDS, float(getattr(widget, "refresh", FRESH_SECONDS)))
        data = self._data.get(key)
        if data is None and key not in self._cache_loading:
            self._load_cached(key, latitude, longitude, units)
        if data is not None:
            self._maybe_refresh(key, latitude, longitude, units)
        return data

    def _load_cached(self, key: str, latitude: float, longitude: float, units: str) -> None:
        import threading

        self._cache_loading.add(key)

        def worker() -> None:
            self._dispatch(
                self._finish_cache, key, latitude, longitude, units,
                _read_cache(latitude, longitude, units, self._provider),
            )

        threading.Thread(target=worker, name="widgetry-weather-cache", daemon=True).start()

    def _finish_cache(self, key: str, latitude: float, longitude: float, units: str,
                      cached: dict[str, Any] | None) -> bool:
        self._cache_loading.discard(key)
        data = self._data.get(key)
        if cached and (data is None or cached.get("fetched_at", 0) > data.get("fetched_at", 0)):
            self._data[key] = cached
            self._on_update()
        self._maybe_refresh(key, latitude, longitude, units)
        return False  # one-shot when used with GLib.idle_add

    def _maybe_refresh(self, key: str, latitude: float, longitude: float, units: str) -> None:
        data = self._data.get(key)
        now = time.time()
        interval = self._refresh_after.get(key, FRESH_SECONDS)
        stale = data is None or now - data.get("fetched_at", 0) >= interval
        if stale and key not in self._inflight and now >= self._retry_at.get(key, 0):
            self._start(key, latitude, longitude, units)

    def _start(self, key: str, latitude: float, longitude: float, units: str) -> None:
        import threading

        self._inflight.add(key)

        def worker() -> None:
            try:
                data = current(latitude, longitude, units, fetch=self._fetch, force=True,
                               provider=self._provider)
            except WeatherError:
                data = None
            self._dispatch(self._finish, key, data)

        threading.Thread(target=worker, name="widgetry-weather", daemon=True).start()

    def _finish(self, key: str, data: dict[str, Any] | None) -> bool:
        self._inflight.discard(key)
        if data is None or data.get("stale"):
            self._retry_at[key] = time.time() + RETRY_SECONDS
        if data is not None:
            self._data[key] = data
        self._on_update()
        return False  # one-shot when used with GLib.idle_add
