"""Versioned configuration model for Widgetry.

The GTK application and the GNOME Shell extension deliberately share this
small, human-readable JSON format.  The application is the normal writer;
the extension only reads it.  Writes are atomic so the shell never observes
half a configuration.
"""

from __future__ import annotations

import contextlib
import json
import os
import re
import stat
import tempfile
import time
import unicodedata
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterator

APP_ID = "io.github.brent_holden.Widgetry"
APP_NAME = "Widgetry"
EXTENSION_UUID = "widgetry@brent-holden.github.io"
SCHEMA_VERSION = 1
MAX_CONFIG_BYTES = 1024 * 1024
MAX_WIDGETS = 40

ANCHORS = ("top-left", "top-right", "bottom-left", "bottom-right")
SIZES = ("small", "medium", "large")
SIZE_WIDTHS = {"small": 180, "medium": 250, "large": 340}
THEMES = ("auto", "light", "dark", "transparent")
ACCENTS = ("blue", "teal", "green", "yellow", "orange", "red", "purple")

WIDGET_TYPES: dict[str, dict[str, Any]] = {
    "clock": {
        "name": "Clock",
        "description": "Time and date, with optional seconds",
        "icon": "preferences-system-time-symbolic",
        "refresh": 1.0,
    },
    "cpu": {
        "name": "CPU",
        "description": "Processor usage and load average",
        "icon": "org.gnome.SystemMonitor-symbolic",
        "refresh": 2.0,
    },
    "memory": {
        "name": "Memory",
        "description": "RAM use and available memory",
        "icon": "media-flash-symbolic",
        "refresh": 2.0,
    },
    "disk": {
        "name": "Disk",
        "description": "Free and used space for a folder or mount",
        "icon": "drive-harddisk-symbolic",
        "refresh": 30.0,
    },
    "network": {
        "name": "Network",
        "description": "Current download and upload rates",
        "icon": "network-transmit-receive-symbolic",
        "refresh": 2.0,
    },
    "battery": {
        "name": "Battery",
        "description": "Charge level and charging state",
        "icon": "battery-good-symbolic",
        "refresh": 30.0,
    },
    "temperature": {
        "name": "Temperature",
        "description": "A reading from the system thermal sensors",
        "icon": "power-profile-performance-symbolic",
        "refresh": 5.0,
    },
    "uptime": {
        "name": "Uptime",
        "description": "How long this Fedora session has been running",
        "icon": "alarm-symbolic",
        "refresh": 60.0,
    },
    "system": {
        "name": "System",
        "description": "Fedora release, host name, and kernel",
        "icon": "computer-symbolic",
        "refresh": 3600.0,
    },
    "note": {
        "name": "Note",
        "description": "A short note kept on your desktop",
        "icon": "document-edit-symbolic",
        "refresh": 3600.0,
    },
    "fact": {
        "name": "Daily Discovery",
        "description": "A small Linux or Fedora fact that changes daily",
        "icon": "starred-symbolic",
        "refresh": 3600.0,
    },
    "weather": {
        "name": "Weather",
        "description": "Current conditions and a three-day forecast",
        "icon": "weather-few-clouds-symbolic",
        "refresh": 900.0,
    },
    "wind": {
        "name": "Wind",
        "description": "Current wind and an hourly forecast",
        "icon": "weather-windy-symbolic",
        "refresh": 900.0,
    },
    "template": {
        "name": "Template",
        "description": "Conky-style text with live values",
        "icon": "text-x-generic-symbolic",
        "refresh": 2.0,
    },
    "command": {
        "name": "Command",
        "description": "Output from an approved command",
        "icon": "utilities-terminal-symbolic",
        "refresh": 5.0,
    },
    "netperf": {
        "name": "Network Performance",
        "description": "Latency, jitter, and packet loss to your router or a host",
        "icon": "network-wireless-signal-excellent-symbolic",
        "refresh": 2.0,
    },
    "now_playing": {
        "name": "Now Playing",
        "description": "The song or video playing in any media app",
        "icon": "audio-x-generic-symbolic",
        "refresh": 1.0,
    },
    "calendar": {
        "name": "Calendar",
        "description": "This month and your upcoming events",
        "icon": "x-office-calendar-symbolic",
        "refresh": 60.0,
    },
    "processes": {
        "name": "Top Processes",
        "description": "The apps using the most CPU or memory",
        "icon": "view-list-symbolic",
        "refresh": 3.0,
    },
    "gpu": {
        "name": "GPU",
        "description": "Graphics load, memory, and temperature",
        "icon": "video-display-symbolic",
        "refresh": 2.0,
    },
    "world_clock": {
        "name": "World Clock",
        "description": "The time in other cities",
        "icon": "find-location-symbolic",
        "refresh": 1.0,
    },
    "cores": {
        "name": "CPU Cores",
        "description": "Load on every processor core",
        "icon": "view-app-grid-symbolic",
        "refresh": 1.0,
    },
    "disk_io": {
        "name": "Disk Activity",
        "description": "How fast your drives are reading and writing",
        "icon": "drive-multidisk-symbolic",
        "refresh": 1.0,
    },
    "sky": {
        "name": "Sun & Moon",
        "description": "Sunrise, sunset, daylight, and the moon phase",
        "icon": "daytime-sunset-symbolic",
        "refresh": 60.0,
    },
    "devices": {
        "name": "Device Batteries",
        "description": "Battery levels of your mouse, keyboard, and headphones",
        "icon": "input-mouse-symbolic",
        "refresh": 60.0,
    },
    "updates": {
        "name": "Updates",
        "description": "Pending system and Flatpak updates (no downloads)",
        "icon": "software-update-available-symbolic",
        "refresh": 1800.0,
    },
    "stocks": {
        "name": "Stocks",
        "description": "Prices and the day's change for ticker symbols",
        "icon": "x-office-spreadsheet-symbolic",
        "refresh": 300.0,
    },
    "rss": {
        "name": "News Feeds",
        "description": "The newest headlines from RSS and Atom feeds",
        "icon": "application-rss+xml-symbolic",
        "refresh": 1800.0,
    },
    "server_status": {
        "name": "Server Status",
        "description": "Whether your websites and services respond, and how fast",
        "icon": "network-server-symbolic",
        "refresh": 300.0,
    },
    "air_quality": {
        "name": "Air Quality",
        "description": "Air quality index, particles, ozone, and pollen",
        "icon": "weather-fog-symbolic",
        "refresh": 1800.0,
    },
    "sports": {
        "name": "Sports Scores",
        "description": "Live and recent scores for your league and teams",
        "icon": "applications-games-symbolic",
        "refresh": 300.0,
    },
    "iss": {
        "name": "ISS & Aurora",
        "description": "Where the space station is, and your chance of aurora",
        "icon": "airplane-mode-symbolic",
        "refresh": 120.0,
    },
    "stargazing": {
        "name": "Stargazing",
        "description": "Tonight's clouds, moonlight, and hours of darkness",
        "icon": "night-light-symbolic",
        "refresh": 1800.0,
    },
    "transit": {
        "name": "Transit Departures",
        "description": "The next departures from a stop or station",
        "icon": "mark-location-symbolic",
        "refresh": 60.0,
    },
    "next_meeting": {
        "name": "Next Meeting",
        "description": "A countdown to your next calendar event",
        "icon": "appointment-soon-symbolic",
        "refresh": 30.0,
    },
    "github": {
        "name": "GitHub",
        "description": "Unread GitHub notifications: reviews, mentions, and issues",
        "icon": "preferences-system-notifications-symbolic",
        "refresh": 300.0,
    },
    "home_assistant": {
        "name": "Home Assistant",
        "description": "Sensors and switches from your Home Assistant",
        "icon": "go-home-symbolic",
        "refresh": 30.0,
    },
    "pihole": {
        "name": "Pi-hole",
        "description": "Ad blocking status and today's blocked queries",
        "icon": "security-high-symbolic",
        "refresh": 300.0,
    },
    "syncthing": {
        "name": "Syncthing",
        "description": "Folder sync progress and connected devices",
        "icon": "view-refresh-symbolic",
        "refresh": 120.0,
    },
    "email": {
        "name": "Email",
        "description": "Unread messages in an IMAP mailbox",
        "icon": "mail-unread-symbolic",
        "refresh": 300.0,
    },
    "packages": {
        "name": "Package Tracker",
        "description": "Where your parcels are and when they arrive",
        "icon": "package-x-generic-symbolic",
        "refresh": 3600.0,
    },
    "tasks": {
        "name": "Tasks",
        "description": "Open tasks from a todo.txt file, soonest due first",
        "icon": "checkbox-checked-symbolic",
        "refresh": 60.0,
    },
    "backup": {
        "name": "Backup Status",
        "description": "When your last backup ran, with a warning when it's overdue",
        "icon": "drive-harddisk-symbolic",
        "refresh": 600.0,
    },
    "pomodoro": {
        "name": "Focus Timer",
        "description": "A Pomodoro timer: focus sessions with short and long breaks",
        "icon": "emoji-food-symbolic",
        "refresh": 1.0,
    },
    "clipboard": {
        "name": "Clipboard History",
        "description": "Recently copied text; click an entry to copy it again",
        "icon": "edit-paste-symbolic",
        "refresh": 2.0,
    },
    "photo": {
        "name": "Photo Frame",
        "description": "Pictures from a folder, changing on a schedule",
        "icon": "image-x-generic-symbolic",
        "refresh": 10.0,
    },
    "plugin": {
        "name": "Community Widget",
        "description": "A widget from an installed plugin: news, prices, your own data",
        "icon": "application-x-addon-symbolic",
        "refresh": 600.0,
    },
    "radar": {
        "name": "Rain Radar",
        "description": "Live rain and snow radar around your city",
        "icon": "weather-showers-scattered-symbolic",
        "refresh": 600.0,
    },
}

