"""Background data providers for the editor's live preview.

Each provider returns the best data it has immediately and refreshes in a
worker thread, so the GTK window never waits on a subprocess or D-Bus call.
``gnome-extension/providers.js`` implements the same sources for the
desktop with asynchronous GNOME APIs.

Commands are always run with an argument vector (never a shell), with a
timeout and a bounded output size.
"""

from __future__ import annotations

import json
import os
import select
import shutil
import subprocess
import threading
import time
from collections import deque
from pathlib import Path
from typing import Any, Callable

from .stats import (
    default_gateway,
    latency_summary,
    parse_apt_updates,
    parse_dnf_updates,
    parse_flatpak_updates,
    parse_pacman_updates,
    parse_nvidia_smi,
    parse_ping,
)

INTERNET_TARGET = "1.1.1.1"
# dnf-makecache.timer keeps this cache current; an unprivileged dnf5 otherwise
# reads its own, often stale, per-user cache in ~/.cache/libdnf5.
DNF_SYSTEM_CACHE = Path("/var/cache/libdnf5")
LATENCY_WINDOW = 60
UPDATE_INTERVAL = 30 * 60
COMMAND_TIMEOUT = 20
MAX_OUTPUT = 1024 * 1024

Runner = Callable[[list[str], float], tuple[int, str]]


def _command_result(argv: list[str], timeout: float) -> dict[str, Any]:
    status, output = run_command(argv, timeout)
    return {
        "status": "ok" if status == 0 else "error",
        "output": output,
        "code": status,
    }


def run_command(argv: list[str], timeout: float = COMMAND_TIMEOUT) -> tuple[int, str]:
    """Run argv without a shell; return (exit status, stdout) or (-1, "").

    stdout is captured only up to ``MAX_OUTPUT`` bytes. A process that writes
    more is killed and reported as -1, matching the GJS runner; stderr is
    discarded so it cannot grow memory without bound.
    """

    if os.environ.get("WIDGETRY_NO_HOST_ACCESS") or shutil.which(argv[0]) is None:
        return -1, ""
    try:
        process = subprocess.Popen(
            argv,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            env={**os.environ, "LC_ALL": "C"},
            bufsize=0,
        )
    except (OSError, subprocess.SubprocessError):
        return -1, ""

    chunks = bytearray()
    status = -1
    deadline = time.monotonic() + timeout

    def kill() -> None:
        try:
            process.kill()
        except OSError:
            pass

    try:
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                kill()
                break
            readable, _, _ = select.select([process.stdout], [], [], min(remaining, 0.1))
            if not readable:
                continue
            try:
                chunk = os.read(process.stdout.fileno(), 65536)
            except OSError:
                chunk = b""
            if not chunk:
                # EOF: the child may have closed stdout but still be running
                # (a shell "exit" or a daemon), so wait only until the same
                # deadline rather than blocking forever.
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    kill()
                    break
                try:
                    status = process.wait(timeout=remaining)
                    if status < 0:  # killed by a signal, like JS's get_if_exited()
                        status = -1
                except subprocess.TimeoutExpired:
                    kill()
                    status = -1
                break
            room = MAX_OUTPUT - len(chunks)
            if len(chunk) > room:
                chunks.extend(chunk[:room])
                kill()
                break
            chunks.extend(chunk)
    finally:
        # Bounded even if the child is unkillable: never hang the worker.
        try:
            process.wait(timeout=1)
        except subprocess.TimeoutExpired:
            kill()
            try:
                process.wait(timeout=1)
            except subprocess.TimeoutExpired:
                pass
        if process.stdout is not None:
            process.stdout.close()
    return status, bytes(chunks).decode("utf-8", "replace")


class Background:
    """Run ``function`` on a worker thread at most every ``interval`` seconds."""

    def __init__(self, on_update: Callable[[], None], dispatch: Callable[..., Any] | None = None):
        self._on_update = on_update
        self._dispatch = dispatch or (lambda function, *args: function(*args))
        self._values: dict[str, Any] = {}
        self._started: dict[str, float] = {}
        self._running: set[str] = set()

    def get(self, key: str, interval: float, function: Callable[[], Any]) -> Any:
        now = time.monotonic()
        if key not in self._running and now - self._started.get(key, -1e9) >= interval:
            self._started[key] = now
            self._running.add(key)

            def worker() -> None:
                try:
                    value = function()
                except Exception:  # noqa: BLE001 - a broken source must not kill the editor
                    value = None
                self._dispatch(self._finish, key, value)

            threading.Thread(target=worker, name=f"widgetry-{key}", daemon=True).start()
        return self._values.get(key)

    def _finish(self, key: str, value: Any) -> bool:
        self._running.discard(key)
        self._values[key] = value
        self._on_update()
        return False


