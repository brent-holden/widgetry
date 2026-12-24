"""Pure parsers and URL builders for the online widgets.

Nothing here touches the network or the file system: ``online.py`` fetches,
these functions turn the replies into small, plain dictionaries, and
``livecards.py`` turns those into view models. ``gnome-extension/lib/
sources.js`` is a line-for-line port; tests/test_sources.py runs both on the
same fixtures and requires identical results.

Every parser accepts anything (a reply can be truncated, an error page, or
hostile) and returns ``None`` or an empty result rather than raising.
"""

from __future__ import annotations

import calendar
import json
import math
import re
from typing import Any
from urllib.parse import quote

MAX_ITEMS = 50
MAX_TEXT = 300

# -- Small helpers ---------------------------------------------------------


def number(value: Any) -> float | None:
    """A finite float from a JSON number or numeric string, else None."""

    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        result = float(value)
    elif isinstance(value, str) and re.fullmatch(r"\s*-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?\s*", value):
        result = float(value)
    else:
        return None
    return result if math.isfinite(result) else None


def text(value: Any, maximum: int = MAX_TEXT) -> str:
    if not isinstance(value, str):
        return ""
    cleaned = re.sub(r"\s+", " ", value).strip()
    return cleaned[:maximum]


def group_digits(value: float, digits: int = 0) -> str:
    """``f"{value:,.{digits}f}"`` (thousands separators), portable to JS."""

    formatted = f"{abs(value):.{digits}f}"
    whole, _, fraction = formatted.partition(".")
    groups = []
    while len(whole) > 3:
        groups.insert(0, whole[-3:])
        whole = whole[:-3]
    groups.insert(0, whole)
    result = ",".join(groups) + (f".{fraction}" if fraction else "")
    return f"-{result}" if value < 0 and float(formatted) != 0 else result


def is_http_url(value: Any) -> bool:
    return isinstance(value, str) and bool(re.fullmatch(r"https?://[^\s\x00-\x1f\x7f]{1,490}", value))


def host_of(url: str) -> str:
    match = re.match(r"https?://([^/?#]+)", url or "")
    if not match:
        return url or ""
    host = match.group(1).rsplit("@", 1)[-1]
    return host


def hostname_of(url: str) -> str:
    """The host without port or brackets: "127.0.0.1", "::1", "nas.lan"."""

    host = host_of(url)
    if host.startswith("["):
        return host[1:host.find("]")] if "]" in host else host
    return host.rsplit(":", 1)[0] if host.count(":") == 1 else host


