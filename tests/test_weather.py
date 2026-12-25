from __future__ import annotations

import json
import threading
import time
from urllib.parse import parse_qs, urlparse

import pytest

from widgetry import weather
from widgetry.cli import main
from widgetry.model import ConfigStore, Widget
from widgetry.weather import (
    FRESH_SECONDS,
    WeatherCache,
    WeatherError,
    cache_key,
    condition,
    current,
    forecast_url,
    parse_forecast,
    parse_geocoding,
    read_cache,
    resolve_units,
    search,
)

FORECAST = {
    "current": {
        "temperature_2m": -3.4, "apparent_temperature": -7.0,
        "relative_humidity_2m": 81, "weather_code": 71, "is_day": 0,
        "wind_speed_10m": 14.2,
    },
    "daily": {
        "time": ["2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26"],
        "weather_code": [71, 3, 0, 61],
        "temperature_2m_max": [-1.0, 2.5, 4.0, 6.1],
        "temperature_2m_min": [-6.0, -2.0, -1.5, 1.2],
    },
}
GEOCODING = {"results": [
    {"name": "Portland", "admin1": "Oregon", "country": "United States",
     "latitude": 45.52345, "longitude": -122.67621},
    {"name": "Portland", "admin1": "Maine", "country": "United States",
     "latitude": 43.66147, "longitude": -70.25533},
    {"name": "Broken", "latitude": "north"},
]}


REAL_OFFLINE = weather._offline  # reads WIDGETRY_WEATHER_OFFLINE


def _no_network(url):
    raise AssertionError(f"a test reached the network: {url}")


@pytest.fixture(autouse=True)
def isolated_cache(tmp_path, monkeypatch):
    """The offline switch stays set; tests inject fake fetchers, which may run
    because _offline is patched (never the environment). A lookup without a
    fake reaches the replaced http_get and fails the test."""

    monkeypatch.setenv("WIDGETRY_CACHE_DIR", str(tmp_path / "cache"))
    monkeypatch.setenv("WIDGETRY_WEATHER_OFFLINE", "1")
    monkeypatch.setattr(weather, "_offline", lambda: False)
    monkeypatch.setattr(weather, "http_get", _no_network)


class FakeService:
    def __init__(self, payload=FORECAST, fail=False):
        self.payload, self.fail, self.urls = payload, fail, []

    def __call__(self, url: str) -> bytes:
        self.urls.append(url)
        if self.fail:
            raise WeatherError("could not reach the weather service")
        return json.dumps(self.payload).encode()


def test_parse_forecast_includes_wind_and_hourly():
    payload = {
        "current": {
            "temperature_2m": 10,
            "wind_speed_10m": 12.5,
            "wind_direction_10m": 315,
            "wind_gusts_10m": 22,
        },
        "hourly": {
            "time": ["2026-12-24T12:00", "2026-12-24T13:00"],
            "wind_speed_10m": [12.5, 14],
            "wind_direction_10m": [315, 320],
            "wind_gusts_10m": [25, None],
        },
    }
    data = parse_forecast(payload, "celsius", fetched_at=100.0)
    assert data["wind_direction"] == 315
    assert data["wind_gusts"] == 22
    assert data["wind_hourly"] == [
        {"time": "2026-12-24T12:00", "speed": 12.5, "direction": 315, "gusts": 25},
        {"time": "2026-12-24T13:00", "speed": 14, "direction": 320, "gusts": None},
    ]


def test_parse_forecast():
    data = parse_forecast(FORECAST, "celsius", fetched_at=100.0)
    assert data["temperature"] == -3.4 and data["code"] == 71
    assert data["is_day"] is False and data["fetched_at"] == 100.0
    assert [day["max"] for day in data["daily"]] == [-1.0, 2.5, 4.0, 6.1]


@pytest.mark.parametrize("payload", [None, [], {}, {"current": {}}, {"current": {"temperature_2m": "warm"}}])
def test_parse_forecast_rejects_bad_payloads(payload):
    with pytest.raises(WeatherError):
        parse_forecast(payload, "celsius")


def test_parse_geocoding_skips_malformed_results():
    places = parse_geocoding(GEOCODING)
    assert [p["label"] for p in places] == [
        "Portland, Oregon, United States", "Portland, Maine, United States"
    ]
    assert parse_geocoding({}) == [] and parse_geocoding(None) == []


def test_conditions_cover_wmo_codes():
    assert condition(0) == ("Clear", "clear")
    assert condition(95)[1] == "thunder"
    assert condition(9999) == ("Unknown", "cloudy")
    assert condition(None) == ("Unknown", "cloudy")


@pytest.mark.parametrize("env, expected", [
    ({"LANG": "en_US.UTF-8"}, "fahrenheit"),
    ({"LANG": "en_GB.UTF-8"}, "celsius"),
    ({"LANG": "de_DE.UTF-8", "LC_MEASUREMENT": "en_US.UTF-8"}, "fahrenheit"),
    ({"LC_ALL": "fr_FR.UTF-8", "LANG": "en_US.UTF-8"}, "celsius"),
    ({"LANG": "C.UTF-8"}, "celsius"),
    ({}, "celsius"),
])
def test_automatic_units_follow_locale(env, expected):
    assert resolve_units("auto", env) == expected
    assert resolve_units("celsius", {"LANG": "en_US.UTF-8"}) == "celsius"


