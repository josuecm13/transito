/**
 * Where the traffic-light heads stand and which lamp is lit (specs/traffic/README.md, "Cabezas de semáforo").
 * Pure: the plugin turns these into meshes. Spec plane: metres, +x east, +y north.
 */
import type { GraphSnapshot } from '../world/streets/planar-graph.ts';
import { findJunctions, groupApproaches, type PlacedSignal } from '../world/traffic-junctions.ts';
import type { TrafficSpec } from '../world/traffic-spec.ts';
import type { Signal } from './signals.ts';

/** Metres from the junction centre to the stop line, beyond half the crossing street's width. */
export const HEAD_SETBACK = 2;
/** Metres the pole stands outside the carriageway edge (on the sidewalk, which is >= 2 m). */
export const POLE_CURB_OFFSET = 0.8;

export interface SignalHead {
  nodeId: number;
  /** Plan group this head obeys (the key of `plans.<plan>.groups`). */
  group: string;
  /** Pole position. */
  x: number;
  y: number;
  /** Direction the head faces (radians, atan2(dy, dx)): out along the arm, toward the drivers who wait there. */
  facing: number;
}

/**
 * One head per approach of every placed signal that has a plan (crosswalk-only zebras have no vehicle heads).
 * Driving on the right: the pole stands on the right-hand side of the arriving traffic.
 * Throws when a junction has more approach groups than its plan (same condition as createTrafficSim).
 */
export function planSignalHeads(graph: GraphSnapshot, placed: readonly PlacedSignal[], spec: TrafficSpec): SignalHead[] {
  const junctions = new Map(findJunctions(graph).map((j) => [j.nodeId, j]));
  const out: SignalHead[] = [];
  for (const p of placed) {
    if (p.plan === null) continue;
    const junction = junctions.get(p.junctionNodeId);
    if (!junction) throw new Error(`signal heads: placed signal at node ${p.junctionNodeId} is not a junction`);
    const names = Object.keys(spec.plans[p.plan]!.groups);
    const groups = groupApproaches(junction);
    if (groups.length > names.length) {
      throw new Error(`signal heads: junction ${p.junctionNodeId} has ${groups.length} approach groups but plan ${p.plan} has ${names.length}`);
    }
    for (const g of groups) {
      for (const a of g.approaches) {
        const dx = Math.cos(a.angle);
        const dy = Math.sin(a.angle);
        const along = a.width / 2 + HEAD_SETBACK;
        // Arriving traffic moves along v = (-dx, -dy); its right-hand side is (vy, -vx) = (-dy, dx).
        const rx = -dy;
        const ry = dx;
        const side = a.width / 2 + POLE_CURB_OFFSET;
        out.push({ nodeId: p.junctionNodeId, group: names[g.index]!, x: p.x + dx * along + rx * side, y: p.y + dy * along + ry * side, facing: a.angle });
      }
    }
  }
  return out;
}

export interface LampLevels {
  red: boolean;
  yellow: boolean;
  green: boolean;
}

/** Exactly one lamp is lit for each signal state. */
export function lampLevels(signal: Signal): LampLevels {
  return { red: signal === 'red', yellow: signal === 'yellow', green: signal === 'green' };
}