OPTION_DEFAULTS: dict[str, dict[str, Any]] = {
    "clock": {"show_date": True, "show_seconds": False, "time_format": "auto"},
    "cpu": {"show_bar": True},
    "memory": {"show_bar": True},
    "disk": {"path": "/", "show_bar": True},
    "network": {"show_bar": False, "interfaces": []},
    "battery": {"show_bar": True},
    "temperature": {"show_bar": False},
    "uptime": {},
    "system": {"show_os": True, "show_host": True},
    "note": {"text": "Remember something important.", "align": "left"},
    "fact": {"category": "mixed"},
    "weather": {
        "location": "",
        "latitude": None,
        "longitude": None,
        "units": "auto",
        "show_forecast": True,
    },
    "wind": {
        "location": "",
        "latitude": None,
        "longitude": None,
        "units": "auto",
        "show_hourly": True,
        "hours": 6,
        "show_peak": True,
    },
    "template": {
        "template": "${time %H:%M}\nCPU ${cpu}%",
        "align": "left",
    },
    "command": {
        "argv": [],
        "timeout": 10,
        "parse": "text",
        "max_lines": 6,
        "unit": "",
    },
    "netperf": {"target": "gateway", "host": "", "show_graph": True},
    "now_playing": {"show_art": True},
    "calendar": {"show_month": True, "days": 7, "max_events": 4},
    "processes": {"sort": "cpu", "count": 5, "group": True},
    "gpu": {"show_bar": True},
    "world_clock": {
        "zones": ["America/New_York", "Europe/London", "Asia/Tokyo"],
        "time_format": "auto",
    },
    "cores": {},
    "disk_io": {"show_graph": True},
    "sky": {"location": "", "latitude": None, "longitude": None, "show_moon": True},
    "devices": {"include_system": False},
    "updates": {"system": True, "flatpak": True},
    "stocks": {"symbols": ["AAPL", "MSFT", "^GSPC"]},
    "rss": {"feeds": ["https://fedoramagazine.org/feed/"], "count": 5},
    "server_status": {"urls": ["https://fedoraproject.org"]},
    "air_quality": {"location": "", "latitude": None, "longitude": None, "index": "us",
                    "show_pollen": True},
    "sports": {"league": "nfl", "teams": [], "count": 5},
    "iss": {"location": "", "latitude": None, "longitude": None},
    "stargazing": {"location": "", "latitude": None, "longitude": None},
    "transit": {"provider": "mbta", "stop": "", "count": 5},
    "next_meeting": {"lookahead": 12},
    "github": {"count": 5, "participating": False},
    "home_assistant": {"url": "http://homeassistant.local:8123", "entities": []},
    "pihole": {"url": "http://pi.hole"},
    "syncthing": {"url": "http://127.0.0.1:8384"},
    "email": {"host": "", "port": 993, "username": "", "folder": "INBOX"},
    "packages": {"parcels": []},
    "tasks": {"file": "", "count": 5, "show_done": False},
    "backup": {"file": "", "warn_days": 7},
    "pomodoro": {"work": 25, "short_break": 5, "long_break": 15, "rounds": 4, "notify": True},
    "clipboard": {"count": 5},
    "photo": {"directory": "", "interval": 300, "shuffle": True, "show_caption": False},
    "plugin": {"plugin": "", "settings": {}},
    "radar": {"location": "", "latitude": None, "longitude": None, "area": "local", "basemap": "dark"},
}

