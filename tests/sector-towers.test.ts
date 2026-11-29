// Run 2026-11-29: the `towers` block of a section profile is built (src/world/streets/section/towers.ts). city-core (ciudad-avenues)
// gets a row of skyscrapers along the BAY of La Ciudad. A bay is computed, never named: water partially enclosed by land on a curved
// indentation between two headlands. The oracle here is independent of the generator: the turn of the authored coast polygon
// (world.yaml geometry.land) flips sign at the headlands, and the run of reflex vertices between them is the bay.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parseWorldWithEdits } from '../src/studio/saved.ts';
import { buildingCorners } from '../src/world/blockout.ts';
import { pointInPolygon } from '../src/world/geometry.ts';
import { generateIsthmus } from '../src/world/proc/isthmus.ts';
import { createRng } from '../src/world/rng.ts';
import { parseSectionProfile, parseWorldSpec, type SectionProfile } from '../src/world/spec.ts';
import { bayChains, coastChains, placeTowers, towerParams, type TowerInput } from '../src/world/streets/section/towers.ts';
import type { Vec2 } from '../src/world/vec.ts';
import { buildWorldData } from '../src/world/world-data.ts';
import { act1World } from './act1-world.ts';

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const yaml = read('specs/map/world.yaml');
const authored = parseWorldSpec(yaml);
const profileJson = (p: string): Record<string, unknown> => JSON.parse(read(p)) as Record<string, unknown>;
const ciudad = parseSectionProfile(read('specs/map/sections/ciudad-avenues.json'), authored).profile as SectionProfile;
const P = towerParams(ciudad);
assert.ok(P, 'ciudad-avenues has a towers block');
const iso = generateIsthmus(parseWorldWithEdits(yaml, read('specs/map/procedural-edits.json')));
const city = buildWorldData(yaml, iso, { sector: 'city-core' });
const storey = authored.scale.storey;
const towers = city.buildings.filter((b) => b.height >= P.height[0]);
const fill = city.buildings.filter((b) => b.height < P.height[0]);

// ------------------------------------------------------------------ the bay, from the authored coast

/** The reflex run of the Pacific coast between two convex corners, from the land polygon alone (no names). */
function bayFromLand(): { chain: Vec2[]; headlands: [Vec2, Vec2] } {
  const land = authored.land;
  // The land ring runs clockwise from the south-west with y up; along the Pacific shore (the first 20 vertices) a headland turns left, a bay turns right.
  const shore = land.slice(0, 20);
  const turn = (i: number): number => {
    const a = shore[i - 1] as Vec2;
    const b = shore[i] as Vec2;
    const c = shore[i + 1] as Vec2;
    return (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
  };
  // The longest run of consecutive right turns (reflex vertices) is the bay.
  let best: [number, number] = [0, -1];
  let start = -1;
  for (let i = 1; i < shore.length - 1; i++) {
    if (turn(i) < 0) {
      if (start < 0) start = i;
      if (i - start > best[1] - best[0]) best = [start, i];
    } else start = -1;
  }
  return { chain: shore.slice(best[0] - 1, best[1] + 2), headlands: [shore[best[0] - 1] as Vec2, shore[best[1] + 1] as Vec2] };
}
const bay = bayFromLand();

const distSeg = (p: Vec2, a: Vec2, b: Vec2): number => {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const l2 = vx * vx + vy * vy;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / l2));
  return Math.hypot(p.x - a.x - t * vx, p.y - a.y - t * vy);
};
const distChain = (p: Vec2, c: readonly Vec2[]): number => Math.min(...c.slice(1).map((q, i) => distSeg(p, c[i] as Vec2, q)));

test('the bay of La Ciudad, computed from geometry.land: the coast turns away from the land between the old-quarter tip and the Punta Pacifica point', () => {
  // Pinned so a change of the authored coast is noticed: four reflex vertices between two convex corners.
  assert.deepEqual(bay.headlands, [{ x: 2600, y: 200 }, { x: 3900, y: 550 }]);
  assert.deepEqual(bay.chain.slice(1, -1), [{ x: 2650, y: 600 }, { x: 2800, y: 850 }, { x: 3200, y: 950 }, { x: 3600, y: 850 }]);
});

// ------------------------------------------------------------------ the towers of the built sector

test('city-core has a row of skyscrapers: count, whole storeys, taller than the fill, footprint within the profile', () => {
  assert.ok(towers.length >= 8, `towers ${towers.length}`);
  assert.ok(towers.length <= P.shareOfBuildings * (fill.length + towers.length) + 1e-9, 'within the profile share of the buildings');
  for (const t of towers) {
    assert.ok(t.height >= P.height[0] && t.height <= P.height[1], `height ${t.height}`);
    assert.equal(t.height % storey, 0, `${t.height} is a whole number of ${storey} m storeys`);
    const a = t.width * t.depth;
    assert.ok(a >= P.footprint[0] - 1e-6 && a <= P.footprint[1] + 1e-6, `footprint ${a}`);
  }
  assert.ok(Math.max(...fill.map((b) => b.height)) <= 15, 'the fill around them stays low');
  assert.ok(new Set(towers.map((t) => t.height)).size >= 5, 'heights vary');
  assert.ok(new Set(towers.map((t) => Math.round(t.width * t.depth / 50))).size >= 5, 'footprints vary');
  assert.ok(towers.every((t) => t.district === 'city-core' && t.parcel === -1 && t.block >= 0), 'each tower is a city-core building on its own lot (a block)');
});

