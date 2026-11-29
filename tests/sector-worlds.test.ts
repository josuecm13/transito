// Card L: the city-core sector (built outside Act 1 by src/world/sector-build.ts) loads next to Act 1 so it can be seen and walked.
// Guards: the second WorldData builds; the two sectors' ground, colliders and cover strips never overlap (no stacked colliders,
// no z-fighting ground); `?sector=none` loads nothing; `?spawn=x,y` parses; the plugins are wired to the contract.
// world-view cannot run in node (WebGPU / DOM), so its overlap rules are guarded through the pure pieces it is built from
// (rect-cut.ts, heightfieldPieces) plus a wiring check of the source.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import RAPIER from '@dimforge/rapier3d-compat';
import { createScope } from '../src/ecs/scope.ts';
import { createServices } from '../src/ecs/services.ts';
import type { GameContext } from '../src/ecs/plugin.ts';
import { WorldDataKey } from '../src/plugins/keys.ts';
import { buildBody } from '../src/plugins/world-physics.ts';
import { parseSectorFlag, parseSpawnPoint } from '../src/sim/launch-flags.ts';
import { parseWorldWithEdits } from '../src/studio/saved.ts';
import type { Rect } from '../src/world/geometry.ts';
import { generateIsthmus } from '../src/world/proc/isthmus.ts';
import { clipSoupToRects, drawnExtent, gridRect, openRects, insideAny, rectsOverlap, sectorCutOf, sectorCutsFor, subtractRect, subtractRects, terrainFor } from '../src/world/rect-cut.ts';
import { buildWorldData, type WorldData } from '../src/world/world-data.ts';

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const yaml = read('specs/map/world.yaml');
const iso = generateIsthmus(parseWorldWithEdits(yaml, read('specs/map/procedural-edits.json')));
const act1: WorldData = buildWorldData(yaml, iso);
const t0 = performance.now();
const city: WorldData = buildWorldData(yaml, iso, { sector: 'city-core' });
const cityBuildMs = performance.now() - t0;
const cut = sectorCutOf(act1);
const actBaked = cut.ground[0] as Rect; // Act 1's baked terrain rect
const actRect = cut.content[0] as Rect; // Act 1's slice rect
const area = (r: Rect): number => (r.maxX - r.minX) * (r.maxY - r.minY);
const overlapArea = (a: Rect, b: Rect): number =>
  Math.max(0, Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX)) * Math.max(0, Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY));

test('the city-core sector builds as a second WorldData next to Act 1 (Act 1 counts untouched)', () => {
  console.log(`city-core build in node: ${cityBuildMs.toFixed(0)} ms`);
  assert.equal(act1.streets.graph.edges.length, 790);
  assert.equal(act1.streets.blocks.length, 117);
  assert.equal(act1.buildings.length, 1860);
  assert.ok(city.streets.graph.edges.length > 1000, 'city-core has streets');
  assert.ok(city.streets.blocks.length > 100, 'city-core has blocks');
  assert.ok(city.buildings.length > 500, 'city-core has buildings');
  assert.ok(city.walkGraph.nodes.length > 0);
  assert.notEqual(city.terrain, act1.terrain);
  // the two worlds really sit side by side: their rects and baked grids overlap (the case the cut exists for)
  assert.ok(rectsOverlap(city.slice.rect, act1.slice.rect), 'rects overlap');
  assert.ok(rectsOverlap(gridRect(city.terrain.grid), actBaked), 'baked grids overlap');
});

test('subtractRect: the pieces are disjoint, miss the hole and add up to the rect minus the overlap', () => {
  const r: Rect = { minX: 0, minY: 0, maxX: 100, maxY: 60 };
  for (const hole of [{ minX: 40, minY: 20, maxX: 70, maxY: 40 }, { minX: -10, minY: 10, maxX: 30, maxY: 100 }, { minX: 200, minY: 0, maxX: 300, maxY: 60 }, r]) {
    const pieces = subtractRect(r, hole);
    assert.ok(Math.abs(pieces.reduce((n, p) => n + area(p), 0) - (area(r) - overlapArea(r, hole))) < 1e-9);
    pieces.forEach((p, i) => {
      assert.ok(!rectsOverlap(p, hole), 'piece overlaps the hole');
      pieces.slice(i + 1).forEach((q) => assert.ok(!rectsOverlap(p, q), 'pieces overlap'));
    });
  }
});

