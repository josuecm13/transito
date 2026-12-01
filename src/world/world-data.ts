import type { WorldSpec } from './spec.ts';
import { loadSectionProfiles, parseWorldSpec, withSectionFill } from './spec.ts';
import { bundledSectionSources } from './streets/section/bundled.ts';
import type { WorldSlice } from './slice.ts';
import { sliceWorld } from './slice.ts';
import { act1Profiles, sectorSpec, sectorTarget } from './sector-build.ts';
import type { StreetNetwork } from './streets/generate.ts';
import { generateStreets } from './streets/generate.ts';
import type { City } from './streets/city.ts';
import { deriveCity } from './streets/city.ts';
import type { CityBuilding } from './streets/buildings.ts';
import type { StreetWalkGraph } from './walk-graph.ts';
import { buildWalkGraph } from './walk-graph.ts';
import { addTowers } from './streets/section/towers.ts';
import { keepMainWalkComponent } from './walk-prune.ts';
import type { LandCover } from './cover.ts';
import { generateIsthmus, type Isthmus } from './proc/isthmus.ts';
import { terminalBuilding } from './proc/airport.ts';
import { gameSpecFromIsthmus } from './proc/game-spec.ts';
import { ProcTerrain, coverFromIsthmus, waterFromIsthmus, type GameWater } from './proc/game-world.ts';

/**
 * Everything the plugins render, collide with and walk on. Built once, never regenerated.
 * `buildings` is `city.buildings` (CityBuilding is a superset of the blockout Building).
 */
export type WorldData = {
  /** The game spec: the authored spec with the active area, district grid, routes and Act 1 landmarks of the procedural map. */
  spec: WorldSpec;
  slice: WorldSlice;
  streets: StreetNetwork;
  city: City;
  buildings: CityBuilding[];
  /** Buildings that are not street-pipeline parcels: the airport terminal. Rendered and collided like `buildings`. */
  landmarkBuildings: CityBuilding[];
  walkGraph: StreetWalkGraph;
  /** Walk-graph fragments dropped so the walk graph is one component (src/world/walk-prune.ts): 0 / 0 for Act 1. */
  walkPruned: { fragments: number; nodes: number };
  /** Ground height model shared by physics, rendering and every system that stands on the ground (procedural height). */
  terrain: ProcTerrain;
  /** Lake surfaces and rivers of the procedural map (canal water and locks not carried over yet). */
  water: GameWater;
  /** Land cover of the procedural map, in the game's classes. */
  cover: LandCover;
  /** The generated isthmus everything above comes from. */
  isthmus: Isthmus;
};

/**
 * The world the game runs on (#12 2.5): the procedural isthmus (`generateIsthmus`, or `isthmus` when
 * already generated, e.g. baked), with the street / city pipeline run on the Act 1 strip only.
 */
export function buildWorldData(rawYaml: string, isthmus?: Isthmus, build: { sector?: string } = {}): WorldData {
  const authored = parseWorldSpec(rawYaml);
  const iso = isthmus ?? generateIsthmus(authored);
  const { spec: gameSpec } = gameSpecFromIsthmus(authored, iso);
  // Districts with a section profile (world.yaml `section_profiles:`) are built by the section generator.
  const sources = bundledSectionSources();
  const all = loadSectionProfiles(gameSpec, (path) => {
    const text = sources[path];
    if (text === undefined) throw new Error(`section profile ${path} is not bundled`);
    return text;
  });
  // Act 1 (default): the active area and the profiles bound in street_styles. A sector (`build.sector` = a district
  // id): the district's own rect and profile, built by the very same pipeline below.
  const target = build.sector === undefined ? undefined : sectorTarget(gameSpec, all, build.sector);
  const slice = sliceWorld(gameSpec, target?.rect);
  const profiles = target ? { [target.profile.id]: target.profile } : act1Profiles(gameSpec, all);
  // A profiled district's building fill lives in its profile (one source); the spec carries it from here on.
  const spec = withSectionFill(target ? sectorSpec(gameSpec, target.profile) : gameSpec, profiles);
  const streets = generateStreets(spec, slice, { profiles });
  // Profiles with a `towers` block get their tall row on top of the fill (section/towers.ts); Act 1's profile has none.
  const city = addTowers(spec, slice, streets, deriveCity(spec, slice, streets), profiles).city;
  const walk = keepMainWalkComponent(buildWalkGraph(streets.graph, slice.isPlayableLand, spec.population.pedestrians.walkOn));
  const walkGraph = walk.graph;
  const g = spec.relief.grid;
  const terrain = new ProcTerrain(iso.height, slice.rect, { cell: g.cell, margin: g.margin, farCell: g.far.cell, bounds: spec.bounds });
  const water = waterFromIsthmus(iso, (x, y) => terrain.heightAt(x, y));
  const cover = coverFromIsthmus(iso);
  // The terminal (the generated airport's building) is not a street-pipeline parcel: carried apart, when the build covers it.
  const terminal = terminalBuilding(iso.airport, spec.procedural.airport.apron.storeys, spec.scale.storey);
  const r = slice.rect;
  const covered = terminal.center.x >= r.minX && terminal.center.x <= r.maxX && terminal.center.y >= r.minY && terminal.center.y <= r.maxY;
  const landmarkBuildings: CityBuilding[] = covered ? [{ ...terminal, parcel: -1, block: -1 }] : [];
  return { spec, slice, streets, city, buildings: city.buildings, landmarkBuildings, walkGraph, walkPruned: { fragments: walk.fragments, nodes: walk.nodes }, terrain, water, cover, isthmus: iso };
}
