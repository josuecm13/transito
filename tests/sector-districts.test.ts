// Run 2026-11-27, card D2: colon (colon-lowrise) and pacific-locks (pacific-waterfront) built as sectors next to city-core, by the
// same machinery. Per-district acceptance: one walk component, no sliver block, a closed border with 0..2 openings whose ports sit on
// the fixed route, the sector budget, determinism, the through avenue continuous across the seam with its neighbour, and Act 1 untouched.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parseWorldWithEdits } from '../src/studio/saved.ts';
import { pointInPolygon } from '../src/world/geometry.ts';
import { generateIsthmus } from '../src/world/proc/isthmus.ts';
import { loadSectionProfiles, parseWorldSpec, type SectionProfile } from '../src/world/spec.ts';
import { sectionParams } from '../src/world/streets/section/index.ts';
import type { Vec2 } from '../src/world/vec.ts';
import { buildWorldData, type WorldData } from '../src/world/world-data.ts';

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const yaml = read('specs/map/world.yaml');
const iso = generateIsthmus(parseWorldWithEdits(yaml, read('specs/map/procedural-edits.json')));
const profiles = loadSectionProfiles(parseWorldSpec(yaml), read);

const timed = (sector: string): { data: WorldData; ms: number } => {
  const t0 = performance.now();
  const data = buildWorldData(yaml, iso, { sector });
  return { data, ms: performance.now() - t0 };
};
const built = { 'city-core': timed('city-core'), colon: timed('colon'), 'pacific-locks': timed('pacific-locks') };
const act1 = buildWorldData(yaml, iso);
/** The graph snaps and simplifies the boundary road, so it can sit a few metres off the smooth outline (3.9 m measured); a missing edge is tens of metres. */
const ROAD_TOL = 5;
const NEW = [
  { id: 'colon', profile: 'colon-lowrise' },
  { id: 'pacific-locks', profile: 'pacific-waterfront' },
] as const;

const walkComponents = (w: WorldData['walkGraph']): number => {
  const seen = new Array<boolean>(w.nodes.length).fill(false);
  let n = 0;
  for (let s = 0; s < w.nodes.length; s++) {
    if (seen[s]) continue;
    n++;
    seen[s] = true;
    const st = [s];
    while (st.length) {
      const u = st.pop() as number;
      for (const e of w.adjacency[u] as number[]) {
        const ed = w.edges[e] as { a: number; b: number };
        const v = ed.a === u ? ed.b : ed.a;
        if (!seen[v]) {
          seen[v] = true;
          st.push(v);
        }
      }
    }
  }
  return n;
};
const fnv = (s: string): string => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(16);
};
const quantized = (o: unknown): string => JSON.stringify(o, (_k, v) => (typeof v === 'number' ? Math.round(v * 1e4) / 1e4 : ArrayBuffer.isView(v) ? undefined : v));
/** Distance from `p` to the segment a-b. */
const distSeg = (p: Vec2, a: Vec2, b: Vec2): number => {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const t = dx === 0 && dy === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(a.x + dx * t - p.x, a.y + dy * t - p.y);
};
const distToEdges = (w: WorldData, p: Vec2, pick: (e: WorldData['streets']['graph']['edges'][number]) => boolean): number => {
  let best = Infinity;
  for (const e of w.streets.graph.edges) if (pick(e)) best = Math.min(best, distSeg(p, w.streets.graph.nodes[e.a] as Vec2, w.streets.graph.nodes[e.b] as Vec2));
  return best;
};

test('Act 1 with the three sector profiles bound: 790 edges / 117 blocks / 1860 buildings, the two hashes, one walk component', () => {
  assert.deepEqual(Object.keys(parseWorldSpec(yaml).sectionProfiles ?? {}).sort(), ['ciudad-avenues', 'colon-lowrise', 'el-corredor', 'pacific-waterfront']);
  assert.equal(act1.streets.graph.edges.length, 790);
  assert.equal(act1.streets.blocks.length, 117);
  assert.equal(act1.buildings.length, 1860);
  assert.equal(fnv(quantized(act1.streets.graph.edges)), 'e8e0633c', 'street hash');
  assert.equal(fnv(quantized(act1.buildings)), 'd746d181', 'building hash');
  assert.equal(act1.streets.sections?.length, 1, 'Act 1 builds only El Corredor');
  assert.equal(walkComponents(act1.walkGraph), 1);
});

