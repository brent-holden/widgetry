"""View models for the online and productivity widgets.

``cards.py`` dispatches here for every type in ``TYPES``. Each builder turns
an options dictionary plus provider data (see ``online.py``) into a model
for one of the shared layouts, mostly "list". ``gnome-extension/lib/
livecards.js`` mirrors this file and tests/test_golden.py compares them.

List rows may carry ``tone`` ("good"/"bad", colours the value) and ``link``
(an http(s) address opened when the row is clicked on the desktop).
"""

from __future__ import annotations

import math
import re
from datetime import date, datetime, timedelta
from typing import Any

from .astro import moon_phase, sun_times
from .sources import (
    LEAGUES, TRANSIT, aqi_category, aurora_outlook, distance_km, format_coordinate,
    MILESTONES, RADAR_CREDIT, file_uri, group_digits, host_of, parse_parcel, pick_photo, pollen_level,
    radar_page_url, stargazing_label,
)
from .stats import format_bytes

TYPES = {
    "stocks", "rss", "server_status", "air_quality", "sports", "iss", "stargazing",
    "transit", "next_meeting", "github", "home_assistant", "pihole", "syncthing", "email",
    "packages", "tasks", "backup", "pomodoro", "clipboard", "photo", "plugin",
    "radar",
}
MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")
MINUS = "−"


def _twelve(clock_format: str | None) -> bool:
    return clock_format == "12h"


def _hm(moment: datetime, twelve: bool) -> str:
    if twelve:
        return moment.strftime("%I:%M %p").lstrip("0")
    return moment.strftime("%H:%M")


def ago(seconds: float) -> str:
    seconds = max(0.0, seconds)
    if seconds < 90:
        return "just now"
    if seconds < 3600:
        return f"{int(seconds // 60)} min ago"
    if seconds < 86400:
        return f"{int(seconds // 3600)} h ago"
    return f"{int(seconds // 86400)} d ago"


def _age(seconds: float) -> str:
    """Compact elapsed time: "Now", "12 min", "5 h", "3 d"."""

    text = ago(seconds)
    return "Now" if text == "just now" else text.removesuffix(" ago")


