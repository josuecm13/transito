/**
 * Axis-aligned rect arithmetic for placing a second sector next to Act 1 without double content:
 * `subtractRect` (what is left of a rect once a hole is removed) and `clipSoupToRects` (exact triangle clip).
 * Pure: no I/O, no Three.js.
 */
import type { Rect } from './geometry.ts';
import type { TriSoup } from './street-surface.ts';
import type { WorldData } from './world-data.ts';

const EPS = 1e-9;

/** `r` minus `hole`, as up to four disjoint rects (west, east, south, north of the hole). Empty rects are dropped. */
export function subtractRect(r: Rect, hole: Rect): Rect[] {
  const x0 = Math.max(r.minX, hole.minX);
  const x1 = Math.min(r.maxX, hole.maxX);
  const y0 = Math.max(r.minY, hole.minY);
  const y1 = Math.min(r.maxY, hole.maxY);
  if (x1 <= x0 || y1 <= y0) return [r]; // no overlap: nothing is cut
  const out: Rect[] = [
    { minX: r.minX, minY: r.minY, maxX: x0, maxY: r.maxY }, // west
    { minX: x1, minY: r.minY, maxX: r.maxX, maxY: r.maxY }, // east
    { minX: x0, minY: r.minY, maxX: x1, maxY: y0 }, // south
    { minX: x0, minY: y1, maxX: x1, maxY: r.maxY }, // north
  ];
  return out.filter((p) => p.maxX > p.minX && p.maxY > p.minY);
}

type P = readonly [number, number];

/** Sutherland-Hodgman of a convex polygon against one axis-aligned half-plane. */
function clipHalf(poly: P[], axis: 0 | 1, bound: number, keepGreater: boolean): P[] {
  const out: P[] = [];
  const inside = (p: P): boolean => (keepGreater ? p[axis] >= bound : p[axis] <= bound);
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i] as P;
    const b = poly[(i + 1) % poly.length] as P;
    const ia = inside(a);
    const ib = inside(b);
    if (ia) out.push(a);
    if (ia !== ib) {
      const t = (bound - a[axis]) / (b[axis] - a[axis]);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return out;
}

/**
 * The parts of `soup` (2D triangles) that lie inside any of `rects` (which must be disjoint, as `subtractRect` returns them).
 * Triangles wholly inside one rect are copied untouched; straddling ones are clipped and fan-triangulated, keeping their winding.
 */
export function clipSoupToRects(soup: TriSoup, rects: readonly Rect[]): TriSoup {
  const positions: number[] = [];
  const indices: number[] = [];
  const pos = soup.positions;
  for (let t = 0; t + 2 < soup.indices.length; t += 3) {
    const tri: P[] = [0, 1, 2].map((k) => {
      const v = soup.indices[t + k] as number;
      return [pos[v * 2] as number, pos[v * 2 + 1] as number] as P;
    });
    const minX = Math.min(tri[0]![0], tri[1]![0], tri[2]![0]);
    const maxX = Math.max(tri[0]![0], tri[1]![0], tri[2]![0]);
    const minY = Math.min(tri[0]![1], tri[1]![1], tri[2]![1]);
    const maxY = Math.max(tri[0]![1], tri[1]![1], tri[2]![1]);
    for (const r of rects) {
      if (maxX <= r.minX || minX >= r.maxX || maxY <= r.minY || minY >= r.maxY) continue;
      let poly: P[] = tri;
      if (!(minX >= r.minX && maxX <= r.maxX && minY >= r.minY && maxY <= r.maxY)) {
        poly = clipHalf(poly, 0, r.minX, true);
        if (poly.length) poly = clipHalf(poly, 0, r.maxX, false);
        if (poly.length) poly = clipHalf(poly, 1, r.minY, true);
        if (poly.length) poly = clipHalf(poly, 1, r.maxY, false);
      }
      if (poly.length < 3) continue;
      const base = positions.length / 2;
      for (const p of poly) positions.push(p[0], p[1]);
      for (let k = 1; k + 1 < poly.length; k++) {
        const a = poly[0] as P;
        const b = poly[k] as P;
        const c = poly[k + 1] as P;
        if (Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) < EPS) continue; // degenerate sliver
        indices.push(base, base + k, base + k + 1);
      }
    }
  }
  return { positions, indices };
}

/** The ground rect a heightfield grid covers (spec metres). */
export function gridRect(g: { x0: number; y0: number; cols: number; rows: number; cell: number }): Rect {
  return { minX: g.x0, minY: g.y0, maxX: g.x0 + (g.cols - 1) * g.cell, maxY: g.y0 + (g.rows - 1) * g.cell };
}

/** True when the two rects share area (touching edges do not count). */
export function rectsOverlap(a: Rect, b: Rect): boolean {
  return Math.min(a.maxX, b.maxX) > Math.max(a.minX, b.minX) && Math.min(a.maxY, b.maxY) > Math.max(a.minY, b.minY);
}

