// node --test   (no dependencies)
import test from 'node:test';
import assert from 'node:assert/strict';
import { sunPosition, sunTimes, sunPath, solarTime } from '../src/sun.js';
import { zonedTimeToDate } from '../src/geo.js';

const near = (actual, expected, tol, what) =>
  assert.ok(Math.abs(actual - expected) <= tol, `${what}: ${actual} not within ±${tol} of ${expected}`);
const minutesBetween = (a, b) => (a.getTime() - b.getTime()) / 60000;

// Karlsruhe city centre (timeanddate's reference place for the values below).
const KA = { lat: 49.0069, lon: 8.4037 };
const berlin = (y, m, d, h, min) => zonedTimeToDate({ year: y, month: m, day: d, hour: h, minute: min }, 'Europe/Berlin');

// Reference: timeanddate.com, Karlsruhe 2026 (local time; read 2026-12-05). Times are rounded to the minute,
// azimuths to 1°, noon altitude to 0.1°.
const REFERENCE = [
  { date: [2026, 3, 21], rise: [6, 27], riseAz: 89, set: [18, 40], setAz: 272, noon: [12, 33], noonAlt: 41.3, length: '12:13:08' },
  { date: [2026, 6, 21], rise: [5, 22], riseAz: 51, set: [21, 34], setAz: 309, noon: [13, 28], noonAlt: 64.4, length: '16:12:22' },
  { date: [2026, 12, 21], rise: [8, 17], riseAz: 126, set: [16, 31], setAz: 234, noon: [12, 24], noonAlt: 17.6, length: '8:13:26' },
];

for (const r of REFERENCE) {
  test(`Karlsruhe ${r.date.join('-')} matches timeanddate`, () => {
    const [y, m, d] = r.date;
    const t = sunTimes(y, m, d, KA.lat, KA.lon);
    assert.equal(t.polar, null);
    near(minutesBetween(t.sunrise, berlin(y, m, d, ...r.rise)), 0, 1.5, 'sunrise (min)');
    near(minutesBetween(t.sunset, berlin(y, m, d, ...r.set)), 0, 1.5, 'sunset (min)');
    near(minutesBetween(t.solarNoon, berlin(y, m, d, ...r.noon)), 0, 1.5, 'solar noon (min)');
    near(t.noonAltitude, r.noonAlt, 0.15, 'noon altitude (°)');
    near(sunPosition(t.sunrise, KA.lat, KA.lon).azimuth, r.riseAz, 1, 'sunrise azimuth (°)');
    near(sunPosition(t.sunset, KA.lat, KA.lon).azimuth, r.setAz, 1, 'sunset azimuth (°)');
    const [hh, mm, ss] = r.length.split(':').map(Number);
    near(minutesBetween(t.sunset, t.sunrise), hh * 60 + mm + ss / 60, 1, 'day length (min)');
  });
}

test('solar noon: sun due south, noon altitude = 90° − latitude + declination', () => {
  const t = sunTimes(2026, 3, 21, KA.lat, KA.lon);
  const p = sunPosition(t.solarNoon, KA.lat, KA.lon, { refract: false });
  near(p.azimuth, 180, 0.05, 'azimuth');
  near(p.hourAngle, 0, 0.05, 'hour angle');
  near(p.geometricAltitude, 90 - KA.lat + p.declination, 0.01, 'altitude');
  near(p.vector[0], 0, 0.001, 'vector east');
  assert.ok(p.vector[1] < 0 && p.vector[2] > 0, 'vector points south and up');
  near(Math.hypot(...p.vector), 1, 1e-9, 'unit vector');
  near(solarTime(t.solarNoon, KA.lon), 720, 0.1, 'solar time (min)');
});

test('declination at the solstices and equation-of-time extremes', () => {
  near(sunPosition(new Date(Date.UTC(2026, 5, 21, 12)), 0, 0).declination, 23.44, 0.05, 'June solstice declination');
  near(sunPosition(new Date(Date.UTC(2026, 11, 21, 12)), 0, 0).declination, -23.44, 0.05, 'December solstice declination');
  near(sunPosition(new Date(Date.UTC(2026, 10, 3, 12)), 0, 0).equationOfTime, 16.4, 0.3, 'EoT early November (min)');
  near(sunPosition(new Date(Date.UTC(2026, 1, 11, 12)), 0, 0).equationOfTime, -14.2, 0.3, 'EoT mid February (min)');
});

test('morning sun is in the east, afternoon sun in the west (northern hemisphere)', () => {
  const am = sunPosition(berlin(2026, 6, 21, 8, 0), KA.lat, KA.lon);
  const pm = sunPosition(berlin(2026, 6, 21, 18, 0), KA.lat, KA.lon);
  assert.ok(am.azimuth > 45 && am.azimuth < 135 && am.vector[0] > 0, `morning azimuth ${am.azimuth}`);
  assert.ok(pm.azimuth > 225 && pm.azimuth < 315 && pm.vector[0] < 0, `evening azimuth ${pm.azimuth}`);
});

test('southern hemisphere: noon sun is due north', () => {
  const t = sunTimes(2026, 6, 21, -33.87, 151.21); // Sydney
  const az = sunPosition(t.solarNoon, -33.87, 151.21).azimuth;
  near(Math.min(az, 360 - az), 0, 0.1, 'angle from north (°)'); // 359.99° and 0.01° are both north
});

test('polar day and polar night', () => {
  assert.equal(sunTimes(2026, 6, 21, 78.2, 15.6).polar, 'day'); // Longyearbyen
  assert.equal(sunTimes(2026, 12, 21, 78.2, 15.6).polar, 'night');
  assert.equal(sunTimes(2026, 12, 21, 78.2, 15.6).sunrise, null);
});

test('sunPath samples a day and can drop night samples', () => {
  const start = berlin(2026, 3, 21, 0, 0), end = berlin(2026, 3, 22, 0, 0);
  const all = sunPath(start, end, 10, KA.lat, KA.lon);
  assert.equal(all.length, 24 * 6 + 1);
  const day = sunPath(start, end, 10, KA.lat, KA.lon, { aboveHorizonOnly: true });
  assert.ok(day.every((p) => p.altitude > 0));
  near(day.length * 10 / 60, 12.2, 0.3, 'hours of samples above the horizon');
});
