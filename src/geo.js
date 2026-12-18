// Where a CityGML file is on Earth, and local clock time there.
// Only as exact as the sun needs (~0.01°): datum shifts (DHDN, NTF … ↔ ETRS89/WGS84, a few hundred metres at most)
// are ignored on purpose. Projected systems are inverted with closed-form series (Snyder, "Map Projections — A
// Working Manual", USGS 1987). Pure functions; the time-zone helpers use the platform's Intl data.

const RAD = Math.PI / 180;
const DEG = 180 / Math.PI;

const ELLIPSOIDS = {
  GRS80: { a: 6378137, f: 1 / 298.257222101 },
  WGS84: { a: 6378137, f: 1 / 298.257223563 },
  Bessel: { a: 6377397.155, f: 1 / 299.1528128 },
};

const tm = (lon0, x0, { k0 = 1, ell = 'GRS80', zonePrefix = null } = {}) => ({ type: 'tm', lon0, lat0: 0, x0, y0: 0, k0, ell, zonePrefix });
const utm = (zone, { south = false, ell = 'GRS80', prefixed = false } = {}) =>
  ({ ...tm(zone * 6 - 183, 500000, { k0: 0.9996, ell, zonePrefix: prefixed ? zone : null }), y0: south ? 10000000 : 0,
    label: `UTM ${zone}${south ? 'S' : 'N'}` });
const gk = (zone) => ({ ...tm(zone * 3, zone * 1e6 + 500000, { ell: 'Bessel' }), label: `DHDN Gauss-Krüger ${zone}` });
const lcc = (lat0, lon0, lat1, lat2, x0, y0, label) => ({ type: 'lcc', lat0, lon0, lat1, lat2, x0, y0, ell: 'GRS80', label });

/** Projection for an EPSG code, or null if not supported. Parameters as in the EPSG registry. */
function projectionForEpsg(code) {
  if (code >= 25828 && code <= 25838) return { ...utm(code - 25800), label: `ETRS89 / UTM ${code - 25800}N` };
  if (code >= 32601 && code <= 32660) return { ...utm(code - 32600, { ell: 'WGS84' }), label: `WGS 84 / UTM ${code - 32600}N` };
  if (code >= 32701 && code <= 32760) return { ...utm(code - 32700, { ell: 'WGS84', south: true }), label: `WGS 84 / UTM ${code - 32700}S` };
  if (code === 4647) return { ...utm(32, { prefixed: true }), label: 'ETRS89 / UTM 32N (zE-N)' };
  if (code === 5650) return { ...utm(33, { prefixed: true }), label: 'ETRS89 / UTM 33N (zE-N)' };
  if (code >= 31466 && code <= 31469) return gk(code - 31464);
  if (code >= 31492 && code <= 31495) return gk(code - 31490);
  if (code >= 5253 && code <= 5259) {
    const lon0 = 27 + 3 * (code - 5253);
    return { ...tm(lon0, 500000), label: `TUREF / TM${lon0}` };
  }
  if (code >= 3942 && code <= 3950) {
    const z = code - 3900; // RGF93 / CC42 … CC50
    return lcc(z, 3, z - 0.75, z + 0.75, 1700000, (z - 41) * 1e6 + 200000, `RGF93 / CC${z}`);
  }
  if (code === 2154) return lcc(46.5, 3, 49, 44, 700000, 6600000, 'RGF93 / Lambert-93');
  if (code === 3068) {
    return { type: 'cass', lat0: 52.41864827777778, lon0: 13.62720366666667, x0: 40000, y0: 10000, ell: 'Bessel',
      label: 'DHDN / Soldner Berlin' };
  }
  if ([4326, 4258, 4979, 4937, 4312, 4314].includes(code)) return { type: 'geographic', label: `EPSG:${code} (geographic)` };
  return null;
}

