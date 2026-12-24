"""Generates tests/fixtures/model_inputs.json:

    python3 tests/fixtures/make_model_inputs.py tests/fixtures/model_inputs.json

Then run: python3 -m pytest tests/test_golden.py --regen-golden (and justify every
changed case in the commit message).
"""
import json, sys
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

NY = ZoneInfo("America/New_York")
def ts(iso):  # naive local (New York) -> epoch seconds
    return datetime.fromisoformat(iso).replace(tzinfo=NY).timestamp()

SNAP = {
    "cpu": {"percent": 37.4, "cores": 16, "load": [1.234, 0.9, 0.7]},
    "memory": {"total": 33000000000, "available": 12345678901, "used": 20654321099, "percent": 62.6},
    "network": {"received": 1000, "transmitted": 2000, "received_per_second": 1234567.0,
                "transmitted_per_second": 45678.0},
    "battery": {"name": "BAT0", "percent": 81, "status": "Discharging", "charging": False, "full": False},
    "temperature": {"sensor": "x86_pkg_temp", "celsius": 54.3},
    "uptime": 200000.0,
    "cores": [12.3, 45.6, 7.8, 99.1],
    "disk_io": {"read_per_second": 2345678.0, "write_per_second": 345.0, "busy": 0.2, "disks": 1},
    "system": {"hostname": "golden-host", "os": "Fedora Linux 45 (Workstation Edition)",
               "kernel": "7.3.9-300.fc45.x86_64"},
}
EMPTY = {
    "cpu": {"percent": 0, "cores": 16, "load": [0, 0, 0]},
    "memory": {"total": 0, "available": 0, "used": 0, "percent": 0},
    "network": {"received": 0, "transmitted": 0, "received_per_second": 0, "transmitted_per_second": 0},
    "battery": None, "temperature": None, "uptime": 0, "cores": [],
    "disk_io": {"read_per_second": 0, "write_per_second": 0, "busy": 0, "disks": 0},
    "system": {"hostname": "", "os": "Linux", "kernel": ""},
}
NOW = "2026-12-23T14:37:05"
CASES = []

def snap(**changes):
    s = json.loads(json.dumps(SNAP))
    for path, value in changes.items():
        keys = path.split("__"); target = s
        for k in keys[:-1]: target = target[k]
        target[keys[-1]] = value
    return s

def case(id_, type_, *, options=None, title=None, width=250, now=NOW, clock_format="24h",
         snapshot=None, history=None, data=None, weather=None, disk=None, env=None):
    CASES.append({
        "id": id_, "type": type_, "options": options or {}, "title": title or type_.replace("_", " ").title(),
        "width": width, "now": now, "clock_format": clock_format,
        "snapshot": snapshot if snapshot is not None else SNAP,
        "history": history or {}, "data": data, "weather": weather, "disk": disk, "env": env or {},
    })

# clock
case("clock-24h-date", "clock")
case("clock-auto-12h-seconds", "clock", clock_format="12h", options={"show_seconds": True})
case("clock-12h-no-date", "clock", options={"time_format": "12-hour", "show_date": False})
case("clock-12h-after-midnight", "clock", options={"time_format": "12-hour"}, now="2026-03-08T00:05:09")
case("clock-12h-noon", "clock", options={"time_format": "12-hour"}, now="2026-07-04T12:00:00")
case("clock-24h-forced", "clock", clock_format="12h", options={"time_format": "24-hour", "show_seconds": True},
     now="2026-01-01T09:03:07")
# cpu / memory
hist = {"cpu": [0.1, 0.25, 0.4, 0.374], "memory": [0.6, 0.61, 0.626], "net_down": [100.0, 2000.0, 1234567.0],
        "net_up": [10.0, 20.0, 45678.0], "disk_read": [0.0, 1000.0, 2345678.0], "disk_write": [0.0, 10.0, 345.0]}
case("cpu-data", "cpu", history=hist)
case("cpu-first-frame", "cpu", snapshot=EMPTY)
case("cpu-tie-2.5", "cpu", snapshot=snap(cpu__percent=2.5, cpu__load=[0.125, 0, 0]))
case("cpu-critical", "cpu", snapshot=snap(cpu__percent=95.2, cpu__load=[12.0, 8, 4]))
case("memory-data", "memory", history=hist)
case("memory-first-frame", "memory", snapshot=EMPTY)
case("memory-small", "memory", snapshot=snap(memory__used=999, memory__available=1500, memory__percent=40.0))
# disk
case("disk-data", "disk", disk={"path": "/", "total": 1000000000000, "used": 400000000000,
                                "free": 600000000000, "percent": 40.0})
case("disk-tie-50.5", "disk", options={"path": "/home"},
     disk={"path": "/home", "total": 200000000000, "used": 101000000000, "free": 99000000000, "percent": 50.5})
case("disk-unavailable", "disk", options={"path": "/mnt/nfs"}, disk=None)
# network
case("network-data", "network", history=hist)
case("network-first-frame", "network", snapshot=EMPTY)
case("network-bytes", "network", snapshot=snap(network__received_per_second=999.6, network__transmitted_per_second=0.4))
case("network-tie", "network", snapshot=snap(network__received_per_second=1250.0, network__transmitted_per_second=999950.0))
# battery
case("battery-discharging", "battery")
case("battery-charging-low", "battery", snapshot=snap(battery={"name": "BAT0", "percent": 9, "status": "Charging",
                                                               "charging": True, "full": False}))
case("battery-full", "battery", snapshot=snap(battery={"name": "BAT1", "percent": 100, "status": "Full",
                                                       "charging": False, "full": True}))
