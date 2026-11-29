/**
 * Headless traffic simulator (specs/traffic/README.md, "Demanda y simulación headless").
 *
 * Pure and deterministic: one fixed-time controller per placed signal, abstract per-group vehicle queues and
 * per-crosswalk pedestrian counts, Poisson arrivals from seeded streams (createRng(seed).fork(...), one per
 * junction and group/crosswalk, so iteration order does not matter). No clock, no Math.random, no rendering.
 * Every step is checked by the invariant monitor against the observed state.
 */
import { createRng, type Rng } from '../world/rng.ts';
import type { GraphSnapshot } from '../world/streets/planar-graph.ts';
import { findJunctions, groupApproaches, placeSignals, type Approach } from '../world/traffic-junctions.ts';
import type { TrafficSpec } from '../world/traffic-spec.ts';
import { createSignalController, type CrosswalkState, type Signal, type SignalController, type SignalPlan } from './signals.ts';
import { createInvariantMonitor, type InvariantMonitor, type MonitoredJunction, type Violation } from './traffic-invariants.ts';

export interface TrafficSimOverrides {
  /** Replaces every plan's all_red for the controllers. The monitor still requires the spec's all_red. */
  allRed?: number;
  /** Scales vehicle and pedestrian arrival rates. */
  demandMultiplier?: number;
  /** Multiplies every vehicle phase's green. */
  greenScale?: number;
}

/** Test-only fault injection: corrupts the observed state inside [from, to) seconds (sim time). */
export type TrafficFault =
  | { kind: 'conflicting_green'; from: number; to: number; junctions?: number[] }
  | { kind: 'walk_during_green'; from: number; to: number; junctions?: number[] };

export interface TrafficSimOptions {
  graph: GraphSnapshot;
  spec: TrafficSpec;
  /** Defaults to spec.simulation.seed. */
  seed?: number;
  /** 'all' (default) or node ids that carry a placed signal. */
  junctions?: 'all' | readonly number[];
  overrides?: TrafficSimOverrides;
  faults?: readonly TrafficFault[];
}

export interface JunctionSnapshot {
  nodeId: number;
  /** Plan name, or null for an unsignalled zebra (always walk). */
  plan: string | null;
  signals: Record<string, Signal>;
  /** Per crosswalk id (one per arm); only for junctions with crosswalk: true. */
  crosswalks: Record<string, CrosswalkState>;
  queues: Record<string, number>;
  pedWaiting: Record<string, number>;
  served: { vehicles: number; pedestrians: number };
  /** Longest wait so far (s), including vehicles / pedestrians still waiting. */
  maxWait: { vehicle: number; pedestrian: number };
}
export interface TrafficSnapshot {
  time: number;
  junctions: JunctionSnapshot[];
}

export interface JunctionMetrics {
  nodeId: number;
  plan: string | null;
  /** Controller cycle length (s); 0 for a zebra. */
  cycle: number;
  /** Time-averaged vehicles queued at the junction (all groups). */
  avgQueue: number;
  maxQueue: number;
  vehiclesServed: number;
  /** Vehicles served per hour of simulated time. */
  throughputPerHour: number;
  pedestriansServed: number;
  maxVehicleWait: number;
  maxPedestrianWait: number;
  violations: number;
}
export interface TrafficRunResult {
  /** First MAX_STORED_VIOLATIONS violations (see traffic-invariants.ts). */
  violations: Violation[];
  /** Exact number of violations, stored or not. */
  violationCount: number;
  metrics: JunctionMetrics[];
}

export interface TrafficSim {
  step(dt: number): void;
  snapshot(): TrafficSnapshot;
  run(seconds: number, dt?: number): TrafficRunResult;
  metrics(): JunctionMetrics[];
  violations(): Violation[];
  readonly time: number;
}

/** FIFO of arrival times. */
class Fifo {
  private items: number[] = [];
  private head = 0;
  get length(): number {
    return this.items.length - this.head;
  }
  push(t: number): void {
    this.items.push(t);
  }
  peek(): number | undefined {
    return this.items[this.head];
  }
  shift(): number {
    const v = this.items[this.head++]!;
    if (this.head > 1024 && this.head * 2 > this.items.length) {
      this.items = this.items.slice(this.head);
      this.head = 0;
    }
    return v;
  }
}

interface GroupSim {
  name: string;
  /** veh/s arriving (sum of arms). */
  arrival: number;
  /** veh/s leaving on green (saturation_flow * arms). */
  discharge: number;
  queue: Fifo;
  credit: number;
  rng: Rng;
}
interface CrosswalkSim {
  id: string;
  group: string;
  /** ped/s arriving; 0 when the junction has no crosswalk (state is still observed). */
  arrival: number;
  waiting: Fifo;
  rng: Rng;
}
interface JunctionSim {
  nodeId: number;
  plan: string | null;
  controller: SignalController | null;
  groups: GroupSim[];
  crosswalks: CrosswalkSim[];
  hasCrosswalk: boolean;
  signals: Record<string, Signal>;
  cwState: Record<string, CrosswalkState>;
  released: Record<string, number>;
  servedVeh: number;
  servedPed: number;
  maxVehWait: number;
  maxPedWait: number;
  queueSeconds: number;
  maxQueue: number;
}