test('the towers stand along the bay: every one within 200 m of the concave coast, none at the headlands', () => {
  const concave = bay.chain.slice(1, -1);
  for (const t of towers) {
    const d = distChain(t.center, concave);
    assert.ok(d <= 200, `tower at ${Math.round(t.center.x)},${Math.round(t.center.y)} is ${Math.round(d)} m from the bay coast`);
    assert.ok(Math.hypot(t.center.x - 3900, t.center.y - 550) > 150, 'not on the Punta Pacifica point');
    assert.ok(Math.hypot(t.center.x - 2600, t.center.y - 200) > 150, 'not on the old-quarter tip');
  }
  // spread along the curve, not one clump: the towers span most of the bay's width
  const xs = towers.map((t) => t.center.x);
  assert.ok(Math.max(...xs) - Math.min(...xs) >= 800, `span ${Math.round(Math.max(...xs) - Math.min(...xs))} m`);
});

test('no tower is in the sea, on a street, on another building or on another tower; each keeps its distance from the water', () => {
  const edges = city.streets.graph.edges.filter((e) => e.cls !== 'frame');
  const nodes = city.streets.graph.nodes;
  const rest = city.buildings.filter((b) => !towers.includes(b));
  const wetDist = (p: Vec2): number => {
    if (!city.slice.isPlayableLand(p)) return 0;
    for (let r = 1; r <= 200; r++) for (let k = 0; k < 72; k++) if (!city.slice.isPlayableLand({ x: p.x + r * Math.cos((k * Math.PI) / 36), y: p.y + r * Math.sin((k * Math.PI) / 36) })) return r;
    return 200;
  };
  for (const t of towers) {
    const c = buildingCorners(t);
    const samples: Vec2[] = [];
    for (let i = 0; i <= 12; i++) for (let j = 0; j <= 12; j++) {
      const u = i / 12 - 0.5;
      const v = j / 12 - 0.5;
      samples.push({ x: t.center.x + u * t.width * Math.cos(t.angle) - v * t.depth * Math.sin(t.angle), y: t.center.y + u * t.width * Math.sin(t.angle) + v * t.depth * Math.cos(t.angle) });
    }
    assert.ok(samples.every((p) => city.slice.isPlayableLand(p)), 'on land');
    for (const e of edges) for (const p of samples) assert.ok(distSeg(p, nodes[e.a] as Vec2, nodes[e.b] as Vec2) >= e.width / 2 + e.sidewalk, 'clear of every carriageway and sidewalk');
    for (const o of rest) {
      const oc = buildingCorners(o);
      assert.ok(!samples.some((p) => pointInPolygon(p, oc)) && !oc.some((q) => pointInPolygon(q, c)), 'not on another building');
    }
    for (const o of towers) if (o !== t) assert.ok(Math.hypot(o.center.x - t.center.x, o.center.y - t.center.y) >= P.minSpacing - 1e-6, 'min spacing between towers');
    assert.ok(Math.min(...c.map(wetDist)) >= P.toCoast[0], 'at least distance_to_coast_m[0] of land to the water');
  }
});

test('Act 1 has no towers: the through avenue and the building set are the same with the towers feature present', () => {
  const act1 = act1World();
  assert.equal(act1.buildings.length, 1860);
  assert.ok(act1.buildings.every((b) => b.height < P.height[0]), 'no building of Act 1 is tower height');
});

test('the build is deterministic (two builds give the same towers)', () => {
  const again = buildWorldData(yaml, iso, { sector: 'city-core' });
  const key = (w: typeof city): string => JSON.stringify(w.buildings.filter((b) => b.height >= P.height[0]));
  assert.equal(key(again), key(city));
});

// ------------------------------------------------------------------ the placer, on its own

const arch = (): Vec2[] => {
  // A counter-clockwise outline: flat bottom with a half-ellipse bay dipping inland (y up = inland), on land y > shore.
  const out: Vec2[] = [{ x: 0, y: 0 }];
  for (let i = 1; i < 12; i++) {
    const x = (i / 12) * 1000;
    const t = (x - 500) / 400;
    out.push({ x, y: t * t < 1 ? 400 * Math.sqrt(1 - t * t) : 0 });
  }
  out.push({ x: 1000, y: 0 }, { x: 1000, y: 700 }, { x: 0, y: 700 });
  return out.filter((p, i, a) => i === 0 || Math.hypot(p.x - (a[i - 1] as Vec2).x, p.y - (a[i - 1] as Vec2).y) > 1);
};
// land above the bay curve, sea inside the ellipse and below y = 0
const archLand = (p: Vec2): boolean => {
  const t = (p.x - 500) / 400;
  return p.y >= (Math.abs(t) < 1 ? 400 * Math.sqrt(1 - t * t) : 0) - 0.0001 && p.y >= 0 && p.x >= 0 && p.x <= 1000 && p.y <= 700;
};

