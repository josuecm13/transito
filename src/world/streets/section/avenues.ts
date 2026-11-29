/**
 * Avenue layer: parallel avenue lines laid across the section before the street layer, from the profile's `avenues`
 * block (spacing between neighbouring avenues, lanes -> class). The lines run along the family direction nearest to
 * the long axis of the outline (a section is longer along its coast / main road than across it), at a spacing drawn
 * from the measured band, each chord of the outline becoming one avenue with a few gentle bends (the measured
 * edge irregularity). The faces between the avenues are then cut by the street layer as for any section.
 *
 * Deterministic: the draws are made up front (a fixed count from the section's size), whatever the rules decide.
 */
import type { Vec2 } from '../../vec.ts';
import type { Rng } from '../../rng.ts';
import { pointInPolygon } from '../../geometry.ts';
import type { EdgeProps } from '../planar-graph.ts';
import { minAreaObb } from '../poly.ts';
import type { AvenueParams } from './params.ts';
import { normalQuantile } from './params.ts';
import type { LayerContext } from './network.ts';
import { angleOf, chordThrough, crossAngle, gauss, lineHits, sectionFaces, unit } from './network.ts';
import { interiorPoint } from '../faces.ts';
import * as D from './dmath.ts';

const Z90 = normalQuantile(0.9);

/** Quantile u in (0, 1) of the spacing band: piecewise log-normal through p10 / p50 / p90. */
export function spacingQuantile(s: AvenueParams['spacing'], u: number): number {
  const z = normalQuantile(Math.min(1 - 1e-9, Math.max(1e-9, u)));
  const edge = z < 0 ? s.p10 : s.p90;
  return s.p50 * D.exp(D.log(edge / s.p50) * (Math.abs(z) / Z90));
}

export interface AvenueResult {
  lines: number;
  /** Direction of the lines (radians, [0, pi)). */
  direction: number;
  /** Total length laid (m). */
  length: number;
  byClass: Record<string, number>;
  /** Distances (m) between neighbouring lines laid (the realised spacing band). */
  gaps: number[];
}

const wrapPi = (a: number): number => ((a % Math.PI) + Math.PI) % Math.PI;
const lineDiff = (a: number, b: number): number => {
  const d = Math.abs(wrapPi(a) - wrapPi(b));
  return Math.min(d, Math.PI - d);
};

export function layAvenues(lc: LayerContext, o: { rng: Rng; heavy: EdgeProps; light: EdgeProps; through: readonly { at: Vec2; width: number }[] }): AvenueResult {
  const p = lc.params;
  const av = p.avenues as AvenueParams;
  const obb = minAreaObb(lc.outline);
  const longAxis = angleOf(obb.axis);
  let direction = p.directions[0] as number;
  for (const d of p.directions) if (lineDiff(d, longAxis) < lineDiff(direction, longAxis)) direction = d;
  const d = unit(direction);
  const n = { x: -d.y, y: d.x };
  let lo = Infinity;
  let hi = -Infinity;
  for (const q of lc.outline) {
    const t = q.x * n.x + q.y * n.y;
    if (t < lo) lo = t;
    if (t > hi) hi = t;
  }
  // Draws up front: a spacing and a class per possible line, and a bend triple per possible chord piece.
  const maxLines = Math.ceil((hi - lo) / av.spacing.p10) + 2;
  const spacings = Array.from({ length: maxLines + 1 }, () => o.rng.next());
  const classes = Array.from({ length: maxLines + 1 }, () => o.rng.next());
  const bendRng = o.rng.fork('bends');
  const minChord = p.segment.p90;
  const segSigma = p.irregularitySigma;
  const res: AvenueResult = { lines: 0, direction, length: 0, byClass: {}, gaps: [] };
  // An avenue never ends on the boundary road within reach of a through route's crossing: the two carriageways (and their sidewalks)
  // would crowd the junction, and the walk graph loses the corners around it (the walkway cannot get across the route there).
  const crowded = (pt: Vec2, props: EdgeProps): boolean =>
    o.through.some((t) => Math.hypot(t.at.x - pt.x, t.at.y - pt.y) < t.width / 2 + props.width / 2 + props.sidewalk + lc.props(lc.params.boundaryClass).width / 2 + lc.props(lc.params.boundaryClass).sidewalk);
  let t = lo + spacingQuantile(av.spacing, spacings[0] as number) / 2;
  for (let i = 1; t < hi && i <= maxLines; i++) {
    const origin = { x: n.x * t, y: n.y * t };
    const props = (classes[i] as number) < av.heavyShare ? o.heavy : o.light;
    const hits = lineHits(lc.outline, origin, d);
    for (let k = 0; k + 1 < hits.length; k++) {
      const a = hits[k] as (typeof hits)[number];
      const b = hits[k + 1] as (typeof hits)[number];
      const len = b.t - a.t;
      const mid = { x: (a.pt.x + b.pt.x) / 2, y: (a.pt.y + b.pt.y) / 2 };
      if (len < minChord || !pointInPolygon(mid, lc.outline) || crowded(a.pt, props) || crowded(b.pt, props)) continue;
      // Bends: a vertex about every p90 segment length, offset |N(0, sigma)| x piece length, capped at twice the measured p90.
      const pieces = Math.max(1, Math.round(len / minChord));
      const pts: Vec2[] = [a.pt];
      for (let j = 1; j < pieces; j++) {
        const f = bendRng.fork(`${i}:${k}:${j}`);
        const [u1, u2, u3] = [f.next(), f.next(), f.next()];
        const along = (j / pieces) * len;
        const off = Math.min(2 * p.irregularityP90, Math.abs(gauss(u1, u2)) * segSigma) * (len / pieces) * (u3 < 0.5 ? -1 : 1);
        pts.push({ x: a.pt.x + d.x * along + n.x * off, y: a.pt.y + d.y * along + n.y * off });
      }
      pts.push(b.pt);
      lc.graph.addPolyline(pts, props);
      res.lines++;
      res.length += len;
      res.byClass[props.cls] = (res.byClass[props.cls] ?? 0) + len;
    }
    const gap = spacingQuantile(av.spacing, spacings[i] as number);
    if (t + gap < hi) res.gaps.push(gap);
    t += gap;
  }
  return res;
}

