// node --test   (no dependencies)
import test from 'node:test';
import assert from 'node:assert/strict';
import { basemapLocator, mercator, planBasemap } from '../src/basemap.js';
import { geoFrame } from '../src/geographic.js';

const model = (srsName, x, y, size = 10) =>
  ({ srsName, bbox: { min: [x, y, 0], max: [x + size, y + size, 10] }, geo: null });
const FZK = model('urn:adv:crs:ETRS89_UTM32*DE_DHHN92_NH', 457841.5, 5439082.5);

test('mercator corners', () => {
  assert.deepEqual(mercator({ lat: 0, lon: 0 }), [0.5, 0.5]);
  assert.ok(Math.abs(mercator({ lat: 85.0511287798, lon: -180 })[1]) < 1e-9);
});

test('position is good to a metre (pyproj: 49.103144, 8.422417)', () => {
  const { lat, lon } = basemapLocator([FZK]).toLatLon(457841.5, 5439082.5);
  assert.ok(Math.abs(lat - 49.103144) < 1e-5, `lat ${lat}`);
  assert.ok(Math.abs(lon - 8.422417) < 1e-5, `lon ${lon}`);
});

test('refuses what it cannot place accurately', () => {
  const reason = (...models) => basemapLocator(models).reason;
  assert.ok(reason());
  assert.ok(reason(model(null, 0, 0)));
  assert.ok(reason(model('EPSG:31468', 4490655, 5322005))); // datum shift
  assert.ok(reason(model('EPSG:3068', 0, 0)));
  assert.ok(reason(model('EPSG:25832', 0, 0))); // local coordinates
  assert.ok(reason(model('EPSG:2154', 0, 0)));
  assert.ok(reason(FZK, model('EPSG:3946', 1842810, 5175815)));
  assert.equal(reason(FZK, model('EPSG:25832', 458000, 5439000)), undefined); // same CRS, spelled differently
});

test('geographic files go through their local frame', () => {
  const frame = geoFrame(35.68, 139.76);
  const ll = basemapLocator([{ srsName: 'EPSG:6697', bbox: null, geo: { frame, latFirst: true } }]).toLatLon(0, 0);
  assert.deepEqual(ll, { lat: 35.68, lon: 139.76 });
});

test('plan covers the area within the tile budget', () => {
  const { toLatLon } = basemapLocator([FZK]);
  for (const size of [10, 1000, 20000]) {
    const p = planBasemap(toLatLon, { x: 457847, y: 5439088, width: size, depth: size / 2 });
    assert.ok(p.cols * p.rows <= 64, `${size}: ${p.cols}×${p.rows}`);
    assert.ok(p.half * 2 > size);
    assert.ok(p.uvs.every((v) => v >= 0 && v <= 1), `${size}: uv range`);
    // North is up: v grows with y, u with x.
    const last = p.uvs.length;
    assert.ok(p.uvs[last - 1] > p.uvs[1] && p.uvs[last - 2] > p.uvs[0]);
  }
  assert.equal(planBasemap(toLatLon, { x: 457847, y: 5439088, width: 10, depth: 10 }).z, 19);
});