_MONTHS = {name: index for index, name in enumerate(
    ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"), 1)}
_ZONES = {"gmt": 0, "ut": 0, "utc": 0, "z": 0, "est": -5, "edt": -4, "cst": -6, "cdt": -5,
          "mst": -7, "mdt": -6, "pst": -8, "pdt": -7}
_ISO_RE = re.compile(
    r"(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?\s*(Z|[+-]\d{2}:?\d{2})?",
    re.IGNORECASE)
_RFC822_RE = re.compile(
    r"(\d{1,2})\s+([A-Za-z]{3})[A-Za-z]*\s+(\d{2,4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([+-]\d{4}|[A-Za-z]{1,3})?")


def _offset_minutes(zone: str | None) -> int:
    if not zone:
        return 0
    if zone[0] in "+-":
        digits = zone[1:].replace(":", "")
        if len(digits) != 4 or not digits.isdigit():
            return 0
        minutes = int(digits[:2]) * 60 + int(digits[2:])
        return -minutes if zone[0] == "-" else minutes
    return _ZONES.get(zone.lower(), 0) * 60


def _epoch(year: int, month: int, day: int, hour: int, minute: int, second: int,
           offset: int) -> float | None:
    if not (1 <= month <= 12 and 1 <= day <= 31 and hour <= 23 and minute <= 59 and second <= 60):
        return None
    return float(calendar.timegm((year, month, day, hour, minute, second, 0, 0, 0)) - offset * 60)


def parse_date(value: Any) -> float | None:
    """Epoch seconds from an ISO 8601 or RFC 822 date (no zone means UTC)."""

    if not isinstance(value, str):
        return None
    value = value.strip()
    match = _ISO_RE.match(value)
    if match:
        year, month, day = (int(part) for part in match.group(1, 2, 3))
        hour, minute, second = (int(part or 0) for part in match.group(4, 5, 6))
        return _epoch(year, month, day, hour, minute, second, _offset_minutes(match.group(7)))
    match = _RFC822_RE.search(value)
    if match:
        month = _MONTHS.get(match.group(2).lower())
        if month is None:
            return None
        year = int(match.group(3))
        if year < 100:
            year += 2000 if year < 70 else 1900
        return _epoch(year, month, int(match.group(1)), int(match.group(4)), int(match.group(5)),
                      int(match.group(6) or 0), _offset_minutes(match.group(7)))
    return None


def _json(raw: Any) -> Any:
    if isinstance(raw, (bytes, bytearray)):
        raw = bytes(raw).decode("utf-8", "replace")
    if isinstance(raw, str):
        try:
            return json.loads(raw)
        except ValueError:
            return None
    return raw


# -- Stocks (Yahoo Finance chart API, no key) -------------------------------
SYMBOL_RE = re.compile(r"^[A-Za-z0-9^.=\-]{1,16}$")


def stock_url(symbol: str) -> str:
    return f"https://query1.finance.yahoo.com/v8/finance/chart/{quote(symbol, safe='')}?range=1d&interval=1d"


def parse_stock(raw: Any) -> dict[str, Any] | None:
    data = _json(raw)
    try:
        meta = data["chart"]["result"][0]["meta"]
    except (KeyError, IndexError, TypeError):
        return None
    if not isinstance(meta, dict):
        return None
    price = number(meta.get("regularMarketPrice"))
    previous = number(meta.get("chartPreviousClose"))
    if previous is None:
        previous = number(meta.get("previousClose"))
    if price is None:
        return None
    change = price - previous if previous else None
    return {
        "symbol": text(meta.get("symbol"), 16),
        "name": text(meta.get("shortName") or meta.get("longName"), 80),
        "currency": text(meta.get("currency"), 8),
        "price": price,
        "change": change,
        "change_percent": change / previous * 100 if change is not None else None,
    }


# -- RSS and Atom -----------------------------------------------------------
_ENTITIES = {"amp": "&", "lt": "<", "gt": ">", "quot": '"', "apos": "'", "nbsp": " "}


def _entity(match: re.Match) -> str:
    name = match.group(1)
    if name.startswith("#"):
        try:
            code = int(name[2:], 16) if name[1:2] in ("x", "X") else int(name[1:])
            return chr(code) if 0 < code < 0x110000 and not 0xD800 <= code <= 0xDFFF else ""
        except ValueError:
            return ""
    return _ENTITIES.get(name.lower(), match.group(0))


def xml_text(fragment: str | None) -> str:
    """Element content as plain text: CDATA kept, tags dropped, entities decoded."""

    if not fragment:
        return ""
    # CDATA usually holds HTML itself, so both kinds of part lose their tags
    # before entities are decoded (an escaped "&lt;b&gt;" stays visible).
    parts = re.split(r"<!\[CDATA\[(.*?)\]\]>", fragment, flags=re.S)
    return text("".join(
        re.sub(r"&(#?[A-Za-z0-9]{1,8});", _entity, re.sub(r"<[^>]*>", " ", part)) for part in parts))


def _element(block: str, names: tuple[str, ...]) -> str | None:
    for name in names:
        match = re.search(rf"<{name}\b[^>]*>(.*?)</{name}\s*>", block, re.S | re.I)
        if match:
            return match.group(1)
    return None


def _atom_link(block: str) -> str:
    fallback = ""
    for tag in re.findall(r"<link\b[^>]*>", block, re.I):
        href = re.search(r"""\bhref\s*=\s*["']([^"']*)["']""", tag, re.I)
        if not href:
            continue
        rel = re.search(r"""\brel\s*=\s*["']([^"']*)["']""", tag, re.I)
        url = xml_text(href.group(1))
        if not rel or rel.group(1).lower() == "alternate":
            return url
        fallback = fallback or url
    return fallback


def parse_feed(raw: Any) -> dict[str, Any] | None:
    if isinstance(raw, (bytes, bytearray)):
        raw = bytes(raw).decode("utf-8", "replace")
    if not isinstance(raw, str) or "<" not in raw:
        return None
    atom = re.search(r"<feed\b", raw, re.I) is not None and re.search(r"<item\b", raw, re.I) is None
    tag = "entry" if atom else "item"
    first = re.search(rf"<{tag}\b", raw, re.I)
    head = raw[:first.start()] if first else raw
    title = xml_text(_element(head, ("title",)))
    items = []
    for block in re.findall(rf"<{tag}\b[^>]*>(.*?)</{tag}\s*>", raw, re.S | re.I)[:MAX_ITEMS]:
        link = _atom_link(block) if atom else xml_text(_element(block, ("link",)))
        if not link:
            guid = xml_text(_element(block, ("guid",)))
            link = guid if is_http_url(guid) else ""
        date = _element(block, ("published", "updated", "pubDate", "dc:date"))
        items.append({
            "title": xml_text(_element(block, ("title",))) or "Untitled",
            "link": link if is_http_url(link) else "",
            "published": parse_date(xml_text(date)) if date else None,
        })
    return {"title": title, "items": items}


def merge_feeds(feeds: list[dict[str, Any] | None], count: int) -> list[dict[str, Any]]:
    """The newest ``count`` items across feeds (undated items last)."""

    merged = []
    for order, feed in enumerate(feeds):
        if not feed:
            continue
        for index, item in enumerate(feed["items"]):
            merged.append({**item, "source": feed["title"], "_order": (order, index)})
    merged.sort(key=lambda item: (item["published"] is None, -(item["published"] or 0), item["_order"]))
    return [{key: value for key, value in item.items() if key != "_order"} for item in merged[:count]]


# -- Air quality and pollen (Open-Meteo, no key) ------------------------------
POLLEN = ("grass", "birch", "alder", "ragweed", "mugwort", "olive")


def air_quality_url(latitude: float, longitude: float) -> str:
    fields = ["us_aqi", "european_aqi", "pm2_5", "pm10", "ozone",
              *(f"{name}_pollen" for name in POLLEN)]
    return ("https://air-quality-api.open-meteo.com/v1/air-quality"
            f"?latitude={latitude:.4f}&longitude={longitude:.4f}"
            f"&current={','.join(fields)}&timezone=auto")


def parse_air_quality(raw: Any) -> dict[str, Any] | None:
    data = _json(raw)
    current = data.get("current") if isinstance(data, dict) else None
    if not isinstance(current, dict):
        return None
    result = {key: number(current.get(key)) for key in ("us_aqi", "european_aqi", "pm2_5", "pm10", "ozone")}
    result["pollen"] = {name: number(current.get(f"{name}_pollen")) for name in POLLEN}
    if all(value is None for key, value in result.items() if key != "pollen"):
        return None
    return result


def aqi_category(value: float | None, index: str) -> str:
    if value is None:
        return "No data"
    if index == "european":
        bands = ((20, "Good"), (40, "Fair"), (60, "Moderate"), (80, "Poor"), (100, "Very poor"))
        fallback = "Extremely poor"
    else:
        bands = ((50, "Good"), (100, "Moderate"), (150, "Unhealthy for sensitive groups"),
                 (200, "Unhealthy"), (300, "Very unhealthy"))
        fallback = "Hazardous"
    for limit, label in bands:
        if value <= limit:
            return label
    return fallback


def pollen_level(value: float | None) -> str:
    if value is None:
        return ""
    if value < 1:
        return "None"
    if value < 10:
        return "Low"
    if value < 50:
        return "Moderate"
    if value < 200:
        return "High"
    return "Very high"


# -- Sports scores (ESPN's public scoreboard) ---------------------------------
LEAGUES = {
    "nfl": ("football", "nfl", "NFL"),
    "ncaaf": ("football", "college-football", "College football"),
    "nba": ("basketball", "nba", "NBA"),
    "wnba": ("basketball", "wnba", "WNBA"),
    "ncaab": ("basketball", "mens-college-basketball", "College basketball"),
    "mlb": ("baseball", "mlb", "MLB"),
    "nhl": ("hockey", "nhl", "NHL"),
    "mls": ("soccer", "usa.1", "MLS"),
    "epl": ("soccer", "eng.1", "Premier League"),
}
TEAM_RE = re.compile(r"^[A-Za-z0-9]{1,6}$")


def scoreboard_url(league: str) -> str:
    sport, name, _label = LEAGUES.get(league, LEAGUES["nfl"])
    return f"https://site.api.espn.com/apis/site/v2/sports/{sport}/{name}/scoreboard"


def parse_scoreboard(raw: Any) -> list[dict[str, Any]] | None:
    data = _json(raw)
    events = data.get("events") if isinstance(data, dict) else None
    if not isinstance(events, list):
        return None
    games = []
    for event in events[:MAX_ITEMS]:
        try:
            competitors = event["competitions"][0]["competitors"]
            status = event["status"]["type"]
        except (KeyError, IndexError, TypeError):
            continue
        sides = {}
        for competitor in competitors if isinstance(competitors, list) else []:
            if not isinstance(competitor, dict) or competitor.get("homeAway") not in ("home", "away"):
                continue
            team = competitor.get("team") if isinstance(competitor.get("team"), dict) else {}
            sides[competitor["homeAway"]] = {
                "team": text(team.get("abbreviation"), 8) or text(team.get("shortDisplayName"), 20),
                "score": text(competitor.get("score"), 6) if not isinstance(competitor.get("score"), dict)
                else text(competitor["score"].get("displayValue"), 6),
            }
        if len(sides) != 2 or not isinstance(status, dict):
            continue
        state = status.get("state") if status.get("state") in ("pre", "in", "post") else "pre"
        games.append({
            "home": sides["home"]["team"], "away": sides["away"]["team"],
            "home_score": sides["home"]["score"], "away_score": sides["away"]["score"],
            "state": state, "detail": text(status.get("shortDetail") or status.get("detail"), 40),
            "start": parse_date(event.get("date")),
        })
    return games


# -- ISS and aurora --------------------------------------------------------
ISS_URL = "https://api.wheretheiss.at/v1/satellites/25544"
KP_URL = "https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json"


def parse_iss(raw: Any) -> dict[str, Any] | None:
    data = _json(raw)
    if not isinstance(data, dict):
        return None
    result = {key: number(data.get(key)) for key in ("latitude", "longitude", "altitude", "velocity")}
    if result["latitude"] is None or result["longitude"] is None:
        return None
    result["visibility"] = text(data.get("visibility"), 20)
    return result


def parse_kp(raw: Any) -> float | None:
    """The latest planetary K index (rows may be lists with a header, or objects)."""

    data = _json(raw)
    if not isinstance(data, list):
        return None
    for row in reversed(data):
        if isinstance(row, list) and len(row) > 1:
            value = number(row[1])
        elif isinstance(row, dict):
            value = number(row.get("Kp", row.get("kp_index", row.get("kp"))))
        else:
            value = None
        if value is not None and 0 <= value <= 9:
            return value
    return None


def distance_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    dphi = phi2 - phi1
    dlam = math.radians(lon2 - lon1)
    a = math.sin(dphi / 2) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(dlam / 2) ** 2
    return 6371.0 * 2 * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1 - a)))


