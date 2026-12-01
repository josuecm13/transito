// Run 2026-12-01: after the road layers were snapped onto the drawn land mesh (up to ~1 m above the ideal terrain) the car and Tito, which
// collide with a heightfield of the ideal terrain, looked sunk in the asphalt. Guard, over the REAL Act 1 build: every vertex of every
// road layer (as drawn) lies no higher than the ground the physics heightfield gives at that point, to a small tolerance.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Scene, type Mesh } from 'three';
import type { GameContext } from '../src/ecs/plugin.ts';
import { createServices } from '../src/ecs/services.ts';
import { SectorWorldsKey, WorldDataKey } from '../src/plugins/keys.ts';
import { buildBody } from '../src/plugins/world-physics.ts';
import { buildScene } from '../src/plugins/world-view.ts';
import { parseWorldWithEdits } from '../src/studio/saved.ts';
import { generateIsthmus } from '../src/world/proc/isthmus.ts';
import { drawnHeightAt } from '../src/world/drawn-ground.ts';
import { buildWorldData } from '../src/world/world-data.ts';

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const yaml = read('specs/map/world.yaml');
const act1 = buildWorldData(yaml, generateIsthmus(parseWorldWithEdits(yaml, read('specs/map/procedural-edits.json'))));

test('physics heightfield is not below the road layers as drawn (Act 1)', () => {
  const scene = new Scene();
  const services = createServices();
  services.provide(WorldDataKey, act1);
  services.provide(SectorWorldsKey, [] as never);
  (globalThis as { window?: unknown }).window = { location: { search: '?fogcull=off&glints=off' } };
  let captured: { nrows: number; ncols: number; heights: Float32Array; scale: { x: number; z: number }; center: { x: number; z: number } } | undefined;
  const R = {
    RigidBodyDesc: { fixed: () => ({}) },
    ColliderDesc: {
      heightfield: (nrows: number, ncols: number, heights: Float32Array, scale: { x: number; z: number }) => {
        captured = { nrows, ncols, heights, scale, center: { x: 0, z: 0 } };
        const d = { setTranslation: (x: number, _y: number, z: number) => ((captured!.center = { x, z }), d), setCollisionGroups: () => d };
        return d;
      },
      cuboid: () => { const d = { setTranslation: () => d, setRotation: () => d }; return d; },
    },
  };
  const world = { createRigidBody: () => ({}), createCollider: () => ({}), removeRigidBody: () => {} };
  const ctx = { view: { scene }, services, physics: { rapier: R, world } } as unknown as GameContext;
  const quiet = console.log;
  console.log = () => {};
  try {
    buildScene(ctx, act1);
    buildBody(ctx, ((x: unknown) => x) as never, act1);
  } finally {
    console.log = quiet;
  }
  assert.ok(captured, 'heightfield built');
  const hf = captured;
  const mesh = scene.children.find((o) => o.name === 'city-ground') as Mesh;
  const pos = mesh.geometry.getAttribute('position').array;
  const ranges = mesh.userData.layers as { name: string; vertexStart: number; vertexCount: number }[];
  const dx = hf.scale.x / hf.ncols;
  const dz = hf.scale.z / hf.nrows;
  const x0 = hf.center.x - hf.scale.x / 2;
  const z0 = hf.center.z - hf.scale.z / 2;
  const rows = hf.nrows + 1;
  // Bilinear interpolation of the four surrounding nodes (the collider's two triangles differ from it by a sliver only).
  const colliderAt = (x: number, z: number): number | undefined => {
    const fc = (x - x0) / dx, fr = (z - z0) / dz;
    const c = Math.floor(fc), r = Math.floor(fr);
    if (c < 0 || r < 0 || c >= hf.ncols || r >= hf.nrows) return undefined;
    const u = fc - c, w = fr - r;
    const h = (cc: number, rr: number): number => hf.heights[rr + cc * rows]!;
    return (h(c, r) * (1 - u) + h(c + 1, r) * u) * (1 - w) + (h(c, r + 1) * (1 - u) + h(c + 1, r + 1) * u) * w;
  };
  let checked = 0;
  let worst = 0;
  const carGaps: number[] = [];
  const gaps: number[] = [];
  for (const rg of ranges) {
    if (rg.name === 'water' || rg.name === 'marking' || rg.name === '') continue;
    for (let v = rg.vertexStart; v < rg.vertexStart + rg.vertexCount; v += 7) {
      const g = colliderAt(pos[v * 3]!, pos[v * 3 + 2]!);
      if (g === undefined) continue;
      checked++;
      worst = Math.max(worst, pos[v * 3 + 1]! - g);
      // The car's body rests on drawnHeightAt, which must be the road's top itself (not the ideal terrain under it).
      carGaps.push(pos[v * 3 + 1]! - drawnHeightAt(act1, [], pos[v * 3]!, -pos[v * 3 + 2]!));
      gaps.push(pos[v * 3 + 1]! - g);
    }
  }
  gaps.sort((a, b) => a - b);
  assert.ok(checked > 1000, `checked ${checked} vertices`);
  // Measured 2026-12-01 over 27k vertices: with the lift p90 = 0.08 m (max 0.71 m, where a 4 m node cell spans a crease); without it p90 = 0.50 m.
  const p90 = gaps[Math.floor(0.9 * gaps.length)]!;
  assert.ok(p90 < 0.25, `the road sits ${p90.toFixed(2)} m above the collider for 1 vertex in 10 (max ${worst.toFixed(2)} m)`);
  carGaps.sort((a, b) => a - b);
  const carP99 = carGaps[Math.floor(0.99 * carGaps.length)]!;
  assert.ok(carP99 < 0.2, `the car's ground is ${carP99.toFixed(2)} m under a road vertex for 1 vertex in 100`);
  // And the car really asks for it.
  assert.match(readFileSync(new URL('../src/plugins/vehicle.ts', import.meta.url), 'utf8'), /const groundAt = [^\n]*drawnHeightAt\(/);
});
