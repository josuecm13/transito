import { load } from 'js-yaml';
import type { Phase, SignalPlan } from '../sim/signals.ts';

/** Exactly the street-graph edge classes (StreetClass in streets/planar-graph.ts), highest first. world.yaml route kinds are not rule classes. */
export const STREET_CLASSES = ['avenue', 'collector', 'local', 'alley'] as const;

export interface TrafficRule {
  between: [string, string];
  /** Plan name, or null for "no signal". */
  plan: string | null;
  crosswalk: boolean;
}
export interface TrafficOverride {
  at: [number, number];
  tolerance: number;
  plan?: string | null;
  crosswalk?: boolean;
}
export type StreetClassName = (typeof STREET_CLASSES)[number];
/** Headless simulator demand (README: "Demanda y simulación headless"). Rates per arm / per crosswalk. */
export interface TrafficDemand {
  /** Vehicles per minute arriving on one approach arm, by the arm's street class. */
  arrivalsPerMin: Record<StreetClassName, number>;
  /** Vehicles per second leaving one arm while its group is green. */
  saturationFlow: number;
  /** Fraction (0..1) of saturationFlow that still leaves during yellow. */
  yellowDischarge: number;
  /** Pedestrians per minute arriving at one crosswalk. */
  pedestriansPerMin: number;
}
export interface TrafficSimDefaults {
  seed: number;
  duration: number;
  dt: number;
}
/**
 * Who has priority and how a junction is controlled (README: "Prioridad y control"). Optional: without it the class-pair `rules`
 * place the signals as before. Priority comes from the declared root routes and the street class; the control from class and demand.
 */
export interface TrafficPriority {
  /** Route ids (world.yaml `routes`) that are main roads: always through. Edges carry them as `routeId`. */
  roots: string[];
  /** Equal-class crossing with minor demand share >= this: all-way stop (otherwise the minor road stops or yields). */
  allWayRatio: number;
  /** Signals only where both crossing roads are at least this class and the major one is an avenue. */
  signalMinClass: StreetClassName;
  /** ...except where the major road is a root: then the minor road need only be at least this class. */
  rootSignalMinClass: StreetClassName;
  /** Two signals are never closer than this (m): of a cluster only the strongest keeps its signal, the others fall back to signs. */
  minSignalSpacing: number;
  /** A single-arm minor road (T stem) this many classes below the major one yields instead of stopping... */
  yieldClassGap: number;
  /** ...when its arm's demand (veh/min, `demand.arrivals_per_min` of its class) is at most this. */
  yieldMaxArmDemand: number;
}
export interface TrafficSpec {
  plans: Record<string, SignalPlan>;
  priority?: TrafficPriority;
  rules: TrafficRule[];
  overrides: TrafficOverride[];
  demand: TrafficDemand;
  simulation: TrafficSimDefaults;
}