case("battery-absent", "battery", snapshot=snap(battery=None))
# temperature
case("temperature-normal", "temperature")
case("temperature-hot", "temperature", snapshot=snap(temperature={"sensor": "acpitz", "celsius": 91.0}))
case("temperature-tie-70.5", "temperature", snapshot=snap(temperature={"sensor": "Package id 0", "celsius": 70.5}))
case("temperature-absent", "temperature", snapshot=EMPTY)
# uptime
case("uptime-days", "uptime")
case("uptime-hours", "uptime", snapshot=snap(uptime=7384.9))
case("uptime-minutes", "uptime", snapshot=snap(uptime=59.9))
# system
case("system-full", "system")
case("system-private", "system", options={"show_os": False, "show_host": False})
case("system-first-frame", "system", snapshot=EMPTY)
# note
case("note-text", "note", options={"text": "Water the plants\nCall Sam", "align": "center"})
case("note-empty", "note", options={"text": ""})
# template
case("template-basic", "template", options={"template": "CPU ${cpu}%\n${memperc}% RAM"})
case("template-time", "template", options={"template": "${time %H:%M}\n$uptime"})
# command
case("command-unapproved", "command", data={"status": "unapproved", "output": ""})
case("command-text", "command", options={"argv": ["printf", "hello"], "parse": "text"},
     data={"status": "ok", "output": "hello\nworld\n"})
case("command-number", "command",
     options={"argv": ["echo", "42"], "parse": "number", "unit": "%"},
     data={"status": "ok", "output": "42\n"})
# fact (text comes from the date in both implementations)
case("fact-mixed", "fact", title="Daily Discovery")
case("fact-fedora", "fact", options={"category": "fedora"}, now="2027-02-14T08:00:00")
case("fact-linux", "fact", options={"category": "linux"}, now="2026-06-01T23:59:00")
# weather
W = {"temperature": -3.4, "apparent": -8.0, "humidity": 80, "wind": 12.0, "code": 71, "is_day": True,
     "units": "celsius", "fetched_at": ts("2026-12-23T14:30:00"),
     "daily": [{"date": "2026-12-23", "code": 71, "max": -1.5, "min": -6.6},
               {"date": "2026-12-24", "code": 3, "max": 2.4, "min": -2.5},
               {"date": "2026-12-25", "code": 0, "max": 4.0, "min": 0.4},
               {"date": "2026-12-26", "code": 95, "max": 7.6, "min": 3.0}]}
CITY = {"location": "Oslo", "latitude": 59.91, "longitude": 10.75}
case("weather-no-city", "weather")
case("weather-waiting", "weather", options=CITY)
case("weather-fresh", "weather", options=CITY, weather=W)
case("weather-stale-flag", "weather", options=CITY, weather={**W, "stale": True})
case("weather-old", "weather", options=CITY, weather={**W, "fetched_at": ts("2026-12-23T11:00:00")})
case("weather-days-old", "weather", options=CITY, weather={**W, "fetched_at": ts("2026-12-20T11:00:00")})
case("weather-no-forecast-option", "weather", options={**CITY, "show_forecast": False}, weather=W)
case("weather-no-daily", "weather", options={**CITY, "location": ""}, weather={**W, "daily": [], "code": 2,
                                                                                    "is_day": False, "temperature": 0.5})
case("weather-unknown-code", "weather", options=CITY, weather={**W, "code": 42, "temperature": 2.5})
# wind
WIND = {**W, "wind_direction": 315, "wind_gusts": 20,
        "wind_hourly": [{"time": "2026-12-23T14:00", "speed": 12, "direction": 315},
                        {"time": "2026-12-23T15:00", "speed": 14, "direction": 320},
                        {"time": "2026-12-23T16:00", "speed": 16, "direction": 330}]}
case("wind-no-city", "wind")
case("wind-current", "wind", options={**CITY, "show_hourly": False}, weather=WIND)
case("wind-hourly", "wind", options={**CITY, "hours": 3}, weather=WIND)
GUSTY = {**WIND, "wind_hourly": [
    {"time": "2026-12-23T13:00", "speed": 40, "direction": 270, "gusts": 70},  # already past
    {"time": "2026-12-23T14:00", "speed": 12, "direction": 315, "gusts": 22},
    {"time": "2026-12-23T18:00", "speed": 31, "direction": 300, "gusts": 48},
    {"time": "2026-12-23T19:00", "speed": 31, "direction": 290, "gusts": 55},
    {"time": "2026-12-24T03:00", "speed": 9, "direction": 200, "gusts": None}]}
case("wind-peak", "wind", options={**CITY, "show_hourly": False}, weather=GUSTY)
case("wind-peak-and-hourly", "wind", options={**CITY, "hours": 3}, weather=GUSTY)
case("wind-old-cache-no-gusts", "wind", options={**CITY, "hours": 3}, weather=WIND)
case("wind-no-peak", "wind", options={**CITY, "show_peak": False, "hours": 4}, weather=GUSTY)
case("wind-waiting", "wind", options=CITY)
case("wind-no-direction", "wind", options={**CITY, "show_hourly": False},
     weather={**WIND, "wind_direction": None, "wind_hourly": []})
# netperf
case("netperf-no-router", "netperf", data={"host": None, "last": None, "average": None, "jitter": 0,
                                           "loss": 0, "quality": "Measuring", "samples": []})
case("netperf-no-data", "netperf", data=None)
case("netperf-measuring", "netperf", data={"host": "192.168.1.1", "last": None, "average": None, "jitter": 0,
                                           "loss": 0, "quality": "Measuring", "samples": []})
