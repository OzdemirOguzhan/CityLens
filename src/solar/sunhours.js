// Sun-hours map, main-thread side: the floor grid of every room, the
// blocking geometry, and a worker that counts each grid point's minutes of direct sun for one day.
import { sunPosition } from '../sun.js';

export const GRID_SPACING = 0.25; // m between grid points
export const GRID_LIFT = 0.01; // m above the floor
export const SAMPLE_STEP = 5; // minutes between sun samples
export const YEAR_GRID_STEP = 15; // minutes between sun samples of the year map

// What blocks the sun. Glass lets it through; ClosureSurfaces are virtual; furniture is left out of the map
// (it moves, and the map is about the rooms).
const NOT_BLOCKING = new Set(['WindowSurface', 'ClosureSurface', 'BuildingFurniture']);

/** Nearest ancestor of the given type, or -1. */
function ancestor(model, index, type) {
  for (let i = index; i >= 0; i = model.objects[i].parent) if (model.objects[i].type === type) return i;
  return -1;
}

/**
 * Grid points on the floors of the building's rooms, in scene coordinates (model shifted by `origin`).
 * Returns { points: Float32Array (x,y,z per point), room: Int32Array (room number per point), rooms: [{ index,
 * name, floorZ, count, area, tris }] } (tris: the room's floor triangles, 9 numbers each; area in m²). Cells are aligned to one grid for the whole house; a cell centre counts when it lies
 * on one of the room's FloorSurface triangles.
 */
export function buildFloorGrid(model, origin, spacing = GRID_SPACING) {
  const tris = new Map(); // room object index → [x0,y0,z0, x1,y1,z1, x2,y2,z2, ...]
  for (const b of model.buckets) {
    if (b.category !== 'FloorSurface') continue;
    for (let t = 0; t < b.triObject.length; t++) {
      const room = ancestor(model, b.triObject[t], 'BuildingRoom');
      if (room < 0) continue;
      if (!tris.has(room)) tris.set(room, []);
      const list = tris.get(room);
      for (let k = 0; k < 9; k++) list.push(b.positions[9 * t + k] - origin[k % 3]);
    }
  }
  const x0 = model.bbox.min[0] - origin[0], y0 = model.bbox.min[1] - origin[1];
  const pts = [], roomOf = [], rooms = [];
  const label = (i) => model.objects[i].name || model.objects[i].id || '';
  const order = [...tris].sort((a, b) => label(a[0]).localeCompare(label(b[0]), 'en', { numeric: true }) || a[0] - b[0]);
  for (const [index, list] of order) { // rooms by name: Room 1, Room 2, … Room 10
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, minZ = Infinity;
    for (let i = 0; i < list.length; i += 3) {
      minX = Math.min(minX, list[i]); maxX = Math.max(maxX, list[i]);
      minY = Math.min(minY, list[i + 1]); maxY = Math.max(maxY, list[i + 1]);
      minZ = Math.min(minZ, list[i + 2]);
    }
    const r = rooms.length;
    let count = 0;
    const i0 = Math.floor((minX - x0) / spacing), i1 = Math.ceil((maxX - x0) / spacing);
    const j0 = Math.floor((minY - y0) / spacing), j1 = Math.ceil((maxY - y0) / spacing);
    for (let i = i0; i <= i1; i++) {
      for (let j = j0; j <= j1; j++) {
        const x = x0 + (i + 0.5) * spacing, y = y0 + (j + 0.5) * spacing;
        const z = floorZ(list, x, y);
        if (z == null) continue;
        pts.push(x, y, z + GRID_LIFT);
        roomOf.push(r);
        count++;
      }
    }
    const obj = model.objects[index];
    let area = 0;
    for (let i = 0; i < list.length; i += 9) {
      area += Math.abs((list[i + 3] - list[i]) * (list[i + 7] - list[i + 1]) - (list[i + 6] - list[i]) * (list[i + 4] - list[i + 1])) / 2;
    }
    rooms.push({ index, name: obj.name || obj.id || `Room ${r + 1}`, floorZ: minZ, count, area, tris: list });
  }
  return { points: new Float32Array(pts), room: Int32Array.from(roomOf), rooms, spacing };
}

