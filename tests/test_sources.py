"""Online widget parsers: widgetry/sources.py and lib/sources.js must agree."""

from __future__ import annotations

import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest

from widgetry import sources

PROJECT = Path(__file__).resolve().parents[1]
FIXTURES = PROJECT / "tests" / "fixtures" / "sources"

CALLS = [
    ("parseStock", "parse_stock", [], "stock-aapl.json"),
    ("parseStock", "parse_stock", [], "stock-index.json"),
    ("parseStock", "parse_stock", [], "stock-error.json"),
    ("parseStock", "parse_stock", ["not json"], None),
    ("parseFeed", "parse_feed", [], "feed-rss.xml"),
    ("parseFeed", "parse_feed", [], "feed-atom.xml"),
    ("parseFeed", "parse_feed", [], "feed-html.xml"),
    ("parseAirQuality", "parse_air_quality", [], "airquality.json"),
    ("parseAirQuality", "parse_air_quality", [], "airquality-europe.json"),
    ("parseAirQuality", "parse_air_quality", ['{"current": {}}'], None),
    ("parseScoreboard", "parse_scoreboard", [], "scoreboard.json"),
    ("parseIss", "parse_iss", [], "iss.json"),
    ("parseKp", "parse_kp", [], "kp-rows.json"),
    ("parseKp", "parse_kp", [], "kp-objects.json"),
    ("parseClouds", "parse_clouds", [], "clouds.json"),
    ("parseTransit", "parse_transit", ["mbta"], "mbta.json"),
    ("parseTransit", "parse_transit", ["tfl"], "tfl.json"),
    ("parseTransit", "parse_transit", ["transitous"], "transitous.json"),
    ("parseTransit", "parse_transit", ["mbta"], "tfl.json"),
    ("parseDate", "parse_date", ["Tue, 22 Dec 2026 08:00:00 +0000"], None),
    ("parseDate", "parse_date", ["Mon, 21 Dec 26 15:30 EST"], None),
    ("parseDate", "parse_date", ["2026-12-23T09:15:00.123+01:00"], None),
    ("parseDate", "parse_date", ["2026-12-23"], None),
    ("parseDate", "parse_date", ["2026-13-45T99:00:00Z"], None),
    ("parseDate", "parse_date", ["yesterday"], None),
    ("groupDigits", "group_digits", [1234567.891, 2], None),
    ("groupDigits", "group_digits", [-0.004, 2], None),
    ("groupDigits", "group_digits", [999.5, 0], None),
    ("groupDigits", "group_digits", [-12345, 0], None),
    ("xmlText", "xml_text", ["<![CDATA[<b>A</b> &amp; B]]> &#xZZ; &#65;&#x42; &bogus; x"], None),
    ("hostOf", "host_of", ["https://user:pw@example.com:8443/a?b"], None),
    ("aqiCategory", "aqi_category", [151, "us"], None),
    ("aqiCategory", "aqi_category", [45, "european"], None),
    ("auroraOutlook", "aurora_outlook", [6.0, 52.5], None),
    ("auroraOutlook", "aurora_outlook", [2.0, 42.36], None),
    ("distanceKm", "distance_km", [42.36, -71.06, 51.51, -0.13], None),
    ("formatCoordinate", "format_coordinate", [-33.86, 151.21], None),
    ("stockUrl", "stock_url", ["^GSPC"], None),
    ("transitUrl", "transit_url", ["mbta", "place-pktrm"], None),
    ("transitUrl", "transit_url", ["tfl", "940GZZLUOXC"], None),
    ("airQualityUrl", "air_quality_url", [42.3601, -71.0589], None),
    ("cloudsUrl", "clouds_url", [42.3601, -71.0589], None),
    ("scoreboardUrl", "scoreboard_url", ["epl"], None),
    ("parseGithubNotifications", "parse_github_notifications", [], "github.json"),
    ("githubUrl", "github_url", [True], None),
    ("githubHtmlUrl", "github_html_url", ["https://api.github.com/repos/a/b/commits/abc123", "a/b"], None),
    ("githubHtmlUrl", "github_html_url", [None, "bad repo"], None),
    ("parseHaState", "parse_ha_state", [], "ha-sensor.json"),
    ("parseHaState", "parse_ha_state", [], "ha-light.json"),
    ("haStateUrl", "ha_state_url", ["http://homeassistant.local:8123/", "sensor.x"], None),
    ("parsePiholeAuth", "parse_pihole_auth", [], "pihole-auth.json"),
    ("parsePiholeAuth", "parse_pihole_auth", ['{"session": {"valid": false, "sid": null}}'], None),
    ("parsePiholeSummary", "parse_pihole_summary", [], "pihole-summary.json"),
    ("parsePiholeBlocking", "parse_pihole_blocking", ['{"blocking": "disabled", "timer": 30}'], None),
    ("syncthingApiKey", "syncthing_api_key", [], "syncthing-config.xml"),
    ("parseSyncthingFolders", "parse_syncthing_folders", [], "syncthing-folders.json"),
    ("parseSyncthingStatus", "parse_syncthing_status", [], "syncthing-status.json"),
    ("parseSyncthingConnections", "parse_syncthing_connections", ["MYID-0000"], None),
    ("imapQuote", "imap_quote", ['pa"ss\\word'], None),
    ("parseImapStatus", "parse_imap_status", ['* STATUS "INBOX" (MESSAGES 231 UNSEEN 3)'], None),
    ("parseImapStatus", "parse_imap_status", ["* STATUS Archive (messages 9)"], None),
    ("parseParcel", "parse_parcel", ["Boots=1Z999AA10123456784"], None),
    ("parseParcel", "parse_parcel", ["9400111899223397623910"], None),
    ("parseParcel", "parse_parcel", ["bad=no"], None),
    ("parseShip24", "parse_ship24", [], "ship24.json"),
    ("parseTodo", "parse_todo", [], "todo.txt"),
    ("hostnameOf", "hostname_of", ["http://127.0.0.1:8384/"], None),
    ("pickPhoto", "pick_photo", [["b.jpg", "a.png", "Ü.webp", "c.JPEG", "zz.jpg", "Ab.png"], 0, True], None),
    ("pickPhoto", "pick_photo", [["b.jpg", "a.png", "Ü.webp", "c.JPEG", "zz.jpg", "Ab.png"], 3, True], None),
    ("pickPhoto", "pick_photo", [["b.jpg", "a.png", "Ü.webp", "c.JPEG", "zz.jpg", "Ab.png"], 7, False], None),
    ("pickPhoto", "pick_photo", [[], 1, True], None),
    ("isPhoto", "is_photo", ["Holiday.JPG"], None),
    ("isPhoto", "is_photo", [".hidden.png"], None),
    ("isPhoto", "is_photo", ["notes.txt"], None),
    ("fileUri", "file_uri", ["/home/me/To Do/ä#1.txt"], None),
    ("fileUri", "file_uri", ["relative/path"], None),
    ("hostnameOf", "hostname_of", ["http://[::1]:8384"], None),
    ("hostnameOf", "hostname_of", ["https://user@NAS.lan"], None),
    ("parseSyncthingMyId", "parse_syncthing_my_id", ['{"myID": "ABCDEFG-HIJKLMN-OPQRSTU"}'], None),
    ("parseSyncthingMyId", "parse_syncthing_my_id", ['{"myID": "x"}'], None),
    ("dejaDupState", "deja_dup_state", ["2026-12-23T02:37:33.052323-05", "", True, 7], None),
    ("dejaDupState", "deja_dup_state", ["", "2026-12-23T02:13:23-05", False, 7], None),
    ("forecastUrl", "forecast_url", [42.3601, -71.0589], None),
    ("windMapUrl", "wind_map_url", [42.3601, -71.0589], None),
    ("radarPageUrl", "radar_page_url", [52.52, 13.405, "regional"], None),
    ("parseRadarMaps", "parse_radar_maps", [], "radar-maps.json"),
    ("parseRadarMaps", "parse_radar_maps", ['{"host": "http://evil", "radar": {"past": []}}'], None),
    ("parseRadarMaps", "parse_radar_maps", ['{"host": "https://t.example", "radar": {"past": [{"time": 5, "path": "/v2/radar/ok1"}, {"time": 9, "path": "../x"}]}}'], None),
    ("radarTiles", "radar_tiles", [42.3601, -71.0589, 7], None),
    ("radarTiles", "radar_tiles", [52.52, 179.9, 5], None),
    ("radarTiles", "radar_tiles", [89.0, 0.0, 5], None),
    ("basemapUrl", "basemap_url", ["light", 7, 38, 47], None),
    ("radarTileUrl", "radar_tile_url", ["https://tilecache.rainviewer.com", "/v2/radar/abc", 7, 38, 47], None),
]