case("netperf-excellent", "netperf", data={"host": "192.168.1.1", "last": 1.67, "average": 1.8, "jitter": 0.3,
                                           "loss": 0.0, "quality": "Excellent", "samples": [2.0, 1.7, 1.67]})
case("netperf-fair-internet", "netperf", options={"target": "internet", "show_graph": False},
     data={"host": "1.1.1.1", "last": 64.2, "average": 61.0, "jitter": 16.4, "loss": 0.0333,
           "quality": "Fair", "samples": [60.0, 58.8, 64.2]})
case("netperf-poor-custom", "netperf", options={"target": "custom", "host": "example.org"},
     data={"host": "example.org", "last": None, "average": 180.0, "jitter": 44.0, "loss": 0.25,
           "quality": "Poor", "samples": [170.0, None, 190.0, None]})
case("netperf-offline", "netperf", data={"host": "192.168.1.1", "last": None, "average": None, "jitter": 0,
                                         "loss": 1.0, "quality": "Offline", "samples": [None, None]})
case("netperf-tie", "netperf", data={"host": "192.168.1.1", "last": 12.5, "average": 12.5, "jitter": 0.25,
                                     "loss": 0.125, "quality": "Good", "samples": [12.5, 12.5]})
# now playing
case("now-playing-none", "now_playing", data=None)
case("now-playing-playing", "now_playing", data={
    "player": "Spotify", "status": "Playing", "title": "Clair de Lune", "artist": "Debussy", "album": "Suite",
    "length": 300.0, "position": 61.4, "art_path": "/tmp/art.png", "fetched_at": ts("2026-12-23T14:37:00")})
case("now-playing-paused-no-art", "now_playing", options={"show_art": False}, data={
    "player": "Rhythmbox", "status": "Paused", "title": "", "artist": "", "album": "Album only",
    "length": 3725.0, "position": 3600.0, "art_path": "/tmp/art.png", "fetched_at": ts("2026-12-23T14:00:00")})
case("now-playing-stream", "now_playing", data={
    "player": "Firefox", "status": "Playing", "title": "Live radio", "artist": "", "album": "",
    "length": 0.0, "position": 0.0, "art_path": None, "fetched_at": ts("2026-12-23T14:37:00")})
case("now-playing-past-end", "now_playing", data={
    "player": "mpv", "status": "Playing", "title": "Short", "artist": "A", "album": "",
    "length": 10.0, "position": 9.0, "art_path": None, "fetched_at": ts("2026-12-23T14:30:00")})
# calendar
def ev(summary, start, end):
    return {"summary": summary, "start": ts(start), "end": ts(end)}
EVENTS = [
    ev("Stand-up", "2026-12-23T09:00:00", "2026-12-23T09:15:00"),  # past
    ev("Dentist", "2026-12-23T16:30:00", "2026-12-23T17:00:00"),
    ev("Holiday", "2026-12-24T00:00:00", "2026-12-26T00:00:00"),  # all day, two days
    ev("", "2026-12-28T19:00:00", "2026-12-28T21:00:00"),
    ev("Conference", "2026-12-22T09:00:00", "2026-12-24T17:00:00"),  # started yesterday
    ev("Far away", "2027-01-20T10:00:00", "2027-01-20T11:00:00"),
]
case("calendar-no-extension", "calendar", data=None)
case("calendar-no-calendars", "calendar", data={"has_calendars": False, "events": []})
case("calendar-empty", "calendar", data={"has_calendars": True, "events": []})
case("calendar-events", "calendar", data={"has_calendars": True, "events": EVENTS})
case("calendar-events-12h-sunday", "calendar", clock_format="12h", env={"LC_ALL": "en_US.UTF-8"},
     options={"days": 14, "max_events": 8}, data={"has_calendars": True, "events": EVENTS})
case("calendar-no-month", "calendar", options={"show_month": False, "max_events": 2},
     data={"has_calendars": True, "events": EVENTS})
case("calendar-february", "calendar", now="2027-02-01T08:00:00", data={"has_calendars": True, "events": []})
# processes
ROWS = [{"name": "firefox", "cpu": 12.3, "memory": 1500000000, "count": 9},
        {"name": "gnome-shell", "cpu": 4.0, "memory": 600000000, "count": 1},
        {"name": "python3", "cpu": 0.25, "memory": 80000000, "count": 2}]
case("processes-measuring", "processes", data=None)
case("processes-empty-list", "processes", data=[])
case("processes-cpu", "processes", data=ROWS)
case("processes-memory-ungrouped", "processes", options={"sort": "memory", "group": False}, data=ROWS)
# gpu
case("gpu-none", "gpu", data=None)
case("gpu-amd-busy", "gpu", data={"vendor": "AMD", "driver": "amdgpu", "busy": 0.42, "freq_mhz": None,
                                  "max_mhz": None, "vram_used": 1500000000, "vram_total": 8000000000, "temp": 51.5})
case("gpu-nvidia", "gpu", data={"vendor": "NVIDIA", "driver": "nvidia", "name": "NVIDIA RTX 5000",
                                "busy": 0.035, "freq_mhz": None, "max_mhz": None, "vram_used": 0,
                                "vram_total": 16000000000, "temp": 45.0})
case("gpu-intel-freq", "gpu", data={"vendor": "Intel", "driver": "xe", "busy": None, "freq_mhz": 450,
                                    "max_mhz": 2250, "vram_used": None, "vram_total": None, "temp": None})
case("gpu-busy-driver-only", "gpu", data={"vendor": "GPU", "driver": "nouveau", "busy": 1.0, "freq_mhz": None,
                                          "max_mhz": None, "vram_used": None, "vram_total": None, "temp": None})
