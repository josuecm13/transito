import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { GraphSnapshot } from '../src/world/streets/planar-graph.ts';
import { placeSignals } from '../src/world/traffic-junctions.ts';
import { parseTrafficSpec } from '../src/world/traffic-spec.ts';
import { createTrafficSim, type TrafficSimOptions, type TrafficSnapshot } from '../src/sim/traffic-sim.ts';
import { createInvariantMonitor, MAX_STORED_VIOLATIONS, type ObservedJunction } from '../src/sim/traffic-invariants.ts';
import { act1World } from './act1-world.ts';

const spec = parseTrafficSpec(readFileSync(join(import.meta.dirname, '..', 'specs', 'traffic', 'signals.yaml'), 'utf8'));
const g = (): GraphSnapshot => act1World().streets.graph;

type Cls = 'avenue' | 'collector' | 'local' | 'alley' | 'frame';
const graph = (nodes: [number, number][], edges: [number, number, Cls][]): GraphSnapshot => ({
  nodes: nodes.map(([x, y], id) => ({ id, x, y, pinned: false })),
  edges: edges.map(([a, b, cls], id) => ({
    id, a, b, cls, width: cls === 'avenue' ? 14 : 8, sidewalk: 2, fixed: false,
    length: Math.hypot(nodes[a]![0] - nodes[b]![0], nodes[a]![1] - nodes[b]![1]),
  })) as GraphSnapshot['edges'],
});
const cross = graph([[0, 0], [50, 0], [0, 50], [-50, 0], [0, -50]], [[0, 1, 'avenue'], [0, 3, 'avenue'], [0, 2, 'local'], [0, 4, 'local']]);

/** Snapshot every `every` steps. */
function trace(opts: TrafficSimOptions, seconds: number, dt: number, every = 20): TrafficSnapshot[] {
  const sim = createTrafficSim(opts);
  const out: TrafficSnapshot[] = [sim.snapshot()];
  const n = Math.round(seconds / dt);
  for (let i = 1; i <= n; i++) {
    sim.step(dt);
    if (i % every === 0) out.push(sim.snapshot());
  }
  return out;
}

/** Signal and crosswalk transitions (junction, key, new state, time). */
function timeline(seconds: number, dt: number) {
  const sim = createTrafficSim({ graph: g(), spec });
  const prev = new Map<string, string>();
  const out: { t: number; key: string; state: string }[] = [];
  const n = Math.round(seconds / dt);
  for (let i = 0; i <= n; i++) {
    if (i > 0) sim.step(dt);
    for (const j of sim.snapshot().junctions) {
      for (const [k, s] of [...Object.entries(j.signals), ...Object.entries(j.crosswalks)]) {
        const key = `${j.nodeId}:${k}`;
        if (prev.get(key) !== s) out.push({ t: sim.time, key, state: s });
        prev.set(key, s);
      }
    }
  }
  return out;
}

test('determinism: same seed gives an identical trace (Act 1, 600 s)', () => {
  const a = trace({ graph: g(), spec, seed: 11 }, 600, 0.05);
  const b = trace({ graph: g(), spec, seed: 11 }, 600, 0.05);
  assert.equal(a.length, 601);
  assert.deepEqual(a, b);
  assert.ok(a.at(-1)!.junctions.every((j) => j.served.vehicles > 0 && j.served.pedestrians > 0), 'traffic actually flowed');
});

test('determinism: a different seed gives different arrivals but the same signal states', () => {
  const a = trace({ graph: g(), spec, seed: 1 }, 600, 0.05);
  const b = trace({ graph: g(), spec, seed: 2 }, 600, 0.05);
  assert.notDeepEqual(a.map((s) => s.junctions.map((j) => j.queues)), b.map((s) => s.junctions.map((j) => j.queues)));
  assert.notDeepEqual(a.at(-1)!.junctions.map((j) => j.served), b.at(-1)!.junctions.map((j) => j.served));
  assert.deepEqual(a.map((s) => s.junctions.map((j) => j.signals)), b.map((s) => s.junctions.map((j) => j.signals)));
});

test('dt-independence: the signal timeline is the same at dt=0.05 and dt=1/60', () => {
  const a = timeline(600, 0.05);
  const b = timeline(600, 1 / 60);
  assert.ok(a.length > 7 * 2 * 7, `only ${a.length} transitions`);
  assert.equal(a.length, b.length);
  for (let i = 0; i < a.length; i++) {
    assert.equal(a[i]!.key, b[i]!.key, `transition ${i}`);
    assert.equal(a[i]!.state, b[i]!.state, `transition ${i}`);
    assert.ok(Math.abs(a[i]!.t - b[i]!.t) <= 0.05 + 1e-9, `transition ${i} (${a[i]!.key} -> ${a[i]!.state}) at ${a[i]!.t} vs ${b[i]!.t}`);
  }
});