_OPTION_CHOICES = {
    "time_format": ("auto", "12-hour", "24-hour"),
    "align": ("left", "center", "right"),
    "category": ("mixed", "fedora", "linux"),
    "units": ("auto", "celsius", "fahrenheit"),
    "target": ("gateway", "internet", "custom"),
    "sort": ("cpu", "memory"),
    "parse": ("text", "number", "lines"),
    "index": ("us", "european"),
    "league": ("nfl", "ncaaf", "nba", "wnba", "ncaab", "mlb", "nhl", "mls", "epl"),
    "provider": ("mbta", "tfl", "transitous"),
    "area": ("local", "regional", "wide"),
    "basemap": ("dark", "light"),
}

_BOOLEAN_OPTIONS = (
    "show_date", "show_seconds", "show_bar", "show_os", "show_host", "show_forecast",
    "show_graph", "show_art", "show_month", "group", "show_moon", "include_system",
    "show_hourly", "system", "flatpak", "show_pollen", "participating", "show_done",
    "notify", "shuffle", "show_caption", "show_peak",
)
_INTEGER_OPTIONS = {
    "count": (1, 10), "days": (1, 31), "max_events": (1, 8), "hours": (3, 12),
    "timeout": (1, 30), "max_lines": (1, 12), "lookahead": (1, 48),
    "port": (1, 65535), "warn_days": (1, 90),
    "work": (1, 180), "short_break": (1, 60), "long_break": (1, 120), "rounds": (1, 12),
    "interval": (10, 86400),
}
# String lists: (item pattern, what an item is). Up to MAX_LIST_ITEMS each.
_URL_PATTERN = r"https?://[^\s\x00-\x1f\x7f]{1,490}"
_LIST_OPTIONS = {
    "symbols": (r"[A-Za-z0-9^.=\-]{1,16}", "a ticker symbol such as AAPL or ^GSPC"),
    "feeds": (_URL_PATTERN, "an http(s) address"),
    "urls": (_URL_PATTERN, "an http(s) address"),
    "teams": (r"[A-Za-z0-9]{1,6}", "a team abbreviation such as BOS"),
    "entities": (r"[a-z_]{1,32}\.[a-z0-9_]{1,64}", "an entity ID such as sensor.outside_temperature"),
    "parcels": (r"(?:[^=\x00-\x1f]{1,40}=)?[A-Za-z0-9]{6,40}", "a tracking number, optionally label=NUMBER"),
    "interfaces": (r"[A-Za-z0-9_.-]{1,32}", "an interface name"),
}
_TEXT_PATTERNS = {
    "plugin": (r"[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?", "a plugin id"),
    "stop": (r"[A-Za-z0-9:_.\-]{1,100}", "a stop ID (letters, digits, ':', '_', '.', '-')"),
    "url": (_URL_PATTERN, "an http(s) address"),
    "username": (r"[^\x00-\x1f\x7f]{1,254}", "a user name without control characters"),
    "folder": (r"[^\x00-\x1f\x7f]{1,100}", "a folder name without control characters"),
    "file": (r"/[^\x00-\x1f\x7f]{0,511}", "an absolute path"),
    "directory": (r"/[^\x00-\x1f\x7f]{0,511}", "an absolute path"),
}
MAX_PATTERN_TEXT = 512
MAX_LIST_ITEMS = 8
_HOST_RE = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9.:-]{0,252}[A-Za-z0-9])?$")
MAX_ZONES = 6


def valid_zone(name: str) -> bool:
    try:
        from zoneinfo import ZoneInfo

        ZoneInfo(name)
    except Exception:  # noqa: BLE001 - ZoneInfoNotFoundError, ValueError, ...
        return False
    return "/" in name or name == "UTC"


def resolve_zone(text: str) -> str | None:
    """Accept an IANA zone ("Asia/Tokyo") or a city ("tokyo", "New York")."""

    text = text.strip()
    if not text:
        return None
    if valid_zone(text):
        return text
    from zoneinfo import available_timezones

    wanted = text.replace(" ", "_").casefold()
    for zone in sorted(available_timezones()):
        if zone.rsplit("/", 1)[-1].casefold() == wanted:
            return zone
    return None

_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")
_CONTROL_RE = re.compile(r"[\x00-\x1f\x7f]")


class ConfigError(Exception):
    """Base class for configuration failures."""


class ConfigUnavailable(ConfigError):
    """The existing configuration must not be replaced."""


class SchemaError(ConfigError):
    """The configuration does not match the supported schema."""


class ValidationError(ConfigError):
    """A user-facing value is outside its documented bounds."""


class ConfigConflict(ConfigError):
    """The file changed on disk after it was loaded; nothing was written."""


class ConfigBusy(ConfigError):
    """Another Widgetry writer held the configuration lock too long."""