test('clipSoupToRects: keeps exactly the triangle area inside the rects and the winding', () => {
  const soup = { positions: [0, 0, 100, 0, 0, 100], indices: [0, 1, 2] }; // CCW, area 5000
  const rect: Rect = { minX: 0, minY: 0, maxX: 50, maxY: 50 };
  const out = clipSoupToRects(soup, [rect]);
  let a = 0;
  for (let t = 0; t < out.indices.length; t += 3) {
    const [i, j, k] = [out.indices[t]!, out.indices[t + 1]!, out.indices[t + 2]!];
    const p = out.positions;
    const s = ((p[j * 2]! - p[i * 2]!) * (p[k * 2 + 1]! - p[i * 2 + 1]!) - (p[k * 2]! - p[i * 2]!) * (p[j * 2 + 1]! - p[i * 2 + 1]!)) / 2;
    assert.ok(s > 0, 'winding flipped');
    a += s;
  }
  // inside the 50x50 square, below the hypotenuse x + y = 100: the whole square (corner (50,50) is on it)
  assert.ok(Math.abs(a - 2500) < 1e-6, `area ${a}`);
  assert.equal(clipSoupToRects(soup, [{ minX: 200, minY: 200, maxX: 300, maxY: 300 }]).indices.length, 0);
});

