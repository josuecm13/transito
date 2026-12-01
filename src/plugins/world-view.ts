import type { GameContext, GamePlugin } from '../ecs/plugin.ts';
import { ownSceneAdditions } from '../engine/dispose-object.ts';
import { configureSurfaces, disposeSurfaces } from '../engine/surfaces.ts';
import { glintsGroup, lampsGroup } from '../engine/night-lights.ts';
import { GLINT, planSkylineGlints } from '../sim/skyline-glints.ts';
import { parseFeatureFlag } from '../sim/launch-flags.ts';
import { streetLamps } from '../sim/street-lamps.ts';
import { pointInPolygon } from '../world/geometry.ts';
import { parseTexturesFlag } from '../sim/launch-flags.ts';
import { LandCoverKey, SectorHostKey, SectorWorldsKey, WorldDataKey } from './keys.ts';
import type { WorldData } from '../world/world-data.ts';
import type { Rect } from '../world/geometry.ts';
import { clipSoupToRects, gridRect, insideAny, sectorCutsFor, subtractRects, type SectorCut } from '../world/rect-cut.ts';
import { createSectorHost } from '../ecs/sector-host.ts';
import { releaseSharedLayer } from '../ui/minimap-layer.ts';
import { specToScene } from '../world/coords.ts';
import { clipLandToRect, drapeSoup } from '../world/drape.ts';
import { chainSamplers, landSampler, type LandSampler } from '../world/land-sampler.ts';
import { setDrawnGround } from '../world/drawn-ground.ts';
import { ribbon } from '../world/ribbon.ts';
import { AVENUE_KINDS } from '../world/streets/region.ts';
import { buildStreetSurfaces, ringOutline, STREET_LAYERS } from '../world/street-surface.ts';
import type { TriSoup } from '../world/street-surface.ts';
import type { CityBuilding } from '../world/streets/buildings.ts';
import { FOG_CULL, splitForFogCull } from '../sim/fog-cull.ts';
import { registerFogCull } from './fog-cull.ts';
import { isCityBlock } from '../world/streets/city.ts';
import { courtLines, courtRect } from '../world/court-layout.ts';
import {
  MARKER_HEIGHT,
  PALETTE,
  buildingsMesh,
  addGround,
  farGroundMesh,
  groundMesh,
  landMesh,
  landmarkMarker,
  liftSoup,
  lockWallsMesh,
  ribbonSoup,
  surfaceMesh,
  triangulatePolygons,
} from '../engine/meshes.ts';
import type { GroundLayer, HeightSoup } from '../engine/meshes.ts';
import type { RiverCourse } from '../world/water.ts';
import { coverAt, densityAt } from '../world/cover.ts';
import { createWorldLabels } from '../ui/world-labels.ts';
import type { WorldLabel } from '../ui/world-labels.ts';

/**
 * Ground layer heights (m above the land at y = 0), bottom-up. Higher layers paint over lower ones
 * where they overlap (junctions: the wider street class wins), so each overlapping pair needs its
 * own height. 1 cm steps are plenty of depth precision at the H0 camera distance.
 */
const LAYER_Y = {
  block: 0.04,
  water: 0.015, // rivers follow their carved bed, not the land mesh (not snapped)
  court: 0.07,
  courtLine: 0.1,
  sidewalk: 0.08,
  barrier: 0.09,
  alley: 0.12,
  local: 0.15,
  collector: 0.18,
  avenue: 0.21,
  marking: 0.24,
} as const;

const COURT_LINE_M = 0.25;

/**
 * How finely the ground is draped over the terrain (world/drape.ts): triangles split until the
 * terrain is within `tolerance` m of the flat chord, down to `minEdge` m, never longer than `maxEdge` m.
 * The land base is only the backdrop under the city layers, so it may be coarser.
 */
const DRAPE = {
  land: { maxEdge: 48, minEdge: 8, tolerance: 0.4 },
  /** Street / sidewalk / block layers are draped against the land mesh as drawn (world/land-sampler.ts), so edges are about a land triangle long. */
  layers: { maxEdge: 12, minEdge: 1.5, tolerance: 0.02 },
} as const;

/**
 * The far ground (layers 1-2, whole isthmus at the 16 m grid) is a coarser drape: ridges and hills read
 * as silhouettes, so 1.5 m of chord error is plenty, and edges stay between one far-grid cell and 96 m.
 */