for (const { id, profile } of NEW) {
  const { data: d, ms } = built[id];
  const prof = profiles[profile] as SectionProfile;
  const section = (d.streets.sections ?? [])[0];

  test(`${id}: one section from ${profile}, the walk graph is exactly one component after the prune`, () => {
    assert.equal(d.streets.sections?.length, 1);
    assert.equal(section!.id, profile);
    assert.equal(section!.district, id);
    assert.equal(walkComponents(d.walkGraph), 1, 'walk graph is exactly one component');
    assert.ok(d.walkGraph.nodes.length > 100, 'there is a walk graph at all');
  });

  test(`${id}: no block under 100 m2 in the district (medians included), none anywhere that is not a median strip`, () => {
    const mine = d.streets.blocks.filter((b) => b.district === id);
    assert.ok(mine.length > 40, `${mine.length} blocks of the district`);
    assert.equal(mine.filter((b) => b.area < 100).length, 0, `district blocks under 100 m2: ${mine.filter((b) => b.area < 100).map((b) => Math.round(b.area))}`);
    assert.equal(d.streets.blocks.filter((b) => b.area < 100 && !b.isMedian).length, 0, 'a non-median block under 100 m2');
  });

  test(`${id}: the border is a closed road with 0..2 openings in all, every port is on the fixed route (same class, width, heading)`, () => {
    const { min, max } = prof.boundary.openings;
    // the profile's openings count every road that leaves the section: the fixed routes that cross the border and the ones the generator drew
    assert.ok(max <= 2, 'a border has at most 2 openings');
    assert.ok(section!.ports.length >= min && section!.ports.length <= max, `${section!.ports.length} openings (${section!.ports.filter((p) => !p.through).length} drawn), profile allows ${min}..${max}`);
    // closed: every 6 m of the outline is on a road (the boundary class, or the fixed route where it crosses), within ROAD_TOL
    const o = section!.outline;
    let gaps = 0;
    let probes = 0;
    for (let i = 0; i < o.length; i++) {
      const a = o[i] as Vec2;
      const b = o[(i + 1) % o.length] as Vec2;
      const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 6));
      for (let k = 0; k < n; k++) {
        const p = { x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n };
        probes++;
        if (distToEdges(d, p, () => true) > ROAD_TOL) gaps++;
      }
    }
    assert.ok(probes > 100);
    assert.equal(gaps, 0, `${gaps} of ${probes} outline probes have no road`);
    // each through port is a point of a fixed route with its class and width
    for (const p of section!.ports.filter((q) => q.through)) {
      let best: { d: number; w: number; cls: string } | undefined;
      for (const e of d.streets.graph.edges) {
        if (!e.routeId) continue;
        const dd = distSeg(p.crossing, d.streets.graph.nodes[e.a] as Vec2, d.streets.graph.nodes[e.b] as Vec2);
        if (!best || dd < best.d) best = { d: dd, w: e.width, cls: e.cls };
      }
      assert.ok(best && best.d < 0.5, `through port is ${best?.d} m from its route`);
      assert.equal(best!.w, p.width);
      assert.equal(best!.cls, p.cls);
    }
    assert.ok(section!.ports.length >= 1, 'the district is reachable: at least one port');
  });

  test(`${id}: sector budget (edges <= 1500, buildings <= 2500, streets + city under 1 s in node)`, () => {
    console.log(`${id}: edges=${d.streets.graph.edges.length} blocks=${d.streets.blocks.length} buildings=${d.buildings.length} build=${ms.toFixed(0)} ms`);
    assert.ok(d.streets.graph.edges.length <= 1500, `${d.streets.graph.edges.length} street edges`);
    assert.ok(d.buildings.length <= 2500, `${d.buildings.length} buildings`);
    assert.ok(ms < 1000, `${ms.toFixed(0)} ms`);
  });

  test(`${id}: deterministic, two builds are the same graph, blocks and buildings`, () => {
    const again = buildWorldData(yaml, iso, { sector: id });
    for (const k of ['streets', 'buildings'] as const) assert.equal(fnv(quantized(again[k])), fnv(quantized(d[k])), k);
    assert.equal(fnv(quantized(again.walkGraph.nodes)), fnv(quantized(d.walkGraph.nodes)));
  });

  test(`${id}: every building is inside the section outline and none is a building of Act 1`, () => {
    assert.ok(d.buildings.length > 50);
    assert.ok(d.buildings.every((b) => pointInPolygon(b.center, section!.outline)), 'a building outside the outline');
    for (const b of act1.buildings) assert.ok(!pointInPolygon(b.center, section!.outline), 'an Act 1 building inside this outline');
  });
}