/**
 * Grid points on the rooms' inside walls (InteriorWallSurface, window reveals included), for the sun-hours map on
 * the walls. Each polygon gets points every `spacing` in its own plane (aligned to one grid per wall
 * plane), lifted 1 cm into the room. Which face looks into the room is not read from the file's winding (not
 * reliable): the side whose point 15 cm out lies over the room's floor wins, else the side facing the room's
 * middle. Near-horizontal faces (sills, window heads) are left out; the floor map covers the floors.
 * floorGrid: buildFloorGrid() result, for the rooms. Returns { points, normals (unit, into the room), room, rooms:
 * [{ count, area }], spacing }.
 */
export function buildWallGrid(model, origin, floorGrid, spacing = GRID_SPACING) {
  const roomOf = new Map(floorGrid.rooms.map((r, k) => [r.index, k]));
  const polys = new Map(); // polygon → { room, tris: [...] }
  for (const b of model.buckets) {
    if (b.category !== 'InteriorWallSurface') continue;
    for (let t = 0; t < b.triPolygon.length; t++) {
      const room = roomOf.get(ancestor(model, b.triObject[t], 'BuildingRoom'));
      if (room == null) continue;
      const key = b.triPolygon[t];
      if (!polys.has(key)) polys.set(key, { room, tris: [] });
      const list = polys.get(key).tris;
      for (let k = 0; k < 9; k++) list.push(b.positions[9 * t + k] - origin[k % 3]);
    }
  }
  // Middle of each room's floor points, for the fallback side test.
  const mid = floorGrid.rooms.map(() => [0, 0, 0]);
  for (let i = 0; i < floorGrid.room.length; i++) {
    const m = mid[floorGrid.room[i]];
    m[0] += floorGrid.points[3 * i]; m[1] += floorGrid.points[3 * i + 1]; m[2]++;
  }
  const pts = [], nrm = [], rm = [], seen = new Set();
  for (const { room, tris } of polys.values()) {
    // Area-weighted normal and centre.
    const n = [0, 0, 0], c = [0, 0, 0];
    let area = 0;
    for (let i = 0; i < tris.length; i += 9) {
      const ux = tris[i + 3] - tris[i], uy = tris[i + 4] - tris[i + 1], uz = tris[i + 5] - tris[i + 2];
      const vx = tris[i + 6] - tris[i], vy = tris[i + 7] - tris[i + 1], vz = tris[i + 8] - tris[i + 2];
      const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
      // Triangles of one polygon may be wound either way: line them up with the first.
      const sgn = n[0] * cx + n[1] * cy + n[2] * cz < 0 ? -1 : 1;
      n[0] += sgn * cx; n[1] += sgn * cy; n[2] += sgn * cz;
      const a = Math.hypot(cx, cy, cz) / 2;
      area += a;
      for (let k = 0; k < 3; k++) c[k] += (a * (tris[i + k] + tris[i + 3 + k] + tris[i + 6 + k])) / 3;
    }
    const len = Math.hypot(...n);
    if (!len || area < 1e-4) continue;
    for (let k = 0; k < 3; k++) { n[k] /= len; c[k] /= area; }
    if (Math.abs(n[2]) > 0.9) continue; // a sill or a window head
    // Which side is the room's?
    const floorTris = floorGrid.rooms[room].tris;
    const over = (sgn) => floorZ(floorTris, c[0] + sgn * n[0] * 0.15, c[1] + sgn * n[1] * 0.15) != null;
    let side = over(1) && !over(-1) ? 1 : over(-1) && !over(1) ? -1 : 0;
    if (!side) {
      const m = mid[room];
      side = (m[0] / m[2] - c[0]) * n[0] + (m[1] / m[2] - c[1]) * n[1] >= 0 ? 1 : -1;
    }
    for (let k = 0; k < 3; k++) n[k] *= side;
    // Plane axes: t along the wall (horizontal), b up the wall.
    const th = Math.hypot(n[0], n[1]);
    const t = [-n[1] / th, n[0] / th, 0];
    const b = [n[1] * t[2] - n[2] * t[1], n[2] * t[0] - n[0] * t[2], n[0] * t[1] - n[1] * t[0]];
    if (b[2] < 0) for (let k = 0; k < 3; k++) b[k] = -b[k];
    const proj = (i) => [tris[i] * t[0] + tris[i + 1] * t[1] + tris[i + 2] * t[2], tris[i] * b[0] + tris[i + 1] * b[1] + tris[i + 2] * b[2]];
    const d = c[0] * n[0] + c[1] * n[1] + c[2] * n[2]; // the plane: p·n = d
    const tri2 = [];
    let s0 = Infinity, s1 = -Infinity, r0 = Infinity, r1 = -Infinity;
    for (let i = 0; i < tris.length; i += 3) {
      const [ps, pr] = proj(i);
      tri2.push(ps, pr);
      s0 = Math.min(s0, ps); s1 = Math.max(s1, ps); r0 = Math.min(r0, pr); r1 = Math.max(r1, pr);
    }
    for (let i = Math.floor(s0 / spacing); i * spacing < s1; i++) {
      for (let j = Math.floor(r0 / spacing); j * spacing < r1; j++) {
        const ps = (i + 0.5) * spacing, pr = (j + 0.5) * spacing;
        if (!inTriangles2(tri2, ps, pr)) continue;
        const x = t[0] * ps + b[0] * pr + n[0] * (d + GRID_LIFT);
        const y = t[1] * ps + b[1] * pr + n[1] * (d + GRID_LIFT);
        const z = t[2] * ps + b[2] * pr + n[2] * (d + GRID_LIFT);
        const key = `${x.toFixed(2)},${y.toFixed(2)},${z.toFixed(2)},${room}`; // a polygon the file has twice
        if (seen.has(key)) continue;
        seen.add(key);
        pts.push(x, y, z); nrm.push(...n); rm.push(room);
      }
    }
  }
  const rooms = floorGrid.rooms.map(() => ({ count: 0, area: 0 }));
  for (const r of rm) { rooms[r].count++; rooms[r].area += spacing * spacing; }
  return { points: new Float32Array(pts), normals: new Float32Array(nrm), room: Int32Array.from(rm), rooms, spacing };
}

