// Street lamps on the real streets (Act 1 and the sectors), as world-view places them: on land, never on a carriageway, never inside
// a building footprint, within the instance budget. Pure pieces only (world-view needs WebGPU / DOM).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { streetLamps, LAMP_DEFAULTS } from '../src/sim/street-lamps.ts';
import { parseWorldWithEdits } from '../src/studio/saved.ts';
import { buildingCorners } from '../src/world/blockout.ts';
import { pointInPolygon } from '../src/world/geometry.ts';
import { generateIsthmus } from '../src/world/proc/isthmus.ts';
import { insideAny, sectorCutOf, sectorCutsFor } from '../src/world/rect-cut.ts';
import { buildWorldData, type WorldData } from '../src/world/world-data.ts';
import { KNOWN_SECTORS } from '../src/sim/launch-flags.ts';

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const yaml = read('specs/map/world.yaml');
const iso = generateIsthmus(parseWorldWithEdits(yaml, read('specs/map/procedural-edits.json')));
const act1 = buildWorldData(yaml, iso);
const sectors = KNOWN_SECTORS.map((id) => ({ id, data: buildWorldData(yaml, iso, { sector: id }) }));
const cuts = sectorCutsFor(act1, sectors);

function segDist(p: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }): number {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}
const inside = (p: { x: number; y: number }, ring: { x: number; y: number }[]): boolean => pointInPolygon(p, ring);

const cases: { id: string; data: WorldData; cut?: (typeof cuts)[number] }[] = [{ id: 'act1', data: act1 }, ...sectors.map((s, i) => ({ id: s.id, data: s.data, cut: cuts[i] }))];

for (const { id, data, cut } of cases) {
  test(`street lamps (${id}): on land, off every carriageway, outside every building, within the cap`, () => {
    const g = data.streets.graph;
    const drawn = cut ? { ...g, edges: g.edges.filter((e) => e.routeId === undefined || !insideAny(cut.routes, { x: (g.nodes[e.a]!.x + g.nodes[e.b]!.x) / 2, y: (g.nodes[e.a]!.y + g.nodes[e.b]!.y) / 2 })) } : g;
    const lamps = streetLamps(drawn).filter((p) => pointInPolygon(p, data.spec.land) && !(cut && insideAny(cut.content, p)));
    console.log(`${id}: ${lamps.length} lamps over ${drawn.edges.length} edges (cap ${LAMP_DEFAULTS.cap})`);
    assert.ok(lamps.length > 0 && lamps.length <= LAMP_DEFAULTS.cap);
    let onRoad = 0;
    let inBuilding = 0;
    const corners = data.buildings.map((b) => buildingCorners(b));
    for (const p of lamps) {
      // Not on any street's carriageway (a lamp may stand on its own street's sidewalk, never inside a street band).
      if (drawn.edges.some((e) => e.cls !== 'frame' && e.width > 0 && segDist(p, g.nodes[e.a]!, g.nodes[e.b]!) < e.width / 2 - 0.05)) onRoad++;
      if (corners.some((c) => inside(p, c))) inBuilding++;
    }
    console.log(`${id}: ${onRoad} lamps on a carriageway of a crossing / nearby street, ${inBuilding} inside a building footprint`);
    assert.equal(onRoad, 0, `${onRoad} lamps on a carriageway`);
    assert.equal(inBuilding, 0, `${inBuilding} lamps inside a building`);
  });
}
