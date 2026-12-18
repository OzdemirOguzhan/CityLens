// Surroundings for the FZK-Haus: a suburban street around the house. The
// neighbours, garages, hedges, evergreen trees and cars are drawn in the scene, cast shadows and block the rays
// of every analysis; the road, pavements and paths lie flat on the ground and only receive shadows; windows and
// doors painted on the neighbours are decoration. An invented layout, not a real place.
//
// Scene coordinates: metres, x east, y north, z up from the house's base. The FZK-Haus walls span x −6…6 and
// y −5…5 (eaves 3.3 m, ridge 6.5 m along x); its front door is in the south facade, so the street runs south of
// it, east–west.

/**
 * A building: footprint x0…x1, y0…y1, walls up to `eaves`. Roof: 'flat', 'gable' (ridge along `axis`, 'x' or
 * 'y', gable walls at the ends) or 'hip' (all four sides slope; ridge along the longer side). Roof planes reach
 * `overhang` m past the walls. `wall`/`roof`: colours; `front`: 'S' or 'N', the facade with the door.
 */
const PALETTE = {
  white: 0xf1efe9, cream: 0xe9e2d0, sand: 0xe0d3b8, yellow: 0xeadfba, grey: 0xd5d8da, rose: 0xe8d4c8,
  red: 0x9a4332, terracotta: 0xb0603f, brown: 0x6f4a36, anthracite: 0x4d5054, slate: 0x5d6670,
};
const GLASS = 0x3b4955, DOOR = 0x6b4e3c, FRAME = 0xf7f5f0;
const GARAGE = 0xcfcac0, HEDGE = 0x55743e, CONIFER = 0x3f5f3a, TRUNK = 0x6a5140;
const ROAD = 0x55585c, PAVEMENT = 0xb7b2a8, PATH = 0xc4bdb0, MARKING = 0xf2f2ee, KERB = 0x9d998f;

const house = (x0, x1, y0, y1, eaves, ridge, roofType, axis, wall, roof, front) =>
  ({ x0, x1, y0, y1, eaves, ridge, roofType, axis, overhang: 0.5, wall: PALETTE[wall], roof: PALETTE[roof], front });

// Neighbours: one and two storeys, gable and hip roofs, ridges both ways, different colours and setbacks.
const HOUSES = [
  // the FZK-Haus row, north of the street (doors face south)
  house(-23, -12, -5.5, 3.5, 3.1, 7.6, 'gable', 'y', 'white', 'anthracite', 'S'),
  house(12, 25, -5, 5.5, 5.8, 8.6, 'hip', 'x', 'sand', 'terracotta', 'S'),
  house(-40, -30, -4.5, 4.5, 3.3, 7.0, 'gable', 'x', 'cream', 'red', 'S'),
  house(31, 42, -6, 3, 5.6, 8.2, 'gable', 'y', 'grey', 'slate', 'S'),
  // across the street (doors face north)
  house(-41, -31, -34, -25, 3.2, 7.4, 'gable', 'y', 'cream', 'red', 'N'),
  house(-24, -12, -35, -25, 3.3, 6.9, 'gable', 'x', 'yellow', 'brown', 'N'),
  house(-6.5, 6.5, -36, -25, 5.9, 9.0, 'gable', 'x', 'white', 'anthracite', 'N'),
  house(13, 25, -34, -25, 3.2, 6.8, 'hip', 'x', 'sand', 'brown', 'N'),
  house(31, 43, -35, -26, 3.3, 7.1, 'gable', 'x', 'rose', 'terracotta', 'N'),
  // behind the back gardens (their street is further north, out of the picture)
  house(-22, -10, 25, 35, 3.3, 7.2, 'gable', 'x', 'white', 'anthracite', 'N'),
  house(-4, 8, 26, 36, 5.8, 8.4, 'hip', 'x', 'sand', 'terracotta', 'N'),
  house(14, 26, 25, 34, 3.2, 7.6, 'gable', 'y', 'cream', 'red', 'N'),
];
const box = (x0, x1, y0, y1, z0, z1, color) => ({ x0, x1, y0, y1, z0, z1, color });
const GARAGES = [box(-26.6, -23.4, -4, 2, 0, 2.7, GARAGE), box(-27.4, -24.2, -33, -27, 0, 2.7, GARAGE), box(26, 29.2, -3, 3, 0, 2.7, GARAGE)];
const HEDGES = [
  box(-9.3, -8.7, -10.6, 16, 0, 1.3, HEDGE), box(8.7, 9.3, -10.6, 16, 0, 1.3, HEDGE), // between the plots
  box(-28, 28, 16, 16.6, 0, 1.6, HEDGE), // back of the gardens
  box(-8.7, -1.6, -10.6, -10.1, 0, 0.8, HEDGE), box(1.6, 8.7, -10.6, -10.1, 0, 0.8, HEDGE), // front, gap for the path
];
// Evergreen conifers: they shade all year, so they need no seasonal transmittance.
const TREES = [[-15, 21, 10, 2.2], [14, 22, 8.5, 1.9], [-9, -22.5, 7, 1.6], [30, 13, 9, 2], [-31, 19, 6.5, 1.5], [22, -21.5, 6, 1.4]];
const CARS = [[20.6, -10.3, 0x3b6ea5], [-25.9, -10.5, 0xb8bcc0], [-2.4, -24.6, 0x8c2f2f, 'x']];