/** Poisson(lambda) by inversion of products (Knuth); lambda is small (rate * dt). Always draws >= 1 number. */
function poisson(rng: Rng, lambda: number): number {
  if (lambda <= 0) {
    rng.next();
    return 0;
  }
  const limit = Math.exp(-lambda);
  let k = 0;
  let p = rng.next();
  while (p > limit) {
    k++;
    p *= rng.next();
  }
  return k;
}

/** Plan group names in declared order: junction group i maps to the i-th declared group. */
export const planGroupNames = (plan: SignalPlan): string[] => Object.keys(plan.groups);

export function createTrafficSim(opts: TrafficSimOptions): TrafficSim {
  const { graph, spec } = opts;
  const seed = opts.seed ?? spec.simulation.seed;
  const ov = opts.overrides ?? {};
  const mult = ov.demandMultiplier ?? 1;
  const faults = opts.faults ?? [];
  const root = createRng(seed);
  const d = spec.demand;
  const perArm = (a: Approach) => (d.arrivalsPerMin[a.cls] / 60) * mult;

  const placed = placeSignals(graph, spec);
  let chosen = placed;
  if (opts.junctions !== undefined && opts.junctions !== 'all') {
    const want = new Set(opts.junctions);
    chosen = placed.filter((p) => want.has(p.junctionNodeId));
    const missing = [...want].filter((id) => !placed.some((p) => p.junctionNodeId === id));
    if (missing.length > 0) throw new Error(`traffic sim: no placed signal at node(s) ${missing.join(', ')}`);
  }
  const junctionByNode = new Map(findJunctions(graph).map((j) => [j.nodeId, j]));

  const sims: JunctionSim[] = [];
  const monitorSpecs: MonitoredJunction[] = [];
  for (const p of chosen) {
    const j = junctionByNode.get(p.junctionNodeId)!;
    const groups = groupApproaches(j);
    const base: JunctionSim = {
      nodeId: p.junctionNodeId, plan: p.plan, controller: null, groups: [], crosswalks: [], hasCrosswalk: p.crosswalk,
      signals: {}, cwState: {}, released: {}, servedVeh: 0, servedPed: 0, maxVehWait: 0, maxPedWait: 0, queueSeconds: 0, maxQueue: 0,
    };
    const pedRate = p.crosswalk ? (d.pedestriansPerMin / 60) * mult : 0;
    if (p.plan === null) {
      // Unsignalled zebra: always walk, vehicles never blocked (no queue).
      j.approaches.forEach((_, k) => {
        const id = `c${k}`;
        base.crosswalks.push({ id, group: '', arrival: pedRate, waiting: new Fifo(), rng: root.fork(`ped:${p.junctionNodeId}:${id}`) });
      });
      sims.push(base);
      monitorSpecs.push({ id: p.junctionNodeId, conflicts: {}, requiredAllRed: 0 });
      continue;
    }
    const specPlan = spec.plans[p.plan]!;
    const names = planGroupNames(specPlan);
    if (groups.length > names.length) {
      throw new Error(`traffic sim: junction ${p.junctionNodeId} has ${groups.length} approach groups but plan ${p.plan} has ${names.length}`);
    }
    const plan: SignalPlan = {
      ...specPlan,
      allRed: ov.allRed ?? specPlan.allRed,
      phases: specPlan.phases.map((ph) => (ph.kind === 'vehicle' ? { ...ph, green: ph.green * (ov.greenScale ?? 1) } : ph)),
    };
    const present = groups.map((g) => names[g.index]!);
    base.controller = createSignalController(plan, present);
    groups.forEach((g) => {
      const name = names[g.index]!;
      base.groups.push({
        name,
        arrival: g.approaches.reduce((s, a) => s + perArm(a), 0),
        discharge: d.saturationFlow * g.approaches.length,
        queue: new Fifo(),
        credit: 0,
        rng: root.fork(`veh:${p.junctionNodeId}:${name}`),
      });
      for (const a of g.approaches) {
        const id = `c${j.approaches.indexOf(a)}`;
        base.crosswalks.push({ id, group: name, arrival: pedRate, waiting: new Fifo(), rng: root.fork(`ped:${p.junctionNodeId}:${id}`) });
      }
    });
    base.crosswalks.sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)));
    sims.push(base);
    const conflicts: Record<string, string[]> = {};
    for (const n of present) conflicts[n] = specPlan.groups[n]!.filter((o) => present.includes(o));
    monitorSpecs.push({ id: p.junctionNodeId, conflicts, requiredAllRed: specPlan.allRed });
  }
  const monitor: InvariantMonitor = createInvariantMonitor(monitorSpecs);

  let time = 0;
  let elapsed = 0;

  const faultActive = (kind: TrafficFault['kind'], nodeId: number) =>
    faults.some((f) => f.kind === kind && time >= f.from && time < f.to && (!f.junctions || f.junctions.includes(nodeId)));

  /** Observed state at the current time (controller state, then any injected fault). */
  const observe = (js: JunctionSim) => {
    const signals: Record<string, Signal> = {};
    const cw: Record<string, CrosswalkState> = {};
    if (!js.controller) {
      for (const c of js.crosswalks) cw[c.id] = 'walk';
    } else {
      const st = js.controller.state();
      for (const g of js.groups) signals[g.name] = st.groups[g.name] ?? 'red';
      for (const c of js.crosswalks) cw[c.id] = st.crosswalks[c.group] ?? 'dont_walk';
      if (faultActive('conflicting_green', js.nodeId)) for (const g of js.groups) signals[g.name] = 'green';
      if (faultActive('walk_during_green', js.nodeId) && Object.values(signals).includes('green')) {
        for (const c of js.crosswalks) cw[c.id] = 'walk';
      }
    }
    js.signals = signals;
    js.cwState = cw;
  };
  for (const js of sims) observe(js);

  const step = (dt: number) => {
    if (!(dt > 0)) throw new Error(`traffic sim: dt must be > 0, got ${dt}`);
    time += dt;
    elapsed += dt;
    for (const js of sims) {
      js.controller?.step(dt);
      observe(js);
      // vehicles: arrive, then discharge (an arrival on an empty green leaves at once)
      let queued = 0;
      for (const g of js.groups) {
        const n = poisson(g.rng, g.arrival * dt);
        for (let i = 0; i < n; i++) g.queue.push(time);
        const s = js.signals[g.name];
        const rate = s === 'green' ? g.discharge : s === 'yellow' ? g.discharge * d.yellowDischarge : 0;
        if (rate === 0) g.credit = 0;
        else {
          g.credit += rate * dt;
          while (g.credit >= 1 && g.queue.length > 0) {
            g.credit -= 1;
            js.maxVehWait = Math.max(js.maxVehWait, time - g.queue.shift());
            js.servedVeh++;
          }
          if (g.queue.length === 0) g.credit = Math.min(g.credit, 1);
        }
        queued += g.queue.length;
      }
      js.queueSeconds += queued * dt;
      js.maxQueue = Math.max(js.maxQueue, queued);
      // pedestrians: arrive, everyone waiting crosses on walk
      const released: Record<string, number> = {};
      for (const c of js.crosswalks) {
        const n = poisson(c.rng, c.arrival * dt);
        for (let i = 0; i < n; i++) c.waiting.push(time);
        released[c.id] = 0;
        if (js.cwState[c.id] === 'walk') {
          while (c.waiting.length > 0) {
            js.maxPedWait = Math.max(js.maxPedWait, time - c.waiting.shift());
            js.servedPed++;
            released[c.id]!++;
          }
        }
      }
      js.released = released;
      monitor.observe(time, js.nodeId, { signals: js.signals, crosswalks: js.cwState, pedReleased: released });
    }
  };

  const oldest = (q: Fifo) => {
    const h = q.peek();
    return h === undefined ? 0 : time - h;
  };

  const snapshot = (): TrafficSnapshot => ({
    time,
    junctions: sims.map((js) => ({
      nodeId: js.nodeId,
      plan: js.plan,
      signals: { ...js.signals },
      crosswalks: js.hasCrosswalk ? { ...js.cwState } : {},
      queues: Object.fromEntries(js.groups.map((g) => [g.name, g.queue.length])),
      pedWaiting: js.hasCrosswalk ? Object.fromEntries(js.crosswalks.map((c) => [c.id, c.waiting.length])) : {},
      served: { vehicles: js.servedVeh, pedestrians: js.servedPed },
      maxWait: {
        vehicle: Math.max(js.maxVehWait, ...js.groups.map((g) => oldest(g.queue))),
        pedestrian: Math.max(js.maxPedWait, ...js.crosswalks.map((c) => oldest(c.waiting))),
      },
    })),
  });

  const metrics = (): JunctionMetrics[] =>
    snapshot().junctions.map((s, i) => {
      const js = sims[i]!;
      return {
        nodeId: s.nodeId,
        plan: s.plan,
        cycle: js.controller?.cycle ?? 0,
        avgQueue: elapsed > 0 ? js.queueSeconds / elapsed : 0,
        maxQueue: js.maxQueue,
        vehiclesServed: js.servedVeh,
        throughputPerHour: elapsed > 0 ? (js.servedVeh * 3600) / elapsed : 0,
        pedestriansServed: js.servedPed,
        maxVehicleWait: s.maxWait.vehicle,
        maxPedestrianWait: s.maxWait.pedestrian,
        violations: monitor.count(s.nodeId),
      };
    });

  return {
    step,
    snapshot,
    metrics,
    violations: () => monitor.violations(),
    get time() {
      return time;
    },
    run(seconds, dt = spec.simulation.dt) {
      const n = Math.round(seconds / dt);
      for (let i = 0; i < n; i++) step(dt);
      return { violations: monitor.violations(), violationCount: monitor.count(), metrics: metrics() };
    },
  };
}
