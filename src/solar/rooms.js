// Room report and sunlight standards: the windows of each room, their
// reference points, and the hours of sun the standards ask for. Informative only: the rules below come from
// secondary sources and the standards' own texts were not available.
import { floorZ } from './sunhours.js';

/**
 * EN 17037 "exposure to sunlight": hours on one day between 1 February and 21 March, clear sky, at a point on the
 * inside of the window: centre of its width, at least 1.2 m above the floor and 0.3 m above the sill. Sun below a
 * location's minimum altitude does not count (Table D.1). The table's values were not available here: Berlin
 * (52.5°N) 11° and Budapest (47.5°N) 14° are quoted from it, MIN_ALTITUDE interpolates them by latitude.
 */
export const EN17037 = {
  levels: [{ name: 'High', hours: 4 }, { name: 'Medium', hours: 3 }, { name: 'Minimum', hours: 1.5 }],
  minAltitude: (lat) => Math.min(19, Math.max(8, 11 + ((52.47 - lat) / (52.47 - 47.5)) * 3)),
  day: '03-21',
};

/**
 * DIN 5034-1 (2011 edition): a living room counts as sunlit with at least 4 h of possible sun on 21 March or at
 * least 1 h on 17 January, at the window centre in the facade plane, sun at least 6° high.
 */
export const DIN5034 = {
  minAltitude: 6,
  days: [{ day: '03-21', hours: 4 }, { day: '01-17', hours: 1 }],
};

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
export const compass = (az) => COMPASS[Math.round((((az % 360) + 360) % 360) / 45) % 8];

/** Room index (into grid.rooms) whose floor is under (x, y) and highest below z, or -1. */
function roomAt(grid, x, y, z) {
  let best = -1, bestZ = -Infinity;
  grid.rooms.forEach((r, i) => {
    const fz = floorZ(r.tris, x, y);
    if (fz != null && fz <= z + 0.01 && fz > bestZ) { best = i; bestZ = fz; }
  });
  return best;
}

/**
 * The building's windows (glass polygons, one per opening even when the file xlinks it twice), in scene
 * coordinates, with: centre, outward normal, azimuth, area, sill and head height, wall faces (distance of the
 * inner and outer wall surface from the glass along the normal), room, and the two standards' reference points.
 */
