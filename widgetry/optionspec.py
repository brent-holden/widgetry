"""Option rows for the newer widget types, as data.

The editor builds these types' Options group from this table instead of
hand-written code. It mirrors ``gnome-extension/lib/optionspec.js`` (the
prefs window's source of truth) for the same types; tests/test_optionspec.py
requires the two to match.

Row kinds: switch, choice (choices: [[value, label]]), int (min, max), text
(checked against model._TEXT_PATTERNS when the key has one), list (one item
per line, checked against model._LIST_OPTIONS), place (a city search that
sets location, latitude, and longitude) and secret (stored with
credentials.py, never in config.json; ``bind`` names the option whose value
the secret is tied to).
"""

from __future__ import annotations

from typing import Any

PLACE = {"key": "location", "keys": ["location", "latitude", "longitude"], "kind": "place", "label": "City"}

OPTION_SPEC: dict[str, dict[str, Any]] = {
    "stocks": {
        "description": "Quotes come from Yahoo Finance and may be delayed. Only the symbols are sent.",
        "rows": [{"key": "symbols", "kind": "list", "label": "Ticker symbols, one per line"}],
    },
    "rss": {
        "description": "Each feed is fetched directly from its site.",
        "rows": [
            {"key": "feeds", "kind": "list", "label": "Feed addresses, one per line"},
            {"key": "count", "kind": "int", "label": "Headlines to show", "min": 1, "max": 10},
        ],
    },
    "server_status": {
        "description": "Each address is requested once per refresh. Any reply below HTTP 400 counts as up.",
        "rows": [{"key": "urls", "kind": "list", "label": "Addresses, one per line"}],
    },
    "air_quality": {
        "description": "Air quality comes from Open-Meteo. Pollen is reported in Europe only. "
                       "Only the coordinates of the city you choose are sent.",
        "rows": [
            PLACE,
            {"key": "index", "kind": "choice", "label": "Index",
             "choices": [["us", "US AQI"], ["european", "European AQI"]]},
            {"key": "show_pollen", "kind": "switch", "label": "Pollen"},
        ],
    },
    "sports": {
        "description": "Scores come from ESPN's public scoreboard.",
        "rows": [
            {"key": "league", "kind": "choice", "label": "League", "choices": [
                ["nfl", "NFL"], ["ncaaf", "College football"], ["nba", "NBA"], ["wnba", "WNBA"],
                ["ncaab", "College basketball"], ["mlb", "MLB"], ["nhl", "NHL"], ["mls", "MLS"],
                ["epl", "Premier League"]]},
            {"key": "teams", "kind": "list", "label": "Teams to follow (abbreviations), one per line"},
            {"key": "count", "kind": "int", "label": "Games to show", "min": 1, "max": 10},
        ],
    },
    "iss": {
        "description": "The station's position comes from wheretheiss.at and the Kp index from NOAA. "
                       "Your city stays on this computer.",
        "rows": [PLACE],
    },
    "stargazing": {
        "description": "Cloud cover comes from Open-Meteo; darkness and moonlight are calculated on this computer.",
        "rows": [PLACE],
    },
    "transit": {
        "description": "MBTA and TfL use their own public data; Transitous is a free community service "
                       "covering many countries. Stop IDs look like place-pktrm (MBTA), 940GZZLUOXC (TfL), or "
                       "de-DELFI_de:11000:900003201_G (Transitous).",
        "rows": [
            {"key": "provider", "kind": "choice", "label": "Operator",
             "choices": [["mbta", "MBTA (Boston)"], ["tfl", "TfL (London)"], ["transitous", "Transitous (worldwide)"]]},
            {"key": "stop", "kind": "text", "label": "Stop ID", "invalid": "Enter a stop ID such as place-pktrm"},
            {"key": "count", "kind": "int", "label": "Departures to show", "min": 1, "max": 10},
        ],
    },
    "next_meeting": {
        "description": "Uses the calendars in GNOME's calendar menu. All-day events are skipped.",
        "rows": [{"key": "lookahead", "kind": "int", "label": "Look ahead (hours)", "min": 1, "max": 48}],
    },
}
