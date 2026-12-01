import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { GraphSnapshot } from '../src/world/streets/planar-graph.ts';
import { findJunctions, groupApproaches, placeSignals, validateOverrides } from '../src/world/traffic-junctions.ts';
import { parseTrafficSpec, type TrafficSpec } from '../src/world/traffic-spec.ts';
import { act1World } from './act1-world.ts';

type Cls = 'avenue' | 'collector' | 'local' | 'alley' | 'frame';
const graph = (nodes: [number, number][], edges: [number, number, Cls][]): GraphSnapshot => ({
  nodes: nodes.map(([x, y], id) => ({ id, x, y, pinned: false })),
  edges: edges.map(([a, b, cls], id) => ({
    id, a, b, cls, width: cls === 'avenue' ? 14 : 8, sidewalk: 2, fixed: false,
    length: Math.hypot(nodes[a]![0] - nodes[b]![0], nodes[a]![1] - nodes[b]![1]),
  })) as GraphSnapshot['edges'],
});
const spec = parseTrafficSpec(readFileSync(join(import.meta.dirname, '..', 'specs', 'traffic', 'signals.yaml'), 'utf8'));
const withOverrides = (overrides: TrafficSpec['overrides']): TrafficSpec => ({ ...pairSpec, overrides });

// node 0 at the origin; arms E, N, W, S
const cross = graph([[0, 0], [50, 0], [0, 50], [-50, 0], [0, -50]], [[0, 1, 'avenue'], [0, 3, 'avenue'], [0, 2, 'local'], [0, 4, 'local']]);
const tee = graph([[0, 0], [50, 0], [-50, 0], [0, 50]], [[0, 1, 'avenue'], [0, 2, 'avenue'], [0, 3, 'local']]);

test('4-way cross: one junction, opposite arms share a group, main group first', () => {
  const js = findJunctions(cross);
  assert.equal(js.length, 1);
  assert.deepEqual(js[0]!.classPair, ['avenue', 'local']);
  const g = groupApproaches(js[0]!);
  assert.equal(g.length, 2);
  assert.deepEqual(g.map((x) => x.approaches.map((a) => a.cls)), [['avenue', 'avenue'], ['local', 'local']]);
  for (const grp of g) assert.ok(Math.abs(Math.abs(grp.approaches[0]!.angle - grp.approaches[1]!.angle) - Math.PI) < 1e-9);
});

test('T junction: through arms are one group, the stem another', () => {
  const [j] = findJunctions(tee);
  const g = groupApproaches(j!);
  assert.deepEqual(g.map((x) => x.approaches.length), [2, 1]);
  assert.deepEqual(g[1]!.approaches[0]!.cls, 'local');
  assert.deepEqual(j!.classPair, ['avenue', 'local']);
});

test('T junction on a skewed through road still pairs the most opposite arms', () => {
  // arms at 0, 170 and 90 degrees: 0 and 170 are the through pair
  const t = graph([[0, 0], [50, 0], [-49, 8.6], [0, 50]], [[0, 1, 'local'], [0, 2, 'local'], [0, 3, 'collector']]);
  const g = groupApproaches(findJunctions(t)[0]!);
  assert.deepEqual(g.map((x) => x.approaches.length), [1, 2], 'the collector stem outranks the local through pair');
  assert.equal(g.find((x) => x.approaches.length === 1)!.approaches[0]!.cls, 'collector');
});

test('frame-only and frame-touching nodes are not junctions', () => {
  const g = graph([[0, 0], [50, 0], [0, 50], [-50, 0]], [[0, 1, 'frame'], [0, 2, 'frame'], [0, 3, 'frame']]);
  assert.deepEqual(findJunctions(g), []);
  // a street ending on a frame line: 2 real arms + 1 frame arm is not a junction
  const h = graph([[0, 0], [50, 0], [0, 50], [-50, 0]], [[0, 1, 'local'], [0, 2, 'local'], [0, 3, 'frame']]);
  assert.deepEqual(findJunctions(h), []);
  // dead ends and straight continuations are not junctions either
  assert.deepEqual(findJunctions(graph([[0, 0], [50, 0], [-50, 0]], [[0, 1, 'local'], [0, 2, 'local']])), []);
});

test('5-arm node: one group per arm (documented fallback)', () => {
  const pts: [number, number][] = [[0, 0]];
  const edges: [number, number, Cls][] = [];
  for (let k = 0; k < 5; k++) {
    pts.push([50 * Math.cos((k * 2 * Math.PI) / 5), 50 * Math.sin((k * 2 * Math.PI) / 5)]);
    edges.push([0, k + 1, k === 0 ? 'avenue' : 'local']);
  }
  const [j] = findJunctions(graph(pts, edges));
  assert.equal(j!.approaches.length, 5);
  const g = groupApproaches(j!);
  assert.equal(g.length, 5);
  assert.ok(g.every((x) => x.approaches.length === 1));
  assert.equal(g[0]!.approaches[0]!.cls, 'avenue');
});

