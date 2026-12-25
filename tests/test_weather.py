from __future__ import annotations

import json
import threading
import time
from urllib.parse import parse_qs, urlparse

import pytest

from widgetry import sources, weather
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

# Exact pre-abstraction Open-Meteo URLs: these are the compatibility contract.
FORECAST_CELSIUS = (
    "https://api.open-meteo.com/v1/forecast?latitude=52.5200&longitude=13.4050"
    "&current=temperature_2m%2Capparent_temperature%2Crelative_humidity_2m%2Cweather_code%2Cis_day%2C"
    "wind_speed_10m%2Cwind_direction_10m%2Cwind_gusts_10m"
    "&hourly=wind_speed_10m%2Cwind_direction_10m%2Cwind_gusts_10m"
    "&daily=weather_code%2Ctemperature_2m_max%2Ctemperature_2m_min"
    "&timezone=auto&forecast_days=4&forecast_hours=24&temperature_unit=celsius&wind_speed_unit=kmh"
)
FORECAST_FAHRENHEIT = (
    "https://api.open-meteo.com/v1/forecast?latitude=52.5200&longitude=-13.4050"
    "&current=temperature_2m%2Capparent_temperature%2Crelative_humidity_2m%2Cweather_code%2Cis_day%2C"
    "wind_speed_10m%2Cwind_direction_10m%2Cwind_gusts_10m"
    "&hourly=wind_speed_10m%2Cwind_direction_10m%2Cwind_gusts_10m"
    "&daily=weather_code%2Ctemperature_2m_max%2Ctemperature_2m_min"
    "&timezone=auto&forecast_days=4&forecast_hours=24&temperature_unit=fahrenheit&wind_speed_unit=mph"
)
AIR_QUALITY = (
    "https://air-quality-api.open-meteo.com/v1/air-quality?latitude=45.5234&longitude=-122.6762"
    "&current=us_aqi,european_aqi,pm2_5,pm10,ozone,grass_pollen,birch_pollen,alder_pollen,"
    "ragweed_pollen,mugwort_pollen,olive_pollen&timezone=auto"
)
CLOUDS = (
    "https://api.open-meteo.com/v1/forecast?latitude=45.5234&longitude=-122.6762"
    "&hourly=cloud_cover&forecast_days=2&timeformat=unixtime&timezone=auto"
)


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
    assert cache_key(52.52, -13.405, "celsius", None) == "52.520_m13.405_celsius"
    assert cache_key(52.52, -13.405, "celsius", {"name": "no id"}) == "52.520_m13.405_celsius"


def test_open_meteo_urls_are_byte_compatible():
    assert weather.forecast_url(52.52, 13.405, "celsius") == FORECAST_CELSIUS
    assert weather.forecast_url(52.52, -13.405, "fahrenheit") == FORECAST_FAHRENHEIT
    assert weather.geocoding_url("New York") == (
        "https://geocoding-api.open-meteo.com/v1/search?name=New+York&count=6&language=en&format=json"
    )
    assert weather.geocoding_url("Zürich (CH)") == (
        "https://geocoding-api.open-meteo.com/v1/search?name=Z%C3%BCrich+%28CH%29&count=6&language=en&format=json"
    )
    assert weather.geocoding_url("St. John's a&b=c") == (
        "https://geocoding-api.open-meteo.com/v1/search?name=St.+John%27s+a%26b%3Dc&count=6&language=en&format=json"
    )
    assert sources.air_quality_url(45.52345, -122.67621) == AIR_QUALITY
    assert sources.clouds_url(45.52345, -122.67621) == CLOUDS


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


def test_provider_cache_keys_and_open_meteo_default():
    base = cache_key(52.52, -13.405, "celsius")
    assert base == "52.520_m13.405_celsius"
    assert cache_key(52.52, -13.405, "celsius", weather.OPEN_METEO) == base
    fake = dict(weather.OPEN_METEO, id="fake", name="Fake")
    assert cache_key(52.52, -13.405, "celsius", fake) == f"{base}_fake"


def test_current_and_search_use_injected_provider():
    urls = []

    def fetch(url):
        urls.append(url)
        if "search" in url:
            return b'{"marker":"fake-geocode"}'
        return b'{"marker":"fake-forecast"}'

    fake = dict(
        weather.OPEN_METEO,
        id="fake",
        name="Fake",
        forecast_url=lambda lat, lon, units: f"https://fake.invalid/{lat}/{lon}/{units}",
        parse_forecast=lambda payload, units, fetched_at: {
            "temperature": 42 if payload.get("marker") == "fake-forecast" else -1,
            "units": units, "fetched_at": fetched_at, "marker": payload.get("marker"),
        },
        geocoding_url=lambda name, count=6: f"https://fake.invalid/search?q={name}&n={count}",
        parse_geocoding=lambda payload: [
            {"name": "Fakeville" if payload.get("marker") == "fake-geocode" else "Wrongville",
             "region": "", "label": "Fakeville", "latitude": 1.0, "longitude": 2.0},
        ],
    )
    data = current(52.5, 13.4, "celsius", fetch=fetch, now=1000.0, provider=fake)
    assert data == {"temperature": 42, "units": "celsius", "fetched_at": 1000.0,
                    "marker": "fake-forecast"}
    assert urls == ["https://fake.invalid/52.5/13.4/celsius"]
    cached = weather.cache_dir() / f"{cache_key(52.5, 13.4, 'celsius', fake)}.json"
    assert cached.exists()
    assert not (weather.cache_dir() / f"{cache_key(52.5, 13.4, 'celsius')}.json").exists()

    urls.clear()
    assert search("Fakeville", fetch=fetch, provider=fake)[0]["name"] == "Fakeville"
    assert urls == ["https://fake.invalid/search?q=Fakeville&n=6"]


