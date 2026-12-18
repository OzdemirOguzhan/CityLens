// Sun position for the indoor sunlight analysis.
// NOAA solar calculator equations (after Meeus, "Astronomical Algorithms"): good to about 0.01° for
// years 1800–2100, far better than the geometry needs. Pure functions, no DOM, no dependencies.
// Conventions: latitude north +, longitude east +, azimuth in degrees clockwise from north, altitude in
// degrees above the horizon. Instants are JS Dates (UTC inside); local clock time lives in geo.js.

const RAD = Math.PI / 180;
const DEG = 180 / Math.PI;
const MINUTE = 60000;
const DAY = 86400000;

/** Atmospheric refraction (degrees) to add to a geometric altitude (NOAA approximation). */
function refraction(alt) {
  if (alt > 85) return 0;
  const te = Math.tan(alt * RAD);
  let arcsec;
  if (alt > 5) arcsec = 58.1 / te - 0.07 / te ** 3 + 0.000086 / te ** 5;
  else if (alt > -0.575) arcsec = 1735 + alt * (-518.2 + alt * (103.4 + alt * (-12.79 + alt * 0.711)));
  else arcsec = -20.774 / te;
  return arcsec / 3600;
}

/** Declination (degrees) and equation of time (minutes) at an instant. */
function solarCoordinates(date) {
  const jd = date.getTime() / DAY + 2440587.5;
  const T = (jd - 2451545) / 36525; // Julian centuries since J2000.0
  const L0 = (280.46646 + T * (36000.76983 + T * 0.0003032)) % 360; // geometric mean longitude
  const M = 357.52911 + T * (35999.05029 - 0.0001537 * T); // mean anomaly
  const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T); // orbit eccentricity
  const Mr = M * RAD;
  const C = Math.sin(Mr) * (1.914602 - T * (0.004817 + 0.000014 * T))
    + Math.sin(2 * Mr) * (0.019993 - 0.000101 * T) + Math.sin(3 * Mr) * 0.000289; // equation of centre
  const omega = (125.04 - 1934.136 * T) * RAD;
  const lambda = (L0 + C - 0.00569 - 0.00478 * Math.sin(omega)) * RAD; // apparent longitude
  const eps0 = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60;
  const eps = (eps0 + 0.00256 * Math.cos(omega)) * RAD; // corrected obliquity
  const declination = Math.asin(Math.sin(eps) * Math.sin(lambda)) * DEG;
  const y = Math.tan(eps / 2) ** 2;
  const L = L0 * RAD;
  const eot = 4 * DEG * (y * Math.sin(2 * L) - 2 * e * Math.sin(Mr) + 4 * e * y * Math.sin(Mr) * Math.cos(2 * L)
    - 0.5 * y * y * Math.sin(4 * L) - 1.25 * e * e * Math.sin(2 * Mr));
  return { declination, equationOfTime: eot };
}

/**
 * Sun position at an instant.
 * @returns {{azimuth:number, altitude:number, geometricAltitude:number, declination:number,
 *   equationOfTime:number, hourAngle:number, vector:number[]}} vector: unit [east, north, up] towards the sun,
 *   from the apparent altitude. CityGML (and the viewer's scene) is x = east, y = north (grid), z = up.
 */
export function sunPosition(date, lat, lon, { refract = true } = {}) {
  const { declination, equationOfTime } = solarCoordinates(date);
  const utcMinutes = (date.getTime() % DAY + DAY) % DAY / MINUTE;
  const trueSolar = ((utcMinutes + equationOfTime + 4 * lon) % 1440 + 1440) % 1440;
  const hourAngle = trueSolar / 4 - 180; // degrees, 0 at solar noon, negative in the morning
  const phi = lat * RAD, dec = declination * RAD, H = hourAngle * RAD;
  const cosZ = Math.min(1, Math.max(-1, Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H)));
  const geometricAltitude = 90 - Math.acos(cosZ) * DEG;
  const altitude = refract ? geometricAltitude + refraction(geometricAltitude) : geometricAltitude;
  // Azimuth from north, clockwise. atan2 form is stable at the poles' singularities except exactly at them.
  const azimuth = (Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(phi) - Math.tan(dec) * Math.cos(phi)) * DEG + 180) % 360;
  const a = azimuth * RAD, h = altitude * RAD;
  return {
    azimuth, altitude, geometricAltitude, declination, equationOfTime, hourAngle,
    vector: [Math.sin(a) * Math.cos(h), Math.cos(a) * Math.cos(h), Math.sin(h)],
  };
}

/** Apparent (true) local solar time at an instant, in minutes after solar midnight (0–1440). */
export function solarTime(date, lon) {
  const { equationOfTime } = solarCoordinates(date);
  const utcMinutes = (date.getTime() % DAY + DAY) % DAY / MINUTE;
  return ((utcMinutes + equationOfTime + 4 * lon) % 1440 + 1440) % 1440;
}

// Sunrise/sunset: centre of the sun 0.833° below the horizon (refraction 34′ + semi-diameter 16′).
const HORIZON = -0.833;

/**
 * Solar noon, sunrise and sunset for a calendar day at a place. The day is given as year/month/day
 * (month 1–12) and means the solar day around local noon at that longitude, independent of time zones.
 * sunrise/sunset are null on polar days (`polar: 'day'`) and polar nights (`polar: 'night'`).
 */
export function sunTimes(year, month, day, lat, lon) {
  const midnight = Date.UTC(year, month - 1, day);
  // Solar noon: two passes so the equation of time is taken at (almost) the noon itself.
  let noon = midnight + (720 - 4 * lon) * MINUTE;
  for (let i = 0; i < 2; i++) noon = midnight + (720 - 4 * lon - solarCoordinates(new Date(noon)).equationOfTime) * MINUTE;

  const event = (sign) => {
    let t = noon;
    for (let i = 0; i < 3; i++) { // re-evaluate declination/EoT at the event itself
      const { declination, equationOfTime } = solarCoordinates(new Date(t));
      const phi = lat * RAD, dec = declination * RAD;
      const cosH = (Math.sin(HORIZON * RAD) - Math.sin(phi) * Math.sin(dec)) / (Math.cos(phi) * Math.cos(dec));
      if (cosH < -1) return 'day';
      if (cosH > 1) return 'night';
      const H = Math.acos(cosH) * DEG;
      t = midnight + (720 - 4 * lon - equationOfTime + sign * 4 * H) * MINUTE;
    }
    return new Date(Math.round(t / 1000) * 1000);
  };
  const rise = event(-1), set = event(1);
  const polar = typeof rise === 'string' ? rise : null;
  return {
    solarNoon: new Date(Math.round(noon / 1000) * 1000),
    noonAltitude: sunPosition(new Date(noon), lat, lon).altitude,
    sunrise: polar ? null : rise,
    sunset: polar ? null : set,
    polar,
  };
}

/**
 * Sun positions from `start` to `end` (Dates) every `stepMinutes`, both ends included.
 * Each entry is sunPosition() plus `time`. Set aboveHorizonOnly to drop night samples.
 */
export function sunPath(start, end, stepMinutes, lat, lon, { aboveHorizonOnly = false } = {}) {
  const out = [];
  const step = stepMinutes * MINUTE;
  for (let t = start.getTime(); t <= end.getTime(); t += step) {
    const p = sunPosition(new Date(t), lat, lon);
    if (!aboveHorizonOnly || p.altitude > 0) out.push({ time: new Date(t), ...p });
  }
  return out;
}