def aurora_outlook(kp: float | None, latitude: float) -> str:
    """A rough chance of seeing aurora, from the Kp index and |latitude|.

    The auroral oval reaches about 66° at Kp 0 and moves ~2.5° toward the
    equator per Kp step; it is visible on the horizon ~5° beyond that.
    """

    if kp is None:
        return "No space weather data"
    overhead = 66.0 - 2.5 * kp
    where = abs(latitude)
    if where >= overhead:
        return "Likely overhead when dark"
    if where >= overhead - 5:
        return "Possible low on the horizon"
    return "Unlikely at your latitude"


def format_coordinate(latitude: float, longitude: float) -> str:
    ns = "N" if latitude >= 0 else "S"
    ew = "E" if longitude >= 0 else "W"
    return f"{abs(latitude):.1f}°{ns} {abs(longitude):.1f}°{ew}"


# -- Stargazing (Open-Meteo cloud cover) ----------------------------------------
def clouds_url(latitude: float, longitude: float) -> str:
    return ("https://api.open-meteo.com/v1/forecast"
            f"?latitude={latitude:.4f}&longitude={longitude:.4f}"
            "&hourly=cloud_cover&forecast_days=2&timeformat=unixtime&timezone=auto")


def parse_clouds(raw: Any) -> list[list[float]] | None:
    data = _json(raw)
    hourly = data.get("hourly") if isinstance(data, dict) else None
    if not isinstance(hourly, dict):
        return None
    times, covers = hourly.get("time"), hourly.get("cloud_cover")
    if not isinstance(times, list) or not isinstance(covers, list):
        return None
    pairs = []
    for moment, cover in zip(times[:96], covers[:96]):
        moment, cover = number(moment), number(cover)
        if moment is not None and cover is not None:
            pairs.append([moment, max(0.0, min(100.0, cover))])
    return pairs


