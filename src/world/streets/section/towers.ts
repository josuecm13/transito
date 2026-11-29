/**
 * Towers of a section profile (its `towers` block, authored): tall buildings in a row along the shore, on their own lots.
 *
 * The row follows a SHORE CHAIN of the section outline (the boundary road, which hugs the coast):
 *   shore "concave"  the bays: the outline vertices between two neighbouring vertices of the outline's convex hull, where the
 *                    outline dips at least `pocket_depth_m` from the hull chord and the water lies on the chord side. A bay is
 *                    water partially enclosed by land on a curved indentation between two headlands, so it is computed from the
 *                    outline against its hull, never named.
 *   shore "coast"    every stretch of the outline that has water just outside it (the default).
 * Along each chain a slot is laid every `min_spacing_m` or a little more; each slot draws a fixed 5 numbers (position jitter, height,
 * footprint, aspect, gap) whether it is used or not, so the draws never depend on what was accepted. The footprint is a rectangle
 * whose long side runs along the shore, its seaward face `distance_to_avenue_m` from the kerb of the boundary road; when it does not fit
 * it is slid along the shore and then inland (no further draws). A site is accepted when its whole footprint is on land inside the
 * outline, keeps `distance_to_coast_m[0]` of land to the water, keeps the fill's setback from the kerb of every street, lies in
 * one block of residential or commercial use, is `min_spacing_m` from the towers already placed and clear of the landmarks.
 * The buildings of the fill that would touch it are removed (the lot is assembled), so a tower never overlaps another building.
 *
 * Only `+ - * /`, sqrt, floor, abs and dmath: the same build on every engine.
 */
import type { Vec2 } from '../../vec.ts';
import type { Rng } from '../../rng.ts';
import { pointInPolygon } from '../../geometry.ts';
import { wholeStoreyHeight } from '../../scale.ts';
import type { SectionProfile } from '../../spec.ts';
import { segmentIntersection } from '../planar-graph.ts';
import type { StreetNetwork } from '../generate.ts';
import type { City } from '../city.ts';
import type { WorldSpec } from '../../spec.ts';
import type { WorldSlice } from '../../slice.ts';
import { createRng } from '../../rng.ts';
import { buildingCorners } from '../../blockout.ts';
import { sectionParams } from './params.ts';
import { RASTER_STEP, ringAreaSigned } from './outline.ts';
import * as D from './dmath.ts';

export interface TowerParams {
  shareOfBuildings: number;
  height: [number, number];
  footprint: [number, number];
  /** Gap (m) from the kerb of the boundary road to the seaward face. */
  toAvenue: [number, number];
  /** Land (m) between the water and the footprint: [0] is the least. */
  toCoast: [number, number];
  minSpacing: number;
  shore: 'coast' | 'concave';
  /** Smallest bay depth (m) that counts (shore concave). */
  pocketDepth: number;
  /** Long side / short side of the footprint. */
  aspect: [number, number];
}

/** The tower parameters of a profile, or undefined when it has no `towers` block. */
export function towerParams(profile: SectionProfile): TowerParams | undefined {
  const t = profile.towers as Record<string, unknown> | undefined;
  if (!t) return undefined;
  const pl = t.placement as Record<string, unknown>;
  const pair = (v: unknown): [number, number] => [(v as number[])[0] as number, (v as number[])[1] as number];
  return {
    shareOfBuildings: t.share_of_buildings as number,
    height: pair(t.height_m),
    footprint: pair(t.footprint_m2),
    toAvenue: pair(pl.distance_to_avenue_m),
    toCoast: pair(pl.distance_to_coast_m),
    minSpacing: pl.min_spacing_m as number,
    shore: (pl.shore as 'coast' | 'concave' | undefined) ?? 'coast',
    pocketDepth: (pl.pocket_depth_m as number | undefined) ?? 0,
    aspect: pl.aspect === undefined ? [1, 1] : pair(pl.aspect),
  };
}

/** A street segment a tower keeps clear of: `reach` = half the carriageway + the sidewalk. */
export interface TowerStreet {
  a: Vec2;
  b: Vec2;
  reach: number;
}