case("gpu-amd-asleep", "gpu", data={"vendor": "AMD", "driver": "amdgpu", "busy": None, "freq_mhz": None,
                                    "max_mhz": None, "vram_used": None, "vram_total": None, "temp": None,
                                    "asleep": True})
case("gpu-no-fields", "gpu", data={"vendor": "Intel", "driver": "i915", "busy": None, "freq_mhz": None,
                                   "max_mhz": None, "vram_used": None, "vram_total": None, "temp": None})
# world clock
case("world-clock-default", "world_clock")
case("world-clock-date-line", "world_clock", options={"zones": ["Pacific/Kiritimati", "Pacific/Pago_Pago",
                                                                "Asia/Kolkata", "UTC"]}, now="2026-12-23T23:30:00")
case("world-clock-dst-12h", "world_clock", options={"zones": ["Australia/Lord_Howe", "Europe/London",
                                                              "America/New_York", "America/St_Johns"],
                                                    "time_format": "12-hour"}, now="2026-07-01T06:15:00")
case("world-clock-dst-gap-week", "world_clock", options={"zones": ["Europe/Berlin", "America/Los_Angeles"]},
     now="2026-03-20T10:00:00")
case("world-clock-bad-zone", "world_clock", options={"zones": ["Mars/Olympus", "Asia/Tokyo"]})
case("world-clock-empty", "world_clock", options={"zones": []})
# cores
case("cores-data", "cores")
case("cores-first-frame", "cores", snapshot=EMPTY)
case("cores-many", "cores", snapshot=snap(cores=[float(i * 3 % 100) for i in range(20)]))
# disk io
case("disk-io-data", "disk_io", history=hist)
case("disk-io-no-graph", "disk_io", options={"show_graph": False}, history=hist)
case("disk-io-first-frame", "disk_io", snapshot=EMPTY)
# sky
case("sky-no-city", "sky")
case("sky-oslo", "sky", options={**CITY, "location": "Oslo"})
case("sky-new-york-12h-night", "sky", clock_format="12h",
     options={"location": "New York", "latitude": 40.71, "longitude": -74.01, "show_moon": False},
     now="2026-06-21T22:00:00")
case("sky-polar-day", "sky", options={"location": "Tromsø", "latitude": 69.65, "longitude": 18.96},
     now="2026-06-21T12:00:00")
case("sky-polar-night", "sky", options={"location": "", "latitude": 78.22, "longitude": 15.65})
# devices
case("devices-looking", "devices", data=None)
case("devices-none", "devices", data=[])
case("devices-list", "devices", data=[
    {"name": "MX Master 4", "kind": "Mouse", "percent": 15.0, "charging": False, "full": False},
    {"name": "WH-1000XM5", "kind": "Headphones", "percent": 62.5, "charging": True, "full": False},
    {"name": "Keyboard", "kind": "Keyboard", "percent": 100.0, "charging": False, "full": True}])
# updates
case("updates-checking", "updates", data=None)
case("updates-zero", "updates", data={"system": 0, "flatpak": 0, "checked_at": ts("2026-12-23T14:36:00")})
case("updates-some", "updates", data={"system": 12, "flatpak": 3, "checked_at": ts("2026-12-23T14:00:00")})
case("updates-one-system-only", "updates", options={"flatpak": False},
     data={"system": 1, "flatpak": None, "checked_at": ts("2026-12-23T10:00:00")})
case("updates-unavailable", "updates", data={"system": None, "flatpak": None, "checked_at": ts("2026-12-23T14:37:00")})
case("updates-partial", "updates", data={"system": None, "flatpak": 2, "checked_at": ts("2026-12-22T14:37:00")})

# stocks
AAPL = {"symbol": "AAPL", "name": "Apple Inc.", "currency": "USD", "price": 254.49,
        "change": 3.3100000000000023, "change_percent": 1.3177801576558682}
GSPC = {"symbol": "^GSPC", "name": "S&P 500", "currency": "USD", "price": 6012.4,
        "change": -31.700000000000728, "change_percent": -0.5244785493288101}
case("stocks-none", "stocks", options={"symbols": []})
case("stocks-loading", "stocks", data=None)
case("stocks-mixed", "stocks", options={"symbols": ["AAPL", "NOPE", "^GSPC", "EURUSD=X"]}, data={
    "quotes": [AAPL, None, GSPC, {"symbol": "EURUSD=X", "name": "", "currency": "USD", "price": 1.0421,
                                   "change": 0.0, "change_percent": 0.0}],
    "updated_at": ts("2026-12-23T14:35:00")})
# rss
case("rss-none", "rss", options={"feeds": []})
case("rss-loading", "rss", data=None)
case("rss-items", "rss", data={"items": [
    {"title": "GTK 4.22 released", "link": "https://blogs.gnome.org/gtk/4-22/",
     "published": ts("2026-12-23T14:30:00"), "source": "GNOME Blogs"},
    {"title": "Fedora 46 Test Week", "link": "https://fedoramagazine.org/x/",
     "published": ts("2026-12-22T09:00:00"), "source": "Fedora Magazine"},
    {"title": "Undated tips", "link": "", "published": None, "source": ""},
    {"title": "From the future", "link": "", "published": ts("2026-12-23T15:00:00"), "source": "Clock skew"}],
    "failed": 0, "updated_at": ts("2026-12-23T14:30:00")})
