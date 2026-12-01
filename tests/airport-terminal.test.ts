// The passenger terminal is a real building in the game's world data, standing on the generated airport.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { before, test } from 'node:test';
import { parseWorldSpec } from '../src/world/spec.ts';
import { buildWorldData, type WorldData } from '../src/world/world-data.ts';
import { buildingCorners } from '../src/world/blockout.ts';
import { pointInPolygon } from '../src/world/geometry.ts';

const yaml = readFileSync(new URL('../specs/map/world.yaml', import.meta.url), 'utf8');
let data: WorldData;
before(() => {
  data = buildWorldData(yaml);
});

test('the terminal building stands inside the generated apron, as tall as the spec says', () => {
  const spec = parseWorldSpec(yaml);
  const a = data.isthmus.airport;
  const terminals = data.landmarkBuildings;
  assert.equal(terminals.length, 1, 'exactly one terminal');
  const t = terminals[0]!;
  assert.equal(t.height, spec.procedural.airport.apron.storeys * spec.scale.storey);
  assert.ok(Math.abs(t.width - spec.procedural.airport.apron.building[0]) < 1e-6, `length ${t.width}`);
  assert.ok(Math.abs(t.depth - spec.procedural.airport.apron.building[1]) < 1e-6, `depth ${t.depth}`);
  for (const c of buildingCorners(t)) assert.ok(pointInPolygon(c, a.apronRing as never), `corner ${c.x.toFixed(1)},${c.y.toFixed(1)} on the apron`);
  for (const c of buildingCorners(t)) assert.ok(pointInPolygon(c, a.field as never), 'inside the airfield');
});

test('the spec rejects a terminal without storeys', () => {
  assert.throws(() => parseWorldSpec(yaml.replace(', storeys: 4 }', ' }')), /apron\.storeys/);
});
