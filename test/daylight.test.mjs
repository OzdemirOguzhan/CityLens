// Daylight under an overcast sky (src/solar/daylight.js). Run: node --test test/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { vscFromMask, scFromMask, areaBelow, irc, dfClass, dfStats, skyLuminance, E_H, REFLECTANCE } from '../src/solar/daylight.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b} (±${tol})`);
const open = new Uint8Array(90 * 360).fill(1);

test('CIE overcast sky: zenith 3× the horizon, E_h = 7π/9', () => {
  assert.equal(skyLuminance(1) / skyLuminance(0), 3);
  near(E_H, (7 * Math.PI) / 9, 1e-12, 'E_h');
});

test('an unobstructed horizontal point sees 100 % of the sky', () => {
  near(scFromMask(open), 1, 0.001, 'horizontal');
});

test('VSC of an unobstructed vertical window is 39.6 %', () => {
  // ∫ cos az over the front half · ∫ (1 + 2 sin α)/3 cos² α dα / (7π/9) = (π/6 + 4/9) / (7π/9)
  const exact = ((Math.PI / 6 + 4 / 9) / ((7 * Math.PI) / 9)) * 100;
  near(exact, 39.6, 0.05, 'closed form');
  near(vscFromMask(open, [0, -1, 0]), exact, 0.05, 'south');
  near(vscFromMask(open, [1, 0, 0]), exact, 0.05, 'east');
  const low = new Uint8Array(90 * 360); // only the sky below 30°
  for (let a = 0; a < 30; a++) low.fill(1, a * 360, (a + 1) * 360);
  assert.ok(vscFromMask(low, [0, -1, 0]) < exact / 2);
});

test('area of a triangle below a height', () => {
  const t = [0, 0, 0, 2, 0, 0, 0, 0, 2]; // right triangle in the xz plane, area 2
  near(areaBelow(t, 0, 3), 2, 1e-12, 'all below');
  near(areaBelow(t, 0, -1), 0, 1e-12, 'all above');
  near(areaBelow(t, 0, 1), 2 - 0.5, 1e-12, 'cut at half height'); // top part is a triangle of area 0.5
});

test('split-flux IRC follows τ W (C Rfw + 5 Rcw) / (A (1 − R))', () => {
  const s = { windowArea: 2, below: { floor: 10, wall: 10, opening: 0 }, above: { ceiling: 10, wall: 10, opening: 0 } };
  const R = REFLECTANCE;
  const rfw = (10 * R.floor + 10 * R.wall) / 20, rcw = (10 * R.ceiling + 10 * R.wall) / 20;
  const A = 42, rMean = (rfw * 20 + rcw * 20 + 2 * R.glass) / A;
  near(irc(s, 1.4, 0.8), (0.8 * 1.4 * (39 * rfw + 5 * rcw)) / (A * (1 - rMean)), 1e-12, 'formula');
  assert.equal(irc(s, 0), 0);
});

test('classes and statistics', () => {
  assert.deepEqual([0, 0.49, 0.5, 1.99, 2, 4.9, 5, 20].map(dfClass), [0, 0, 1, 2, 3, 4, 5, 5]);
  const st = dfStats([1, 2, 3, 4]);
  assert.equal(st.mean, 2.5); assert.equal(st.median, 2.5); assert.equal(st.min, 1); assert.equal(st.share2, 0.75);
  assert.equal(dfStats([]), null);
});