def config_dir() -> Path:
    override = os.environ.get("WIDGETRY_CONFIG_DIR")
    if override:
        return Path(override)
    base = os.environ.get("XDG_CONFIG_HOME")
    return (Path(base) if base else Path.home() / ".config") / "widgetry"


def config_path() -> Path:
    override = os.environ.get("WIDGETRY_CONFIG")
    if override:
        return Path(override)
    return config_dir() / "config.json"


def _text(value: Any, field_name: str, *, maximum: int, allow_empty: bool = True) -> str:
    if not isinstance(value, str):
        raise ValidationError(f"{field_name} must be a string")
    if not allow_empty and not value.strip():
        raise ValidationError(f"{field_name} must not be empty")
    if len(value) > maximum:
        raise ValidationError(f"{field_name} exceeds {maximum} characters")
    if "\x00" in value:
        raise ValidationError(f"{field_name} contains a NUL character")
    return value


def _boolean(value: Any, field_name: str) -> bool:
    if not isinstance(value, bool):
        raise ValidationError(f"{field_name} must be true or false")
    return value


def _integer(value: Any, field_name: str, low: int, high: int) -> int:
    if not isinstance(value, int) or isinstance(value, bool):
        raise ValidationError(f"{field_name} must be an integer")
    if not low <= value <= high:
        raise ValidationError(f"{field_name} must be between {low} and {high}")
    return value


def _number(value: Any, field_name: str, low: float, high: float) -> float:
    if not isinstance(value, (int, float)) or isinstance(value, bool):
        raise ValidationError(f"{field_name} must be a number")
    result = float(value)
    if not low <= result <= high:
        raise ValidationError(f"{field_name} must be between {low} and {high}")
    return result


def _optional_accent(value: Any) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str) or value not in ACCENTS:
        raise ValidationError(f"accent must be one of: {', '.join(ACCENTS)}")
    return value


def _optional_opacity(value: Any) -> float | None:
    if value is None:
        return None
    return _number(value, "opacity", 0.25, 1.0)


def _optional_stack(value: Any) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,32}", value):
        raise ValidationError("stack must be 1-32 letters, digits, '_' or '-'")
    return value


def _optional_size(value: Any) -> str | None:
    if value is None:
        return None
    if value not in SIZES:
        raise ValidationError(f"size must be one of: {', '.join(SIZES)}")
    return value


def has_forbidden_controls(value: str) -> bool:
    """True when text has a Unicode control (Cc), format (Cf) or surrogate
    (Cs) code point.

    Lone surrogates are rejected because Python cannot UTF-8 encode them and
    JavaScript would replace them with U+FFFD. Shared with plugins.py and
    mirrored by lib/config.js hasForbiddenControls, so command argv and plugin
    command permissions have one policy.
    """

    return any(unicodedata.category(char) in ("Cc", "Cf", "Cs") for char in value)


def _optional_font_family(value: Any) -> str | None:
    """A Pango family name, or None to inherit. Empty means inherit."""

    if value is None:
        return None
    if not isinstance(value, str):
        raise ValidationError("font_family must be a string")
    if value == "":
        return None
    if len(value) > 100:
        raise ValidationError("font_family exceeds 100 characters")
    if has_forbidden_controls(value):
        raise ValidationError("font_family must contain only printable characters")
    return value


def _optional_font_scale(value: Any) -> float | None:
    if value is None:
        return None
    return _number(value, "font_scale", 0.5, 2.0)


def default_options(widget_type: str) -> dict[str, Any]:
    if widget_type not in WIDGET_TYPES:
        raise ValidationError(f"unknown widget type: {widget_type!r}")
    return dict(OPTION_DEFAULTS[widget_type])


_SETTING_KEY_RE = re.compile(r"[a-z_][a-z0-9_]{0,31}")


def _plugin_settings(value: Any) -> dict[str, Any]:
    """A plugin widget's settings; plugins.py checks them against the manifest."""
    if not isinstance(value, dict) or len(value) > 12:
        raise ValidationError("plugin settings must be an object with at most 12 entries")
    result = {}
    for key, item in value.items():
        if not isinstance(key, str) or not _SETTING_KEY_RE.fullmatch(key):
            raise ValidationError("plugin setting names must be lower-case letters, digits or _")
        if isinstance(item, bool):
            result[key] = item
        elif isinstance(item, int):
            if abs(item) > 1_000_000:
                raise ValidationError(f"plugin setting {key} is out of range")
            result[key] = item
        elif isinstance(item, str):
            if len(item) > 200 or any(ord(char) < 32 for char in item):
                raise ValidationError(f"plugin setting {key} must be at most 200 printable characters")
            result[key] = item
        else:
            raise ValidationError(f"plugin setting {key} must be text, a whole number or true/false")
    return result