/** Whether (x, y) lies in one of the 2D triangles [x0, y0, x1, y1, x2, y2, …]. */
function inTriangles2(t, x, y) {
  const eps = 1e-9;
  for (let i = 0; i < t.length; i += 6) {
    const ax = t[i], ay = t[i + 1], bx = t[i + 2], by = t[i + 3], cx = t[i + 4], cy = t[i + 5];
    const d = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
    if (Math.abs(d) < 1e-12) continue;
    const u = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / d;
    const v = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / d;
    if (u >= -eps && v >= -eps && u + v <= 1 + eps) return true;
  }
  return false;
}

/** Height of the triangle under (x, y), or null when the point is on none of them. */
export function floorZ(t, x, y) {
  const eps = 1e-6;
  for (let i = 0; i < t.length; i += 9) {
    const ax = t[i], ay = t[i + 1], bx = t[i + 3], by = t[i + 4], cx = t[i + 6], cy = t[i + 7];
    const d = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
    if (Math.abs(d) < 1e-12) continue; // vertical or degenerate
    const u = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / d;
    const v = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / d;
    if (u < -eps || v < -eps || u + v > 1 + eps) continue;
    return u * t[i + 2] + v * t[i + 5] + (1 - u - v) * t[i + 8];
  }
  return null;
}

/** Every triangle that blocks the sun, in scene coordinates, as one non-indexed position array. */
export function blockingTriangles(model, origin) {
  let n = 0;
  for (const b of model.buckets) if (!NOT_BLOCKING.has(b.category)) n += b.positions.length;
  const out = new Float32Array(n);
  let k = 0;
  for (const b of model.buckets) {
    if (NOT_BLOCKING.has(b.category)) continue;
    for (let i = 0; i < b.positions.length; i++) out[k++] = b.positions[i] - origin[i % 3];
  }
  return out;
}

/**
 * Sun samples for one local day: the middle of every `step`-minute interval when the sun is above the horizon.
 * `instantAt(minute)` turns a local clock minute into a Date.
 */