def stargazing_label(score: int) -> str:
    if score >= 70:
        return "Excellent"
    if score >= 50:
        return "Good"
    if score >= 30:
        return "Fair"
    return "Poor"


# -- Transit departures -------------------------------------------------------
STOP_RE = re.compile(r"^[A-Za-z0-9:_.\-]{1,100}$")
TRANSIT = {"mbta": "MBTA (Boston)", "tfl": "TfL (London)", "transitous": "Transitous"}


def transit_url(provider: str, stop: str) -> str:
    stop = quote(stop, safe="")
    if provider == "tfl":
        return f"https://api.tfl.gov.uk/StopPoint/{stop}/Arrivals"
    if provider == "transitous":
        return f"https://api.transitous.org/api/v1/stoptimes?stopId={stop}&n=20"
    return (f"https://api-v3.mbta.com/predictions?filter%5Bstop%5D={stop}"
            "&sort=departure_time&include=route,trip&page%5Blimit%5D=20")


def parse_transit(provider: str, raw: Any) -> list[dict[str, Any]] | None:
    data = _json(raw)
    departures = []
    if provider == "tfl":
        if not isinstance(data, list):
            return None
        for item in data[:MAX_ITEMS]:
            if not isinstance(item, dict):
                continue
            when = parse_date(item.get("expectedArrival"))
            if when is None:
                continue
            departures.append({"line": text(item.get("lineName"), 30),
                               "destination": text(item.get("destinationName"), 60),
                               "time": when, "delay": None, "cancelled": False})
    elif provider == "transitous":
        items = data.get("stopTimes") if isinstance(data, dict) else None
        if not isinstance(items, list):
            return None
        for item in items[:MAX_ITEMS]:
            place = item.get("place") if isinstance(item, dict) else None
            if not isinstance(place, dict):
                continue
            when = parse_date(place.get("departure"))
            if when is None:
                continue
            planned = parse_date(place.get("scheduledDeparture"))
            delay = when - planned if item.get("realTime") is True and planned is not None else None
            departures.append({"line": text(item.get("displayName") or item.get("routeShortName"), 30),
                               "destination": text(item.get("headsign"), 60),
                               "time": when, "delay": delay,
                               "cancelled": item.get("cancelled") is True or item.get("tripCancelled") is True})
    else:
        if not isinstance(data, dict) or not isinstance(data.get("data"), list):
            return None
        included = {}
        for item in data.get("included") or []:
            if isinstance(item, dict) and isinstance(item.get("attributes"), dict):
                included[(item.get("type"), item.get("id"))] = item["attributes"]
        for item in data["data"][:MAX_ITEMS]:
            if not isinstance(item, dict) or not isinstance(item.get("attributes"), dict):
                continue
            attributes = item["attributes"]
            when = parse_date(attributes.get("departure_time"))
            if when is None:
                continue
            relations = item.get("relationships") if isinstance(item.get("relationships"), dict) else {}

            def related(name: str) -> dict[str, Any]:
                link = relations.get(name)
                ref = link.get("data") if isinstance(link, dict) else None
                if not isinstance(ref, dict):
                    return {}
                return included.get((name, ref.get("id")), {"short_name": ref.get("id")})

            route, trip = related("route"), related("trip")
            departures.append({
                "line": text(route.get("short_name") or route.get("long_name"), 30),
                "destination": text(trip.get("headsign"), 60),
                "time": when, "delay": None,
                "cancelled": attributes.get("schedule_relationship") == "CANCELLED",
            })
    departures.sort(key=lambda item: item["time"])
    return departures