# -- Network performance -------------------------------------------------
def netperf_host(options: dict[str, Any], proc_root: str = "/proc") -> str | None:
    target = options.get("target", "gateway")
    if target == "internet":
        return INTERNET_TARGET
    if target == "custom":
        return options.get("host") or None
    return default_gateway(proc_root)


def ping_once(host: str, runner: Runner = run_command) -> float | None:
    # The model validates hosts; "--" also stops ping treating them as options.
    status, stdout = runner(["ping", "-c", "1", "-n", "-W", "2", "--", host], 4)
    return parse_ping(stdout) if status == 0 else None


class NetPerf:
    def __init__(self, background: Background, runner: Runner = run_command):
        self._background = background
        self._runner = runner
        self._windows: dict[str, deque] = {}

    def get(self, widget: Any) -> dict[str, Any] | None:
        host = netperf_host(widget.options)
        if host is None:
            return {"host": None, **latency_summary([])}
        window = self._windows.setdefault(host, deque(maxlen=LATENCY_WINDOW))

        def sample() -> bool:
            window.append(ping_once(host, self._runner))
            return True

        self._background.get(f"ping:{host}", max(1.0, widget.refresh), sample)
        return {"host": host, **latency_summary(list(window))}


# -- Updates -------------------------------------------------------------
def system_updates(runner: Runner = run_command) -> tuple[int | None, str | None]:
    """Pending system updates from whichever package manager is installed.

    Each check reads only what is already cached locally; none refreshes
    metadata. A missing tool (status -1) moves on to the next one.
    """

    argv = ["dnf5", "--cacheonly"]
    if DNF_SYSTEM_CACHE.is_dir():
        argv.append(f"--setopt=cachedir={DNF_SYSTEM_CACHE}")
    status, stdout = runner([*argv, "check-update", "--json"], COMMAND_TIMEOUT)
    if status != -1:
        # 100 means "updates available" in dnf's plain mode.
        return (parse_dnf_updates(stdout) if status in (0, 100) else None), "dnf"
    status, stdout = runner(["apt", "list", "--upgradable"], COMMAND_TIMEOUT)
    if status != -1:
        return (parse_apt_updates(stdout) if status == 0 else None), "apt"
    status, stdout = runner(["pacman", "-Qu"], COMMAND_TIMEOUT)
    if status != -1:
        # pacman exits 1 with no output when nothing is out of date.
        if status == 0 or (status == 1 and not stdout.strip()):
            return parse_pacman_updates(stdout), "pacman"
        return None, "pacman"
    return None, None


def check_updates(runner: Runner = run_command, *, system: bool = True,
                  flatpak: bool = True) -> dict[str, Any]:
    """Cache-only update counts; never refreshes metadata or downloads."""

    result: dict[str, Any] = {"system": None, "flatpak": None, "checked_at": time.time()}
    if system:
        result["system"], result["system_tool"] = system_updates(runner)
    if flatpak:
        total, any_ok = 0, False
        for installation in ("system", "user"):
            status, stdout = runner(
                ["flatpak", f"--{installation}", "remotes", "--columns=name"], COMMAND_TIMEOUT
            )
            if status != 0:
                continue
            for remote in [line.strip() for line in stdout.splitlines() if line.strip()]:
                # One remote without a cached summary must not hide the others.
                status, listing = runner(
                    ["flatpak", f"--{installation}", "remote-ls", "--updates", "--cached",
                     "--app", "--columns=application", "--", remote],
                    COMMAND_TIMEOUT,
                )
                if status == 0:
                    any_ok = True
                    total += parse_flatpak_updates(listing)
        result["flatpak"] = total if any_ok else None
    return result


# -- D-Bus helpers -------------------------------------------------------
def _dbus(bus_type, name: str, path: str, interface: str, method: str, args=None,
          reply: str | None = None, timeout_ms: int = 1500):
    import gi

    gi.require_version("Gio", "2.0")
    from gi.repository import Gio, GLib

    if os.environ.get("WIDGETRY_NO_HOST_ACCESS"):
        raise RuntimeError("host access is disabled (tests)")
    connection = Gio.bus_get_sync(bus_type, None)
    result = connection.call_sync(
        name, path, interface, method, args,
        GLib.VariantType.new(reply) if reply else None,
        Gio.DBusCallFlags.NO_AUTO_START, timeout_ms, None,
    )
    return result.unpack()


def _session():
    from gi.repository import Gio

    return Gio.BusType.SESSION


