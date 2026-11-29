/**
 * Main roads and the railway by slope-cost routing (Galin et al. 2010). Edge cost per metre:
 *   1 + k (grade / g0)², infinite above the grade limit,
 * times a water factor (bridge) for river, canal and sea cells; the reservoir is impassable. Roads
 * bend around ridges and climb at gentle grades because that is cheapest, not because they are drawn.
 * Each route goes through its stops in order; later routes reuse earlier roads at a discount, so the
 * network shares trunks instead of running parallel.
 */
import type { Vec2 } from '../vec.ts';
import { cellAt, mask, type FieldGrid, type MaskGrid } from './grid.ts';
import { leastCostPath, smoothAvoiding } from './paths.ts';

export interface RouteSpec {
  readonly id: string;
  readonly kind: 'highway' | 'road' | 'rail';
  /** Stops, in order (map points). */
  readonly stops: readonly Vec2[];
}

/**
 * Keeps chosen routes off the shore: land within `distance` m of the sea costs up to `1 + weight` times
 * more per metre, falling smoothly to nothing beyond. The term is also faded to 0 on the `exempt`
 * rectangle (and ramps up over `fade` m outside it), so a region fixed by other data never re-routes.
 */
export interface CoastSetback {
  readonly routes: readonly string[];
  readonly distance: number;
  readonly weight: number;
  readonly exempt: { readonly min: Vec2; readonly max: Vec2; readonly fade: number };
}

export interface RoadParams {
  readonly routes: readonly RouteSpec[];
  /** Grade scale g0 and weight k per kind; `maxGrade` blocks steeper edges. */
  readonly grade: Record<RouteSpec['kind'], { readonly g0: number; readonly k: number; readonly maxGrade: number }>;
  /** Cost multiplier for a cell of river / sea (bridge). */
  readonly bridge: number;
  /** Cost multiplier for a sea cell (causeway). */
  readonly seaBridge: number;
  /** Cost multiplier for a canal cell (`wet` value 2): canal bridges are rare and expensive. */
  readonly canalBridge: number;
  /** Cost multiplier on cells already used by an earlier route of the same mode (road or rail). */
  readonly reuse: number;
  /** Shore setback for some routes; `distToSea` is the distance-to-sea field (m, 0 at sea). */
  readonly coastSetback?: CoastSetback & { readonly distToSea: FieldGrid };
}

/** 0 at or beyond `distance`, 1 at the shore, smooth (cubic smoothstep, no transcendental maths). */
export function setbackCost(dist: number, distance: number): number {
  const t = Math.min(1, Math.max(0, 1 - dist / distance));
  return t * t * (3 - 2 * t);
}

/** 0 on the rectangle, 1 from `fade` m outside it, smooth in between. */
export function exemptRamp(x: number, y: number, ex: CoastSetback['exempt']): number {
  const d = Math.hypot(Math.max(ex.min.x - x, 0, x - ex.max.x), Math.max(ex.min.y - y, 0, y - ex.max.y));
  const t = Math.min(1, d / ex.fade);
  return t * t * (3 - 2 * t);
}

/** `p`, or the nearest dry cell at least `distance` m from the sea when `p` is inside the setback (and outside the exempt zone). */
export function inlandOf(s: CoastSetback & { readonly distToSea: FieldGrid }, land: MaskGrid, lake: MaskGrid, wet: MaskGrid, p: Vec2): Vec2 {
  const g = s.distToSea;
  if (g.data[cellAt(g, p.x, p.y)]! >= s.distance || exemptRamp(p.x, p.y, s.exempt) === 0) return p;
  const cx = Math.min(g.w - 1, Math.max(0, Math.floor(p.x / g.cell)));
  const cy = Math.min(g.h - 1, Math.max(0, Math.floor(p.y / g.cell)));
  for (let r = 1; r < Math.max(g.w, g.h); r++) {
    let best = -1;
    let bd = Infinity;
    for (let dy = -r; dy <= r; dy++)
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const x = cx + dx;
        const y = cy + dy;
        if (x < 0 || y < 0 || x >= g.w || y >= g.h) continue;
        const i = y * g.w + x;
        if (!land.data[i] || lake.data[i] || wet.data[i] || g.data[i]! < s.distance) continue;
        const d = dx * dx + dy * dy;
        if (d < bd) {
          bd = d;
          best = i;
        }
      }
    if (best >= 0) return { x: ((best % g.w) + 0.5) * g.cell, y: (Math.floor(best / g.w) + 0.5) * g.cell };
  }
  return p;
}

/**
 * The built network where it was re-routed (setback) must meet the planned one at the exempt rectangle:
 * for each route whose cells changed and whose plan enters the rectangle, the polyline is the new route
 * up to the plan's last vertex before the rectangle, then the plan's own vertices from there on, so
 * everything inside the rectangle is the plan, vertex for vertex. A route that does not pass through the
 * plan's entry cell keeps its own polyline (nothing to join).
 */
export function joinAtExempt(height: FieldGrid, lake: MaskGrid, plan: RoadsResult, built: RoadsResult, ex: CoastSetback['exempt']): RoadsResult {
  const inside = (q: Vec2): boolean => q.x >= ex.min.x && q.x <= ex.max.x && q.y >= ex.min.y && q.y <= ex.max.y;
  const paths = built.paths.map((b): RoadPath => {
    const a = plan.paths.find((q) => q.id === b.id)!;
    if (a.cells.length === b.cells.length && a.cells.every((c, i) => c === b.cells[i])) return a;
    const k = a.points.findIndex(inside);
    if (k < 1) return b;
    const v = a.points[k - 1]!;
    const j = b.cells.indexOf(cellAt(height, v.x, v.y));
    if (j < 0) return b;
    const head = smoothAvoiding(height, b.cells.slice(0, j + 1), lake, undefined, v);
    return { ...b, points: [...head, ...a.points.slice(k)] };
  });
  return { paths, used: built.used };
}

