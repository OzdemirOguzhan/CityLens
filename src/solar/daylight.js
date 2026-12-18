// Daylight under an overcast sky: the daylight factor (DF) on the working
// plane and the vertical sky component (VSC) of each window. Neither depends on the date or the time.
//
// Sky: CIE standard overcast, luminance L(α) = Lz (1 + 2 sin α) / 3 at altitude α. Unobstructed horizontal
// illuminance E_h = 7π Lz / 9; every component below is a share of E_h.
// - Sky component (SC) at a grid point: rays from the point to small patches on the outside of every window's
//   glass; a ray that hits nothing (inside: walls, reveals; outside: eaves) sees the sky. Each patch adds
//   L(α) · cos(incidence on the plane) · solid angle. Light through open passages (ClosureSurface) and through
//   other rooms' windows counts. Ground and other reflections outside the house are left out (no ERC).
// - Internally reflected component (IRC): BRE split-flux formula, one value per room,
//   IRC = τ W (C Rfw + 5 Rcw) / (A (1 − R)) with C = 39 (no obstruction outside).
// - DF = SC · τ · glass share + IRC.
import { buildFloorGrid, GRID_LIFT } from './sunhours.js';

export const DAYLIGHT_SPACING = 0.5; // m between grid points
export const WORK_PLANE = 0.85; // m above the floor (EN 17037 reference plane)
export const PATCH = 0.1; // m: size of the glass patches the sky component is summed over
export const LIGHT_T = 0.8; // light transmittance of the glazing (double glazing)
export const REFLECTANCE = { floor: 0.2, wall: 0.5, ceiling: 0.7, glass: 0.1, opening: 0 };
export const IRC_C = 39; // split-flux coefficient for a window with no obstruction outside

export const E_H = (7 * Math.PI) / 9; // unobstructed horizontal illuminance, in units of the zenith luminance
export const skyLuminance = (sinAlt) => (1 + 2 * sinAlt) / 3; // relative to the zenith

// Map classes, % (fixed on every date: the overcast sky has none). One blue hue, light → dark
// (dataviz reference ramp steps 100–650, ordinal check passed on the page's dark surface).
export const DF_BINS = [0.5, 1, 2, 3, 5];
export const DF_RAMP = ['#cce3fd', '#9dc8f7', '#6aabf1', '#338ced', '#2370cd', '#0f4a96'];
export const DF_LABELS = ['< 0.5', '0.5–1', '1–2', '2–3', '3–5', '≥ 5'];
export const dfClass = (df) => DF_BINS.filter((b) => df >= b).length;

const toLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const LINEAR = DF_RAMP.map((hex) => [1, 3, 5].map((i) => toLinear(parseInt(hex.slice(i, i + 2), 16) / 255)));

/** Linear-RGB colour per grid cell (scene vertex colours) for DF values in %. */
export function dfColors(values) {
  const out = new Float32Array(values.length * 3);
  for (let i = 0; i < values.length; i++) out.set(LINEAR[dfClass(values[i])], 3 * i);
  return out;
}

/**
 * Vertical sky component (%) of a vertical window from its sky mask (Uint8Array 90 × 360 cells of 1°, 1 = open;
 * the layout of point.js, starting at `offset`). 39.6 % for a window that nothing obstructs.
 */
export function vscFromMask(mask, normal, offset = 0) {
  const d = Math.PI / 180;
  let sum = 0;
  for (let a = 0; a < 90; a++) {
    const alt = (a + 0.5) * d, ca = Math.cos(alt), l = skyLuminance(Math.sin(alt));
    for (let z = 0; z < 360; z++) {
      if (!mask[offset + a * 360 + z]) continue;
      const az = (z + 0.5) * d;
      const cosT = (Math.sin(az) * normal[0] + Math.cos(az) * normal[1]) * ca;
      if (cosT > 0) sum += l * cosT * ca * d * d;
    }
  }
  return (sum / E_H) * 100;
}

/** Sky component (share of E_h, before glazing) on a horizontal plane from a sky mask (same layout). */
export function scFromMask(mask, offset = 0) {
  const d = Math.PI / 180;
  let sum = 0;
  for (let a = 0; a < 90; a++) {
    const alt = (a + 0.5) * d, s = Math.sin(alt), w = skyLuminance(s) * s * Math.cos(alt) * d * d;
    for (let z = 0; z < 360; z++) if (mask[offset + a * 360 + z]) sum += w;
  }
  return sum / E_H;
}

/**
 * Working-plane grid: the floor grid at 0.5 m, raised to 0.85 m. Points that would sit above the roof (low
 * attic edges) are dropped later, once the worker has checked them.
 */
export function buildDaylightGrid(model, origin) {
  const g = buildFloorGrid(model, origin, DAYLIGHT_SPACING);
  for (let i = 2; i < g.points.length; i += 3) g.points[i] += WORK_PLANE - GRID_LIFT;
  return g;
}

