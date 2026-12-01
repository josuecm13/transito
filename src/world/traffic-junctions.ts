import type { GraphSnapshot } from './streets/planar-graph.ts';
import { CLASS_RANK } from './streets/planar-graph.ts';
import { classifyJunctions } from './traffic-priority.ts';
import type { TrafficOverride, TrafficSpec } from './traffic-spec.ts';

/** Arms of a node closer than this (radians, 10 degrees) are one approach (parallel edges, near-coincident arms). */
export const APPROACH_MERGE_ANGLE = (10 * Math.PI) / 180;

export type JunctionClass = 'avenue' | 'collector' | 'local' | 'alley';

export interface Approach {
  /** Direction from the junction node along the arm (radians, atan2(dy, dx), range -PI..PI). */
  angle: number;
  /** Highest class among the merged edges. */
  cls: JunctionClass;
  /** Widest merged edge (m). */
  width: number;
  edgeIds: number[];
}
export interface Junction {
  nodeId: number;
  x: number;
  y: number;
  /** Sorted by angle ascending. */
  approaches: Approach[];
  /** Class of group 0 and of group 1 (see groupApproaches); rules match on this unordered pair. */
  classPair: [JunctionClass, JunctionClass];
}
export interface ApproachGroup {
  /** 0-based; group 0 is the main group (highest class, then more arms, then smaller angle). */
  index: number;
  approaches: Approach[];
}
export interface PlacedSignal {
  junctionNodeId: number;
  x: number;
  y: number;
  /** Plan name, or null: no phases (a crosswalk-only junction when `crosswalk` is true). */
  plan: string | null;
  crosswalk: boolean;
  source: 'rule' | 'override';
}

const rank = (c: JunctionClass): number => CLASS_RANK[c];

/**
 * Real junctions of a street graph: nodes with >= 3 distinct approaches, counting only non-frame edges
 * (cls 'frame' = coast, limit, area border, connector: never a junction arm). Edges that join the same
 * two nodes (parallel) or leave within APPROACH_MERGE_ANGLE of each other count as one approach, so a node
 * with a doubled edge and one more arm is not a junction. Self-loops are ignored. Sorted by node id.
 */
export function findJunctions(graph: GraphSnapshot): Junction[] {
  const pos = new Map(graph.nodes.map((n) => [n.id, n]));
  const arms = new Map<number, { angle: number; cls: JunctionClass; width: number; id: number }[]>();
  for (const e of [...graph.edges].sort((p, q) => p.id - q.id)) {
    if (e.cls === 'frame' || e.a === e.b) continue;
    for (const [from, to] of [[e.a, e.b], [e.b, e.a]] as const) {
      const f = pos.get(from);
      const t = pos.get(to);
      if (!f || !t) continue;
      const list = arms.get(from) ?? [];
      list.push({ angle: Math.atan2(t.y - f.y, t.x - f.x), cls: e.cls, width: e.width, id: e.id });
      arms.set(from, list);
    }
  }
  const out: Junction[] = [];
  for (const nodeId of [...arms.keys()].sort((a, b) => a - b)) {
    const list = arms.get(nodeId)!.sort((a, b) => a.angle - b.angle || a.id - b.id);
    if (list.length < 3) continue;
    const approaches: Approach[] = [];
    for (const arm of list) {
      const last = approaches[approaches.length - 1];
      if (last && arm.angle - last.angle < APPROACH_MERGE_ANGLE) {
        last.edgeIds.push(arm.id);
        last.width = Math.max(last.width, arm.width);
        if (rank(arm.cls) > rank(last.cls)) last.cls = arm.cls;
      } else approaches.push({ angle: arm.angle, cls: arm.cls, width: arm.width, edgeIds: [arm.id] });
    }
    // wrap-around: the last approach may sit within the merge angle of the first (across -PI / PI)
    while (approaches.length > 1) {
      const first = approaches[0]!;
      const last = approaches[approaches.length - 1]!;
      if (first.angle + 2 * Math.PI - last.angle >= APPROACH_MERGE_ANGLE) break;
      last.edgeIds.push(...first.edgeIds);
      last.width = Math.max(last.width, first.width);
      if (rank(first.cls) > rank(last.cls)) last.cls = first.cls;
      approaches.shift();
    }
    if (approaches.length < 3) continue;
    const n = pos.get(nodeId)!;
    const junction: Junction = { nodeId, x: n.x, y: n.y, approaches, classPair: ['alley', 'alley'] };
    // Pair = class of the two main groups (the through road and what crosses it), so an avenue with a side
    // street is avenue/local, not avenue/avenue.
    const [g0, g1] = groupApproaches(junction);
    const top = (g: ApproachGroup) => g.approaches.map((x) => x.cls).sort((p, q) => rank(q) - rank(p))[0]!;
    junction.classPair = [top(g0!), top(g1!)];
    out.push(junction);
  }
  return out;
}

const sepOf = (a: number, b: number): number => {
  const d = Math.abs(a - b) % (2 * Math.PI);
  return d > Math.PI ? 2 * Math.PI - d : d;
};

