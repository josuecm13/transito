/**
 * Walk-graph fragments. A narrow sliver or a spur's tip can lose its corner pieces in buildWalkGraph (they would reach a
 * neighbouring carriageway), leaving a handful of walk nodes with no way to the rest. A section with hundreds of such
 * places (a dense avenue grid) has a few of them. They are no place a pedestrian can leave, so the world keeps the
 * main component only; the count of what was dropped is reported, never hidden. A graph that already is one
 * component is returned as it is (the same object), which keeps Act 1 untouched.
 */
import type { StreetWalkGraph } from './walk-graph.ts';

export interface WalkPrune {
  graph: StreetWalkGraph;
  /** Components dropped (all but the largest; the lowest node index wins a tie). */
  fragments: number;
  /** Walk nodes dropped with them. */
  nodes: number;
}

export function keepMainWalkComponent(g: StreetWalkGraph): WalkPrune {
  const comp = new Int32Array(g.nodes.length).fill(-1);
  const sizes: number[] = [];
  for (let s = 0; s < g.nodes.length; s++) {
    if ((comp[s] as number) >= 0) continue;
    const id = sizes.length;
    let n = 0;
    comp[s] = id;
    const stack = [s];
    while (stack.length > 0) {
      const u = stack.pop() as number;
      n++;
      for (const ei of g.adjacency[u] as number[]) {
        const e = g.edges[ei] as { a: number; b: number };
        const v = e.a === u ? e.b : e.a;
        if ((comp[v] as number) < 0) {
          comp[v] = id;
          stack.push(v);
        }
      }
    }
    sizes.push(n);
  }
  if (sizes.length <= 1) return { graph: g, fragments: 0, nodes: 0 };
  let main = 0;
  for (let i = 1; i < sizes.length; i++) if ((sizes[i] as number) > (sizes[main] as number)) main = i;
  const remap = new Int32Array(g.nodes.length).fill(-1);
  const nodes: StreetWalkGraph['nodes'] = [];
  const origin: number[] = [];
  g.nodes.forEach((p, i) => {
    if (comp[i] !== main) return;
    remap[i] = nodes.length;
    nodes.push(p);
    origin.push(g.origin[i] as number);
  });
  const edges: StreetWalkGraph['edges'] = [];
  const adjacency: number[][] = nodes.map(() => []);
  for (const e of g.edges) {
    if (comp[e.a] !== main) continue;
    const k = edges.length;
    edges.push({ ...e, a: remap[e.a] as number, b: remap[e.b] as number });
    (adjacency[remap[e.a] as number] as number[]).push(k);
    (adjacency[remap[e.b] as number] as number[]).push(k);
  }
  return { graph: { nodes, edges, adjacency, origin }, fragments: sizes.length - 1, nodes: g.nodes.length - nodes.length };
}