export function daySamples(instantAt, lat, lon, step = SAMPLE_STEP) {
  const samples = [];
  for (let m = step / 2; m < 24 * 60; m += step) {
    const pos = sunPosition(instantAt(m), lat, lon);
    if (pos.altitude > 0) samples.push({ minute: m, vector: pos.vector, altitude: pos.altitude });
  }
  return samples;
}

/**
 * Sun samples for the year map: three days a month stand for its ten-day periods (1–10, 11–20, 21–end;
 * the middle day of each), the sun every `step` minutes while it is up. Each sample counts `step` × the days of
 * its period (`weight`, minutes) and carries its period (`group` = month × 3 + period, 0–35), so one run gives the
 * year, the months and the winter half (21 Sep – 20 Mar: groups 26–35 and 0–7). `instantOn(date, minute)` turns
 * a local clock minute of a YYYY-MM-DD date into a Date. Returns { samples, groups: 36, sunUp } with sunUp the
 * minutes of the year the sun is above the horizon (the same sampling: the share of possible sun).
 */
export function yearGridSamples(year, instantOn, lat, lon, step = YEAR_GRID_STEP) {
  const samples = [];
  let sunUp = 0;
  for (let m = 0; m < 12; m++) {
    const days = new Date(Date.UTC(year, m + 1, 0)).getUTCDate();
    for (let k = 0; k < 3; k++) {
      const from = 1 + 10 * k, to = k < 2 ? 10 * (k + 1) : days, n = to - from + 1;
      const date = `${year}-${String(m + 1).padStart(2, '0')}-${String(Math.round((from + to) / 2)).padStart(2, '0')}`;
      for (let t = step / 2; t < 24 * 60; t += step) {
        const pos = sunPosition(instantOn(date, t), lat, lon);
        if (pos.altitude <= 0) continue;
        samples.push({ minute: t, vector: pos.vector, weight: step * n, group: m * 3 + k });
        sunUp += step * n;
      }
    }
  }
  return { samples, groups: 36, sunUp };
}

/** Group indices (yearGridSamples) of a month, and of the winter half (21 Sep – 20 Mar). */
export const monthGroups = (m) => [m * 3, m * 3 + 1, m * 3 + 2];
export const WINTER_GROUPS = [26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 0, 1, 2, 3, 4, 5, 6, 7];

/** Runs the worker; keeps finished days in a cache so going back to a date is instant. */
export class SunHours {
  constructor(model, origin) {
    this.grid = buildFloorGrid(model, origin);
    this.wallGrid = buildWallGrid(model, origin, this.grid);
    this.worker = new Worker(new URL('./sunhours.worker.js', import.meta.url), { type: 'module' });
    this.houseTriangles = blockingTriangles(model, origin);
    this.worker.postMessage({ type: 'geometry', positions: this.houseTriangles });
    this.cache = new Map(); // key → result for the floor grid
    this.wallCache = new Map(); // key → result for the wall grid
    this.yearCache = new Map(); // year → year-map result for the floor grid
    this.nextId = 1;
    // Requests in flight per channel ('grid', 'points'): a new request replaces the older one of its channel only.
    this.pending = new Map(); // channel → { id, key, resolve, reject, onProgress, samples }
    this.worker.onmessage = (e) => this.onMessage(e.data);
    this.worker.onerror = (e) => {
      for (const p of this.pending.values()) p.reject(new Error(e.message || 'Sun-hours worker failed'));
      this.pending.clear();
    };
  }

  /**
   * Adds neighbouring buildings (triangles, scene coordinates) to what blocks the rays: the worker rebuilds its
   * BVH. Every request in flight is cancelled (resolves to null) and the cache is emptied: results belong to one
   * set of surroundings.
   */
  setSurroundings(positions) {
    if (!positions.length && !this.extraTriangles) return; // nothing to change
    this.extraTriangles = positions.length;
    for (const channel of [...this.pending.keys()]) this.cancel(channel);
    this.cache.clear();
    this.wallCache.clear();
    this.yearCache.clear();
    const all = new Float32Array(this.houseTriangles.length + positions.length);
    all.set(this.houseTriangles);
    all.set(positions, this.houseTriangles.length);
    this.worker.postMessage({ type: 'geometry', positions: all });
  }

