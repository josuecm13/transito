import type { GraphSnapshot } from './streets/planar-graph.ts';
import { CLASS_RANK } from './streets/planar-graph.ts';
import { findJunctions, groupApproaches, type Approach, type ApproachGroup, type Junction, type JunctionClass } from './traffic-junctions.ts';
import type { TrafficSpec } from './traffic-spec.ts';

/** How a junction is controlled (specs/traffic/README.md "Prioridad y control"). */
export type Control = 'signal' | 'all-way-stop' | 'stop' | 'yield' | 'none';
/** What one approach faces: the major road's arms are `through` (or share the junction's all-way / signal / free state). */
export type ArmLabel = 'through' | 'stop' | 'yield' | 'signal' | 'free';

export interface ControlledApproach {
  angle: number;
  edgeIds: number[];
  label: ArmLabel;
}
export interface JunctionControl {
  nodeId: number;
  x: number;
  y: number;
  control: Control;
  /** Class of the major road / of the merged minor arms. */
  majorClass: JunctionClass;
  minorClass: JunctionClass;
  /** The major road is a root: one of the declared `priority.roots` routes. */
  majorIsRoot: boolean;
  /** Minor share of the junction's demand (0..1). */
  minorShare: number;
  approaches: ControlledApproach[];
}

interface GroupInfo {
  group: ApproachGroup;
  cls: JunctionClass;
  root: boolean;
  demand: number;
  depth: number;
}

/**
 * `declared`: every edge whose `routeId` is one of `priority.roots` (the only edges that count as a root for priority and control).
 * `sources`: where the hop depth starts: the declared edges, plus, in a connected component of the street graph with none (a sector
 * the roots do not reach), its highest-class edges, so every junction still has a defined distance from a main road.
 */
function rootEdges(graph: GraphSnapshot, roots: readonly string[]): { declared: Set<number>; sources: Set<number> } {
  const edges = graph.edges.filter((e) => e.cls !== 'frame' && e.a !== e.b);
  const parent = new Map<number, number>();
  const find = (n: number): number => {
    let r = n;
    while ((parent.get(r) ?? r) !== r) r = parent.get(r)!;
    parent.set(n, r);
    return r;
  };
  for (const e of edges) parent.set(find(e.a), find(e.b));
  const byComp = new Map<number, typeof edges>();
  for (const e of edges) {
    const c = find(e.a);
    const l = byComp.get(c);
    if (l) l.push(e);
    else byComp.set(c, [e]);
  }
  const declaredIds = new Set<number>();
  const sources = new Set<number>();
  for (const list of byComp.values()) {
    const declared = list.filter((e) => e.routeId !== undefined && roots.includes(e.routeId));
    if (declared.length > 0) {
      for (const e of declared) (declaredIds.add(e.id), sources.add(e.id));
      continue;
    }
    const top = Math.max(...list.map((e) => CLASS_RANK[e.cls]));
    for (const e of list) if (CLASS_RANK[e.cls] === top) sources.add(e.id);
  }
  return { declared: declaredIds, sources };
}

/** Hops from the root edges (multi-source BFS over street nodes); an edge's depth is the smaller of its end nodes'. */
function edgeDepths(graph: GraphSnapshot, rootIds: ReadonlySet<number>): Map<number, number> {
  const edges = graph.edges.filter((e) => e.cls !== 'frame' && e.a !== e.b);
  const adj = new Map<number, number[]>();
  for (const e of edges) {
    for (const [u, v] of [[e.a, e.b], [e.b, e.a]] as const) {
      const l = adj.get(u);
      if (l) l.push(v);
      else adj.set(u, [v]);
    }
  }
  const dist = new Map<number, number>();
  let frontier: number[] = [];
  for (const e of edges) {
    if (!rootIds.has(e.id)) continue;
    for (const n of [e.a, e.b]) if (!dist.has(n)) (dist.set(n, 0), frontier.push(n));
  }
  for (let d = 1; frontier.length > 0; d++) {
    const next: number[] = [];
    for (const u of frontier) for (const v of adj.get(u) ?? []) if (!dist.has(v)) (dist.set(v, d), next.push(v));
    frontier = next;
  }
  return new Map(edges.map((e) => [e.id, Math.min(dist.get(e.a) ?? Infinity, dist.get(e.b) ?? Infinity)]));
}

const rank = (c: JunctionClass): number => CLASS_RANK[c];
const topClass = (as: readonly Approach[]): JunctionClass => as.map((a) => a.cls).sort((p, q) => rank(q) - rank(p))[0]!;

