"""The widget gallery: categories, search and suggestions.

Mirrors gnome-extension/lib/gallery.js; tests/test_gallery.py requires the
two to agree. ``suggest`` is pure: the editor gathers the signals (installed
apps, a battery, Syncthing…) with ``gather_signals`` and passes them in.
"""

from __future__ import annotations

import os
import re
import shutil
from pathlib import Path
from typing import Any, Iterable

from .model import WIDGET_TYPES

CATEGORIES: list[tuple[str, str, list[str]]] = [
    ("time", "Time & Planning",
     ["clock", "world_clock", "calendar", "next_meeting", "tasks", "pomodoro"]),
    ("system", "System",
     ["cpu", "cores", "memory", "disk", "disk_io", "network", "netperf", "battery", "devices",
      "temperature", "gpu", "processes", "uptime", "system", "updates", "backup"]),
    ("outdoors", "Weather & Sky",
     ["weather", "wind", "air_quality", "radar", "sky", "stargazing", "iss"]),
    ("online", "News & Accounts",
     ["rss", "stocks", "sports", "transit", "github", "email", "packages"]),
    ("home", "Home & Servers",
     ["server_status", "home_assistant", "pihole", "syncthing"]),
    ("desk", "On Your Desk",
     ["note", "fact", "now_playing", "photo", "clipboard", "template", "command", "plugin"]),
]

# Extra words people search for.
KEYWORDS: dict[str, str] = {
    "clock": "time date",
    "world_clock": "timezone time zone cities",
    "calendar": "events agenda month",
    "next_meeting": "event countdown agenda",
    "tasks": "todo to-do list",
    "pomodoro": "timer focus break productivity",
    "cpu": "processor load",
    "memory": "ram swap",
    "cores": "threads per-core processor",
    "disk_io": "read write ssd throughput",
    "processes": "apps top task manager",
    "uptime": "boot running session",
    "system": "kernel hostname release os",
    "disk": "storage space drive",
    "network": "bandwidth download upload internet",
    "netperf": "ping latency internet wifi",
    "battery": "power charge laptop",
    "devices": "mouse keyboard headphones bluetooth",
    "temperature": "heat sensors thermal",
    "gpu": "graphics nvidia amd video",
    "updates": "dnf apt pacman flatpak software",
    "backup": "deja dup restore",
    "weather": "forecast rain temperature",
    "wind": "gusts breeze forecast",
    "air_quality": "aqi pollution pollen",
    "radar": "rain snow storm precipitation map",
    "sky": "sunrise sunset moon",
    "stargazing": "astronomy telescope night",
    "iss": "space station aurora northern lights",
    "rss": "news headlines atom feed",
    "stocks": "ticker shares market finance",
    "sports": "nfl nba mlb nhl soccer football scores",
    "transit": "bus train subway departures",
    "github": "pull requests issues notifications code",
    "email": "imap mail inbox unread",
    "packages": "parcel shipping delivery tracking",
    "server_status": "uptime monitor website http",
    "home_assistant": "smart home sensors lights",
    "pihole": "ads dns blocker",
    "syncthing": "sync files devices",
    "note": "sticky memo text",
    "fact": "trivia tip",
    "now_playing": "music media spotify mpris song",
    "photo": "pictures slideshow images",
    "clipboard": "copy paste",
    "template": "conky text",
    "command": "script shell output",
    "plugin": "community plugin custom json extension addon",
}

MAX_SUGGESTIONS = 4


def category_of(widget_type: str) -> str:
    for category, _label, types in CATEGORIES:
        if widget_type in types:
            return category
    return "desk"


def _words(text: str) -> list[str]:
    return [word for word in re.split(r"[^0-9a-z]+", text.lower()) if word]


def matches(widget_type: str, query: str) -> bool:
    """Every word of the query starts a word of the type's name, description,
    category or keywords."""
    words = _words(query)
    if not words:
        return True
    info = WIDGET_TYPES[widget_type]
    label = next(label for category, label, _types in CATEGORIES if category == category_of(widget_type))
    haystack = _words(" ".join((info["name"], info["description"], label,
                                KEYWORDS.get(widget_type, ""), widget_type)))
    return all(any(word.startswith(needle) for word in haystack) for needle in words)


def search(query: str) -> list[str]:
    """Matching types, in gallery order."""
    return [t for _c, _l, types in CATEGORIES for t in types if matches(t, query)]