def _snake(name: str) -> str:
    return re.sub(r"(?<!^)([A-Z])", r"_\1", name).lower()


def _python(name: str, args: list, file: str | None):
    if name == "parse_syncthing_connections":  # the fixture is the first argument
        args = [(FIXTURES / "syncthing-connections.json").read_text(encoding="utf-8"), *args]
    elif file:
        args = [*args, (FIXTURES / file).read_text(encoding="utf-8")]
    return json.loads(json.dumps(getattr(sources, name)(*args)))


def test_parsers_match_the_extension(tmp_path):
    gjs = shutil.which("gjs")
    if gjs is None:
        pytest.skip("gjs is not installed")
    calls = tmp_path / "calls.json"
    calls.write_text(json.dumps([{"fn": js, "args": args, "file": file} for js, _py, args, file in CALLS]))
    result = subprocess.run([gjs, "-m", str(PROJECT / "tests" / "source_parse.js"), str(calls)],
                            cwd=PROJECT, capture_output=True, text=True, timeout=60, check=False)
    assert result.returncode == 0, result.stderr
    js = json.loads(result.stdout)
    for (js_name, py_name, args, file), got in zip(CALLS, js, strict=True):
        assert _snake(js_name) == py_name
        assert got == _python(py_name, args, file), (js_name, args, file)


