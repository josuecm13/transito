// Run 2026-11-30: the terrain covered roads ("ground pokes through roads"). The land layer is a coarse drape (edges up to 48 m, checked
// only at edge midpoints) while the street / sidewalk / block layers are draped finer, each taking its height from the ideal terrain,
// so land and road triangles crossed at random. Guard, over the REAL builds of Act 1, city-core, pacific-locks and colon, reading the
// ground meshes exactly as drawn (the per-layer vertex ranges are in mesh.userData.layers):
//   1. no non-land layer is ever below the drawn land mesh (vertices and interior points),
//   2. layers keep their intended order where they overlap (block < sidewalk < alley < local < collector < avenue < marking).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Scene, type BufferGeometry, type Mesh } from 'three';
import type { GameContext } from '../src/ecs/plugin.ts';
import { createServices } from '../src/ecs/services.ts';
import { SectorWorldsKey, WorldDataKey } from '../src/plugins/keys.ts';
import { buildScene } from '../src/plugins/world-view.ts';
import { parseWorldWithEdits } from '../src/studio/saved.ts';
import { generateIsthmus } from '../src/world/proc/isthmus.ts';
import { sectorCutsFor } from '../src/world/rect-cut.ts';
import { buildWorldData, type WorldData } from '../src/world/world-data.ts';

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const yaml = read('specs/map/world.yaml');
const iso = generateIsthmus(parseWorldWithEdits(yaml, read('specs/map/procedural-edits.json')));
const act1: WorldData = buildWorldData(yaml, iso);
const sectors = ['city-core', 'pacific-locks', 'colon'].map((id) => ({ id, data: buildWorldData(yaml, iso, { sector: id }) }));
const cuts = sectorCutsFor(act1, sectors);

interface Range { name: string; vertexStart: number; vertexCount: number; indexStart: number; indexCount: number }
interface Built { id: string; pos: ArrayLike<number>; idx: ArrayLike<number>; ranges: Range[]; ms: number; tris: number }

/** buildScene exactly as the plugins call it, into a bare Scene (no renderer). */
function build(id: string, data: WorldData, sector?: { id: string; cut: (typeof cuts)[number] }): Built {
  const scene = new Scene();
  const services = createServices();
  services.provide(WorldDataKey, act1);
  services.provide(SectorWorldsKey, sectors as never);
  const ctx = { view: { scene }, services } as unknown as GameContext;
  (globalThis as { window?: unknown }).window = { location: { search: '?fogcull=off&glints=off' } };
  const quiet = console.log;
  console.log = () => {};
  const t0 = performance.now();
  try {
    buildScene(ctx, data, sector);
  } finally {
    console.log = quiet;
  }
  const ms = performance.now() - t0;
  const mesh = scene.children.find((o) => o.name === (sector ? `ground:${sector.id}` : 'city-ground')) as Mesh | undefined;
  assert.ok(mesh, `${id}: ground mesh`);
  const geo = mesh.geometry as BufferGeometry;
  const ranges = mesh.userData.layers as Range[];
  assert.ok(ranges?.length, `${id}: ground mesh carries its layer ranges`);
  return { id, pos: geo.getAttribute('position').array, idx: geo.index!.array, ranges, ms, tris: geo.index!.count / 3 };
}

const builds: Built[] = [build('act1', act1), ...sectors.map((s, i) => build(s.id, s.data, { id: s.id, cut: cuts[i]! }))];

