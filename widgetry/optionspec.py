"""Option rows for the newer widget types, as data.

The editor builds these types' Options group from this table instead of
hand-written code. It mirrors ``gnome-extension/lib/optionspec.js`` (the
prefs window's source of truth) for the same types; tests/test_optionspec.py
requires the two to match.

Row kinds: switch, choice (choices: [[value, label]]), int (min, max), text
(checked against model._TEXT_PATTERNS when the key has one), list (one item
per line, checked against model._LIST_OPTIONS), place (a city search that
sets location, latitude, and longitude), server (a host name), file (empty or
an absolute path, with a file chooser) and secret (stored with
credentials.py, never in config.json; the secret is tied to ``bound`` or to
the values of the ``bind`` options joined with "|", so it is withheld when
the address changes).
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
    "github": {
        "description": "Needs a classic personal access token with the notifications scope (github.com/settings/tokens). The token is kept in ~/.local/state/widgetry, never in the configuration file, and is only sent to api.github.com.",
        "rows": [
            {"key": "token", "keys": [], "kind": "secret", "label": "Access token", "bound": "https://api.github.com"},
            {"key": "count", "kind": "int", "label": "Notifications to show", "min": 1, "max": 10},
            {"key": "participating", "kind": "switch", "label": "Only threads I take part in"},
        ],
    },
    "home_assistant": {
        "description": "Create a long-lived access token on your Home Assistant profile page. The token is only sent to the address it was entered for.",
        "rows": [
            {"key": "url", "kind": "text", "label": "Address", "invalid": "Enter an address such as http://homeassistant.local:8123"},
            {"key": "token", "keys": [], "kind": "secret", "label": "Long-lived access token", "bind": ["url"]},
            {"key": "entities", "kind": "list", "label": "Entity IDs, one per line (such as sensor.outside_temperature)"},
        ],
    },
    "pihole": {
        "description": "For Pi-hole 6. Use an app password from Settings → Web interface / API, or leave it empty if your Pi-hole has no password.",
        "rows": [
            {"key": "url", "kind": "text", "label": "Address", "invalid": "Enter an address such as http://pi.hole"},
            {"key": "password", "keys": [], "kind": "secret", "label": "App password", "bind": ["url"]},
        ],
    },
    "syncthing": {
        "description": "On this computer the API key is read from Syncthing's own settings. For another device, copy the key from its Settings → General page.",
        "rows": [
            {"key": "url", "kind": "text", "label": "Address", "invalid": "Enter an address such as http://127.0.0.1:8384"},
            {"key": "api_key", "keys": [], "kind": "secret", "label": "API key (optional on this computer)", "bind": ["url"]},
        ],
    },
    "email": {
        "description": "Counts unread messages over IMAP with TLS; messages are never downloaded. The password is kept in ~/.local/state/widgetry and only sent to this server. Gmail and Outlook need an app password.",
        "rows": [
            {"key": "host", "kind": "server", "label": "IMAP server", "invalid": "Enter a server name such as imap.example.com"},
            {"key": "port", "kind": "int", "label": "Port", "min": 1, "max": 65535},
            {"key": "username", "kind": "text", "label": "User name", "invalid": "Enter your user name"},
            {"key": "password", "keys": [], "kind": "secret", "label": "Password", "bind": ["username", "host", "port"]},
            {"key": "folder", "kind": "text", "label": "Folder", "invalid": "Enter a folder name such as INBOX"},
        ],
    },
    "packages": {
        "description": "Tracking comes from Ship24, which covers most carriers. A free API key from ship24.com allows a few parcels a month; only tracking numbers are sent.",
        "rows": [
            {"key": "api_key", "keys": [], "kind": "secret", "label": "Ship24 API key", "bound": "https://api.ship24.com"},
            {"key": "parcels", "kind": "list", "label": "Tracking numbers, one per line (label=NUMBER to name them)"},
        ],
    },
    "tasks": {
        "description": "Reads a todo.txt file (todotxt.org): priorities like (A) and due:2026-12-31 are understood. Widgetry never changes the file.",
        "rows": [
            {"key": "file", "kind": "file", "label": "todo.txt file", "invalid": "Enter the full path of a file"},
            {"key": "count", "kind": "int", "label": "Tasks to show", "min": 1, "max": 10},
            {"key": "show_done", "kind": "switch", "label": "Show finished tasks"},
        ],
    },
    "backup": {
        "description": "Reads Déjà Dup's last backup time. For other tools, choose a file your backup touches when it finishes; its change time counts as the last backup.",
        "rows": [
            {"key": "file", "kind": "file", "label": "Stamp file (optional)", "invalid": "Enter the full path of a file"},
            {"key": "warn_days", "kind": "int", "label": "Warn after (days)", "min": 1, "max": 90},
        ],
    },
    "pomodoro": {
        "description": "Start, pause and skip from the card on the desktop. A notification marks the end of each session. After the last round comes a long break.",
        "rows": [
            {"key": "work", "kind": "int", "label": "Focus (minutes)", "min": 1, "max": 180},
            {"key": "short_break", "kind": "int", "label": "Short break (minutes)", "min": 1, "max": 60},
            {"key": "long_break", "kind": "int", "label": "Long break (minutes)", "min": 1, "max": 120},
            {"key": "rounds", "kind": "int", "label": "Rounds before a long break", "min": 1, "max": 12},
            {"key": "notify", "kind": "switch", "label": "Notify when a session ends"},
        ],
    },
    "clipboard": {
        "description": "Text you copy is kept in memory by the desktop only; it is never written to disk, and entries marked secret by password managers are skipped. Click an entry to copy it again.",
        "rows": [
            {"key": "count", "kind": "int", "label": "Entries to show", "min": 1, "max": 10},
        ],
    },
    "photo": {
        "description": "Shows JPEG, PNG and WebP files from one folder (not its subfolders). Click the picture for the next one. Leave the folder empty for your Pictures folder.",
        "rows": [
            {"key": "directory", "kind": "file", "label": "Folder", "folder": True, "invalid": "Enter the full path of a folder"},
            {"key": "interval", "kind": "int", "label": "Change every (seconds)", "min": 10, "max": 86400},
            {"key": "shuffle", "kind": "switch", "label": "Shuffle"},
            {"key": "show_caption", "kind": "switch", "label": "Show the file name"},
        ],
    },
    "plugin": {
        "description": "Plugins are installed and reviewed with widgetry plugin install. A plugin can only fetch the hosts and read the files it declares. API 2 plugins may also run a declared command with your user permissions after approval; commands can read your files and secrets and use the network.",
        "rows": [{"key": "plugin", "keys": ["plugin", "settings"], "kind": "plugin", "label": "Plugin"}],
    },
    "radar": {
        "description": "Radar images come from RainViewer and the map imagery from NASA GIBS. Only the tiles around the city you choose are requested. Click the card to open the full radar map.",
        "rows": [
            PLACE,
            {"key": "area", "kind": "choice", "label": "Area",
             "choices": [["local", "Local (about 600 km)"], ["regional", "Regional"], ["wide", "Wide"]]},
            {"key": "basemap", "kind": "choice", "label": "Map", "choices": [["dark", "City lights"], ["light", "Satellite"]]},
        ],
    },
}