/** Keep only the points where keep[i] is true. */
export function filterGrid(g, keep) {
  const pts = [], room = [];
  const count = new Array(g.rooms.length).fill(0);
  for (let i = 0; i < g.room.length; i++) {
    if (!keep[i]) continue;
    pts.push(g.points[3 * i], g.points[3 * i + 1], g.points[3 * i + 2]);
    room.push(g.room[i]);
    count[g.room[i]]++;
  }
  return { ...g, points: new Float32Array(pts), room: Int32Array.from(room), rooms: g.rooms.map((r, k) => ({ ...r, count: count[k] })) };
}

/** Glass patches for the worker: x, y, z, nx, ny, nz, area per patch (glass.points from gain.js glassPoints). */
export function patchArray(glass, windows) {
  const n = glass.owner.length, out = new Float32Array(n * 7);
  for (let i = 0; i < n; i++) {
    const w = windows[glass.owner[i]];
    out.set([glass.points[3 * i], glass.points[3 * i + 1], glass.points[3 * i + 2], w.normal[0], w.normal[1], w.normal[2] || 0, glass.area[i]], 7 * i);
  }
  return out;
}

function ancestor(model, index, type) {
  for (let i = index; i >= 0; i = model.objects[i].parent) if (model.objects[i].type === type) return i;
  return -1;
}

const triArea = (p, k) => {
  const ux = p[k + 3] - p[k], uy = p[k + 4] - p[k + 1], uz = p[k + 5] - p[k + 2];
  const vx = p[k + 6] - p[k], vy = p[k + 7] - p[k + 1], vz = p[k + 8] - p[k + 2];
  return Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
};

/** Area of a triangle (9 numbers from k) below the height z: clip, then measure. */
export function areaBelow(p, k, z) {
  const v = [0, 1, 2].map((i) => [p[k + 3 * i], p[k + 3 * i + 1], p[k + 3 * i + 2]]);
  const poly = [];
  for (let i = 0; i < 3; i++) {
    const a = v[i], b = v[(i + 1) % 3], ina = a[2] <= z, inb = b[2] <= z;
    if (ina) poly.push(a);
    if (ina !== inb) {
      const t = (z - a[2]) / (b[2] - a[2]);
      poly.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, z]);
    }
  }
  let area = 0;
  for (let i = 1; i + 1 < poly.length; i++) {
    const tri = [...poly[0], ...poly[i], ...poly[i + 1]];
    area += triArea(tri, 0);
  }
  return area;
}

/**
 * Inputs of the split-flux formula per room: surface areas below / above the windows' mid-height. `windows`
 * from rooms.js (scene coordinates); window areas are openings (glass share applied later).
 */
export function roomSurfaces(model, origin, grid, windows) {
  const byIndex = new Map(grid.rooms.map((r, k) => [r.index, k]));
  const rooms = grid.rooms.map((room, r) => {
    const ws = windows.filter((w) => w.room === r);
    const mid = ws.length ? ws.reduce((a, w) => a + w.centre[2], 0) / ws.length : room.floorZ + 1.4;
    return { mid, windowArea: ws.reduce((a, w) => a + w.area, 0), below: { floor: 0, wall: 0, opening: 0 }, above: { ceiling: 0, wall: 0, opening: 0 } };
  });
  for (const b of model.buckets) {
    const kind = { FloorSurface: 'floor', CeilingSurface: 'ceiling', InteriorWallSurface: 'wall', DoorSurface: 'wall', ClosureSurface: 'opening' }[b.category];
    if (!kind) continue;
    const p = new Float32Array(9);
    for (let t = 0; t < b.triObject.length; t++) {
      const r = byIndex.get(ancestor(model, b.triObject[t], 'BuildingRoom'));
      if (r == null) continue;
      for (let k = 0; k < 9; k++) p[k] = b.positions[9 * t + k] - origin[k % 3];
      const s = rooms[r], total = triArea(p, 0);
      if (kind === 'floor') s.below.floor += total;
      else if (kind === 'ceiling') s.above.ceiling += total;
      else {
        const lo = areaBelow(p, 0, s.mid);
        s.below[kind] += lo;
        s.above[kind] += total - lo;
      }
    }
  }
  return rooms;
}

/** Internally reflected component (%) of one room; glassArea = window openings × glass share. */
export function irc(s, glassArea, tau = LIGHT_T) {
  if (!(glassArea > 0)) return 0;
  const R = REFLECTANCE;
  const lowA = s.below.floor + s.below.wall + s.below.opening;
  const highA = s.above.ceiling + s.above.wall + s.above.opening;
  const rfw = (s.below.floor * R.floor + s.below.wall * R.wall + s.below.opening * R.opening) / lowA;
  const rcw = (s.above.ceiling * R.ceiling + s.above.wall * R.wall + s.above.opening * R.opening) / highA;
  const A = lowA + highA + s.windowArea;
  const rMean = (rfw * lowA + rcw * highA + s.windowArea * R.glass) / A;
  return (tau * glassArea * (IRC_C * rfw + 5 * rcw)) / (A * (1 - rMean));
}

/** Mean, median, minimum and share ≥ 2 % of a list of DF values. */
export function dfStats(values) {
  if (!values.length) return null;
  const v = [...values].sort((a, b) => a - b);
  const mean = v.reduce((a, x) => a + x, 0) / v.length;
  const median = v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2;
  return { mean, median, min: v[0], max: v[v.length - 1], share2: v.filter((x) => x >= 2).length / v.length, n: v.length };
}