const FAR_DRAPE = { maxEdge: 96, minEdge: 16, tolerance: 1.5 } as const;

const RISE_RADIUS = 1.5;
const RISE_RING: readonly (readonly [number, number])[] = [[1, 0], [-1, 0], [0, 1], [0, -1]];

/** Water surfaces sit this far above their level so they never share a depth value with the ground they overlap. */
const WATER_LIFT = 0.05;

/**
 * A river as a triangle strip along its course (left/right per vertex, `width` wide), at its water surface height + `lift`.
 * Quads are (left_i, right_i, left_i+1, right_i+1), CCW seen from above (same as world/ribbon.ts).
 */
function riverSurface(r: RiverCourse, lift = WATER_LIFT): HeightSoup {
  const positions: number[] = [];
  const indices: number[] = [];
  const n = r.points.length;
  for (let i = 0; i < n; i++) {
    const a = r.points[Math.max(0, i - 1)] as { x: number; y: number };
    const b = r.points[Math.min(n - 1, i + 1)] as { x: number; y: number };
    const l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const nx = -(b.y - a.y) / l;
    const ny = (b.x - a.x) / l;
    const p = r.points[i] as { x: number; y: number };
    const hw = (r.width[i] as number) / 2;
    const h = (r.surface[i] as number) + lift;
    positions.push(p.x + nx * hw, p.y + ny * hw, h, p.x - nx * hw, p.y - ny * hw, h);
  }
  for (let i = 0; i + 1 < n; i++) {
    const l0 = 2 * i;
    indices.push(l0, l0 + 1, l0 + 2, l0 + 1, l0 + 3, l0 + 2);
  }
  return { positions, indices };
}

const BARRIER_SURFACE: Record<string, number> = {
  runway: PALETTE.runway,
  rail: PALETTE.rail,
  waterway: PALETTE.waterway,
};

export const worldView: GamePlugin = {
  name: 'world-view',
  dependsOn: ['world-data'],
  setup(ctx) {
    const data = ctx.services.get(WorldDataKey);
    // One shared texture/material set for every sector (engine/surfaces.ts); `?textures=off` keeps the flat look. Sector
    // teardown never disposes it (userData.shared): it goes away with this plugin.
    configureSurfaces({ enabled: parseTexturesFlag(typeof window === 'undefined' ? '' : window.location.search), storey: data.spec.scale.storey });
    ctx.own(() => disposeSurfaces());
    // Layer 1 (land cover) is world data, not sector content: provided once, it survives sector reloads.
    ctx.services.provide(LandCoverKey, data.cover);
    const host = createSectorHost();
    ctx.services.provide(SectorHostKey, host);
    ctx.own(() => host.unload()); // game.stop(): free the sector with the plugin

    // The labels system is registered once; it no-ops while the sector is unloaded and reads the current labels.
    let worldLabels: { update(): void } | undefined;
    ctx.addSystem({ name: 'world-labels', phase: 'render', run: () => worldLabels?.update() });

    let pending: WorldLabel[] = [];
    host.add({
      name: 'world-view:scene',
      build: (own) => ownSceneAdditions(ctx.view.scene, own, () => { pending = build(ctx); }),
    });
    host.add({
      name: 'world-view:labels',
      build: (own) => {
        const labels = own(createWorldLabels(ctx.ui, ctx.view.camera, pending));
        worldLabels = labels;
        own(() => { if (worldLabels === labels) worldLabels = undefined; });
      },
    });
    // The M0 map layer is rebuilt lazily by minimap / world-map after a reload.
    host.add({ name: 'world-view:m0-layer', build: (own) => { own(() => releaseSharedLayer(data)); } });
  },
};

function build(ctx: GameContext): WorldLabel[] {
  return buildScene(ctx, ctx.services.get(WorldDataKey));
}

/** The land mesh over `rects` (clipped to the spec land polygon), draped coarsely: only a backdrop under the ground layers. */
function landSoupOf(land: WorldData['spec']['land'], rects: readonly Rect[], heightAt: (x: number, y: number) => number): TriSoup {
  return drapeSoup(triangulatePolygons(rects.flatMap((r) => clipLandToRect(land, r))), heightAt, DRAPE.land);
}

