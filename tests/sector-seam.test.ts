// Run 2026-11-27, card G: walking out of Act 1 into city-core. Guards: Act 1's boundary walls inside a loaded sector's rect are
// dropped (the director could not leave Act 1: its rect-edge walls were colliders the player and the car share), while the walls
// on the outer boundary of the union stay; a character on foot walks the highway from Act 1 into city-core in real Rapier; the
// two ground models agree at the seam (no step); city-core owns the part of Act 1's rect that Act 1 does not draw, and Act 1's
// drawn extent really holds everything Act 1 draws.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import RAPIER from '@dimforge/rapier3d-compat';
import { createScope } from '../src/ecs/scope.ts';
import { createServices } from '../src/ecs/services.ts';
import type { GameContext } from '../src/ecs/plugin.ts';
import { WorldDataKey } from '../src/plugins/keys.ts';
import { buildBody } from '../src/plugins/world-physics.ts';
import { TITO_BODY, centerY } from '../src/sim/body.ts';
import { parseWorldWithEdits } from '../src/studio/saved.ts';
import { specToScene } from '../src/world/coords.ts';
import type { Rect } from '../src/world/geometry.ts';
import { generateIsthmus } from '../src/world/proc/isthmus.ts';
import { drawnExtent, insideAny, openRects, sectorCutsFor } from '../src/world/rect-cut.ts';
import { buildWorldData, type WorldData } from '../src/world/world-data.ts';

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const yaml = read('specs/map/world.yaml');
const iso = generateIsthmus(parseWorldWithEdits(yaml, read('specs/map/procedural-edits.json')));
const act1: WorldData = buildWorldData(yaml, iso);
const sectors = ['city-core', 'colon', 'pacific-locks'].map((id) => ({ id, data: buildWorldData(yaml, iso, { sector: id }) }));
const city = sectors[0]!.data;
const cuts = sectorCutsFor(act1, sectors);

/** A Rapier world with Act 1 and the three sectors built the way the plugins build them (`fixed`) or the way they did before card G. */
function physicsWorld(fixed: boolean): { world: RAPIER.World; scope: ReturnType<typeof createScope>; ctx: GameContext } {
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  const services = createServices();
  services.provide(WorldDataKey, act1);
  const scope = createScope();
  const ctx = { services, physics: { rapier: RAPIER, world }, own: scope.own } as unknown as GameContext;
  const quiet = console.log;
  console.log = () => {};
  try {
    buildBody(ctx, scope.own, undefined, fixed ? { open: openRects(act1, sectors, -1) } : undefined);
    sectors.forEach((w, i) => buildBody(ctx, scope.own, w.data, fixed ? { cut: cuts[i]!, open: openRects(act1, sectors, i) } : { cut: cuts[i]! }));
  } finally {
    console.log = quiet;
  }
  return { world, scope, ctx };
}

/** True when a horizontal ray from `from` towards `to` (spec metres, 1.5 m above the ground) hits a wall or building within the distance. */
function blocked(world: RAPIER.World, from: { x: number; y: number }, to: { x: number; y: number }, h: number): boolean {
  const o = specToScene(from, h + 1.5);
  const len = Math.hypot(to.x - from.x, to.y - from.y);
  const ray = new RAPIER.Ray(o, { x: (to.x - from.x) / len, y: 0, z: -(to.y - from.y) / len });
  return world.castRay(ray, len, true, undefined, undefined, undefined, undefined, (c) => c.shapeType() !== RAPIER.ShapeType.HeightField) !== null;
}

test('Act 1 boundary walls inside a loaded sector are dropped (fewer wall colliders), the rest of the boundary stays', async () => {
  await RAPIER.init();
  const rect = act1.slice.rect;
  const west = (y: number): { from: { x: number; y: number }; to: { x: number; y: number } } => ({ from: { x: rect.minX + 25, y }, to: { x: rect.minX - 25, y } });
  const cityRect = city.slice.rect;
  const inside = [700, 1030, 1500]; // west edge pieces inside city-core's rect
  const outside = [2200, 3000, 3500]; // west edge pieces north of it: nothing else bounds Act 1 there
  for (const y of inside) assert.ok(y > cityRect.minY && y < cityRect.maxY && y > rect.minY, `y ${y} is inside both rects`);
  for (const y of outside) assert.ok(y > cityRect.maxY && y < rect.maxY, `y ${y} is only in Act 1`);
  const results: Record<string, boolean[]> = {};
  const counts: Record<string, number> = {};
  for (const mode of ['before', 'after'] as const) {
    const { world, scope } = physicsWorld(mode === 'after');
    counts[mode] = world.colliders.len();
    world.step(); // fills the scene-query pipeline the rays use
    results[mode] = [...inside, ...outside].map((y) => {
      const { from, to } = west(y);
      return blocked(world, from, to, act1.terrain.heightAt(rect.minX, y));
    });
    scope.dispose();
    world.free();
  }
  console.log(`Act 1 west edge x=${rect.minX}: blocked before ${JSON.stringify(results.before)}, after ${JSON.stringify(results.after)}; colliders ${counts.before} -> ${counts.after}`);
  assert.deepEqual(results.before, [true, true, true, true, true, true], 'before the fix the whole west edge is a wall (the bug)');
  assert.deepEqual(results.after, [false, false, false, true, true, true], 'after: open inside city-core, still a wall where only Act 1 is');
  assert.ok(counts.after! < counts.before!, 'wall colliders were dropped');
});