# Each rule: (type, signal, reason). Rules are tried in order.
RULES: list[tuple[str, str, str]] = [
    ("calendar", "calendar_app", "You have a calendar app"),
    ("next_meeting", "calendar_app", "You have a calendar app"),
    ("battery", "battery", "This computer has a battery"),
    ("now_playing", "media_app", "You have a music or video app"),
    ("syncthing", "syncthing", "Syncthing runs on this computer"),
    ("backup", "deja_dup", "Déjà Dup backs up this computer"),
    ("gpu", "nvidia", "An NVIDIA graphics card is installed"),
    ("devices", "bluetooth", "You use Bluetooth devices"),
    ("tasks", "todo_txt", "You keep a todo.txt file"),
    ("photo", "pictures", "Your Pictures folder has photos"),
    ("weather", "always", "Popular"),
    ("clock", "always", "Popular"),
    ("cpu", "always", "Popular"),
]


def suggest(signals: Iterable[str], existing: Iterable[str]) -> list[tuple[str, str]]:
    """Up to MAX_SUGGESTIONS (type, reason) pairs not already on the desktop."""
    have = set(signals) | {"always"}
    taken = set(existing)
    result: list[tuple[str, str]] = []
    for widget_type, signal, reason in RULES:
        if signal in have and widget_type not in taken:
            result.append((widget_type, reason))
            taken.add(widget_type)
        if len(result) >= MAX_SUGGESTIONS:
            break
    return result


CALENDAR_APPS = ("org.gnome.Calendar", "org.gnome.Evolution", "org.kde.merkuro.calendar",
                 "org.mozilla.Thunderbird", "thunderbird")
MEDIA_APPS = ("com.spotify.Client", "spotify", "org.gnome.Rhythmbox3", "rhythmbox", "org.gnome.Music",
              "io.bassi.Amberol", "org.videolan.VLC", "vlc", "org.gnome.Totem", "org.gnome.Showtime",
              "io.github.celluloid_player.Celluloid", "org.strawberrymusicplayer.strawberry",
              "org.gnome.Lollypop", "de.haeckerfelix.Shortwave", "com.github.neithern.g4music")
PHOTO_SUFFIXES = (".jpg", ".jpeg", ".png", ".webp", ".gif", ".heic", ".avif")


def signals_from(app_ids: Iterable[str], *, battery: bool = False, nvidia: bool = False,
                 bluetooth: bool = False, syncthing: bool = False, todo_txt: bool = False,
                 pictures: bool = False) -> set[str]:
    """Signals from installed apps (desktop ids without ".desktop") and facts."""
    apps = {app.removesuffix(".desktop") for app in app_ids}
    found = set()
    if apps & set(CALENDAR_APPS):
        found.add("calendar_app")
    if apps & set(MEDIA_APPS):
        found.add("media_app")
    if "org.gnome.DejaDup" in apps or "deja-dup" in apps:
        found.add("deja_dup")
    if "syncthing-start" in apps or "syncthing-ui" in apps or syncthing:
        found.add("syncthing")
    for name, present in (("battery", battery), ("nvidia", nvidia), ("bluetooth", bluetooth),
                          ("todo_txt", todo_txt), ("pictures", pictures)):
        if present:
            found.add(name)
    return found


def _has_battery() -> bool:
    try:
        for supply in Path("/sys/class/power_supply").iterdir():
            if (supply / "type").read_text().strip() != "Battery":
                continue
            scope = supply / "scope"  # "Device": a mouse or headset, not this computer
            if not scope.exists() or scope.read_text().strip() != "Device":
                return True
    except OSError:
        pass
    return False


def _has_photos(folder: Path) -> bool:
    try:
        return any(entry.suffix.lower() in PHOTO_SUFFIXES
                   for _index, entry in zip(range(200), folder.iterdir()))
    except OSError:
        return False


def gather_signals(app_ids: Iterable[str]) -> set[str]:
    """Looks at this computer; reads only local facts, never the network."""
    home = Path.home()
    config = Path(os.environ.get("XDG_CONFIG_HOME") or home / ".config")
    state = Path(os.environ.get("XDG_STATE_HOME") or home / ".local" / "state")
    pictures = home / "Pictures"
    try:
        from gi.repository import GLib

        special = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES)
        if special:
            pictures = Path(special)
    except (ImportError, ValueError):
        pass
    return signals_from(
        app_ids,
        battery=_has_battery(),
        nvidia=shutil.which("nvidia-smi") is not None,
        bluetooth=Path("/sys/class/bluetooth").is_dir() and any(Path("/sys/class/bluetooth").iterdir()),
        syncthing=(state / "syncthing" / "config.xml").exists() or (config / "syncthing" / "config.xml").exists(),
        todo_txt=(home / "todo.txt").is_file() or (home / "Documents" / "todo.txt").is_file(),
        pictures=_has_photos(pictures),
    )


def gallery_order() -> list[str]:
    return [t for _c, _l, types in CATEGORIES for t in types]


def describe(widget_type: str) -> dict[str, Any]:
    info = WIDGET_TYPES[widget_type]
    return {"type": widget_type, "name": info["name"], "description": info["description"],
            "icon": info["icon"], "category": category_of(widget_type)}
