// Wall grid of the sun-hours map: points on a room's inside walls, facing into the room.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildFloorGrid, buildWallGrid } from '../src/solar/sunhours.js';

/** A 4 m × 3 m room, 2.5 m high: floor and four inside walls, some wound the wrong way round. */
function boxRoom() {
  const objects = [{ type: 'Building', parent: -1 }, { type: 'BuildingRoom', parent: 0, name: 'Room 1' }, { type: 'Surface', parent: 1 }];
  const quad = (a, b, c, d) => [...a, ...b, ...c, ...a, ...c, ...d];
  const bucket = (category, quads) => {
    const positions = quads.flat();
    const n = positions.length / 9;
    return { category, positions, triObject: Array(n).fill(2), triPolygon: Array.from({ length: n }, (_, t) => (category === 'FloorSurface' ? 0 : 1 + Math.floor(t / 2))) };
  };
  const h = 2.5;
  const walls = [
    quad([0, 0, 0], [4, 0, 0], [4, 0, h], [0, 0, h]), // south, normal −y (outwards)
    quad([4, 0, 0], [4, 3, 0], [4, 3, h], [4, 0, h]), // east, +x (outwards)
    quad([0, 3, 0], [0, 3, h], [4, 3, h], [4, 3, 0]), // north, −y (inwards)
    quad([0, 0, 0], [0, 0, h], [0, 3, h], [0, 3, 0]), // west, +x (inwards)
  ];
  return {
    objects,
    bbox: { min: [0, 0, 0], max: [4, 3, h] },
    buckets: [bucket('FloorSurface', [quad([0, 0, 0], [4, 0, 0], [4, 3, 0], [0, 3, 0])]), bucket('InteriorWallSurface', walls)],
  };
}

test('wall points cover the walls and face into the room', () => {
  const model = boxRoom(), origin = [0, 0, 0];
  const floor = buildFloorGrid(model, origin);
  const walls = buildWallGrid(model, origin, floor);
  const n = walls.points.length / 3;
  assert.equal(n, (2 * 16 + 2 * 12) * 10); // 25 cm cells: 16 along 4 m, 12 along 3 m, 10 up 2.5 m
  assert.equal(walls.rooms[0].count, n);
  for (let i = 0; i < n; i++) {
    const x = walls.points[3 * i], y = walls.points[3 * i + 1];
    const nx = walls.normals[3 * i], ny = walls.normals[3 * i + 1];
    // A step along the normal goes towards the room's middle (2, 1.5).
    assert.ok(Math.hypot(x + nx - 2, y + ny - 1.5) < Math.hypot(x - 2, y - 1.5), `point ${i} faces out`);
    assert.ok(x >= 0 && x <= 4 && y >= 0 && y <= 3, 'off the wall, into the room');
  }
});
