// Offline sunrise, sunset, and moon phase (mirrors widgetry/astro.py).

const J2000 = 2451545.0;
const UNIX_EPOCH_JD = 2440587.5;
const SYNODIC_MONTH = 29.530588853;
const KNOWN_NEW_MOON_JD = 2451550.1;

export const PHASES = [
    'New moon', 'Waxing crescent', 'First quarter', 'Waxing gibbous',
    'Full moon', 'Waning gibbous', 'Last quarter', 'Waning crescent',
];

const sinDeg = degrees => Math.sin(degrees * Math.PI / 180);
const mod = (value, divisor) => ((value % divisor) + divisor) % divisor;

// Julian date of noon UTC on the given calendar day (year, month 1-12, day).
export function julianNoon(year, month, day) {
    return Date.UTC(year, month - 1, day, 12) / 86400000 + UNIX_EPOCH_JD;
}

export function sunTimes(year, month, day, latitude, longitude) {
    const n = Math.round(julianNoon(year, month, day) - J2000 + 0.0008);
    const meanSolarNoon = n - longitude / 360;
    const anomaly = mod(357.5291 + 0.98560028 * meanSolarNoon, 360);
    const center = 1.9148 * sinDeg(anomaly) + 0.02 * sinDeg(2 * anomaly) +
        0.0003 * sinDeg(3 * anomaly);
    const ecliptic = mod(anomaly + center + 180 + 102.9372, 360);
    const transit = J2000 + meanSolarNoon + 0.0053 * sinDeg(anomaly) -
        0.0069 * sinDeg(2 * ecliptic);
    const declination = Math.asin(sinDeg(ecliptic) * sinDeg(23.4397));
    const hourAngleCos = (sinDeg(-0.833) - sinDeg(latitude) * Math.sin(declination)) /
        (Math.cos(latitude * Math.PI / 180) * Math.cos(declination));
    const unix = julian => (julian - UNIX_EPOCH_JD) * 86400;
    const result = {noon: unix(transit), sunrise: null, sunset: null, polar: null};
    if (hourAngleCos > 1) {
        result.polar = 'night';
    } else if (hourAngleCos < -1) {
        result.polar = 'day';
    } else {
        const hourAngle = Math.acos(hourAngleCos) * 180 / Math.PI;
        result.sunrise = unix(transit - hourAngle / 360);
        result.sunset = unix(transit + hourAngle / 360);
    }
    return result;
}

export function moonPhase(timestamp) {
    const julian = timestamp / 86400 + UNIX_EPOCH_JD;
    const age = mod((julian - KNOWN_NEW_MOON_JD) / SYNODIC_MONTH, 1);
    return {
        age,
        illumination: (1 - Math.cos(2 * Math.PI * age)) / 2,
        name: PHASES[Math.floor(age * 8 + 0.5) % 8],
    };
}