export interface TowerInput {
  params: TowerParams;
  /** Section outline (boundary road centreline). */
  outline: readonly Vec2[];
  isLand: (p: Vec2) => boolean;
  streets: readonly TowerStreet[];
  /** half carriageway + sidewalk of the boundary road */
  boundaryReach: number;
  /** Footprint rings of the buildings already placed (the fill). */
  buildings: readonly (readonly Vec2[])[];
  /** Is p in a block where buildings may stand (residential / commercial)? */
  buildable: (p: Vec2) => boolean;
  landmarks: readonly Vec2[];
  landmarkClearance: number;
  /** Margin (m) kept around a tower to the fill buildings that stay (the fill's setback). */
  margin: number;
  storey: number;
  rng: Rng;
}

export interface Tower {
  center: Vec2;
  width: number;
  depth: number;
  angle: number;
  height: number;
  /** Which shore chain and slot it came from. */
  chain: number;
  slot: number;
}

export interface TowerResult {
  towers: Tower[];
  /** Indices (into `buildings`) of the fill buildings removed for the towers' lots. */
  removed: number[];
  /** The shore chains the row followed (vertex lists), for reports. */
  chains: Vec2[][];
  slots: number;
  /** How many attempts each rule turned down (every slot tries up to 45 positions): for reports. */
  rejected: Record<string, number>;
}

// ------------------------------------------------------------------ shore chains

const cross = (o: Vec2, a: Vec2, b: Vec2): number => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

/** Indices of the convex hull of a ring (counter-clockwise, monotone chain). */
function hullIndices(r: readonly Vec2[]): number[] {
  const idx = r.map((_, i) => i).sort((i, j) => (r[i] as Vec2).x - (r[j] as Vec2).x || (r[i] as Vec2).y - (r[j] as Vec2).y || i - j);
  const lo: number[] = [];
  for (const i of idx) {
    while (lo.length >= 2 && cross(r[lo[lo.length - 2] as number] as Vec2, r[lo[lo.length - 1] as number] as Vec2, r[i] as Vec2) <= 0) lo.pop();
    lo.push(i);
  }
  const up: number[] = [];
  for (const i of [...idx].reverse()) {
    while (up.length >= 2 && cross(r[up[up.length - 2] as number] as Vec2, r[up[up.length - 1] as number] as Vec2, r[i] as Vec2) <= 0) up.pop();
    up.push(i);
  }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}

/** Bays of a counter-clockwise ring: runs of vertices between two consecutive hull vertices, deep enough and with water on the chord side. */
export function bayChains(outline: readonly Vec2[], isLand: (p: Vec2) => boolean, minDepth: number): Vec2[][] {
  const n = outline.length;
  const hull = hullIndices(outline);
  const out: Vec2[][] = [];
  for (let h = 0; h < hull.length; h++) {
    const i0 = hull[h] as number;
    const i1 = hull[(h + 1) % hull.length] as number;
    const run: Vec2[] = [outline[i0] as Vec2];
    let i = i0;
    for (let guard = 0; guard < n; guard++) {
      i = (i + 1) % n;
      run.push(outline[i] as Vec2);
      if (i === i1) break;
    }
    if (run.length < 3) continue;
    const a = run[0] as Vec2;
    const b = run[run.length - 1] as Vec2;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len === 0) continue;
    let depth = 0;
    let deepest = a;
    for (const q of run) {
      const d = Math.abs(cross(a, b, q)) / len;
      if (d > depth) {
        depth = d;
        deepest = q;
      }
    }
    if (depth < minDepth) continue;
    // Water on the chord side: a point a little way from the deepest vertex towards the chord.
    const t = ((deepest.x - a.x) * (b.x - a.x) + (deepest.y - a.y) * (b.y - a.y)) / (len * len);
    const foot = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    const dx = foot.x - deepest.x;
    const dy = foot.y - deepest.y;
    const dl = Math.sqrt(dx * dx + dy * dy);
    if (dl === 0) continue;
    const probe = { x: deepest.x + (dx / dl) * 1.5 * RASTER_STEP, y: deepest.y + (dy / dl) * 1.5 * RASTER_STEP };
    if (isLand(probe)) continue;
    // The bay proper is where the outline turns away from the land (a right turn of a counter-clockwise ring): the headlands at both
    // ends, which are convex, are not part of it.
    let first = -1;
    let last = -1;
    for (let j = 1; j < run.length - 1; j++) {
      if (cross(run[j - 1] as Vec2, run[j] as Vec2, run[j + 1] as Vec2) < 0) {
        if (first < 0) first = j;
        last = j;
      }
    }
    if (first < 0 || last - first < 1) continue;
    out.push(run.slice(first, last + 1));
  }
  return out;
}

