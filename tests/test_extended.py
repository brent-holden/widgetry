"""Tests for the extended widgets: data readers, providers, astronomy, cards."""

from __future__ import annotations

import json
import shutil
import subprocess
from datetime import date, datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import cairo
import pytest

from widgetry import providers as pv
from widgetry.astro import moon_phase, sun_times
from widgetry.model import ValidationError, Widget, resolve_zone
from widgetry.render import History, draw_card, measure, palette, view_model
from widgetry.stats import (
    default_gateway,
    latency_summary,
    parse_dnf_updates,
    parse_flatpak_updates,
    parse_nvidia_smi,
    parse_ping,
    read_core_times,
    read_diskstats,
    read_gpu,
    read_processes,
    top_processes,
)

PROJECT = Path(__file__).resolve().parents[1]
NOW = datetime(2026, 12, 23, 14, 41)


def write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


# -- Readers -------------------------------------------------------------
def test_core_times(tmp_path):
    write(tmp_path / "stat", "cpu  9 9 9 9\ncpu0 10 0 10 80 0\ncpu1 50 0 30 20 0\nintr 1\n")
    cores = read_core_times(tmp_path)
    assert [(core.total, core.idle) for core in cores] == [(100, 80), (100, 20)]


def test_diskstats_counts_only_physical_disks(tmp_path):
    proc, sys_root = tmp_path / "proc", tmp_path / "sys"
    lines = [
        "259 0 nvme0n1 100 0 2000 0 50 0 4000 0 0 1500 0",
        "259 1 nvme0n1p1 100 0 2000 0 50 0 4000 0 0 1500 0",   # partition
        "253 0 dm-0 100 0 9999 0 50 0 9999 0 0 1500 0",       # LUKS/LVM
        "7 0 loop0 1 0 9999 0 0 0 0 0 0 0 0",
        "252 0 zram0 1 0 9999 0 1 0 9999 0 0 0 0",
    ]
    write(proc / "diskstats", "\n".join(lines) + "\n")
    (sys_root / "block" / "nvme0n1" / "device").mkdir(parents=True)
    (sys_root / "block" / "nvme0n1p1").mkdir(parents=True)  # no device link
    counters = read_diskstats(proc, sys_root)
    assert (counters.read_bytes, counters.write_bytes, counters.disks) == (2000 * 512, 4000 * 512, 1)


def test_processes_and_grouping(tmp_path):
    def process(pid, name, utime, stime, rss_pages, cmdline=""):
        write(tmp_path / str(pid) / "stat",
              f"{pid} ({name}) S 1 1 1 0 -1 0 0 0 0 0 {utime} {stime} 0 0 20 0 1 0 1 1 1\n")
        write(tmp_path / str(pid) / "statm", f"100 {rss_pages} 0 0 0 0 0\n")
        write(tmp_path / str(pid) / "cmdline", cmdline)

    process(10, "firefox", 100, 0, 1000)
    process(11, "firefox", 50, 0, 500)
    process(12, "kworker/0:1", 999, 0, 0)  # kernel thread: no RSS
    process(13, "xdg-desktop-por", 10, 0, 10, "/usr/libexec/xdg-desktop-portal\0--verbose")
    before = read_processes(tmp_path)
    assert 12 not in before and before[13][0] == "xdg-desktop-portal"
    process(10, "firefox", 140, 0, 1000)
    process(11, "firefox", 60, 0, 500)
    after = read_processes(tmp_path)
    rows = top_processes(before, after, total_jiffies=200, count=2)
    assert rows[0]["name"] == "firefox" and rows[0]["count"] == 2
    assert rows[0]["cpu"] == 25.0  # (40 + 10) / 200 of the whole machine
    by_memory = top_processes(before, after, 200, sort="memory", group=False, count=1)
    assert by_memory[0]["memory"] == 1000 * 4096 or by_memory[0]["memory"] > 0


