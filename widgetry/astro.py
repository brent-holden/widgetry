"""Offline sunrise, sunset, and moon-phase calculations.

Uses the NOAA-derived "sunrise equation" (accurate to about a minute at
non-polar latitudes) and a mean synodic month for the moon. Nothing is
looked up online. ``gnome-extension/astro.js`` uses identical formulas.
"""

from __future__ import annotations

import math
from datetime import date

J2000 = 2451545.0
UNIX_EPOCH_JD = 2440587.5
SYNODIC_MONTH = 29.530588853
KNOWN_NEW_MOON_JD = 2451550.1  # 2000-01-06 18:14 UTC

PHASES = (
    "New moon", "Waxing crescent", "First quarter", "Waxing gibbous",
    "Full moon", "Waning gibbous", "Last quarter", "Waning crescent",
)


def _sin(degrees: float) -> float:
    return math.sin(math.radians(degrees))


def julian_noon(day: date) -> float:
    """Julian date of noon UTC on ``day``."""

    return day.toordinal() + 1721425.0


def sun_times(day: date, latitude: float, longitude: float) -> dict:
    """Sunrise, solar noon, and sunset as Unix timestamps for ``day``.

    ``polar`` is "day" (midnight sun) or "night" when the sun does not cross
    the horizon; rise and set are then None.
    """

    n = round(julian_noon(day) - J2000 + 0.0008)
    mean_solar_noon = n - longitude / 360.0
    anomaly = (357.5291 + 0.98560028 * mean_solar_noon) % 360
    center = 1.9148 * _sin(anomaly) + 0.02 * _sin(2 * anomaly) + 0.0003 * _sin(3 * anomaly)
    ecliptic = (anomaly + center + 180 + 102.9372) % 360
    transit = J2000 + mean_solar_noon + 0.0053 * _sin(anomaly) - 0.0069 * _sin(2 * ecliptic)
    declination = math.asin(_sin(ecliptic) * _sin(23.4397))
    hour_angle_cos = (_sin(-0.833) - _sin(latitude) * math.sin(declination)) / (
        math.cos(math.radians(latitude)) * math.cos(declination)
    )

    def unix(julian: float) -> float:
        return (julian - UNIX_EPOCH_JD) * 86400.0

    result = {"noon": unix(transit), "sunrise": None, "sunset": None, "polar": None}
    if hour_angle_cos > 1:
        result["polar"] = "night"
    elif hour_angle_cos < -1:
        result["polar"] = "day"
    else:
        hour_angle = math.degrees(math.acos(hour_angle_cos))
        result["sunrise"] = unix(transit - hour_angle / 360.0)
        result["sunset"] = unix(transit + hour_angle / 360.0)
    return result


def moon_phase(timestamp: float) -> dict:
    """Moon age as a fraction of a cycle (0 = new, 0.5 = full)."""

    julian = timestamp / 86400.0 + UNIX_EPOCH_JD
    age = ((julian - KNOWN_NEW_MOON_JD) / SYNODIC_MONTH) % 1.0
    illumination = (1 - math.cos(2 * math.pi * age)) / 2
    return {
        "age": age,
        "illumination": illumination,
        "name": PHASES[int(age * 8 + 0.5) % 8],
    }
