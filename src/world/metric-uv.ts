/**
 * Metric texture coordinates (ported from the geospatial engine's wallGrid.ts). Pure: arrays in, arrays out.
 *
 * Walls (|ny| <= 0.5): u runs along the wall in metres, v is the height in metres. Roofs, floors and flat ground
 * (|ny| > 0.5): u, v are world x, z in metres. Coordinates come out in texture REPEATS (metres / metres-per-repeat),
 * so a texture tiles at real-world size whatever the geometry's scale.
 */

/** Wall coordinates in metres, or null for a roof / floor (|ny| > 0.5) or a degenerate normal. Same tangent rule as the source. */
export function wallCoords(x: number, y: number, z: number, nx: number, ny: number, nz: number): { u: number; v: number } | null {
  if (Math.abs(ny) > 0.5) return null;
  const len = Math.hypot(nx, nz);
  if (len === 0) return null;
  return { u: (x * -nz + z * nx) / len, v: y };
}

/** Ground coordinates in texture repeats, for a tile of `tile` metres. */
export function groundCoords(x: number, z: number, tile: number): { u: number; v: number } {
  return { u: x / tile, v: z / tile };
}

export interface UvRepeats {
  /** Metres per facade repeat, across (u) and up (v). */
  facade: { u: number; v: number };
  /** Metres per repeat for roofs, floors and ground. */
  tile: number;
}

/**
 * UVs (2 per vertex, in repeats) for positions (x, y, z per vertex, y up). Without normals every vertex is treated as
 * ground (x, z), so a bare geometry never crashes; a zero or non-finite normal also falls back to ground.
 */
export function metricUvs(positions: ArrayLike<number>, normals: ArrayLike<number> | undefined, repeats: UvRepeats): Float32Array {
  const n = Math.floor(positions.length / 3);
  const uv = new Float32Array(n * 2);
  const hasNormals = normals !== undefined && normals.length >= n * 3;
  for (let i = 0; i < n; i++) {
    const x = positions[i * 3] as number;
    const y = positions[i * 3 + 1] as number;
    const z = positions[i * 3 + 2] as number;
    const wall = hasNormals ? wallCoords(x, y, z, normals[i * 3] as number, normals[i * 3 + 1] as number, normals[i * 3 + 2] as number) : null;
    if (wall) {
      uv[i * 2] = wall.u / repeats.facade.u;
      uv[i * 2 + 1] = wall.v / repeats.facade.v;
    } else {
      const g = groundCoords(x, z, repeats.tile);
      uv[i * 2] = g.u;
      uv[i * 2 + 1] = g.v;
    }
  }
  return uv;
}
