// node --test   (no dependencies)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { parseSrsName, toLatLon, locateModel, guessTimeZone, zonedTimeToDate, dateToZonedTime, timeZoneOffset } from '../src/geo.js';

const near = (actual, expected, tol, what) =>
  assert.ok(Math.abs(actual - expected) <= tol, `${what}: ${actual} not within ±${tol} of ${expected}`);

// Reference: pyproj 3.8 (PROJ), EPSG:<code> → EPSG:4326, computed 2026-12-05. Includes datum shifts that
// geo.js deliberately ignores, hence the 0.005° (~500 m) tolerance; the sun needs ~0.1°.
const PYPROJ = [
  [25832, 457841.5, 5439082.5, 49.103144, 8.422417], // FZK-Haus
  [25833, 367174.18707275, 5808056.27807617, 52.406596, 13.047353], // Potsdam
  [31468, 4490655.5, 5322005.28, 48.036082, 11.873248], // DHDN GK4
  [3946, 1842810.0, 5175815.5, 45.767583, 4.836215], // Lyon, RGF93 CC46
  [25832, 691089.2218729258, 5336133.32702733, 48.149718, 11.569208], // TUM, far from the central meridian
  [3068, 25000.0, 20000.0, 52.50691, 13.404504], // Soldner Berlin
  [2154, 842000.0, 6519000.0, 45.755818, 4.82685], // Lambert-93
  [5254, 500000.0, 4540000.0, 40.994838, 30.0], // TUREF TM30
  [5253, 400000.0, 4300000.0, 38.827642, 25.848423], // TUREF TM27
  [5259, 600000.0, 4400000.0, 39.72819, 46.166418], // TUREF TM45
  [32733, 500000.0, 7000000.0, -27.12247, 15.0], // WGS 84 / UTM 33S
  [4647, 32457841.5, 5439082.5, 49.103144, 8.422417], // UTM 32 with zone-prefixed easting
  [31466, 2550000.0, 5600000.0, 50.533601, 6.704632], // DHDN GK2
];

for (const [code, x, y, lat, lon] of PYPROJ) {
  test(`EPSG:${code} (${x}, ${y}) → ${lat}, ${lon}`, () => {
    const { epsg, projection } = parseSrsName(`EPSG:${code}`);
    assert.equal(epsg, code);
    const ll = toLatLon(x, y, projection);
    near(ll.lat, lat, 0.005, 'lat');
    near(ll.lon, lon, 0.005, 'lon');
  });
}

test('srsName spellings', () => {
  const cases = [
    ['EPSG:25832', 25832],
    ['urn:ogc:def:crs:EPSG::25832', 25832],
    ['urn:ogc:def:crs:EPSG:6.12:25833', 25833],
    ['urn:ogc:def:crs,crs:EPSG:6.12:25833,crs:EPSG:6.12:5783', 25833],
    ['urn:ogc:def:crs,crs:EPSG::25832,crs:EPSG::5783', 25832],
    ['http://www.opengis.net/def/crs/EPSG/0/3946', 3946],
    ['urn:adv:crs:ETRS89_UTM32*DE_DHHN92_NH', 25832],
    ['urn:adv:crs:DE_DHDN_3GK4*DE_DHHN92_NH', 31468],
    ['urn:ogc:def:crs:EPSG::4979', 4979],
  ];
  for (const [s, code] of cases) {
    const r = parseSrsName(s);
    assert.equal(r.epsg, code, s);
    assert.ok(r.projection, `projection for ${s}`);
  }
  assert.equal(parseSrsName(null).projection, null);
  assert.equal(parseSrsName('EPSG:5783').projection, null); // a height system only
  assert.equal(parseSrsName('urn:adv:crs:SOMETHING_ELSE').projection, null);
});

test('geographic CRS keeps latitude first and tolerates longitude-first files', () => {
  const p = parseSrsName('EPSG:4326').projection;
  assert.deepEqual(toLatLon(49.1, 8.4, p), { lat: 49.1, lon: 8.4 });
  assert.deepEqual(toLatLon(151.2, -33.9, p), { lat: -33.9, lon: 151.2 });
});

test('locateModel uses the box centre and rejects local coordinates under a projected CRS', () => {
  const box = (x0, y0, x1, y1) => ({ min: [x0, y0, 0], max: [x1, y1, 10] });
  const fzk = locateModel('urn:adv:crs:ETRS89_UTM32*DE_DHHN92_NH', box(457841.5, 5439082.5, 457854.5, 5439093.5));
  near(fzk.lat, 49.1031, 0.005, 'lat');
  near(fzk.lon, 8.4225, 0.005, 'lon');
  assert.equal(fzk.timeZone, 'Europe/Berlin');
  assert.equal(fzk.source, 'crs');
  assert.equal(locateModel('EPSG:25832', box(0, 0, 100, 100)), null);
  assert.equal(locateModel('EPSG:31468', box(0, 0, 100, 100)), null);
  assert.equal(locateModel(null, box(0, 0, 1, 1)), null);
  assert.equal(locateModel('EPSG:25832', { min: [Infinity, Infinity, 0], max: [-Infinity, -Infinity, 0] }), null);
});

