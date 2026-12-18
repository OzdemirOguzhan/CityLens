// Light shafts for the sunlight page: a faint beam from every window that
// faces the sun, running into the house along the sun's rays. Its cross-section is the part of the opening the sun
// can shine straight through (the outer and inner reveals cut off the rest when the sun is low or to one side);
// each corner is followed along the sun's rays until it meets a floor, wall or piece of furniture, and fades out
// where the eaves or the neighbours keep the sun off it. Windows are taken as rectangles. For looks only.
import * as THREE from 'three';

const LENGTH = 12; // metres: the longest beam, for a ray that meets nothing
// The beam's sides would lie exactly where a ray grazes a reveal: they are drawn this far inside instead.
const INSET = 0.04;
// Brightness at the far end, where the beam meets the floor: low, so that seen from above the beam does not look
// like a sun patch on the floor.
const END = 0.08;

/**
 * The outline of each window's glass, in scene coordinates: per window a Float32Array of edges
 * [ax, ay, az, bx, by, bz, …]. Edges used by one triangle only are the outline; a triangle the file has twice
 * (xlinked geometry) is counted once.
 */
export function windowOutlines(model, origin, windows) {
  const byPolygon = new Map();
  for (const b of model.buckets) {
    if (b.category !== 'WindowSurface') continue;
    for (let t = 0; t < b.triPolygon.length; t++) {
      const p = b.triPolygon[t];
      if (!byPolygon.has(p)) byPolygon.set(p, []);
      const list = byPolygon.get(p);
      for (let k = 0; k < 9; k++) list.push(b.positions[9 * t + k] - origin[k % 3]);
    }
  }
  return windows.map((w) => {
    const pos = byPolygon.get(w.polygon) || [];
    const vkey = (i) => `${pos[i].toFixed(3)},${pos[i + 1].toFixed(3)},${pos[i + 2].toFixed(3)}`;
    const seen = new Set(), count = new Map(), first = new Map();
    for (let t = 0; t < pos.length; t += 9) {
      const tk = [vkey(t), vkey(t + 3), vkey(t + 6)].sort().join('|');
      if (seen.has(tk)) continue;
      seen.add(tk);
      for (const [a, b] of [[t, t + 3], [t + 3, t + 6], [t + 6, t]]) {
        const ka = vkey(a), kb = vkey(b), k = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
        count.set(k, (count.get(k) || 0) + 1);
        if (!first.has(k)) first.set(k, [a, b]);
      }
    }
    const out = [];
    for (const [k, c] of count) {
      if (c !== 1) continue;
      const [a, b] = first.get(k);
      out.push(pos[a], pos[a + 1], pos[a + 2], pos[b], pos[b + 1], pos[b + 2]);
    }
    return new Float32Array(out);
  });
}

export class LightShafts {
  constructor(clipPlane) {
    const m = new THREE.MeshBasicMaterial({
      color: 0xffe2b0, transparent: true, opacity: 0.13, blending: THREE.AdditiveBlending,
      depthWrite: false, side: THREE.DoubleSide, clippingPlanes: [clipPlane],
    });
    m.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float aAlpha;\nvarying float vAlpha;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvAlpha = aAlpha;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying float vAlpha;')
        .replace('#include <opaque_fragment>', 'diffuseColor.a *= vAlpha;\n#include <opaque_fragment>');
    };
    this.material = m;
    this.geometry = new THREE.BufferGeometry();
    this.mesh = new THREE.Mesh(this.geometry, m);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5;
    this.mesh.visible = false;
    this.windows = [];
  }

  /**
   * The windows (rooms.findWindows()) with their glass outlines (windowOutlines()): kept as a rectangle in the wall,
   * centre c, outward normal n, along-wall axis u, extent [u0, u1] × [z0, z1] around c, reveal depths.
   */
  setWindows(windows, outlines) {
    this.windows = [];
    windows.forEach((w, k) => {
      const o = outlines[k], n = w.normal, c = w.centre, u = [-n[1], n[0], 0];
      if (!o || !o.length) return;
      let u0 = Infinity, u1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      for (let i = 0; i < o.length; i += 3) {
        const du = (o[i] - c[0]) * u[0] + (o[i + 1] - c[1]) * u[1], dz = o[i + 2] - c[2];
        u0 = Math.min(u0, du); u1 = Math.max(u1, du); z0 = Math.min(z0, dz); z1 = Math.max(z1, dz);
      }
      this.windows.push({ c, n, u, u0, u1, z0, z1, inner: w.inner, outer: w.outer });
    });
    const verts = this.windows.length * 24; // 4 sides × 2 triangles × 3
    this.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(verts * 3), 3));
    this.geometry.setAttribute('aAlpha', new THREE.BufferAttribute(new Float32Array(verts), 1));
  }

  /**
   * Rebuilds the beams for a sun direction (unit vector towards the sun); show = false hides them.
   * reach(point, dir) → distance to the first surface along dir (Infinity for none); sunlit(points) → whether each
   * point sees the sun.
   */
  update(vector, show, reach, sunlit) {
    if (!show || !this.windows.length) { this.mesh.visible = false; return; }
    const s = vector;
    const pos = this.geometry.getAttribute('position'), alpha = this.geometry.getAttribute('aAlpha');
    let v = 0;
    const put = (p, a) => {
      pos.array[3 * v] = p[0]; pos.array[3 * v + 1] = p[1]; pos.array[3 * v + 2] = p[2];
      alpha.array[v] = a;
      v++;
    };
    for (const w of this.windows) {
      const ns = w.n[0] * s[0] + w.n[1] * s[1];
      if (ns < 0.02) continue; // the sun is behind this window's wall
      const ti = -w.inner / ns, to = w.outer / ns; // ray length from the glass to the inner / outer wall face
      const us = w.u[0] * s[0] + w.u[1] * s[1], zs = s[2];
      // Glass-plane points whose ray clears both reveals: inside the opening at the glass, the outer and inner face.
      const span = (lo, hi, along) => [
        Math.max(lo, lo - to * along, lo + ti * along) + INSET,
        Math.min(hi, hi - to * along, hi + ti * along) - INSET,
      ];
      const [a0, a1] = span(w.u0, w.u1, us), [b0, b1] = span(w.z0, w.z1, zs);
      if (a1 <= a0 || b1 <= b0) continue;
      // Corners on the inner wall face, where the beam enters the room.
      const corner = (du, dz) => [0, 1, 2].map((k) => w.c[k] + w.u[k] * du + (k === 2 ? dz : 0) - s[k] * ti);
      const cs = [corner(a0, b0), corner(a1, b0), corner(a1, b1), corner(a0, b1)];
      const lit = sunlit(cs);
      if (!lit.some(Boolean)) continue;
      const ends = cs.map((p) => {
        const d = Math.min(LENGTH, reach(p, [-s[0], -s[1], -s[2]]));
        return [p[0] - s[0] * d, p[1] - s[1] * d, p[2] - s[2] * d];
      });
      for (let k = 0; k < 4; k++) {
        const m = (k + 1) % 4, la = lit[k] ? 1 : 0, lb = lit[m] ? 1 : 0;
        put(cs[k], la); put(cs[m], lb); put(ends[m], lb * END);
        put(cs[k], la); put(ends[m], lb * END); put(ends[k], la * END);
      }
    }
    this.geometry.setDrawRange(0, v);
    pos.needsUpdate = alpha.needsUpdate = true;
    this.mesh.visible = v > 0;
  }
}