export interface CrossResult {
  chords: number;
  /** Length laid (m). */
  length: number;
  /** Spacing used between neighbouring cross streets (m, the p50 of the band). */
  spacing: number;
}

/**
 * Cross streets: between two neighbouring avenues the face is a strip; streets are cut across it, perpendicular to the avenues
 * within one corner jitter (the measured spread of right angles), so the strip becomes city blocks and not a strip. Spacing:
 * the block area p50 over the avenue gap p50 (a block is one avenue gap wide) is the least; the street km budget left after the
 * avenues sets the most that fits (`budgetLength`, m: what the section may still add), whichever spaces them wider. The
 * band around that p50 has the ratios of the measured avenue spacing (the same kind of quantity: distance between neighbouring
 * parallel streets). Each strip draws its own phase, so the T junctions on the two sides of an avenue stagger as the sample shows.
 */
export function layCrossStreets(lc: LayerContext, o: { rng: Rng; direction: number; budgetLength: number; areaM2: number }): CrossResult {
  const p = lc.params;
  const av = p.avenues as AvenueParams;
  const props = lc.props(p.streetClass);
  const byBlocks = p.block.p50 / av.spacing.p50;
  const byBudget = o.budgetLength > 0 ? o.areaM2 / o.budgetLength : Infinity;
  const p50 = Math.max(byBlocks, byBudget);
  const band = { p10: (p50 * av.spacing.p10) / av.spacing.p50, p50, p90: (p50 * av.spacing.p90) / av.spacing.p50 };
  const a = unit(o.direction);
  const n = { x: -a.y, y: a.x };
  const gap = p.segment.p10 / 2;
  const minAngle = (p.minAngleP10 * Math.PI) / 180;
  const res: CrossResult = { chords: 0, length: 0, spacing: p50 };
  const snap = lc.graph.snapshot();
  const faces = sectionFaces(snap, lc.outline);
  const cuts: Vec2[][] = [];
  for (const fv of faces) {
    const ip = interiorPoint(fv.face) as Vec2;
    const r = o.rng.fork(`face:${Math.round(ip.x * 10)},${Math.round(ip.y * 10)}`);
    let lo = Infinity;
    let hi = -Infinity;
    let nlo = Infinity;
    let nhi = -Infinity;
    for (const q of fv.ring) {
      const t = q.x * a.x + q.y * a.y;
      const u = q.x * n.x + q.y * n.y;
      lo = Math.min(lo, t);
      hi = Math.max(hi, t);
      nlo = Math.min(nlo, u);
      nhi = Math.max(nhi, u);
    }
    const count = Math.ceil((hi - lo) / band.p10) + 2;
    const draws = Array.from({ length: count }, () => [r.next(), r.next(), r.next(), r.next(), r.next()] as const);
    const mid = (nlo + nhi) / 2;
    let t = lo + spacingQuantile(band, (draws[0] as readonly number[])[0] as number) / 2;
    for (let k = 1; k < count && t < hi; k++) {
      const [uS, g1, g2, b1, b3] = draws[k] as readonly [number, number, number, number, number];
      // One corner jitter at most (the measured spread of right angles): a street across a strip is off square by that much, not more.
      const dir = unit(o.direction + Math.PI / 2 + Math.max(-1, Math.min(1, gauss(g1, g2))) * p.jitter);
      const origin = { x: a.x * t + n.x * mid, y: a.y * t + n.y * mid };
      const chord = chordThrough(fv.ring, origin, dir);
      t += spacingQuantile(band, uS);
      if (!chord) continue;
      const [h0, h1] = chord;
      const len = Math.hypot(h1.pt.x - h0.pt.x, h1.pt.y - h0.pt.y);
      if (len < p.segment.p10) continue;
      if (fv.ring.some((q) => Math.hypot(q.x - h0.pt.x, q.y - h0.pt.y) < gap || Math.hypot(q.x - h1.pt.x, q.y - h1.pt.y) < gap)) continue;
      if (Math.min(crossAngle(fv.ring, h0.seg, dir), crossAngle(fv.ring, h1.seg, dir)) < minAngle) continue;
      // A street across a strip is straight: its sinuosity is the off-square angle above (a bend vertex per cross street would double the edges).
      void b1; void b3;
      cuts.push([h0.pt, h1.pt]);
      res.chords++;
      res.length += len;
    }
  }
  for (const c of cuts) lc.graph.addPolyline(c, props);
  return res;
}
