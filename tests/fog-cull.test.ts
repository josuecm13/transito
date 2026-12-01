import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FOG_CULL, fullyFogged, splitForFogCull } from '../src/sim/fog-cull.ts';

const box = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) => ({ min: { x: x0, y: y0, z: z0 }, max: { x: x1, y: y1, z: z1 } });
const cam = { x: 0, y: 25, z: 0 };
const north = { x: 0, y: 0, z: -1 }; // looking along -Z

test('a box wholly beyond fogFar is fully fogged; one that reaches inside it is not', () => {
  assert.equal(fullyFogged(box(-50, 50, 0, 30, -1500, -1000), cam, north, 900), true);
  assert.equal(fullyFogged(box(-50, 50, 0, 30, -1500, -899), cam, north, 900), false, 'nearest corner at depth 899');
  assert.equal(fullyFogged(box(-50, 50, 0, 30, -1500, -900), cam, north, 900), true, 'depth exactly fogFar is opaque');
});

test('fog is by view depth, not distance: a box far to the side but shallow is not fogged', () => {
  // Euclidean distance ~1002 m > 900, but its depth is only 100 m.
  assert.equal(fullyFogged(box(995, 1005, 0, 30, -110, -100), cam, north, 900), false);
});

test('a box behind or around the camera is not fogged', () => {
  assert.equal(fullyFogged(box(-50, 50, 0, 30, 100, 200), cam, north, 900), false);
  assert.equal(fullyFogged(box(-50, 50, 0, 30, -50, 50), cam, north, 900), false);
});

test('a tilted view uses the right nearest corner (looking down at 45 degrees)', () => {
  const s = Math.SQRT1_2;
  const down = { x: 0, y: -s, z: -s };
  // Corner (0,0,-1000): depth = (0-25)*-s + -1000*-s = 25s + 1000s.
  const b = box(-10, 10, 0, 0, -1000, -1000);
  assert.equal(fullyFogged(b, cam, down, 1025 * s), true);
  assert.equal(fullyFogged(b, cam, down, 1025 * s + 0.01), false);
});

test('skyscrapers are never put in a chunk; every other building lands in exactly one', () => {
  const bs = [
    { id: 1, height: 12, x: 10, z: -10 },
    { id: 2, height: 12, x: 20, z: -30 },
    { id: 3, height: 90, x: 15, z: -15 }, // tower in the same cell
    { id: 4, height: 39.9, x: 900, z: -10 }, // just under the tower height
    { id: 5, height: FOG_CULL.towerMinHeight, x: 905, z: -10 },
  ];
  const { towers, chunks } = splitForFogCull(bs, FOG_CULL.cell, FOG_CULL.towerMinHeight, (b) => ({ x: b.x, z: b.z }));
  assert.deepEqual(towers.map((b) => b.id).sort(), [3, 5]);
  assert.deepEqual(chunks.map((c) => c.map((b) => b.id)), [[1, 2], [4]].map((c) => c).sort(), 'cells (0,-1) and (2,-1)');
  assert.equal(chunks.flat().length + towers.length, bs.length);
});
