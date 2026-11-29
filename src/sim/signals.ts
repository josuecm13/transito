/** Pure, deterministic traffic signal controller (specs/traffic). No clock, no randomness. */

export type Signal = 'green' | 'yellow' | 'red';
export type CrosswalkState = 'walk' | 'clear' | 'dont_walk';

export interface VehiclePhase {
  kind: 'vehicle';
  groups: string[];
  green: number;
  yellow: number;
}
export interface PedestrianPhase {
  kind: 'pedestrian';
}
export type Phase = VehiclePhase | PedestrianPhase;

export interface SignalPlan {
  /** group -> groups it conflicts with (symmetric). */
  groups: Record<string, string[]>;
  allRed: number;
  pedestrianWalk: number;
  pedestrianClear: number;
  phases: Phase[];
}

export interface SignalState {
  time: number;
  phaseIndex: number;
  groups: Record<string, Signal>;
  crosswalks: Record<string, CrosswalkState>;
}

export interface SignalController {
  step(dt: number): void;
  state(): SignalState;
  readonly cycle: number;
}

const EPS = 1e-9;

/**
 * `groups` are the approach groups present at this junction (subset of plan.groups).
 * Phases with none of them are skipped. Each phase ends with an all-red gap.
 */
export function createSignalController(plan: SignalPlan, groups: readonly string[]): SignalController {
  const present = new Set(groups);
  const phases: { index: number; phase: Phase }[] = [];
  plan.phases.forEach((phase, index) => {
    if (phase.kind === 'pedestrian' || phase.groups.some((g) => present.has(g))) phases.push({ index, phase });
  });
  if (phases.length === 0) throw new Error('signal plan has no phase for the given groups');

  // Segments: [start, end, phaseIdx, kind]
  type Seg = { start: number; end: number; phaseIndex: number; kind: 'green' | 'yellow' | 'walk' | 'clear' | 'all_red'; groups: readonly string[] };
  const segs: Seg[] = [];
  let t = 0;
  const push = (len: number, phaseIndex: number, kind: Seg['kind'], g: readonly string[]) => {
    if (len <= 0) return;
    segs.push({ start: t, end: t + len, phaseIndex, kind, groups: g });
    t += len;
  };
  for (const { index, phase } of phases) {
    if (phase.kind === 'vehicle') {
      const g = phase.groups.filter((x) => present.has(x));
      push(phase.green, index, 'green', g);
      push(phase.yellow, index, 'yellow', g);
    } else {
      push(plan.pedestrianWalk, index, 'walk', []);
      push(plan.pedestrianClear, index, 'clear', []);
    }
    push(plan.allRed, index, 'all_red', []);
  }
  const cycle = t;
  let time = 0;

  return {
    cycle,
    step(dt: number) {
      time += dt;
    },
    state(): SignalState {
      const local = (time % cycle) + EPS;
      const seg = segs.find((s) => local >= s.start && local < s.end) ?? segs[segs.length - 1]!;
      const out: Record<string, Signal> = {};
      for (const g of groups) out[g] = 'red';
      if (seg.kind === 'green' || seg.kind === 'yellow') for (const g of seg.groups) out[g] = seg.kind;
      const cw: CrosswalkState = seg.kind === 'walk' ? 'walk' : seg.kind === 'clear' ? 'clear' : 'dont_walk';
      const crosswalks: Record<string, CrosswalkState> = {};
      for (const g of groups) crosswalks[g] = cw;
      return { time, phaseIndex: seg.phaseIndex, groups: out, crosswalks };
    },
  };
}