def test_forecast_url_sends_only_coordinates_and_units():
    query = parse_qs(urlparse(forecast_url(52.52, 13.405, "fahrenheit")).query)
    assert query["latitude"] == ["52.5200"] and query["longitude"] == ["13.4050"]
    assert query["temperature_unit"] == ["fahrenheit"]
    assert query["wind_speed_unit"] == ["mph"]
    assert not {"name", "city", "ip", "user"} & set(query)


def test_cache_key_is_stable_and_filename_safe():
    assert cache_key(52.52, -13.405, "celsius") == "52.520_m13.405_celsius"


def test_current_fetches_then_serves_fresh_cache():
    service = FakeService()
    first = current(52.5, 13.4, "celsius", fetch=service, now=1000.0)
    assert first["temperature"] == -3.4 and len(service.urls) == 1
    again = current(52.5, 13.4, "celsius", fetch=service, now=1000.0 + FRESH_SECONDS - 1)
    assert again["temperature"] == -3.4 and len(service.urls) == 1
    current(52.5, 13.4, "celsius", fetch=service, now=1000.0 + FRESH_SECONDS + 1)
    assert len(service.urls) == 2


def test_current_falls_back_to_stale_cache_when_offline():
    current(52.5, 13.4, "celsius", fetch=FakeService(), now=1000.0)
    data = current(52.5, 13.4, "celsius", fetch=FakeService(fail=True), now=99_999.0)
    assert data["stale"] is True and data["temperature"] == -3.4
    with pytest.raises(WeatherError):
        current(10.0, 10.0, "celsius", fetch=FakeService(fail=True))


def test_offline_mode_blocks_network(monkeypatch):
    monkeypatch.setattr(weather, "_offline", REAL_OFFLINE)
    service = FakeService()
    with pytest.raises(WeatherError, match="offline"):
        search("Berlin", fetch=service)
    assert service.urls == []


def test_search_validates_input():
    with pytest.raises(WeatherError):
        search("   ", fetch=FakeService(GEOCODING))
    with pytest.raises(WeatherError):
        search("x" * 121, fetch=FakeService(GEOCODING))
    service = FakeService(GEOCODING)
    assert len(search("Portland", fetch=service)) == 2
    assert "name=Portland" in service.urls[0]


def test_corrupt_cache_is_ignored(tmp_path):
    path = weather.cache_dir() / f"{cache_key(1.0, 2.0, 'celsius')}.json"
    path.parent.mkdir(parents=True)
    path.write_text("{broken")
    assert read_cache(1.0, 2.0, "celsius") is None


def test_weather_cache_refreshes_in_background():
    updates = []
    service = FakeService()
    cache = WeatherCache(lambda: updates.append(1), fetch=service)
    widget = Widget.create("weather", options={
        "location": "Berlin", "latitude": 52.5, "longitude": 13.4,
        "units": "celsius", "show_forecast": True,
    })
    assert cache.get(widget) is None  # starts a background lookup
    deadline = time.monotonic() + 5
    while not updates and time.monotonic() < deadline:
        time.sleep(0.01)
    assert updates and cache.get(widget)["temperature"] == -3.4
    assert len(service.urls) == 1  # now fresh: no second request
    assert cache.get(Widget.create("weather")) is None  # no city, no request


def test_weather_cache_reads_disk_off_the_calling_thread(monkeypatch):
    started = threading.Event()
    release = threading.Event()
    threads = []

    def slow_read(latitude, longitude, units):
        threads.append(threading.current_thread())
        started.set()
        release.wait(2)
        return None

    monkeypatch.setattr(weather, "read_cache", slow_read)
    cache = WeatherCache(lambda: None, fetch=FakeService())
    widget = Widget.create("weather", options={
        "location": "Berlin", "latitude": 52.5, "longitude": 13.4,
        "units": "celsius", "show_forecast": True,
    })
    before = time.monotonic()
    assert cache.get(widget) is None
    assert time.monotonic() - before < 0.2  # no disk wait on the caller
    assert started.wait(1)
    assert threads[0] is not threading.current_thread()
    release.set()


def test_cli_search_and_add_with_city(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(weather, "http_get", FakeService(GEOCODING))
    monkeypatch.setattr(weather.search, "__defaults__", (weather.http_get,))
    config = tmp_path / "config.json"
    assert main(["weather", "search", "Portland"]) == 0
    assert "Portland, Oregon, United States" in capsys.readouterr().out
    assert main(["--config", str(config), "add", "weather", "--city", "Portland"]) == 0
    assert "Using Portland, Oregon" in capsys.readouterr().out
    widget = ConfigStore(config).load().config.widgets[0]
    assert (widget.options["latitude"], widget.options["longitude"]) == (45.5234, -122.6762)
    assert main(["--config", str(config), "add", "clock", "--city", "Paris"]) == 1


def test_cli_show_uses_cache_and_set_accepts_none(tmp_path, monkeypatch, capsys):
    config = tmp_path / "config.json"
    store = ConfigStore(config, use_starter=False)
    widget = Widget.create("weather", options={
        "location": "Oslo", "latitude": 59.91, "longitude": 10.75,
        "units": "celsius", "show_forecast": True,
    })
    store.config.add(widget)
    store.save()
    current(59.91, 10.75, "celsius", fetch=FakeService(), now=time.time())
    monkeypatch.setattr(weather, "_offline", lambda: True)  # must be served from cache
    assert main(["--config", str(config), "weather", "show", widget.id]) == 0
    assert "Oslo: -3°C, Light snow" in capsys.readouterr().out
    assert main(["--config", str(config), "set", widget.id, "option.latitude", "none"]) == 1
    assert "set together" in capsys.readouterr().err