/** Runs of the ring whose edges have water just outside (left of a counter-clockwise edge is inside). */
export function coastChains(outline: readonly Vec2[], isLand: (p: Vec2) => boolean): Vec2[][] {
  const n = outline.length;
  const wet: boolean[] = [];
  for (let i = 0; i < n; i++) {
    const a = outline[i] as Vec2;
    const b = outline[(i + 1) % n] as Vec2;
    const l = Math.hypot(b.x - a.x, b.y - a.y);
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    // outward = right of a counter-clockwise edge
    const out = { x: mid.x + ((b.y - a.y) / l) * 1.5 * RASTER_STEP, y: mid.y - ((b.x - a.x) / l) * 1.5 * RASTER_STEP };
    wet.push(l > 0 && !isLand(out));
  }
  const start = wet.findIndex((w) => !w);
  if (start < 0) return wet.some((w) => w) ? [[...outline, outline[0] as Vec2]] : [];
  const out: Vec2[][] = [];
  let run: Vec2[] = [];
  for (let k = 1; k <= n; k++) {
    const i = (start + k) % n;
    if (wet[i]) {
      if (run.length === 0) run.push(outline[i] as Vec2);
      run.push(outline[(i + 1) % n] as Vec2);
    } else if (run.length > 0) {
      out.push(run);
      run = [];
    }
  }
  if (run.length > 0) out.push(run);
  return out.filter((c) => c.length >= 3);
}

// ------------------------------------------------------------------ geometry helpers

interface Frame {
  c: Vec2;
  u: Vec2;
  v: Vec2;
  hw: number;
  hd: number;
}

/** Corners of a frame grown by `g` on every side. */
function corners(f: Frame, g: number): Vec2[] {
  const w = f.hw + g;
  const d = f.hd + g;
  return [
    { x: f.c.x - f.u.x * w - f.v.x * d, y: f.c.y - f.u.y * w - f.v.y * d },
    { x: f.c.x + f.u.x * w - f.v.x * d, y: f.c.y + f.u.y * w - f.v.y * d },
    { x: f.c.x + f.u.x * w + f.v.x * d, y: f.c.y + f.u.y * w + f.v.y * d },
    { x: f.c.x - f.u.x * w + f.v.x * d, y: f.c.y - f.u.y * w + f.v.y * d },
  ];
}

const inside = (p: Vec2, ring: readonly Vec2[]): boolean => pointInPolygon(p, ring);

/** Does the segment ab touch the convex ring (an end inside it, or a crossing of one of its sides)? */
function segmentTouches(a: Vec2, b: Vec2, ring: readonly Vec2[]): boolean {
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  for (const q of ring) {
    x0 = Math.min(x0, q.x);
    x1 = Math.max(x1, q.x);
    y0 = Math.min(y0, q.y);
    y1 = Math.max(y1, q.y);
  }
  if ((a.x < x0 && b.x < x0) || (a.x > x1 && b.x > x1) || (a.y < y0 && b.y < y0) || (a.y > y1 && b.y > y1)) return false;
  if (inside(a, ring) || inside(b, ring)) return true;
  for (let i = 0; i < ring.length; i++) if (segmentIntersection(a, b, ring[i] as Vec2, ring[(i + 1) % ring.length] as Vec2)) return true;
  return false;
}