test('parallel edges count as one approach', () => {
  const doubled = graph([[0, 0], [50, 0], [-50, 0]], [[0, 1, 'local'], [0, 1, 'local'], [0, 2, 'local']]);
  assert.deepEqual(findJunctions(doubled), []);
  const withStem = graph([[0, 0], [50, 0], [-50, 0], [0, 50]], [[0, 1, 'local'], [0, 1, 'local'], [0, 2, 'local'], [0, 3, 'local']]);
  const [j] = findJunctions(withStem);
  assert.equal(j!.approaches.length, 3);
  assert.deepEqual(j!.approaches.map((a) => a.edgeIds.length).sort(), [1, 1, 2]);
});

// Class-pair mode (no `priority` section): the rules alone place the signals. Priority mode is tests/traffic-priority.test.ts.
const { priority: _priority, ...pairSpec } = spec;
test('placeSignals: rules by class pair, none+crosswalk is a zebra, none+no crosswalk is skipped', () => {
  const p = placeSignals(cross, pairSpec);
  assert.deepEqual(p, [{ junctionNodeId: 0, x: 0, y: 0, plan: 'avenue_side', crosswalk: true, source: 'rule' }]);
  const zebra = placeSignals(graph([[0, 0], [50, 0], [0, 50], [-50, 0]], [[0, 1, 'collector'], [0, 2, 'collector'], [0, 3, 'collector']]), pairSpec);
  assert.deepEqual(zebra.map((s) => [s.plan, s.crosswalk]), [[null, true]]);
  assert.deepEqual(placeSignals(graph([[0, 0], [50, 0], [0, 50], [-50, 0]], [[0, 1, 'local'], [0, 2, 'local'], [0, 3, 'local']]), pairSpec), []);
});

test('placeSignals: overrides by coordinate replace plan and/or crosswalk', () => {
  const o = placeSignals(cross, withOverrides([{ at: [3, -2], tolerance: 5, plan: 'cross_two_phase', crosswalk: false }]));
  assert.deepEqual(o.map((s) => [s.plan, s.crosswalk, s.source]), [['cross_two_phase', false, 'override']]);
  assert.deepEqual(placeSignals(cross, withOverrides([{ at: [0, 0], tolerance: 1, plan: null }])).map((s) => [s.plan, s.crosswalk]), [[null, true]]);
  assert.deepEqual(placeSignals(cross, withOverrides([{ at: [0, 0], tolerance: 1, plan: null, crosswalk: false }])), []);
  // an override can add a signal where no rule applies
  const locals = graph([[0, 0], [50, 0], [0, 50], [-50, 0]], [[0, 1, 'local'], [0, 2, 'local'], [0, 3, 'local']]);
  assert.equal(placeSignals(locals, withOverrides([{ at: [0, 0], tolerance: 1, plan: 'cross_two_phase' }]))[0]!.plan, 'cross_two_phase');
});

test('validateOverrides: an orphan override and two overrides on one junction are problems', () => {
  assert.deepEqual(validateOverrides(cross, withOverrides([{ at: [1, 1], tolerance: 5, crosswalk: true }])), []);
  const orphan = validateOverrides(cross, withOverrides([{ at: [400, 400], tolerance: 5, crosswalk: true }]));
  assert.equal(orphan.length, 1);
  assert.match(orphan[0]!, /overrides\[0\]: no junction within 5 m/);
  const edge = validateOverrides(cross, withOverrides([{ at: [6, 0], tolerance: 5, crosswalk: true }]));
  assert.equal(edge.length, 1, 'just outside the tolerance is an orphan');
  const dup = validateOverrides(cross, withOverrides([
    { at: [0, 0], tolerance: 5, crosswalk: true },
    { at: [2, 2], tolerance: 5, plan: null },
  ]));
  assert.equal(dup.length, 1);
  assert.match(dup[0]!, /overrides\[1\]: same junction/);
});

test('real Act 1 graph: junctions exist, signals sit on real non-frame degree>=3 nodes, deterministic', () => {
  const g = act1World().streets.graph;
  const js = findJunctions(g);
  assert.ok(js.length > 0);
  const placed = placeSignals(g, spec);
  assert.ok(placed.length > 0, 'the shipped rules place at least one signal');
  const real = new Map<number, number>();
  for (const e of g.edges) {
    if (e.cls === 'frame' || e.a === e.b) continue;
    for (const n of [e.a, e.b]) real.set(n, (real.get(n) ?? 0) + 1);
  }
  for (const s of placed) {
    assert.ok((real.get(s.junctionNodeId) ?? 0) >= 3, `signal on node ${s.junctionNodeId} has < 3 non-frame edges`);
    const n = g.nodes[s.junctionNodeId]!;
    assert.deepEqual([s.x, s.y], [n.x, n.y]);
  }
  assert.deepEqual(placed.map((s) => s.junctionNodeId), [...placed.map((s) => s.junctionNodeId)].sort((a, b) => a - b));
  assert.deepEqual(placeSignals(act1World().streets.graph, spec), placed);
  assert.deepEqual(validateOverrides(g, spec), []);
  console.log(`# Act 1: ${js.length} junctions, ${placed.length} placed signals (${placed.filter((s) => s.plan).length} with a plan)`);
});
