import type { TriSoup } from './street-surface.ts';

/**
 * The height of a draped land mesh AS DRAWN: a spatial grid over its triangles and barycentric interpolation of the
 * vertex heights (the land mesh is coarse, so it departs from the ideal terrain by up to a metre between its vertices).
 * Street / sidewalk / block layers take their base from this, so they sit on the surface the player sees and not on the
 * ideal terrain the land mesh only approximates. Outside every triangle `fallback` answers (the ideal terrain).
 */
export interface LandSampler {
  /** Height (m) of the drawn land at (x, y); `fallback` where no land triangle covers the point. */
  heightAt(x: number, y: number): number;
  /** Height of the drawn land at (x, y), or undefined where no land triangle covers the point. */
  tryHeightAt(x: number, y: number): number | undefined;
  /** True when a land triangle covers (x, y). */
  covers(x: number, y: number): boolean;
}

/** Several land meshes drawn side by side (a sector and the owners of the ground around it): the first that covers a point answers. */
export function chainSamplers(parts: readonly LandSampler[], fallback: (x: number, y: number) => number): LandSampler {
  const find = (x: number, y: number): number | undefined => {
    for (const s of parts) {
      const r = s.tryHeightAt(x, y);
      if (r !== undefined) return r;
    }
    return undefined;
  };
  return { heightAt: (x, y) => find(x, y) ?? fallback(x, y), tryHeightAt: find, covers: (x, y) => find(x, y) !== undefined };
}

const CELL = 16;
const KEY = 100003;

export function landSampler(soup: TriSoup, vertexHeight: (x: number, y: number) => number, fallback: (x: number, y: number) => number): LandSampler {
  const p = soup.positions;
  const idx = soup.indices;
  const vh = new Float64Array(p.length / 2).fill(NaN);
  const h = (v: number): number => {
    let r = vh[v] as number;
    if (r !== r) {
      r = vertexHeight(p[v * 2] as number, p[v * 2 + 1] as number);
      vh[v] = r;
    }
    return r;
  };
  const cells = new Map<number, number[]>();
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] as number, b = idx[t + 1] as number, c = idx[t + 2] as number;
    const xs = [p[a * 2] as number, p[b * 2] as number, p[c * 2] as number];
    const ys = [p[a * 2 + 1] as number, p[b * 2 + 1] as number, p[c * 2 + 1] as number];
    for (let i = Math.floor(Math.min(...xs) / CELL); i <= Math.floor(Math.max(...xs) / CELL); i++) {
      for (let j = Math.floor(Math.min(...ys) / CELL); j <= Math.floor(Math.max(...ys) / CELL); j++) {
        const k = i * KEY + j;
        const l = cells.get(k);
        if (l) l.push(t);
        else cells.set(k, [t]);
      }
    }
  }
  const E = -1e-9;
  /** Height of the triangle at index t covering (x, y), or undefined. Edge hits take the first triangle (neighbours agree on shared edges). */
  const find = (x: number, y: number): number | undefined => {
    const l = cells.get(Math.floor(x / CELL) * KEY + Math.floor(y / CELL));
    if (!l) return undefined;
    for (const t of l) {
      const a = idx[t] as number, b = idx[t + 1] as number, c = idx[t + 2] as number;
      const ax = p[a * 2] as number, ay = p[a * 2 + 1] as number, bx = p[b * 2] as number, by = p[b * 2 + 1] as number, cx = p[c * 2] as number, cy = p[c * 2 + 1] as number;
      const d = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
      if (d > -1e-12 && d < 1e-12) continue;
      const u = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / d;
      const v = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / d;
      const w = 1 - u - v;
      if (u < E || v < E || w < E) continue;
      return u * h(a) + v * h(b) + w * h(c);
    }
    return undefined;
  };
  /**
   * Off the land (coast, a sector edge) the nearest land triangle's plane carries on (barycentric weights clamped), so a road piece
   * that crosses the shoreline keeps the land's height on its land side instead of dropping to the ideal terrain under the sea.
   */
  const nearest = (x: number, y: number): number | undefined => {
    let best = Infinity;
    let out: number | undefined;
    const ci = Math.floor(x / CELL);
    const cj = Math.floor(y / CELL);
    for (let i = ci - 2; i <= ci + 2; i++) {
      for (let j = cj - 2; j <= cj + 2; j++) {
        for (const t of cells.get(i * KEY + j) ?? []) {
          const a = idx[t] as number, b = idx[t + 1] as number, c = idx[t + 2] as number;
          const ax = p[a * 2] as number, ay = p[a * 2 + 1] as number, bx = p[b * 2] as number, by = p[b * 2 + 1] as number, cx = p[c * 2] as number, cy = p[c * 2 + 1] as number;
          const d = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
          if (d > -1e-12 && d < 1e-12) continue;
          const u = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / d;
          const v = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / d;
          const w = 1 - u - v;
          const miss = Math.max(0, -u, -v, -w);
          if (miss >= best) continue;
          best = miss;
          const cu = Math.max(0, u), cv = Math.max(0, v), cw = Math.max(0, w);
          const k = cu + cv + cw;
          out = (cu * h(a) + cv * h(b) + cw * h(c)) / k;
        }
      }
    }
    return out;
  };
  return {
    heightAt: (x, y) => find(x, y) ?? nearest(x, y) ?? fallback(x, y),
    tryHeightAt: find,
    covers: (x, y) => find(x, y) !== undefined,
  };
}