# -- GitHub notifications ------------------------------------------------------
GITHUB_API = "https://api.github.com"


def github_url(participating: bool) -> str:
    return f"{GITHUB_API}/notifications?participating={'true' if participating else 'false'}&per_page=50"


def github_html_url(api_url: Any, repo: str) -> str:
    """The web page for a notification subject (API URLs are not browsable)."""

    match = re.fullmatch(r"https://api\.github\.com/repos/([^/]+/[^/]+)/(pulls|issues|commits|releases)/([^/?#]+)",
                         api_url or "") if isinstance(api_url, str) else None
    if match:
        kind = {"pulls": "pull", "issues": "issues", "commits": "commit", "releases": "releases"}[match.group(2)]
        return f"https://github.com/{match.group(1)}/{kind}/{match.group(3)}"
    return f"https://github.com/{repo}" if re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", repo or "") else ""


def parse_github_notifications(raw: Any) -> list[dict[str, Any]] | None:
    data = _json(raw)
    if not isinstance(data, list):
        return None
    items = []
    for item in data[:MAX_ITEMS]:
        if not isinstance(item, dict) or not isinstance(item.get("subject"), dict):
            continue
        subject = item["subject"]
        repository = item.get("repository") if isinstance(item.get("repository"), dict) else {}
        repo = text(repository.get("full_name"), 100)
        items.append({
            "title": text(subject.get("title")) or "Notification",
            "repo": repo,
            "type": text(subject.get("type"), 30),
            "reason": text(item.get("reason"), 30),
            "updated": parse_date(item.get("updated_at")),
            "link": github_html_url(subject.get("url"), repo),
        })
    return items


# -- Home Assistant ------------------------------------------------------------
ENTITY_RE = re.compile(r"^[a-z_]{1,32}\.[a-z0-9_]{1,64}$")


def ha_state_url(base: str, entity: str) -> str:
    return f"{base.rstrip('/')}/api/states/{entity}"


def parse_ha_state(raw: Any) -> dict[str, Any] | None:
    data = _json(raw)
    if not isinstance(data, dict) or not isinstance(data.get("entity_id"), str):
        return None
    attributes = data.get("attributes") if isinstance(data.get("attributes"), dict) else {}
    return {
        "entity": text(data["entity_id"], 100),
        "name": text(attributes.get("friendly_name"), 80),
        "state": text(data.get("state"), 40) if not isinstance(data.get("state"), bool) else "",
        "unit": text(attributes.get("unit_of_measurement"), 12),
    }