def test_gpu_amd_and_intel_sysfs(tmp_path):
    amd = tmp_path / "amd" / "class" / "drm" / "card0"
    write(amd / "device" / "vendor", "0x1002\n")
    write(amd / "device" / "gpu_busy_percent", "42\n")
    write(amd / "device" / "mem_info_vram_used", "2147483648\n")
    write(amd / "device" / "mem_info_vram_total", "8589934592\n")
    write(amd / "device" / "hwmon" / "hwmon3" / "temp1_input", "61000\n")
    gpu = read_gpu(tmp_path / "amd")
    assert (gpu["vendor"], gpu["busy"], gpu["temp"]) == ("AMD", 0.42, 61.0)

    intel = tmp_path / "intel" / "class" / "drm" / "card1"
    write(intel / "device" / "vendor", "0x8086\n")
    write(intel / "gt_act_freq_mhz", "800\n")
    write(intel / "gt_max_freq_mhz", "2300\n")
    gpu = read_gpu(tmp_path / "intel")
    assert (gpu["vendor"], gpu["busy"], gpu["freq_mhz"], gpu["max_mhz"]) == ("Intel", None, 800, 2300)
    assert read_gpu(tmp_path / "none") is None


def test_gpu_suspended_amdgpu_is_not_woken(tmp_path):
    card = tmp_path / "class" / "drm" / "card0"
    write(card / "device" / "vendor", "0x1002\n")
    write(card / "device" / "power" / "runtime_status", "suspended\n")
    write(card / "device" / "gpu_busy_percent", "42\n")
    (tmp_path / "drivers" / "amdgpu").mkdir(parents=True)
    (card / "device" / "driver").symlink_to(tmp_path / "drivers" / "amdgpu")
    gpu = read_gpu(tmp_path)
    assert gpu["asleep"] is True and gpu["busy"] is None
    widget = Widget.create("gpu")
    assert view_model(widget, SNAPSHOT, History(), NOW, data=gpu)["value"] == "Asleep"
    write(card / "device" / "power" / "runtime_status", "active\n")
    assert read_gpu(tmp_path)["busy"] == 0.42


def test_nvidia_smi_parsing():
    gpu = parse_nvidia_smi("NVIDIA GeForce RTX 4070, 37, 2048, 12282, 55\n")
    assert gpu["busy"] == 0.37 and gpu["temp"] == 55.0 and gpu["vram_total"] == 12282 * 1024 * 1024
    assert parse_nvidia_smi("") is None and parse_nvidia_smi("x, y") is None


def test_default_gateway_picks_lowest_metric(tmp_path):
    write(tmp_path / "net" / "route",
          "Iface Destination Gateway Flags RefCnt Use Metric Mask MTU Window IRTT\n"
          "wlan0 00000000 0100A8C0 0003 0 0 600 00000000 0 0 0\n"
          "eth0 00000000 FE01A8C0 0003 0 0 100 00000000 0 0 0\n"
          "tun0 00000000 00000000 0001 0 0 50 00000000 0 0 0\n")
    assert default_gateway(tmp_path) == "192.168.1.254"
    assert default_gateway(tmp_path / "missing") is None


def test_ping_parsing():
    assert parse_ping("64 bytes from 192.168.0.1: icmp_seq=1 ttl=64 time=1.67 ms") == 1.67
    assert parse_ping("1 packets transmitted, 0 received, 100% packet loss") is None


@pytest.mark.parametrize("samples, quality", [
    ([], "Measuring"),
    ([None, None], "Offline"),
    ([8.0, 9.0, 8.5], "Excellent"),
    ([30.0, 31.0, 30.5], "Good"),
    ([10.0, 11.0, None, 10.5] + [10.0] * 30, "Fair"),
    ([200.0, 210.0], "Poor"),
    ([10.0, None, None, 10.0], "Poor"),
])
def test_latency_quality(samples, quality):
    assert latency_summary(samples)["quality"] == quality


def test_latency_statistics():
    summary = latency_summary([10.0, 14.0, None, 12.0])
    assert summary["last"] == 12.0 and summary["average"] == 12.0
    assert summary["jitter"] == 3.0 and summary["loss"] == 0.25


def test_update_parsers():
    assert parse_dnf_updates(json.dumps({"upgrades": [{"name": "a"}, {"name": "a"}, {"name": "b"}]})) == 2
    assert parse_dnf_updates("{}") == 0
    assert parse_dnf_updates("not json") is None
    assert parse_flatpak_updates("org.a\norg.b\n\norg.a\n") == 2