def _validate_options(widget_type: str, raw: Any) -> dict[str, Any]:
    if not isinstance(raw, dict):
        raise ValidationError("options must be an object")
    defaults = default_options(widget_type)
    unknown = set(raw) - set(defaults)
    if unknown:
        raise ValidationError(f"unknown {widget_type} option: {sorted(unknown)[0]}")
    result = dict(defaults)
    for key, value in raw.items():
        if key in _BOOLEAN_OPTIONS:
            result[key] = _boolean(value, key)
        elif key in _INTEGER_OPTIONS:
            result[key] = _integer(value, key, *_INTEGER_OPTIONS[key])
        elif key == "host":
            host = _text(value, "host", maximum=253).strip()
            if host and not _HOST_RE.fullmatch(host):
                raise ValidationError("host must be a host name or IP address")
            result[key] = host
        elif key == "zones":
            if not isinstance(value, list) or not 1 <= len(value) <= MAX_ZONES:
                raise ValidationError(f"zones must be a list of 1-{MAX_ZONES} time zones")
            for zone in value:
                if not isinstance(zone, str) or not valid_zone(zone):
                    raise ValidationError(f"unknown time zone: {zone!r}")
            result[key] = list(value)
        elif key == "argv":
            if not isinstance(value, list) or len(value) > 16:
                raise ValidationError("command can have at most 16 arguments")
            argv = []
            for arg in value:
                if not isinstance(arg, str) or not 1 <= len(arg) <= 512:
                    raise ValidationError("each command argument must be 1-512 characters")
                if has_forbidden_controls(arg):
                    raise ValidationError("command arguments cannot contain control characters")
                argv.append(arg)
            result[key] = argv
        elif key in _LIST_OPTIONS:
            pattern, what = _LIST_OPTIONS[key]
            if not isinstance(value, list) or len(value) > MAX_LIST_ITEMS:
                raise ValidationError(f"{key} must be a list of at most {MAX_LIST_ITEMS} items")
            for item in value:
                if not isinstance(item, str) or not re.fullmatch(pattern, item):
                    raise ValidationError(f"each of {key} must be {what}")
            result[key] = list(value)
        elif key in _TEXT_PATTERNS:
            pattern, what = _TEXT_PATTERNS[key]
            item = _text(value, key, maximum=MAX_PATTERN_TEXT)
            if item and not re.fullmatch(pattern, item):
                raise ValidationError(f"{key} must be {what}")
            result[key] = item
        elif key == "settings":
            result[key] = _plugin_settings(value)
        elif key == "unit":
            result[key] = _text(value, "unit", maximum=16)
        elif key == "path":
            path = _text(value, "disk path", maximum=512, allow_empty=False)
            if not path.startswith("/"):
                raise ValidationError("disk path must be absolute")
            result[key] = path
        elif key == "text":
            result[key] = _text(value, "note text", maximum=2000)
        elif key == "template":
            result[key] = _text(value, "template", maximum=4000)
        elif key == "location":
            result[key] = _text(value, "location", maximum=120)
        elif key in ("latitude", "longitude"):
            limit = 90.0 if key == "latitude" else 180.0
            result[key] = None if value is None else _number(value, key, -limit, limit)
        elif key in _OPTION_CHOICES:
            if value not in _OPTION_CHOICES[key]:
                choices = ", ".join(_OPTION_CHOICES[key])
                raise ValidationError(f"{key} must be one of: {choices}")
            result[key] = value
        else:  # Defensive: defaults and validators must stay in sync.
            raise ValidationError(f"unsupported option: {key}")
    if "latitude" in result and (result["latitude"] is None) != (result["longitude"] is None):
        raise ValidationError(f"{widget_type} latitude and longitude must be set together")
    if widget_type == "netperf" and result["target"] == "custom" and not result["host"]:
        raise ValidationError("choose a host for a custom network target")
    return result


@dataclass
class Widget:
    id: str
    type: str
    title: str
    monitor: int = 0
    anchor: str = "top-right"
    x: int = 32
    y: int = 32
    width: int = 250
    refresh: float = 2.0
    enabled: bool = True
    accent: str | None = None
    opacity: float | None = None
    stack: str | None = None
    stack_rotate: int = 0
    size: str | None = None
    font_family: str | None = None
    font_scale: float | None = None
    options: dict[str, Any] = field(default_factory=dict)

    @classmethod
    def create(cls, widget_type: str, **changes: Any) -> "Widget":
        if widget_type not in WIDGET_TYPES:
            raise ValidationError(f"unknown widget type: {widget_type!r}")
        info = WIDGET_TYPES[widget_type]
        widget = cls(
            id=uuid.uuid4().hex[:12],
            type=widget_type,
            title=info["name"],
            refresh=float(info["refresh"]),
            options=default_options(widget_type),
        )
        for key, value in changes.items():
            if not hasattr(widget, key):
                raise ValidationError(f"unknown widget field: {key}")
            setattr(widget, key, value)
        widget.validate()
        return widget

    @classmethod
    def from_dict(cls, raw: Any) -> "Widget":
        if not isinstance(raw, dict):
            raise SchemaError("widget must be an object")
        widget_id = raw.get("id")
        if not isinstance(widget_id, str) or not _ID_RE.fullmatch(widget_id):
            raise SchemaError("widget id must be 1-64 letters, digits, '_' or '-'")
        widget_type = raw.get("type")
        if widget_type not in WIDGET_TYPES:
            raise SchemaError(f"unknown widget type: {widget_type!r}")
        try:
            widget = cls(
                id=widget_id,
                type=widget_type,
                title=_text(
                    raw.get("title", WIDGET_TYPES[widget_type]["name"]),
                    "title",
                    maximum=80,
                    allow_empty=False,
                ),
                monitor=_integer(raw.get("monitor", 0), "monitor", 0, 15),
                anchor=raw.get("anchor", "top-right"),
                x=_integer(raw.get("x", 32), "x", 0, 8192),
                y=_integer(raw.get("y", 32), "y", 0, 8192),
                width=_integer(raw.get("width", 250), "width", 140, 640),
                refresh=_number(raw.get("refresh", 2.0), "refresh", 0.25, 86400.0),
                enabled=_boolean(raw.get("enabled", True), "enabled"),
                accent=_optional_accent(raw.get("accent")),
                opacity=_optional_opacity(raw.get("opacity")),
                stack=_optional_stack(raw.get("stack")),
                stack_rotate=_integer(raw.get("stack_rotate", 0), "stack_rotate", 0, 3600),
                size=_optional_size(raw.get("size")),
                font_family=_optional_font_family(raw.get("font_family")),
                font_scale=_optional_font_scale(raw.get("font_scale")),
                options=_validate_options(widget_type, raw.get("options", {})),
            )
            widget.validate()
            return widget
        except ValidationError as exc:
            raise SchemaError(str(exc)) from exc

    def validate(self) -> None:
        if not _ID_RE.fullmatch(self.id):
            raise ValidationError("invalid widget id")
        if self.type not in WIDGET_TYPES:
            raise ValidationError(f"unknown widget type: {self.type!r}")
        self.title = _text(self.title, "title", maximum=80, allow_empty=False)
        self.monitor = _integer(self.monitor, "monitor", 0, 15)
        if self.anchor not in ANCHORS:
            raise ValidationError(f"anchor must be one of: {', '.join(ANCHORS)}")
        self.x = _integer(self.x, "x", 0, 8192)
        self.y = _integer(self.y, "y", 0, 8192)
        self.width = _integer(self.width, "width", 140, 640)
        self.refresh = _number(self.refresh, "refresh", 0.25, 86400.0)
        self.enabled = _boolean(self.enabled, "enabled")
        self.accent = _optional_accent(self.accent)
        self.opacity = _optional_opacity(self.opacity)
        self.stack = _optional_stack(self.stack)
        self.stack_rotate = _integer(self.stack_rotate, "stack_rotate", 0, 3600)
        self.size = _optional_size(self.size)
        self.font_family = _optional_font_family(self.font_family)
        self.font_scale = _optional_font_scale(self.font_scale)
        self.options = _validate_options(self.type, self.options)

    def to_dict(self) -> dict[str, Any]:
        result = {
            "id": self.id,
            "type": self.type,
            "title": self.title,
            "monitor": self.monitor,
            "anchor": self.anchor,
            "x": self.x,
            "y": self.y,
            "width": self.width,
            "refresh": self.refresh,
            "enabled": self.enabled,
            "options": dict(self.options),
        }
        # Absent means "inherit the global appearance"; keep old configs clean.
        if self.accent is not None:
            result["accent"] = self.accent
        if self.opacity is not None:
            result["opacity"] = self.opacity
        if self.stack is not None:
            result["stack"] = self.stack
        if self.stack_rotate:
            result["stack_rotate"] = self.stack_rotate
        if self.size is not None:
            result["size"] = self.size
        if self.font_family is not None:
            result["font_family"] = self.font_family
        if self.font_scale is not None:
            result["font_scale"] = self.font_scale
        return result