# -- Pi-hole (version 6 API) ---------------------------------------------------
def parse_pihole_auth(raw: Any) -> str | None:
    data = _json(raw)
    session = data.get("session") if isinstance(data, dict) else None
    if not isinstance(session, dict) or session.get("valid") is not True:
        return None
    sid = session.get("sid")
    return sid if isinstance(sid, str) and re.fullmatch(r"[A-Za-z0-9+/=_-]{1,200}", sid) else None


def parse_pihole_summary(raw: Any) -> dict[str, Any] | None:
    data = _json(raw)
    if not isinstance(data, dict) or not isinstance(data.get("queries"), dict):
        return None
    queries = data["queries"]
    gravity = data.get("gravity") if isinstance(data.get("gravity"), dict) else {}
    clients = data.get("clients") if isinstance(data.get("clients"), dict) else {}
    return {
        "total": number(queries.get("total")),
        "blocked": number(queries.get("blocked")),
        "percent": number(queries.get("percent_blocked")),
        "domains": number(gravity.get("domains_being_blocked")),
        "clients": number(clients.get("active")),
    }


def parse_pihole_blocking(raw: Any) -> str:
    data = _json(raw)
    value = data.get("blocking") if isinstance(data, dict) else None
    return value if value in ("enabled", "disabled", "failed", "unknown") else "unknown"


# -- Syncthing -------------------------------------------------------------------
def syncthing_api_key(config_xml: Any) -> str | None:
    if not isinstance(config_xml, str):
        return None
    match = re.search(r"<apikey>\s*([A-Za-z0-9_-]{8,128})\s*</apikey>", config_xml)
    return match.group(1) if match else None


def parse_syncthing_folders(raw: Any) -> list[dict[str, Any]] | None:
    data = _json(raw)
    if not isinstance(data, list):
        return None
    folders = []
    for item in data[:20]:
        if isinstance(item, dict) and isinstance(item.get("id"), str):
            folders.append({"id": text(item["id"], 64), "label": text(item.get("label"), 60) or text(item["id"], 60),
                            "paused": item.get("paused") is True})
    return folders


def parse_syncthing_status(raw: Any) -> dict[str, Any] | None:
    data = _json(raw)
    if not isinstance(data, dict) or not isinstance(data.get("state"), str):
        return None
    return {
        "state": text(data["state"], 30),
        "need_bytes": number(data.get("needBytes")) or 0.0,
        "global_bytes": number(data.get("globalBytes")) or 0.0,
        "need_items": number(data.get("needTotalItems")) or 0.0,
        "errors": (number(data.get("errors")) or 0.0) + (number(data.get("pullErrors")) or 0.0),
    }


def parse_syncthing_connections(raw: Any, my_id: str | None = None) -> dict[str, int] | None:
    data = _json(raw)
    connections = data.get("connections") if isinstance(data, dict) else None
    if not isinstance(connections, dict):
        return None
    devices = [value for key, value in connections.items() if key != my_id and isinstance(value, dict)]
    return {"devices": len(devices), "connected": sum(1 for value in devices if value.get("connected") is True)}


def parse_syncthing_my_id(raw: Any) -> str | None:
    data = _json(raw)
    value = data.get("myID") if isinstance(data, dict) else None
    return value if isinstance(value, str) and re.fullmatch(r"[A-Z0-9-]{10,80}", value) else None


# -- Backup (Déjà Dup settings) ---------------------------------------------------------
def deja_dup_state(last_backup: Any, last_run: Any, periodic: Any, period: Any) -> dict[str, Any]:
    days = period if isinstance(period, int) and not isinstance(period, bool) and period > 0 else None
    return {
        "source": "dejadup", "name": "Déjà Dup",
        "last": parse_date(last_backup) if last_backup else None,
        "last_run": parse_date(last_run) if last_run else None,
        "period_days": days if periodic is True else None,
    }


# -- IMAP ----------------------------------------------------------------------------
def imap_quote(value: str) -> str:
    return '"' + value.replace("\\", "\\\\").replace('"', '\\"') + '"'


def parse_imap_status(line: Any) -> dict[str, int] | None:
    """``* STATUS "INBOX" (MESSAGES 231 UNSEEN 3)`` -> {"unread": 3, "total": 231}."""

    if not isinstance(line, str):
        return None
    match = re.search(r"\*\s+STATUS\s+.*\(([^)]*)\)", line, re.I)
    if not match:
        return None
    pairs = dict(re.findall(r"([A-Z]+)\s+(\d+)", match.group(1).upper()))
    if "UNSEEN" not in pairs:
        return None
    return {"unread": int(pairs["UNSEEN"]), "total": int(pairs.get("MESSAGES", "0"))}


