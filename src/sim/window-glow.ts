/**
 * Lit panes at night: which facade cells glow, in which tone, as RGBA bytes for the emissive map. Pure (no three.js, no DOM).
 * Ported from the sibling geospatial engine's nightWindows.ts (density 0.25, a pane rectangle inside each cell, warm and cool
 * tones), made deterministic across platforms (integer hash instead of a float sine) and given more variety:
 *   - a coarse 4 x 4 cell zone factor (0.4 .. 1.6, mean 1) varies the density between neighbouring areas of a facade, so
 *     neighbouring buildings (which sample different parts of the texture, the UVs are metric and world-anchored) differ;
 *   - warm and cool tones are mixed per cell (the source gave a whole building one tone);
 *   - each lit pane has its own brightness.
 * The texture is a PATTERN_CELLS x PATTERN_CELLS block of facade cells (one cell = one bay wide, one storey tall). It tiles
 * in the facade repeat grid: the facade map covers 2 x 2 cells per repeat, this covers PATTERN_CELLS / 2 repeats each way.
 */

/**
 * The atlas: SEED_COUNT bands stacked vertically, one per pane seed. A band is PATTERN_COLS cells wide (it wraps sideways: the
 * atlas is one column wide, so wrapping never reaches another band) and PATTERN_ROWS storeys tall (taller than the tallest tower, so
 * a wall never wraps vertically and so never repeats). One cell = CELL_TEXELS x CELL_TEXELS texels.
 */
export const SEED_COUNT = 8;
export const PATTERN_COLS = 8;
export const PATTERN_ROWS = 80;
export const CELL_TEXELS = 4;
export const ATLAS_WIDTH = PATTERN_COLS * CELL_TEXELS;
export const BAND_HEIGHT = PATTERN_ROWS * CELL_TEXELS;
export const ATLAS_HEIGHT = SEED_COUNT * BAND_HEIGHT;
/** Share of cells whose pane is lit (the source's DENSITY_REAL). */
export const DENSITY = 0.25;
/** Share of lit cells with the cool tone. */
export const COOL_SHARE = 0.3;
/** The pane's rectangle inside a cell (local 0..1); inside the facade map's glass (0.25 .. 0.75). The source's top edge 0.75 is pulled to 0.7 so it never touches the frame. */
export const PANE_RECT = { x0: 0.3, x1: 0.7, y0: 0.3, y1: 0.7 };
/** The source's `windowColors` (scene/themes/realistic.ts). */
export const WARM = '#ffc25a';
export const COOL = '#bcd8ff';
export const ZONE_CELLS = 4;
export const DEFAULT_PATTERN_SEED = 1;