@dataclass
class Appearance:
    theme: str = "auto"
    accent: str = "blue"
    scale: float = 1.0
    opacity: float = 0.90
    blur: bool = True
    power_saving: bool = True

    @classmethod
    def from_dict(cls, raw: Any) -> "Appearance":
        if not isinstance(raw, dict):
            raise SchemaError("appearance must be an object")
        try:
            appearance = cls(
                theme=raw.get("theme", "auto"),
                accent=raw.get("accent", "blue"),
                scale=_number(raw.get("scale", 1.0), "scale", 0.75, 2.0),
                opacity=_number(raw.get("opacity", 0.90), "opacity", 0.25, 1.0),
                blur=_boolean(raw.get("blur", True), "blur"),
                power_saving=_boolean(raw.get("power_saving", True), "power_saving"),
            )
            appearance.validate()
            return appearance
        except ValidationError as exc:
            raise SchemaError(str(exc)) from exc

    def validate(self) -> None:
        if self.theme not in THEMES:
            raise ValidationError(f"theme must be one of: {', '.join(THEMES)}")
        if self.accent not in ACCENTS:
            raise ValidationError(f"accent must be one of: {', '.join(ACCENTS)}")
        self.scale = _number(self.scale, "scale", 0.75, 2.0)
        self.opacity = _number(self.opacity, "opacity", 0.25, 1.0)
        self.blur = _boolean(self.blur, "blur")
        self.power_saving = _boolean(self.power_saving, "power_saving")

    def to_dict(self) -> dict[str, Any]:
        return {
            "theme": self.theme,
            "accent": self.accent,
            "scale": self.scale,
            "opacity": self.opacity,
            "blur": self.blur,
            "power_saving": self.power_saving,
        }


@dataclass
class Config:
    widgets: list[Widget] = field(default_factory=list)
    appearance: Appearance = field(default_factory=Appearance)

    @classmethod
    def from_dict(cls, raw: Any) -> "Config":
        if not isinstance(raw, dict):
            raise SchemaError("configuration root must be an object")
        version = raw.get("schema_version")
        if not isinstance(version, int) or isinstance(version, bool):
            raise SchemaError("schema_version must be an integer")
        if version > SCHEMA_VERSION:
            raise ConfigUnavailable(
                f"configuration schema {version} is newer than supported "
                f"schema {SCHEMA_VERSION}"
            )
        if version != SCHEMA_VERSION:
            raise SchemaError(f"unsupported schema_version: {version}")
        raw_widgets = raw.get("widgets", [])
        if not isinstance(raw_widgets, list):
            raise SchemaError("widgets must be a list")
        if len(raw_widgets) > MAX_WIDGETS:
            raise SchemaError(f"cannot configure more than {MAX_WIDGETS} widgets")
        widgets = [Widget.from_dict(item) for item in raw_widgets]
        identifiers = [widget.id for widget in widgets]
        if len(identifiers) != len(set(identifiers)):
            raise SchemaError("widget ids must be unique")
        return cls(
            widgets=widgets,
            appearance=Appearance.from_dict(raw.get("appearance", {})),
        )

    def to_dict(self) -> dict[str, Any]:
        return {
            "schema_version": SCHEMA_VERSION,
            "appearance": self.appearance.to_dict(),
            "widgets": [widget.to_dict() for widget in self.widgets],
        }

    def get(self, widget_id: str) -> Widget:
        for widget in self.widgets:
            if widget.id == widget_id:
                return widget
        raise ValidationError(f"widget not found: {widget_id}")

    def resolve(self, identifier: str) -> Widget:
        try:
            return self.get(identifier)
        except ValidationError:
            pass
        matches = [w for w in self.widgets if w.id.startswith(identifier)]
        if not matches:
            raise ValidationError(f"widget not found: {identifier}")
        if len(matches) > 1:
            raise ValidationError(f"widget id is ambiguous: {identifier}")
        return matches[0]

    def add(self, widget: Widget) -> Widget:
        if len(self.widgets) >= MAX_WIDGETS:
            raise ValidationError(f"cannot add more than {MAX_WIDGETS} widgets")
        if any(existing.id == widget.id for existing in self.widgets):
            raise ValidationError(f"duplicate widget id: {widget.id}")
        widget.validate()
        self.widgets.append(widget)
        return widget

    def remove(self, widget_id: str) -> Widget:
        widget = self.get(widget_id)
        self.widgets.remove(widget)
        return widget

    def move(self, widget_id: str, offset: int) -> None:
        widget = self.get(widget_id)
        old_index = self.widgets.index(widget)
        new_index = max(0, min(len(self.widgets) - 1, old_index + offset))
        self.widgets.pop(old_index)
        self.widgets.insert(new_index, widget)


