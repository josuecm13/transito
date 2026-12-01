import type { WorldData } from './world-data.ts';
import { gridRect, rectContainsPoint } from './rect-cut.ts';

/**
 * The height (m) of the ground AS DRAWN at a spec point: the land mesh, or the top of the street / sidewalk / block layer resting on it.
 * world-view registers it for each WorldData it builds; world-physics lifts its heightfield to it, so the car and Tito stand on the
 * surface the player sees and not on the ideal terrain a road layer now sits above. Absent (tests, headless): the ideal terrain stands.
 */
export type DrawnGround = (x: number, y: number) => number;

const registry = new WeakMap<WorldData, DrawnGround>();

export const setDrawnGround = (data: WorldData, f: DrawnGround): void => void registry.set(data, f);
export const drawnGroundOf = (data: WorldData): DrawnGround | undefined => registry.get(data);

/**
 * Ground height as drawn at (x, y) in whichever world holds the point (Act 1's fine grid, else a sector's), for things that rest on
 * the visible surface without a collider of their own (the car's body). Falls back to that world's ideal terrain.
 */
export function drawnHeightAt(act1: WorldData, sectors: readonly { data: WorldData }[], x: number, y: number): number {
  const p = { x, y };
  const owner = rectContainsPoint(gridRect(act1.terrain.grid), p) ? act1 : (sectors.find((w) => rectContainsPoint(gridRect(w.data.terrain.grid), p))?.data ?? act1);
  return (registry.get(owner) ?? ((px: number, py: number) => owner.terrain.heightAt(px, py)))(x, y);
}