case("rss-failed", "rss", data={"items": [], "failed": 1, "updated_at": ts("2026-12-23T14:30:00")})
# server_status
URLS = ["https://fedoraproject.org", "https://example.com/health", "https://down.example", "https://slow.example"]
case("server-none", "server_status", options={"urls": []})
case("server-checking", "server_status", options={"urls": URLS}, data=None)
case("server-mixed", "server_status", options={"urls": URLS}, data={"results": [
    {"status": 200, "ms": 84.6, "error": ""}, {"status": 503, "ms": 12.0, "error": ""},
    {"status": None, "ms": None, "error": "No response"}, None],
    "updated_at": ts("2026-12-23T14:30:00")})
case("server-all-up", "server_status", data={"results": [{"status": 301, "ms": 120.4, "error": ""}],
                                            "updated_at": ts("2026-12-23T14:37:00")})
# air_quality
BOS = {"location": "Boston", "latitude": 42.3601, "longitude": -71.0589}
AQ = {"us_aqi": 57.0, "european_aqi": 31.0, "pm2_5": 14.2, "pm10": 19.8, "ozone": 48.0,
      "pollen": {"grass": None, "birch": None, "alder": 0.0, "ragweed": None, "mugwort": None, "olive": None}}
case("aq-no-city", "air_quality")
case("aq-loading", "air_quality", options=BOS, data=None)
case("aq-us", "air_quality", options=BOS, data=AQ)
case("aq-europe-pollen", "air_quality", options={**BOS, "location": "Berlin", "index": "european"}, data={
    "us_aqi": 31.0, "european_aqi": 18.0, "pm2_5": 5.3, "pm10": 9.1, "ozone": 82.5,
    "pollen": {"grass": 34.6, "birch": 212.0, "alder": 0.4, "ragweed": 0.0, "mugwort": 3.2, "olive": None}})
case("aq-no-pollen-row", "air_quality", options={**BOS, "show_pollen": False}, data={
    **AQ, "pm10": None, "us_aqi": None})
# sports
GAMES = [
    {"home": "BUF", "away": "NE", "home_score": "24", "away_score": "27", "state": "post", "detail": "Final",
     "start": ts("2026-12-21T13:00:00")},
    {"home": "DEN", "away": "KC", "home_score": "10", "away_score": "14", "state": "in", "detail": "Q3 4:12",
     "start": ts("2026-12-23T15:15:00")},
    {"home": "SF", "away": "DAL", "home_score": "0", "away_score": "0", "state": "pre",
     "detail": "12/24 - 8:20 PM EST", "start": ts("2026-12-24T20:20:00")},
    {"home": "NYJ", "away": "MIA", "home_score": "", "away_score": "", "state": "pre", "detail": "TBD",
     "start": None},
    {"home": "LAR", "away": "SEA", "home_score": "31", "away_score": "3", "state": "post", "detail": "Final/OT",
     "start": ts("2026-12-22T20:15:00")}]
case("sports-loading", "sports", data=None)
case("sports-all", "sports", clock_format="12h", data=GAMES)
case("sports-teams", "sports", options={"teams": ["ne", "SF"], "count": 3}, data=GAMES)
case("sports-none", "sports", options={"league": "nhl", "teams": ["BOS"]}, data=GAMES)
# iss
case("iss-no-city", "iss")
case("iss-loading", "iss", options=BOS, data=None)
case("iss-data", "iss", options=BOS, data={"iss": {"latitude": 44.0362, "longitude": -63.5417, "altitude": 419.27,
                                                    "velocity": 27569.9, "visibility": "eclipsed"}, "kp": 4.67})
case("iss-missing", "iss", options={**BOS, "latitude": 64.84, "longitude": -147.72}, data={"iss": None, "kp": None})
# stargazing
CLOUDS = [[ts(f"2026-12-23T{hour:02d}:00:00"), cover] for hour, cover in
          ((16, 90.0), (17, 80.0), (18, 60.0), (19, 40.0), (20, 20.0), (21, 10.0), (22, 5.0), (23, 0.0))]
CLOUDS += [[ts(f"2026-12-24T{hour:02d}:00:00"), cover] for hour, cover in
           ((0, 0.0), (1, 10.0), (2, 30.0), (3, 50.0), (4, 70.0), (5, 70.0), (6, 90.0), (7, 100.0))]
case("stars-no-city", "stargazing")
case("stars-loading", "stargazing", options=BOS, data=None)
case("stars-tonight", "stargazing", options=BOS, data=CLOUDS)
case("stars-early-morning-12h", "stargazing", options=BOS, now="2026-12-24T02:00:00", clock_format="12h",
     data=CLOUDS)
case("stars-polar-day", "stargazing", options={"location": "Longyearbyen", "latitude": 78.22,
                                               "longitude": 15.65}, now="2026-06-21T12:00:00", data=[])
case("stars-polar-night", "stargazing", options={"location": "Longyearbyen", "latitude": 78.22,
                                                 "longitude": 15.65}, data=[])
# transit
DEPARTURES = [
    {"line": "Red Line", "destination": "Braintree", "time": ts("2026-12-23T14:36:50"), "delay": None,
     "cancelled": False},
    {"line": "Red Line", "destination": "Ashmont", "time": ts("2026-12-23T14:41:00"), "delay": None,
     "cancelled": False},
    {"line": "S 1", "destination": "Wannsee", "time": ts("2026-12-23T14:47:00"), "delay": 120.0,
     "cancelled": False},
    {"line": "S 1", "destination": "Oranienburg", "time": ts("2026-12-23T14:52:00"), "delay": 0.0,
     "cancelled": False},
    {"line": "77", "destination": "", "time": ts("2026-12-23T14:55:00"), "delay": None, "cancelled": True},
    {"line": "", "destination": "Harvard", "time": ts("2026-12-23T15:05:00"), "delay": 30.0, "cancelled": False},
    {"line": "Old", "destination": "Gone", "time": ts("2026-12-23T14:30:00"), "delay": None, "cancelled": False}]
