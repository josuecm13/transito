/**
 * Fog culling (pure). Three.js linear fog is a function of view depth (distance along the camera's forward axis), and
 * is fully opaque from `fogFar` on. A box whose nearest corner is already at depth >= fogFar is drawn as flat fog colour,
 * so skipping it changes no pixel. Skyscrapers are exempt (they must show far away, see `splitForFogCull`).
 */
export interface V3 {
  x: number;
  y: number;
  z: number;
}
export interface Box {
  min: V3;
  max: V3;
}

/** Chunk edge (m) and the height (m) from which a building is a skyscraper that is never culled (same 40 m as the skyline glints). */
export const FOG_CULL = { cell: 400, towerMinHeight: 40 } as const;

/** True when every point of the box lies at view depth >= fogFar along `fwd` (a unit vector) from `cam`. */
export function fullyFogged(box: Box, cam: V3, fwd: V3, fogFar: number): boolean {
  // Depth is linear, so its minimum over the box is at the corner picked per axis by the sign of fwd.
  const lo = (min: number, max: number, f: number): number => (f >= 0 ? min : max);
  const nearest =
    lo(box.min.x, box.max.x, fwd.x) * fwd.x + lo(box.min.y, box.max.y, fwd.y) * fwd.y + lo(box.min.z, box.max.z, fwd.z) * fwd.z;
  return nearest - (cam.x * fwd.x + cam.y * fwd.y + cam.z * fwd.z) >= fogFar;
}

/**
 * Skyscrapers (height >= towerMin) go to `towers` and are always drawn; the rest are grouped by the `cell`-metre grid cell
 * of their scene-plane position (`at` gives x and z). Chunks come out in a stable order (by cell key).
 */
export function splitForFogCull<B extends { height: number }>(
  buildings: readonly B[],
  cell: number,
  towerMin: number,
  at: (b: B) => { x: number; z: number },
): { towers: B[]; chunks: B[][] } {
  const towers: B[] = [];
  const cells = new Map<string, B[]>();
  for (const b of buildings) {
    if (b.height >= towerMin) {
      towers.push(b);
      continue;
    }
    const p = at(b);
    const key = `${Math.floor(p.x / cell)},${Math.floor(p.z / cell)}`;
    const list = cells.get(key);
    if (list) list.push(b);
    else cells.set(key, [b]);
  }
  return { towers, chunks: [...cells.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, v]) => v) };
}
