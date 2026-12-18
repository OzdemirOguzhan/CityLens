import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { SKY_STOPS, skyPalette } from '../src/solar/sky.js';

const lum = (c) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;

test('sky palette hits its stops exactly and clamps outside them', () => {
  for (const s of SKY_STOPS) {
    const p = skyPalette(s.alt);
    assert.equal(p.zenith.getHex(), new THREE.Color(s.zenith).getHex());
    assert.equal(p.horizon.getHex(), new THREE.Color(s.horizon).getHex());
    assert.ok(Math.abs(p.strength - s.strength) < 1e-9);
  }
  assert.equal(skyPalette(-60).zenith.getHex(), skyPalette(-18).zenith.getHex());
  assert.equal(skyPalette(80).zenith.getHex(), skyPalette(45).zenith.getHex());
});

test('the sky brightens from night through twilight to day', () => {
  let last = -1;
  for (let alt = -18; alt <= 15; alt += 1) {
    const l = lum(skyPalette(alt).horizon);
    assert.ok(l >= last - 1e-6, `horizon got darker at ${alt}°`);
    last = l;
  }
  assert.ok(lum(skyPalette(30).zenith) > 10 * lum(skyPalette(-15).zenith));
});

test('illustrative hills: low, highest in the east-south-east, far ones above the plain', async () => {
  const { horizonProfile } = await import('../src/solar/sky.js');
  let top = { near: 0, az: 0 };
  for (let az = 0; az < 360; az += 0.5) {
    const { near, far } = horizonProfile(az);
    assert.ok(near > 0 && near < 2.5 && far > 0 && far < 2.5, `hills out of range at ${az}°`);
    if (near > top.near) top = { near, az };
  }
  assert.ok(top.az > 70 && top.az < 170, `highest hill at ${top.az}°`);
  assert.ok(horizonProfile(285).far > horizonProfile(200).far + 0.5); // Palatinate to the west
  // continuous across north
  assert.ok(Math.abs(horizonProfile(359.99).near - horizonProfile(0).near) < 1e-3);
});