DEPARTURES.sort(key=lambda item: item["time"])
case("transit-no-stop", "transit")
case("transit-loading", "transit", options={"stop": "place-pktrm"}, data=None)
case("transit-list", "transit", options={"stop": "place-pktrm", "count": 6}, data=DEPARTURES)
case("transit-12h-empty", "transit", options={"stop": "940GZZLUOXC", "provider": "tfl"}, clock_format="12h",
     data=[])
# next_meeting
EVENTS = [
    {"summary": "Holiday", "start": ts("2026-12-23T00:00:00"), "end": ts("2026-12-24T00:00:00")},
    {"summary": "Standup", "start": ts("2026-12-23T15:00:00"), "end": ts("2026-12-23T15:15:00")},
    {"summary": "Planning", "start": ts("2026-12-24T09:30:00"), "end": ts("2026-12-24T11:00:00")},
    {"summary": "", "start": ts("2026-12-23T14:30:00"), "end": ts("2026-12-23T15:00:00")}]
case("meeting-no-extension", "next_meeting", data=None)
case("meeting-no-calendars", "next_meeting", data={"events": [], "has_calendars": False})
case("meeting-now", "next_meeting", data={"events": EVENTS, "has_calendars": True})
case("meeting-next-12h", "next_meeting", clock_format="12h",
     data={"events": EVENTS[:3], "has_calendars": True})
case("meeting-tomorrow", "next_meeting", options={"lookahead": 24}, now="2026-12-23T16:00:00",
     data={"events": EVENTS, "has_calendars": True})
case("meeting-free", "next_meeting", options={"lookahead": 2}, now="2026-12-23T16:00:00",
     data={"events": EVENTS, "has_calendars": True})

# github
NOTES = [
    {"title": "Add rotating stacks", "repo": "brent-holden/widgetry", "type": "PullRequest",
     "reason": "review_requested", "updated": ts("2026-12-23T14:20:00"),
     "link": "https://github.com/brent-holden/widgetry/pull/42"},
    {"title": "Crash when offline", "repo": "gnome/gtk", "type": "Issue", "reason": "mention",
     "updated": ts("2026-12-21T09:00:00"), "link": ""},
    {"title": "CI failed", "repo": "", "type": "CheckSuite", "reason": "ci_activity", "updated": None, "link": ""}]
case("github-loading", "github", data=None)
case("github-no-token", "github", data={"error": "no-token"})
case("github-auth", "github", data={"error": "auth"})
case("github-list", "github", options={"count": 2},
     data={"items": NOTES, "updated_at": ts("2026-12-23T14:30:00")})
case("github-caught-up", "github", data={"items": [], "updated_at": ts("2026-12-23T14:37:00")})
# home_assistant
case("ha-no-entities", "home_assistant")
case("ha-loading", "home_assistant", options={"entities": ["sensor.outside"]}, data=None)
case("ha-unreachable", "home_assistant", options={"entities": ["sensor.outside"]}, data={"error": "unreachable"})
case("ha-states", "home_assistant",
     options={"entities": ["sensor.living_room", "light.porch", "binary_sensor.door", "sensor.humidity",
                           "lock.front", "sensor.missing"]},
     data={"states": [
         {"entity": "sensor.living_room", "name": "Living room", "state": "21.4", "unit": "°C"},
         {"entity": "light.porch", "name": "Porch light", "state": "on", "unit": ""},
         {"entity": "binary_sensor.door", "name": "", "state": "unavailable", "unit": ""},
         {"entity": "sensor.humidity", "name": "Humidity", "state": "-3", "unit": "%"},
         {"entity": "lock.front", "name": "Front door", "state": "not_home", "unit": ""},
         None]})
# pihole
case("pihole-loading", "pihole", data=None)
case("pihole-no-password", "pihole", data={"error": "no-token"})
case("pihole-enabled", "pihole", data={"summary": {"total": 48213.0, "blocked": 9102.0, "percent": 18.878,
                                                   "domains": 152340.0, "clients": 14.0},
                                       "blocking": "enabled", "updated_at": ts("2026-12-23T14:35:00")})
case("pihole-disabled-partial", "pihole", data={"summary": {"total": 12.0, "blocked": None, "percent": None,
                                                            "domains": None, "clients": 1.0},
                                                "blocking": "disabled", "updated_at": ts("2026-12-23T14:37:00")})
# syncthing
case("syncthing-loading", "syncthing", data=None)
case("syncthing-no-key", "syncthing", data={"error": "no-token"})
case("syncthing-mixed", "syncthing", data={"folders": [
    {"id": "docs", "label": "Documents", "paused": False,
     "status": {"state": "syncing", "need_bytes": 1073741824.0, "global_bytes": 5368709120.0,
                "need_items": 125.0, "errors": 0.0}},
    {"id": "photos", "label": "Photos", "paused": True},
    {"id": "music", "label": "Music", "paused": False,
     "status": {"state": "idle", "need_bytes": 0.0, "global_bytes": 2500000000.0, "need_items": 0.0,
                "errors": 0.0}},
    {"id": "code", "label": "Code", "paused": False,
     "status": {"state": "idle", "need_bytes": 0.0, "global_bytes": 10.0, "need_items": 0.0, "errors": 2.0}},
    {"id": "gone", "label": "Gone", "paused": False, "status": None},
    {"id": "scan", "label": "Scanning", "paused": False,
     "status": {"state": "scan-waiting", "need_bytes": 0.0, "global_bytes": 0.0, "need_items": 0.0,
                "errors": 0.0}}],
    "devices": 3, "connected": 2, "updated_at": ts("2026-12-23T14:36:00")})