/** Per-cell cost multiplier minus one, for the routes the setback applies to. */
export function setbackField(g: FieldGrid, s: CoastSetback & { readonly distToSea: FieldGrid }): Float64Array {
  const out = new Float64Array(g.data.length);
  for (let i = 0; i < out.length; i++) {
    const d = s.distToSea.data[i]!;
    if (d >= s.distance) continue;
    const x = ((i % g.w) + 0.5) * g.cell;
    const y = (Math.floor(i / g.w) + 0.5) * g.cell;
    out[i] = s.weight * setbackCost(d, s.distance) * exemptRamp(x, y, s.exempt);
  }
  return out;
}

export interface RoadPath {
  readonly id: string;
  readonly kind: RouteSpec['kind'];
  readonly points: readonly Vec2[];
  readonly cells: readonly number[];
}

export interface RoadsResult {
  readonly paths: readonly RoadPath[];
  /** 1 where a road or rail passes (cells). */
  readonly used: MaskGrid;
}

/** Nearest dry, non-lake cell centre to `p` (ring search), so authored stops never sit in water. */
export function snapToDry(g: MaskGrid, lake: MaskGrid, wet: MaskGrid, p: Vec2): Vec2 {
  const cx = Math.min(g.w - 1, Math.max(0, Math.floor(p.x / g.cell)));
  const cy = Math.min(g.h - 1, Math.max(0, Math.floor(p.y / g.cell)));
  for (let r = 0; r < Math.max(g.w, g.h); r++) {
    let best = -1;
    let bd = Infinity;
    for (let dy = -r; dy <= r; dy++)
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const x = cx + dx;
        const y = cy + dy;
        if (x < 0 || y < 0 || x >= g.w || y >= g.h) continue;
        const i = y * g.w + x;
        if (!g.data[i] || lake.data[i] || wet.data[i]) continue;
        const d = dx * dx + dy * dy;
        if (d < bd) {
          bd = d;
          best = i;
        }
      }
    if (best >= 0) return { x: ((best % g.w) + 0.5) * g.cell, y: (Math.floor(best / g.w) + 0.5) * g.cell };
  }
  return p;
}

export function routeRoads(height: FieldGrid, land: MaskGrid, lake: MaskGrid, wet: MaskGrid, p: RoadParams): RoadsResult {
  const hd = height.data;
  const roadUsed = mask(height);
  const railUsed = mask(height);
  const used = mask(height);
  const paths: RoadPath[] = [];
  const setback = p.coastSetback ? setbackField(height, p.coastSetback) : undefined;
  for (const r of p.routes) {
    const shore = setback && p.coastSetback!.routes.includes(r.id) ? setback : undefined;
    const gp = p.grade[r.kind];
    const reuseMask = r.kind === 'rail' ? railUsed : roadUsed;
    const cost = (a: number, b: number, len: number, mid: number): number => {
      if (lake.data[b] || lake.data[mid]) return Number.POSITIVE_INFINITY;
      const water = !land.data[b] || !land.data[mid] || wet.data[b] || wet.data[mid];
      const ha = Math.max(0, hd[a]!);
      const hb = Math.max(0, hd[b]!);
      const grade = water ? 0 : Math.abs(hb - ha) / len;
      if (grade > gp.maxGrade) return Number.POSITIVE_INFINITY;
      let c = len * (1 + gp.k * (grade / gp.g0) ** 2);
      if (water) c *= wet.data[b] === 2 || wet.data[mid] === 2 ? p.canalBridge : !land.data[b] ? p.seaBridge : p.bridge;
      if (shore && !water) c *= 1 + shore[b]!;
      if (reuseMask.data[b]) c *= p.reuse;
      return c;
    };
    const cells: number[] = [];
    // A route that keeps off the shore may not be dragged back to it by an intermediate stop that sits in
    // the setback: such a stop moves inland to the nearest dry cell beyond it (never one in the exempt zone).
    const stops = r.stops.map((q, k) => (shore && k > 0 && k < r.stops.length - 1 ? inlandOf(p.coastSetback!, land, lake, wet, q) : q));
    for (let s = 1; s < stops.length; s++) {
      const leg = leastCostPath(height, snapToDry(land, lake, wet, stops[s - 1]!), snapToDry(land, lake, wet, stops[s]!), cost, p.reuse);
      if (leg.length === 0) throw new Error(`routeRoads: ${r.id} leg ${s} unreachable`);
      cells.push(...(cells.length ? leg.slice(1) : leg));
    }
    for (const c of cells) {
      reuseMask.data[c] = 1;
      used.data[c] = 1;
    }
    const pts = smoothAvoiding(height, cells, lake);
    paths.push({ id: r.id, kind: r.kind, points: pts, cells });
  }
  return { paths, used };
}

/** Cells within `radius` metres of any road cell (for settlement growth). */
export function nearRoads(used: MaskGrid, radius: number): MaskGrid {
  const out = mask(used);
  const r = Math.ceil(radius / used.cell);
  for (let i = 0; i < used.data.length; i++) {
    if (!used.data[i]) continue;
    const x0 = i % used.w;
    const y0 = (i - x0) / used.w;
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (dx * dx + dy * dy > r * r) continue;
        const x = x0 + dx;
        const y = y0 + dy;
        if (x >= 0 && y >= 0 && x < used.w && y < used.h) out.data[y * used.w + x] = 1;
      }
    }
  }
  return out;
}