/** Land meshes the owners of the ground around sector `id` draw: Act 1 (its whole baked rect) and the sectors loaded before it (their rect minus their owners'). */
function ownerLandSamplers(ctx: GameContext, id: string): LandSampler[] {
  if (!ctx.services.has(WorldDataKey)) return [];
  const act1 = ctx.services.get(WorldDataKey);
  const sectors = ctx.services.has(SectorWorldsKey) ? ctx.services.get(SectorWorldsKey) : [];
  const at = sectors.findIndex((w) => w.id === id);
  const earlier = at < 0 ? sectors : sectors.slice(0, at);
  const cuts = sectorCutsFor(act1, earlier);
  const owners = [{ data: act1, rects: [gridRect(act1.terrain.grid)] }, ...earlier.map((w, i) => ({ data: w.data, rects: subtractRects(gridRect(w.data.terrain.grid), (cuts[i] as SectorCut).ground) }))];
  return owners.map((o) => {
    const h = (x: number, y: number): number => o.data.terrain.heightAt(x, y);
    return landSampler(landSoupOf(o.data.spec.land, o.rects, h), h, h);
  });
}

const midpoint = (a: { x: number; y: number }, b: { x: number; y: number }): { x: number; y: number } => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

/**
 * The scene content of one WorldData. Act 1 (no `sector`): the whole isthmus backdrop (land, far ground, water, locks),
 * its detailed ground, buildings and landmarks. A sector (`sector` = the Act 1 cut): only its own detailed ground, streets,
 * blocks and buildings, clipped to what lies outside Act 1; the isthmus-wide meshes belong to Act 1 and are not repeated.
 */