/** Do two convex rings overlap (separating axis, touching does not count)? */
function overlaps(p: readonly Vec2[], q: readonly Vec2[]): boolean {
  for (const ring of [p, q]) {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i] as Vec2;
      const b = ring[(i + 1) % ring.length] as Vec2;
      const nx = b.y - a.y;
      const ny = a.x - b.x;
      let pMin = Infinity;
      let pMax = -Infinity;
      let qMin = Infinity;
      let qMax = -Infinity;
      for (const s of p) {
        const d = s.x * nx + s.y * ny;
        pMin = Math.min(pMin, d);
        pMax = Math.max(pMax, d);
      }
      for (const s of q) {
        const d = s.x * nx + s.y * ny;
        qMin = Math.min(qMin, d);
        qMax = Math.max(qMax, d);
      }
      if (pMax <= qMin || qMax <= pMin) return false;
    }
  }
  return true;
}

/** Position and unit tangent at arc length s of a polyline; the tangent is the chord over +-h along it. */
function along(chain: readonly Vec2[], cum: readonly number[], s: number, h: number): { p: Vec2; t: Vec2 } {
  const at = (x: number): Vec2 => {
    const total = cum[cum.length - 1] as number;
    const q = Math.min(total, Math.max(0, x));
    let i = 1;
    while (i < cum.length - 1 && (cum[i] as number) < q) i++;
    const a = chain[i - 1] as Vec2;
    const b = chain[i] as Vec2;
    const l = (cum[i] as number) - (cum[i - 1] as number);
    const f = l === 0 ? 0 : (q - (cum[i - 1] as number)) / l;
    return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f };
  };
  const p = at(s);
  const a = at(s - h);
  const b = at(s + h);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l = Math.sqrt(dx * dx + dy * dy) || 1;
  return { p, t: { x: dx / l, y: dy / l } };
}

// ------------------------------------------------------------------ placement

/** Shrink step of a footprint that does not fit (the same 15 % per try as buildings.ts fitBuilding) and the number of tries. */
const SHRINK = 0.85;
const MAX_SHRINKS = 4;