/**
 * Control of every junction from `spec.priority` (throws when the spec has none). Deterministic: sorted by node id, every tie
 * broken by data (root, class, demand, hops from the root, smallest angle).
 *
 * Priority: the group that carries a declared root edge wins; then the higher street class, the higher demand, the fewer hops from the
 * root. The winner is the major road; all other arms are the minor side. Control, first match:
 *   none          both sides local or smaller and the major road is not a root
 *   signal        the major class is avenue and the minor class >= signal_min_class (root_signal_min_class when the major road is a root)
 *   all-way-stop  equal classes, the major road is not a root, and minor demand share >= all_way_ratio
 *   yield         one minor arm, exactly yield_class_gap classes below, demand <= yield_max_arm_demand
 *   stop          otherwise: the minor arms stop
 * Then the minimum spacing: of signals closer than `min_signal_spacing`, the strongest (demand, then arms, then lower node id) keeps its
 * signal and the others are decided again without the signal branch (a stop sign for the minor road).
 */
export function classifyJunctions(graph: GraphSnapshot, spec: TrafficSpec): JunctionControl[] {
  const pr = spec.priority;
  if (!pr) throw new Error('classifyJunctions: the traffic spec has no `priority` section');
  const { declared: roots, sources } = rootEdges(graph, pr.roots);
  const depth = edgeDepths(graph, sources);
  const demandOf = (c: JunctionClass): number => spec.demand.arrivalsPerMin[c];
  const out: JunctionControl[] = [];
  const candidates: { index: number; strength: number; arms: number; redo: () => JunctionControl }[] = [];
  for (const j of findJunctions(graph)) {
    const infos: GroupInfo[] = groupApproaches(j).map((group) => ({
      group,
      cls: topClass(group.approaches),
      root: group.approaches.some((a) => a.edgeIds.some((id) => roots.has(id))),
      demand: group.approaches.reduce((s, a) => s + demandOf(a.cls), 0),
      depth: Math.min(...group.approaches.flatMap((a) => a.edgeIds.map((id) => depth.get(id) ?? Infinity))),
    }));
    const minAngle = (g: GroupInfo): number => Math.min(...g.group.approaches.map((a) => a.angle));
    infos.sort((p, q) => Number(q.root) - Number(p.root) || rank(q.cls) - rank(p.cls) || q.demand - p.demand || p.depth - q.depth || minAngle(p) - minAngle(q));
    const major = infos[0]!;
    const minors = infos.slice(1);
    const minorArms = minors.flatMap((g) => g.group.approaches);
    const minorClass = topClass(minorArms);
    const minorDemand = minors.reduce((s, g) => s + g.demand, 0);
    const share = minorDemand / (major.demand + minorDemand);
    const gap = rank(major.cls) - rank(minorClass);

    const decide = (allowSignal: boolean): Control => {
      if (rank(major.cls) <= rank('local') && rank(minorClass) <= rank('local') && !major.root) return 'none';
      if (allowSignal && major.cls === 'avenue' && rank(minorClass) >= rank(major.root ? pr.rootSignalMinClass : pr.signalMinClass)) return 'signal';
      if (!major.root && major.cls === minorClass && share >= pr.allWayRatio) return 'all-way-stop';
      if (minorArms.length === 1 && gap === pr.yieldClassGap && demandOf(minorArms[0]!.cls) <= pr.yieldMaxArmDemand) return 'yield';
      return 'stop';
    };
    const build = (control: Control): JunctionControl => {
      const faced = (isMajor: boolean): ArmLabel =>
        control === 'signal' ? 'signal' : control === 'none' ? 'free' : control === 'all-way-stop' ? 'stop' : isMajor ? 'through' : control === 'yield' ? 'yield' : 'stop';
      const approaches: ControlledApproach[] = [
        ...major.group.approaches.map((a) => ({ angle: a.angle, edgeIds: a.edgeIds, label: faced(true) })),
        ...minorArms.map((a) => ({ angle: a.angle, edgeIds: a.edgeIds, label: faced(false) })),
      ].sort((p, q) => p.angle - q.angle);
      return { nodeId: j.nodeId, x: j.x, y: j.y, control, majorClass: major.cls, minorClass, majorIsRoot: major.root, minorShare: share, approaches };
    };
    const control = decide(true);
    out.push(build(control));
    // Strength of a signal candidate: the demand it serves, then its arms; the ties go to the lower node id (junctions are visited by id).
    if (control === 'signal') candidates.push({ index: out.length - 1, strength: major.demand + minorDemand, arms: j.approaches.length, redo: () => build(decide(false)) });
  }
  // Minimum spacing: strongest signals first; a candidate within `minSignalSpacing` of one already kept falls back to signs.
  candidates.sort((p, q) => q.strength - p.strength || q.arms - p.arms || p.index - q.index);
  const kept: JunctionControl[] = [];
  for (const c of candidates) {
    const at = out[c.index]!;
    if (kept.some((k) => Math.hypot(k.x - at.x, k.y - at.y) < pr.minSignalSpacing)) out[c.index] = c.redo();
    else kept.push(at);
  }
  return out;
}