# -- Package tracking (Ship24) --------------------------------------------------------
SHIP24_URL = "https://api.ship24.com/public/v1/trackers/track"
PARCEL_RE = re.compile(r"^(?:([^=\x00-\x1f]{1,40})=)?([A-Za-z0-9]{6,40})$")
MILESTONES = {
    "pending": "Pending", "info_received": "Label created", "in_transit": "In transit",
    "out_for_delivery": "Out for delivery", "failed_attempt": "Delivery attempted",
    "available_for_pickup": "Ready for pickup", "delivered": "Delivered", "exception": "Problem",
}


def parse_parcel(entry: str) -> tuple[str, str] | None:
    match = PARCEL_RE.fullmatch(entry or "")
    if not match:
        return None
    return (match.group(1) or "").strip() or match.group(2), match.group(2)


def parse_ship24(raw: Any) -> dict[str, Any] | None:
    data = _json(raw)
    try:
        tracking = data["data"]["trackings"][0]
    except (KeyError, IndexError, TypeError):
        return None
    if not isinstance(tracking, dict):
        return None
    shipment = tracking.get("shipment") if isinstance(tracking.get("shipment"), dict) else {}
    delivery = shipment.get("delivery") if isinstance(shipment.get("delivery"), dict) else {}
    events = tracking.get("events") if isinstance(tracking.get("events"), list) else []
    latest = None
    for event in events:
        if isinstance(event, dict):
            when = parse_date(event.get("occurrenceDatetime") or event.get("datetime"))
            if latest is None or (when or 0) > (latest[0] or 0):
                latest = (when, event)
    milestone = shipment.get("statusMilestone")
    return {
        "milestone": milestone if milestone in MILESTONES else "pending",
        "eta": parse_date(delivery.get("estimatedDeliveryDate")),
        "event": text(latest[1].get("status"), 80) if latest else "",
        "location": text(latest[1].get("location"), 60) if latest else "",
        "event_time": latest[0] if latest else None,
    }


def _real_day(text: str) -> bool:
    year, month, day = (int(part) for part in text.split("-"))
    return 1 <= month <= 12 and 1 <= day <= calendar.monthrange(year, month)[1] if year >= 1 else False


# -- todo.txt --------------------------------------------------------------------------
def parse_todo(raw: Any, limit: int = 200) -> list[dict[str, Any]]:
    """Tasks from todo.txt text (http://todotxt.org), in file order."""

    if isinstance(raw, (bytes, bytearray)):
        raw = bytes(raw).decode("utf-8", "replace")
    if not isinstance(raw, str):
        return []
    tasks = []
    for number_, line in enumerate(raw.splitlines()[:2000], 1):
        line = line.strip()
        if not line:
            continue
        done = line.startswith("x ")
        if done:
            line = line[2:].lstrip()
        priority = ""
        match = re.match(r"\(([A-Z])\)\s+", line)
        if match:
            priority, line = match.group(1), line[match.end():]
        line = re.sub(r"^(?:\d{4}-\d{2}-\d{2}\s+){1,2}", "", line)
        due = None
        match = re.search(r"(?:^|\s)due:(\d{4}-\d{2}-\d{2})(?=\s|$)", line)
        if match:
            due = match.group(1) if _real_day(match.group(1)) else None
            line = (line[:match.start()] + line[match.end():]).strip()
        line = re.sub(r"(?:^|\s)pri:[A-Z](?=\s|$)", "", line).strip()
        tasks.append({"text": text(line, 200) or "(empty task)", "priority": priority,
                      "due": due, "done": done, "line": number_})
        if len(tasks) >= limit:
            break
    return tasks


# -- Photo frame and file links ------------------------------------------------------------
PHOTO_EXTENSIONS = (".jpg", ".jpeg", ".png", ".webp")


def is_photo(name: str) -> bool:
    return not name.startswith(".") and name.lower().endswith(PHOTO_EXTENSIONS)


def _fnv1a(text: str) -> int:
    value = 0x811C9DC5
    for byte in text.encode("utf-8"):
        value = ((value ^ byte) * 0x01000193) & 0xFFFFFFFF
    return value


def pick_photo(names: list[str], cycle: int, shuffle: bool) -> str | None:
    """The name for rotation `cycle`: in order, or in a fixed shuffled order."""

    if not names:
        return None
    ordered = sorted(names)
    if shuffle:
        ordered.sort(key=lambda name: (_fnv1a(name), name))
    return ordered[cycle % len(ordered)]