def span(seconds: float) -> str:
    minutes = max(0, int(seconds // 60))
    if minutes < 60:
        return f"{minutes} min"
    hours, rest = divmod(minutes, 60)
    return f"{hours} h" if rest == 0 else f"{hours} h {rest} min"


def _signed(value: float, digits: int, suffix: str = "") -> str:
    sign = "+" if value > 0 else MINUS if value < 0 else ""
    return f"{sign}{abs(value):.{digits}f}{suffix}"


def _day_label(moment: datetime, today: date) -> str:
    delta = (moment.date() - today).days
    if delta == 0:
        return "Today"
    if delta == 1:
        return "Tomorrow"
    return moment.strftime("%a")


def _pick_city(options: dict[str, Any]) -> dict[str, Any] | None:
    if options.get("latitude") is None:
        return {"layout": "big", "value": "Pick a city", "primary": "Open Widgetry to choose a location"}
    return None


def model(kind: str, options: dict[str, Any], snapshot: dict[str, Any], history: Any,
          now: datetime, data: Any, clock_format: str | None) -> dict[str, Any]:
    return globals()[f"_model_{kind}"](options, now, data, clock_format)


# -- Stocks ------------------------------------------------------------------
def quote_symbol(symbol: str) -> str:
    """A ticker symbol for a URL path (^GSPC -> %5EGSPC)."""

    return "".join(char if char.isalnum() or char in ".-" else f"%{ord(char):02X}" for char in symbol.upper())


def _model_stocks(options, now, data, clock_format):
    if not options["symbols"]:
        return {"layout": "list", "rows": [], "empty": "Add ticker symbols in Widgetry"}
    if not data:
        return {"layout": "list", "rows": [], "empty": "Loading quotes…"}
    rows = []
    for symbol, quote in zip(options["symbols"], data.get("quotes") or []):
        if not quote:
            rows.append({"label": symbol.upper(), "value": "–", "detail": "Not found"})
            continue
        # Currency pairs (EURUSD=X) need more digits and no currency sign.
        pair = "=" in symbol
        digits = 4 if pair else 2
        prefix = "$" if quote["currency"] == "USD" and not pair and not symbol.startswith("^") else ""
        detail = ""
        tone = ""
        if quote["change"] is not None:
            detail = f"{_signed(quote['change'], digits)} ({_signed(quote['change_percent'], 2, '%')})"
            tone = "good" if quote["change"] > 0 else "bad" if quote["change"] < 0 else ""
        if quote["name"]:
            detail = f"{detail} · {quote['name']}" if detail else quote["name"]
        row = {"label": quote["symbol"] or symbol.upper(),
               "value": prefix + group_digits(quote["price"], digits), "detail": detail,
               "link": f"https://finance.yahoo.com/quote/{quote_symbol(symbol)}"}
        if tone:
            row["tone"] = tone
        rows.append(row)
    return {"layout": "list", "rows": rows, "empty": "No quotes"}


# -- RSS and Atom feeds ---------------------------------------------------------
def _model_rss(options, now, data, clock_format):
    if not options["feeds"]:
        return {"layout": "list", "rows": [], "empty": "Add a feed in Widgetry"}
    if data is None:
        return {"layout": "list", "rows": [], "empty": "Loading feeds…"}
    moment = now.timestamp()
    rows = []
    for item in data.get("items") or []:
        parts = [part for part in (item.get("source") or "",
                                   ago(moment - item["published"]) if item.get("published") else "")
                 if part]
        row = {"label": item["title"], "detail": " · ".join(parts)}
        if item.get("link"):
            row["link"] = item["link"]
        rows.append(row)
    return {"layout": "list", "rows": rows,
            "empty": "Could not read the feeds" if data.get("failed") else "No items"}


# -- Server status -----------------------------------------------------------------
def _model_server_status(options, now, data, clock_format):
    urls = options["urls"]
    if not urls:
        return {"layout": "list", "rows": [], "empty": "Add an address in Widgetry"}
    if not data:
        return {"layout": "list", "rows": [], "headline": "–", "headline_detail": "checking…", "empty": ""}
    results = data.get("results") or []
    rows = []
    up = 0
    for url, result in zip(urls, results):
        if result is None:
            rows.append({"label": host_of(url), "value": "…", "detail": "checking"})
            continue
        ok = result.get("status") is not None and 200 <= result["status"] < 400
        up += ok
        detail = f"HTTP {result['status']}" if result.get("status") is not None else result.get("error") or "No response"
        rows.append({"label": host_of(url),
                     "value": f"{result['ms']:.0f} ms" if ok and result.get("ms") is not None else "Down",
                     "detail": detail, "tone": "good" if ok else "bad", "link": url})
    checked = len([result for result in results if result is not None])
    down = checked - up
    return {
        "layout": "list", "rows": rows, "empty": "",
        "headline": "All up" if down == 0 else f"{down} down",
        "headline_detail": f"{up} of {len(urls)} responding · checked {ago(now.timestamp() - data.get('updated_at', now.timestamp()))}",
        "headline_good": down == 0 and checked > 0,
    }


# -- Air quality and pollen --------------------------------------------------------
def _model_air_quality(options, now, data, clock_format):
    missing = _pick_city(options)
    if missing:
        return missing
    if not data:
        return {"layout": "list", "rows": [], "headline": "–", "headline_detail": "loading…", "empty": ""}
    index = options["index"]
    aqi = data.get(f"{index}_aqi")
    label = "US AQI" if index == "us" else "European AQI"
    rows = []
    for key, name, digits, unit in (("pm2_5", "Fine particles (PM2.5)", 1, " µg/m³"),
                                    ("pm10", "Coarse particles (PM10)", 1, " µg/m³"),
                                    ("ozone", "Ozone", 0, " µg/m³")):
        if data.get(key) is not None:
            rows.append({"label": name, "value": f"{data[key]:.{digits}f}{unit}"})
    if options["show_pollen"]:
        for name, value in (data.get("pollen") or {}).items():
            if value is not None and value >= 1:
                rows.append({"label": f"{name.title()} pollen", "value": pollen_level(value),
                             "detail": f"{value:.0f} grains/m³"})
    good_limit = 50 if index == "us" else 20
    return {
        "layout": "list", "rows": rows, "empty": "",
        "headline": "–" if aqi is None else f"{aqi:.0f}",
        "headline_detail": f"{aqi_category(aqi, index)} · {label}",
        "headline_good": aqi is not None and aqi <= good_limit,
        "fraction": None if aqi is None else min(1.0, aqi / (300 if index == "us" else 100)),
    }


# -- Sports scores -------------------------------------------------------------------
def _model_sports(options, now, data, clock_format):
    league = LEAGUES.get(options["league"], LEAGUES["nfl"])[2]
    if data is None:
        return {"layout": "list", "rows": [], "empty": f"Loading {league} scores…"}
    teams = {team.upper() for team in options["teams"]}
    games = [game for game in data
             if not teams or game["home"].upper() in teams or game["away"].upper() in teams]
    order = {"in": 0, "pre": 1, "post": 2}
    games.sort(key=lambda game: (order[game["state"]],
                                 (game["start"] or 0) * (-1 if game["state"] == "post" else 1)))
    twelve = _twelve(clock_format)
    today = now.date()
    rows = []
    for game in games[:options["count"]]:
        label = f"{game['away']} @ {game['home']}"
        if game["state"] == "pre":
            if game["start"] is not None:
                start = datetime.fromtimestamp(game["start"])
                value = f"{_day_label(start, today)} {_hm(start, twelve)}"
            else:
                value = game["detail"]
            rows.append({"label": label, "value": value, "detail": ""})
        else:
            rows.append({"label": label, "value": f"{game['away_score']}–{game['home_score']}",
                         "detail": game["detail"]})
    empty = f"No {league} games for your teams" if teams else f"No {league} games today"
    return {"layout": "list", "rows": rows, "empty": empty}


# -- ISS and aurora ------------------------------------------------------------------
def _model_iss(options, now, data, clock_format):
    missing = _pick_city(options)
    if missing:
        return missing
    if not data:
        return {"layout": "list", "rows": [], "empty": "Looking up the ISS…"}
    rows = []
    iss = data.get("iss")
    if iss:
        distance = distance_km(options["latitude"], options["longitude"], iss["latitude"], iss["longitude"])
        detail = f"over {format_coordinate(iss['latitude'], iss['longitude'])}"
        if iss.get("velocity") is not None:
            detail += f" · {group_digits(iss['velocity'], 0)} km/h"
        rows.append({"label": "ISS", "value": f"{group_digits(distance, 0)} km away", "detail": detail})
    else:
        rows.append({"label": "ISS", "value": "–", "detail": "Position unavailable"})
    kp = data.get("kp")
    rows.append({"label": "Aurora", "value": "–" if kp is None else f"Kp {kp:.1f}",
                 "detail": aurora_outlook(kp, options["latitude"]),
                 "fraction": None if kp is None else kp / 9.0, "level": "cpu"})
    return {"layout": "list", "rows": rows, "empty": ""}


# -- Stargazing ---------------------------------------------------------------------
def _model_stargazing(options, now, data, clock_format):
    missing = _pick_city(options)
    if missing:
        return missing
    latitude, longitude = options["latitude"], options["longitude"]
    moment = now.timestamp()
    today = now.date()
    times = sun_times(today, latitude, longitude)
    if times["polar"] == "day":
        return {"layout": "list", "rows": [], "headline": "–",
                "headline_detail": "No darkness tonight (midnight sun)", "empty": ""}
    if times["polar"] == "night":
        start, end = moment, moment + 12 * 3600
    elif moment < times["sunrise"]:
        start = sun_times(today - timedelta(days=1), latitude, longitude)["sunset"] or moment
        end = times["sunrise"]
    else:
        start = times["sunset"]
        end = sun_times(today + timedelta(days=1), latitude, longitude)["sunrise"] or start + 8 * 3600
    # Astronomical darkness starts about 90 minutes after sunset.
    dark_start, dark_end = (start, end) if times["polar"] == "night" else (start + 5400, end - 5400)
    if dark_end <= dark_start:
        dark_start, dark_end = start, end
    moon = moon_phase((dark_start + dark_end) / 2)
    covers = [cover for when, cover in (data or []) if dark_start <= when <= dark_end]
    cloud = sum(covers) / len(covers) if covers else None
    twelve = _twelve(clock_format)
    rows = [
        {"label": "Clouds", "value": "–" if cloud is None else f"{cloud:.0f}%",
         "detail": "loading forecast…" if data is None else "average while dark"},
        {"label": "Moon", "value": f"{moon['illumination'] * 100:.0f}% lit", "detail": moon["name"]},
        {"label": "Darkness",
         "value": f"{_hm(datetime.fromtimestamp(dark_start), twelve)}–{_hm(datetime.fromtimestamp(dark_end), twelve)}",
         "detail": span(dark_end - dark_start)},
    ]
    if cloud is None:
        return {"layout": "list", "rows": rows, "headline": "–", "headline_detail": "tonight", "empty": ""}
    score = round(100 * (1 - cloud / 100) * (1 - 0.5 * moon["illumination"]))
    return {"layout": "list", "rows": rows, "empty": "",
            "headline": str(score), "headline_detail": f"{stargazing_label(score)} tonight",
            "headline_good": score >= 70}


# -- Transit departures ---------------------------------------------------------------
def _model_transit(options, now, data, clock_format):
    if not options["stop"]:
        return {"layout": "big", "value": "Choose a stop",
                "primary": f"Enter a {TRANSIT.get(options['provider'], 'transit')} stop ID in Widgetry"}
    if data is None:
        return {"layout": "list", "rows": [], "empty": "Loading departures…"}
    moment = now.timestamp()
    twelve = _twelve(clock_format)
    rows = []
    for departure in [item for item in data if item["time"] >= moment - 30][:options["count"]]:
        minutes = math.floor((departure["time"] - moment) / 60)
        label = departure["line"] or "Departure"
        if departure["destination"]:
            label = f"{label} → {departure['destination']}"
        detail = _hm(datetime.fromtimestamp(departure["time"]), twelve)
        row = {"label": label, "value": "now" if minutes <= 0 else f"{minutes} min"}
        if departure["cancelled"]:
            detail += " · cancelled"
            row["tone"] = "bad"
        elif departure["delay"] is not None and departure["delay"] >= 60:
            detail += f" · +{int(departure['delay'] // 60)} min late"
        elif departure["delay"] == 0:
            detail += " · on time"
        row["detail"] = detail
        rows.append(row)
    return {"layout": "list", "rows": rows, "empty": "No departures soon"}


# -- Next meeting ----------------------------------------------------------------------
def _all_day(event: dict[str, Any]) -> bool:
    return (event["end"] - event["start"]) % 86400 == 0 and \
        datetime.fromtimestamp(event["start"]).time() == datetime.min.time()


def _model_next_meeting(options, now, data, clock_format):
    if data is None:
        return {"layout": "system", "value": "–",
                "primary": "Events appear once the desktop extension is running", "secondary": ""}
    if not data.get("has_calendars", True):
        return {"layout": "system", "value": "No calendars",
                "primary": "Add a calendar in Settings → Online Accounts", "secondary": ""}
    moment = now.timestamp()
    horizon = moment + options["lookahead"] * 3600
    twelve = _twelve(clock_format)
    events = sorted((event for event in data.get("events") or []
                     if not _all_day(event) and event["end"] > moment and event["start"] < horizon),
                    key=lambda event: (event["start"], event["end"]))
    if not events:
        return {"layout": "system", "value": "Free",
                "primary": f"No meetings in the next {options['lookahead']} h", "secondary": ""}
    event = events[0]
    start, end = datetime.fromtimestamp(event["start"]), datetime.fromtimestamp(event["end"])
    times = f"{_hm(start, twelve)}–{_hm(end, twelve)}"
    title = event["summary"] or "Untitled event"
    if event["start"] <= moment:
        return {"layout": "system", "value": "Now", "primary": title,
                "secondary": f"ends in {span(event['end'] - moment)} · {times}",
                "fraction": (moment - event["start"]) / max(1.0, event["end"] - event["start"])}
    return {"layout": "system", "value": f"in {span(event['start'] - moment)}", "primary": title,
            "secondary": f"{_day_label(start, now.date())} {times}"}


# -- Shared error handling for the account widgets ------------------------------------
def _problem(data: Any, service: str, secret: str = "token") -> dict[str, Any] | None:
    """A card for provider errors (see online.py), or None when data is usable."""

    error = data.get("error") if isinstance(data, dict) else None
    if not error:
        return None
    messages = {
        "no-token": (f"Add {'an' if secret[0] in 'aeiou' else 'a'} {secret}",
                     f"Enter your {service} {secret} in Widgetry"),
        "auth": ("Sign-in failed", f"{service} did not accept the {secret}"),
        "unreachable": ("Offline", f"Can't reach {service}"),
        "bad-reply": ("Unexpected reply", f"{service} sent something Widgetry can't read"),
        "not-found": ("Not found", f"{service} doesn't know that"),
        "no-file": ("File not found", "Check the file in Widgetry"),
        "no-folder": ("Folder not found", "Check the folder in Widgetry"),
        "sandboxed": ("On the desktop", "The Flatpak preview can't read your files; the desktop card can"),
        "no-plugin": ("Plugin not installed", "Install it with widgetry plugin install"),
        "not-approved": ("Plugin changed", "Review it again with widgetry plugin update"),
        "command-not-approved": (
            "Command not approved", "Approve it with widgetry plugin approve <id>"),
        "blocked": ("Redirect blocked", "The plugin tried to leave its declared hosts"),
    }
    value, primary = messages.get(error, ("Error", f"{service} failed"))
    return {"layout": "big", "value": value, "primary": primary}


def _loading(text: str) -> dict[str, Any]:
    return {"layout": "list", "rows": [], "empty": text}


def _checked(now: datetime, data: dict[str, Any]) -> str:
    return f"checked {ago(now.timestamp() - data.get('updated_at', now.timestamp()))}"


# -- GitHub notifications -----------------------------------------------------------
def _model_github(options, now, data, clock_format):
    if data is None:
        return _loading("Loading notifications…")
    problem = _problem(data, "GitHub")
    if problem:
        return problem
    items = data.get("items") or []
    moment = now.timestamp()
    rows = []
    for item in items[:options["count"]]:
        parts = [part for part in (item["repo"], item["reason"].replace("_", " "),
                                   ago(moment - item["updated"]) if item.get("updated") else "") if part]
        row = {"label": item["title"], "detail": " · ".join(parts)}
        if item.get("link"):
            row["link"] = item["link"]
        rows.append(row)
    return {"layout": "list", "rows": rows, "empty": "", "link": "https://github.com/notifications",
            "headline": str(len(items)),
            "headline_detail": f"unread · {_checked(now, data)}" if items else f"All caught up · {_checked(now, data)}",
            "headline_good": not items}


# -- Home Assistant ----------------------------------------------------------------------
def _ha_value(state: dict[str, Any]) -> str:
    value = state["state"]
    if re.fullmatch(r"-?\d+(?:\.\d+)?", value):
        unit = state["unit"]
        return f"{value}{unit}" if unit in ("%", "°") or not unit else f"{value} {unit}"
    words = value.replace("_", " ")
    return words[:1].upper() + words[1:] if words else "–"


def _model_home_assistant(options, now, data, clock_format):
    if not options["entities"]:
        return _loading("Add entities in Widgetry")
    if data is None:
        return _loading("Connecting to Home Assistant…")
    problem = _problem(data, "Home Assistant")
    if problem:
        return problem
    rows = []
    for entity, state in zip(options["entities"], data.get("states") or []):
        if not state:
            rows.append({"label": entity, "value": "–", "detail": "Not found"})
            continue
        row = {"label": state["name"] or entity, "value": _ha_value(state)}
        if state["state"] in ("on", "open", "home", "unlocked"):
            row["tone"] = "good"
        elif state["state"] in ("unavailable", "problem"):
            row["tone"] = "bad"
        rows.append(row)
    return {"layout": "list", "rows": rows, "empty": "No entities", "link": options["url"]}


# -- Pi-hole -------------------------------------------------------------------------------
def _model_pihole(options, now, data, clock_format):
    if data is None:
        return _loading("Connecting to Pi-hole…")
    problem = _problem(data, "Pi-hole", "app password")
    if problem:
        return problem
    summary = data.get("summary") or {}
    blocking = data.get("blocking", "unknown")
    percent = summary.get("percent")

    def count(key):
        return "–" if summary.get(key) is None else group_digits(summary[key], 0)

    rows = [
        {"label": "Blocking", "value": blocking.title(),
         "tone": "good" if blocking == "enabled" else "bad"},
        {"label": "Queries today", "value": count("total")},
        {"label": "Blocked today", "value": count("blocked")},
        {"label": "Domains on blocklists", "value": count("domains")},
        {"label": "Active clients", "value": count("clients")},
    ]
    return {"layout": "list", "rows": rows, "empty": "", "link": options["url"].rstrip("/") + "/admin/",
            "headline": "–" if percent is None else f"{percent:.1f}%",
            "headline_detail": f"of queries blocked · {_checked(now, data)}",
            "headline_good": blocking == "enabled",
            "fraction": None if percent is None else min(1.0, percent / 100)}


# -- Syncthing -------------------------------------------------------------------------------
def _model_syncthing(options, now, data, clock_format):
    if data is None:
        return _loading("Connecting to Syncthing…")
    problem = _problem(data, "Syncthing", "API key")
    if problem:
        return problem
    rows = []
    syncing = errors = 0
    for folder in data.get("folders") or []:
        status = folder.get("status")
        row = {"label": folder["label"]}
        if folder["paused"]:
            row.update(value="Paused", detail="")
        elif not status:
            row.update(value="–", detail="No status")
        elif status["errors"]:
            errors += 1
            row.update(value=f"{status['errors']:.0f} errors", detail=status["state"], tone="bad")
        elif status["need_bytes"] > 0 or status["need_items"] > 0:
            syncing += 1
            done = 1 - status["need_bytes"] / status["global_bytes"] if status["global_bytes"] else 0.0
            row.update(value=f"{max(0.0, done) * 100:.0f}%",
                       detail=f"{status['state'].replace('-', ' ')} · {format_bytes(status['need_bytes'])} to go")
        elif status["state"] not in ("idle", ""):
            syncing += 1
            words = status["state"].replace("-", " ")
            row.update(value=words[:1].upper() + words[1:], detail=format_bytes(status["global_bytes"]))
        else:
            row.update(value="Up to date", detail=format_bytes(status["global_bytes"]), tone="good")
        rows.append(row)
    if errors:
        headline = f"{errors} with errors"
    elif syncing:
        headline = "Syncing"
    else:
        headline = "Up to date"
    devices = data.get("devices", 0)
    return {"layout": "list", "rows": rows, "empty": "No folders", "link": options["url"],
            "headline": headline,
            "headline_detail": f"{data.get('connected', 0)} of {devices} devices connected",
            "headline_good": not errors and not syncing}


# -- Email ------------------------------------------------------------------------------------
def _model_email(options, now, data, clock_format):
    if not options["host"] or not options["username"]:
        return {"layout": "big", "value": "Set up email", "primary": "Enter your IMAP server in Widgetry"}
    if data is None:
        return _loading("Checking mail…")
    problem = _problem(data, options["host"], "password")
    if problem:
        return problem
    unread = data.get("unread", 0)
    return {"layout": "list", "empty": "",
            "headline": group_digits(unread, 0),
            "headline_detail": f"unread in {options['folder'] or 'INBOX'} · {group_digits(data.get('total', 0), 0)} messages",
            "headline_good": unread == 0,
            "rows": [{"label": options["username"], "value": "",
                      "detail": f"{options['host']} · {_checked(now, data)}"}]}


# -- Package tracking ----------------------------------------------------------------------------
def _model_packages(options, now, data, clock_format):
    parcels = [parsed for parsed in (parse_parcel(entry) for entry in options["parcels"]) if parsed]
    if not parcels:
        return _loading("Add tracking numbers in Widgetry")
    if data is None:
        return _loading("Tracking parcels…")
    problem = _problem(data, "Ship24", "API key")
    if problem:
        return problem
    moment = now.timestamp()
    today = now.date()
    rows = []
    for (label, number), result in zip(parcels, data.get("parcels") or []):
        if not result:
            rows.append({"label": label, "value": "–", "detail": f"No updates for {number}"})
            continue
        milestone = result["milestone"]
        row = {"label": label, "value": MILESTONES[milestone],
               "link": f"https://www.ship24.com/tracking?p={number}"}
        parts = []
        if result.get("eta") and milestone != "delivered":
            parts.append(f"arrives {_when_day(datetime.fromtimestamp(result['eta']).date(), today)}")
        if result.get("location"):
            parts.append(result["location"])
        if result.get("event_time"):
            parts.append(ago(moment - result["event_time"]))
        row["detail"] = " · ".join(parts) or result.get("event") or ""
        if milestone == "delivered":
            row["tone"] = "good"
        elif milestone in ("exception", "failed_attempt"):
            row["tone"] = "bad"
        rows.append(row)
    return {"layout": "list", "rows": rows, "empty": "No parcels"}


def _short_date(day: date) -> str:
    return f"{MONTHS[day.month - 1]} {day.day}"


def _when_day(day: date, today: date) -> str:
    """"today", "tomorrow", a weekday within the week, otherwise "Dec 30"."""

    delta = (day - today).days
    if delta == 0:
        return "today"
    if delta == 1:
        return "tomorrow"
    if 1 < delta < 7:
        return day.strftime("%a")
    return _short_date(day)


# -- Tasks (todo.txt) ----------------------------------------------------------------------------
def _model_tasks(options, now, data, clock_format):
    if not options["file"]:
        return {"layout": "big", "value": "Choose a file", "primary": "Pick a todo.txt file in Widgetry"}
    if data is None:
        return _loading("Reading tasks…")
    problem = _problem(data, "todo.txt")
    if problem:
        return problem
    today = now.date()
    tasks = data.get("tasks") or []
    pending = [task for task in tasks if not task["done"]]
    pending.sort(key=lambda task: (task["due"] or "9999-99-99", task["priority"] or "[", task["line"]))
    shown = pending + ([task for task in tasks if task["done"]] if options["show_done"] else [])
    overdue = due_today = 0
    rows = []
    for task in pending:
        if task["due"]:
            try:
                delta = (date.fromisoformat(task["due"]) - today).days
            except ValueError:
                continue
            overdue += delta < 0
            due_today += delta == 0
    for task in shown[:options["count"]]:
        row = {"label": task["text"], "value": "",
               "detail": f"Priority {task['priority']}" if task["priority"] else ""}
        if task["done"]:
            row.update(value="Done", tone="good")
        elif task["due"]:
            try:
                day = date.fromisoformat(task["due"])
            except ValueError:
                day = None
            if day is not None:
                delta = (day - today).days
                if delta < 0:
                    row.update(value="Overdue", tone="bad")
                else:
                    label = _when_day(day, today)
                    row["value"] = label[:1].upper() + label[1:]
        rows.append(row)
    if overdue:
        detail = f"{overdue} overdue"
    elif due_today:
        detail = f"{due_today} due today"
    else:
        detail = "nothing due today"
    return {"layout": "list", "rows": rows, "empty": "Nothing to do", "link": file_uri(options["file"]),
            "headline": str(len(pending)), "headline_detail": f"open · {detail}",
            "headline_good": not overdue}


# -- Backup status ------------------------------------------------------------------------------------
def _model_backup(options, now, data, clock_format):
    if data is None:
        return _loading("Looking for backups…")
    problem = _problem(data, "the backup")
    if problem:
        return problem
    if data.get("source") is None:
        return {"layout": "big", "value": "No backups",
                "primary": "Set up Déjà Dup, or choose a stamp file in Widgetry"}
    moment = now.timestamp()
    last = data.get("last")
    warn = options["warn_days"] * 86400
    twelve = _twelve(clock_format)
    rows = []
    if last is not None:
        when = datetime.fromtimestamp(last)
        recent = (now.date() - when.date()).days < 2
        day = ("Yesterday" if when.date() < now.date() else "Today") if recent else _short_date(when.date())
        rows.append({"label": "Last backup", "value": f"{day} {_hm(when, twelve)}",
                     "detail": data.get("name", "")})
    else:
        rows.append({"label": "Last backup", "value": "Never", "detail": data.get("name", ""), "tone": "bad"})
    if data.get("last_run") is not None and (last is None or data["last_run"] > last + 60):
        rows.append({"label": "Last attempt", "value": ago(moment - data["last_run"]),
                     "detail": "did not finish", "tone": "bad"})
    period = data.get("period_days")
    if period:
        rows.append({"label": "Schedule", "value": f"every {period} days" if period != 1 else "daily"})
    elif data.get("source") == "dejadup":
        rows.append({"label": "Schedule", "value": "Manual", "detail": "automatic backups are off"})
    late = last is None or moment - last > warn
    link = {"link": "app:org.gnome.DejaDup"} if data.get("source") == "dejadup" else {}
    return {"layout": "list", "rows": rows, "empty": "", **link,
            "headline": "Never" if last is None else _age(moment - last),
            "headline_detail": f"since the last backup · warn after {options['warn_days']} d" if last is not None else "no backup yet",
            "headline_good": not late,
            "fraction": None if last is None else min(1.0, (moment - last) / warn)}


# -- Pomodoro --------------------------------------------------------------------------
PHASES = {"work": "Focus", "short": "Short break", "long": "Long break"}


def pomodoro_durations(options: dict[str, Any]) -> dict[str, int]:
    return {"work": options["work"] * 60, "short": options["short_break"] * 60,
            "long": options["long_break"] * 60}


def _clock(seconds: int) -> str:
    return f"{seconds // 60}:{seconds % 60:02d}"


def _model_pomodoro(options, now, data, clock_format):
    durations = pomodoro_durations(options)
    state = data if isinstance(data, dict) and data.get("phase") in PHASES else {}
    phase = state.get("phase", "work")
    running = state.get("running") is True and isinstance(state.get("ends_at"), (int, float))
    round_ = min(max(1, int(state.get("round") or 1)), options["rounds"])
    total = durations[phase]
    if running:
        left = max(0.0, state["ends_at"] - now.timestamp())
    else:
        remaining = state.get("remaining")
        left = total if not isinstance(remaining, (int, float)) else max(0.0, min(total, remaining))
    seconds = math.ceil(left)
    count = f"Round {round_} of {options['rounds']}"
    if running and seconds == 0:
        secondary = f"{count} · time's up"
    elif running:
        secondary = f"{count} · ends {_hm(datetime.fromtimestamp(state['ends_at']), _twelve(clock_format))}"
    elif seconds < total:
        secondary = f"{count} · paused"
    else:
        secondary = f"{count} · ready"
    return {
        "layout": "timer", "value": _clock(seconds), "primary": PHASES[phase], "phase": phase,
        "secondary": secondary, "fraction": 1 - left / total if total else 0.0,
        "buttons": [{"id": "toggle", "label": "Pause" if running else "Start", "primary": True},
                    {"id": "skip", "label": "Skip"}, {"id": "reset", "label": "Reset"}],
    }


# -- Clipboard history ------------------------------------------------------------------
def clipboard_label(text: str) -> tuple[str, int]:
    """The first non-blank line, whitespace collapsed (at most 80 characters), and the line count."""

    lines = [line for line in text.splitlines() if line.strip()]
    first = " ".join(lines[0].split()) if lines else ""
    return (first[:79] + "…" if len(first) > 80 else first), len(lines)


def _model_clipboard(options, now, data, clock_format):
    if data is None:
        return {"layout": "list", "rows": [], "empty": "Copied text appears here on the desktop"}
    moment = now.timestamp()
    items = (data.get("items") or [])[:options["count"]]
    rows = []
    for index, item in enumerate(items):
        label, lines = clipboard_label(item["text"])
        parts = ([f"{lines} lines"] if lines > 1 else []) + [ago(moment - item["at"])]
        rows.append({"label": label or "(blank)", "detail": " · ".join(parts), "action": f"copy:{index}"})
    model = {"layout": "list", "rows": rows, "empty": "Nothing copied yet"}
    if rows:
        model["buttons"] = [{"id": "clear", "label": "Clear history"}]
    return model


# -- Photo frame --------------------------------------------------------------------------
def photo_path(options: dict[str, Any], data: Any, moment: float) -> str | None:
    """The picture to show now: the folder's names rotate every `interval` seconds."""

    if not isinstance(data, dict) or not data.get("names"):
        return None
    cycle = int(moment // options["interval"]) + int(data.get("offset") or 0)
    name = pick_photo(data["names"], cycle, options["shuffle"])
    return f"{data['directory'].rstrip('/')}/{name}" if name else None


def _model_photo(options, now, data, clock_format):
    if data is None:
        return {"layout": "photo", "art_path": None, "value": "Loading pictures…", "caption": ""}
    problem = _problem(data, "the picture folder")
    if problem:
        return problem
    path = photo_path(options, data, now.timestamp())
    if path is None:
        return {"layout": "big", "value": "No pictures",
                "primary": f"Add JPEG, PNG or WebP files to {data.get('directory') or 'the folder'}"}
    name = path.rsplit("/", 1)[-1]
    stem = name.rsplit(".", 1)[0] if "." in name else name
    return {"layout": "photo", "art_path": path, "value": name,
            "caption": stem if options["show_caption"] else "", "next": True}


# -- Rain radar ------------------------------------------------------------------------
def _model_radar(options, now, data, clock_format):
    missing = _pick_city(options)
    if missing:
        return missing
    location = options["location"] or "Rain radar"
    link = radar_page_url(options["latitude"], options["longitude"], options["area"])
    if data is None:
        return {"layout": "photo", "art_path": None, "value": "Loading radar…", "caption": location,
                "link": link}
    problem = _problem(data, "RainViewer")
    if problem:
        return {**problem, "link": link}
    moment = now.timestamp()
    return {"layout": "photo", "art_path": data.get("path"), "value": "Radar unavailable",
            "caption": f"{location} · {ago(moment - data.get('time', moment))}",
            "marker": True, "credit": RADAR_CREDIT, "link": link}


# -- Community widgets -------------------------------------------------------
def _model_plugin(options, now, data, clock_format):
    if not options["plugin"]:
        return {"layout": "big", "value": "Choose a plugin", "primary": "Pick an installed plugin in Widgetry"}
    if data is None:
        return _loading("Loading…")
    problem = _problem(data, "the plugin's service")
    if problem:
        return problem
    from .plugins import plugin_model

    return plugin_model(data["manifest"], data.get("json"), options["settings"])