test('colon-lowrise measures no avenue spacing, so no avenue layer is laid: the network is one class (local), the lone route stays', () => {
  const colon = built.colon.data;
  const params = sectionParams(profiles['colon-lowrise'] as SectionProfile);
  assert.equal(params.avenues, undefined, 'no avenue params without a spacing');
  assert.equal(params.streetClass, 'local');
  const classes = new Set(colon.streets.graph.edges.map((e) => e.cls));
  assert.ok(classes.has('avenue'), 'the fixed route is still an avenue edge');
  // every avenue-class edge is the authored route: it carries the routeId, or it is a route end piece touching a pinned node
  const g = colon.streets.graph;
  const avenues = g.edges.filter((e) => e.cls === 'avenue');
  assert.ok(avenues.length > 0);
  for (const e of avenues) assert.ok(e.routeId !== undefined || g.nodes[e.a]!.pinned || g.nodes[e.b]!.pinned, 'an avenue edge laid by the generator');
  // pacific-waterfront and ciudad-avenues do measure one
  assert.ok(sectionParams(profiles['pacific-waterfront'] as SectionProfile).avenues);
});

test('seam pacific-locks | city-core: the through avenue is continuous (both ports on the same route, the stretch between covered by the two graphs)', () => {
  const pac = built['pacific-locks'].data;
  const city = built['city-core'].data;
  const pp = (pac.streets.sections as { ports: { crossing: Vec2; at: Vec2; heading: number; through: boolean }[] }[])[0]!.ports.filter((p) => p.through);
  const cp = (city.streets.sections as { ports: { crossing: Vec2; heading: number; through: boolean }[] }[])[0]!.ports.filter((p) => p.through);
  // the port of each section that faces the other: pacific's nearest to city-core's west end, and city-core's westmost
  const a = pp.reduce((m, p) => (p.crossing.x > m.crossing.x ? p : m));
  const b = cp.reduce((m, p) => (p.crossing.x < m.crossing.x ? p : m));
  const gap = Math.hypot(b.crossing.x - a.crossing.x, b.crossing.y - a.crossing.y);
  assert.ok(gap < 400, `the two sections' ports are ${gap.toFixed(0)} m apart`);
  // headings roughly opposite (the avenue bends a little between them)
  const toB = Math.atan2(b.crossing.y - a.crossing.y, b.crossing.x - a.crossing.x);
  const off = (h: number, t: number): number => Math.abs(Math.atan2(Math.sin(h - t), Math.cos(h - t)));
  assert.ok(off(a.heading, toB) < (20 * Math.PI) / 180, `pacific port heading is ${(off(a.heading, toB) * 180) / Math.PI} deg off the line to the neighbour`);
  assert.ok(off(b.heading, toB + Math.PI) < (20 * Math.PI) / 180, `city-core port heading is ${(off(b.heading, toB + Math.PI) * 180) / Math.PI} deg off the line to the neighbour`);
  // every metre of the route between the ports is a road of one of the two graphs
  const isRoute = (e: { routeId?: string }): boolean => e.routeId === 'interamericana';
  let worst = 0;
  for (let k = 0; k <= 20; k++) {
    const p = { x: a.crossing.x + ((b.crossing.x - a.crossing.x) * k) / 20, y: a.crossing.y + ((b.crossing.y - a.crossing.y) * k) / 20 };
    worst = Math.max(worst, Math.min(distToEdges(pac, p, isRoute), distToEdges(city, p, isRoute)));
  }
  assert.ok(worst < 30, `the straight line between the ports is ${worst.toFixed(1)} m from the route at worst`);
});
