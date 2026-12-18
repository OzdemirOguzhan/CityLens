// Clear-sky irradiance (src/solar/irradiance.js). Run: node --test test/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ASHRAE, ashraeConstants, clearSky, angleModifier, DIFFUSE_MODIFIER, skyViewFactor, windowIrradiance,
} from '../src/solar/irradiance.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b} (±${tol})`);

test('constants are the table values on the 21st and interpolate between', () => {
  assert.deepEqual(ashraeConstants(2026, 3, 21), ASHRAE[2]);
  assert.deepEqual(ashraeConstants(2026, 12, 21), ASHRAE[11]);
  const mid = ashraeConstants(2026, 1, 5); // between 21 Dec and 21 Jan
  for (let k = 0; k < 3; k++) assert.ok(mid[k] >= Math.min(ASHRAE[11][k], ASHRAE[0][k]) - 1e-9 && mid[k] <= Math.max(ASHRAE[11][k], ASHRAE[0][k]) + 1e-9);
});

test('direct normal irradiance follows A / exp(B / sin β)', () => {
  const [A, B, C] = ASHRAE[5];
  const { dn, dh } = clearSky(90, ASHRAE[5]);
  near(dn, A / Math.exp(B), 1e-9, 'zenith');
  near(dh, C * dn, 1e-9, 'diffuse');
  near(clearSky(30, ASHRAE[5]).dn, A / Math.exp(2 * B), 1e-9, '30°');
  assert.equal(clearSky(-1, ASHRAE[5]).dn, 0);
  // order of magnitude: about 900 W/m² at 60° in June
  const d60 = clearSky(60, ASHRAE[5]).dn;
  assert.ok(d60 > 850 && d60 < 950, String(d60));
});

test('angle modifier: 1 at normal incidence, falls off, never negative', () => {
  assert.equal(angleModifier(1), 1);
  near(angleModifier(Math.cos(Math.PI / 3)), 0.9, 1e-12, '60°');
  assert.equal(angleModifier(0), 0);
  assert.equal(angleModifier(0.01), 0);
  assert.ok(DIFFUSE_MODIFIER > 0.75 && DIFFUSE_MODIFIER < 0.95, String(DIFFUSE_MODIFIER));
});

test('sky view factor of an unobstructed vertical window is 0.5', () => {
  const open = new Uint8Array(90 * 360).fill(1);
  near(skyViewFactor(open, [0, -1, 0]), 0.5, 0.002, 'south');
  near(skyViewFactor(open, [1, 0, 0]), 0.5, 0.002, 'east');
  const half = new Uint8Array(90 * 360); // only the upper half of the sky (altitude ≥ 45°)
  for (let a = 45; a < 90; a++) half.fill(1, a * 360, (a + 1) * 360);
  // ∫ over altitude 45–90 of cos²(alt) d(alt) · ∫ max(0, cos az) d(az) / π = ((π/4 − 1/2)/2) · 2 / π
  near(skyViewFactor(half, [0, -1, 0]), (Math.PI / 4 - 0.5) / Math.PI, 0.002, 'upper half');
});

test('window irradiance: direct only from in front, diffuse always', () => {
  const sunSouth = { altitude: 30, vector: [0, -Math.cos(Math.PI / 6), 0.5] };
  const south = windowIrradiance(sunSouth, ASHRAE[2], [0, -1, 0], 1, 0.5);
  const north = windowIrradiance(sunSouth, ASHRAE[2], [0, 1, 0], 1, 0.5);
  const { dn, dh } = clearSky(30, ASHRAE[2]);
  near(south.direct, dn * Math.cos(Math.PI / 6), 1e-9, 'direct on south');
  assert.equal(north.direct, 0);
  near(north.sky, dh * 0.5, 1e-9, 'sky on north');
  near(south.ground, (dn * 0.5 + dh) * 0.2 * 0.5, 1e-9, 'ground');
  const shaded = windowIrradiance(sunSouth, ASHRAE[2], [0, -1, 0], 0.25, 0.5);
  near(shaded.direct, south.direct * 0.25, 1e-9, 'quarter lit');
});