def _system():
    from gi.repository import Gio

    return Gio.BusType.SYSTEM


# -- Now playing ---------------------------------------------------------
MPRIS_PREFIX = "org.mpris.MediaPlayer2."
STATUS_RANK = {"Playing": 0, "Paused": 1, "Stopped": 2}


def normalize_player(name: str, props: dict[str, Any]) -> dict[str, Any]:
    metadata = props.get("Metadata") or {}
    artists = metadata.get("xesam:artist") or []
    if isinstance(artists, str):
        artists = [artists]
    art = metadata.get("mpris:artUrl") or ""
    art_path = None
    if isinstance(art, str) and art.startswith("file://"):
        from urllib.parse import unquote, urlparse

        art_path = unquote(urlparse(art).path)  # remote art is never downloaded
    length = metadata.get("mpris:length") or 0
    return {
        "bus_name": name,
        "player": props.get("Identity") or name[len(MPRIS_PREFIX):].split(".")[0].title(),
        "status": props.get("PlaybackStatus") or "Stopped",
        "title": metadata.get("xesam:title") or "",
        "artist": ", ".join(str(artist) for artist in artists),
        "album": metadata.get("xesam:album") or "",
        "length": max(0, int(length)) / 1e6,
        "position": max(0, int(props.get("Position") or 0)) / 1e6,
        "art_path": art_path,
    }


def pick_player(players: list[dict[str, Any]]) -> dict[str, Any] | None:
    """Prefer playing, then paused players with a title."""

    candidates = [player for player in players if player["title"]]
    if not candidates:
        return None
    return min(candidates, key=lambda player: STATUS_RANK.get(player["status"], 3))


def read_now_playing() -> dict[str, Any] | None:
    (names,) = _dbus(_session(), "org.freedesktop.DBus", "/org/freedesktop/DBus",
                     "org.freedesktop.DBus", "ListNames", reply="(as)")
    players = []
    for name in names:
        if not name.startswith(MPRIS_PREFIX):
            continue
        try:
            (props,) = _dbus(_session(), name, "/org/mpris/MediaPlayer2",
                             "org.freedesktop.DBus.Properties", "GetAll",
                             _variant("(s)", ("org.mpris.MediaPlayer2.Player",)), "(a{sv})")
            try:
                (identity,) = _dbus(_session(), name, "/org/mpris/MediaPlayer2",
                                    "org.freedesktop.DBus.Properties", "Get",
                                    _variant("(ss)", ("org.mpris.MediaPlayer2", "Identity")),
                                    "(v)")
                props["Identity"] = identity
            except Exception:  # noqa: BLE001
                pass
        except Exception:  # noqa: BLE001 - a player can vanish mid-call
            continue
        players.append(normalize_player(name, props))
    return pick_player(players)


def _variant(signature: str, value: Any):
    from gi.repository import GLib

    return GLib.Variant(signature, value)


# -- Device batteries ----------------------------------------------------
UPOWER_KINDS = {
    2: "Battery", 3: "UPS", 5: "Mouse", 6: "Keyboard", 7: "PDA", 8: "Phone",
    9: "Media player", 10: "Tablet", 11: "Computer", 12: "Controller", 13: "Pen",
    14: "Touchpad", 15: "Modem", 16: "Network", 17: "Headset", 18: "Speakers",
    19: "Headphones", 20: "Video", 21: "Audio device", 22: "Remote", 23: "Printer",
    24: "Scanner", 25: "Camera", 26: "Wearable", 27: "Toy", 28: "Bluetooth device",
}


def normalize_device(props: dict[str, Any], include_system: bool = False) -> dict[str, Any] | None:
    kind = int(props.get("Type", 0))
    if kind in (0, 1) or not props.get("IsPresent", True):
        return None  # unknown and line-power entries
    if props.get("PowerSupply", False) and not include_system:
        return None  # the laptop's own battery is the Battery widget's job
    model = (props.get("Model") or "").strip()
    return {
        "name": model or UPOWER_KINDS.get(kind, "Device"),
        "kind": UPOWER_KINDS.get(kind, "Device"),
        "percent": max(0.0, min(100.0, float(props.get("Percentage", 0.0)))),
        "charging": int(props.get("State", 0)) in (1, 5),
        "full": int(props.get("State", 0)) == 4,
    }