# -- Providers -----------------------------------------------------------
class FakeRunner:
    def __init__(self, responses):
        self.responses, self.calls = responses, []

    def __call__(self, argv, timeout):
        self.calls.append(argv)
        for prefix, response in self.responses:
            if argv[:len(prefix)] == prefix:
                return response
        return (-1, "")


def test_check_updates_survives_a_broken_flatpak_remote():
    runner = FakeRunner([
        (["dnf5"], (100, json.dumps({"upgrades": [{"name": "kernel"}, {"name": "firefox"}]}))),
        (["flatpak", "--system", "remotes"], (0, "flathub\ndebug-origin\n")),
        (["flatpak", "--user", "remotes"], (0, "")),
        (["flatpak", "--system", "remote-ls", "--updates", "--cached", "--app",
          "--columns=application", "--", "flathub"], (0, "org.gnome.Maps\norg.mozilla.firefox\n")),
        (["flatpak", "--system", "remote-ls"], (1, "")),  # debug-origin: no cached summary
    ])
    result = pv.check_updates(runner)
    assert (result["system"], result["flatpak"]) == (2, 2)
    assert all("--cacheonly" in call or "--cached" in call or "remotes" in call for call in runner.calls)
    assert not any("refresh" in " ".join(call) or "install" in call for call in runner.calls)


def test_check_updates_prefers_the_system_dnf_cache(tmp_path, monkeypatch):
    monkeypatch.setattr(pv, "DNF_SYSTEM_CACHE", tmp_path)
    runner = FakeRunner([(["dnf5"], (0, "{}"))])
    pv.check_updates(runner, flatpak=False)
    assert runner.calls[0] == ["dnf5", "--cacheonly", f"--setopt=cachedir={tmp_path}",
                               "check-update", "--json"]
    monkeypatch.setattr(pv, "DNF_SYSTEM_CACHE", tmp_path / "missing")
    runner = FakeRunner([(["dnf5"], (0, "{}"))])
    pv.check_updates(runner, flatpak=False)
    assert runner.calls[0] == ["dnf5", "--cacheonly", "check-update", "--json"]


def test_idle_intel_gpu_falls_back_to_current_frequency(tmp_path):
    card = tmp_path / "class" / "drm" / "card1"
    write(card / "device" / "vendor", "0x8086\n")
    write(card / "gt_act_freq_mhz", "0\n")  # idle (RC6)
    write(card / "gt_cur_freq_mhz", "300\n")
    write(card / "gt_max_freq_mhz", "2300\n")
    assert read_gpu(tmp_path)["freq_mhz"] == 300
    zero = card_model_gpu = view_model(Widget.create("gpu"), {}, History(), NOW,
                                       data={"vendor": "Intel", "busy": None, "freq_mhz": 0, "max_mhz": 2300})
    assert zero["value"] == "0%" and card_model_gpu["layout"] == "gauge"


def test_check_updates_reports_unavailable_sources():
    result = pv.check_updates(FakeRunner([]))
    assert result["system"] is None and result["flatpak"] is None


def test_ping_once_never_lets_a_host_become_an_option():
    runner = FakeRunner([(["ping"], (0, "time=3.2 ms"))])
    assert pv.ping_once("192.168.0.1", runner) == 3.2
    argv = runner.calls[0]
    assert argv[-2:] == ["--", "192.168.0.1"]
    assert pv.ping_once("10.0.0.1", FakeRunner([(["ping"], (1, ""))])) is None


def test_netperf_targets(tmp_path):
    write(tmp_path / "net" / "route", "h\nwlan0 00000000 0100A8C0 0003 0 0 600 0 0 0 0\n")
    assert pv.netperf_host({"target": "gateway"}, str(tmp_path)) == "192.168.0.1"
    assert pv.netperf_host({"target": "internet"}) == pv.INTERNET_TARGET
    assert pv.netperf_host({"target": "custom", "host": "example.org"}) == "example.org"


