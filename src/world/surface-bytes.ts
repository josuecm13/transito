/**
 * Procedural surface textures as plain RGBA bytes (no three.js, no DOM): ported from the sibling geospatial engine's
 * "Realistic" theme (client/src/scene/themes/textures.ts). Seeded (mulberry32), no image assets: same seed -> same bytes.
 * `src/engine/surfaces.ts` wraps the bytes in DataTextures.
 *
 * The game multiplies these by per-vertex colour (district / measured tone), so the game's colours are near-white
 * (SURFACE_COLORS) and the bytes carry only the pattern (windows, grain, blobs, waves).
 */

export const TEXTURE_SIZE = 64;
/** Facade cell width in metres (one bay), as in the source wallGrid. The floor height comes from `scale.storey`. */
export const CELL_WIDTH = 3.5;

/** Metres covered by one repeat of each ground texture: 8 for asphalt (fine grain), 16 for the rest (source values). */
export const GROUND_TILE_METRES = { asphalt: 8, grass: 16, forest: 16, water: 16, roof: 16 } as const;

export interface SurfaceColors { facade: string; roof: string; asphalt: string; grass: string; forest: string; water: string }
export type SurfaceName = keyof SurfaceColors;
export const SURFACE_NAMES: readonly SurfaceName[] = ['facade', 'roof', 'asphalt', 'grass', 'forest', 'water'];

/** The source theme's `textures.colors`, verbatim (reference values; the game uses SURFACE_COLORS below). */
export const REALISTIC_COLORS: SurfaceColors = {
  facade: '#d2b8a0', roof: '#8a8680', asphalt: '#5c5c5e', grass: '#4f7d3a', forest: '#2f5a2c', water: '#2f5f8a',
};
/** The source theme's `textures.tints` (multiplied into the facade by building kind). Ported as data; the game tones by district. */
export const REALISTIC_TINTS = { measured: '#ffffff', defaulted: '#c9c0b8', generated: '#8fa8d0' } as const;

/**
 * What the game bakes: near-white bases, because the vertex colour supplies the hue and the product must stay close to
 * it (the source bakes the hue into the texture and has no vertex colour). Forest is slightly green so its blobs read.
 */
export const SURFACE_COLORS: SurfaceColors = {
  facade: '#f2eee8', roof: '#e8e8e8', asphalt: '#ececec', grass: '#f2f2f2', forest: '#dde6dd', water: '#f2f2f2',
};

export type Rgb = [number, number, number];
type Rng = () => number;

export function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** `#rgb` or `#rrggbb`; throws on anything else (the source silently produced NaN bytes). */
export function parseHex(hex: string): Rgb {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) throw new Error(`bad colour "${hex}"`);
  const h = m[1] as string;
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  const n = parseInt(full, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const SIZE = TEXTURE_SIZE;
const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
const shade = (c: Rgb, f: number): Rgb => [clamp(c[0] * f), clamp(c[1] * f), clamp(c[2] * f)];
const mix = (a: Rgb, b: Rgb, t: number): Rgb => [
  clamp(a[0] + (b[0] - a[0]) * t), clamp(a[1] + (b[1] - a[1]) * t), clamp(a[2] + (b[2] - a[2]) * t),
];

function fill(fn: (x: number, y: number) => Rgb): Uint8Array {
  const data = new Uint8Array(SIZE * SIZE * 4);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const c = fn(x, y);
      const i = (y * SIZE + x) * 4;
      data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; data[i + 3] = 255;
    }
  }
  return data;
}

/** 2 cells by 2 floors, so it repeats every 2 * CELL_WIDTH by 2 storeys. */
function drawFacade(color: Rgb, rng: Rng): Uint8Array {
  const cell = SIZE / 2;
  const glass = shade(color, 0.35);
  const sill = shade(color, 0.7);
  return fill((x, y) => {
    const cx = x % cell;
    const cy = y % cell;
    const noise = 0.95 + rng() * 0.1;
    if (cx >= 8 && cx < 24 && cy >= 8 && cy < 24) return shade(glass, noise);
    if (cx >= 7 && cx < 25 && cy === 24) return shade(sill, noise);
    return shade(color, noise);
  });
}

function drawRoof(color: Rgb, rng: Rng): Uint8Array {
  return fill(() => shade(color, (0.85 + rng() * 0.25) * (rng() < 0.12 ? 1.2 : 1)));
}

function drawAsphalt(color: Rgb, rng: Rng): Uint8Array {
  const fleck = shade(color, 1.8);
  return fill(() => (rng() < 0.03 ? fleck : shade(color, 0.9 + rng() * 0.2)));
}

function drawGrass(color: Rgb, rng: Rng): Uint8Array {
  const light = shade(color, 1.2);
  const dark = shade(color, 0.8);
  return fill(() => (rng() < 0.5 ? light : dark));
}

function drawForest(color: Rgb, rng: Rng): Uint8Array {
  const blobs: { x: number; y: number; r: number }[] = [];
  for (let i = 0; i < 14; i++) blobs.push({ x: rng() * SIZE, y: rng() * SIZE, r: 4 + rng() * 6 });
  const dark = shade(color, 0.6);
  return fill((x, y) => {
    let inside = false;
    for (const b of blobs) {
      const dx = Math.min(Math.abs(x - b.x), SIZE - Math.abs(x - b.x)); // wrap so the texture tiles
      const dy = Math.min(Math.abs(y - b.y), SIZE - Math.abs(y - b.y));
      if (dx * dx + dy * dy < b.r * b.r) { inside = true; break; }
    }
    return shade(inside ? dark : color, 0.95 + rng() * 0.1);
  });
}

function drawWater(color: Rgb, rng: Rng): Uint8Array {
  const light = shade(color, 1.25);
  const phase = rng() * Math.PI * 2;
  return fill((x, y) => {
    const wave = Math.sin((y / SIZE) * Math.PI * 8 + phase + Math.sin((x / SIZE) * Math.PI * 2) * 0.6);
    return shade(mix(color, light, Math.max(0, wave) * 0.5), 0.98 + rng() * 0.04);
  });
}

/** All six textures' RGBA bytes (64 x 64 each). Draw order and rng use are the source's, so equal seeds give the source's bytes. */
export function surfaceBytes(colors: SurfaceColors, seed = 1): Record<SurfaceName, Uint8Array> {
  const rng = mulberry32(seed);
  return {
    facade: drawFacade(parseHex(colors.facade), rng),
    roof: drawRoof(parseHex(colors.roof), rng),
    asphalt: drawAsphalt(parseHex(colors.asphalt), rng),
    grass: drawGrass(parseHex(colors.grass), rng),
    forest: drawForest(parseHex(colors.forest), rng),
    water: drawWater(parseHex(colors.water), rng),
  };
}

/** GPU memory of `count` 64 x 64 RGBA textures with mipmaps (base x 4/3), the source's formula. */
export function surfaceBytesBudget(count: number): number {
  return count * Math.ceil((SIZE * SIZE * 4 * 4) / 3);
}
