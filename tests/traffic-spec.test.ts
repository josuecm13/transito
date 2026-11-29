import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseTrafficSpec, TrafficSpecError } from '../src/world/traffic-spec.ts';

const raw = readFileSync(join(import.meta.dirname, '..', 'specs', 'traffic', 'signals.yaml'), 'utf8');

function problemsOf(yaml: string): string[] {
  try {
    parseTrafficSpec(yaml);
  } catch (e) {
    assert.ok(e instanceof TrafficSpecError, String(e));
    return e.problems;
  }
  assert.fail('expected TrafficSpecError');
}
const mutate = (from: string, to: string) => {
  assert.ok(raw.includes(from), `fixture missing ${from}`);
  return raw.replace(from, to);
};

test('shipped signals.yaml parses', () => {
  const s = parseTrafficSpec(raw);
  assert.ok(Object.keys(s.plans).length >= 2);
  assert.equal(s.plans.cross_two_phase!.allRed, 3);
  assert.ok(s.rules.length > 0);
  assert.deepEqual(s.plans.cross_two_phase!.groups.ns, ['ew']);
});

test('rejects unknown keys', () => {
  assert.match(problemsOf(mutate('version: 1', 'version: 1\nbogus: 1')).join('\n'), /bogus: unknown key/);
});
test('rejects non-positive timings and negative all_red', () => {
  assert.match(problemsOf(mutate('yellow: 3.0', 'yellow: 0')).join('\n'), /defaults.yellow: must be > 0/);
  assert.match(problemsOf(mutate('all_red: 3.0 ', 'all_red: -1 ')).join('\n'), /all_red: must be >= 0/);
  assert.match(problemsOf(mutate('green: 35.0', 'green: 0')).join('\n'), /green: expected a number > 0/);
});
test('all_red 0 is allowed', () => {
  assert.equal(parseTrafficSpec(mutate('all_red: 3.0 ', 'all_red: 0 ')).plans.cross_two_phase!.allRed, 0);
});
test('rejects phases with conflicting groups green together', () => {
  assert.match(problemsOf(mutate('- { groups: [ns], green: 20.0 }', '- { groups: [ns, ew], green: 20.0 }')).join('\n'), /green together/);
});
test('rejects unknown plan names in rules and overrides', () => {
  assert.match(problemsOf(mutate('plan: avenue_side, crosswalk: true }', 'plan: nope, crosswalk: true }')).join('\n'), /unknown plan "nope"/);
  assert.match(problemsOf(mutate('overrides: []', 'overrides:\n  - { at: [1, 2], tolerance: 5, plan: ghost }')).join('\n'), /overrides\[0\].plan: unknown plan "ghost"/);
});
test('rejects bad override shapes and unknown classes', () => {
  assert.match(problemsOf(mutate('overrides: []', 'overrides:\n  - { at: [1, 2], tolerance: 0, crosswalk: true }')).join('\n'), /tolerance/);
  assert.match(problemsOf(mutate('overrides: []', 'overrides:\n  - { at: [1, 2], tolerance: 5 }')).join('\n'), /needs plan and\/or crosswalk/);
  assert.match(problemsOf(mutate('between: [local, local]', 'between: [local, bogus]')).join('\n'), /street classes/);
});
test('accepts none and crosswalk overrides', () => {
  const s = parseTrafficSpec(mutate('overrides: []', 'overrides:\n  - { at: [1, 2], tolerance: 5, plan: none, crosswalk: false }'));
  assert.deepEqual(s.overrides[0], { at: [1, 2], tolerance: 5, plan: null, crosswalk: false });
});
test('rejects non-mapping root and YAML syntax errors', () => {
  assert.deepEqual(problemsOf('- a'), ['root: expected a mapping']);
  assert.match(problemsOf('a: [')[0]!, /YAML syntax/);
});

test('rule classes are exactly the graph classes (highway/arterial/road are rejected)', () => {
  for (const c of ['highway', 'arterial', 'road']) {
    assert.match(problemsOf(mutate('between: [local, local]', `between: [local, ${c}]`)).join('\n'), /street classes \(avenue, collector, local, alley\)/);
  }
  assert.equal(parseTrafficSpec(mutate('between: [local, local]', 'between: [local, alley]')).rules.length, 5);
});