def test_players_prefer_playing_and_ignore_remote_art():
    spotify = pv.normalize_player("org.mpris.MediaPlayer2.spotify", {
        "PlaybackStatus": "Paused", "Position": 30_000_000,
        "Metadata": {"xesam:title": "A", "xesam:artist": ["M83"], "mpris:length": 240_000_000,
                     "mpris:artUrl": "https://i.scdn.co/image/abc"},
    })
    firefox = pv.normalize_player("org.mpris.MediaPlayer2.firefox.instance_1_2", {
        "PlaybackStatus": "Playing", "Identity": "Firefox",
        "Metadata": {"xesam:title": "B", "mpris:artUrl": "file:///tmp/cover%20art.png"},
    })
    stopped = pv.normalize_player("org.mpris.MediaPlayer2.chromium", {"PlaybackStatus": "Stopped"})
    assert spotify["art_path"] is None and spotify["length"] == 240.0 and spotify["player"] == "Spotify"
    assert firefox["art_path"] == "/tmp/cover art.png"
    assert pv.pick_player([spotify, firefox, stopped])["title"] == "B"
    assert pv.pick_player([stopped]) is None


def test_devices_skip_line_power_and_laptop_battery():
    mouse = {"Type": 5, "Model": "MX Master 4", "Percentage": 85.0, "State": 2,
             "PowerSupply": False, "IsPresent": True}
    laptop = {"Type": 2, "Model": "5B10W51867", "Percentage": 90.0, "State": 1, "PowerSupply": True}
    ac = {"Type": 1, "PowerSupply": True}
    assert pv.normalize_device(mouse) == {
        "name": "MX Master 4", "kind": "Mouse", "percent": 85.0, "charging": False, "full": False}
    assert pv.normalize_device(laptop) is None and pv.normalize_device(ac) is None
    assert pv.normalize_device(laptop, include_system=True)["charging"] is True


def test_calendar_cache_is_sanitized(tmp_path, monkeypatch):
    monkeypatch.setenv("WIDGETRY_CACHE_DIR", str(tmp_path))
    monkeypatch.setenv("XDG_RUNTIME_DIR", str(tmp_path / "runtime"))
    assert pv.read_calendar_cache() is None
    write(tmp_path / "calendar.json", json.dumps({"has_calendars": True, "events": [
        {"summary": "Standup", "start": 1, "end": 2}, {"summary": "broken"}, "junk",
    ]}))
    assert pv.read_calendar_cache() == {"events": [{"summary": "Standup", "start": 1.0, "end": 2.0}],
                                        "has_calendars": True}


def test_calendar_copy_prefers_the_runtime_directory(tmp_path, monkeypatch):
    monkeypatch.setenv("WIDGETRY_CACHE_DIR", str(tmp_path / "cache"))
    monkeypatch.setenv("XDG_RUNTIME_DIR", str(tmp_path / "runtime"))
    old = {"has_calendars": True, "events": [{"summary": "Old", "start": 1, "end": 2}]}
    new = {"has_calendars": False, "events": [{"summary": "New", "start": 3, "end": 4}]}
    write(tmp_path / "cache" / "calendar.json", json.dumps(old))  # a 0.3.x extension
    assert pv.read_calendar_cache()["events"][0]["summary"] == "Old"
    write(tmp_path / "runtime" / "widgetry" / "calendar.json", json.dumps(new))
    assert pv.read_calendar_cache() == {"events": [{"summary": "New", "start": 3.0, "end": 4.0}],
                                        "has_calendars": False}


# -- Astronomy -----------------------------------------------------------
def local(timestamp, zone):
    return datetime.fromtimestamp(timestamp, timezone.utc).astimezone(ZoneInfo(zone)).strftime("%H:%M")


@pytest.mark.parametrize("day, lat, lon, zone, rise, set_", [
    (date(2026, 12, 23), 52.52, 13.405, "Europe/Berlin", "08:15", "15:54"),
    (date(2026, 6, 21), 42.36, -71.06, "America/New_York", "05:07", "20:24"),
])
def test_sun_times_match_published_values(day, lat, lon, zone, rise, set_):
    times = sun_times(day, lat, lon)
    assert local(times["sunrise"], zone) == rise and local(times["sunset"], zone) == set_