def read_devices(include_system: bool = False) -> list[dict[str, Any]]:
    (paths,) = _dbus(_system(), "org.freedesktop.UPower", "/org/freedesktop/UPower",
                     "org.freedesktop.UPower", "EnumerateDevices", reply="(ao)")
    devices = []
    for path in paths:
        try:
            (props,) = _dbus(_system(), "org.freedesktop.UPower", path,
                             "org.freedesktop.DBus.Properties", "GetAll",
                             _variant("(s)", ("org.freedesktop.UPower.Device",)), "(a{sv})")
        except Exception:  # noqa: BLE001
            continue
        device = normalize_device(props, include_system)
        if device:
            devices.append(device)
    return sorted(devices, key=lambda device: device["percent"])


# -- Calendar ------------------------------------------------------------
def calendar_cache_paths() -> list[Path]:
    """Where the extension publishes its calendar copy, newest location first.

    The extension now writes $XDG_RUNTIME_DIR/widgetry/calendar.json. The
    location used by released versions up to 0.3.1, in the cache directory,
    is still read for one release, while an older extension is running.
    """

    paths = []
    runtime = os.environ.get("XDG_RUNTIME_DIR")
    if runtime:
        paths.append(Path(runtime) / "widgetry" / "calendar.json")
    base = os.environ.get("WIDGETRY_CACHE_DIR")
    root = Path(base) if base else Path(os.environ.get("XDG_CACHE_HOME") or Path.home() / ".cache") / "widgetry"
    paths.append(root / "calendar.json")
    return paths


def _read_calendar_file(path: Path) -> Any:
    if path.stat().st_size > MAX_OUTPUT:
        raise ValueError("calendar copy is too large")
    return json.loads(path.read_text(encoding="utf-8"))


def read_calendar_cache() -> dict[str, Any] | None:
    """Events published by the extension (the editor cannot see Shell's list)."""

    data = None
    for path in calendar_cache_paths():
        try:
            data = _read_calendar_file(path)
        except FileNotFoundError:
            continue
        except (OSError, ValueError):
            return None
        break
    if data is None:
        return None
    events = data.get("events") if isinstance(data, dict) else None
    if not isinstance(events, list):
        return None
    clean = []
    for event in events[:200]:
        try:
            clean.append({"summary": str(event["summary"])[:200],
                          "start": float(event["start"]), "end": float(event["end"])})
        except (KeyError, TypeError, ValueError):
            continue
    return {"events": clean, "has_calendars": bool(data.get("has_calendars", True))}


# -- GPU (NVIDIA needs nvidia-smi) ---------------------------------------
NVIDIA_ARGV = [
    "nvidia-smi",
    "--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu",
    "--format=csv,noheader,nounits",
]


def read_nvidia(runner: Runner = run_command) -> dict[str, Any] | None:
    status, stdout = runner(NVIDIA_ARGV, 5)
    return parse_nvidia_smi(stdout) if status == 0 else None


class Providers:
    """Everything the editor preview needs beyond /proc snapshots."""

    def __init__(self, on_update: Callable[[], None], dispatch: Callable[..., Any] | None = None):
        from .online import Online

        self.background = Background(on_update, dispatch)
        self.netperf = NetPerf(self.background)
        self.online = Online(self.background, command=self.run)

    def run(self, argv: list[str], timeout: float = COMMAND_TIMEOUT) -> tuple[int, str]:
        """The bounded, shell-free runner shared with Command widgets."""

        return run_command(argv, timeout)

    def command(self, widget: Any) -> dict[str, Any] | None:
        from . import approvals

        options = widget.options
        argv = list(options.get("argv") or [])
        if not argv or not approvals.is_approved(widget.id, argv):
            return {"status": "unapproved", "output": ""}
        key = f"command:{widget.id}:{hash(tuple(argv))}"
        return self.background.get(
            key,
            max(1.0, widget.refresh),
            lambda: _command_result(argv, float(options.get("timeout", 10))),
        )

    def updates(self, widget: Any) -> dict[str, Any] | None:
        options = widget.options
        interval = max(UPDATE_INTERVAL, widget.refresh)
        return self.background.get(
            f"updates:{options['system']}:{options['flatpak']}", interval,
            lambda: check_updates(system=options["system"], flatpak=options["flatpak"]),
        )

    def now_playing(self, widget: Any) -> dict[str, Any] | None:
        return self.background.get("mpris", max(1.0, widget.refresh), read_now_playing)

    def devices(self, widget: Any) -> list[dict[str, Any]] | None:
        include = widget.options["include_system"]
        return self.background.get(f"devices:{include}", max(10.0, widget.refresh),
                                   lambda: read_devices(include))

    def calendar(self, widget: Any) -> dict[str, Any] | None:
        return self.background.get("calendar", 30.0, read_calendar_cache)

    def nvidia(self) -> dict[str, Any] | None:
        if shutil.which("nvidia-smi") is None:
            return None
        return self.background.get("nvidia", 5.0, read_nvidia)