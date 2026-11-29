/**
 * Shared procedural surface look: ONE texture set and a handful of materials for every mesh in every sector.
 * Materials keep per-vertex colour (map x vertexColor), so the game's district / measured tones still show.
 *
 * Ownership: textures and materials here are flagged `userData.shared`, so `disposeObject` (sector teardown) leaves them
 * alone; the owner (the world-view plugin) calls `disposeSurfaces()` when the game stops. `surfaces()` re-creates them lazily.
 * `?textures=off` -> `configureSurfaces({ enabled: false })` -> `surfaces()` returns undefined and meshes keep the flat look.
 */
import { BufferGeometry, DataTexture, Float32BufferAttribute, MeshStandardMaterial, NearestFilter, NearestMipmapNearestFilter, RGBAFormat, RepeatWrapping, ClampToEdgeWrapping, SRGBColorSpace, UnsignedByteType } from 'three/webgpu';
import {
  CELL_WIDTH, GROUND_TILE_METRES, SURFACE_COLORS, SURFACE_NAMES, TEXTURE_SIZE, surfaceBytes, surfaceBytesBudget,
  type SurfaceName,
} from '../world/surface-bytes.ts';
import { metricUvs, type UvRepeats } from '../world/metric-uv.ts';
import { ATLAS_HEIGHT, ATLAS_WIDTH, atlasBytes, atlasBytesBudget } from '../sim/window-glow.ts';
import { windowEmissiveIntensity } from '../sim/night.ts';
import { currentNight } from './night-level.ts';

export type SurfaceTextures = Record<SurfaceName, DataTexture>;

export interface SurfaceMaterials {
  /** Building walls and building roofs (write depth). */
  facade: MeshStandardMaterial;
  roof: MeshStandardMaterial;
  /** Ground layers (streets, sidewalks, blocks, parks): asphalt grain, tile 8 m. */
  ground: MeshStandardMaterial;
  /** Far ground (land cover): grass pattern, tile 16 m. */
  far: MeshStandardMaterial;
  /** Rivers, lake, canal: water waves, tile 16 m. */
  water: MeshStandardMaterial;
}

export interface Surfaces {
  textures: SurfaceTextures;
  materials: SurfaceMaterials;
  /** Metres per repeat (facade from the storey height, ground tiles from the source). */
  /** Emissive pattern of lit panes on the facade material (night only; engine/night-lights.ts drives its intensity). */
  panes: DataTexture;
  paneBytes: number;
  repeats: { facade: { u: number; v: number }; roof: number; asphalt: number; grass: number; water: number };
  bytes: number;
}

export const DEFAULT_SEED = 1;

function toTexture(data: Uint8Array): DataTexture {
  const tex = new DataTexture(data, TEXTURE_SIZE, TEXTURE_SIZE, RGBAFormat, UnsignedByteType);
  tex.magFilter = NearestFilter;
  tex.minFilter = NearestMipmapNearestFilter;
  tex.generateMipmaps = true;
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.colorSpace = SRGBColorSpace;
  tex.userData.shared = true;
  tex.needsUpdate = true;
  return tex;
}

export function createSurfaceTextures(seed = DEFAULT_SEED): SurfaceTextures {
  const bytes = surfaceBytes(SURFACE_COLORS, seed);
  const out = {} as SurfaceTextures;
  for (const k of SURFACE_NAMES) out[k] = toTexture(bytes[k]);
  return out;
}

/** GPU bytes of a texture set, mipmaps included. */
export function textureBytes(set: SurfaceTextures): number {
  return surfaceBytesBudget(Object.keys(set).length);
}

function sharedMaterial(map: DataTexture, name: string, roughness = 1): MeshStandardMaterial {
  const m = new MeshStandardMaterial({ map, vertexColors: true, roughness, metalness: 0 });
  m.name = name;
  m.userData.shared = true;
  return m;
}

