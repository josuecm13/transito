// Run 2026-11-30: one-storey buildings read as stubby boxes next to a car, so they get a hipped roof (visual only: physics keeps the box).
// Guards: every roof face points up and outward and its triangles wind the way the stored normal says (else it is culled / lit wrong),
// the ridge sits HIP_RISE above the walls and inside the footprint, and the merged building mesh gives roofs to one-storey buildings only.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Mesh } from 'three';
import { HIP_RISE, buildingsMesh, hipRoof } from '../src/engine/meshes.ts';
import { configureSurfaces, disposeSurfaces } from '../src/engine/surfaces.ts';
import type { Building } from '../src/world/blockout.ts';

const sub = (a: number[], b: number[]): number[] => [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!];
const cross = (a: number[], b: number[]): number[] => [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
const dot = (a: number[], b: number[]): number => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;

for (const [w, d] of [[12, 8], [8, 12], [10, 10]] as const) {
  test(`hip roof ${w}x${d}: faces point up and outward, wind like their normal, ridge inside the footprint`, () => {
    const faces = hipRoof(w, 3, d);
    assert.equal(faces.length, 4);
    for (const f of faces) {
      assert.ok(f.normal[1] > 0.1, `face points up (${f.normal})`);
      const [v0, v1, v2, v3] = f.verts as unknown as [number[], number[], number[], number[]];
      // the first non-degenerate triangle's geometric normal agrees with the stored normal
      const tri = sub(v2, v0).some((x) => Math.abs(x) > 1e-9) && sub(v2, v1).some((x) => Math.abs(x) > 1e-9) ? [v0, v1, v2] : [v0, v1, v3];
      const g = cross(sub(tri[1]!, tri[0]!), sub(tri[2]!, tri[0]!));
      assert.ok(dot(g, f.normal) > 0, 'winding matches the stored normal');
      // the quad is drawn as triangles (0,1,2) and (0,2,3): BOTH must face the stored normal (a bow-tie quad flips one of them)
      for (const t of [[v0, v1, v2], [v0, v2, v3]] as number[][][]) {
        const gt = cross(sub(t[1]!, t[0]!), sub(t[2]!, t[0]!));
        assert.ok(dot(gt, f.normal) >= -1e-9, 'every drawn triangle winds like the stored normal');
      }
      // outward: the normal's horizontal part points away from the centre of the face
      const cx = (v0[0]! + v1[0]!) / 2, cz = (v0[2]! + v1[2]!) / 2;
      assert.ok(f.normal[0] * cx + f.normal[2] * cz > 0, 'horizontal part points away from the building centre');
      for (const v of f.verts) assert.ok(Math.abs(v[0]!) <= w / 2 + 1e-9 && Math.abs(v[2]!) <= d / 2 + 1e-9, 'inside the footprint');
    }
    const top = Math.max(...faces.flatMap((f) => f.verts.map((v) => v[1]!)));
    assert.ok(Math.abs(top - (3 + HIP_RISE)) < 1e-9, 'ridge is HIP_RISE above the walls');
  });
}

test('merged buildings: one-storey buildings get a hipped roof, taller ones keep the flat roof', () => {
  configureSurfaces({ enabled: true, storey: 3 });
  try {
    const bld = (x: number, height: number): Building => ({ center: { x, y: 0 }, width: 10, depth: 8, height, angle: 0, district: 'd' } as unknown as Building);
    const count = (hs: number[]): number => (buildingsMesh(hs.map((h, i) => bld(i * 30, h))) as Mesh).geometry.getAttribute('position').count;
    const flat = 5 * 4; // 4 walls + flat roof, 4 vertices each
    assert.equal(count([9]), flat, 'a 3-storey building is unchanged');
    assert.equal(count([3]), 4 * 4 + 4 * 4, 'a one-storey building: 4 walls + 4 roof faces');
    assert.equal(count([3, 9]), 32 + flat);
  } finally {
    disposeSurfaces();
  }
});
