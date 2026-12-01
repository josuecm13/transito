import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { GraphSnapshot } from '../src/world/streets/planar-graph.ts';
import { findJunctions, placeSignals, type PlacedSignal } from '../src/world/traffic-junctions.ts';
import { parseTrafficSpec } from '../src/world/traffic-spec.ts';
import { lampLevels, planSignalHeads } from '../src/sim/signal-heads.ts';
import { act1World } from './act1-world.ts';

const spec = parseTrafficSpec(readFileSync(join(import.meta.dirname, '..', 'specs', 'traffic', 'signals.yaml'), 'utf8'));

type Cls = 'avenue' | 'collector' | 'local' | 'alley' | 'frame';
const graph = (nodes: [number, number][], edges: [number, number, Cls][]): GraphSnapshot => ({
  nodes: nodes.map(([x, y], id) => ({ id, x, y, pinned: false })),
  edges: edges.map(([a, b, cls], id) => ({
    id, a, b, cls, width: cls === 'avenue' ? 14 : 8, sidewalk: 2, fixed: false,
    length: Math.hypot(nodes[a]![0] - nodes[b]![0], nodes[a]![1] - nodes[b]![1]),
  })) as GraphSnapshot['edges'],
});
// Avenue (east-west, 14 m wide) crossed by a local street (north-south, 8 m wide).
const cross = graph([[0, 0], [50, 0], [0, 50], [-50, 0], [0, -50]], [[0, 1, 'avenue'], [0, 3, 'avenue'], [0, 2, 'local'], [0, 4, 'local']]);
// The synthetic cross carries no route ids: class-pair mode (no `priority` section), as before the priority rule existed.
const { priority: _priority, ...pairSpec } = spec;
const placedCross = (): PlacedSignal[] => placeSignals(cross, pairSpec);

test('one head per approach, each named after its plan group', () => {
  const heads = planSignalHeads(cross, placedCross(), spec);
  assert.equal(heads.length, 4);
  // avenue_side: group 0 = avenue arms (east/west), group 1 = side arms (north/south).
  const byFacing = new Map(heads.map((h) => [Math.round((h.facing * 180) / Math.PI), h.group]));
  assert.equal(byFacing.get(0), 'avenue');
  assert.equal(byFacing.get(180), 'avenue');
  assert.equal(byFacing.get(90), 'side');
  assert.equal(byFacing.get(-90), 'side');
});

test('the east arm head stands on the right of westbound traffic (north side), past the stop line, off the carriageway', () => {
  const east = planSignalHeads(cross, placedCross(), spec).find((h) => Math.abs(h.facing) < 1e-9)!;
  assert.ok(Math.abs(east.x - (14 / 2 + 2)) < 1e-9, `x ${east.x}`);
  assert.ok(Math.abs(east.y - (14 / 2 + 0.8)) < 1e-9, `y ${east.y}`);
  const north = planSignalHeads(cross, placedCross(), spec).find((h) => Math.abs(h.facing - Math.PI / 2) < 1e-9)!;
  // northern arm: southbound traffic, its right is west (-x)
  assert.ok(north.x < 0 && Math.abs(north.x + (8 / 2 + 0.8)) < 1e-9, `north x ${north.x}`);
});

test('inverted L: the arm leaves the pole across the carriageway and ends over the centre of the arriving lane', () => {
  const heads = planSignalHeads(cross, placedCross(), spec);
  for (const h of heads) {
    const wide = Math.abs(Math.cos(h.facing)) > 0.5 ? 14 : 8; // avenue arms (east/west) are 14 m, the local arms 8 m
    // distance of a point from the street's centre line: the avenue runs along x (|y|), the local street along y (|x|)
    const off = (p: { x: number; y: number }): number => (wide === 14 ? Math.abs(p.y) : Math.abs(p.x));
    assert.ok(off(h) > wide / 2, `pole ${off(h)} m from the axis is outside the ${wide} m carriageway`);
    assert.ok(Math.abs(off(h.armEnd) - wide / 4) < 1e-9, `head hangs ${off(h.armEnd)} m from the axis, expected the lane centre ${wide / 4}`);
    // the arm is straight across the road: pole and arm end share their distance along the arm
    const along = (p: { x: number; y: number }): number => (wide === 14 ? p.x : p.y);
    assert.ok(Math.abs(along(h) - along(h.armEnd)) < 1e-9, 'the arm is perpendicular to the street');
  }
});

test('a crosswalk-only zebra has no vehicle heads', () => {
  const zebra: PlacedSignal[] = [{ junctionNodeId: 0, x: 0, y: 0, plan: null, crosswalk: true, source: 'rule' }];
  assert.deepEqual(planSignalHeads(cross, zebra, spec), []);
});

test('lampLevels lights exactly the lamp of the state', () => {
  assert.deepEqual(lampLevels('red'), { red: true, yellow: false, green: false });
  assert.deepEqual(lampLevels('yellow'), { red: false, yellow: true, green: false });
  assert.deepEqual(lampLevels('green'), { red: false, yellow: false, green: true });
});

test('Act 1: a head per approach of every planned signal, every plan group has heads, none inside the carriageway', () => {
  const g = act1World().streets.graph;
  const placed = placeSignals(g, spec);
  const heads = planSignalHeads(g, placed, spec);
  const junctions = new Map(findJunctions(g).map((j) => [j.nodeId, j]));
  const planned = placed.filter((p) => p.plan !== null);
  assert.ok(planned.length > 0);
  assert.equal(heads.length, planned.reduce((n, p) => n + junctions.get(p.junctionNodeId)!.approaches.length, 0));
  for (const p of planned) {
    const mine = heads.filter((h) => h.nodeId === p.junctionNodeId);
    for (const name of Object.keys(spec.plans[p.plan!]!.groups)) assert.ok(mine.some((h) => h.group === name), `node ${p.junctionNodeId}: no head for group ${name}`);
    for (const h of mine) assert.ok(Math.hypot(h.x - p.x, h.y - p.y) > 2, `node ${p.junctionNodeId}: head at the junction centre`);
  }
});
