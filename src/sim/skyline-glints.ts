/**
 * Skyline glints: a few lit windows on the tallest towers that stay faintly visible through the night fog (the fog fully hides
 * the facade's lit panes beyond ~700 m; the glints are drawn without fog, dim and additive, so a tower still shows as a few
 * specks of light on the horizon). Pure (no three.js, no DOM): the engine turns the placements into one InstancedMesh.
 */
import type { Building } from '../world/blockout.ts';
import type { Vec2 } from '../world/vec.ts';
import { hash01 } from './hash.ts';

export const GLINT = {
  /** Only towers at least this tall (m) carry glints. */
  minHeight: 40,
  /** One glint per this many metres of tower height, capped. */
  perMetres: 8,
  maxPerTower: 24,
  /** Lowest and highest share of the tower's height a glint may sit at (the street level and the roof stay dark). */
  lowest: 0.15,
  highest: 0.95,
  /** Metres the glint stands off the wall (depth-buffer safety at a distance; invisible next to a 2.4 m pane). */
  offset: 0.6,
  /** Pane size (m): big enough to cover a pixel or two at the end of the fog. */
  width: 2.4,
  height: 1.8,
  /** Margin kept from the wall's corners (share of the wall's width). */
  edge: 0.1,
} as const;

export interface Glint {
  /** Spec-plane position (m) on the wall plus the offset. */
  x: number;
  y: number;
  /** Height above the building's base (m). */
  h: number;
  /** Height above sea level (m): the building's base plus `h`. */
  elevation: number;
  /** Unit outward normal of the wall, spec plane. */
  nx: number;
  ny: number;
  /** 0..1: the lit pane's brightness. */
  brightness: number;
  cool: boolean;
}

const seedOf = (b: Pick<Building, 'center'>): number => Math.round(b.center.x * 7 + b.center.y * 13);

/** Deterministic glints for the towers in `buildings`: same buildings, same glints. Glints sit on the storey grid `storey` (m). */
export function planSkylineGlints<B extends Pick<Building, 'center' | 'width' | 'depth' | 'height' | 'angle'>>(
  buildings: readonly B[],
  storey = 3.4,
  baseOf: (b: B) => number = () => 0,
): Glint[] {
  const out: Glint[] = [];
  for (const b of buildings) {
    if (b.height < GLINT.minHeight) continue;
    const seed = seedOf(b);
    const base = baseOf(b);
    const count = Math.min(GLINT.maxPerTower, Math.floor(b.height / GLINT.perMetres));
    const cos = Math.cos(b.angle);
    const sin = Math.sin(b.angle);
    const rot = (v: Vec2): Vec2 => ({ x: v.x * cos - v.y * sin, y: v.x * sin + v.y * cos });
    for (let i = 0; i < count; i++) {
      const face = Math.floor(hash01(seed, i, 1) * 4); // 0 +x, 1 -x, 2 +y, 3 -y (local axes)
      const along = (hash01(seed, i, 2) * 2 - 1) * (0.5 - GLINT.edge);
      const share = GLINT.lowest + (GLINT.highest - GLINT.lowest) * hash01(seed, i, 3);
      const floor = Math.max(1, Math.round((share * b.height) / storey));
      const h = Math.min(b.height - storey * 0.5, floor * storey - storey * 0.5);
      const hw = b.width / 2;
      const hd = b.depth / 2;
      const local: Vec2 =
        face === 0 ? { x: hw + GLINT.offset, y: along * b.depth } :
        face === 1 ? { x: -hw - GLINT.offset, y: along * b.depth } :
        face === 2 ? { x: along * b.width, y: hd + GLINT.offset } :
        { x: along * b.width, y: -hd - GLINT.offset };
      const n = rot(face === 0 ? { x: 1, y: 0 } : face === 1 ? { x: -1, y: 0 } : face === 2 ? { x: 0, y: 1 } : { x: 0, y: -1 });
      const p = rot(local);
      out.push({
        x: b.center.x + p.x, y: b.center.y + p.y, h, elevation: base + h, nx: n.x, ny: n.y,
        brightness: 0.6 + 0.4 * hash01(seed, i, 4),
        cool: hash01(seed, i, 5) < 0.3,
      });
    }
  }
  return out;
}
