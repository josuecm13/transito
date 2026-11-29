/**
 * Blocks too small to be one. A section is cut down to its measured block band, and where an alley meets a street at a
 * shallow angle, or two cuts end close together, the cut leaves a sliver. A block under `minArea` takes the longest
 * alley or local street of its boundary away (the edge it shares with its neighbour), so the sliver joins that
 * neighbour. Boundary road, avenues, collectors, fixed routes and frame edges are never removed. Deterministic: blocks
 * in face order, ties on the lowest edge index. With no small block nothing happens (no graph change at all).
 */
import type { GraphSnapshot, PlanarGraph } from '../planar-graph.ts';
import type { Block } from '../faces.ts';

/** Street classes a sliver may lose: the inner layers of a section (never the boundary road or an avenue). */
const REMOVABLE: ReadonlySet<string> = new Set(['alley', 'local']);

/** Removes one edge from the graph per small block of the given districts. Returns how many edges were removed. */
export function mergeSmallBlocks(graph: PlanarGraph, snap: GraphSnapshot, blocks: readonly Block[], minArea: number, districts: ReadonlySet<string>): number {
  // Snapshot edge index i is graph.edges()[i].
  const graphEdges = graph.edges();
  const gone = new Set<number>();
  for (const b of blocks) {
    if (b.area >= minArea || b.district === undefined || !districts.has(b.district)) continue;
    const walks = new Map<number, number>();
    for (const r of b.boundary) walks.set(r.edge, (walks.get(r.edge) ?? 0) + 1);
    if ([...walks.keys()].some((i) => gone.has(i))) continue; // a neighbouring removal already merged it
    let best = -1;
    for (const [i, n] of [...walks].sort((p, q) => p[0] - q[0])) {
      const e = snap.edges[i] as GraphSnapshot['edges'][number];
      if (n !== 1 || e.fixed || !REMOVABLE.has(e.cls)) continue;
      if (best < 0 || e.length > (snap.edges[best] as GraphSnapshot['edges'][number]).length) best = i;
    }
    if (best < 0) continue;
    gone.add(best);
    graph.removeEdge((graphEdges[best] as { id: number }).id);
  }
  return gone.size;
}