export const SURROUNDINGS = [
  { id: 'open', name: 'Open field', note: 'No neighbours: the house alone, as in the steps before.' },
  {
    id: 'street', name: 'Suburban street',
    note: 'A street of one- and two-storey houses: neighbours 6 m to the east and west, houses across the road 20 m to the south, ' +
      'back gardens to the north. Hedges, evergreen trees and cars block the sun too; windows on the neighbours are decoration.',
  },
];

export const surroundings = (id) => SURROUNDINGS.find((s) => s.id === id) ?? SURROUNDINGS[0];

// ---- geometry helpers: push triangles (9 numbers) and one colour per triangle -----------------------------------

class Part {
  constructor() { this.pos = []; this.col = []; }
  tri(a, b, c, color) { this.pos.push(...a, ...b, ...c); this.col.push(color); }
  quad(a, b, c, d, color) { this.tri(a, b, c, color); this.tri(a, c, d, color); }
  box({ x0, x1, y0, y1, z0, z1, color }, top = true) {
    this.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], color);
    this.quad([x1, y1, z0], [x0, y1, z0], [x0, y1, z1], [x1, y1, z1], color);
    this.quad([x0, y1, z0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1], color);
    this.quad([x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1], color);
    if (top) this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], color);
  }
  done() { return { positions: new Float32Array(this.pos), colors: Uint32Array.from(this.col) }; }
}

/** Walls and roof of one building into `part` (outward winding). */
export function addBuilding(part, b) {
  const { x0, x1, y0, y1, eaves } = b, wall = b.wall ?? 0xd3d0ca, roof = b.roof ?? 0x8f8a84;
  part.box({ x0, x1, y0, y1, z0: 0, z1: eaves, color: wall }, false);
  const type = b.roofType ?? (b.ridge > eaves ? 'gable' : 'flat');
  if (type === 'flat') {
    part.quad([x0, y0, eaves], [x1, y0, eaves], [x1, y1, eaves], [x0, y1, eaves], roof);
    return;
  }
  const o = b.overhang || 0, rise = b.ridge - eaves;
  // Work in (u along the ridge, v across it); map back to x, y.
  const alongX = b.axis !== 'y';
  const [u0, u1, v0, v1] = alongX ? [x0, x1, y0, y1] : [y0, y1, x0, x1];
  const P = (u, v, z) => (alongX ? [u, v, z] : [v, u, z]);
  const flip = !alongX; // swapping x and y mirrors the winding
  const Q = (a, b2, c, d, color) => (flip ? part.quad(d, c, b2, a, color) : part.quad(a, b2, c, d, color));
  const T = (a, b2, c, color) => (flip ? part.tri(c, b2, a, color) : part.tri(a, b2, c, color));
  const vm = (v0 + v1) / 2, half = (v1 - v0) / 2, drop = (rise / half) * o, ze = eaves - drop;
  const [U0, U1, V0, V1] = [u0 - o, u1 + o, v0 - o, v1 + o];
  if (type === 'gable') {
    Q(P(U0, V0, ze), P(U1, V0, ze), P(U1, vm, b.ridge), P(U0, vm, b.ridge), roof);
    Q(P(U1, V1, ze), P(U0, V1, ze), P(U0, vm, b.ridge), P(U1, vm, b.ridge), roof);
    T(P(u0, v0, eaves), P(u0, vm, b.ridge), P(u0, v1, eaves), wall); // gable ends
    T(P(u1, v0, eaves), P(u1, v1, eaves), P(u1, vm, b.ridge), wall);
  } else { // hip: same pitch on all four sides
    const h = (V1 - V0) / 2;
    Q(P(U0, V0, ze), P(U1, V0, ze), P(U1 - h, vm, b.ridge), P(U0 + h, vm, b.ridge), roof);
    Q(P(U1, V1, ze), P(U0, V1, ze), P(U0 + h, vm, b.ridge), P(U1 - h, vm, b.ridge), roof);
    T(P(U0, V0, ze), P(U0 + h, vm, b.ridge), P(U0, V1, ze), roof);
    T(P(U1, V0, ze), P(U1, V1, ze), P(U1 - h, vm, b.ridge), roof);
  }
}