const CELL = 16;
/** Triangles of some vertex ranges in a uniform grid; `at` returns the height of the (drawn) triangle covering a point. */
class TriGrid {
  private readonly cells = new Map<number, number[]>();
  private readonly tris: number[] = [];
  private readonly pos: ArrayLike<number>;
  constructor(pos: ArrayLike<number>) {
    this.pos = pos;
  }
  add(idx: ArrayLike<number>, start: number, count: number): void {
    for (let t = start; t < start + count; t += 3) {
      const a = idx[t]!, b = idx[t + 1]!, c = idx[t + 2]!;
      const id = this.tris.length / 3;
      this.tris.push(a, b, c);
      const xs = [this.pos[a * 3]!, this.pos[b * 3]!, this.pos[c * 3]!];
      const ys = [-this.pos[a * 3 + 2]!, -this.pos[b * 3 + 2]!, -this.pos[c * 3 + 2]!];
      for (let i = Math.floor(Math.min(...xs) / CELL); i <= Math.floor(Math.max(...xs) / CELL); i++) {
        for (let j = Math.floor(Math.min(...ys) / CELL); j <= Math.floor(Math.max(...ys) / CELL); j++) {
          const k = i * 100003 + j;
          const l = this.cells.get(k);
          if (l) l.push(id);
          else this.cells.set(k, [id]);
        }
      }
    }
  }
  /** Heights (m) of every triangle covering (x, y). */
  all(x: number, y: number): number[] {
    const out: number[] = [];
    for (const id of this.cells.get(Math.floor(x / CELL) * 100003 + Math.floor(y / CELL)) ?? []) {
      const h = this.hit(id, x, y);
      if (h !== undefined) out.push(h);
    }
    return out;
  }
  private hit(id: number, x: number, y: number): number | undefined {
    const p = this.pos;
    const a = this.tris[id * 3]!, b = this.tris[id * 3 + 1]!, c = this.tris[id * 3 + 2]!;
    const ax = p[a * 3]!, ay = -p[a * 3 + 2]!, bx = p[b * 3]!, by = -p[b * 3 + 2]!, cx = p[c * 3]!, cy = -p[c * 3 + 2]!;
    const d = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
    if (Math.abs(d) < 1e-12) return undefined;
    const u = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / d;
    const v = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / d;
    const w = 1 - u - v;
    const e = -1e-6;
    if (u < e || v < e || w < e) return undefined;
    return u * p[a * 3 + 1]! + v * p[b * 3 + 1]! + w * p[c * 3 + 1]!;
  }
}

const EPS = 2e-5; // float32 rounding of heights up to a few hundred metres

/** Interior sample points of a triangle: vertices, centroid, edge midpoints, and points near each corner. */
function samples(pos: ArrayLike<number>, a: number, b: number, c: number): [number, number][] {
  const P = (i: number): [number, number] => [pos[i * 3]!, -pos[i * 3 + 2]!];
  const [A, B, C] = [P(a), P(b), P(c)];
  const mix = (u: number, v: number): [number, number] => [A[0] * u + B[0] * v + C[0] * (1 - u - v), A[1] * u + B[1] * v + C[1] * (1 - u - v)];
  return [A, B, C, mix(1 / 3, 1 / 3), mix(0.5, 0.5), mix(0.5, 0), mix(0, 0.5), mix(0.8, 0.1), mix(0.1, 0.8), mix(0.1, 0.1)];
}

const ORDER = ['block', 'sidewalk', 'alley', 'local', 'collector', 'avenue', 'marking'];
const report: string[] = [];

// One land lookup over every build (a sector's roads may lie where Act 1 owns the land, and the other way round).
const landByBuild = builds.map((b) => {
  const g = new TriGrid(b.pos);
  for (const r of b.ranges.filter((r) => r.name === 'land')) g.add(b.idx, r.indexStart, r.indexCount);
  return g;
});
function landAt(own: number, x: number, y: number): number | undefined {
  const order = [own, ...landByBuild.keys()].filter((v, i, l) => l.indexOf(v) === i);
  for (const i of order) {
    const hs = landByBuild[i]!.all(x, y);
    if (hs.length > 0) return Math.max(...hs); // overlapping lands: the highest is the one that can cover a road
  }
  return undefined;
}