@pytest.mark.parametrize("lat, lon", [(-33.87, 151.21), (0.0, 0.0), (40.7, -74.0), (59.9, 10.75)])
def test_equinox_days_are_about_twelve_hours(lat, lon):
    # Refraction and the sun's disc make equinox days a few minutes longer than 12 h.
    times = sun_times(date(2026, 3, 20), lat, lon)
    hours = (times["sunset"] - times["sunrise"]) / 3600
    assert 12.0 < hours < 12.25


def test_polar_day_and_night():
    assert sun_times(date(2026, 12, 23), 69.65, 18.96)["polar"] == "night"
    assert sun_times(date(2026, 6, 21), 69.65, 18.96)["polar"] == "day"


def test_moon_phases():
    full = moon_phase(datetime(2026, 12, 24, tzinfo=timezone.utc).timestamp())
    new = moon_phase(datetime(2026, 12, 9, tzinfo=timezone.utc).timestamp())
    assert full["name"] == "Full moon" and full["illumination"] > 0.99
    assert new["name"] == "New moon" and new["illumination"] < 0.02


# -- Model ---------------------------------------------------------------
def test_zone_resolution_and_validation():
    assert resolve_zone("new york") == "America/New_York"
    assert resolve_zone("Asia/Tokyo") == "Asia/Tokyo"
    assert resolve_zone("Narnia") is None
    with pytest.raises(ValidationError):
        Widget.create("world_clock", options={"zones": ["Mars/Olympus"], "time_format": "auto"})
    with pytest.raises(ValidationError):
        Widget.create("world_clock", options={"zones": ["UTC"] * 7, "time_format": "auto"})


@pytest.mark.parametrize("host", ["-oProxyCommand=x", "a b", "$(reboot)", "host;rm", "x" * 300])
def test_netperf_rejects_unsafe_hosts(host):
    with pytest.raises(ValidationError):
        Widget.create("netperf", options={"target": "custom", "host": host, "show_graph": True})


def test_netperf_custom_needs_host():
    with pytest.raises(ValidationError):
        Widget.create("netperf", options={"target": "custom", "host": "", "show_graph": True})
    assert Widget.create("netperf", options={"target": "custom", "host": "fe80::1",
                                             "show_graph": True}).options["host"] == "fe80::1"


# -- Cards ---------------------------------------------------------------
SNAPSHOT = {
    "cpu": {"percent": 34.0, "cores": 4, "load": (1.5, 1.2, 1.0)},
    "memory": {"total": 16e9, "available": 8e9, "used": 8e9, "percent": 50.0},
    "network": {"received_per_second": 1e6, "transmitted_per_second": 1e5},
    "cores": [10.0, 95.0, 50.0, 0.0],
    "disk_io": {"read_per_second": 5e6, "write_per_second": 1e6, "busy": 0.1},
}


def card(kind, data=None, **options):
    widget = Widget.create(kind)
    widget.options.update(options)
    return view_model(widget, SNAPSHOT, History(), NOW, clock_format="12h", data=data)


def test_netperf_card():
    model = card("netperf", {"host": "192.168.0.1", **latency_summary([1.2, 1.6, 1.4])})
    assert (model["layout"], model["value"], model["primary"]) == ("latency", "1.4 ms", "Excellent")
    assert "router" in model["secondary"]
    assert card("netperf", {"host": None, **latency_summary([])})["value"] == "No router"


def test_now_playing_card_extrapolates_position():
    data = {"player": "Spotify", "status": "Playing", "title": "Song", "artist": "Band",
            "length": 200.0, "position": 50.0, "art_path": None, "fetched_at": NOW.timestamp() - 10}
    model = card("now_playing", data)
    assert model["elapsed"] == "1:00" and model["remaining"] == "−2:20"
    assert card("now_playing", None)["value"] == "Nothing playing"