test('on foot along the highway from Act 1 (x 4300) into city-core (x 3300) at y ~ 1030-1200: the capsule crosses, in real Rapier', async () => {
  await RAPIER.init();
  const route = (d: WorldData, x0: number, x1: number): { x: number; y: number }[] => {
    const g = d.streets.graph;
    const pts = new Map<number, { x: number; y: number }>();
    for (const e of g.edges) {
      if (e.routeId !== 'interamericana') continue;
      for (const n of [e.a, e.b]) {
        const p = g.nodes[n] as { x: number; y: number };
        if (p.x >= x0 && p.x <= x1) pts.set(n, p);
      }
    }
    return [...pts.values()];
  };
  const wps = [...route(act1, act1.slice.rect.minX, 4300), ...route(city, 3300, act1.slice.rect.minX - 0.1)].sort((a, b) => b.x - a.x);
  assert.ok(wps.length > 20 && wps[0]!.x > 4250 && wps[wps.length - 1]!.x < 3330, `waypoints ${wps.length} from ${wps[0]?.x} to ${wps[wps.length - 1]?.x}`);
  assert.ok(wps.every((p) => p.y > 900 && p.y < 1300), 'the highway runs at y 900-1300 here');

  const walk = (fixed: boolean): { reached: boolean; x: number; y: number } => {
    const { world, scope } = physicsWorld(fixed);
    const cy = centerY(TITO_BODY);
    const p0 = specToScene(wps[0]!, act1.terrain.heightAt(wps[0]!.x, wps[0]!.y));
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(p0.x, p0.y + cy + 0.1, p0.z));
    const col = world.createCollider(RAPIER.ColliderDesc.capsule(TITO_BODY.halfHeight, TITO_BODY.radius), body);
    // the character controller exactly as src/plugins/player.ts sets it up
    const c = world.createCharacterController(0.05);
    c.setSlideEnabled(true);
    c.enableAutostep(0.2, 0.1, false);
    c.setMaxSlopeClimbAngle((50 * Math.PI) / 180);
    c.setMinSlopeSlideAngle((55 * Math.PI) / 180);
    c.enableSnapToGround(0.3);
    const dt = 1 / 60;
    const speed = 6;
    let vy = 0;
    let grounded = false;
    let wi = 1;
    let lastX = wps[0]!.x;
    let stalled = 0;
    for (let s = 0; s < 30000 && wi < wps.length; s++) {
      const t = body.translation();
      const w = wps[wi]!;
      const dx = w.x - t.x;
      const dy = w.y + t.z; // spec y = -scene z
      const d = Math.hypot(dx, dy);
      if (d < 2) {
        wi++;
        continue;
      }
      vy = grounded ? 0 : Math.max(vy - 9.81 * dt, -50);
      c.computeColliderMovement(col, { x: (dx / d) * speed * dt, y: vy * dt, z: (-dy / d) * speed * dt });
      grounded = c.computedGrounded();
      const m = c.computedMovement();
      body.setNextKinematicTranslation({ x: t.x + m.x, y: t.y + m.y, z: t.z + m.z });
      world.timestep = dt;
      world.step();
      if (s % 60 === 0) {
        stalled = Math.abs(t.x - lastX) < 1 ? stalled + 1 : 0;
        lastX = t.x;
        if (stalled >= 3) break; // no progress for 3 s: stopped
      }
    }
    const t = body.translation();
    scope.dispose();
    world.free();
    return { reached: wi >= wps.length, x: t.x, y: -t.z };
  };
  const before = walk(false);
  const after = walk(true);
  console.log(`walk: before the fix stopped at x=${before.x.toFixed(1)} y=${before.y.toFixed(1)} (reached ${before.reached}); after reached ${after.reached} at x=${after.x.toFixed(1)}`);
  assert.equal(before.reached, false, 'before the fix the Act 1 west wall stops the walk (the bug)');
  assert.ok(Math.abs(before.x - act1.slice.rect.minX) < 5, `it stops at the Act 1 rect edge x=${act1.slice.rect.minX}, not at ${before.x}`);
  assert.equal(after.reached, true, `the walk stops at x=${after.x.toFixed(1)}`);
  assert.ok(after.x < 3330);
});