test('pedestrians are released only during walk with every vehicle group red (observed, not via the monitor)', () => {
  const sim = createTrafficSim({ graph: g(), spec, seed: 3 });
  let prev = sim.snapshot();
  let releases = 0;
  for (let i = 0; i < 12000; i++) {
    sim.step(0.05);
    const s = sim.snapshot();
    s.junctions.forEach((j, k) => {
      const before = prev.junctions[k]!;
      if (j.served.pedestrians > before.served.pedestrians) {
        releases++;
        assert.ok(Object.values(j.crosswalks).every((c) => c === 'walk'), `release at node ${j.nodeId} t=${s.time} on ${JSON.stringify(j.crosswalks)}`);
        assert.ok(Object.values(j.signals).every((c) => c === 'red'), `release at node ${j.nodeId} t=${s.time} with ${JSON.stringify(j.signals)}`);
      }
      if (!Object.values(j.crosswalks).includes('walk')) {
        for (const [cw, n] of Object.entries(j.pedWaiting)) assert.ok(n >= before.pedWaiting[cw]!, `waiting dropped at ${cw} without walk`);
      }
    });
    prev = s;
  }
  assert.ok(releases > 50, `only ${releases} releases`);
});

test('shipped spec on Act 1: zero invariant violations, every signal cycles and serves traffic', () => {
  const sim = createTrafficSim({ graph: g(), spec });
  const { violations, violationCount, metrics } = sim.run(spec.simulation.duration);
  assert.equal(violationCount, 0, `${violationCount} violations, first: ${JSON.stringify(violations.slice(0, 5))}`);
  assert.deepEqual(violations, []);
  assert.equal(metrics.length, placeSignals(g(), spec).length);
  for (const m of metrics) {
    assert.ok(m.cycle > 0 && m.vehiclesServed > 0 && m.pedestriansServed > 0, JSON.stringify(m));
    assert.equal(m.violations, 0);
  }
});

// Monitor fires (fault injection / overrides; tests only)

test('monitor: all_red 0 is reported as gap and pedestrian-gap violations', () => {
  const { violations } = createTrafficSim({ graph: g(), spec, overrides: { allRed: 0 } }).run(300);
  const kinds = new Set(violations.map((v) => v.kind));
  assert.ok(kinds.has('gap'), [...kinds].join(','));
  assert.ok(kinds.has('ped_gap'), [...kinds].join(','));
  assert.ok(!kinds.has('overlap') && !kinds.has('walk'), [...kinds].join(','));
  const placed = new Set(placeSignals(g(), spec).map((p) => p.junctionNodeId));
  assert.ok(violations.every((v) => placed.has(v.junction) && v.time > 0));
});

test('monitor: a gap shorter than all_red by more than dt is reported; the spec minimum is required', () => {
  const short = createTrafficSim({ graph: g(), spec, overrides: { allRed: 2.9 } }).run(300, 0.05).violations;
  assert.ok(short.some((v) => v.kind === 'gap'));
  assert.deepEqual(createTrafficSim({ graph: g(), spec, overrides: { allRed: 4 } }).run(300, 0.05).violations, []);
});

test('monitor: forcing two conflicting groups green is reported as overlap at that junction and time', () => {
  const node = placeSignals(g(), spec)[0]!.junctionNodeId;
  const { violations } = createTrafficSim({ graph: g(), spec, faults: [{ kind: 'conflicting_green', from: 100, to: 110, junctions: [node] }] }).run(200);
  const overlaps = violations.filter((v) => v.kind === 'overlap');
  assert.ok(overlaps.length >= 190, `${overlaps.length} overlap records for ~200 faulted steps`);
  assert.ok(overlaps.length > 0);
  assert.ok(overlaps.every((v) => v.junction === node && v.time >= 100 && v.time < 110.05));
});

test('monitor: releasing pedestrians during a vehicle green is reported as a walk violation', () => {
  const { violations } = createTrafficSim({ graph: g(), spec, faults: [{ kind: 'walk_during_green', from: 0, to: 120 }] }).run(200);
  const walk = violations.filter((v) => v.kind === 'walk');
  assert.ok(walk.length > 0);
  assert.ok(walk.some((v) => /pedestrians released/.test(v.detail)), 'the release itself is reported, not only the walk state');
});