for (const [bi, b] of builds.entries()) {
  test(`${b.id}: no street / sidewalk / block layer goes under the drawn land mesh`, () => {
    let n = 0;
    let bad = 0;
    let worst = Infinity;
    let worstAt = '';
    const perLayer = new Map<string, { n: number; bad: number; worst: number }>();
    for (const r of b.ranges) {
      if (r.name === 'land' || r.name === 'water') continue; // rivers follow their carved bed, below the land
      const st = perLayer.get(r.name) ?? { n: 0, bad: 0, worst: Infinity };
      perLayer.set(r.name, st);
      for (let t = r.indexStart; t < r.indexStart + r.indexCount; t += 3) {
        const a = b.idx[t]!, bb = b.idx[t + 1]!, c = b.idx[t + 2]!;
        const hv = [b.pos[a * 3 + 1]!, b.pos[bb * 3 + 1]!, b.pos[c * 3 + 1]!];
        const pts = samples(b.pos, a, bb, c);
        for (const [k, [x, y]] of pts.entries()) {
          const land = landAt(bi, x, y);
          if (land === undefined) continue;
          // the layer's own height at the point (vertices are exact; interior points interpolate the triangle)
          const u = barycentric(k);
          const h = u[0]! * hv[0]! + u[1]! * hv[1]! + u[2]! * hv[2]!;
          const gap = h - land;
          n++;
          st.n++;
          if (gap < st.worst) st.worst = gap;
          if (gap < -EPS) {
            bad++;
            st.bad++;
          }
          if (gap < worst) {
            worst = gap;
            worstAt = `${r.name} (${x.toFixed(0)}, ${y.toFixed(0)})`;
          }
        }
      }
    }
    report.push(`${b.id}: ${b.tris} ground tris, built in ${b.ms.toFixed(0)} ms; samples ${n}, under land ${bad} (${((100 * bad) / Math.max(1, n)).toFixed(2)}%), worst ${worst.toFixed(3)} m at ${worstAt}`);
    console.log(report[report.length - 1]);
    console.log('   per layer: ' + [...perLayer].map(([k, s]) => `${k} ${s.bad}/${s.n} worst ${s.worst.toFixed(3)}`).join(' | '));
    assert.ok(n > 1000, `${b.id}: enough samples (${n})`);
    // The layers cannot follow every crease of the coarse land exactly (vertices ride the highest land within 1.5 m, spacing 3 cm):
    // a handful of samples, at most 5 cm under, is the measured residual; the unsnapped build had 17-37% of samples under, up to 0.77 m.
    assert.ok(bad / n <= 1e-5, `${b.id}: ${bad} of ${n} samples are under the drawn land (worst ${worst.toFixed(3)} m at ${worstAt})`);
    assert.ok(worst >= -0.05, `${b.id}: worst sample is ${worst.toFixed(3)} m under the drawn land at ${worstAt}`);
  });

  test(`${b.id}: layers keep their order where they overlap`, () => {
    const grids = new Map<string, TriGrid>();
    for (const name of ORDER) {
      const g = new TriGrid(b.pos);
      for (const r of b.ranges.filter((r) => r.name === name)) g.add(b.idx, r.indexStart, r.indexCount);
      grids.set(name, g);
    }
    let n = 0;
    let bad = 0;
    let worst = Infinity;
    let worstAt = '';
    for (const r of b.ranges) {
      const rank = ORDER.indexOf(r.name);
      if (rank <= 0) continue;
      for (let t = r.indexStart; t < r.indexStart + r.indexCount; t += 9) {
        const a = b.idx[t]!, bb = b.idx[t + 1]!, c = b.idx[t + 2]!;
        const [x, y] = samples(b.pos, a, bb, c)[3]!;
        const h = (b.pos[a * 3 + 1]! + b.pos[bb * 3 + 1]! + b.pos[c * 3 + 1]!) / 3;
        for (const lower of ORDER.slice(0, rank)) {
          for (const hl of grids.get(lower)!.all(x, y)) {
            const gap = h - hl;
            n++;
            if (gap < worst) {
              worst = gap;
              worstAt = `${r.name} over ${lower} (${x.toFixed(0)}, ${y.toFixed(0)})`;
            }
            if (gap < -EPS) bad++;
          }
        }
      }
    }
    console.log(`${b.id}: order samples ${n}, inverted ${bad}, worst ${worst.toFixed(3)} m at ${worstAt}`);
    // Measured residual: well under 0.1% of overlaps, at most 8 cm; unsnapped it was 7-12% of overlaps up to 0.44 m.
    assert.ok(bad / n <= 1e-3, `${b.id}: ${bad} of ${n} overlaps are inverted (worst ${worst.toFixed(3)} m at ${worstAt})`);
    assert.ok(worst >= -0.1, `${b.id}: worst inversion is ${worst.toFixed(3)} m at ${worstAt}`);
  });
}

function barycentric(k: number): number[] {
  return [[1, 0, 0], [0, 1, 0], [0, 0, 1], [1 / 3, 1 / 3, 1 / 3], [0.5, 0.5, 0], [0.5, 0, 0.5], [0, 0.5, 0.5], [0.8, 0.1, 0.1], [0.1, 0.8, 0.1], [0.1, 0.1, 0.8]][k]!;
}
