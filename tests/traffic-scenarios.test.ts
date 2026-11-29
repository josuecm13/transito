import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { placeSignals } from '../src/world/traffic-junctions.ts';
import { parseTrafficSpec } from '../src/world/traffic-spec.ts';
import { parseScenarios, runScenario, ScenarioSpecError, type TrafficScenario } from '../src/sim/traffic-scenarios.ts';
import { act1World } from './act1-world.ts';

const dir = join(import.meta.dirname, '..', 'specs', 'traffic');
const spec = parseTrafficSpec(readFileSync(join(dir, 'signals.yaml'), 'utf8'));
const raw = readFileSync(join(dir, 'scenarios.yaml'), 'utf8');
const world = () => ({ graph: act1World().streets.graph, spec });

function problemsOf(yaml: string): string[] {
  try {
    parseScenarios(yaml);
  } catch (e) {
    assert.ok(e instanceof ScenarioSpecError, String(e));
    return e.problems;
  }
  assert.fail('expected ScenarioSpecError');
}
const mutate = (from: string, to: string) => {
  assert.ok(raw.includes(from), `fixture missing ${from}`);
  return raw.replace(from, to);
};

test('shipped scenarios.yaml parses into the named scenarios', () => {
  const s = parseScenarios(raw);
  assert.deepEqual(Object.keys(s), ['act1-baseline', 'act1-rush-hour', 'act1-long-run']);
  assert.equal(s['act1-baseline']!.duration, 600);
  assert.equal(s['act1-baseline']!.junctions, 'all');
  assert.deepEqual(s['act1-rush-hour']!.overrides, { demandMultiplier: 2 });
  assert.equal(s['act1-long-run']!.duration, 3600);
  assert.equal(s['act1-long-run']!.seed, 7);
});

test('scenario parser: rejects unknown keys, faults, bad numbers and bad junction lists', () => {
  assert.match(problemsOf(mutate('    duration: 600\n', '    duration: 600\n    bogus: 1\n')).join('\n'), /act1-baseline.bogus: unknown key/);
  assert.match(problemsOf(mutate('    duration: 600\n', '    duration: 600\n    faults: []\n')).join('\n'), /faults: unknown key/);
  assert.match(problemsOf(mutate('    duration: 600\n', '    duration: 0\n')).join('\n'), /duration: expected seconds > 0/);
  assert.match(problemsOf(mutate('    seed: 7\n', '    seed: -7\n')).join('\n'), /seed: expected an integer >= 0/);
  assert.match(problemsOf(mutate('    junctions: all\n', '    junctions: some\n')).join('\n'), /junctions: expected all or a non-empty list/);
  assert.match(problemsOf(mutate('    junctions: all\n', '    junctions: []\n')).join('\n'), /junctions: expected all or a non-empty list/);
  assert.match(problemsOf(mutate('{ demand_multiplier: 2 }', '{ demand_multiplier: 0 }')).join('\n'), /demand_multiplier: expected a number > 0/);
  assert.match(problemsOf(mutate('{ demand_multiplier: 2 }', '{ all_red: -1 }')).join('\n'), /all_red: expected seconds >= 0/);
  assert.match(problemsOf(mutate('{ demand_multiplier: 2 }', '{ turbo: 2 }')).join('\n'), /overrides.turbo: unknown key/);
  assert.match(problemsOf(mutate('version: 1', 'version: 2')).join('\n'), /version: expected 1/);
  assert.deepEqual(parseScenarios(mutate('    junctions: all\n', '    junctions: [13, 17]\n'))['act1-baseline']!.junctions, [13, 17]);
});

test('every shipped scenario runs on Act 1 with zero invariant violations', () => {
  const placed = placeSignals(world().graph, spec).length;
  for (const sc of Object.values(parseScenarios(raw))) {
    const r = runScenario(sc, world());
    assert.equal(r.violationCount, 0, `${sc.name}: ${r.violationCount} violations, first: ${JSON.stringify(r.violations.slice(0, 5))}`);
    assert.deepEqual(r.violations, [], sc.name);
    assert.equal(r.metrics.length, placed, sc.name);
    assert.ok(r.metrics.every((m) => m.vehiclesServed > 0), sc.name);
  }
});

test('long run (3600 s) is deterministic: same scenario, identical result', () => {
  const sc = parseScenarios(raw)['act1-long-run']!;
  const a = runScenario(sc, world());
  const b = runScenario(sc, world());
  assert.deepEqual(a, b);
  assert.notDeepEqual(runScenario({ ...sc, seed: 8 }, world()).metrics, a.metrics, 'another seed changes the arrivals');
});

test('behaviour: queues grow with demand x2, and more again when greens are shortened', () => {
  const base: TrafficScenario = { name: 'base', junctions: 'all', duration: 1800 };
  const total = (sc: TrafficScenario) => runScenario(sc, world()).metrics.reduce((s, m) => s + m.avgQueue, 0);
  const q1 = total(base);
  const q2 = total({ ...base, overrides: { demandMultiplier: 2 } });
  const q3 = total({ ...base, overrides: { demandMultiplier: 2, greenScale: 0.5 } });
  assert.ok(q2 > q1 * 1.5, `demand x2: ${q2} vs ${q1}`);
  assert.ok(q3 > q2 * 1.5, `demand x2 + green x0.5: ${q3} vs ${q2}`);
  // waits follow the queues
  const w = (sc: TrafficScenario) => Math.max(...runScenario(sc, world()).metrics.map((m) => m.maxVehicleWait));
  assert.ok(w({ ...base, overrides: { demandMultiplier: 2, greenScale: 0.5 } }) > w(base));
});

test('junction selection by node id runs only those signals', () => {
  const ids = placeSignals(world().graph, spec).map((p) => p.junctionNodeId).slice(0, 2);
  const r = runScenario({ name: 'pick', junctions: ids, duration: 120 }, world());
  assert.deepEqual(r.metrics.map((m) => m.nodeId), ids);
  assert.throws(() => runScenario({ name: 'ghost', junctions: [-5], duration: 10 }, world()), /no placed signal/);
});

test('scenario all_red override below the spec minimum is reported (fault path for the runner)', () => {
  const r = runScenario({ name: 'unsafe', junctions: 'all', duration: 300, overrides: { allRed: 0 } }, world());
  assert.ok(r.violations.some((v) => v.kind === 'gap'));
  const f = runScenario({ name: 'fault', junctions: 'all', duration: 120, faults: [{ kind: 'conflicting_green', from: 10, to: 20 }] }, world());
  assert.ok(f.violations.some((v) => v.kind === 'overlap'));
});