test('monitor unit: hand-made traces (correct gap passes, short gap and overlap fail)', () => {
  const m = createInvariantMonitor([{ id: 1, conflicts: { a: ['b'], b: ['a'] }, requiredAllRed: 3 }]);
  const obs = (a: string, b: string, cw: 'walk' | 'clear' | 'dont_walk' = 'dont_walk', rel = 0): ObservedJunction =>
    ({ signals: { a, b } as ObservedJunction['signals'], crosswalks: { c0: cw }, pedReleased: { c0: rel } });
  const seq: [number, ObservedJunction][] = [
    [1, obs('green', 'red')], [2, obs('yellow', 'red')], [3, obs('red', 'red')], [5, obs('red', 'red')], [6, obs('red', 'green')],
    [7, obs('red', 'red')], [10, obs('red', 'red', 'walk', 2)], [11, obs('red', 'red', 'clear')], [12, obs('red', 'red')], [15, obs('green', 'red')],
  ];
  for (const [t, o] of seq) m.observe(t, 1, o);
  assert.deepEqual(m.violations(), []);
  m.observe(16, 1, obs('red', 'red'));
  m.observe(17, 1, obs('red', 'green')); // 2 s after a was last seen live: gap
  m.observe(19, 1, obs('green', 'green')); // overlap, and a re-enters 2 s after b: gap
  m.observe(20, 1, obs('red', 'green', 'walk', 1)); // walk with b live, a release with b live, walk 1 s after vehicles
  assert.deepEqual(m.violations().map((v) => v.kind), ['gap', 'overlap', 'gap', 'walk', 'walk', 'ped_gap']);
  assert.deepEqual(m.violations().map((v) => v.time), [17, 19, 19, 20, 20, 20]);
});

// Class-pair mode (no `priority` section), as the synthetic graphs carry no route ids.
const { priority: _priority, ...pairSpec } = spec;
test('synthetic cross: avenue/local runs avenue_side; zebra is always walk with no vehicle queue', () => {
  const sim = createTrafficSim({ graph: cross, spec: pairSpec });
  const r = sim.run(300);
  assert.deepEqual(r.violations, []);
  assert.equal(r.metrics[0]!.plan, 'avenue_side');
  assert.deepEqual(Object.keys(sim.snapshot().junctions[0]!.queues), ['avenue', 'side']);
  assert.equal(Object.keys(sim.snapshot().junctions[0]!.crosswalks).length, 4, 'one crosswalk per arm');

  const zebraGraph = graph([[0, 0], [50, 0], [0, 50], [-50, 0]], [[0, 1, 'collector'], [0, 2, 'collector'], [0, 3, 'collector']]);
  const z = createTrafficSim({ graph: zebraGraph, spec: pairSpec });
  const zr = z.run(300);
  assert.deepEqual(zr.violations, []);
  const s = z.snapshot().junctions[0]!;
  assert.equal(s.plan, null);
  assert.deepEqual(s.queues, {});
  assert.ok(Object.values(s.crosswalks).every((c) => c === 'walk'));
  assert.ok(zr.metrics[0]!.pedestriansServed > 0);
  assert.ok(zr.metrics[0]!.maxPedestrianWait === 0, 'zebra pedestrians never wait');
});

test('errors: unknown junction id and more approach groups than plan groups', () => {
  assert.throws(() => createTrafficSim({ graph: cross, spec: pairSpec, junctions: [99] }), /no placed signal at node\(s\) 99/);
  const pts: [number, number][] = [[0, 0]];
  const edges: [number, number, Cls][] = [];
  for (let k = 0; k < 5; k++) {
    pts.push([50 * Math.cos((k * 2 * Math.PI) / 5), 50 * Math.sin((k * 2 * Math.PI) / 5)]);
    edges.push([0, k + 1, k === 0 ? 'avenue' : 'local']);
  }
  assert.throws(() => createTrafficSim({ graph: graph(pts, edges), spec: pairSpec }), /has 5 approach groups but plan avenue_side has 2/);
});

test('monitor stores at most MAX_STORED_VIOLATIONS but counts all of them (a constant fault stays bounded)', () => {
  const r = createTrafficSim({ graph: g(), spec, faults: [{ kind: 'conflicting_green', from: 0, to: 1e9 }] }).run(600);
  assert.equal(r.violations.length, MAX_STORED_VIOLATIONS);
  const signals = placeSignals(g(), spec).filter((p) => p.plan !== null).length; // was a hard-coded 7 before the minimum spacing
  assert.ok(signals >= 3 && r.violationCount > signals * 12000, `${r.violationCount} violations for ${signals} signals`);
  assert.equal(r.metrics.reduce((s, m) => s + m.violations, 0), r.violationCount);
});