/**
 * Approach groups for the signal controller (group index -> plan group by position: group 0 is the plan's
 * first group, e.g. `avenue` in avenue_side). Arms in the same group are green together.
 * - 3 arms (T): the two arms closest to opposite (separation nearest 180 degrees) form the through group;
 *   the stem is its own group.
 * - 4 arms: opposite arms (1st+3rd, 2nd+4th by angle) share a group.
 * - 5+ arms: documented fallback, one group per arm (no two arms are ever green together).
 * Groups are ordered main-first: highest class, then more arms, then smaller angle.
 */
export function groupApproaches(junction: Junction): ApproachGroup[] {
  const a = junction.approaches;
  let sets: Approach[][];
  if (a.length === 3) {
    let best: [number, number] = [0, 1];
    let bestDelta = Infinity;
    for (const [i, j] of [[0, 1], [0, 2], [1, 2]] as const) {
      const delta = Math.abs(sepOf(a[i]!.angle, a[j]!.angle) - Math.PI);
      if (delta < bestDelta - 1e-12) {
        bestDelta = delta;
        best = [i, j];
      }
    }
    const stem = [0, 1, 2].find((k) => k !== best[0] && k !== best[1])!;
    sets = [[a[best[0]]!, a[best[1]]!], [a[stem]!]];
  } else if (a.length === 4) {
    sets = [[a[0]!, a[2]!], [a[1]!, a[3]!]];
  } else sets = a.map((x) => [x]);
  const key = (s: Approach[]) => Math.max(...s.map((x) => rank(x.cls)));
  sets.sort((p, q) => key(q) - key(p) || q.length - p.length || p[0]!.angle - q[0]!.angle);
  return sets.map((approaches, index) => ({ index, approaches }));
}

type MatchResult = { override: number; junction: Junction | null };

/** Nearest junction within each override's tolerance (ties: lower node id), or null. */
function matchOverrides(junctions: Junction[], overrides: TrafficOverride[]): MatchResult[] {
  return overrides.map((o, override) => {
    let best: Junction | null = null;
    let bestD = Infinity;
    for (const j of junctions) {
      const d = Math.hypot(j.x - o.at[0], j.y - o.at[1]);
      if (d <= o.tolerance && d < bestD - 1e-12) {
        best = j;
        bestD = d;
      }
    }
    return { override, junction: best };
  });
}

const sameClasses = (rule: [string, string], pair: [string, string]) =>
  (rule[0] === pair[0] && rule[1] === pair[1]) || (rule[0] === pair[1] && rule[1] === pair[0]);

/**
 * Signals from rules (class pair of the junction) then overrides (coordinate). A junction gets an entry only
 * when the result has a plan or a crosswalk; `plan: null` + `crosswalk: true` is an unsignalled zebra.
 * Sorted by node id. With `spec.priority` the rule is decided by `classifyJunctions` instead of the class pair: only a `signal` control
 * gets a plan (the class-pair rule still names which plan), only a `signal` or `all-way-stop` keeps its zebra, and stop / yield / none
 * junctions get neither (their signs are a later step). Overrides apply on top either way.
 */
export function placeSignals(graph: GraphSnapshot, spec: TrafficSpec): PlacedSignal[] {
  const junctions = findJunctions(graph);
  const byOverride = new Map<number, TrafficOverride>();
  matchOverrides(junctions, spec.overrides).forEach((m, i) => {
    if (!m.junction) return;
    // two overrides on one junction is a validateOverrides problem; here the later one wins deterministically
    byOverride.set(m.junction.nodeId, spec.overrides[i]!);
  });
  const out: PlacedSignal[] = [];
  const controls = spec.priority ? new Map(classifyJunctions(graph, spec).map((c) => [c.nodeId, c.control])) : undefined;
  for (const j of junctions) {
    const rule = spec.rules.find((r) => sameClasses(r.between, j.classPair));
    const control = controls?.get(j.nodeId);
    let plan: string | null = control === undefined ? (rule ? rule.plan : null) : control === 'signal' && rule ? rule.plan : null;
    let crosswalk = control === undefined ? (rule ? rule.crosswalk : false) : (control === 'signal' || control === 'all-way-stop') && (rule ? rule.crosswalk : control === 'signal');
    let source: 'rule' | 'override' = 'rule';
    const o = byOverride.get(j.nodeId);
    if (o) {
      source = 'override';
      if (o.plan !== undefined) plan = o.plan;
      if (o.crosswalk !== undefined) crosswalk = o.crosswalk;
    }
    if (plan === null && !crosswalk) continue;
    out.push({ junctionNodeId: j.nodeId, x: j.x, y: j.y, plan, crosswalk, source });
  }
  return out;
}

/**
 * Drift guard: street generation is seeded, but any change to it moves junctions. Every override must match
 * a junction within its tolerance and no junction may be claimed by two overrides. Returns problems (empty = ok).
 */
export function validateOverrides(graph: GraphSnapshot, spec: TrafficSpec): string[] {
  const problems: string[] = [];
  const claimed = new Map<number, number>();
  matchOverrides(findJunctions(graph), spec.overrides).forEach((m, i) => {
    const o = spec.overrides[i]!;
    if (!m.junction) {
      problems.push(`overrides[${i}]: no junction within ${o.tolerance} m of [${o.at[0]}, ${o.at[1]}]`);
      return;
    }
    const prev = claimed.get(m.junction.nodeId);
    if (prev !== undefined) problems.push(`overrides[${i}]: same junction (node ${m.junction.nodeId}) as overrides[${prev}]`);
    else claimed.set(m.junction.nodeId, i);
  });
  return problems;
}
