// Solar heat gain through the windows. Per window: a grid of points on the
// outside of the glass gives the sunlit share at each sun sample (reveals and eaves shade it), a sky mask from the
// glass centre gives the share of diffuse sky light it sees; irradiance.js turns that into W per m² of opening.
// Room gain = Σ windows (W/m² × opening area × glass share × g).
import { sunPosition } from '../sun.js';
import { skySamples } from './point.js';
import { ashraeConstants, skyViewFactor, windowIrradiance, DEFAULT_G, DEFAULT_GLASS_SHARE } from './irradiance.js';

export const GAIN_STEP = 5; // minutes between samples

/**
 * Points on the outside of each window's glass (1 cm out), at most `maxStep` m apart (about 30–60 per window at
 * 0.2 m). area[i]: the share of its window's area each point stands for.
 */
export function glassPoints(model, origin, windows, maxStep = 0.2) {
  const tris = new Map(windows.map((w) => [w.polygon, []]));
  for (const b of model.buckets) {
    if (b.category !== 'WindowSurface') continue;
    for (let t = 0; t < b.triPolygon.length; t++) {
      const list = tris.get(b.triPolygon[t]);
      if (list) for (let k = 0; k < 9; k++) list.push(b.positions[9 * t + k] - origin[k % 3]);
    }
  }
  const points = [], owner = [];
  windows.forEach((w, wi) => {
    const t = tris.get(w.polygon), n = w.normal, tan = [-n[1], n[0]], c = w.centre;
    // window plane coordinates: u along the wall, v = height
    const uv = [];
    for (let i = 0; i < t.length; i += 3) uv.push((t[i] - c[0]) * tan[0] + (t[i + 1] - c[1]) * tan[1], t[i + 2]);
    const us = uv.filter((_, i) => i % 2 === 0), vs = uv.filter((_, i) => i % 2 === 1);
    const [u0, u1, v0, v1] = [Math.min(...us), Math.max(...us), Math.min(...vs), Math.max(...vs)];
    const step = Math.min(maxStep, Math.sqrt(w.area / 30));
    for (let u = u0 + step / 2; u < u1; u += step) {
      for (let v = v0 + step / 2; v < v1; v += step) {
        if (!inside(uv, u, v)) continue;
        points.push(c[0] + tan[0] * u + n[0] * 0.01, c[1] + tan[1] * u + n[1] * 0.01, v);
        owner.push(wi);
      }
    }
  });
  const counts = new Array(windows.length).fill(0);
  for (const o of owner) counts[o]++;
  const area = Float32Array.from(owner, (o) => windows[o].area / counts[o]);
  return { points: new Float32Array(points), owner: Int32Array.from(owner), area };
}

function inside(uv, x, y) { // point in any triangle (u, v pairs, 3 per triangle)
  for (let i = 0; i < uv.length; i += 6) {
    const [ax, ay, bx, by, cx, cy] = uv.slice(i, i + 6);
    const d = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
    if (Math.abs(d) < 1e-12) continue;
    const a = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / d, b = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / d;
    if (a >= -1e-6 && b >= -1e-6 && a + b <= 1 + 1e-6) return true;
  }
  return false;
}

/**
 * Gains for the house. `instantOn(date, minute)` converts local clock time; `sunHours` runs the rays.
 * day(date) → { minutes: number[], window: Float32Array per window (W/m² of opening, through the glazing, before
 *   glass share and g), incident: Float32Array per window (W/m² on the opening) } — cached per date.
 * year(y) → 12 such days (21st of each month).
 */
export class SolarGain {
  constructor({ model, origin, windows, sunHours, place, instantOn }) {
    Object.assign(this, { windows, sunHours, place, instantOn });
    this.glass = glassPoints(model, origin, windows);
    this.days = new Map();
    this.g = DEFAULT_G;
    this.glassShare = DEFAULT_GLASS_SHARE;
    this.queue = Promise.resolve(); // one worker run at a time on the 'gain' channel (a new run would cancel)
  }

  /** Forget every result (the surroundings changed); jobs queued before this are dropped. */
  reset() {
    this.generation = (this.generation || 0) + 1;
    this.days.clear();
    this.pendingDays?.clear();
    this.fSky = null;
    this.skyMask = null;
  }