def test_calendar_card_rows_and_states():
    ts = NOW.timestamp()
    data = {"has_calendars": True, "events": [
        {"summary": "Later", "start": ts + 86400 * 2, "end": ts + 86400 * 2 + 3600},
        {"summary": "Soon", "start": ts + 3600, "end": ts + 7200},
        {"summary": "Past", "start": ts - 7200, "end": ts - 3600},
        {"summary": "Holiday", "start": datetime(2026, 12, 25).timestamp(),
         "end": datetime(2026, 12, 26).timestamp()},
    ]}
    model = card("calendar", data)
    assert [row["label"] for row in model["rows"]] == ["Soon", "Holiday", "Later"]
    assert model["rows"][0]["detail"].startswith("Today · 3:41")
    assert model["rows"][1]["detail"] == "Fri 25 · All day"
    assert "2026-12-25" in model["event_days"] and model["weeks"] in (5, 6)
    assert "Online Accounts" in card("calendar", {"has_calendars": False, "events": []})["empty"]
    assert "extension" in card("calendar", None)["empty"]


def test_world_clock_rows():
    model = card("world_clock", zones=["Asia/Tokyo", "UTC"], time_format="24-hour")
    assert [row["label"] for row in model["rows"]] == ["Tokyo", "UTC"]
    assert all(row["dot"] in ("day", "night") for row in model["rows"])
    assert "−" not in model["rows"][0]["detail"] or "h" in model["rows"][0]["detail"]


def test_cores_gpu_disk_devices_updates_cards():
    cores = card("cores")
    assert cores["value"] == "39%" and "busiest 95%" in cores["primary"]
    gpu = card("gpu", {"vendor": "Intel", "driver": "i915", "busy": None, "freq_mhz": 1150, "max_mhz": 2300})
    assert (gpu["layout"], gpu["value"], gpu["secondary"]) == ("gauge", "50%", "1.1 of 2.3 GHz")
    assert card("gpu", None)["value"] == "No GPU data"
    disk = card("disk_io")
    assert disk["symbols"] == ("Read", "Write") and disk["value"] == "5.0 MB/s"
    devices = card("devices", [{"name": "MX Keys S", "kind": "Keyboard", "percent": 100.0,
                                "charging": False, "full": True}])
    assert devices["rows"][0]["detail"] == "Keyboard · Charged"
    updates = card("updates", {"system": 3, "flatpak": None, "checked_at": NOW.timestamp() - 120})
    assert updates["headline"] == "3" and "checked 2 min ago" in updates["headline_detail"]
    assert updates["rows"][1]["detail"] == "Not available"
    assert card("updates", {"system": 0, "flatpak": 0, "checked_at": NOW.timestamp()})["headline_good"]


def test_sky_card(monkeypatch):
    import time

    # Times are shown in local time; pin the zone so the result is the same everywhere.
    monkeypatch.setenv("TZ", "America/New_York")
    time.tzset()
    try:
        model = card("sky", location="Boston", latitude=42.36, longitude=-71.06)
    finally:
        monkeypatch.undo()
        time.tzset()
    assert model["layout"] == "sky" and model["sunrise"] == "7:11 AM" and model["sunset"] == "4:15 PM"
    assert 0 < model["sun"] < 1 and "Full moon" in model["moon"]
    assert card("sky")["value"] == "Pick a city"


EXTENDED_DATA = {
    "netperf": {"host": "1.1.1.1", **latency_summary([12.0, None, 14.0])},
    "now_playing": {"player": "Rhythmbox", "status": "Paused", "title": "T", "artist": "A",
                    "length": 100.0, "position": 10.0, "art_path": "/nonexistent.png"},
    "calendar": {"has_calendars": True, "events": [{"summary": "E", "start": NOW.timestamp() + 60,
                                                    "end": NOW.timestamp() + 120}]},
    "processes": [{"name": "a", "cpu": 5.0, "memory": 1e9, "count": 3}],
    "gpu": {"vendor": "AMD", "driver": "amdgpu", "busy": 0.95, "vram_used": 1e9, "vram_total": 8e9, "temp": 70.0},
    "devices": [{"name": "Mouse", "kind": "Mouse", "percent": 5.0, "charging": False, "full": False}],
    "updates": {"system": 1, "flatpak": 2, "checked_at": NOW.timestamp()},
}


@pytest.mark.parametrize("kind", sorted(["netperf", "now_playing", "calendar", "processes", "gpu",
                                         "world_clock", "cores", "disk_io", "sky", "devices", "updates"]))