/** Deterministic 32-bit integer hash of two cells and a salt, in [0, 1). */
export function hash01(x: number, y: number, salt: number): number {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1) ^ Math.imul(salt | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

export interface PaneCell {
  lit: boolean;
  cool: boolean;
  /** 0.6 .. 1: how bright a lit pane is. */
  brightness: number;
}

/** The lit-or-not rule for facade cell (`cx`, `cy`) (cell units, any integers). Same inputs, same answer, anywhere. */
export function paneCell(cx: number, cy: number, seed = DEFAULT_PATTERN_SEED): PaneCell {
  const zone = hash01(Math.floor(cx / ZONE_CELLS), Math.floor(cy / ZONE_CELLS), seed + 101);
  const density = DENSITY * (0.4 + 1.2 * zone);
  return {
    lit: hash01(cx, cy, seed) < density,
    cool: hash01(cx, cy, seed + 7) < COOL_SHARE,
    brightness: 0.6 + 0.4 * hash01(cx, cy, seed + 13),
  };
}

const hexRgb = (hex: string): [number, number, number] => {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

/** The lit-rule seed of band `index` (0 .. SEED_COUNT - 1): spread apart so the rule's salts (seed + 7, + 13, + 101) never coincide between bands. */
export const bandSeed = (index: number, base = DEFAULT_PATTERN_SEED): number => base + index * 7919;

/** RGBA bytes of ONE band (ATLAS_WIDTH x BAND_HEIGHT, row 0 at the bottom like the facade map): black outside lit panes. Same index, same bytes. */
export function bandBytes(index: number, base = DEFAULT_PATTERN_SEED): Uint8Array {
  const data = new Uint8Array(ATLAS_WIDTH * BAND_HEIGHT * 4);
  const warm = hexRgb(WARM);
  const cool = hexRgb(COOL);
  const seed = bandSeed(index, base);
  for (let y = 0; y < BAND_HEIGHT; y++) {
    for (let x = 0; x < ATLAS_WIDTH; x++) {
      const i = (y * ATLAS_WIDTH + x) * 4;
      data[i + 3] = 255;
      const lx = ((x % CELL_TEXELS) + 0.5) / CELL_TEXELS;
      const ly = ((y % CELL_TEXELS) + 0.5) / CELL_TEXELS;
      if (lx <= PANE_RECT.x0 || lx >= PANE_RECT.x1 || ly <= PANE_RECT.y0 || ly >= PANE_RECT.y1) continue;
      const cell = paneCell(Math.floor(x / CELL_TEXELS), Math.floor(y / CELL_TEXELS), seed);
      if (!cell.lit) continue;
      const c = cell.cool ? cool : warm;
      data[i] = Math.round(c[0] * cell.brightness);
      data[i + 1] = Math.round(c[1] * cell.brightness);
      data[i + 2] = Math.round(c[2] * cell.brightness);
    }
  }
  return data;
}

/** The whole atlas: the SEED_COUNT bands stacked, band 0 at the bottom (v = 0). */
export function atlasBytes(base = DEFAULT_PATTERN_SEED): Uint8Array {
  const out = new Uint8Array(ATLAS_WIDTH * ATLAS_HEIGHT * 4);
  for (let k = 0; k < SEED_COUNT; k++) out.set(bandBytes(k, base), k * ATLAS_WIDTH * BAND_HEIGHT * 4);
  return out;
}

/** GPU bytes of the atlas with mipmaps (base x 4/3). */
export const atlasBytesBudget = (): number => Math.ceil((ATLAS_WIDTH * ATLAS_HEIGHT * 4 * 4) / 3);

/** Facade cell width (m), as in world/surface-bytes.ts CELL_WIDTH (the facade map's bay). */
const BAY = 3.5;

/** Which of the SEED_COUNT patterns a building uses, and where in that band its walls start. */
export interface PaneLayout {
  seed: number;
  /** Whole cells added to the wall coordinate (sideways phase). */
  colOffset: number;
  /** Whole storeys added to the height: >= 1, leaving >= 1 row clear above the roof line inside the band. */
  rowOffset: number;
  /** 1, or less for a building taller than the band can hold (PATTERN_ROWS - 2 storeys): its height is compressed into the band, never wrapped. */
  squeeze: number;
}

/** Deterministic choice for a building at (`x`, `y`) metres with `storeys` floors (platform-independent integer hash of its position in decimetres). */
export function paneLayout(x: number, y: number, storeys: number, base = DEFAULT_PATTERN_SEED): PaneLayout {
  const [ix, iy] = [Math.round(x * 10), Math.round(y * 10)];
  const seed = Math.floor(hash01(ix, iy, base + 211) * SEED_COUNT);
  const colOffset = Math.floor(hash01(ix, iy, base + 223) * PATTERN_COLS);
  const room = PATTERN_ROWS - 2 - Math.ceil(storeys); // free rows for the offset, keeping 1 row clear at both ends
  const rowOffset = room >= 0 ? 1 + Math.floor(hash01(ix, iy, base + 227) * (room + 1)) : 1;
  return { seed, colOffset, rowOffset, squeeze: Math.min(1, (PATTERN_ROWS - 2) / Math.max(1, storeys)) };
}

/**
 * Atlas coordinates (0..1) of a wall point: `u` metres along the wall (world-anchored like the facade map, whole-cell offsets
 * keep every pane aligned with the facade glass), `y` metres above the building's base. Sideways it wraps (the atlas is one
 * column wide); vertically it stays strictly inside the building's band, so it never reads another seed.
 */
export function paneUv(layout: PaneLayout, u: number, y: number, storey: number): { u: number; v: number } {
  return {
    u: (u / BAY + layout.colOffset) / PATTERN_COLS,
    v: (layout.seed * PATTERN_ROWS + layout.rowOffset + (y / storey) * layout.squeeze) / (SEED_COUNT * PATTERN_ROWS),
  };
}