def file_uri(path: str) -> str:
    """file:// URI for an absolute path ("" for anything else)."""

    if not isinstance(path, str) or not path.startswith("/"):
        return ""
    safe = set(b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789/._~-")
    return "file://" + "".join(chr(byte) if byte in safe else f"%{byte:02X}" for byte in path.encode("utf-8"))


# -- Forecast page and rain radar (RainViewer + NASA GIBS basemap, no key) ----------
RADAR_MAPS_URL = "https://api.rainviewer.com/public/weather-maps.json"
RADAR_ZOOM = {"local": 7, "regional": 6, "wide": 5}  # RainViewer's free tiles stop at 7
RADAR_WIDTH = 512
RADAR_HEIGHT = 320
TILE = 256
# NASA GIBS imagery: public, keyless, and fine for apps. (layer, date, format)
BASEMAPS = {
    "dark": ("VIIRS_Black_Marble", "2016-01-01", "png"),
    "light": ("BlueMarble_ShadedRelief_Bathymetry", "2004-08-01", "jpeg"),
}
RADAR_CREDIT = "RainViewer · NASA GIBS"
_RADAR_PATH = re.compile(r"/v2/radar/[A-Za-z0-9_-]{1,64}")


def forecast_url(latitude: float, longitude: float) -> str:
    """The full forecast for a place on yr.no (Norwegian Meteorological Institute)."""

    return f"https://www.yr.no/en/forecast/daily-table/{latitude:.3f},{longitude:.3f}"


def wind_map_url(latitude: float, longitude: float) -> str:
    """Windy's live wind map centred on a place."""

    return f"https://www.windy.com/?{latitude:.3f},{longitude:.3f},8"


def radar_page_url(latitude: float, longitude: float, area: str) -> str:
    zoom = RADAR_ZOOM.get(area, 7)
    return f"https://www.rainviewer.com/map.html?loc={latitude:.4f},{longitude:.4f},{zoom}"


def parse_radar_maps(raw: Any) -> dict[str, Any] | None:
    """{host, path, time} of RainViewer's newest past radar frame."""

    data = _json(raw)
    if not isinstance(data, dict):
        return None
    host = data.get("host")
    radar = data.get("radar")
    frames = radar.get("past") if isinstance(radar, dict) else None
    if not isinstance(host, str) or not re.fullmatch(r"https://[A-Za-z0-9.-]{1,253}", host):
        return None
    if not isinstance(frames, list):
        return None
    for frame in reversed(frames):
        if not isinstance(frame, dict):
            continue
        path, moment = frame.get("path"), frame.get("time")
        if isinstance(path, str) and _RADAR_PATH.fullmatch(path) and isinstance(moment, (int, float)) \
                and not isinstance(moment, bool):
            return {"host": host, "path": path, "time": int(moment)}
    return None


def radar_tiles(latitude: float, longitude: float, zoom: int,
                width: int = RADAR_WIDTH, height: int = RADAR_HEIGHT) -> list[dict[str, int]]:
    """Web Mercator tiles covering a width x height image centred on a place.

    Each tile is {x, y, left, top}: its tile coordinates (x wraps around the
    world) and where its top-left corner lands in the image.
    """

    count = 2 ** zoom
    latitude = max(-85.0511, min(85.0511, latitude))
    world = count * TILE
    centre_x = (longitude + 180) / 360 * world
    centre_y = (1 - math.asinh(math.tan(math.radians(latitude))) / math.pi) / 2 * world
    origin_x = math.floor(centre_x - width / 2)
    origin_y = math.floor(centre_y - height / 2)
    tiles = []
    for row in range(origin_y // TILE, (origin_y + height - 1) // TILE + 1):
        if not 0 <= row < count:
            continue
        for column in range(origin_x // TILE, (origin_x + width - 1) // TILE + 1):
            tiles.append({"x": column % count, "y": row,
                          "left": column * TILE - origin_x, "top": row * TILE - origin_y})
    return tiles


def basemap_url(style: str, zoom: int, x: int, y: int) -> str:
    layer, day, extension = BASEMAPS.get(style, BASEMAPS["dark"])
    return (f"https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/{layer}/default/{day}"
            f"/GoogleMapsCompatible_Level8/{zoom}/{y}/{x}.{extension}")


def radar_tile_url(host: str, path: str, zoom: int, x: int, y: int) -> str:
    # 256 px tiles, colour scheme 2 (the only one RainViewer still serves), smoothed, snow shown.
    return f"{host}{path}/{TILE}/{zoom}/{x}/{y}/2/1_1.png"