export function findWindows(model, origin, grid) {
  const byPolygon = new Map();
  for (const b of model.buckets) {
    if (b.category !== 'WindowSurface') continue;
    for (let t = 0; t < b.triPolygon.length; t++) {
      const p = b.triPolygon[t];
      if (!byPolygon.has(p)) byPolygon.set(p, { pos: [], nrm: [0, 0, 0] });
      const w = byPolygon.get(p);
      for (let k = 0; k < 9; k++) w.pos.push(b.positions[9 * t + k] - origin[k % 3]);
      for (let k = 0; k < 9; k++) w.nrm[k % 3] += b.normals[9 * t + k];
    }
  }
  // Wall vertices: the outer facade, the inner lining and the reveals between them all have vertices on the
  // opening's edge, at the depth of their face.
  const wallVerts = [];
  for (const b of model.buckets) {
    if (b.category !== 'WallSurface' && b.category !== 'InteriorWallSurface') continue;
    for (let i = 0; i < b.positions.length; i += 3) wallVerts.push(b.positions[i] - origin[0], b.positions[i + 1] - origin[1], b.positions[i + 2] - origin[2]);
  }

  const seen = new Set(), windows = [];
  for (const [polygon, w] of byPolygon) {
    // Area-weighted centre
    let ax = 0, ay = 0, az = 0, area = 0, zMin = Infinity, zMax = -Infinity;
    for (let i = 0; i < w.pos.length; i += 9) {
      const [x0, y0, z0, x1, y1, z1, x2, y2, z2] = w.pos.slice(i, i + 9);
      const cx = (y1 - y0) * (z2 - z0) - (z1 - z0) * (y2 - y0);
      const cy = (z1 - z0) * (x2 - x0) - (x1 - x0) * (z2 - z0);
      const cz = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0);
      const a = Math.hypot(cx, cy, cz) / 2;
      area += a; ax += a * (x0 + x1 + x2) / 3; ay += a * (y0 + y1 + y2) / 3; az += a * (z0 + z1 + z2) / 3;
      zMin = Math.min(zMin, z0, z1, z2); zMax = Math.max(zMax, z0, z1, z2);
    }
    const c = [ax / area, ay / area, az / area];
    const key = c.map((v) => Math.round(v * 50)).join(',');
    if (seen.has(key)) continue; // the same glass twice (xlink)
    seen.add(key);
    const hn = Math.hypot(w.nrm[0], w.nrm[1]);
    if (hn < 1e-6) continue; // a roof light: not handled
    const n = [w.nrm[0] / hn, w.nrm[1] / hn, 0]; // horizontal outward normal
    const tan = [-n[1], n[0]]; // along the wall
    let halfWidth = 0;
    for (let i = 0; i < w.pos.length; i += 3) halfWidth = Math.max(halfWidth, Math.abs((w.pos[i] - c[0]) * tan[0] + (w.pos[i + 1] - c[1]) * tan[1]));

    // Wall faces: depths of wall vertices on the opening's outline (within its width and height, close to it).
    let inner = 0, outer = 0;
    for (let i = 0; i < wallVerts.length; i += 3) {
      const dx = wallVerts[i] - c[0], dy = wallVerts[i + 1] - c[1], z = wallVerts[i + 2];
      const along = dx * tan[0] + dy * tan[1], depth = dx * n[0] + dy * n[1];
      if (Math.abs(along) > halfWidth + 0.05 || z < zMin - 0.05 || z > zMax + 0.05 || Math.abs(depth) > 0.6) continue;
      inner = Math.min(inner, depth); outer = Math.max(outer, depth);
    }
    if (inner === 0) inner = -0.15;
    if (outer === 0) outer = 0.15;

    const at = (depth, z) => [c[0] + n[0] * depth, c[1] + n[1] * depth, z];
    const probe = at(inner - 0.3, c[2]);
    const room = roomAt(grid, probe[0], probe[1], c[2]);
    const floor = room >= 0 ? grid.rooms[room].floorZ : zMin - 0.9;
    // EN 17037: inside face, ≥1.2 m above the floor and ≥0.3 m above the sill, but inside the opening.
    const enZ = Math.min(Math.max(floor + 1.2, zMin + 0.3), zMax - 0.05);
    const azimuth = ((Math.atan2(n[0], n[1]) * 180) / Math.PI + 360) % 360;
    windows.push({
      polygon, centre: c, normal: n, azimuth, area, sill: zMin - floor, head: zMax - floor, inner, outer, room,
      // 1 cm into the room / out of the facade, so the point is not on the wall's own surface
      enPoint: at(inner - 0.01, enZ),
      dinPoint: at(outer + 0.01, c[2]),
    });
  }
  return windows;
}

/** Union over a room's windows: minutes when the sun reaches at least one reference point, above minAltitude. */
function roomMinutes(mask, sampleCount, pointIndices, samples, minAltitude, step) {
  let minutes = 0;
  for (let s = 0; s < sampleCount; s++) {
    if (samples[s].altitude < minAltitude) continue;
    if (pointIndices.some((i) => mask[i * sampleCount + s])) minutes += step;
  }
  return minutes;
}

/**
 * Standards for every room. `runDay(dayKey)` resolves to { samples, step, mask } for the reference points
 * returned by standardPoints(windows) (EN points first, then DIN points).
 */
export function standardPoints(windows) {
  const pts = [];
  for (const w of windows) pts.push(...w.enPoint);
  for (const w of windows) pts.push(...w.dinPoint);
  return new Float32Array(pts);
}

export function evaluateRooms(grid, windows, days, lat) {
  const nw = windows.length;
  const enMin = EN17037.minAltitude(lat);
  return grid.rooms.map((room, r) => {
    const idx = windows.map((w, i) => (w.room === r ? i : -1)).filter((i) => i >= 0);
    if (!idx.length) return { en: null, din: null, windows: [] };
    const run = (day, offset, minAlt) => {
      const d = days[day];
      return roomMinutes(d.mask, d.samples.length, idx.map((i) => i + offset), d.samples, minAlt, d.step);
    };
    const enMinutes = run(EN17037.day, 0, enMin);
    const level = EN17037.levels.find((l) => enMinutes >= l.hours * 60 - 1e-6);
    const din = DIN5034.days.map(({ day, hours }) => {
      const minutes = run(day, nw, DIN5034.minAltitude);
      return { day, hours, minutes, pass: minutes >= hours * 60 - 1e-6 };
    });
    return {
      windows: idx,
      en: { minutes: enMinutes, level: level?.name || null, minAltitude: enMin },
      din: { days: din, pass: din.some((d) => d.pass) },
    };
  });
}