def _preset(name: str) -> Config:
    config = Config()
    if name == "minimal":
        config.widgets = [Widget.create("clock", x=40, y=40)]
    elif name == "system":
        placements = [
            ("clock", "top-left", 36, 36),
            ("cpu", "top-right", 36, 36),
            ("memory", "top-right", 36, 190),
            ("disk", "top-right", 36, 350),
            ("network", "top-right", 36, 510),
            ("battery", "bottom-right", 36, 36),
            ("uptime", "bottom-left", 36, 36),
        ]
        config.widgets = [
            Widget.create(kind, anchor=anchor, x=x, y=y)
            for kind, anchor, x, y in placements
        ]
    elif name == "starter":
        config.widgets = [
            Widget.create("clock", anchor="top-right", x=36, y=36),
            Widget.create("cpu", anchor="top-right", x=36, y=190),
            Widget.create("memory", anchor="top-right", x=36, y=350),
        ]
    else:
        raise ValidationError(f"unknown preset: {name!r}")
    return config


PRESETS = ("starter", "minimal", "system")


def default_config() -> Config:
    return _preset("starter")


def preset_config(name: str) -> Config:
    return _preset(name)


def _fsync_directory(path: Path) -> None:
    flags = os.O_RDONLY | getattr(os, "O_DIRECTORY", 0)
    descriptor = os.open(path, flags)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


# -- Shared lock (the protocol of gnome-extension/lib/store.js) ------------
#
# Writers create <config>.lock with O_EXCL holding {pid, boot_id, start_time,
# tool}. A lock is stale on another boot id, a missing pid or a different
# start time (field 22 of /proc/<pid>/stat); an unreadable lock only after
# 30 s (a writer may be between create and write). tests/fixtures/
# lock_vectors.json holds vectors shared with the JavaScript tests.
UNREADABLE_LOCK_SECONDS = 30
Signature = tuple[int, int, int, int]  # (st_dev, st_ino, st_size, st_mtime_ns)


def _read_text(path: Path | str) -> str | None:
    try:
        with open(path, encoding="utf-8", errors="replace") as handle:
            return handle.read()
    except OSError:
        return None


def start_time(stat_text: str | None) -> str | None:
    """Field 22 of /proc/<pid>/stat, or None."""

    if not stat_text:
        return None
    fields = stat_text[stat_text.rfind(")") + 2:].split(" ")
    return fields[19] if len(fields) > 19 else None


def lock_is_stale(text: str, age_seconds: float, *, proc_root: Path | str = "/proc",
                  boot_id: str | None = None) -> bool:
    try:
        lock = json.loads(text)
    except ValueError:
        lock = None
    if (not isinstance(lock, dict) or not isinstance(lock.get("pid"), int)
            or isinstance(lock.get("pid"), bool) or not isinstance(lock.get("boot_id"), str)):
        return age_seconds > UNREADABLE_LOCK_SECONDS
    if boot_id is None:
        boot_id = (_read_text(Path(proc_root) / "sys/kernel/random/boot_id") or "").strip()
    if lock["boot_id"] != boot_id:
        return True
    current = start_time(_read_text(Path(proc_root) / str(lock["pid"]) / "stat"))
    return current is None or current != str(lock.get("start_time"))


def _lock_text(tool: str) -> str:
    pid = os.getpid()
    boot = (_read_text("/proc/sys/kernel/random/boot_id") or "").strip()
    return json.dumps({"pid": pid, "boot_id": boot,
                       "start_time": start_time(_read_text(f"/proc/{pid}/stat")), "tool": tool})


def _break_lock(lock: Path, examined: str) -> None:
    aside = lock.with_name(f"{lock.name}.stale.{uuid.uuid4()}")
    try:
        os.rename(lock, aside)
    except FileNotFoundError:
        return
    if _read_text(aside) == examined:
        aside.unlink(missing_ok=True)
        return
    # Another breaker already holds a new lock: put it back if nobody else
    # does. A third writer can slip in before the link; config_lock and save()
    # therefore check that the lock is still theirs.
    try:
        os.link(aside, lock)
    except FileExistsError:
        pass
    aside.unlink(missing_ok=True)


# Lock texts this process holds, by lock path: save() checks that the lock is
# still ours just before writing.
_HELD: dict[Path, str] = {}


def config_target(path: Path | str) -> Path:
    """The file a (possibly symlinked) config path really is. Writes replace
    it atomically and keep the link; every writer (also lib/store.js) locks
    next to it, so they share one lock file."""

    return Path(path).resolve()


def _lock_path(path: Path) -> Path:
    target = config_target(path)
    return target.with_name(f"{target.name}.lock")


def lock_held(path: Path | str) -> bool:
    lock = _lock_path(Path(path))
    text = _HELD.get(lock)
    return text is not None and _read_text(lock) == text


@contextlib.contextmanager
def config_lock(path: Path | str, *, timeout: float = 2.0, tool: str = "python") -> Iterator[None]:
    """Hold <path>.lock; raise ConfigBusy after `timeout` seconds of a live lock."""

    path = config_target(path)
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    lock = _lock_path(path)
    text = _lock_text(tool)
    deadline = time.monotonic() + timeout
    delay = 0.025
    while True:
        try:
            descriptor = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_CLOEXEC, 0o600)
        except PermissionError:
            raise ConfigUnavailable("the configuration folder is read-only") from None
        except FileExistsError:
            held = _read_text(lock)
            try:
                age = time.time() - lock.stat().st_mtime
            except FileNotFoundError:
                continue
            if held is not None and lock_is_stale(held, age):
                _break_lock(lock, held)
                continue
            if time.monotonic() >= deadline:
                raise ConfigBusy("configuration is busy") from None
            time.sleep(delay)
            delay = min(delay * 2, 0.2)
            continue
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            handle.write(text)
        # A racing breaker may have moved our new lock aside and lost it to a
        # third writer while putting it back: only a lock still ours counts.
        if _read_text(lock) == text:
            break
    _HELD[lock] = text
    try:
        yield
    finally:
        _HELD.pop(lock, None)
        if _read_text(lock) == text:
            lock.unlink(missing_ok=True)


