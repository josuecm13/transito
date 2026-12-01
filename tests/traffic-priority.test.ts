// Priority and control (specs/traffic/README.md "Prioridad y control"): roots are main roads, class ranks the rest, demand and class decide the
// control. Synthetic junctions pin each rule; the real worlds (Act 1 and the Colón sector, whose road is the second root) pin the seam
// (`routeId` survives into a sector's graph) and the totality of the labels.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { GraphSnapshot } from '../src/world/streets/planar-graph.ts';
import { classifyJunctions } from '../src/world/traffic-priority.ts';
import { parseTrafficSpec } from '../src/world/traffic-spec.ts';
import { parseWorldWithEdits } from '../src/studio/saved.ts';
import { generateIsthmus } from '../src/world/proc/isthmus.ts';
import { buildWorldData } from '../src/world/world-data.ts';

type Cls = 'avenue' | 'collector' | 'local' | 'alley';
type E = [number, number, Cls] | [number, number, Cls, string];
const graph = (nodes: [number, number][], edges: E[]): GraphSnapshot => ({
  nodes: nodes.map(([x, y], id) => ({ id, x, y, pinned: false })),
  edges: edges.map(([a, b, cls, routeId], id) => ({
    id, a, b, cls, width: cls === 'avenue' ? 14 : 8, sidewalk: 2, fixed: false, ...(routeId ? { routeId } : {}),
    length: Math.hypot(nodes[a]![0] - nodes[b]![0], nodes[a]![1] - nodes[b]![1]),
  })) as GraphSnapshot['edges'],
});
const read = (p: string): string => readFileSync(join(import.meta.dirname, '..', p), 'utf8');
const spec = parseTrafficSpec(read('specs/traffic/signals.yaml'));
const plus = [[0, 0], [50, 0], [0, 50], [-50, 0], [0, -50]] as [number, number][]; // arms E, N, W, S
const tee = [[0, 0], [50, 0], [-50, 0], [0, 50]] as [number, number][]; // arms E, W, N
const only = (g: GraphSnapshot) => {
  const c = classifyJunctions(g, spec);
  assert.equal(c.length, 1);
  return c[0]!;
};
const labelsOf = (c: ReturnType<typeof only>): string[] => c.approaches.map((a) => a.label);

test('a root route wins over an equal-class road, and its arms are through', () => {
  // two collectors cross; the east-west one is the Interamericana: it is major, the north-south one stops
  const c = only(graph(plus, [[0, 1, 'collector', 'interamericana'], [0, 3, 'collector', 'interamericana'], [0, 2, 'collector'], [0, 4, 'collector']]));
  assert.equal(c.majorIsRoot, true);
  assert.equal(c.control, 'stop');
  const byAngle = new Map(c.approaches.map((a) => [Math.round((a.angle * 180) / Math.PI), a.label]));
  assert.deepEqual([byAngle.get(0), byAngle.get(180), byAngle.get(90), byAngle.get(-90)], ['through', 'through', 'stop', 'stop']);
});

test('equal classes, no root: a 4-way is an all-way stop; a T stem only stops', () => {
  assert.equal(only(graph(plus, [[0, 1, 'collector'], [0, 3, 'collector'], [0, 2, 'collector'], [0, 4, 'collector']])).control, 'all-way-stop');
  const t = only(graph(tee, [[0, 1, 'collector'], [0, 2, 'collector'], [0, 3, 'collector']]));
  assert.equal(t.control, 'stop');
  assert.deepEqual(labelsOf(t).sort(), ['stop', 'through', 'through']);
});

test('yield: a lone collector arm one class below an avenue yields; a local arm two classes below stops', () => {
  assert.equal(only(graph(tee, [[0, 1, 'avenue'], [0, 2, 'avenue'], [0, 3, 'collector']])).control, 'signal'); // minor >= signal_min_class
  assert.equal(only(graph(tee, [[0, 1, 'collector'], [0, 2, 'collector'], [0, 3, 'local']])).control, 'yield');
  assert.equal(only(graph(tee, [[0, 1, 'collector'], [0, 2, 'collector'], [0, 3, 'alley']])).control, 'stop');
});