export function buildScene(ctx: GameContext, data: WorldData, sector?: { id: string; cut: SectorCut }): WorldLabel[] {
  const { spec, slice, streets, city, terrain, water, cover } = data;
  const scene = ctx.view.scene;
  const t0 = performance.now();
  // A sector's buildings stay out of the rects of Act 1 and the sectors before it (where they own the content).
  const buildings = sector
    ? [...data.buildings, ...data.landmarkBuildings].filter((b) => !insideAny(sector.cut.content, b.center))
    : [...data.buildings, ...data.landmarkBuildings];

  if (!sector) scene.add(landMesh(spec.land, spec.bounds));

  const heightAt = (x: number, y: number): number => terrain.heightAt(x, y);
  const layers: GroundLayer[] = [];

  // Far ground: the whole isthmus outside the detailed rect below, on the far height grid, coloured by land cover.
  const bk = terrain.grid;
  const bakedRect = { minX: bk.x0, minY: bk.y0, maxX: bk.x0 + (bk.cols - 1) * bk.cell, maxY: bk.y0 + (bk.rows - 1) * bk.cell };
  const { width: W, height: H } = spec.bounds;
  // Sectors loaded next to Act 1 draw their own ground over their baked rect: the cover strips leave that rect out.
  const sectorHoles = sector || !ctx.services.has(SectorWorldsKey) ? [] : ctx.services.get(SectorWorldsKey).map((w) => gridRect(w.data.terrain.grid));
  const strips = [
    { minX: 0, minY: 0, maxX: bakedRect.minX, maxY: H }, // west
    { minX: bakedRect.maxX, minY: 0, maxX: W, maxY: H }, // east
    { minX: bakedRect.minX, minY: 0, maxX: bakedRect.maxX, maxY: bakedRect.minY }, // south
    { minX: bakedRect.minX, minY: bakedRect.maxY, maxX: bakedRect.maxX, maxY: H }, // north
  ]
    .filter((r) => r.maxX > r.minX && r.maxY > r.minY)
    .flatMap((r) => subtractRects(r, sectorHoles));
  const farPolys = sector ? [] : strips.flatMap((r) => clipLandToRect(spec.land, r));
  const farSoup = drapeSoup(triangulatePolygons(farPolys), heightAt, FAR_DRAPE);
  const coverColor = (x: number, y: number): number => {
    const base = PALETTE.cover[coverAt(cover, x, y)] ?? PALETTE.land;
    // Denser jungle reads darker: shade by forest density (0.85 .. 1.15) so the canopy is not one flat tone.
    const k = 0.85 + 0.3 * (1 - densityAt(cover, x, y));
    const ch = (shift: number): number => Math.min(255, Math.round(((base >> shift) & 255) * k));
    return (ch(16) << 16) | (ch(8) << 8) | ch(0);
  };
  const far = farGroundMesh(farSoup, { heightAt, normalAt: (x, y) => terrain.normalAt(x, y) }, coverColor);
  if (!sector) addGround(scene, far); // a sector's far ground is empty: the cover strips belong to Act 1

  // Layer 3 water, whole isthmus: rivers follow their bed, Gatún Lake / canal reaches / lock chambers are flat at their levels,
  // lock aprons are grey slabs at the wall top, the chamber walls are grey blockout boxes. Rivers inside the detailed rect are
  // also drawn as a ground layer below (the city ground covers this mesh there), so streets stay on top where they cross.
  const waterSoup: HeightSoup = { positions: [], indices: [] };
  const addHeights = (s: HeightSoup): void => {
    const base = waterSoup.positions.length / 3;
    for (const v of s.positions) waterSoup.positions.push(v);
    for (const i of s.indices) waterSoup.indices.push(base + i);
  };
  if (!sector) {
    for (const w of water.water) addHeights(liftSoup(triangulatePolygons([{ outer: w.ring, holes: w.holes }]), w.level + WATER_LIFT));
    for (const r of water.rivers) addHeights(riverSurface(r));
    scene.add(surfaceMesh(waterSoup, PALETTE.water, 'water', 'water'));
    const aprons: HeightSoup = { positions: [], indices: [] };
    for (const lock of water.locks) {
      const a = liftSoup(triangulatePolygons(lock.chambers.map((c) => ({ outer: c.apron, holes: [] }))), lock.apronTop + WATER_LIFT);
      const base = aprons.positions.length / 3;
      for (const v of a.positions) aprons.positions.push(v);
      for (const i of a.indices) aprons.indices.push(base + i);
    }
    scene.add(surfaceMesh(aprons, PALETTE.lockApron, 'apron', 'lock-aprons'));
    for (const lock of water.locks) scene.add(lockWallsMesh(lock.chambers, lock.apronTop, `lock-walls:${lock.id}`));
  }

  // The land over the baked terrain (active rect + skirt), coloured by land cover like the far ground; city ground paints over it.
  const g = terrain.grid;
  const baked = { minX: g.x0, minY: g.y0, maxX: g.x0 + (g.cols - 1) * g.cell, maxY: g.y0 + (g.rows - 1) * g.cell };
  // A sector's land base leaves out the baked rects of Act 1 and the sectors before it (they draw it there): no two ground layers over the same cells.
  const landRects = sector ? subtractRects(baked, sector.cut.ground) : [baked];
  const landSoup = landSoupOf(spec.land, landRects, heightAt);
  layers.push({ name: 'land', soup: landSoup, y: 0, color: PALETTE.land, colorAt: coverColor });

  // Rivers inside the baked rect: flat ribbons draped on the carved bed, under the street layers.
  const riverLayer: TriSoup = { positions: [], indices: [] };
  for (const r of water.rivers) {
    const rs = riverSurface(r, 0);
    for (let q = 0; q + 3 < rs.positions.length / 3; q += 2) {
      const inside = [q, q + 1, q + 2, q + 3].every((v) => {
        const x = rs.positions[v * 3] as number;
        const y = rs.positions[v * 3 + 1] as number;
        return x >= baked.minX && x <= baked.maxX && y >= baked.minY && y <= baked.maxY;
      });
      if (!inside) continue;
      const base = riverLayer.positions.length / 2;
      for (const v of [q, q + 1, q + 2, q + 3]) riverLayer.positions.push(rs.positions[v * 3] as number, rs.positions[v * 3 + 1] as number);
      riverLayer.indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
    }
  }
  layers.push({ name: 'water', soup: riverLayer, y: LAYER_Y.water, color: PALETTE.water });

  // Blocks: neutral ground; parks, court blocks and medians green.
  const groundColor = { park: PALETTE.park, median: PALETTE.median, court: PALETTE.park, commercial: PALETTE.blockGround, residential: PALETTE.blockGround };
  for (const color of new Set(Object.values(groundColor))) {
    const blocks = streets.blocks.filter((b) => isCityBlock(spec, b) && groundColor[city.landUse[b.id]?.use ?? 'residential'] === color);
    layers.push({ name: 'block', soup: triangulatePolygons(blocks.map((b) => ({ outer: b.ring, holes: b.holes }))), y: LAYER_Y.block, color });
  }
  // Court blocks: a court rectangle on the green (whole buildable part painted when none fits).
  const courtParts = city.landUse.filter((l) => l.use === 'court').flatMap((l) => city.buildable[l.block]?.parts ?? []);
  const courtFill: TriSoup = { positions: [], indices: [] };
  const lines: TriSoup = { positions: [], indices: [] };
  for (const part of courtParts) {
    const r = courtRect(part);
    if (r) {
      appendSoup(courtFill, triangulatePolygons([{ outer: r, holes: [] }]));
      appendSoup(lines, courtLines(r, COURT_LINE_M));
    } else {
      appendSoup(courtFill, triangulatePolygons([part]));
      appendSoup(lines, ringOutline(part.outer, COURT_LINE_M));
    }
  }
  layers.push({ name: 'court', soup: courtFill, y: LAYER_Y.court, color: PALETTE.court });
  layers.push({ name: 'courtLine', soup: lines, y: LAYER_Y.courtLine, color: PALETTE.courtLine });

  // Routes that are not in the street graph (runways, rails, canals).
  const routeLayers = new Set<GroundLayer>();
  for (const street of slice.streets) {
    if (AVENUE_KINDS.has(street.kind)) continue; // avenues are graph edges, drawn below
    const half = street.width / 2;
    const r = ribbon(street.centerline, half, half);
    const layer: GroundLayer = { name: 'route', soup: ribbonSoup(r.positions, r.indices), y: LAYER_Y.barrier, color: BARRIER_SURFACE[street.kind] ?? PALETTE.asphalt };
    routeLayers.add(layer);
    layers.push(layer);
  }

  // Streets by class.
  // A sector does not draw again the routes an owner draws across its whole rect (Act 1's highway reaches its rect edge well before
  // its town starts); the local streets that meet them stay.
  const drawnGraph = sector
    ? { ...streets.graph, edges: streets.graph.edges.filter((e) => e.routeId === undefined || !insideAny(sector.cut.routes, midpoint(streets.graph.nodes[e.a]!, streets.graph.nodes[e.b]!))) }
    : streets.graph;
  const surf = buildStreetSurfaces(drawnGraph);
  layers.push({ name: 'sidewalk', soup: surf.sidewalk, y: LAYER_Y.sidewalk, color: PALETTE.sidewalk });
  for (const cls of STREET_LAYERS) layers.push({ name: cls, soup: surf.carriageway[cls], y: LAYER_Y[cls], color: PALETTE.street[cls] });
  layers.push({ name: 'marking', soup: surf.centerSolid, y: LAYER_Y.marking, color: PALETTE.centerSolid });
  layers.push({ name: 'marking', soup: surf.centerDashed, y: LAYER_Y.marking, color: PALETTE.centerDashed });

  // A sector's street / block / court layers are clipped to what lies outside the rects of Act 1 and the sectors before it (exact triangle clip).
  const streetRects = sector ? subtractRects(baked, sector.cut.content) : undefined;
  // Routes are clipped against the owners' whole slice rects, everything else against what they actually draw.
  const routeRects = sector ? subtractRects(baked, sector.cut.routes) : undefined;
  // Every layer but the land and the river rests on the land mesh AS DRAWN (a coarse drape: up to a metre off the ideal terrain), so no
  // street, sidewalk or block can end up under the beige land; the ideal terrain only answers where no land triangle covers a point.
  // A sector's roads can lie where an owner (Act 1, an earlier sector) draws the land: those meshes answer there too.
  const ownLand = landSampler(landSoup, heightAt, heightAt);
  const landHeight = chainSamplers([ownLand, ...(sector ? ownerLandSamplers(ctx, sector.id) : [])], heightAt).heightAt;
  // A layer triangle that straddles a steep land crease (a bank, a carved bed) cannot follow it exactly: each vertex rests on the highest
  // land within RISE_RADIUS of it, so the chord of a short triangle stays above the land it spans.
  const landRise = (x: number, y: number): number => {
    let h = landHeight(x, y);
    for (const [dx, dy] of RISE_RING) h = Math.max(h, landHeight(x + dx * RISE_RADIUS, y + dy * RISE_RADIUS));
    return h;
  };
  const draped = layers.map((l, i) => {
    if (i === 0) return l;
    const rects = routeLayers.has(l) ? routeRects : streetRects;
    const soup = rects ? clipSoupToRects(l.soup, rects) : l.soup;
    if (l.name === 'water') return { ...l, soup: drapeSoup(soup, heightAt, DRAPE.layers) };
    return { ...l, soup: drapeSoup(soup, landRise, DRAPE.layers), heightFrom: landRise };
  });
  // What the player walks and drives on is that same drawn surface: the land, or a road layer's top (its vertex height + its lift).
  const lifted = draped
    .map((l, i) => ({ l, i }))
    .filter(({ l, i }) => i > 0 && l.name !== 'water' && l.heightFrom)
    .map(({ l }) => ({ y: l.y, s: landSampler(l.soup, l.heightFrom as (x: number, y: number) => number, landHeight) }));
  setDrawnGround(data, (x, y) => {
    let h = landHeight(x, y);
    for (const { y: lift, s } of lifted) {
      const t = s.tryHeightAt(x, y);
      if (t !== undefined && t + lift > h) h = t + lift;
    }
    return h;
  });
  const ground = groundMesh(draped, sector ? `ground:${sector.id}` : 'city-ground', {
    heightAt,
    normalAt: (x, y) => terrain.normalAt(x, y),
  });
  addGround(scene, ground);

  const tone = (b: CityBuilding): number =>
    city.landUse[b.block]?.use === 'commercial' ? PALETTE.buildingCommercial : PALETTE.buildingResidential;
  const baseOf = (b: CityBuilding): number => terrain.footprintBase(b);
  if (parseFeatureFlag(window.location.search, 'fogcull')) {
    // Skyscrapers stay one always-drawn mesh; the rest are 400 m chunks the fog-cull plugin hides while fully fogged.
    const { towers, chunks } = splitForFogCull(buildings, FOG_CULL.cell, FOG_CULL.towerMinHeight, (b) => specToScene(b.center));
    if (towers.length > 0) scene.add(buildingsMesh(towers, tone, baseOf));
    for (const chunk of chunks) {
      const mesh = buildingsMesh(chunk, tone, baseOf);
      scene.add(mesh);
      registerFogCull(scene, mesh);
    }
  } else scene.add(buildingsMesh(buildings, tone, baseOf)); // ?fogcull=off: the single mesh, for A/B timing
  // Street lamps (night only, hidden by day): along the streets this build draws, on the sidewalk, on land, outside the rects a sector does not own.
  const lamps = streetLamps(drawnGraph).filter((p) => pointInPolygon(p, spec.land) && !(sector && insideAny(sector.cut.content, p)));
  scene.add(lampsGroup(lamps.map((p) => specToScene(p, heightAt(p.x, p.y))), sector ? `street-lamps:${sector.id}` : 'street-lamps'));
  // Skyline glints (night only): a few unfogged lit windows on the 40 m+ towers, so a far tower still shows through the night fog.
  const glints = parseFeatureFlag(window.location.search, 'glints') ? planSkylineGlints(buildings, spec.scale.storey, (b) => terrain.footprintBase(b)) : [];
  scene.add(
    glintsGroup(
      glints.map((g) => ({ ...specToScene({ x: g.x, y: g.y }, g.elevation), yaw: Math.atan2(g.nx, -g.ny), brightness: g.brightness, cool: g.cool })),
      GLINT,
      sector ? `skyline-glints:${sector.id}` : 'skyline-glints',
    ),
  );
  const tris = (ground.geometry.index?.count ?? 0) / 3;
  console.log(`[world-view${sector ? `:${sector.id}` : ''}] ground triangles=${tris} buildings=${buildings.length} built in ${(performance.now() - t0).toFixed(0)} ms`);

  const labels: WorldLabel[] = [];
  if (sector) return labels; // no landmarks outside Act 1
  for (const lm of slice.landmarks) {
    const h = terrain.heightAt(lm.position.x, lm.position.y);
    const p = specToScene(lm.position, h);
    const n = terrain.normalAt(lm.position.x, lm.position.y);
    const marker = landmarkMarker(lm.kind, { x: n.x, y: n.z, z: -n.y });
    marker.position.set(p.x, p.y, p.z);
    marker.name = `landmark:${lm.id}`;
    scene.add(marker);
    labels.push({ text: lm.displayName ?? lm.id, position: { x: p.x, y: p.y + MARKER_HEIGHT + 0.5, z: p.z } });
  }

  return labels;
}

function appendSoup(into: TriSoup, s: TriSoup): void {
  const base = into.positions.length / 2;
  for (const v of s.positions) into.positions.push(v);
  for (const i of s.indices) into.indices.push(base + i);
}