def _signature(info: os.stat_result) -> Signature:
    return (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns)


def path_signature(path: Path) -> Signature | None:
    try:
        return _signature(path.stat())
    except FileNotFoundError:
        return None


def atomic_write(path: Path, payload: bytes, mode: int = 0o600) -> Signature:
    """Replace `path` atomically. Returns the new file's signature, taken by
    fstat before the rename (device, inode, size and mtime survive it), so a
    later writer's file is never mistaken for ours."""

    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    descriptor, temporary_name = tempfile.mkstemp(
        dir=path.parent, prefix=f".{path.name}.", suffix=".tmp"
    )
    temporary = Path(temporary_name)
    try:
        os.fchmod(descriptor, mode)
        with os.fdopen(descriptor, "wb") as handle:
            descriptor = -1
            handle.write(payload)
            handle.flush()
            os.fsync(handle.fileno())
            signature = _signature(os.fstat(handle.fileno()))
        os.replace(temporary, path)
        _fsync_directory(path.parent)
        return signature
    except BaseException:
        if descriptor >= 0:
            os.close(descriptor)
        try:
            temporary.unlink()
        except OSError:
            pass
        raise


def save_config(config: Config, path: Path | str | None = None) -> Signature:
    destination = Path(path) if path is not None else config_path()
    payload = (json.dumps(config.to_dict(), indent=2, ensure_ascii=False) + "\n").encode(
        "utf-8"
    )
    return atomic_write(destination, payload)


class ConfigStore:
    """Load/save wrapper that refuses to overwrite unreadable configuration."""

    def __init__(
        self,
        path: Path | str | None = None,
        *,
        use_starter: bool = True,
    ):
        self.path = Path(path) if path is not None else config_path()
        self.use_starter = use_starter
        self.config = default_config() if use_starter else Config()
        self.read_only = False
        self.load_error: ConfigError | None = None
        self.loaded_from_disk = False
        # What save() expects on disk: the file we loaded or wrote (None: no file).
        self.signature: Signature | None = None

    def load(self) -> "ConfigStore":
        self.config = default_config() if self.use_starter else Config()
        self.read_only = False
        self.load_error = None
        self.loaded_from_disk = False
        self.signature = None
        try:
            # O_NONBLOCK: a FIFO at the path must not hang the editor.
            descriptor = os.open(self.path, os.O_RDONLY | os.O_CLOEXEC | os.O_NONBLOCK)
        except FileNotFoundError:
            return self
        except OSError as exc:
            self.read_only = True
            self.load_error = ConfigUnavailable(
                f"cannot inspect {self.path}: {exc.strerror or exc}"
            )
            return self
        with os.fdopen(descriptor, "rb") as handle:
            return self._load_from(handle)

    def _load_from(self, handle) -> "ConfigStore":
        try:
            info = os.fstat(handle.fileno())
            self.signature = _signature(info)
        except OSError as exc:
            self.read_only = True
            self.load_error = ConfigUnavailable(
                f"cannot inspect {self.path}: {exc.strerror or exc}"
            )
            return self
        if not stat.S_ISREG(info.st_mode):
            self.read_only = True
            self.load_error = ConfigUnavailable(
                f"configuration path is not a regular file: {self.path}"
            )
            return self
        if info.st_size > MAX_CONFIG_BYTES:
            self.read_only = True
            self.load_error = ConfigUnavailable(
                f"configuration is too large ({info.st_size} bytes)"
            )
            return self
        try:
            raw = json.loads(handle.read().decode("utf-8"))
            self.config = Config.from_dict(raw)
            self.loaded_from_disk = True
        except ConfigUnavailable as exc:
            self.read_only = True
            self.load_error = exc
        except (OSError, UnicodeError, json.JSONDecodeError, SchemaError) as exc:
            self.read_only = True
            self.load_error = ConfigUnavailable(
                f"cannot load {self.path}: {exc}"
            )
        return self

    def save(self, *, locked: bool = False, tool: str = "python-editor") -> None:
        """Write the configuration under the shared lock (unless the caller
        holds it). Raises ConfigConflict, writing nothing, when the file is
        no longer the one this store loaded or last wrote."""

        self._write(self.config, locked=locked, tool=tool)

    def save_snapshot(self, config: Config, *, tool: str = "python-editor") -> None:
        """Write a previously captured configuration, with save()'s checks.

        The editor uses this from a worker thread so a slow lock or fsync
        never blocks GTK; the snapshot must not be mutated by the caller.
        """

        self._write(config, locked=False, tool=tool)

    def _write(self, config: Config, *, locked: bool, tool: str) -> None:
        if self.read_only:
            raise ConfigUnavailable(
                f"configuration is read-only: {self.load_error or 'load failed'}"
            )
        guard = contextlib.nullcontext() if locked else config_lock(self.path, tool=tool)
        with guard:
            if not lock_held(self.path):
                raise ConfigBusy("lost the configuration lock to another writer")
            if path_signature(self.path) != self.signature:
                raise ConfigConflict("the configuration changed on disk since it was loaded")
            try:
                self.signature = save_config(config, config_target(self.path))
            except OSError as exc:
                raise ConfigError(
                    f"cannot save {self.path}: {exc.strerror or exc}"
                ) from exc
        self.loaded_from_disk = True

    def replace_with_preset(self, name: str, *, locked: bool = False) -> None:
        replacement = preset_config(name)
        replacement.appearance = self.config.appearance
        self.config = replacement
        self.save(locked=locked)