const windowCount = (len) => Math.max(1, Math.floor((len - 1.5) / 3));
/** x of a building's front door (the middle window slot of the front facade). */
function doorX(b) {
  const len = b.x1 - b.x0, count = windowCount(len), s = (len / count) * (Math.floor(count / 2) + 0.5);
  return b.front === 'S' ? b.x0 + s : b.x1 - s;
}

/**
 * Windows (and the front door) painted 4 cm in front of the walls: one row per storey. The frame is a ring of
 * four strips around the pane, never a rectangle behind it: two faces in one plane would fight for depth.
 */
function addFacadeDetails(part, b) {
  const storeys = b.eaves > 5 ? 2 : 1, out = 0.04;
  const facades = [
    { side: 'S', a: [b.x0, b.y0], dir: [1, 0], n: [0, -1], len: b.x1 - b.x0 },
    { side: 'N', a: [b.x1, b.y1], dir: [-1, 0], n: [0, 1], len: b.x1 - b.x0 },
    { side: 'W', a: [b.x0, b.y1], dir: [0, -1], n: [-1, 0], len: b.y1 - b.y0 },
    { side: 'E', a: [b.x1, b.y0], dir: [0, 1], n: [1, 0], len: b.y1 - b.y0 },
  ];
  for (const f of facades) {
    const count = windowCount(f.len);
    const at = (s, z) => [f.a[0] + f.dir[0] * s + f.n[0] * out, f.a[1] + f.dir[1] * s + f.n[1] * out, z];
    const rect = (s0, s1, z0, z1, color) => part.quad(at(s0, z0), at(s1, z0), at(s1, z1), at(s0, z1), color);
    const framed = (s0, s1, z0, z1, w, color, sill = true) => { // pane s0…s1 × z0…z1, frame w wide around it
      rect(s0, s1, z0, z1, color);
      rect(s0 - w, s0, sill ? z0 - w : z0, z1 + w, FRAME);
      rect(s1, s1 + w, sill ? z0 - w : z0, z1 + w, FRAME);
      rect(s0, s1, z1, z1 + w, FRAME);
      if (sill) rect(s0, s1, z0 - w, z0, FRAME);
    };
    for (let k = 0; k < storeys; k++) {
      for (let i = 0; i < count; i++) {
        const s = (f.len / count) * (i + 0.5);
        const door = k === 0 && f.side === b.front && i === Math.floor(count / 2);
        if (door) framed(s - 0.5, s + 0.5, 0, 2.15, 0.1, DOOR, false);
        else {
          const z0 = 0.3 + k * 2.8 + 0.9;
          framed(s - 0.6, s + 0.6, z0, z0 + 1.3, 0.1, GLASS);
        }
      }
    }
  }
}

function addTree(part, [x, y, height, radius]) {
  const n = 10, trunkH = height * 0.22, tr = Math.max(0.15, radius * 0.12);
  const ring = (r, z) => Array.from({ length: n }, (_, i) => { const a = (i / n) * Math.PI * 2; return [x + Math.cos(a) * r, y + Math.sin(a) * r, z]; });
  const t0 = ring(tr, 0), t1 = ring(tr, trunkH);
  for (let i = 0; i < n; i++) { const j = (i + 1) % n; part.quad(t0[i], t0[j], t1[j], t1[i], TRUNK); }
  // two stacked cones: a fuller lower crown and a narrower top
  const cone = (r, z0, z1) => {
    const base = ring(r, z0), tip = [x, y, z1];
    for (let i = 0; i < n; i++) { const j = (i + 1) % n; part.tri(base[i], base[j], tip, CONIFER); part.tri(base[j], base[i], [x, y, z0], CONIFER); }
  };
  cone(radius, trunkH, trunkH + (height - trunkH) * 0.7);
  cone(radius * 0.7, trunkH + (height - trunkH) * 0.45, height);
}