def test_feed_parsing_details():
    rss = sources.parse_feed((FIXTURES / "feed-rss.xml").read_text())
    assert rss["title"] == "Fedora Magazine"
    titles = [item["title"] for item in rss["items"]]
    assert titles[0] == "Contribute at the Fedora Linux 46 Test Week & more"
    assert titles[1] == "Announcing Fedora 45 – “ready”"  # CDATA is HTML
    assert titles[2] == "Undated “tips” — part 2"
    assert rss["items"][2]["link"] == "https://fedoramagazine.org/?p=123"
    assert rss["items"][3]["link"] == ""  # javascript: is never kept
    assert rss["items"][1]["published"] == sources.parse_date("2026-12-21T20:30:00Z")
    atom = sources.parse_feed((FIXTURES / "feed-atom.xml").read_text())
    assert atom["items"][0]["link"] == "https://blogs.gnome.org/gtk/4-22/"
    assert atom["items"][0]["title"] == "GTK 4.22 <released>"
    merged = sources.merge_feeds([rss, atom], 3)
    assert [item["source"] for item in merged] == ["GNOME Blogs", "GNOME Blogs", "Fedora Magazine"]
    assert sources.parse_feed((FIXTURES / "feed-html.xml").read_text()) == {"title": "", "items": []}


def test_quotes_scores_and_departures():
    quote = sources.parse_stock((FIXTURES / "stock-aapl.json").read_text())
    assert quote["symbol"] == "AAPL" and round(quote["change"], 2) == 3.31
    assert sources.parse_stock((FIXTURES / "stock-error.json").read_text()) is None
    games = sources.parse_scoreboard((FIXTURES / "scoreboard.json").read_text())
    assert [(game["away"], game["home"], game["state"]) for game in games] == [
        ("NE", "BUF", "post"), ("KC", "DEN", "in"), ("DAL", "SF", "pre")]
    mbta = sources.parse_transit("mbta", (FIXTURES / "mbta.json").read_text())
    assert [(row["line"], row["destination"], row["cancelled"]) for row in mbta] == [
        ("Red Line", "Braintree", False), ("Red Line", "Ashmont", False), ("77", "", True)]
    transitous = sources.parse_transit("transitous", (FIXTURES / "transitous.json").read_text())
    assert [(row["line"], row["delay"], row["cancelled"]) for row in transitous] == [
        ("IC 43", None, False), ("RB10", 240.0, False), ("S5", 0.0, True)]
    assert sources.parse_kp((FIXTURES / "kp-rows.json").read_text()) == 4.67
    assert sources.parse_kp((FIXTURES / "kp-objects.json").read_text()) == 5.33