test('signals: the root is signalled down to local streets, other avenues only down to collectors; local-local is free', () => {
  assert.equal(only(graph(tee, [[0, 1, 'avenue', 'interamericana'], [0, 2, 'avenue', 'interamericana'], [0, 3, 'local']])).control, 'signal');
  assert.equal(only(graph(tee, [[0, 1, 'avenue'], [0, 2, 'avenue'], [0, 3, 'local']])).control, 'stop');
  const free = only(graph(plus, [[0, 1, 'local'], [0, 3, 'local'], [0, 2, 'local'], [0, 4, 'local']]));
  assert.equal(free.control, 'none');
  assert.ok(labelsOf(free).every((l) => l === 'free'));
});

test('a component the roots do not reach: the class ranks it, and no road there counts as a declared root', () => {
  const c = only(graph(tee, [[0, 1, 'collector'], [0, 2, 'collector'], [0, 3, 'local']]));
  assert.equal(c.majorIsRoot, false);
  assert.equal(c.majorClass, 'collector');
});

test('minimum spacing: of two signals closer than min_signal_spacing only the stronger keeps its light, the other stops its side street', () => {
  // the Interamericana along x with two local T stems 50 m apart (< 100 m): the first stem (lower node id) keeps the signal
  const nodes: [number, number][] = [[-60, 0], [0, 0], [50, 0], [110, 0], [0, 50], [50, 50]];
  const near = classifyJunctions(graph(nodes, [[0, 1, 'avenue', 'interamericana'], [1, 2, 'avenue', 'interamericana'], [2, 3, 'avenue', 'interamericana'], [1, 4, 'local'], [2, 5, 'local']]), spec);
  assert.deepEqual(near.map((c) => [c.nodeId, c.control]), [[1, 'signal'], [2, 'stop']]);
  const demoted = near[1]!;
  assert.deepEqual(demoted.approaches.map((a) => a.label).sort(), ['stop', 'through', 'through'], 'the root stays through, the stem stops');
  // 150 m apart (>= 100 m): both keep their signal
  const far = classifyJunctions(graph([[-60, 0], [0, 0], [150, 0], [210, 0], [0, 50], [150, 50]], [[0, 1, 'avenue', 'interamericana'], [1, 2, 'avenue', 'interamericana'], [2, 3, 'avenue', 'interamericana'], [1, 4, 'local'], [2, 5, 'local']]), spec);
  assert.deepEqual(far.map((c) => c.control), ['signal', 'signal']);
});

test('real Act 1 and Colón: every junction decided, each approach labeled, the roots really are roots', () => {
  const yaml = read('specs/map/world.yaml');
  const iso = generateIsthmus(parseWorldWithEdits(yaml, read('specs/map/procedural-edits.json')));
  for (const [id, data] of [['act1', buildWorldData(yaml, iso)], ['colon', buildWorldData(yaml, iso, { sector: 'colon' })]] as const) {
    const g = data.streets.graph;
    const a = classifyJunctions(g, spec);
    assert.deepEqual(a, classifyJunctions(g, spec), `${id}: deterministic`);
    assert.ok(a.length > 50, `${id}: junctions`);
    for (const c of a) {
      assert.ok(c.approaches.length >= 3 && c.approaches.every((x) => x.label), `${id} node ${c.nodeId}: all approaches labeled`);
      if (c.control === 'stop' || c.control === 'yield') {
        assert.ok(c.approaches.some((x) => x.label === 'through') && c.approaches.some((x) => x.label !== 'through'), `${id} node ${c.nodeId}: a through road and a minor road`);
      }
    }
    const roots = new Set(spec.priority!.roots);
    const rootEdges = g.edges.filter((e) => e.routeId !== undefined && roots.has(e.routeId)).length;
    assert.ok(rootEdges > 0, `${id}: carries a root route id (${[...roots].join(', ')})`);
    assert.ok(a.some((c) => c.majorIsRoot && c.majorClass === 'avenue'), `${id}: some junction has a root as its major road`);
    const sig = a.filter((c) => c.control === 'signal');
    for (const p of sig) for (const q of sig) if (p.nodeId < q.nodeId) assert.ok(Math.hypot(p.x - q.x, p.y - q.y) >= spec.priority!.minSignalSpacing, `${id}: signals ${p.nodeId} and ${q.nodeId} are closer than the minimum spacing`);
  }
});