def test_default_and_fake_provider_caches_coexist():
    fake = dict(
        weather.OPEN_METEO,
        id="fake",
        forecast_url=lambda lat, lon, units: f"https://fake.invalid/{lat}/{lon}/{units}",
        parse_forecast=lambda payload, units, fetched_at: {
            "temperature": 42, "fetched_at": fetched_at, "marker": payload["marker"],
        },
    )
    default = current(52.5, 13.4, "celsius", fetch=FakeService(), now=1000.0)
    fake_data = current(52.5, 13.4, "celsius",
                        fetch=lambda url: b'{"marker":"fake"}', now=1000.0, provider=fake)
    assert default["temperature"] == -3.4
    assert fake_data["marker"] == "fake"

    base_path = weather.cache_dir() / f"{cache_key(52.5, 13.4, 'celsius')}.json"
    fake_path = weather.cache_dir() / f"{cache_key(52.5, 13.4, 'celsius', fake)}.json"
    assert base_path.name == "52.500_13.400_celsius.json"
    assert fake_path.name == "52.500_13.400_celsius_fake.json"
    assert json.loads(base_path.read_text())["temperature"] == -3.4
    assert json.loads(fake_path.read_text())["marker"] == "fake"

    # Each provider reads its own entry back; no network is needed.
    assert current(52.5, 13.4, "celsius", fetch=_no_network, now=1000.0)["temperature"] == -3.4
    assert current(52.5, 13.4, "celsius", fetch=_no_network, now=1000.0,
                  provider=fake)["marker"] == "fake"


def test_cache_helpers_accept_none_provider():
    weather.write_cache(1.0, 2.0, "celsius", {"temperature": 3}, provider=None)
    path = weather.cache_dir() / f"{cache_key(1.0, 2.0, 'celsius')}.json"
    assert path.exists()
    assert weather.read_cache(1.0, 2.0, "celsius", provider=None)["temperature"] == 3


def test_current_accepts_none_provider():
    data = current(52.5, 13.4, "celsius", fetch=FakeService(), now=1000.0, provider=None)
    assert data["temperature"] == -3.4


def test_search_accepts_none_provider():
    service = FakeService(GEOCODING)
    assert len(search("Portland", fetch=service, provider=None)) == 2
    assert "name=Portland" in service.urls[0]


def test_weather_cache_accepts_none_provider(monkeypatch):
    seen = []

    def fake_current(latitude, longitude, units, **kwargs):
        seen.append(kwargs.get("provider"))
        return {"temperature": 1, "fetched_at": time.time()}

    monkeypatch.setattr(weather, "current", fake_current)
    cache = WeatherCache(lambda: None, fetch=FakeService(), provider=None)
    widget = Widget.create("weather", options={
        "location": "Berlin", "latitude": 52.5, "longitude": 13.4,
        "units": "celsius", "show_forecast": True,
    })
    assert cache.get(widget) is None
    deadline = time.monotonic() + 2
    while not seen and time.monotonic() < deadline:
        time.sleep(0.01)
    assert seen == [weather.OPEN_METEO]


def test_weather_cache_uses_injected_provider():
    urls = []

    def fetch(url):
        urls.append(url)
        return b"{}"

    fake = dict(
        weather.OPEN_METEO,
        id="fake",
        forecast_url=lambda lat, lon, units: f"https://fake.invalid/{lat}/{lon}",
        parse_forecast=lambda payload, units, fetched_at: {
            "temperature": 7, "fetched_at": fetched_at,
        },
    )
    updates = []
    cache = WeatherCache(lambda: updates.append(1), fetch=fetch, provider=fake)
    widget = Widget.create("weather", options={
        "location": "Fakeville", "latitude": 52.5, "longitude": 13.4,
        "units": "celsius", "show_forecast": True,
    })
    assert cache.get(widget) is None
    deadline = time.monotonic() + 5
    while not updates and time.monotonic() < deadline:
        time.sleep(0.01)
    assert updates and cache.get(widget)["temperature"] == 7
    assert urls == ["https://fake.invalid/52.5/13.4"]
    assert (weather.cache_dir() /
            f"{cache_key(52.5, 13.4, 'celsius', fake)}.json").exists()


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
