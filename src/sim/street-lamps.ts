/**
 * Street lamp placement along street edges. Pure (no three.js, no DOM): spec-plane metres in, spec-plane metres out; the
 * engine lifts them to the terrain. Deterministic: no randomness, the order follows the edge order of the graph.
 *
 * Lamps stand on the sidewalk strip just outside the carriageway ([width/2, width/2 + sidewalk], the strip street-surface.ts
 * draws), alternating sides along an edge, inset from both ends so none stands in a junction.
 */

export interface LampGraph {
  nodes: readonly { x: number; y: number }[];
  edges: readonly { id: number; a: number; b: number; cls: string; width: number; sidewalk: number; frame?: unknown }[];
}

export interface LampSpot {
  x: number;
  y: number;
  /** Id of the edge it stands on. */
  edge: number;
}

export interface LampOptions {
  /** Target distance between lamps along an edge (m). */
  spacing: number;
  /** Clear distance kept from both ends of an edge (m). */
  margin: number;
  /** Hard cap on the number of lamps returned (deterministic decimation above it). */
  cap: number;
}

export const LAMP_DEFAULTS: LampOptions = { spacing: 38, margin: 12, cap: 8000 };
/** Street classes that get lamps (alleys and frame edges do not). */
const LAMPED = new Set(['local', 'collector', 'avenue']);
/** Distance from the carriageway edge when there is no sidewalk (m). */
const CURB_OFFSET = 0.4;

/**
 * Lamps along one straight edge from `a` to `b`: evenly spaced (about `spacing`), inset by `margin` from both ends (`marginA` /
 * `marginB` override one end, e.g. to clear a wide street that ends there), alternating sides.
 */
export function lampsAlong(
  a: { x: number; y: number },
  b: { x: number; y: number },
  street: { width: number; sidewalk: number },
  opts: Pick<LampOptions, 'spacing' | 'margin'> & { marginA?: number; marginB?: number } = LAMP_DEFAULTS,
  firstSide: 1 | -1 = 1,
): { x: number; y: number }[] {
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  const [mA, mB] = [opts.marginA ?? opts.margin, opts.marginB ?? opts.margin];
  const run = len - mA - mB;
  if (!(len > 0) || run < 0) return [];
  const gaps = Math.round(run / opts.spacing); // lamps = gaps + 1, spacing = run / gaps
  const n = gaps + 1;
  const dx = (b.x - a.x) / len;
  const dy = (b.y - a.y) / len;
  const out: { x: number; y: number }[] = [];
  const offset = street.width / 2 + (street.sidewalk > 0 ? street.sidewalk / 2 : CURB_OFFSET);
  for (let i = 0; i < n; i++) {
    const t = gaps === 0 ? mA + run / 2 : mA + (run * i) / gaps;
    const side = i % 2 === 0 ? firstSide : -firstSide;
    out.push({ x: a.x + dx * t - dy * offset * side, y: a.y + dy * t + dx * offset * side });
  }
  return out;
}

function segDistance(p: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }): number {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/**
 * Every lamp of a street graph, at most `cap` (when over, every k-th is kept so the whole network stays covered). Each end of an
 * edge is cleared past the widest street that meets there (its half width + sidewalk), and a lamp that still lands on the
 * carriageway of any street (close parallel streets, sharp junctions) is dropped.
 */
export function streetLamps(graph: LampGraph, options: Partial<LampOptions> = {}): LampSpot[] {
  const o = { ...LAMP_DEFAULTS, ...options };
  const reach = new Map<number, number>(); // node -> half width + sidewalk of the widest street meeting there
  const roads = graph.edges.filter((e) => e.cls !== 'frame' && e.width > 0);
  for (const e of roads) for (const n of [e.a, e.b]) reach.set(n, Math.max(reach.get(n) ?? 0, e.width / 2 + e.sidewalk));
  const all: LampSpot[] = [];
  for (const e of graph.edges) {
    if (!LAMPED.has(e.cls) || e.frame !== undefined) continue;
    const a = graph.nodes[e.a];
    const b = graph.nodes[e.b];
    if (!a || !b) continue;
    const ends = { ...o, marginA: Math.max(o.margin, (reach.get(e.a) ?? 0) + 3), marginB: Math.max(o.margin, (reach.get(e.b) ?? 0) + 3) };
    for (const p of lampsAlong(a, b, e, ends, e.id % 2 === 0 ? 1 : -1)) {
      const onRoad = roads.some((r) => {
        const [ra, rb] = [graph.nodes[r.a], graph.nodes[r.b]];
        if (!ra || !rb) return false;
        const half = r.width / 2;
        if (p.x < Math.min(ra.x, rb.x) - half || p.x > Math.max(ra.x, rb.x) + half || p.y < Math.min(ra.y, rb.y) - half || p.y > Math.max(ra.y, rb.y) + half) return false;
        return segDistance(p, ra, rb) < half + 0.3;
      });
      if (!onRoad) all.push({ x: p.x, y: p.y, edge: e.id });
    }
  }
  if (all.length <= o.cap) return all;
  const stride = Math.ceil(all.length / o.cap);
  return all.filter((_, i) => i % stride === 0);
}
