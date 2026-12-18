// Surroundings (src/solar/context.js). Run: node --test test/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SURROUNDINGS, surroundings, buildingTriangles, surroundingsParts, surroundingsTriangles } from '../src/solar/context.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b} (±${tol})`);

function measure(t) {
  let area = 0, up = 0;
  for (let k = 0; k < t.length; k += 9) {
    const ux = t[k + 3] - t[k], uy = t[k + 4] - t[k + 1], uz = t[k + 5] - t[k + 2];
    const vx = t[k + 6] - t[k], vy = t[k + 7] - t[k + 1], vz = t[k + 8] - t[k + 2];
    const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    area += Math.hypot(...n) / 2;
    up += n[2] / 2; // projected area on the ground, signed by the winding
  }
  return { area, up };
}

test('flat-roofed box: walls and roof areas, roof faces up', () => {
  const t = buildingTriangles({ x0: 0, x1: 10, y0: 0, y1: 4, eaves: 3 });
  assert.equal(t.length, 5 * 2 * 9);
  const { area, up } = measure(t);
  near(area, 2 * (10 + 4) * 3 + 40, 1e-9, 'area');
  near(up, 40, 1e-9, 'roof projected upwards');
});

test('gable and hip roofs cover the footprint plus the overhang, outward winding, ridge height', () => {
  for (const roofType of ['gable', 'hip']) {
    for (const axis of ['x', 'y']) {
      const t = buildingTriangles({ x0: -6, x1: 6, y0: -5, y1: 5, eaves: 3.3, ridge: 6.5, roofType, axis, overhang: 0.5 });
      const { up } = measure(t);
      near(up, 13 * 11, 1e-4, `projected roof (${roofType}, ${axis})`);
      let zmax = 0;
      for (let k = 2; k < t.length; k += 3) zmax = Math.max(zmax, t[k]);
      near(zmax, 6.5, 1e-6, 'ridge');
    }
  }
});

test('the roof edge 0.5 m out is lower by the roof pitch', () => {
  const t = buildingTriangles({ x0: -6, x1: 6, y0: -5, y1: 5, eaves: 3.3, ridge: 6.5, roofType: 'gable', axis: 'x', overhang: 0.5 });
  let zmin = Infinity;
  for (let k = 2; k < t.length; k += 3) if (t[k] > 0) zmin = Math.min(zmin, t[k]);
  near(zmin, 3.3 - (3.2 / 5) * 0.5, 1e-6, 'roof edge height');
});

test('scenarios: open field and the street; fallback to open field', () => {
  assert.deepEqual(SURROUNDINGS.map((s) => s.id), ['open', 'street']);
  assert.equal(surroundings('block').id, 'open');
  assert.deepEqual(surroundingsParts('open'), []);
  assert.equal(surroundingsTriangles('open').length, 0);
});

test('street: blocking parts stay off the FZK-Haus plot and above the ground; one colour per triangle', () => {
  const parts = surroundingsParts('street');
  for (const p of parts) assert.equal(p.colors.length * 9, p.positions.length, p.name);
  const blocking = surroundingsTriangles('street');
  assert.equal(blocking.length, parts.filter((p) => p.blocks).reduce((a, p) => a + p.positions.length, 0));
  for (let k = 0; k < blocking.length; k += 9) {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let j = 0; j < 9; j += 3) {
      minX = Math.min(minX, blocking[k + j]); maxX = Math.max(maxX, blocking[k + j]);
      minY = Math.min(minY, blocking[k + j + 1]); maxY = Math.max(maxY, blocking[k + j + 1]);
      assert.ok(blocking[k + j + 2] >= 0, 'not below the ground');
    }
    assert.ok(maxX < -7 || minX > 7 || maxY < -6.2 || minY > 6.2, `triangle on the plot: ${[minX, maxX, minY, maxY]}`);
  }
  // decoration and ground do not block
  assert.ok(parts.some((p) => p.name === 'details' && !p.blocks));
  assert.ok(parts.some((p) => p.name === 'ground' && !p.blocks));
});
