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
from datetime import date, datetime, timedelta
from typing import Any

from .astro import moon_phase, sun_times
from .sources import (
    LEAGUES, TRANSIT, aqi_category, aurora_outlook, distance_km, format_coordinate,
    group_digits, host_of, pollen_level, stargazing_label,
)

TYPES = {
    "stocks", "rss", "server_status", "air_quality", "sports", "iss", "stargazing",
    "transit", "next_meeting",
}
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
               "value": prefix + group_digits(quote["price"], digits), "detail": detail}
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