test('time zone guesses', () => {
  assert.equal(guessTimeZone(45.77, 4.84, 3946), 'Europe/Paris');
  assert.equal(guessTimeZone(49.1, 8.42, 25832), 'Europe/Berlin');
  assert.equal(guessTimeZone(41.0, 29.0, 32635), 'Europe/Istanbul');
  assert.equal(guessTimeZone(40.4, -3.7, 25830), null); // Madrid: not guessed, the user picks
});

test('local clock time ↔ instant, across daylight saving changes', () => {
  const tz = 'Europe/Berlin';
  assert.equal(zonedTimeToDate({ year: 2026, month: 3, day: 21, hour: 12 }, tz).toISOString(), '2026-03-21T11:00:00.000Z');
  assert.equal(zonedTimeToDate({ year: 2026, month: 6, day: 21, hour: 12 }, tz).toISOString(), '2026-06-21T10:00:00.000Z');
  // 02:30 does not exist on 2026-03-29 (clocks jump 02:00 → 03:00): resolves to 03:30 CEST.
  assert.equal(zonedTimeToDate({ year: 2026, month: 3, day: 29, hour: 2, minute: 30 }, tz).toISOString(), '2026-03-29T01:30:00.000Z');
  assert.equal(timeZoneOffset(new Date('2026-01-15T12:00:00Z'), tz), 60);
  assert.equal(timeZoneOffset(new Date('2026-07-15T12:00:00Z'), tz), 120);
  assert.equal(timeZoneOffset(new Date('2026-07-15T12:00:00Z'), 'Europe/Istanbul'), 180);
  assert.deepEqual(dateToZonedTime(new Date('2026-06-21T10:00:00Z'), tz),
    { year: 2026, month: 6, day: 21, hour: 12, minute: 0, offset: 120 });
});

// Every bundled sample: where it lands (from the first coordinates in the file), or that it asks for a location.
const EXPECTED = {
  '3DCityDB_Potsdam_LOD1.gml': [52.3, 52.5, 12.9, 13.2],
  'OGC-v2_Building_LOD2.gml': [49.0, 49.2, 8.3, 8.5],
  'OGC-v2_Building_LOD4.gml': [49.0, 49.2, 8.3, 8.5],
  'OGC-v2_Building_and_Garage_LOD2.gml': [49.0, 49.2, 8.3, 8.5],
  'OGC-v3_BuildingUnits_Storeys_xlink.gml': [49.0, 49.2, 8.3, 8.5],
  'OGC-v3_FZK-Haus_LOD3_interior.gml': [49.0, 49.2, 8.3, 8.5],
  'OGC-v3_Building_LOD2_attributes.gml': [47.9, 48.2, 11.7, 12.0],
  'OGC-v3_Opera-Lyon_LOD2.gml': [45.7, 45.8, 4.8, 4.9],
  'TUM-v3_Transportation.gml': [48.1, 48.2, 11.5, 11.6],
  // Names Soldner Berlin but uses coordinates of a few metres: lands just outside Berlin. Fine for the sun.
  'citygml4j-v3_LOD2_Buildings.gml': [52.2, 52.7, 12.9, 13.8],
  'OGC-v3_Road_over_Bridge_LOD2.gml': null, // no CRS: the user has to enter a location
};

test('bundled samples', () => {
  const dir = new URL('../samples/', import.meta.url);
  const files = readdirSync(dir).filter((f) => f.endsWith('.gml'));
  assert.deepEqual(files.sort(), Object.keys(EXPECTED).sort(), 'every sample has an expectation');
  for (const f of files) {
    const text = readFileSync(new URL(f, dir), 'utf8');
    const srs = text.match(/srsName="([^"]*)"/)?.[1] ?? null;
    const m = text.match(/<gml:(?:posList|pos)(?:\s[^>]*)?>\s*([-\d.eE]+)\s+([-\d.eE]+)/);
    const x = Number(m[1]), y = Number(m[2]);
    const loc = locateModel(srs, { min: [x, y, 0], max: [x, y, 0] });
    const want = EXPECTED[f];
    if (!want) { assert.equal(loc, null, f); continue; }
    assert.ok(loc, `${f}: located`);
    const [a, b, c, d] = want;
    assert.ok(loc.lat >= a && loc.lat <= b && loc.lon >= c && loc.lon <= d, `${f}: ${loc.lat}, ${loc.lon}`);
  }
});