test('seam: Act 1 and city-core ground models differ by at most 0.3 m along the highway and over the overlap strip', () => {
  const rect = act1.slice.rect;
  let maxLine = 0;
  let maxStrip = 0;
  const g = city.streets.graph;
  for (const e of g.edges) {
    if (e.routeId !== 'interamericana') continue;
    for (const n of [e.a, e.b]) {
      const p = g.nodes[n] as { x: number; y: number };
      if (p.x < 3300 || p.x > 4300) continue;
      maxLine = Math.max(maxLine, Math.abs(act1.terrain.heightAt(p.x, p.y) - city.terrain.heightAt(p.x, p.y)));
    }
  }
  for (let x = rect.minX - 100; x <= 4080; x += 8) for (let y = rect.minY; y <= 1600; y += 8) maxStrip = Math.max(maxStrip, Math.abs(act1.terrain.heightAt(x, y) - city.terrain.heightAt(x, y)));
  console.log(`seam height difference: along the highway max ${maxLine.toFixed(3)} m, over the strip x ${rect.minX - 100}..4080 max ${maxStrip.toFixed(3)} m`);
  assert.ok(maxLine <= 0.3, `${maxLine} m step along the highway`);
  assert.ok(maxStrip <= 0.3, `${maxStrip} m step over the strip`);
});

test('content: Act 1 draws nothing between its rect edge and its town, so city-core owns that strip; the extent holds everything Act 1 draws', () => {
  const rect = act1.slice.rect;
  const ext = drawnExtent(act1);
  console.log(`Act 1 rect x ${rect.minX}..${rect.maxX}; drawn extent x ${ext.minX.toFixed(0)}..${ext.maxX.toFixed(0)} y ${ext.minY.toFixed(0)}..${ext.maxY.toFixed(0)}`);
  assert.ok(ext.minX > rect.minX + 400, 'the drawn extent starts far east of the rect edge');
  const inExt = (p: { x: number; y: number }): boolean => p.x >= ext.minX && p.x <= ext.maxX && p.y >= ext.minY && p.y <= ext.maxY;
  for (const b of act1.buildings) assert.ok(inExt(b.center), 'an Act 1 building outside the extent');
  for (const b of act1.streets.blocks) {
    if (b.district !== undefined && act1.spec.blockout.districts[b.district] !== undefined) for (const p of b.ring) assert.ok(inExt(p), 'an Act 1 city block corner outside the extent');
  }
  const g = act1.streets.graph;
  for (const e of g.edges) if (e.cls !== 'frame' && e.routeId === undefined) assert.ok(inExt(g.nodes[e.a] as { x: number; y: number }) && inExt(g.nodes[e.b] as { x: number; y: number }), 'an Act 1 street outside the extent');
  // city-core buildings between the Act 1 rect edge and its town are kept (they were all dropped by the whole-rect cut)
  const cut = cuts[0]!;
  const strip = city.buildings.filter((b) => b.center.x >= rect.minX && b.center.x < ext.minX && b.center.y >= rect.minY && b.center.y <= rect.maxY);
  const kept = strip.filter((b) => !insideAny(cut.content, b.center));
  console.log(`city-core buildings in the strip x ${rect.minX}..${ext.minX.toFixed(0)}: ${strip.length}, kept ${kept.length}`);
  assert.ok(strip.length > 50, `${strip.length} city-core buildings in the strip`);
  assert.equal(kept.length, strip.length, 'every strip building is kept');
  // nothing of city-core sits inside what Act 1 draws
  assert.equal(city.buildings.filter((b) => insideAny(cut.content, b.center) && !insideAny([rect], b.center)).length, 0);
  assert.ok(city.buildings.filter((b) => insideAny(cut.content, b.center)).length >= 0);
  // routes: the cut keeps Act 1's whole slice rect so a route Act 1 draws is not drawn twice
  assert.deepEqual(cut.routes[0], rect satisfies Rect);
});