@pytest.mark.parametrize("theme", ["dark", "light", "transparent"])
def test_extended_cards_draw_with_data(kind, theme):
    widget = Widget.create(kind)
    if kind == "sky":
        widget.options.update(location="Oslo", latitude=59.91, longitude=10.75)
    model = view_model(widget, SNAPSHOT, History(), NOW, data=EXTENDED_DATA.get(kind))
    surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, 320, 460)
    height = draw_card(cairo.Context(surface), model, 280, palette(theme, "teal", 0.9))
    assert height == measure(model, 280) and 96 <= height <= 440


# -- Python / JavaScript parity ------------------------------------------
PARITY_SCRIPT = r"""
import {latencySummary, defaultGateway, parsePing, parseDnfUpdates, normalizeDevice} from '../gnome-extension/lib/providers.js';
import {sunTimes, moonPhase} from '../gnome-extension/lib/astro.js';
const out = {
    latency: latencySummary([10, 14, null, 12]),
    quality: [[], [null, null], [8, 9, 8.5], [200, 210]].map(s => latencySummary(s).quality),
    gateway: defaultGateway('h\nwlan0 00000000 0100A8C0 0003 0 0 600 0 0 0 0\neth0 00000000 FE01A8C0 0003 0 0 100 0 0 0 0\n'),
    ping: parsePing('64 bytes from x: icmp_seq=1 ttl=64 time=1.67 ms'),
    dnf: parseDnfUpdates(JSON.stringify({upgrades: [{name: 'a'}, {name: 'a'}, {name: 'b'}]})),
    device: normalizeDevice({Type: 5, Model: 'MX Master 4', Percentage: 85, State: 2, PowerSupply: false}),
    sun: sunTimes(2026, 12, 23, 52.52, 13.405),
    moon: moonPhase(Date.UTC(2026, 11, 24) / 1000),
};
print(JSON.stringify(out));
"""


def test_javascript_providers_and_astro_match_python():
    gjs = shutil.which("gjs")
    if gjs is None:
        pytest.skip("gjs is not installed")
    module = PROJECT / "tests" / ".parity_extended.js"
    module.write_text(PARITY_SCRIPT)
    try:
        result = subprocess.run([gjs, "-m", str(module)], cwd=PROJECT, capture_output=True,
                                text=True, timeout=30, check=False)
    finally:
        module.unlink()
    assert result.returncode == 0, result.stderr
    js = json.loads(result.stdout)
    py_latency = latency_summary([10.0, 14.0, None, 12.0])
    for key in ("last", "average", "jitter", "loss", "quality"):
        assert js["latency"][key] == pytest.approx(py_latency[key])
    assert js["quality"] == [latency_summary(s)["quality"] for s in ([], [None, None], [8, 9, 8.5], [200, 210])]
    assert js["gateway"] == "192.168.1.254"
    assert js["ping"] == 1.67 and js["dnf"] == 2
    assert js["device"] == pv.normalize_device({"Type": 5, "Model": "MX Master 4", "Percentage": 85,
                                                "State": 2, "PowerSupply": False})
    py_sun = sun_times(date(2026, 12, 23), 52.52, 13.405)
    for key in ("sunrise", "sunset", "noon"):
        assert js["sun"][key] == pytest.approx(py_sun[key], abs=1)
    py_moon = moon_phase(datetime(2026, 12, 24, tzinfo=timezone.utc).timestamp())
    assert js["moon"]["name"] == py_moon["name"]
    assert js["moon"]["age"] == pytest.approx(py_moon["age"])


def test_shell_cards_render_when_gjs_is_available(tmp_path):
    gjs = shutil.which("gjs")
    if gjs is None:
        pytest.skip("gjs is not installed")
    output = tmp_path / "cards.png"
    result = subprocess.run([gjs, "-m", "tests/cards_smoke.js", str(output)], cwd=PROJECT,
                            capture_output=True, text=True, timeout=30, check=False)
    assert result.returncode == 0, result.stderr
    assert "CARDS_SMOKE_OK 11 widgets" in result.stdout and output.stat().st_size > 10_000