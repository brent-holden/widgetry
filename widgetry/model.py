"""Versioned configuration model for Widgetry.

The GTK application and the GNOME Shell extension deliberately share this
small, human-readable JSON format.  The application is the normal writer;
the extension only reads it.  Writes are atomic so the shell never observes
half a configuration.
"""

from __future__ import annotations

import json
import os
import re
import stat
import tempfile
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

APP_ID = "io.github.brent_holden.Widgetry"
APP_NAME = "Widgetry"
EXTENSION_UUID = "widgetry@brent-holden.github.io"
SCHEMA_VERSION = 1
MAX_CONFIG_BYTES = 1024 * 1024
MAX_WIDGETS = 40

ANCHORS = ("top-left", "top-right", "bottom-left", "bottom-right")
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
}

OPTION_DEFAULTS: dict[str, dict[str, Any]] = {
    "clock": {"show_date": True, "show_seconds": False, "time_format": "auto"},
    "cpu": {"show_bar": True},
    "memory": {"show_bar": True},
    "disk": {"path": "/", "show_bar": True},
    "network": {"show_bar": False},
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
}

_OPTION_CHOICES = {
    "time_format": ("auto", "12-hour", "24-hour"),
    "align": ("left", "center", "right"),
    "category": ("mixed", "fedora", "linux"),
    "units": ("auto", "celsius", "fahrenheit"),
    "target": ("gateway", "internet", "custom"),
    "sort": ("cpu", "memory"),
}

_BOOLEAN_OPTIONS = (
    "show_date", "show_seconds", "show_bar", "show_os", "show_host", "show_forecast",
    "show_graph", "show_art", "show_month", "group", "show_moon", "include_system",
    "system", "flatpak",
)
_INTEGER_OPTIONS = {"count": (1, 10), "days": (1, 31), "max_events": (1, 8)}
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


def default_options(widget_type: str) -> dict[str, Any]:
    if widget_type not in WIDGET_TYPES:
        raise ValidationError(f"unknown widget type: {widget_type!r}")
    return dict(OPTION_DEFAULTS[widget_type])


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
        elif key == "path":
            path = _text(value, "disk path", maximum=512, allow_empty=False)
            if not path.startswith("/"):
                raise ValidationError("disk path must be absolute")
            result[key] = path
        elif key == "text":
            result[key] = _text(value, "note text", maximum=2000)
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
        self.options = _validate_options(self.type, self.options)

    def to_dict(self) -> dict[str, Any]:
        return {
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


@dataclass
class Appearance:
    theme: str = "auto"
    accent: str = "blue"
    scale: float = 1.0
    opacity: float = 0.90
    blur: bool = True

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

    def to_dict(self) -> dict[str, Any]:
        return {
            "theme": self.theme,
            "accent": self.accent,
            "scale": self.scale,
            "opacity": self.opacity,
            "blur": self.blur,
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


def atomic_write(path: Path, payload: bytes, mode: int = 0o600) -> None:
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
        os.replace(temporary, path)
        _fsync_directory(path.parent)
    except BaseException:
        if descriptor >= 0:
            os.close(descriptor)
        try:
            temporary.unlink()
        except OSError:
            pass
        raise


def save_config(config: Config, path: Path | str | None = None) -> None:
    destination = Path(path) if path is not None else config_path()
    payload = (json.dumps(config.to_dict(), indent=2, ensure_ascii=False) + "\n").encode(
        "utf-8"
    )
    atomic_write(destination, payload)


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

    def load(self) -> "ConfigStore":
        self.config = default_config() if self.use_starter else Config()
        self.read_only = False
        self.load_error = None
        self.loaded_from_disk = False
        try:
            info = self.path.stat()
        except FileNotFoundError:
            return self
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
            raw = json.loads(self.path.read_text(encoding="utf-8"))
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

    def save(self) -> None:
        if self.read_only:
            raise ConfigUnavailable(
                f"configuration is read-only: {self.load_error or 'load failed'}"
            )
        try:
            save_config(self.config, self.path)
        except OSError as exc:
            raise ConfigError(
                f"cannot save {self.path}: {exc.strerror or exc}"
            ) from exc
        self.loaded_from_disk = True

    def replace_with_preset(self, name: str) -> None:
        replacement = preset_config(name)
        replacement.appearance = self.config.appearance
        self.config = replacement
        self.save()