  serial(fn) {
    const gen = this.generation || 0;
    const job = () => (gen === (this.generation || 0) ? fn() : Promise.reject(new Error('cancelled')));
    const run = this.queue.then(job, job);
    this.queue = run.catch(() => {});
    return run;
  }

  /** Sky view factor of every window (one sky mask per glass centre, 1 cm outside). */
  init() { return this.fSky ? Promise.resolve() : this.serial(() => this.initNow()); }

  async initNow() {
    if (this.fSky) return;
    const centres = [];
    for (const w of this.windows) centres.push(w.centre[0] + w.normal[0] * 0.01, w.centre[1] + w.normal[1] * 0.01, w.centre[2]);
    const sky = skySamples();
    const r = await this.sunHours.computePoints(new Float32Array(centres), sky, 1, 'gain');
    if (!r) throw new Error('cancelled');
    this.skyMask = r.mask; // per window, 90 × 360 cells (also used for the VSC)
    this.fSky = this.windows.map((w, i) => skyViewFactor(r.mask, w.normal, i * sky.length));
  }

  async day(date, step = GAIN_STEP) {
    const key = `${date}|${step}`;
    if (this.days.has(key)) return this.days.get(key);
    await this.init();
    if (!this.pendingDays) this.pendingDays = new Map();
    if (!this.pendingDays.has(key)) {
      const p = this.serial(() => this.dayNow(date, step, key));
      this.pendingDays.set(key, p);
      p.finally(() => { if (this.pendingDays.get(key) === p) this.pendingDays.delete(key); }).catch(() => {});
    }
    return this.pendingDays.get(key);
  }

  async dayNow(date, step, key) {
    if (this.days.has(key)) return this.days.get(key);
    const [year, month, d] = date.split('-').map(Number);
    const consts = ashraeConstants(year, month, d);
    const samples = [], suns = [];
    for (let m = step / 2; m < 24 * 60; m += step) {
      const sun = sunPosition(this.instantOn(date, m), this.place.lat, this.place.lon);
      suns.push(sun);
      if (sun.altitude > 0) samples.push({ minute: m, vector: sun.vector, index: suns.length - 1 });
    }
    const { points, owner } = this.glass;
    const r = await this.sunHours.computePoints(points, samples, step, 'gain');
    if (!r) throw new Error('cancelled');
    const nw = this.windows.length, S = samples.length, T = suns.length;
    const counts = new Array(nw).fill(0);
    for (let i = 0; i < owner.length; i++) counts[owner[i]]++;
    const lit = Array.from({ length: nw }, () => new Float32Array(T));
    for (let i = 0; i < owner.length; i++) {
      const row = lit[owner[i]];
      for (let s = 0; s < S; s++) if (r.mask[i * S + s]) row[samples[s].index] += 1 / counts[owner[i]];
    }
    const window = [], incident = [];
    this.windows.forEach((w, wi) => {
      const tr = new Float32Array(T), inc = new Float32Array(T);
      for (let t = 0; t < T; t++) {
        const e = windowIrradiance(suns[t], consts, w.normal, lit[wi][t], this.fSky[wi]);
        tr[t] = e.transmitted; inc[t] = e.incident;
      }
      window.push(tr); incident.push(inc);
    });
    const result = { date, step, minutes: suns.map((_, t) => t * step + step / 2), window, incident, lit };
    this.days.set(key, result);
    return result;
  }

  async year(year) {
    const days = [];
    for (let m = 1; m <= 12; m++) days.push(await this.day(`${year}-${String(m).padStart(2, '0')}-21`));
    return days;
  }

  /** Room gain over a day, W per sample: Σ windows of the room. */
  roomProfile(day, roomWindows) {
    const out = new Float32Array(day.minutes.length);
    for (const wi of roomWindows) {
      const k = this.windows[wi].area * this.glassShare * this.g;
      const tr = day.window[wi];
      for (let t = 0; t < out.length; t++) out[t] += tr[t] * k;
    }
    return out;
  }

  /** kWh in a day from a W profile. */
  static kwh(profile, step = GAIN_STEP) {
    let s = 0;
    for (const v of profile) s += v;
    return (s * step) / 60 / 1000;
  }
}