case("syncthing-idle", "syncthing", data={"folders": [
    {"id": "docs", "label": "Documents", "paused": False,
     "status": {"state": "idle", "need_bytes": 0.0, "global_bytes": 999.0, "need_items": 0.0, "errors": 0.0}}],
    "devices": 1, "connected": 1})
# email
MAIL = {"host": "imap.example.com", "username": "me@example.com"}
case("email-unset", "email")
case("email-loading", "email", options=MAIL, data=None)
case("email-no-password", "email", options=MAIL, data={"error": "no-token"})
case("email-auth", "email", options=MAIL, data={"error": "auth"})
case("email-unread", "email", options={**MAIL, "folder": ""},
     data={"unread": 1234, "total": 56789, "updated_at": ts("2026-12-23T14:30:00")})
case("email-zero", "email", options={**MAIL, "folder": "Work"},
     data={"unread": 0, "total": 3, "updated_at": ts("2026-12-23T14:37:00")})
# packages
PARCELS = ["Boots=1Z999AA10123456784", "9400111899223397623910", "Gift=LX123456789DE", "Late=AB1234567",
           "bad entry"]
case("packages-empty", "packages")
case("packages-loading", "packages", options={"parcels": PARCELS[:1]}, data=None)
case("packages-no-key", "packages", options={"parcels": PARCELS[:1]}, data={"error": "no-token"})
case("packages-list", "packages", options={"parcels": PARCELS}, data={"parcels": [
    {"milestone": "out_for_delivery", "eta": ts("2026-12-23T20:00:00"), "event": "Out for delivery",
     "location": "Boston, MA", "event_time": ts("2026-12-23T12:05:00")},
    {"milestone": "delivered", "eta": ts("2026-12-22T12:00:00"), "event": "Delivered", "location": "",
     "event_time": ts("2026-12-22T11:00:00")},
    None,
    {"milestone": "in_transit", "eta": ts("2027-01-04T12:00:00"), "event": "Departed", "location": "",
     "event_time": None}]})
case("packages-problem", "packages", options={"parcels": ["AB1234567"]}, data={"parcels": [
    {"milestone": "exception", "eta": ts("2026-12-26T12:00:00"), "event": "Address problem", "location": "",
     "event_time": None}]})
# tasks
TASKS = [
    {"text": "Call the plumber +house", "priority": "A", "due": "2026-12-22", "done": False, "line": 1},
    {"text": "Buy wrapping paper", "priority": "", "due": None, "done": True, "line": 2},
    {"text": "Renew passport @errands", "priority": "", "due": "2026-12-23", "done": False, "line": 3},
    {"text": "Write the year-end notes", "priority": "B", "due": "2026-12-30", "done": False, "line": 4},
    {"text": "Send cards", "priority": "C", "due": None, "done": False, "line": 5},
    {"text": "Pack", "priority": "", "due": "2026-12-24", "done": False, "line": 6},
    {"text": "Plan the trip", "priority": "", "due": "2026-12-27", "done": False, "line": 7},
    {"text": "No due date", "priority": "", "due": None, "done": False, "line": 8},
    {"text": "Unprioritised", "priority": "", "due": None, "done": False, "line": 9}]
case("tasks-no-file", "tasks")
case("tasks-loading", "tasks", options={"file": "/home/me/todo.txt"}, data=None)
case("tasks-missing", "tasks", options={"file": "/home/me/todo.txt"}, data={"error": "no-file"})
case("tasks-sandboxed", "tasks", options={"file": "/home/me/todo.txt"}, data={"error": "sandboxed"})
case("tasks-list", "tasks", options={"file": "/home/me/todo.txt", "count": 10, "show_done": True},
     data={"tasks": TASKS})
case("tasks-today", "tasks", options={"file": "/t", "count": 3}, data={"tasks": TASKS[2:]})
case("tasks-nothing", "tasks", options={"file": "/t"}, data={"tasks": TASKS[1:2]})
# backup
case("backup-loading", "backup", data=None)
case("backup-none", "backup", data={"source": None})
case("backup-dejadup-ok", "backup", data={"source": "dejadup", "name": "Déjà Dup",
                                          "last": ts("2026-12-23T02:37:33"), "last_run": ts("2026-12-23T02:13:23"),
                                          "period_days": 7})
case("backup-dejadup-late-failed", "backup", clock_format="12h", options={"warn_days": 3},
     data={"source": "dejadup", "name": "Déjà Dup", "last": ts("2026-12-10T21:00:00"),
           "last_run": ts("2026-12-23T09:00:00"), "period_days": None})
case("backup-yesterday-daily", "backup", data={"source": "dejadup", "name": "Déjà Dup",
                                               "last": ts("2026-12-22T23:50:00"), "last_run": None,
                                               "period_days": 1})
case("backup-never", "backup", data={"source": "dejadup", "name": "Déjà Dup", "last": None,
                                     "last_run": ts("2026-12-23T14:00:00"), "period_days": 7})
case("backup-stamp", "backup", options={"file": "/var/backups/done"},
     data={"source": "file", "name": "done", "last": ts("2026-12-23T14:36:30"), "last_run": None,
           "period_days": None})
case("backup-missing-stamp", "backup", options={"file": "/var/backups/done"}, data={"error": "no-file"})

# pomodoro
case("pomodoro-fresh", "pomodoro")
case("pomodoro-running", "pomodoro", data={"phase": "work", "running": True, "ends_at": ts("2026-12-23T14:52:05"),
                                           "remaining": None, "round": 2})