function addCar(part, [x, y, color, axis]) {
  const [w, l] = axis === 'x' ? [4.4, 1.8] : [1.8, 4.4];
  part.box({ x0: x, x1: x + w, y0: y, y1: y + l, z0: 0.25, z1: 0.95, color });
  const [ix, iy] = axis === 'x' ? [1.1, 0.12] : [0.12, 1.1];
  part.box({ x0: x + ix, x1: x + w - ix, y0: y + iy, y1: y + l - iy, z0: 0.95, z1: 1.45, color: GLASS });
}

/** Flat things on the ground: road, kerbs, pavements, paths, driveways. Only receive shadows. */
function addGround(part) {
  const flat = (x0, x1, y0, y1, z, color) => part.quad([x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z], color);
  flat(-70, 70, -18.5, -12.5, -0.015, ROAD);
  for (let x = -69; x < 70; x += 6) flat(x, x + 3, -15.58, -15.42, 0.0, MARKING); // dashed centre line
  for (const [y0, y1, kerb] of [[-12.5, -11, -12.5], [-20, -18.5, -18.5]]) { // raised pavements with a kerb face
    part.box({ x0: -70, x1: 70, y0, y1, z0: -0.03, z1: 0.12, color: PAVEMENT }, true);
    flat(-70, 70, kerb - 0.08, kerb + 0.08, 0.121, KERB);
  }
  flat(-1.2, 1.2, -11, -6.2, -0.01, PATH); // FZK-Haus: path from the front door
  flat(-26.6, -23.4, -11, -4, -0.01, PATH); // driveways
  flat(-27.4, -24.2, -27, -20, -0.01, PATH);
  flat(20, 23.5, -11, -5, -0.01, PATH);
  flat(26, 29.2, -11, -3, -0.01, PATH);
  flat(-3.2, 2.8, -25, -20, -0.01, PATH); // parking space across the road
  for (const b of HOUSES) { // short paths from the doors to the pavement
    const xm = doorX(b);
    if (b.front === 'S' && b.y0 > -12) flat(xm - 0.8, xm + 0.8, -11, b.y0, -0.01, PATH);
    if (b.front === 'N' && b.y1 < -20) flat(xm - 0.8, xm + 0.8, b.y1, -20, -0.01, PATH);
  }
}

/**
 * The scenario as parts for the scene: { name, positions, colors (one hex per triangle), blocks, edges }.
 * `blocks`: part of what stops the rays and casts shadows.
 */
export function surroundingsParts(id) {
  if (surroundings(id).id !== 'street') return [];
  const buildings = new Part(), green = new Part(), cars = new Part(), ground = new Part(), details = new Part();
  for (const b of HOUSES) { addBuilding(buildings, b); addFacadeDetails(details, b); }
  for (const g of GARAGES) buildings.box(g);
  for (const h of HEDGES) green.box(h);
  for (const t of TREES) addTree(green, t);
  for (const c of CARS) addCar(cars, c);
  addGround(ground);
  return [
    { name: 'buildings', ...buildings.done(), blocks: true, edges: true },
    { name: 'greenery', ...green.done(), blocks: true, edges: false },
    { name: 'cars', ...cars.done(), blocks: true, edges: false },
    { name: 'ground', ...ground.done(), blocks: false, edges: false },
    { name: 'details', ...details.done(), blocks: false, edges: false },
  ];
}

/** Everything of a scenario that blocks the rays, as one triangle array. */
export function surroundingsTriangles(id) {
  const parts = surroundingsParts(id).filter((p) => p.blocks);
  const out = new Float32Array(parts.reduce((a, p) => a + p.positions.length, 0));
  let k = 0;
  for (const p of parts) { out.set(p.positions, k); k += p.positions.length; }
  return out;
}

/** One building's triangles on their own (tests). */
export function buildingTriangles(b) {
  const part = new Part();
  addBuilding(part, b);
  return part.done().positions;
}