/**
 * Reads the horizontal CRS out of a GML srsName. Handles e.g.
 *   EPSG:25832 · urn:ogc:def:crs:EPSG::25832 · urn:ogc:def:crs:EPSG:6.12:25832
 *   urn:ogc:def:crs,crs:EPSG:6.12:25833,crs:EPSG:6.12:5783 (compound: first part is horizontal)
 *   http://www.opengis.net/def/crs/EPSG/0/25832 · urn:adv:crs:ETRS89_UTM32*DE_DHHN92_NH · urn:adv:crs:DE_DHDN_3GK4
 * @returns {{epsg:number|null, projection:object|null}}
 */
export function parseSrsName(srsName) {
  if (!srsName) return { epsg: null, projection: null };
  const s = String(srsName).trim();
  const adv = s.match(/urn:adv:crs:([A-Za-z0-9_]+)/i);
  if (adv) {
    const name = adv[1].toUpperCase();
    const m = name.match(/^ETRS89_UTM(\d{2})$/);
    if (m) return { epsg: 25800 + Number(m[1]), projection: projectionForEpsg(25800 + Number(m[1])) };
    const g = name.match(/^DE_DHDN_3GK(\d)/);
    if (g) return { epsg: 31464 + Number(g[1]), projection: gk(Number(g[1])) };
    if (/^ETRS89(_GEO|_LAT_LON|$)/.test(name)) return { epsg: 4258, projection: projectionForEpsg(4258) };
    return { epsg: null, projection: null };
  }
  const codes = [...s.matchAll(/EPSG(?::[\d.]*:|:{1,2}|\/[\d.]+\/)(\d{4,5})/gi)].map((m) => Number(m[1]));
  for (const c of codes) {
    const projection = projectionForEpsg(c);
    if (projection) return { epsg: c, projection };
  }
  return { epsg: codes[0] ?? null, projection: null };
}

function ellipsoid(name) {
  const { a, f } = ELLIPSOIDS[name];
  const e2 = f * (2 - f);
  return { a, e2, e: Math.sqrt(e2) };
}

/** Meridian arc length from the equator to latitude phi (radians). */
function meridianArc(phi, { a, e2 }) {
  return a * ((1 - e2 / 4 - 3 * e2 ** 2 / 64 - 5 * e2 ** 3 / 256) * phi
    - (3 * e2 / 8 + 3 * e2 ** 2 / 32 + 45 * e2 ** 3 / 1024) * Math.sin(2 * phi)
    + (15 * e2 ** 2 / 256 + 45 * e2 ** 3 / 1024) * Math.sin(4 * phi)
    - (35 * e2 ** 3 / 3072) * Math.sin(6 * phi));
}

/** Footpoint latitude for a meridian arc length M (radians). */
function footpoint(M, { a, e2 }) {
  const mu = M / (a * (1 - e2 / 4 - 3 * e2 ** 2 / 64 - 5 * e2 ** 3 / 256));
  const e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));
  return mu + (3 * e1 / 2 - 27 * e1 ** 3 / 32) * Math.sin(2 * mu) + (21 * e1 ** 2 / 16 - 55 * e1 ** 4 / 32) * Math.sin(4 * mu)
    + (151 * e1 ** 3 / 96) * Math.sin(6 * mu) + (1097 * e1 ** 4 / 512) * Math.sin(8 * mu);
}