test('shipped demand and simulation defaults parse', () => {
  const s = parseTrafficSpec(raw);
  assert.deepEqual(Object.keys(s.demand.arrivalsPerMin), ['avenue', 'collector', 'local', 'alley']);
  for (const v of Object.values(s.demand.arrivalsPerMin)) assert.ok(v > 0);
  assert.ok(s.demand.saturationFlow > 0);
  assert.ok(s.demand.pedestriansPerMin > 0);
  assert.ok(s.demand.yellowDischarge >= 0 && s.demand.yellowDischarge <= 1);
  assert.ok(Number.isInteger(s.simulation.seed));
  assert.ok(s.simulation.duration > 0 && s.simulation.dt > 0 && s.simulation.dt <= 1);
});
test('demand: rejects non-positive rates', () => {
  assert.match(problemsOf(mutate('    local: 3\n', '    local: 0\n')).join('\n'), /demand.arrivals_per_min.local: expected a number > 0/);
  assert.match(problemsOf(mutate('    avenue: 10\n', '    avenue: -2\n')).join('\n'), /demand.arrivals_per_min.avenue: expected a number > 0/);
  assert.match(problemsOf(mutate('saturation_flow: 0.5', 'saturation_flow: 0')).join('\n'), /demand.saturation_flow: expected a number > 0/);
  assert.match(problemsOf(mutate('pedestrians_per_min: 2', 'pedestrians_per_min: -1')).join('\n'), /demand.pedestrians_per_min: expected a number > 0/);
  assert.match(problemsOf(mutate('yellow_discharge: 0.5', 'yellow_discharge: 1.5')).join('\n'), /yellow_discharge: expected a number in 0..1/);
  assert.equal(parseTrafficSpec(mutate('yellow_discharge: 0.5', 'yellow_discharge: 0')).demand.yellowDischarge, 0);
});
test('demand and simulation: reject unknown keys, unknown and missing classes, missing sections', () => {
  assert.match(problemsOf(mutate('saturation_flow: 0.5', 'saturation_flow: 0.5\n  bogus_rate: 1')).join('\n'), /demand.bogus_rate: unknown key/);
  assert.match(problemsOf(mutate('    alley: 1\n', '    alley: 1\n    highway: 4\n')).join('\n'), /demand.arrivals_per_min.highway: unknown key/);
  assert.match(problemsOf(mutate('    alley: 1\n', '')).join('\n'), /demand.arrivals_per_min.alley: missing/);
  assert.match(problemsOf(mutate('  dt: 0.05', '  dt: 0.05\n  speed: 2')).join('\n'), /simulation.speed: unknown key/);
  const noDemand = raw.slice(0, raw.indexOf('demand:')) + raw.slice(raw.indexOf('simulation:'));
  assert.match(problemsOf(noDemand).join('\n'), /demand: missing section/);
});
test('simulation: rejects bad seed, duration and dt', () => {
  assert.match(problemsOf(mutate('  seed: 1\n', '  seed: -1\n')).join('\n'), /simulation.seed: expected an integer >= 0/);
  assert.match(problemsOf(mutate('  seed: 1\n', '  seed: 1.5\n')).join('\n'), /simulation.seed: expected an integer >= 0/);
  assert.match(problemsOf(mutate('duration: 600 ', 'duration: 0 ')).join('\n'), /simulation.duration: expected a number > 0/);
  assert.match(problemsOf(mutate('  dt: 0.05', '  dt: 0')).join('\n'), /simulation.dt: expected a number > 0/);
  assert.match(problemsOf(mutate('  dt: 0.05', '  dt: 2')).join('\n'), /simulation.dt: must be <= 1 s/);
});
test('plan groups keep their declared order (junction group i -> i-th declared group)', () => {
  const y = mutate('      ns: { conflicts: [ew] }\n      ew: { conflicts: [ns] }\n    phases:\n      - { groups: [ns], green: 20.0 }\n      - { groups: [ew], green: 20.0 }\n  # Same',
    '      a: { conflicts: [c] }\n      b: {}\n      c: { conflicts: [a] }\n    phases:\n      - { groups: [a, b], green: 20.0 }\n      - { groups: [c], green: 20.0 }\n  # Same');
  assert.deepEqual(Object.keys(parseTrafficSpec(y).plans.cross_two_phase!.groups), ['a', 'b', 'c']);
});
