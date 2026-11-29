/**
 * Named traffic scenarios (specs/traffic/scenarios.yaml) and the scenario runner.
 * A scenario is plain data; the world (street graph + traffic spec) is passed in, so this module stays pure.
 */
import { load } from 'js-yaml';
import type { GraphSnapshot } from '../world/streets/planar-graph.ts';
import type { TrafficSpec } from '../world/traffic-spec.ts';
import type { Violation } from './traffic-invariants.ts';
import { createTrafficSim, type JunctionMetrics, type TrafficFault, type TrafficSimOverrides } from './traffic-sim.ts';

export interface TrafficScenario {
  name: string;
  description?: string;
  junctions: 'all' | number[];
  duration: number;
  seed?: number;
  dt?: number;
  overrides?: TrafficSimOverrides;
  /** Test-only fault injection; scenarios.yaml cannot declare it. */
  faults?: TrafficFault[];
}

export interface ScenarioResult {
  scenario: string;
  seed: number;
  dt: number;
  duration: number;
  violations: Violation[];
  violationCount: number;
  metrics: JunctionMetrics[];
}

export class ScenarioSpecError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(`traffic scenarios invalid:\n- ${problems.join('\n- ')}`);
    this.name = 'ScenarioSpecError';
    this.problems = problems;
  }
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Strict parser: unknown keys (including `faults`), bad numbers and bad junction lists are problems. */
export function parseScenarios(rawYaml: string): Record<string, TrafficScenario> {
  const problems: string[] = [];
  const bad = (m: string) => problems.push(m);
  let doc: unknown;
  try {
    doc = load(rawYaml);
  } catch (e) {
    throw new ScenarioSpecError([`YAML syntax: ${e instanceof Error ? e.message : String(e)}`]);
  }
  if (!isObj(doc)) throw new ScenarioSpecError(['root: expected a mapping']);
  const exact = (o: Obj, allowed: readonly string[], path: string) => {
    for (const k of Object.keys(o)) if (!allowed.includes(k)) bad(`${path}.${k}: unknown key (allowed: ${allowed.join(', ')})`);
  };
  exact(doc, ['version', 'scenarios'], 'root');
  if (doc.version !== 1) bad('version: expected 1');

  const out: Record<string, TrafficScenario> = {};
  if (!isObj(doc.scenarios) || Object.keys(doc.scenarios).length === 0) bad('scenarios: expected a non-empty mapping');
  else {
    for (const [name, raw] of Object.entries(doc.scenarios)) {
      const p = `scenarios.${name}`;
      if (!isObj(raw)) {
        bad(`${p}: expected a mapping`);
        continue;
      }
      exact(raw, ['description', 'junctions', 'duration', 'seed', 'dt', 'overrides'], p);
      const sc: TrafficScenario = { name, junctions: 'all', duration: NaN };
      if (raw.description !== undefined) {
        if (typeof raw.description !== 'string') bad(`${p}.description: expected text`);
        else sc.description = raw.description;
      }
      const j = raw.junctions;
      if (j === 'all') sc.junctions = 'all';
      else if (Array.isArray(j) && j.length > 0 && j.every((x) => Number.isInteger(x) && (x as number) >= 0)) sc.junctions = j as number[];
      else bad(`${p}.junctions: expected all or a non-empty list of node ids`);
      if (!isNum(raw.duration) || raw.duration <= 0) bad(`${p}.duration: expected seconds > 0`);
      else sc.duration = raw.duration;
      if (raw.seed !== undefined) {
        if (!Number.isInteger(raw.seed) || (raw.seed as number) < 0) bad(`${p}.seed: expected an integer >= 0`);
        else sc.seed = raw.seed as number;
      }
      if (raw.dt !== undefined) {
        if (!isNum(raw.dt) || raw.dt <= 0 || raw.dt > 1) bad(`${p}.dt: expected seconds in (0, 1]`);
        else sc.dt = raw.dt;
      }
      if (raw.overrides !== undefined) {
        const o = raw.overrides;
        if (!isObj(o)) bad(`${p}.overrides: expected a mapping`);
        else {
          exact(o, ['all_red', 'demand_multiplier', 'green_scale'], `${p}.overrides`);
          const ov: TrafficSimOverrides = {};
          if (o.all_red !== undefined) {
            if (!isNum(o.all_red) || o.all_red < 0) bad(`${p}.overrides.all_red: expected seconds >= 0`);
            else ov.allRed = o.all_red;
          }
          for (const [k, key] of [['demand_multiplier', 'demandMultiplier'], ['green_scale', 'greenScale']] as const) {
            if (o[k] === undefined) continue;
            const v = o[k];
            if (!isNum(v) || v <= 0) bad(`${p}.overrides.${k}: expected a number > 0`);
            else ov[key] = v;
          }
          sc.overrides = ov;
        }
      }
      out[name] = sc;
    }
  }
  if (problems.length > 0) throw new ScenarioSpecError(problems);
  return out;
}

/** Runs a scenario on a world. Seed and dt fall back to spec.simulation. */
export function runScenario(scenario: TrafficScenario, world: { graph: GraphSnapshot; spec: TrafficSpec }): ScenarioResult {
  const seed = scenario.seed ?? world.spec.simulation.seed;
  const dt = scenario.dt ?? world.spec.simulation.dt;
  const sim = createTrafficSim({
    graph: world.graph,
    spec: world.spec,
    seed,
    junctions: scenario.junctions,
    overrides: scenario.overrides,
    faults: scenario.faults,
  });
  const { violations, violationCount, metrics } = sim.run(scenario.duration, dt);
  return { scenario: scenario.name, seed, dt, duration: scenario.duration, violations, violationCount, metrics };
}