function inverseTM(x, y, p) {
  const el = ellipsoid(p.ell);
  const { a, e2 } = el;
  const ep2 = e2 / (1 - e2);
  // Some German data writes the UTM zone in front of the easting (32 457841.5 → 32457841.5).
  if (p.zonePrefix && x >= 1e7) x -= p.zonePrefix * 1e6;
  const phi1 = footpoint(meridianArc(p.lat0 * RAD, el) + (y - p.y0) / p.k0, el);
  const s = Math.sin(phi1), c = Math.cos(phi1), t = Math.tan(phi1);
  const C1 = ep2 * c * c, T1 = t * t;
  const N1 = a / Math.sqrt(1 - e2 * s * s);
  const R1 = a * (1 - e2) / (1 - e2 * s * s) ** 1.5;
  const D = (x - p.x0) / (N1 * p.k0);
  const lat = phi1 - (N1 * t / R1) * (D ** 2 / 2 - (5 + 3 * T1 + 10 * C1 - 4 * C1 ** 2 - 9 * ep2) * D ** 4 / 24
    + (61 + 90 * T1 + 298 * C1 + 45 * T1 ** 2 - 252 * ep2 - 3 * C1 ** 2) * D ** 6 / 720);
  const lon = p.lon0 * RAD + (D - (1 + 2 * T1 + C1) * D ** 3 / 6
    + (5 - 2 * C1 + 28 * T1 - 3 * C1 ** 2 + 8 * ep2 + 24 * T1 ** 2) * D ** 5 / 120) / c;
  return { lat: lat * DEG, lon: lon * DEG };
}

function inverseLCC(x, y, p) {
  const { a, e } = ellipsoid(p.ell);
  const m = (phi) => Math.cos(phi) / Math.sqrt(1 - (e * Math.sin(phi)) ** 2);
  const t = (phi) => Math.tan(Math.PI / 4 - phi / 2) / ((1 - e * Math.sin(phi)) / (1 + e * Math.sin(phi))) ** (e / 2);
  const p1 = p.lat1 * RAD, p2 = p.lat2 * RAD;
  const n = (Math.log(m(p1)) - Math.log(m(p2))) / (Math.log(t(p1)) - Math.log(t(p2)));
  const F = m(p1) / (n * t(p1) ** n);
  const rho0 = a * F * t(p.lat0 * RAD) ** n;
  const dx = x - p.x0, dy = rho0 - (y - p.y0);
  const rho = Math.sign(n) * Math.hypot(dx, dy);
  const theta = Math.atan2(Math.sign(n) * dx, Math.sign(n) * dy);
  const tt = (rho / (a * F)) ** (1 / n);
  let phi = Math.PI / 2 - 2 * Math.atan(tt);
  for (let i = 0; i < 8; i++) {
    phi = Math.PI / 2 - 2 * Math.atan(tt * ((1 - e * Math.sin(phi)) / (1 + e * Math.sin(phi))) ** (e / 2));
  }
  return { lat: phi * DEG, lon: (theta / n) * DEG + p.lon0 };
}

function inverseCassini(x, y, p) {
  const el = ellipsoid(p.ell);
  const { a, e2 } = el;
  const phi1 = footpoint(meridianArc(p.lat0 * RAD, el) + (y - p.y0), el);
  const s = Math.sin(phi1), t = Math.tan(phi1);
  const T1 = t * t;
  const N1 = a / Math.sqrt(1 - e2 * s * s);
  const R1 = a * (1 - e2) / (1 - e2 * s * s) ** 1.5;
  const D = (x - p.x0) / N1;
  const lat = phi1 - (N1 * t / R1) * (D ** 2 / 2 - (1 + 3 * T1) * D ** 4 / 24);
  const lon = p.lon0 * RAD + (D - T1 * D ** 3 / 3 + (1 + 3 * T1) * T1 * D ** 5 / 15) / Math.cos(phi1);
  return { lat: lat * DEG, lon: lon * DEG };
}

/** Projected (or geographic) coordinate → { lat, lon } in degrees, or null if the projection is unknown. */
export function toLatLon(x, y, projection) {
  if (!projection) return null;
  switch (projection.type) {
    case 'tm': return inverseTM(x, y, projection);
    case 'lcc': return inverseLCC(x, y, projection);
    case 'cass': return inverseCassini(x, y, projection);
    case 'geographic': {
      // EPSG geographic CRSs are latitude-first; tolerate files that put longitude first.
      const [lat, lon] = Math.abs(x) <= 90 ? [x, y] : [y, x];
      return { lat, lon };
    }
    default: return null;
  }
}

