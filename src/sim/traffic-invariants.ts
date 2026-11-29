/**
 * Invariant monitor for the headless traffic simulator (specs/traffic/README.md, "Monitor de invariantes").
 *
 * It sees only the observed per-step state of each junction (signal per group, state per crosswalk, pedestrians
 * released per crosswalk) and the spec's conflict table and all_red minimum. It never reads the controller's
 * segments or phase bookkeeping: gaps are measured from the observed trace.
 *
 * Sampling: a state is observed at the end of each step. The observed gap (first sample of the new state minus
 * the last sample of the old one) is always >= the real gap, so a correct gap is never flagged, and any real gap
 * shorter than `all_red - dt` is always flagged.
 */
import type { CrosswalkState, Signal } from './signals.ts';

export type ViolationKind = 'overlap' | 'gap' | 'walk' | 'ped_gap';

export interface Violation {
  time: number;
  junction: number;
  kind: ViolationKind;
  detail: string;
}

export interface MonitoredJunction {
  id: number;
  /** group -> conflicting groups (symmetric), from the spec plan. */
  conflicts: Record<string, readonly string[]>;
  /** Minimum all-red gap required by the spec (s). */
  requiredAllRed: number;
}

export interface ObservedJunction {
  signals: Readonly<Record<string, Signal>>;
  crosswalks: Readonly<Record<string, CrosswalkState>>;
  /** Pedestrians that stepped off the curb this step, per crosswalk. */
  pedReleased: Readonly<Record<string, number>>;
}

export interface InvariantMonitor {
  observe(time: number, junction: number, obs: ObservedJunction): void;
  /** The first MAX_STORED_VIOLATIONS violations, in order (a broken run can produce one per step). */
  violations(): Violation[];
  /** Exact number of violations (all, or for one junction), including those not stored. */
  count(junction?: number): number;
}

/** Stored violations cap: a constant fault would otherwise grow memory by one record per step. */
export const MAX_STORED_VIOLATIONS = 1000;

/** Floating-point slack only; sampling never shrinks an observed gap (see header). */
const FP = 1e-6;

interface Track {
  spec: MonitoredJunction;
  groups: string[];
  prev: Map<string, Signal>;
  lastLive: Map<string, number>;
  prevPedActive: boolean | undefined;
  pedLastActive: number | undefined;
}

export function createInvariantMonitor(junctions: readonly MonitoredJunction[]): InvariantMonitor {
  const tracks = new Map<number, Track>();
  for (const j of junctions) {
    tracks.set(j.id, { spec: j, groups: Object.keys(j.conflicts), prev: new Map(), lastLive: new Map(), prevPedActive: undefined, pedLastActive: undefined });
  }
  const out: Violation[] = [];
  let total = 0;
  const perJunction = new Map<number, number>();
  const report = (time: number, junction: number, kind: ViolationKind, detail: string) => {
    total++;
    if (out.length < MAX_STORED_VIOLATIONS) out.push({ time, junction, kind, detail });
    perJunction.set(junction, (perJunction.get(junction) ?? 0) + 1);
  };

  return {
    observe(time, id, obs) {
      const tr = tracks.get(id);
      if (!tr) throw new Error(`invariant monitor: unknown junction ${id}`);
      const { conflicts, requiredAllRed: req } = tr.spec;
      const live = tr.groups.filter((g) => (obs.signals[g] ?? 'red') !== 'red');

      // (a) no two conflicting groups green/yellow together
      for (let i = 0; i < live.length; i++) for (let k = i + 1; k < live.length; k++) {
        const a = live[i]!;
        const b = live[k]!;
        if (conflicts[a]?.includes(b)) report(time, id, 'overlap', `${a} ${obs.signals[a]} with ${b} ${obs.signals[b]}`);
      }

      // (b) + (d, vehicle side): a group entering green/yellow from red needs req s since every conflicting
      // group and since the last walk/clear.
      for (const g of live) {
        if (tr.prev.get(g) !== 'red') continue; // first sample, or already live
        for (const o of conflicts[g] ?? []) {
          const last = tr.lastLive.get(o);
          if (last !== undefined && time - last < req - FP) report(time, id, 'gap', `${g} live ${(time - last).toFixed(3)} s after ${o} (needs ${req} s)`);
        }
        if (tr.pedLastActive !== undefined && time - tr.pedLastActive < req - FP) {
          report(time, id, 'ped_gap', `${g} live ${(time - tr.pedLastActive).toFixed(3)} s after walk/clear (needs ${req} s)`);
        }
      }

      // (c) walk/clear only with every vehicle group red; pedestrians leave only on walk
      const cws = Object.entries(obs.crosswalks);
      const pedActive = cws.some(([, s]) => s !== 'dont_walk');
      if (pedActive && live.length > 0) report(time, id, 'walk', `crosswalk walk/clear while ${live.join('+')} live`);
      for (const [cw, n] of Object.entries(obs.pedReleased)) {
        if (n <= 0) continue;
        if (obs.crosswalks[cw] !== 'walk') report(time, id, 'walk', `${n} pedestrians released at ${cw} on ${obs.crosswalks[cw] ?? 'no crosswalk'}`);
        else if (live.length > 0) report(time, id, 'walk', `${n} pedestrians released at ${cw} while ${live.join('+')} live`);
      }

      // (d, pedestrian side): walk starts req s after the last live vehicle group
      if (pedActive && tr.prevPedActive === false) {
        let lastVeh: number | undefined;
        for (const t of tr.lastLive.values()) lastVeh = lastVeh === undefined ? t : Math.max(lastVeh, t);
        if (lastVeh !== undefined && time - lastVeh < req - FP) report(time, id, 'ped_gap', `walk ${(time - lastVeh).toFixed(3)} s after vehicles (needs ${req} s)`);
      }

      for (const g of tr.groups) {
        const s = obs.signals[g] ?? 'red';
        if (s !== 'red') tr.lastLive.set(g, time);
        tr.prev.set(g, s);
      }
      if (pedActive) tr.pedLastActive = time;
      tr.prevPedActive = pedActive;
    },
    violations: () => out.slice(),
    count: (junction) => (junction === undefined ? total : (perJunction.get(junction) ?? 0)),
  };
}