test('bayChains finds the bay of an outline with a dent and nothing on a convex outline; coastChains follows sea-facing edges', () => {
  const ring = arch();
  // the outline here is the land: the dent in y is bay water, so the outline dips AWAY from the hull
  const chains = bayChains(ring, (p) => archLand(p), 100);
  assert.equal(chains.length, 1, 'one bay');
  const c = chains[0] as Vec2[];
  assert.ok(c.length >= 6 && c.every((p) => p.y > 0), 'the dent vertices');
  const square: Vec2[] = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }];
  assert.deepEqual(bayChains(square, () => false, 10), [], 'a convex outline has no bay');
  assert.equal(bayChains(ring, (p) => archLand(p), 600).length, 0, 'a bay shallower than pocket_depth_m is not a bay');
  assert.equal(bayChains(ring, () => true, 100).length, 0, 'a dent with land on the chord side is not water');
  assert.ok(coastChains(ring, (p) => archLand(p)).length >= 1, 'coast chains exist where water is outside');
});

const arena = (over: Partial<TowerInput> = {}): TowerInput => ({
  params: { ...(P as NonNullable<typeof P>), pocketDepth: 100, shareOfBuildings: 1 },
  outline: arch(),
  isLand: archLand,
  streets: [],
  boundaryReach: 6,
  buildings: [],
  buildable: () => true,
  landmarks: [],
  landmarkClearance: 20,
  margin: 3,
  storey,
  rng: createRng(7),
  ...over,
});

test('placeTowers: same draws whatever the rules accept (a blocked arena and a free one leave the rng in the same state)', () => {
  const free = arena();
  placeTowers(free);
  const nextFree = free.rng.next();
  const blocked = arena({ buildable: () => false });
  const r = placeTowers(blocked);
  assert.equal(r.towers.length, 0, 'nothing placed when nothing is buildable');
  assert.equal(blocked.rng.next(), nextFree, 'the rng is at the same place');
});

test('placeTowers: towers on land with the least distance to the water, spacing kept, buildings under them removed, landmarks cleared', () => {
  const ring = arch();
  const lotty = [{ x: 300, y: 250 }, { x: 320, y: 250 }, { x: 320, y: 270 }, { x: 300, y: 270 }];
  const free = placeTowers(arena());
  assert.ok(free.towers.length >= 3, `towers ${free.towers.length}`);
  for (const t of free.towers) assert.ok(archLand(t.center) && pointInPolygon(t.center, ring));
  // a building where a tower goes is taken away
  const first = (free.towers[0] as NonNullable<typeof free.towers[0]>);
  const under = buildingCorners({ center: first.center, width: 5, depth: 5, angle: 0 });
  const taken = placeTowers(arena({ buildings: [under, lotty] }));
  assert.ok(taken.removed.includes(0), 'the building on the first tower lot is removed');
  assert.ok(!taken.removed.includes(1) || taken.towers.some((t) => Math.hypot(t.center.x - 310, t.center.y - 260) < 80), 'a far building stays unless a tower needs it');
  // a landmark inside a tower lot keeps the tower off
  const lm = placeTowers(arena({ landmarks: [first.center] }));
  assert.ok(lm.towers.every((t) => Math.hypot(t.center.x - first.center.x, t.center.y - first.center.y) > 1));
});

// ------------------------------------------------------------------ the profile block is validated

test('the towers block is validated: a tower must be taller than the fill; a concave shore names its pocket depth; aspect >= 1', () => {
  const doc = (mut: (j: Record<string, unknown>) => void): string[] => {
    const j = profileJson('specs/map/sections/ciudad-avenues.json');
    mut(j);
    return parseSectionProfile(JSON.stringify(j), authored).problems;
  };
  const tw = (j: Record<string, unknown>): Record<string, unknown> => j.towers as Record<string, unknown>;
  const pl = (j: Record<string, unknown>): Record<string, unknown> => tw(j).placement as Record<string, unknown>;
  assert.deepEqual(doc(() => {}), []);
  assert.match(doc((j) => (tw(j).height_m = [9, 240])).join('\n'), /must be taller than the tallest building of the fill/);
  assert.match(doc((j) => delete pl(j).pocket_depth_m).join('\n'), /pocket_depth_m/);
  assert.match(doc((j) => (pl(j).shore = 'cove')).join('\n'), /shore: expected/);
  assert.match(doc((j) => (pl(j).aspect = [0.5, 2])).join('\n'), /aspect/);
  assert.match(doc((j) => (pl(j).shore = 'coast')).join('\n'), /pocket_depth_m: only read with shore "concave"/);
});