// Time-zone guesses for places where the projection alone settles it; elsewhere the caller asks the user.
const TZ_BY_EPSG = [
  [(c) => (c >= 3942 && c <= 3950) || c === 2154, 'Europe/Paris'],
  [(c) => (c >= 31466 && c <= 31469) || (c >= 31492 && c <= 31495) || c === 3068, 'Europe/Berlin'],
  [(c) => c >= 5253 && c <= 5259, 'Europe/Istanbul'],
];
const TZ_BY_BOX = [ // [latMin, latMax, lonMin, lonMax, zone]; rough country extents
  [47.2, 55.1, 5.8, 15.1, 'Europe/Berlin'],
  [35.8, 42.2, 25.6, 44.9, 'Europe/Istanbul'],
];

/** IANA time zone for a place, or null when it cannot be told reliably from the CRS and position. */
export function guessTimeZone(lat, lon, epsg = null) {
  for (const [test, zone] of TZ_BY_EPSG) if (epsg != null && test(epsg)) return zone;
  for (const [a, b, c, d, zone] of TZ_BY_BOX) if (lat >= a && lat <= b && lon >= c && lon <= d) return zone;
  return null;
}

/**
 * Location of a model from its srsName and bounding box (centre of the box).
 * @returns {{lat:number, lon:number, epsg:number|null, crs:string, timeZone:string|null, source:'crs'}|null}
 *   null when the CRS is missing or not supported: the caller then asks the user for a location.
 */
export function locateModel(srsName, bbox) {
  const { epsg, projection } = parseSrsName(srsName);
  if (!projection || !bbox) return null;
  let cx = (bbox.min[0] + bbox.max[0]) / 2;
  const cy = (bbox.min[1] + bbox.max[1]) / 2;
  if (!Number.isFinite(cx) || !Number.isFinite(cy)) return null;
  // Files that name a projected CRS but carry small local coordinates would land far off (e.g. on the equator).
  if (projection.zonePrefix && cx >= 1e7) cx -= projection.zonePrefix * 1e6;
  const reach = { tm: 450000, lcc: 1000000 }[projection.type];
  if (reach && Math.abs(cx - projection.x0) > reach) return null;
  const ll = toLatLon(cx, cy, projection);
  if (!ll || !(Math.abs(ll.lat) <= 90) || !(Math.abs(ll.lon) <= 180)) return null;
  return { ...ll, epsg, crs: projection.label, timeZone: guessTimeZone(ll.lat, ll.lon, epsg), source: 'crs' };
}

// ---- Local clock time ------------------------------------------------------------------------------------------

const formatters = new Map();
function partsIn(timeZone, ms) {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric',
      day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
    formatters.set(timeZone, f);
  }
  const p = {};
  for (const { type, value } of f.formatToParts(new Date(ms))) if (type !== 'literal') p[type] = Number(value);
  return p;
}

/** Offset of a time zone from UTC at an instant, in minutes (e.g. +60 for CET, +120 for CEST). */
export function timeZoneOffset(date, timeZone) {
  const ms = date.getTime();
  const p = partsIn(timeZone, ms);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60000);
}

/**
 * Local wall-clock time in a zone → instant. month 1–12. Daylight saving is handled by the platform; a time
 * skipped by the spring change resolves to the instant one offset-step later, as clocks show it.
 */
export function zonedTimeToDate({ year, month, day, hour = 0, minute = 0 }, timeZone) {
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  let t = wall - timeZoneOffset(new Date(wall), timeZone) * 60000;
  const second = wall - timeZoneOffset(new Date(t), timeZone) * 60000;
  if (second !== t) t = second;
  return new Date(t);
}

/** Instant → local wall-clock parts in a zone, plus its UTC offset in minutes. month 1–12. */
export function dateToZonedTime(date, timeZone) {
  const p = partsIn(timeZone, date.getTime());
  return { year: p.year, month: p.month, day: p.day, hour: p.hour, minute: p.minute, offset: timeZoneOffset(date, timeZone) };
}

/** The browser's own time zone, as the fallback when guessTimeZone() has no answer. */
export function browserTimeZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}