case("pomodoro-running-12h", "pomodoro", clock_format="12h", options={"rounds": 3},
     data={"phase": "short", "running": True, "ends_at": ts("2026-12-23T14:39:00"), "remaining": None, "round": 3})
case("pomodoro-paused", "pomodoro", data={"phase": "work", "running": False, "ends_at": None,
                                          "remaining": 754.4, "round": 1})
case("pomodoro-times-up", "pomodoro", data={"phase": "long", "running": True, "ends_at": ts("2026-12-23T14:30:00"),
                                            "remaining": None, "round": 4})
case("pomodoro-ready-break", "pomodoro", options={"short_break": 10},
     data={"phase": "short", "running": False, "ends_at": None, "remaining": 600, "round": 9})
case("pomodoro-bad-state", "pomodoro", data={"phase": "nap"})
# clipboard
case("clipboard-preview", "clipboard", data=None)
case("clipboard-empty", "clipboard", data={"items": []})
case("clipboard-items", "clipboard", options={"count": 3}, data={"items": [
    {"text": "  ssh   me@example.org  ", "at": ts("2026-12-23T14:37:00")},
    {"text": "\n\nfirst line\nsecond line\r\nthird", "at": ts("2026-12-23T14:20:00")},
    {"text": "x" * 100, "at": ts("2026-12-23T12:00:00")},
    {"text": "hidden by count", "at": ts("2026-12-23T11:00:00")}]})
case("clipboard-blank", "clipboard", data={"items": [{"text": "   \t  ", "at": ts("2026-12-23T14:37:05")}]})
# photo
PHOTOS = {"directory": "/home/me/Pictures/", "names": ["b.jpg", "a.png", "Ü.webp", "c.JPEG"], "offset": 0}
case("photo-loading", "photo", data=None)
case("photo-missing", "photo", data={"error": "no-folder"})
case("photo-empty", "photo", data={"directory": "/home/me/Pictures", "names": [], "offset": 0})
case("photo-shuffle", "photo", data=PHOTOS)
case("photo-ordered-caption", "photo", options={"shuffle": False, "show_caption": True, "interval": 60},
     data={**PHOTOS, "offset": 3})
case("photo-narrow", "photo", width=180, options={"shuffle": False, "interval": 86400}, data=PHOTOS)
# radar
RADAR = {"path": "/home/me/.cache/widgetry/radar/abc-1798125600.png", "time": ts("2026-12-23T14:20:00"),
         "updated_at": ts("2026-12-23T14:30:00")}
case("radar-no-city", "radar")
case("radar-loading", "radar", options=BOS, data=None)
case("radar-offline", "radar", options={**BOS, "area": "wide"}, data={"error": "unreachable"})
case("radar-image", "radar", options={**BOS, "basemap": "light"}, data=RADAR)
case("radar-no-name", "radar", width=180, options={**BOS, "location": "", "area": "regional"}, data=RADAR)
# plugin (manifests from plugins/, checked by widgetry.plugins)
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from widgetry.plugins import validate_manifest  # noqa: E402

PLUGINS = Path(__file__).resolve().parents[2] / "plugins"


def manifest(name):
    return validate_manifest(json.loads((PLUGINS / name / "manifest.json").read_text()))


HN = manifest("hacker-news")
HITS = {"hits": [{"title": f"Story {i}", "points": 100 + i, "num_comments": i * 3, "author": f"user{i}",
                  "objectID": str(4000 + i)} for i in range(8)]}
case("plugin-unset", "plugin")
case("plugin-loading", "plugin", options={"plugin": "hacker-news"}, data=None)
case("plugin-missing", "plugin", options={"plugin": "gone"}, data={"error": "no-plugin"})
case("plugin-changed", "plugin", options={"plugin": "hacker-news"}, data={"error": "not-approved"})
case("plugin-list", "plugin", options={"plugin": "hacker-news", "settings": {"count": 3}},
     data={"manifest": HN, "json": HITS, "updated_at": ts("2026-12-23T14:30:00")})
case("plugin-list-bad-setting", "plugin", options={"plugin": "hacker-news", "settings": {"count": 99}},
     data={"manifest": HN, "json": HITS, "updated_at": ts("2026-12-23T14:30:00")})
case("plugin-list-empty", "plugin", options={"plugin": "hacker-news"},
     data={"manifest": HN, "json": {"hits": []}, "updated_at": ts("2026-12-23T14:30:00")})
case("plugin-big", "plugin", options={"plugin": "crypto-price", "settings": {"coin": "ETH", "currency": "EUR"}},
     data={"manifest": manifest("crypto-price"),
           "json": {"data": {"amount": "3141.5926", "base": "ETH", "currency": "EUR"}}, "updated_at": ts("2026-12-23T14:30:00")})
case("plugin-big-missing-field", "plugin", options={"plugin": "crypto-price"},
     data={"manifest": manifest("crypto-price"), "json": {"data": {}}, "updated_at": ts("2026-12-23T14:30:00")})
case("plugin-text-file", "plugin", options={"plugin": "status-file", "settings": {"count": 2}},
     data={"manifest": manifest("status-file"), "json": {"text": "backup ok\n\nbuild green\nmore", "lines":
           ["backup ok", "build green", "more"]}, "updated_at": ts("2026-12-23T14:30:00")})

types = {c["type"] for c in CASES}
assert len(types) == 48, sorted(types)
ids = [c["id"] for c in CASES]; assert len(ids) == len(set(ids))
json.dump({"comment": "Inputs for tests/test_golden.py. Times are naive local times in "
           "America/New_York; data uses the Python provider shapes (snake_case).",
           "cases": CASES}, open(sys.argv[1], "w"), indent=1, ensure_ascii=False)
print(len(CASES), "cases")
