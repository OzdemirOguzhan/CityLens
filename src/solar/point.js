// Sun at one point: which part of the sky the point sees (mask), and for
// every 5 minutes of the year whether the sun reaches it (carpet). Both are rays from the point, run by the
// sun-hours worker (sunhours.js): the mask as one ray per 1° × 1° sky cell, the carpet as one ray per sample.
import { sunPosition } from '../sun.js';
import { zonedTimeToDate } from '../geo.js';

export const SKY_ALT = 90; // rows: altitude 0–90°, 1° each
export const SKY_AZ = 360; // columns: azimuth 0–360° from north, clockwise, 1° each
export const YEAR_STEP = 5; // minutes
export const SLOTS = (24 * 60) / YEAR_STEP;

const RAD = Math.PI / 180;
const unit = (az, alt) => [Math.sin(az * RAD) * Math.cos(alt * RAD), Math.cos(az * RAD) * Math.cos(alt * RAD), Math.sin(alt * RAD)];

/** One "sample" (ray direction) per sky cell, centre of the cell; row-major: index = alt * SKY_AZ + az. */
export function skySamples() {
  const samples = new Array(SKY_ALT * SKY_AZ);
  for (let a = 0; a < SKY_ALT; a++) {
    for (let z = 0; z < SKY_AZ; z++) samples[a * SKY_AZ + z] = { minute: 0, vector: unit(z + 0.5, a + 0.5) };
  }
  return samples;
}

/** Whether the sky cell at (azimuth, altitude) is open, from a mask (Uint8Array, 1 = the point sees the sky). */
export function skyOpen(mask, azimuth, altitude) {
  if (altitude < 0) return false;
  const a = Math.min(SKY_ALT - 1, Math.floor(altitude));
  const z = Math.floor((((azimuth % 360) + 360) % 360)) % SKY_AZ;
  return mask[a * SKY_AZ + z] === 1;
}

const daysInYear = (y) => ((y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 366 : 365);

/**
 * Sun samples every YEAR_STEP minutes of local clock time for a whole year, only while the sun is up.
 * Returns { samples, cell: Int32Array (day * SLOTS + slot per sample), days, year }.
 */
export function yearSamples(year, lat, lon, timeZone) {
  const days = daysInYear(year);
  const samples = [], cells = [];
  for (let d = 0; d < days; d++) {
    const date = new Date(Date.UTC(year, 0, 1 + d));
    const ymd = { year, month: date.getUTCMonth() + 1, day: date.getUTCDate() };
    const at = (h, m) => zonedTimeToDate({ ...ymd, hour: h, minute: m }, timeZone).getTime();
    const noon = at(12, 0);
    // On most days local clock time is a fixed offset: one conversion per day. Days with a clock change convert
    // every sample.
    const steady = noon - at(0, 0) === 720 * 60000 && at(23, 0) - noon === 660 * 60000;
    for (let s = 0; s < SLOTS; s++) {
      const minute = s * YEAR_STEP + YEAR_STEP / 2;
      const t = steady ? noon + (minute - 720) * 60000
        : at(Math.floor(minute / 60), Math.floor(minute % 60)) + (minute % 1) * 60000;
      const pos = sunPosition(new Date(t), lat, lon);
      if (pos.altitude <= 0) continue;
      samples.push({ minute, vector: pos.vector });
      cells.push(d * SLOTS + s);
    }
  }
  return { samples, cell: Int32Array.from(cells), days, year };
}

/**
 * Carpet from the worker's mask for the year samples: Uint8Array(days * SLOTS), 0 = night, 1 = sun up but
 * blocked, 2 = the sun reaches the point. Plus totals: { hours, monthHours[12], sunUpHours }.
 */
export function yearCarpet(year, mask) {
  const carpet = new Uint8Array(year.days * SLOTS);
  const month = new Array(12).fill(0);
  let lit = 0;
  for (let i = 0; i < year.cell.length; i++) {
    const c = year.cell[i];
    const on = mask[i] === 1;
    carpet[c] = on ? 2 : 1;
    if (on) {
      lit++;
      month[new Date(Date.UTC(year.year, 0, 1 + Math.floor(c / SLOTS))).getUTCMonth()]++;
    }
  }
  const h = YEAR_STEP / 60;
  return { carpet, hours: lit * h, monthHours: month.map((n) => n * h), sunUpHours: year.cell.length * h };
}

/**
 * Solar-time hour line: sun positions at a fixed hour angle over the range of declinations (one per ~1°), for
 * the polar diagram. hour = true solar time (12 = noon). Only points above the horizon.
 */
export function hourLine(hour, lat) {
  const H = (hour - 12) * 15 * RAD, phi = lat * RAD, pts = [];
  for (let dDeg = -23.44; dDeg <= 23.441; dDeg += 23.44 / 24) {
    const d = dDeg * RAD;
    const alt = Math.asin(Math.sin(phi) * Math.sin(d) + Math.cos(phi) * Math.cos(d) * Math.cos(H)) / RAD;
    if (alt <= 0) continue;
    const az = (Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(phi) - Math.tan(d) * Math.cos(phi)) / RAD + 180 + 360) % 360;
    pts.push({ azimuth: az, altitude: alt, declination: dDeg });
  }
  return pts;
}
