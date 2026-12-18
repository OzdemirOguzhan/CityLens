// Sun-hours worker: for every floor grid point, how long during one day
// it sees the sun. One ray per point and sun sample, tested against a BVH of the blocking geometry.
//
// Messages in:
//   { type: 'geometry', positions: Float32Array }            blocking triangles (non-indexed, scene coordinates)
//   { type: 'run', id, channel, points: Float32Array, samples: [{ minute, vector, weight?, group? }], step, mask, groups? }
//   { type: 'daylight', id, channel, points: Float32Array, patches: Float32Array }   see daylight()
//   { type: 'cancel', channel }
// Messages out:
//   { type: 'progress', id, done, total }
//   { type: 'result', id, minutes: Float32Array, first: Float32Array, last: Float32Array, mask?: Uint8Array,
//     groups?: Float32Array, ms }
// first/last: clock minute of the first and last sunlit sample per point (NaN when never sunlit). With `mask`,
// mask[i * samples + s] = 1 when point i is sunlit at sample s. A sample counts `weight` minutes when it has one
// (the year map: one sample stands for the same minute on several days), else `step`. With `groups` (a
// count G), groups[i * G + g] sums the minutes of the samples whose `group` is g (the year map's ten-day periods).
import { BufferGeometry, BufferAttribute, Ray, Vector3, DoubleSide } from 'three';
import { MeshBVH, SAH } from 'three-mesh-bvh';

let bvh = null;
const latest = new Map(); // channel → id of its newest run: an older run of that channel stops at its next check

self.onmessage = (e) => {
  const msg = e.data;
  if (msg.type === 'geometry') {
    const geom = new BufferGeometry();
    geom.setAttribute('position', new BufferAttribute(msg.positions, 3));
    bvh = new MeshBVH(geom, { strategy: SAH }); // slower to build, faster rays: worth it for ~500k rays
  } else if (msg.type === 'run') {
    latest.set(msg.channel, msg.id);
    run(msg);
  } else if (msg.type === 'daylight') {
    latest.set(msg.channel, msg.id);
    daylight(msg);
  } else if (msg.type === 'cancel') {
    latest.set(msg.channel, -1);
  }
};

async function run({ id, channel, points, samples, step, mask: wantMask, groups: G = 0 }) {
  const t0 = performance.now();
  const n = points.length / 3;
  const minutes = new Float32Array(n);
  const first = new Float32Array(n).fill(NaN);
  const last = new Float32Array(n).fill(NaN);
  const S = samples.length;
  const mask = wantMask ? new Uint8Array(n * S) : null;
  const groups = G ? new Float32Array(n * G) : null;
  const ray = new Ray();
  const dirs = samples.map((s) => new Vector3(...s.vector).normalize());
  let lastReport = t0;
  for (let si = 0; si < samples.length; si++) {
    const dir = dirs[si], minute = samples[si].minute, w = samples[si].weight ?? step, g = samples[si].group ?? 0;
    ray.direction.copy(dir);
    for (let i = 0; i < n; i++) {
      ray.origin.set(points[3 * i], points[3 * i + 1], points[3 * i + 2]).addScaledVector(dir, 1e-3);
      if (bvh.raycastFirst(ray, DoubleSide)) continue;
      minutes[i] += w;
      if (mask) mask[i * S + si] = 1;
      if (groups) groups[i * G + g] += w;
      if (Number.isNaN(first[i])) first[i] = minute;
      last[i] = minute;
    }
    const now = performance.now();
    if (now - lastReport > 60) {
      lastReport = now;
      self.postMessage({ type: 'progress', id, done: si + 1, total: samples.length });
      await new Promise((r) => setTimeout(r)); // let a newer 'run' or a 'cancel' in
      if (latest.get(channel) !== id) return;
    }
  }
  if (latest.get(channel) !== id) return;
  const buffers = [minutes.buffer, first.buffer, last.buffer];
  if (mask) buffers.push(mask.buffer);
  if (groups) buffers.push(groups.buffer);
  self.postMessage({ type: 'result', id, minutes, first, last, mask, groups, ms: performance.now() - t0 }, buffers);
}

/**
 * Overcast-sky component per point (share of the unobstructed horizontal illuminance, before glazing): a ray from
 * the point to every glass patch (x, y, z, nx, ny, nz, area; outside the glass, normal outwards). A ray that hits
 * nothing sees the sky through that patch; it adds L(α) · sin α · area · cos(patch angle) / distance².
 * Result: { type: 'result', id, sc: Float32Array, rays, ms }.
 */
async function daylight({ id, channel, points, patches }) {
  const t0 = performance.now();
  const n = points.length / 3, P = patches.length / 7;
  const sc = new Float32Array(n);
  const ray = new Ray();
  const EH = (7 * Math.PI) / 9;
  let lastReport = t0, rays = 0;
  for (let i = 0; i < n; i++) {
    const px = points[3 * i], py = points[3 * i + 1], pz = points[3 * i + 2];
    let sum = 0;
    for (let j = 0; j < P; j++) {
      const k = 7 * j;
      let dx = patches[k] - px, dy = patches[k + 1] - py, dz = patches[k + 2] - pz;
      const d2 = dx * dx + dy * dy + dz * dz, d = Math.sqrt(d2);
      dx /= d; dy /= d; dz /= d;
      if (dz <= 0) continue; // below the horizon: ground, not sky
      const cn = dx * patches[k + 3] + dy * patches[k + 4] + dz * patches[k + 5];
      if (cn <= 0) continue; // the patch faces away (window on the far side of a wall)
      ray.origin.set(px, py, pz);
      ray.direction.set(dx, dy, dz);
      rays++;
      if (bvh.raycastFirst(ray, DoubleSide)) continue;
      sum += ((1 + 2 * dz) / 3) * dz * patches[k + 6] * cn / d2;
    }
    sc[i] = sum / EH;
    const now = performance.now();
    if (now - lastReport > 60) {
      lastReport = now;
      self.postMessage({ type: 'progress', id, done: i + 1, total: n });
      await new Promise((r) => setTimeout(r));
      if (latest.get(channel) !== id) return;
    }
  }
  if (latest.get(channel) !== id) return;
  self.postMessage({ type: 'result', id, sc, rays, ms: performance.now() - t0 }, [sc.buffer]);
}