export function placeTowers(input: TowerInput): TowerResult {
  const { params: P, outline, isLand, rng } = input;
  const ccw = ringAreaSigned(outline) > 0;
  const ring = ccw ? outline : [...outline].reverse();
  const chains = P.shore === 'concave' ? bayChains(ring, isLand, P.pocketDepth) : coastChains(ring, isLand);
  const towers: Tower[] = [];
  const removed = new Set<number>();
  const need = (reach: number): number => reach + input.margin;
  let slots = 0;
  const rejected: Record<string, number> = { land: 0, outline: 0, block: 0, street: 0, spacing: 0, landmark: 0 };
  const fillRings = input.buildings;
  // The cap: towers are at most `share_of_buildings` of all the buildings of the section, themselves included (t <= share * (fill + t)).
  // A slot past it still draws and is left empty.
  const cap = P.shareOfBuildings >= 1 ? Infinity : Math.max(1, Math.floor((P.shareOfBuildings / (1 - P.shareOfBuildings)) * fillRings.length));

  chains.forEach((chain, ci) => {
    const cum: number[] = [0];
    for (let i = 1; i < chain.length; i++) cum.push((cum[i - 1] as number) + Math.hypot((chain[i] as Vec2).x - (chain[i - 1] as Vec2).x, (chain[i] as Vec2).y - (chain[i - 1] as Vec2).y));
    const total = cum[cum.length - 1] as number;
    const n = Math.floor(total / P.minSpacing);
    if (n < 1) return;
    const pitch = total / n;
    for (let k = 0; k < n; k++) {
      slots++;
      // Fixed draws per slot, used or not.
      const uJ = rng.next();
      const uH = rng.next();
      const uA = rng.next();
      const uR = rng.next();
      const uG = rng.next();
      const slack = pitch - P.minSpacing;
      const s0 = (k + 0.5) * pitch + (uJ - 0.5) * slack;
      const area = P.footprint[0] + uA * (P.footprint[1] - P.footprint[0]);
      const asp = P.aspect[0] + uR * (P.aspect[1] - P.aspect[0]);
      const width0 = Math.sqrt(area * asp);
      const depth0 = area / width0;
      const height = wholeStoreyHeight(P.height[0] + uH * (P.height[1] - P.height[0]), P.height, input.storey);
      const gap0 = P.toAvenue[0] + uG * (P.toAvenue[1] - P.toAvenue[0]);
      // Search order: the slot's own place, then slid along the shore, each at the drawn gap and then pushed inland.
      const slide = pitch / 6;
      const push = (P.toCoast[1] - P.toCoast[0]) / 4 || 1;
      let placed: Tower | undefined;
      if (towers.length >= cap) continue;
      // A footprint that does not fit is shrunk (both sides, by SHRINK per try) down to the profile's smallest footprint area.
      // Only the streets the search can reach: the slot's position, the deepest inland push and the longest slide, plus the footprint.
      const reachR = input.boundaryReach + P.toAvenue[1] + 8 * push + 4 * slide + width0 + depth0 + P.toCoast[0] + input.margin + P.minSpacing;
      const sp = along(chain, cum, s0, P.minSpacing / 2).p;
      const near = input.streets.filter((st) => Math.min(st.a.x, st.b.x) - st.reach <= sp.x + reachR && Math.max(st.a.x, st.b.x) + st.reach >= sp.x - reachR && Math.min(st.a.y, st.b.y) - st.reach <= sp.y + reachR && Math.max(st.a.y, st.b.y) + st.reach >= sp.y - reachR);
      let sc = 1;
      search: for (let tries = 0; tries <= MAX_SHRINKS && !placed; tries++, sc *= SHRINK) {
        if (area * sc * sc < P.footprint[0]) break;
        const width = width0 * sc;
        const depth = depth0 * sc;
        for (let inland = 0; inland <= 8; inland++) {
        for (const sh of [0, 1, -1, 2, -2, 3, -3, 4, -4]) {
          const { p, t } = along(chain, cum, s0 + sh * slide, P.minSpacing / 2);
          const nrm = { x: -t.y, y: t.x }; // inward (left of a counter-clockwise ring)
          const off = input.boundaryReach + gap0 + inland * push + depth / 2;
          const f: Frame = { c: { x: p.x + nrm.x * off, y: p.y + nrm.y * off }, u: t, v: nrm, hw: width / 2, hd: depth / 2 };
          const body = corners(f, 0);
          // Land and outline: the footprint grown by the least distance to the water must be on land inside the outline.
          const wide = corners(f, P.toCoast[0]);
          const probes: Vec2[] = [];
          for (let i = 0; i < 4; i++) {
            const a = wide[i] as Vec2;
            const b = wide[(i + 1) % 4] as Vec2;
            for (const w of [0, 0.25, 0.5, 0.75]) probes.push({ x: a.x + (b.x - a.x) * w, y: a.y + (b.y - a.y) * w });
          }
          probes.push(f.c);
          if (!probes.every((q) => isLand(q))) {
            rejected.land = (rejected.land as number) + 1;
            continue;
          }
          if (!body.every((q) => pointInPolygon(q, ring))) {
            rejected.outline = (rejected.outline as number) + 1;
            continue;
          }
          if (!input.buildable(f.c) || !body.every((q) => input.buildable(q))) {
            rejected.block = (rejected.block as number) + 1;
            continue;
          }
          // Streets: every segment keeps its kerb plus the least gap from the footprint.
          let clear = true;
          for (const st of near) {
            if (segmentTouches(st.a, st.b, corners(f, need(st.reach)))) {
              clear = false;
              break;
            }
          }
          if (!clear) {
            rejected.street = (rejected.street as number) + 1;
            continue;
          }
          if (towers.some((o) => Math.hypot(o.center.x - f.c.x, o.center.y - f.c.y) < P.minSpacing)) {
            rejected.spacing = (rejected.spacing as number) + 1;
            continue;
          }
          const lot = corners(f, input.margin);
          if (input.landmarks.some((lm) => inside(lm, corners(f, input.landmarkClearance)))) {
            rejected.landmark = (rejected.landmark as number) + 1;
            continue;
          }
          placed = { center: f.c, width, depth, angle: D.atan2(t.y, t.x), height, chain: ci, slot: k };
          for (let i = 0; i < fillRings.length; i++) if (!removed.has(i) && overlaps(lot, fillRings[i] as readonly Vec2[])) removed.add(i);
          break search;
        }
        }
      }
      if (placed) towers.push(placed);
    }
  });
  return { towers, removed: [...removed].sort((a, b) => a - b), chains, slots, rejected };
}