export class TrafficSpecError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(`traffic spec invalid:\n- ${problems.join('\n- ')}`);
    this.name = 'TrafficSpecError';
    this.problems = problems;
  }
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function parseTrafficSpec(rawYaml: string): TrafficSpec {
  const problems: string[] = [];
  const bad = (m: string) => problems.push(m);
  let doc: unknown;
  try {
    doc = load(rawYaml);
  } catch (e) {
    throw new TrafficSpecError([`YAML syntax: ${e instanceof Error ? e.message : String(e)}`]);
  }
  if (!isObj(doc)) throw new TrafficSpecError(['root: expected a mapping']);

  const exact = (o: Obj, allowed: readonly string[], path: string) => {
    for (const k of Object.keys(o)) if (!allowed.includes(k)) bad(`${path}.${k}: unknown key (allowed: ${allowed.join(', ')})`);
  };
  exact(doc, ['version', 'defaults', 'plans', 'rules', 'priority', 'overrides', 'demand', 'simulation'], 'root');
  if (doc.version !== 1) bad('version: expected 1');

  // Timings
  const TIMING = ['yellow', 'all_red', 'pedestrian_walk', 'pedestrian_clear'] as const;
  type Timing = Record<(typeof TIMING)[number], number>;
  const readTimings = (o: Obj, path: string, base: Partial<Timing>, requireAll: boolean): Partial<Timing> => {
    const out: Partial<Timing> = { ...base };
    for (const k of TIMING) {
      const v = o[k];
      if (v === undefined) {
        if (requireAll && out[k] === undefined) bad(`${path}.${k}: missing`);
        continue;
      }
      if (!isNum(v)) bad(`${path}.${k}: expected a number`);
      else if (k === 'all_red' ? v < 0 : v <= 0) bad(`${path}.${k}: must be ${k === 'all_red' ? '>= 0' : '> 0'}, got ${v}`);
      else out[k] = v;
    }
    return out;
  };

  let defaults: Partial<Timing> = { all_red: 3.0 };
  if (isObj(doc.defaults)) {
    exact(doc.defaults, TIMING, 'defaults');
    defaults = readTimings(doc.defaults, 'defaults', { all_red: 3.0 }, true);
  } else bad('defaults: missing section');

  const plans: Record<string, SignalPlan> = {};
  if (!isObj(doc.plans)) bad('plans: expected a mapping');
  else {
    for (const [name, raw] of Object.entries(doc.plans)) {
      const path = `plans.${name}`;
      if (!isObj(raw)) {
        bad(`${path}: expected a mapping`);
        continue;
      }
      exact(raw, ['groups', 'phases', ...TIMING], path);
      const t = readTimings(raw, path, defaults, false);

      const conflicts: Record<string, Set<string>> = {};
      if (!isObj(raw.groups) || Object.keys(raw.groups).length === 0) bad(`${path}.groups: expected a non-empty mapping`);
      else {
        // declared order is load-bearing: junction group i maps to the i-th declared group
        for (const g of Object.keys(raw.groups)) conflicts[g] = new Set();
        for (const [g, gv] of Object.entries(raw.groups)) {
          if (!isObj(gv)) {
            bad(`${path}.groups.${g}: expected a mapping`);
            continue;
          }
          exact(gv, ['conflicts'], `${path}.groups.${g}`);
          const list = gv.conflicts ?? [];
          if (!Array.isArray(list)) bad(`${path}.groups.${g}.conflicts: expected a list`);
          else for (const o of list) {
            if (typeof o !== 'string' || !isObj(raw.groups) || !(o in raw.groups)) bad(`${path}.groups.${g}.conflicts: unknown group ${JSON.stringify(o)}`);
            else if (o === g) bad(`${path}.groups.${g}.conflicts: group conflicts with itself`);
            else {
              conflicts[g]!.add(o);
              (conflicts[o] ??= new Set()).add(g);
            }
          }
        }
      }

      const phases: Phase[] = [];
      if (!Array.isArray(raw.phases) || raw.phases.length === 0) bad(`${path}.phases: expected a non-empty list`);
      else {
        raw.phases.forEach((p: unknown, i: number) => {
          const pp = `${path}.phases[${i}]`;
          if (!isObj(p)) return bad(`${pp}: expected a mapping`);
          if (p.pedestrian !== undefined) {
            exact(p, ['pedestrian'], pp);
            if (p.pedestrian !== true) bad(`${pp}.pedestrian: expected true`);
            phases.push({ kind: 'pedestrian' });
            return;
          }
          exact(p, ['groups', 'green', 'yellow'], pp);
          const gs = p.groups;
          let names: string[] = [];
          if (!Array.isArray(gs) || gs.length === 0) bad(`${pp}.groups: expected a non-empty list`);
          else {
            names = gs.filter((g): g is string => typeof g === 'string');
            for (const g of gs) if (typeof g !== 'string' || !(g in conflicts)) bad(`${pp}.groups: unknown group ${JSON.stringify(g)}`);
            for (const a of names) for (const b of names) {
              if (a < b && conflicts[a]?.has(b)) bad(`${pp}.groups: conflicting groups ${a} and ${b} are green together`);
            }
          }
          const green = p.green;
          if (!isNum(green) || green <= 0) bad(`${pp}.green: expected a number > 0`);
          let yellow = t.yellow ?? NaN;
          if (p.yellow !== undefined) {
            if (!isNum(p.yellow) || p.yellow <= 0) bad(`${pp}.yellow: expected a number > 0`);
            else yellow = p.yellow;
          }
          phases.push({ kind: 'vehicle', groups: names, green: isNum(green) ? green : NaN, yellow });
        });
      }

      plans[name] = {
        groups: Object.fromEntries(Object.entries(conflicts).map(([g, s]) => [g, [...s].sort()])),
        allRed: t.all_red ?? 3.0,
        pedestrianWalk: t.pedestrian_walk ?? NaN,
        pedestrianClear: t.pedestrian_clear ?? NaN,
        phases,
      };
    }
  }

  const planRef = (v: unknown, path: string): string | null | undefined => {
    if (typeof v !== 'string') {
      bad(`${path}: expected a plan name or none`);
      return undefined;
    }
    if (v === 'none') return null;
    if (!(v in plans)) {
      bad(`${path}: unknown plan ${JSON.stringify(v)}`);
      return undefined;
    }
    return v;
  };

  const rules: TrafficRule[] = [];
  if (doc.rules !== undefined) {
    if (!Array.isArray(doc.rules)) bad('rules: expected a list');
    else doc.rules.forEach((r: unknown, i: number) => {
      const p = `rules[${i}]`;
      if (!isObj(r)) return bad(`${p}: expected a mapping`);
      exact(r, ['between', 'plan', 'crosswalk'], p);
      const b = r.between;
      const okPair = Array.isArray(b) && b.length === 2 && b.every((c) => (STREET_CLASSES as readonly string[]).includes(c as string));
      if (!okPair) bad(`${p}.between: expected two street classes (${STREET_CLASSES.join(', ')})`);
      if (typeof r.crosswalk !== 'boolean') bad(`${p}.crosswalk: expected true or false`);
      const plan = planRef(r.plan, `${p}.plan`);
      if (okPair && plan !== undefined && typeof r.crosswalk === 'boolean') {
        rules.push({ between: [b[0], b[1]] as [string, string], plan, crosswalk: r.crosswalk });
      }
    });
  }

  const overrides: TrafficOverride[] = [];
  if (doc.overrides !== undefined) {
    if (!Array.isArray(doc.overrides)) bad('overrides: expected a list');
    else doc.overrides.forEach((o: unknown, i: number) => {
      const p = `overrides[${i}]`;
      if (!isObj(o)) return bad(`${p}: expected a mapping`);
      exact(o, ['at', 'tolerance', 'plan', 'crosswalk'], p);
      const at = o.at;
      const okAt = Array.isArray(at) && at.length === 2 && at.every(isNum);
      if (!okAt) bad(`${p}.at: expected [x, y] numbers`);
      if (!isNum(o.tolerance) || o.tolerance <= 0) bad(`${p}.tolerance: expected metres > 0`);
      if (o.plan === undefined && o.crosswalk === undefined) bad(`${p}: needs plan and/or crosswalk`);
      const out: TrafficOverride = { at: okAt ? [at[0] as number, at[1] as number] : [NaN, NaN], tolerance: isNum(o.tolerance) ? o.tolerance : NaN };
      if (o.plan !== undefined) {
        const pl = planRef(o.plan, `${p}.plan`);
        if (pl !== undefined) out.plan = pl;
      }
      if (o.crosswalk !== undefined) {
        if (typeof o.crosswalk !== 'boolean') bad(`${p}.crosswalk: expected true or false`);
        else out.crosswalk = o.crosswalk;
      }
      overrides.push(out);
    });
  }

  let priority: TrafficPriority | undefined;
  if (doc.priority !== undefined) {
    const p = doc.priority;
    if (!isObj(p)) bad('priority: expected a mapping');
    else {
      exact(p, ['roots', 'all_way_ratio', 'signal_min_class', 'root_signal_min_class', 'min_signal_spacing', 'yield_class_gap', 'yield_max_arm_demand'], 'priority');
      const roots = Array.isArray(p.roots) && p.roots.length > 0 && p.roots.every((r) => typeof r === 'string' && r !== '') ? (p.roots as string[]) : undefined;
      if (!roots) bad('priority.roots: expected a non-empty list of route ids');
      else if (new Set(roots).size !== roots.length) bad('priority.roots: duplicate route id');
      const ratio = p.all_way_ratio;
      if (!isNum(ratio) || ratio <= 0 || ratio > 1) bad(`priority.all_way_ratio: expected a number in (0, 1], got ${JSON.stringify(ratio)}`);
      const minClass = p.signal_min_class;
      if (!(STREET_CLASSES as readonly unknown[]).includes(minClass)) bad(`priority.signal_min_class: expected one of ${STREET_CLASSES.join(', ')}`);
      const rootMin = p.root_signal_min_class;
      if (!(STREET_CLASSES as readonly unknown[]).includes(rootMin)) bad(`priority.root_signal_min_class: expected one of ${STREET_CLASSES.join(', ')}`);
      const spacing = p.min_signal_spacing;
      if (!isNum(spacing) || spacing < 0) bad(`priority.min_signal_spacing: expected metres >= 0, got ${JSON.stringify(spacing)}`);
      const gap = p.yield_class_gap;
      if (!Number.isInteger(gap) || (gap as number) < 1) bad(`priority.yield_class_gap: expected an integer >= 1, got ${JSON.stringify(gap)}`);
      const maxArm = p.yield_max_arm_demand;
      if (!isNum(maxArm) || maxArm <= 0) bad(`priority.yield_max_arm_demand: expected a number > 0, got ${JSON.stringify(maxArm)}`);
      if (roots && isNum(ratio) && (STREET_CLASSES as readonly unknown[]).includes(minClass) && (STREET_CLASSES as readonly unknown[]).includes(rootMin) && Number.isInteger(gap) && isNum(maxArm) && isNum(spacing) && spacing >= 0) {
        priority = { roots, allWayRatio: ratio, signalMinClass: minClass as StreetClassName, rootSignalMinClass: rootMin as StreetClassName, minSignalSpacing: spacing as number, yieldClassGap: gap as number, yieldMaxArmDemand: maxArm };
      }
    }
  }

  // Pedestrian timings needed only by plans with a pedestrian phase.
  for (const [name, plan] of Object.entries(plans)) {
    if (plan.phases.some((ph) => ph.kind === 'pedestrian') && (!(plan.pedestrianWalk > 0) || !(plan.pedestrianClear > 0))) {
      bad(`plans.${name}: pedestrian phase needs pedestrian_walk and pedestrian_clear`);
    }
  }

  // Demand (seconds-based) and simulation defaults for the headless simulator.
  const posNum = (o: Obj, k: string, path: string): number => {
    const v = o[k];
    if (v === undefined) bad(`${path}.${k}: missing`);
    else if (!isNum(v) || v <= 0) bad(`${path}.${k}: expected a number > 0, got ${JSON.stringify(v)}`);
    else return v;
    return NaN;
  };
  const demand: TrafficDemand = {
    arrivalsPerMin: { avenue: NaN, collector: NaN, local: NaN, alley: NaN },
    saturationFlow: NaN,
    yellowDischarge: NaN,
    pedestriansPerMin: NaN,
  };
  if (!isObj(doc.demand)) bad('demand: missing section');
  else {
    const d = doc.demand;
    exact(d, ['arrivals_per_min', 'saturation_flow', 'yellow_discharge', 'pedestrians_per_min'], 'demand');
    if (!isObj(d.arrivals_per_min)) bad('demand.arrivals_per_min: expected a mapping of street class -> veh/min');
    else {
      exact(d.arrivals_per_min, STREET_CLASSES, 'demand.arrivals_per_min');
      for (const c of STREET_CLASSES) demand.arrivalsPerMin[c] = posNum(d.arrivals_per_min, c, 'demand.arrivals_per_min');
    }
    demand.saturationFlow = posNum(d, 'saturation_flow', 'demand');
    demand.pedestriansPerMin = posNum(d, 'pedestrians_per_min', 'demand');
    const y = d.yellow_discharge;
    if (y === undefined) bad('demand.yellow_discharge: missing');
    else if (!isNum(y) || y < 0 || y > 1) bad(`demand.yellow_discharge: expected a number in 0..1, got ${JSON.stringify(y)}`);
    else demand.yellowDischarge = y;
  }
  const simulation: TrafficSimDefaults = { seed: NaN, duration: NaN, dt: NaN };
  if (!isObj(doc.simulation)) bad('simulation: missing section');
  else {
    const s = doc.simulation;
    exact(s, ['seed', 'duration', 'dt'], 'simulation');
    if (!Number.isInteger(s.seed) || (s.seed as number) < 0) bad(`simulation.seed: expected an integer >= 0, got ${JSON.stringify(s.seed)}`);
    else simulation.seed = s.seed as number;
    simulation.duration = posNum(s, 'duration', 'simulation');
    const dt = posNum(s, 'dt', 'simulation');
    if (dt > 1) bad(`simulation.dt: must be <= 1 s, got ${dt}`);
    simulation.dt = dt;
  }

  if (problems.length > 0) throw new TrafficSpecError(problems);
  return { plans, ...(priority ? { priority } : {}), rules, overrides, demand, simulation };
}