test('cover strips leave the sector rect out: no strip overlaps a sector baked grid (the z-fighting guard)', () => {
  const baked = gridRect(act1.terrain.grid);
  const sector = gridRect(city.terrain.grid);
  const { width: W, height: H } = act1.spec.bounds;
  const strips = [
    { minX: 0, minY: 0, maxX: baked.minX, maxY: H },
    { minX: baked.maxX, minY: 0, maxX: W, maxY: H },
    { minX: baked.minX, minY: 0, maxX: baked.maxX, maxY: baked.minY },
    { minX: baked.minX, minY: baked.maxY, maxX: baked.maxX, maxY: H },
  ].filter((r) => r.maxX > r.minX && r.maxY > r.minY);
  assert.ok(strips.some((s) => rectsOverlap(s, sector)), 'without the hole a strip does overlap the sector (the guard has teeth)');
  const cutStrips = strips.flatMap((s) => subtractRect(s, sector));
  for (const s of cutStrips) assert.ok(!rectsOverlap(s, sector), 'a cover strip still covers the sector rect');
  // the sector's own land base leaves Act 1's baked rect out, and together they cover the sector rect exactly once
  const landPieces = subtractRect(sector, actBaked);
  for (const p of landPieces) assert.ok(!rectsOverlap(p, actBaked));
  assert.ok(Math.abs(landPieces.reduce((n, p) => n + area(p), 0) + overlapArea(sector, actBaked) - area(sector)) < 1e-6);
  // wiring: world-view applies exactly these cuts
  const view = read('src/plugins/world-view.ts');
  assert.match(view, /subtractRects\(r, sectorHoles\)/);
  assert.match(view, /subtractRects\(baked, sector\.cut\.ground\)/);
  assert.match(view, /subtractRects\(baked, sector\.cut\.content\)/);
  assert.match(view, /subtractRects\(baked, sector\.cut\.routes\)/);
  assert.match(view, /insideAny\(sector\.cut\.routes, midpoint\(/);
  assert.match(view, /insideAny\(sector\.cut\.content, b\.center\)/);
  assert.match(view, /routeLayers\.has\(l\) \? routeRects : streetRects/);
  assert.match(view, /clipSoupToRects\(l\.soup, rects\)/);
});

test('heightfieldPieces: no hole = the whole heightfield; with Act 1 as the hole the pieces miss it and keep every other cell', () => {
  const whole = city.terrain.heightfield();
  const [one] = city.terrain.heightfieldPieces();
  assert.deepEqual({ ...one, heights: undefined }, { ...whole, heights: undefined });
  assert.deepEqual(Array.from(one!.heights), Array.from(whole.heights));
  const pieces = city.terrain.heightfieldPieces(actBaked);
  assert.ok(pieces.length >= 2);
  const g = city.terrain.grid;
  const rectOf = (hf: (typeof pieces)[number]): Rect => ({ minX: hf.center.x - hf.scale.x / 2, maxX: hf.center.x + hf.scale.x / 2, minY: -hf.center.z - hf.scale.z / 2, maxY: -hf.center.z + hf.scale.z / 2 });
  let cells = 0;
  pieces.forEach((p, i) => {
    assert.ok(!rectsOverlap(rectOf(p), actBaked), 'a piece overlaps Act 1 baked rect');
    pieces.slice(i + 1).forEach((q) => assert.ok(!rectsOverlap(rectOf(p), rectOf(q)), 'pieces overlap'));
    cells += p.ncols * p.nrows;
    // heights agree with the terrain at the piece's corners (north-west node is heights[0])
    const r = rectOf(p);
    assert.ok(Math.abs(p.heights[0]! - city.terrain.heightAt(r.minX, r.maxY)) < 1e-4);
  });
  // a hole that is NOT aligned to the grid: only the cells wholly inside it are cut; pieces + those cells = every cell
  const c = g.cell;
  const skew: Rect = { minX: actBaked.minX + 0.3 * c, maxX: actBaked.maxX - 0.4 * c, minY: actBaked.minY + 0.6 * c, maxY: actBaked.maxY - 0.2 * c };
  const inner: Rect = {
    minX: g.x0 + Math.ceil((skew.minX - g.x0) / c) * c,
    maxX: g.x0 + Math.floor((skew.maxX - g.x0) / c) * c,
    minY: g.y0 + Math.ceil((skew.minY - g.y0) / c) * c,
    maxY: g.y0 + Math.floor((skew.maxY - g.y0) / c) * c,
  };
  const skewPieces = city.terrain.heightfieldPieces(skew);
  for (const p of skewPieces) assert.ok(!rectsOverlap(rectOf(p), inner), 'a piece covers a cell wholly inside the hole');
  assert.equal(skewPieces.reduce((n, p) => n + p.ncols * p.nrows, 0) + Math.round(overlapArea(gridRect(g), inner) / (c * c)), (g.cols - 1) * (g.rows - 1));
  const total = (g.cols - 1) * (g.rows - 1);
  const hole = Math.round(overlapArea(gridRect(g), actBaked) / (g.cell * g.cell));
  assert.equal(cells + hole, total, 'pieces + hole cells = all cells');
});

test('colliders: the sector body and Act 1 body never overlap (ground, buildings, walls), real Rapier', async () => {
  await RAPIER.init();
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  const services = createServices();
  services.provide(WorldDataKey, act1);
  const scope = createScope();
  const ctx = { services, physics: { rapier: RAPIER, world }, own: scope.own } as unknown as GameContext;
  const quiet = console.log;
  console.log = () => {};
  let n1 = 0;
  let n2 = 0;
  try {
    n1 = buildBody(ctx, scope.own);
    const before = world.colliders.len();
    assert.equal(before, n1);
    n2 = buildBody(ctx, scope.own, city, { cut });
  } finally {
    console.log = quiet;
  }
  assert.equal(world.colliders.len(), n1 + n2);
  const sectorColliders: { type: number; x: number; z: number; sx: number; sz: number }[] = [];
  let i = 0;
  world.colliders.forEach((c) => {
    if (i++ < n1) return; // Act 1's colliders were created first
    const t = c.translation();
    const s = c.shape as unknown as { scale?: { x: number; z: number }; halfExtents?: { x: number; z: number } };
    sectorColliders.push({ type: c.shapeType(), x: t.x, z: t.z, sx: s.scale?.x ?? (s.halfExtents?.x ?? 0) * 2, sz: s.scale?.z ?? (s.halfExtents?.z ?? 0) * 2 });
  });
  assert.equal(sectorColliders.length, n2);
  const heightfields = sectorColliders.filter((c) => c.type === RAPIER.ShapeType.HeightField);
  assert.ok(heightfields.length >= 2, 'the sector ground is cut into pieces around Act 1');
  for (const h of heightfields) {
    const r: Rect = { minX: h.x - h.sx / 2, maxX: h.x + h.sx / 2, minY: -h.z - h.sz / 2, maxY: -h.z + h.sz / 2 };
    assert.ok(!rectsOverlap(r, actBaked), 'a sector heightfield overlaps Act 1 ground');
  }
  // no sector collider (building or wall piece) has its centre inside Act 1's rects
  for (const c of sectorColliders.filter((c) => c.type !== RAPIER.ShapeType.HeightField)) {
    assert.ok(!(c.x >= actRect.minX && c.x <= actRect.maxX && -c.z >= actRect.minY && -c.z <= actRect.maxY), 'a sector collider sits inside the Act 1 rect');
  }
  const stackedBuildings = city.buildings.filter((b) => b.center.x >= actRect.minX && b.center.x <= actRect.maxX && b.center.y >= actRect.minY && b.center.y <= actRect.maxY).length;
  console.log(`colliders: act1=${n1}, city-core=${n2} (heightfield pieces=${heightfields.length}, city-core buildings inside the Act 1 rect, dropped there: ${stackedBuildings})`);
  scope.dispose();
  assert.equal(world.colliders.len(), 0);
  world.free();
});

test('terrainFor: a spawn inside the sector stands on the sector terrain, inside Act 1 on Act 1, elsewhere on Act 1 (far grid)', () => {
  const sectors = [{ data: city }];
  assert.equal(terrainFor(act1, sectors, { x: 2400, y: 1000 }), city.terrain);
  assert.equal(terrainFor(act1, sectors, act1.slice.spawn.position), act1.terrain);
  assert.equal(terrainFor(act1, sectors, { x: 10, y: 3900 }), act1.terrain);
  // the overlap strip belongs to Act 1's fine grid
  assert.equal(terrainFor(act1, sectors, { x: 3800, y: 1000 }), act1.terrain);
});

test('?sector flag: default loads every known sector, none / 0 / off load nothing, unknown ids are ignored, order is canonical', () => {
  const all = ['city-core', 'colon', 'pacific-locks'];
  assert.deepEqual(parseSectorFlag(''), all);
  assert.deepEqual(parseSectorFlag('?play&spawn=2400,1000'), all);
  assert.deepEqual(parseSectorFlag('?sector=city-core'), ['city-core']);
  assert.deepEqual(parseSectorFlag('?sector=colon,pacific-locks'), ['colon', 'pacific-locks']);
  // whatever the order of the URL, the load order (who owns an overlap) is the canonical one
  assert.deepEqual(parseSectorFlag('?sector=pacific-locks,city-core'), ['city-core', 'pacific-locks']);
  for (const q of ['?sector=none', '?sector=NONE', '?sector=0', '?sector=off', '?play&sector=none']) assert.deepEqual(parseSectorFlag(q), [], q);
  assert.deepEqual(parseSectorFlag('?sector=atlantis'), []);
  assert.deepEqual(parseSectorFlag('?sector=colon,atlantis'), ['colon']);
  assert.deepEqual(parseSectorFlag('?sector=city-core,city-core'), ['city-core']);
});

test('?spawn=x,y parses to a spec point; a landmark id or junk does not', () => {
  assert.deepEqual(parseSpawnPoint('2400,1000'), { x: 2400, y: 1000 });
  assert.deepEqual(parseSpawnPoint(' 2400.5 , -3 '), { x: 2400.5, y: -3 });
  for (const v of [null, '', 'puerto-viejo', '2400', '1,2,3', 'a,b']) assert.equal(parseSpawnPoint(v), undefined, String(v));
});

test('wiring: world-data builds the flagged sectors, main loads sector-worlds before the player, the map draws their layers', () => {
  assert.match(read('src/plugins/world-data.ts'), /parseSectorFlag\(window\.location\.search\)\.map\(/);
  assert.match(read('src/plugins/world-data.ts'), /provide\(SectorWorldsKey, sectors\)/);
  const main = read('src/main.ts');
  assert.ok(main.indexOf('sectorWorlds,') > main.indexOf('worldPhysics,') && main.indexOf('sectorWorlds,') < main.indexOf('player,'));
  const sw = read('src/plugins/sector-worlds.ts');
  assert.match(sw, /sectorCutsFor\(act1, sectors\)/);
  assert.match(sw, /buildScene\(ctx, w\.data, \{ id: w\.id, cut \}\)/);
  assert.match(sw, /buildBody\(ctx, own, w\.data, \{ cut, open: openRects\(act1, sectors, i\) \}\)/);
  assert.match(read('src/plugins/world-physics.ts'), /openRects\(ctx\.services\.get\(WorldDataKey\), sectors, -1\)/);
  assert.match(sw, /ctx\.own\(\(\) => host\.unload\(\)\)/);
  assert.match(read('src/plugins/world-map.ts'), /detail\.extras = sectors\.map\(/);
});

// ---------------------------------------------------------------- card D2: colon and pacific-locks next to city-core

const colon: WorldData = buildWorldData(yaml, iso, { sector: 'colon' });
const pacific: WorldData = buildWorldData(yaml, iso, { sector: 'pacific-locks' });
const sectors = [{ data: city }, { data: colon }, { data: pacific }];
const cuts = sectorCutsFor(act1, sectors);

test('colon and pacific-locks build as sector WorldData from their own profile (streets, blocks, buildings)', () => {
  for (const [id, w] of [['colon', colon], ['pacific-locks', pacific]] as const) {
    assert.ok(w.streets.graph.edges.length > 200, `${id} has streets`);
    assert.ok(w.streets.blocks.length > 40, `${id} has blocks`);
    assert.ok(w.buildings.length > 50, `${id} has buildings`);
    assert.ok((w.streets.sections ?? []).length === 1, `${id}: one section`);
    assert.notEqual(w.terrain, act1.terrain);
  }
  assert.equal((colon.streets.sections as { id: string }[])[0]!.id, 'colon-lowrise');
  assert.equal((pacific.streets.sections as { id: string }[])[0]!.id, 'pacific-waterfront');
});

test('sectorCutsFor: sector i is cut against Act 1 and the sectors before it, never the ones after (the first to load owns an overlap)', () => {
  assert.equal(cuts.length, 3);
  assert.deepEqual(cuts[0]!.content, [drawnExtent(act1)]);
  assert.deepEqual(cuts[1]!.content, [drawnExtent(act1), drawnExtent(city)]);
  assert.deepEqual(cuts[2]!.content, [drawnExtent(act1), drawnExtent(city), drawnExtent(colon)]);
  assert.deepEqual(cuts[2]!.routes, [act1.slice.rect, city.slice.rect, colon.slice.rect]);
  assert.deepEqual(cuts[2]!.ground, [gridRect(act1.terrain.grid), gridRect(city.terrain.grid), gridRect(colon.terrain.grid)]);
  assert.deepEqual(cuts[0], sectorCutOf(act1));
  // the case the multi-cut exists for: pacific-locks overlaps city-core (baked grids and rects), colon overlaps neither
  assert.ok(rectsOverlap(gridRect(pacific.terrain.grid), gridRect(city.terrain.grid)), 'pacific-locks and city-core baked grids overlap');
  assert.ok(rectsOverlap(pacific.slice.rect, city.slice.rect), 'pacific-locks and city-core rects overlap');
  assert.ok(!rectsOverlap(gridRect(colon.terrain.grid), gridRect(city.terrain.grid)) && !rectsOverlap(gridRect(colon.terrain.grid), cut.ground[0]!), 'colon is far from both');
});

test('subtractRects: pieces miss every hole, are disjoint and add up to the rect minus the union of the holes', () => {
  const r: Rect = { minX: 0, minY: 0, maxX: 100, maxY: 100 };
  const holes: Rect[] = [{ minX: 10, minY: 10, maxX: 40, maxY: 40 }, { minX: 30, minY: 30, maxX: 70, maxY: 60 }, { minX: 200, minY: 0, maxX: 300, maxY: 50 }];
  const pieces = subtractRects(r, holes);
  for (const h of holes) for (const p of pieces) assert.ok(!rectsOverlap(p, h), 'a piece overlaps a hole');
  pieces.forEach((p, i) => pieces.slice(i + 1).forEach((q) => assert.ok(!rectsOverlap(p, q), 'pieces overlap')));
  // union of the two overlapping holes = 900 + 1200 - 100 (the overlap 30..40 x 30..40)
  assert.ok(Math.abs(pieces.reduce((n, p) => n + area(p), 0) - (10000 - 2000)) < 1e-9);
  assert.deepEqual(subtractRects(r, []), [r]);
  assert.ok(insideAny(holes, { x: 50, y: 50 }) && !insideAny(holes, { x: 5, y: 5 }));
});

test('heightfieldPieces with several holes: no piece covers a cell wholly inside any hole, every other cell is covered once', () => {
  const g = pacific.terrain.grid;
  const holes = cuts[2]!.ground; // Act 1, city-core, colon: the real list pacific-locks is cut against
  const pieces = pacific.terrain.heightfieldPieces(holes);
  const rectOf = (hf: (typeof pieces)[number]): Rect => ({ minX: hf.center.x - hf.scale.x / 2, maxX: hf.center.x + hf.scale.x / 2, minY: -hf.center.z - hf.scale.z / 2, maxY: -hf.center.z + hf.scale.z / 2 });
  // per-cell truth: a cell is owned by an earlier world when the whole cell is inside one hole
  const ncols = g.cols - 1;
  const nrows = g.rows - 1;
  const owned = (c: number, r: number): boolean => holes.some((h) => g.x0 + c * g.cell >= h.minX - 1e-6 && g.x0 + (c + 1) * g.cell <= h.maxX + 1e-6 && g.y0 + r * g.cell >= h.minY - 1e-6 && g.y0 + (r + 1) * g.cell <= h.maxY + 1e-6);
  const covered = new Uint8Array(ncols * nrows);
  for (const p of pieces) {
    const rc = rectOf(p);
    const c0 = Math.round((rc.minX - g.x0) / g.cell);
    const r0 = Math.round((rc.minY - g.y0) / g.cell);
    for (let c = c0; c < c0 + p.ncols; c++) for (let r = r0; r < r0 + p.nrows; r++) covered[c + r * ncols]!++;
  }
  let want = 0;
  for (let c = 0; c < ncols; c++) {
    for (let r = 0; r < nrows; r++) {
      const n = covered[c + r * ncols]!;
      if (owned(c, r)) assert.equal(n, 0, `cell ${c},${r} lies inside an earlier world and is still a collider`);
      else {
        assert.equal(n, 1, `cell ${c},${r} is covered ${n} times`);
        want++;
      }
    }
  }
  assert.ok(want < ncols * nrows, 'the holes really cut cells (the check has teeth)');
  // one hole behaves exactly as before (the list form of a single rect is the same pieces)
  assert.deepEqual(pacific.terrain.heightfieldPieces([actBaked]).map(rectOf), pacific.terrain.heightfieldPieces(actBaked).map(rectOf));
});

test('colliders: three sectors and Act 1 stacked in one Rapier world never overlap (ground, buildings, walls)', async () => {
  await RAPIER.init();
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  const services = createServices();
  services.provide(WorldDataKey, act1);
  const scope = createScope();
  const ctx = { services, physics: { rapier: RAPIER, world }, own: scope.own } as unknown as GameContext;
  const quiet = console.log;
  console.log = () => {};
  const counts: number[] = [];
  try {
    counts.push(buildBody(ctx, scope.own));
    for (const [i, w] of sectors.entries()) counts.push(buildBody(ctx, scope.own, w.data, { cut: cuts[i]! }));
  } finally {
    console.log = quiet;
  }
  assert.equal(world.colliders.len(), counts.reduce((n, c) => n + c, 0));
  // colliders were created in order: split them by owner
  const all: { type: number; x: number; z: number; sx: number; sz: number }[] = [];
  world.colliders.forEach((c) => {
    const t = c.translation();
    const s = c.shape as unknown as { scale?: { x: number; z: number }; halfExtents?: { x: number; z: number } };
    all.push({ type: c.shapeType(), x: t.x, z: t.z, sx: s.scale?.x ?? (s.halfExtents?.x ?? 0) * 2, sz: s.scale?.z ?? (s.halfExtents?.z ?? 0) * 2 });
  });
  let at = counts[0]!;
  for (const [i, w] of sectors.entries()) {
    const mine = all.slice(at, at + counts[i + 1]!);
    at += counts[i + 1]!;
    for (const h of mine.filter((c) => c.type === RAPIER.ShapeType.HeightField)) {
      const r: Rect = { minX: h.x - h.sx / 2, maxX: h.x + h.sx / 2, minY: -h.z - h.sz / 2, maxY: -h.z + h.sz / 2 };
      for (const g of cuts[i]!.ground) assert.ok(!rectsOverlap(r, g), `sector ${i}: a heightfield piece overlaps an earlier ground`);
    }
    for (const c of mine.filter((c) => c.type !== RAPIER.ShapeType.HeightField)) {
      assert.ok(!insideAny(cuts[i]!.content, { x: c.x, y: -c.z }), `sector ${i}: a collider sits inside an earlier world's rect`);
    }
    console.log(`colliders: sector ${i} (${w.data.spec.districts.length} districts) = ${counts[i + 1]}`);
  }
  scope.dispose();
  assert.equal(world.colliders.len(), 0);
  world.free();
});

test('a building inside an earlier owner\'s rect gets no collider (synthetic building in Act 1\'s rect and in city-core\'s), one outside does', async () => {
  await RAPIER.init();
  const proto = pacific.buildings[0]!;
  const at = (r: Rect): { x: number; y: number } => ({ x: (r.minX + r.maxX) / 2, y: (r.minY + r.maxY) / 2 });
  const colliders = (data: WorldData, cutOf: (typeof cuts)[number]): number => {
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    const services = createServices();
    services.provide(WorldDataKey, act1);
    const scope = createScope();
    const ctx = { services, physics: { rapier: RAPIER, world }, own: scope.own } as unknown as GameContext;
    const quiet = console.log;
    console.log = () => {};
    try {
      return buildBody(ctx, scope.own, data, { cut: cutOf });
    } finally {
      console.log = quiet;
      scope.dispose();
      world.free();
    }
  };
  const base = colliders(pacific, cuts[2]!);
  const withBuilding = (center: { x: number; y: number }): WorldData => ({ ...pacific, buildings: [...pacific.buildings, { ...proto, center }] });
  assert.equal(colliders(withBuilding(at(act1.slice.rect)), cuts[2]!), base, 'a building in Act 1\'s rect got a collider');
  assert.equal(colliders(withBuilding(at(city.slice.rect)), cuts[2]!), base, 'a building in city-core\'s rect got a collider');
  // teeth: against Act 1 alone, city-core's rect is not owned, so the same building is a collider
  assert.equal(colliders(withBuilding(at(city.slice.rect)), cuts[0]!), colliders(pacific, cuts[0]!) + 1);
});