/**
 * The lit-pane atlas: SEED_COUNT window patterns stacked in one column (sim/window-glow.ts). It is read through the SECOND uv set
 * (`channel` 1, attribute `uv1`, baked per building by texturedBuildingsMesh), which carries the building's seed band and offsets, so
 * the shared facade material needs no per-building copy. Wraps sideways only; vertical wrapping is never reached (bands are
 * taller than the tallest wall) and ClampToEdge keeps it from reading the far band.
 */
export function createPaneTexture(base = DEFAULT_SEED): DataTexture {
  const tex = new DataTexture(atlasBytes(base), ATLAS_WIDTH, ATLAS_HEIGHT, RGBAFormat, UnsignedByteType);
  tex.magFilter = NearestFilter;
  tex.minFilter = NearestMipmapNearestFilter; // far away the panes average out to a soft speckle
  tex.generateMipmaps = true;
  tex.wrapS = RepeatWrapping;
  tex.wrapT = ClampToEdgeWrapping;
  tex.channel = 1;
  tex.colorSpace = SRGBColorSpace;
  tex.userData.shared = true;
  tex.needsUpdate = true;
  return tex;
}

export function createSurfaces(storey: number, seed = DEFAULT_SEED): Surfaces {
  const textures = createSurfaceTextures(seed);
  const panes = createPaneTexture(seed);
  const facade = sharedMaterial(textures.facade, 'surface:facade');
  facade.emissive.set(0xffffff);
  facade.emissiveMap = panes;
  facade.emissiveIntensity = 0; // day: exactly off; engine/night-lights.ts raises it with the night factor
  return {
    textures,
    panes,
    paneBytes: atlasBytesBudget(),
    materials: {
      facade,
      roof: sharedMaterial(textures.roof, 'surface:roof'),
      ground: sharedMaterial(textures.asphalt, 'surface:ground'),
      far: sharedMaterial(textures.grass, 'surface:far-ground'),
      water: sharedMaterial(textures.water, 'surface:water', 0.35),
    },
    repeats: {
      facade: { u: 2 * CELL_WIDTH, v: 2 * storey },
      roof: GROUND_TILE_METRES.roof,
      asphalt: GROUND_TILE_METRES.asphalt,
      grass: GROUND_TILE_METRES.grass,
      water: GROUND_TILE_METRES.water,
    },
    bytes: textureBytes(textures),
  };
}

let enabled = true;
let storeyHeight = 3;
let current: Surfaces | undefined;

/** Called once at launch (world-view): `enabled` from `?textures`, `storey` from `scale.storey`. Drops any built set. */
export function configureSurfaces(opts: { enabled: boolean; storey?: number }): void {
  disposeSurfaces();
  enabled = opts.enabled;
  if (opts.storey !== undefined) storeyHeight = opts.storey;
}

/** The shared set (built on first use), or undefined when textures are off. */
export function surfaces(): Surfaces | undefined {
  if (!enabled) return undefined;
  if (!current) {
    current = createSurfaces(storeyHeight);
    current.materials.facade.emissiveIntensity = windowEmissiveIntensity(currentNight()); // a set built at night starts lit
  }
  return current;
}

/** Disposes the shared textures and materials (owner teardown only, never a sector teardown). */
export function disposeSurfaces(): void {
  if (!current) return;
  for (const m of Object.values(current.materials)) m.dispose();
  for (const t of Object.values(current.textures)) t.dispose();
  current.panes.dispose();
  current = undefined;
}

/**
 * Adds a `uv` attribute in texture repeats from the geometry's world-space positions and normals (metric: see
 * world/metric-uv.ts). A geometry without normals (or `groundOnly`, for terrain-draped
 * layers whose steep slopes must not be read as walls) is treated as flat ground; without positions nothing happens.
 */
export function applyMetricUvs(geometry: BufferGeometry, repeats: UvRepeats, groundOnly = false): void {
  const pos = geometry.getAttribute('position');
  if (!pos) return;
  const nor = groundOnly ? undefined : geometry.getAttribute('normal');
  geometry.setAttribute('uv', new Float32BufferAttribute(metricUvs(pos.array, nor?.array, repeats), 2));
}