  /**
   * Minutes of direct sun per grid point for the day `key` (e.g. the date). Resolves to { minutes, first, last,
   * ms, samples } or to null when a newer request replaced this one.
   */
  compute(key, samples, step = SAMPLE_STEP, onProgress = null, walls = false) {
    const cache = walls ? this.wallCache : this.cache, channel = walls ? 'walls' : 'grid';
    if (cache.has(key)) return Promise.resolve(cache.get(key));
    const running = this.pending.get(channel);
    if (running?.key === key) { // already on its way (map and room card ask for the same day)
      if (onProgress) running.listeners.push(onProgress);
      return running.promise;
    }
    return this.request(channel, key, (walls ? this.wallGrid : this.grid).points, samples, step, false, onProgress, cache);
  }

  /** The same for the inside walls: { minutes, first, last, ms, samples } per wall grid point. */
  computeWalls(key, samples, step = SAMPLE_STEP, onProgress = null) {
    return this.compute(key, samples, step, onProgress, true);
  }

  /**
   * Direct sun over a whole year on the floor grid, from yearGridSamples(): { minutes (per year), groups
   * (minutes per ten-day period, point i at i * 36), ms, samples } per grid point, cached per `key` (the year).
   */
  computeYear(key, year, onProgress = null) {
    if (this.yearCache.has(key)) return Promise.resolve(this.yearCache.get(key));
    const running = this.pending.get('year-grid');
    if (running?.key === key) {
      if (onProgress) running.listeners.push(onProgress);
      return running.promise;
    }
    return this.request('year-grid', key, this.grid.points, year.samples, YEAR_GRID_STEP, false, onProgress, this.yearCache, year.groups);
  }

  /**
   * Any points (Float32Array x,y,z), with the sunlit state of every sample: result.mask[i * samples + s] is 1 when
   * point i sees the sun at sample s. Not cached. Used for the window reference points of the standards.
   */
  computePoints(points, samples, step, channel = 'points') {
    return this.request(channel, null, points, samples, step, true, null);
  }

  /** Overcast-sky component per point (daylight.js). Resolves to { sc, rays, ms } or null when replaced. */
  computeDaylight(points, patches, onProgress = null, channel = 'daylight') {
    this.cancel(channel);
    const entry = { id: this.nextId++, key: null, listeners: onProgress ? [onProgress] : [], samples: 0 };
    entry.promise = new Promise((resolve, reject) => { entry.resolve = resolve; entry.reject = reject; });
    this.pending.set(channel, entry);
    this.worker.postMessage({ type: 'daylight', id: entry.id, channel, points, patches });
    return entry.promise;
  }

  request(channel, key, points, samples, step, mask, onProgress, cache = this.cache, groups = 0) {
    this.cancel(channel);
    const entry = { id: this.nextId++, key, cache, listeners: onProgress ? [onProgress] : [], samples: samples.length };
    entry.promise = new Promise((resolve, reject) => { entry.resolve = resolve; entry.reject = reject; });
    this.pending.set(channel, entry);
    this.worker.postMessage({ type: 'run', id: entry.id, channel, points, samples, step, mask, groups });
    return entry.promise;
  }

  cancel(channel = 'grid') {
    const p = this.pending.get(channel);
    if (!p) return;
    this.worker.postMessage({ type: 'cancel', channel });
    p.resolve(null);
    this.pending.delete(channel);
  }

  onMessage(msg) {
    const entry = [...this.pending].find(([, p]) => p.id === msg.id);
    if (!entry) return;
    const [channel, p] = entry;
    if (msg.type === 'progress') for (const f of p.listeners) f(msg.done / msg.total);
    else if (msg.type === 'result') {
      const result = msg.sc ? { sc: msg.sc, rays: msg.rays, ms: msg.ms }
        : { minutes: msg.minutes, first: msg.first, last: msg.last, mask: msg.mask, groups: msg.groups, ms: msg.ms, samples: p.samples };
      if (p.key != null) p.cache.set(p.key, result);
      this.pending.delete(channel);
      p.resolve(result);
    }
  }
}
