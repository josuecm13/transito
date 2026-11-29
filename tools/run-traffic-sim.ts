#!/usr/bin/env node
/**
 * Headless traffic simulation on the Act 1 world (specs/traffic/README.md, "Demanda y simulación headless").
 *
 *   npm run traffic:sim -- --scenario act1-baseline [--seconds N] [--seed N]
 *   npm run traffic:sim -- --list
 *
 * Builds the world exactly as tests/act1-world.ts (and the game) do, runs the named scenario from
 * specs/traffic/scenarios.yaml, prints one row per placed signal and exits 1 on any invariant violation
 * (or on an override that no longer matches a junction). No rendering, no server.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { parseScenarios, runScenario, ScenarioSpecError } from '../src/sim/traffic-scenarios.ts';
import { parseWorldWithEdits } from '../src/studio/saved.ts';
import { generateIsthmus } from '../src/world/proc/isthmus.ts';
import { validateOverrides } from '../src/world/traffic-junctions.ts';
import { parseTrafficSpec, TrafficSpecError } from '../src/world/traffic-spec.ts';
import { buildWorldData } from '../src/world/world-data.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p: string): string => readFileSync(join(ROOT, p), 'utf8');

const { values } = parseArgs({
  options: {
    scenario: { type: 'string', default: 'act1-baseline' },
    seconds: { type: 'string' },
    seed: { type: 'string' },
    list: { type: 'boolean', default: false },
  },
  strict: true,
});

let spec;
let scenarios;
try {
  spec = parseTrafficSpec(read('specs/traffic/signals.yaml'));
  scenarios = parseScenarios(read('specs/traffic/scenarios.yaml'));
} catch (e) {
  if (e instanceof TrafficSpecError || e instanceof ScenarioSpecError) {
    console.error(e.message);
    process.exit(2);
  }
  throw e;
}

if (values.list) {
  for (const s of Object.values(scenarios)) console.log(`${s.name.padEnd(20)} ${s.duration} s  ${s.description ?? ''}`);
  process.exit(0);
}
const base = scenarios[values.scenario];
if (!base) {
  console.error(`unknown scenario "${values.scenario}"; known: ${Object.keys(scenarios).join(', ')}`);
  process.exit(2);
}
const num = (v: string | undefined, name: string, integer: boolean): number | undefined => {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || (integer && !Number.isInteger(n)) || (!integer && n <= 0)) {
    console.error(`--${name}: bad value ${JSON.stringify(v)}`);
    process.exit(2);
  }
  return n;
};
const scenario = { ...base, duration: num(values.seconds, 'seconds', false) ?? base.duration, seed: num(values.seed, 'seed', true) ?? base.seed };

const t0 = performance.now();
const yaml = read('specs/map/world.yaml');
const world = buildWorldData(yaml, generateIsthmus(parseWorldWithEdits(yaml, read('specs/map/procedural-edits.json'))));
const graph = world.streets.graph;
const t1 = performance.now();

const drift = validateOverrides(graph, spec);
const result = runScenario(scenario, { graph, spec });
const t2 = performance.now();

const f = (n: number, d = 1) => n.toFixed(d);
const rows = [
  ['node', 'plan', 'cycle s', 'avg q', 'max q', 'served', 'veh/h', 'max veh wait s', 'peds', 'max ped wait s', 'violations'],
  ...result.metrics.map((m) => [
    String(m.nodeId), m.plan ?? 'zebra', f(m.cycle), f(m.avgQueue, 2), String(m.maxQueue), String(m.vehiclesServed),
    f(m.throughputPerHour, 0), f(m.maxVehicleWait), String(m.pedestriansServed), f(m.maxPedestrianWait), String(m.violations),
  ]),
];
const widths = rows[0]!.map((_, c) => Math.max(...rows.map((r) => r[c]!.length)));
console.log(`scenario ${result.scenario}: ${result.duration} s, dt ${f(result.dt, 4)}, seed ${result.seed}, ${result.metrics.length} signals`);
for (const r of rows) console.log(r.map((v, c) => (c <= 1 ? v.padEnd(widths[c]!) : v.padStart(widths[c]!))).join('  '));
console.log(`world build ${f((t1 - t0) / 1000, 2)} s, simulation ${f((t2 - t1) / 1000, 2)} s`);

let fail = false;
if (drift.length > 0) {
  fail = true;
  console.error(`override drift:\n- ${drift.join('\n- ')}`);
}
if (result.violationCount > 0) {
  fail = true;
  console.error(`${result.violationCount} invariant violation(s); first 10:`);
  for (const v of result.violations.slice(0, 10)) console.error(`  t=${f(v.time, 3)} node ${v.junction} ${v.kind}: ${v.detail}`);
} else console.log('invariants: 0 violations');
process.exit(fail ? 1 : 0);