/**
 * The city of a sector build with the towers of its profiles added (profiles with a `towers` block; none for Act 1).
 * Returns `city` itself when no profile has towers. The fill buildings a tower's lot takes are removed from `city.buildings`.
 */
export function addTowers(spec: WorldSpec, slice: WorldSlice, net: StreetNetwork, city: City, profiles: Record<string, SectionProfile>): { city: City; report: { profile: string; towers: Tower[]; removed: number; chains: Vec2[][]; slots: number; rejected: Record<string, number> }[] } {
  const report: { profile: string; towers: Tower[]; removed: number; chains: Vec2[][]; slots: number; rejected: Record<string, number> }[] = [];
  let buildings = city.buildings;
  for (const profile of Object.values(profiles)) {
    const params = towerParams(profile);
    const section = net.sections?.find((s) => s.id === profile.id);
    if (!params || !section) continue;
    const own = net.blocks.filter((b) => b.district === profile.district);
    const useOf = (id: number): string => (city.landUse[id] as { use: string }).use;
    const boxes = own.map((b) => ({ b, x0: Math.min(...b.ring.map((q) => q.x)), x1: Math.max(...b.ring.map((q) => q.x)), y0: Math.min(...b.ring.map((q) => q.y)), y1: Math.max(...b.ring.map((q) => q.y)) }));
    const buildable = (p: Vec2): boolean => {
      for (const { b, x0, x1, y0, y1 } of boxes) if (p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1 && pointInPolygon(p, b.ring)) return useOf(b.id) === 'residential' || useOf(b.id) === 'commercial';
      return false;
    };
    const streets: TowerStreet[] = [];
    for (const e of net.graph.edges) {
      if (e.cls === 'frame') continue;
      streets.push({ a: net.graph.nodes[e.a] as Vec2, b: net.graph.nodes[e.b] as Vec2, reach: e.width / 2 + e.sidewalk });
    }
    const hier = (spec.streetStyles.hierarchy as Record<string, { width: number; sidewalk: number }>)[sectionParams(profile).boundaryClass] as { width: number; sidewalk: number };
    const fill = spec.blockout.districts[profile.district] as { setback: number };
    const res = placeTowers({
      params,
      outline: section.outline,
      isLand: slice.isPlayableLand,
      streets,
      boundaryReach: hier.width / 2 + hier.sidewalk,
      buildings: buildings.map((b) => buildingCorners(b)),
      buildable,
      landmarks: slice.landmarks.map((l) => l.position),
      landmarkClearance: spec.blockout.landmarkClearance,
      margin: fill.setback,
      storey: spec.scale.storey,
      rng: createRng(spec.blockout.seed).fork(`towers:${profile.id}`),
    });
    const drop = new Set(res.removed);
    const next = buildings.filter((_, i) => !drop.has(i));
    for (const t of res.towers) {
      const block = own.find((b) => pointInPolygon(t.center, b.ring));
      next.push({ center: t.center, width: t.width, depth: t.depth, angle: t.angle, height: t.height, district: profile.district, parcel: -1, block: block ? block.id : -1 });
    }
    buildings = next;
    report.push({ profile: profile.id, towers: res.towers, removed: drop.size, chains: res.chains, slots: res.slots, rejected: res.rejected });
  }
  return { city: buildings === city.buildings ? city : { ...city, buildings }, report };
}