/** `r` minus every hole: the pieces are disjoint (each hole is subtracted from every piece left by the previous ones). */
export const subtractRects = (r: Rect, holes: readonly Rect[]): Rect[] => holes.reduce<Rect[]>((rs, h) => rs.flatMap((x) => subtractRect(x, h)), [r]);

type World = Pick<WorldData, 'slice' | 'terrain'>;
type Drawn = Pick<WorldData, 'slice' | 'streets' | 'spec'>;

/**
 * The extent of what a world actually draws inside its slice rect (run 2026-11-27, card G): the box around its city
 * blocks (its buildings sit inside them), its section outlines and its streets that are not routes and not frame edges. Routes are left out on purpose: they run
 * across the whole rect (Act 1's highway reaches the rect edge 500 m before its town starts) and are deduplicated separately
 * (`SectorCut.routes`). Clamped to the slice rect; a world that draws none of it owns its whole rect.
 */
export function drawnExtent(w: Drawn): Rect {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const add = (x: number, y: number): void => {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };
  for (const b of w.streets.blocks) {
    if (b.district === undefined || w.spec.blockout.districts[b.district] === undefined) continue; // not a city block: not drawn
    for (const p of b.ring) add(p.x, p.y);
  }
  for (const s of w.streets.sections ?? []) for (const p of s.outline) add(p.x, p.y);
  const g = w.streets.graph;
  for (const e of g.edges) {
    if (e.cls === 'frame' || e.routeId !== undefined) continue;
    const a = g.nodes[e.a] as { x: number; y: number };
    const b = g.nodes[e.b] as { x: number; y: number };
    add(a.x, a.y);
    add(b.x, b.y);
  }
  const r = w.slice.rect;
  if (!(maxX > minX && maxY > minY)) return r;
  return { minX: Math.max(r.minX, minX), minY: Math.max(r.minY, minY), maxX: Math.min(r.maxX, maxX), maxY: Math.min(r.maxY, maxY) };
}

/**
 * What already owns the ground a sector is built on: Act 1 first, then every sector loaded before this one (the first to load
 * owns an overlap, so the result does not depend on how many come after). Nothing of the sector is drawn or collided inside.
 */
export interface SectorCut {
  /** Drawn extents of the owners (`drawnExtent`): block, building and non-route street content stays outside them. */
  content: Rect[];
  /** Slice rects of the owners: the routes an owner draws across its whole rect are not drawn again inside them. */
  routes: Rect[];
  /** Baked terrain rects of the owners: the ground (visual base and heightfield) stays outside them. */
  ground: Rect[];
}

/** The cut a sector is built with next to `act1` and the sectors loaded before it (`earlier`, in load order). */
export const sectorCutOf = (act1: World & Drawn, earlier: readonly (World & Drawn)[] = []): SectorCut => ({
  content: [drawnExtent(act1), ...earlier.map(drawnExtent)],
  routes: [act1.slice.rect, ...earlier.map((w) => w.slice.rect)],
  ground: [gridRect(act1.terrain.grid), ...earlier.map((w) => gridRect(w.terrain.grid))],
});

/** One cut per sector of `sectors` (same order): sector i is cut against Act 1 and sectors 0..i-1. */
export const sectorCutsFor = (act1: World & Drawn, sectors: readonly { data: World & Drawn }[]): SectorCut[] => sectors.map((_, i) => sectorCutOf(act1, sectors.slice(0, i).map((w) => w.data)));

/**
 * The slice rects of every OTHER loaded world (Act 1 = index -1, sector i = i): where one of them is, that world builds its own
 * bounds (rect edges, coast), so this world's boundary walls inside it are dropped and the player can walk across the seam.
 * Symmetric: the walls that stay are the outer boundary of the union of all slice rects.
 */
export const openRects = (act1: Pick<WorldData, 'slice'>, sectors: readonly { data: Pick<WorldData, 'slice'> }[], self: number): Rect[] => [
  ...(self === -1 ? [] : [act1.slice.rect]),
  ...sectors.filter((_, i) => i !== self).map((w) => w.data.slice.rect),
];

/** True when `p` is inside any of `rects`. */
export const insideAny = (rects: readonly Rect[], p: { x: number; y: number }): boolean => rects.some((r) => rectContainsPoint(r, p));

export function rectContainsPoint(r: Rect, p: { x: number; y: number }): boolean {
  return p.x >= r.minX && p.x <= r.maxX && p.y >= r.minY && p.y <= r.maxY;
}

/**
 * The ground model that holds the spec point `p`: Act 1's when `p` is on its baked grid, else the first sector's whose baked
 * grid holds it, else Act 1's (far grid). Used to stand something on the ground where it spawns.
 */
export function terrainFor<T extends Pick<WorldData, 'terrain'>>(act1: T, sectors: readonly { data: Pick<WorldData, 'terrain'> }[], p: { x: number; y: number }): T['terrain'] {
  if (rectContainsPoint(gridRect(act1.terrain.grid), p)) return act1.terrain;
  return sectors.find((w) => rectContainsPoint(gridRect(w.data.terrain.grid), p))?.data.terrain ?? act1.terrain;
}
