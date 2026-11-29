/**
 * The procedural isthmus pipeline. Each stage reads only earlier stages:
 *
 *   coast (authored) → relief (uplift + erosion + hummocks) → reservoir (flood behind the dam)
 *   → rivers (drainage area) + canal (cheapest excavation) → airport (flattest site)
 *   → main roads (slope cost) → towns (suitability + growth along roads) → land cover
 *
 * Authored inputs (`procedural:` in specs/map/world.yaml) are coarse intent only: uplift zones, dam /
 * lock / airport hints, town seeds and target areas, route stops. Every shape on the map is computed.
 * Pure and deterministic.
 */
import { AIRPORT_TERMINAL_STOP, type ProceduralSpec, type WorldSpec } from '../spec.ts';
import type { Vec2 } from '../vec.ts';
import { gradeAirport, levelAirport, siteAirport, type AirportResult } from './airport.ts';
import { classifyCover } from './cover.ts';
import { growDistricts, type DistrictsResult } from './districts.ts';
import { cellAt, distanceFrom, makeShape, mask, type FieldGrid, type MaskGrid } from './grid.ts';
import { slopeField } from './hydrology.ts';
import { floodReservoir, type LakeResult } from './lake.ts';
import { generateRelief, type ReliefResult } from './relief.ts';
import { COVER_MANGROVE, type Dot, type RenderInput, type Stroke } from './render.ts';
import { joinAtExempt, nearRoads, routeRoads, type RoadsResult } from './roads.ts';
import { growTowns, suitability, type GrowthResult, type TownSpec } from './settlements.ts';
import { routeTransit, type TransitResult } from './transit.ts';
import { placeAct1, type Act1Placement } from './act1.ts';
import { placeLandmarks, type PlacedLandmark } from './landmarks.ts';
import { routeTrails, type TrailResult } from './trails.ts';
import { act1Rect } from './game-spec.ts';
import { extractRivers, routeCanal, type CanalResult, type RiverSegment } from './water.ts';

export interface Isthmus {
  readonly relief: ReliefResult;
  /** Final height after canal carving and airport levelling. */
  readonly height: FieldGrid;
  readonly lake: LakeResult;
  readonly rivers: readonly RiverSegment[];
  readonly canal: CanalResult;
  readonly airport: AirportResult;
  readonly roads: RoadsResult;
  readonly towns: GrowthResult;
  /** Coarse district influence field, computed after transit (procedural.districts). */
  readonly districts: DistrictsResult;
  readonly cover: Uint8Array;
  readonly transit: TransitResult;
  /** Act 1 placement derived from the transit track (procedural.act1). */
  readonly act1: Act1Placement;
  /** Landmarks placed by rule (procedural.landmarks), in spec order. */
  readonly landmarks: readonly PlacedLandmark[];
  /** Hiking trails (procedural.trails), routed after everything else; empty when none are specified. */
  readonly trails: readonly TrailResult[];
  readonly report: readonly string[];
}

function strokeMask(shapeOf: MaskGrid, lines: readonly { points: readonly Vec2[]; width: number }[]): MaskGrid {
  const out = mask(shapeOf);
  for (const l of lines) {
    const r = Math.max(shapeOf.cell * 0.5, l.width / 2);
    for (let k = 1; k < l.points.length; k++) {
      const a = l.points[k - 1]!;
      const b = l.points[k]!;
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      const steps = Math.max(1, Math.ceil(len / (shapeOf.cell * 0.5)));
      for (let s = 0; s <= steps; s++) {
        const x = a.x + ((b.x - a.x) * s) / steps;
        const y = a.y + ((b.y - a.y) * s) / steps;
        const rc = Math.ceil(r / shapeOf.cell);
        const c = cellAt(shapeOf, x, y);
        const cx = c % shapeOf.w;
        const cy = (c - cx) / shapeOf.w;
        for (let dy = -rc; dy <= rc; dy++)
          for (let dx = -rc; dx <= rc; dx++) {
            const gx = cx + dx;
            const gy = cy + dy;
            if (gx < 0 || gy < 0 || gx >= shapeOf.w || gy >= shapeOf.h) continue;
            if (Math.hypot(((gx + 0.5) * shapeOf.cell) - x, ((gy + 0.5) * shapeOf.cell) - y) <= r) out.data[gy * shapeOf.w + gx] = 1;
          }
      }
    }
  }
  return out;
}

function insideRing(q: Vec2, ring: readonly Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!;
    const b = ring[j]!;
    if ((a.y > q.y) !== (b.y > q.y) && q.x < ((b.x - a.x) * (q.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** Drops the parts of river segments that run inside `ring` (culverted under an airfield). */
function clipOutside(rivers: readonly RiverSegment[], ring: readonly Vec2[]): RiverSegment[] {
  const out: RiverSegment[] = [];
  for (const r of rivers) {
    let cur: Vec2[] = [];
    for (const q of r.points) {
      if (insideRing(q, ring)) {
        if (cur.length > 1) out.push({ ...r, points: cur });
        cur = [];
      } else cur.push(q);
    }
    if (cur.length > 1) out.push({ ...r, points: cur });
  }
  return out;
}

/**
 * `opts.config` replaces `spec.procedural` (Map Studio edits, #13): the same shape the parser returns,
 * so the default config reproduces the default map exactly.
 */
export function generateIsthmus(spec: WorldSpec, opts: { cell?: number; config?: ProceduralSpec } = {}): Isthmus {
  const P = opts.config ?? spec.procedural;
  const cell = opts.cell ?? P.cell;
  const shape = makeShape(spec.bounds.width, spec.bounds.height, cell);
  const report: string[] = [];
  const relief = generateRelief(shape, { land: spec.land, islands: spec.islands.map((i) => i.points) }, P.relief);
  let landN = 0;
  let maxH = 0;
  for (let i = 0; i < relief.land.data.length; i++) {
    if (relief.land.data[i]) {
      landN++;
      maxH = Math.max(maxH, relief.height.data[i]!);
    }
  }
  report.push(`land ${((landN * cell * cell) / 1e6).toFixed(2)} km², max height ${maxH.toFixed(0)} m`);

  const lake = floodReservoir(relief.height, relief.land, relief.distToSea, relief.routing, relief.area, P.lake);
  report.push(`lake ${lake.areaKm2.toFixed(2)} km² at ${lake.level.toFixed(1)} m; dam (${lake.dam.x.toFixed(0)}, ${lake.dam.y.toFixed(0)}), catchment ${lake.catchmentKm2.toFixed(2)} km²`);

  const allRivers = extractRivers(shape, relief.land, lake.lake, relief.routing, relief.area, P.rivers);
  const canal = routeCanal(relief.height, lake.lake, lake.level, lake.dam, P.canal);
  report.push(`rivers ${allRivers.length} segments; canal ${canal.centreline.length} pts`);

  // Final height: copy, carve the canal, level the airfield.
  const height: FieldGrid = { ...relief.height, data: Float64Array.from(relief.height.data) };
  const water = mask(shape);
  for (let i = 0; i < water.data.length; i++) water.data[i] = lake.lake.data[i] || canal.channel.data[i] ? 1 : 0;
  // Only large rivers rule out an airfield; small streams inside it are culverted (dropped below).
  const riverWide = strokeMask(relief.land, allRivers.filter((r) => r.areaKm2 >= 1.2).map((r) => ({ points: r.points, width: r.width + 60 })));
  const airport = siteAirport(height, relief.land, water, riverWide, P.airport);
  const rivers = clipOutside(allRivers, airport.field);
  const riverMask = strokeMask(relief.land, rivers.map((r) => ({ points: r.points, width: r.width })));
  if (P.airport.gradeSlopeMax > 0) gradeAirport(height, airport, P.airport.gradeSlopeMax, P.airport.gradeReachMax);
  else levelAirport(height, airport, 150);
  for (let i = 0; i < height.data.length; i++) if (canal.channel.data[i] && !lake.lake.data[i]) height.data[i] = Math.min(height.data[i]!, lake.level - P.canal.depth);
  report.push(`airport at (${airport.centre.x.toFixed(0)}, ${airport.centre.y.toFixed(0)}), heading ${((Math.atan2(airport.dir.x, airport.dir.y) * 180) / Math.PI).toFixed(0)}°, spread ${airport.spread.toFixed(1)} m`);

  const wet = mask(shape);
  for (let i = 0; i < wet.data.length; i++) wet.data[i] = canal.channel.data[i] || riverMask.data[i] ? 1 : 0;
  for (let i = 0; i < wet.data.length; i++) if (canal.channel.data[i]) wet.data[i] = 2;
  // Roads and tracks may not cross the reservoir or the airfield.
  const blocked = mask(shape);
  for (let gy = 0; gy < shape.h; gy++)
    for (let gx = 0; gx < shape.w; gx++) {
      const i = gy * shape.w + gx;
      const x = (gx + 0.5) * cell;
      const y = (gy + 0.5) * cell;
      blocked.data[i] = lake.lake.data[i] || insideRing({ x, y }, airport.field) ? 1 : 0;
    }
  const terminal = airport.terminal;
  /** Resolves a stop id of `stops` (the parser checked it exists) or the reserved airport terminal. */
  const stopOf = (stops: Readonly<Record<string, Vec2>>) => (id: string): Vec2 => (id === AIRPORT_TERMINAL_STOP ? terminal : stops[id]!);
  const roadStop = stopOf(P.roads.stops);
  const { grade, bridge, seaBridge, canalBridge, reuse } = P.roads;
  const roadSpec = { grade, bridge, seaBridge, canalBridge, reuse, routes: P.roads.routes.map((rt) => ({ id: rt.id, kind: rt.kind, stops: rt.stops.map(roadStop) })) };
  // The planning network is what towns, districts and transit grew along; the built network is the same
  // routes kept off the shore (`coast_setback`). They are one and the same without a setback, and they
  // meet at the Act 1 gate, so everything derived from the plan (Act 1 included) stays as it was.
  const planRoads = routeRoads(height, relief.land, blocked, wet, roadSpec);
  const roads = P.roads.coastSetback
    ? joinAtExempt(height, blocked, planRoads, routeRoads(height, relief.land, blocked, wet, { ...roadSpec, coastSetback: { ...P.roads.coastSetback, distToSea: relief.distToSea } }), P.roads.coastSetback.exempt)
    : planRoads;
  report.push(`roads: ${roads.paths.map((r) => `${r.id} ${r.cells.length}`).join(', ')}`);

  const slope = slopeField(height);
  const unbuildable = mask(shape);
  for (let i = 0; i < unbuildable.data.length; i++) unbuildable.data[i] = water.data[i] ? 1 : 0;
  // The airfield is not for houses.
  for (let gy = 0; gy < shape.h; gy++)
    for (let gx = 0; gx < shape.w; gx++) {
      const x = (gx + 0.5) * cell - airport.centre.x;
      const y = (gy + 0.5) * cell - airport.centre.y;
      if (insideRing({ x: x + airport.centre.x, y: y + airport.centre.y }, airport.field)) unbuildable.data[gy * shape.w + gx] = 1;
    }
  // Nor is its surroundings: towns stay `airport_buffer` m away (#13: a detached airfield).
  if (P.towns.airportBuffer > 0) {
    const fieldMask = mask(shape);
    for (let gy = 0; gy < shape.h; gy++)
      for (let gx = 0; gx < shape.w; gx++) if (insideRing({ x: (gx + 0.5) * cell, y: (gy + 0.5) * cell }, airport.field)) fieldMask.data[gy * shape.w + gx] = 1;
    const d = distanceFrom(fieldMask);
    for (let i = 0; i < d.data.length; i++) if (d.data[i]! <= P.towns.airportBuffer) unbuildable.data[i] = 1;
  }
  const suit = suitability(height, slope, relief.land, unbuildable, riverMask, relief.distToSea, P.suitability);
  const highways = mask(shape);
  for (const r of planRoads.paths) if (r.kind !== 'rail') for (const c of r.cells) highways.data[c] = 1;
  const allRoads = nearRoads(highways, 90);
  // A town with `seedAlong` (El Corredor) is seeded along its route, from the `from` stop towards the
  // route's end (the airport), and grows only near that stretch.
  const seedAlong = (route: string, from: Vec2, reach?: number): { seeds: Vec2[]; near: MaskGrid; allowed?: MaskGrid } => {
    const path = planRoads.paths.find((r) => r.id === route)!;
    // Nearest path cell to the stop (stops are snapped to dry land, so match by distance).
    let startK = 0;
    let bestD = Number.POSITIVE_INFINITY;
    path.cells.forEach((c, k) => {
      const d = Math.hypot(((c % shape.w) + 0.5) * cell - from.x, (Math.floor(c / shape.w) + 0.5) * cell - from.y);
      if (d < bestD) {
        bestD = d;
        startK = k;
      }
    });
    // Seeds and the road discount start past the middle of the stretch, so the ribbon grows out
    // towards the route's end instead of filling the plain around the stop.
    const nearFrom = Math.floor(startK + (path.cells.length - 1 - startK) * 0.45);
    const seeds = [0.55, 0.75, 0.92].map((f) => {
      const c = path.cells[Math.floor(startK + (path.cells.length - 1 - startK) * f)]!;
      return { x: ((c % shape.w) + 0.5) * cell, y: (Math.floor(c / shape.w) + 0.5) * cell };
    });
    const stretch = mask(shape);
    for (const c of path.cells.slice(nearFrom)) stretch.data[c] = 1;
    if (reach === undefined) return { seeds, near: nearRoads(stretch, 90) };
    // `reach`: the ribbon builds only this close to its stretch (seeds too: they sit on the road).
    const d = distanceFrom(stretch);
    const allowed = mask(shape);
    for (let i = 0; i < d.data.length; i++) allowed.data[i] = d.data[i]! <= reach ? 1 : 0;
    return { seeds, near: nearRoads(stretch, 90), allowed };
  };
  const townSpecs: TownSpec[] = [];
  const townNear: MaskGrid[] = [];
  for (const t of P.towns.items) {
    const along = t.seedAlong ? seedAlong(t.seedAlong.route, roadStop(t.seedAlong.from), t.seedAlong.reach) : undefined;
    townSpecs.push({
      id: t.id,
      seeds: along ? along.seeds : t.seeds,
      targetKm2: t.targetKm2,
      ...(t.roadAffinity !== undefined ? { roadAffinity: t.roadAffinity } : {}),
      ...(t.patches ? { patches: t.patches } : {}),
      ...(along?.allowed ? { allowed: along.allowed } : {}),
    });
    townNear.push(along ? along.near : allRoads);
  }
  const { items: _items, airportBuffer: _buffer, ...growth } = P.towns;
  const towns = growTowns(suit, townNear, { ...growth, towns: townSpecs }, riverMask);
  report.push(`towns: ${townSpecs.map((t, k) => `${t.id} ${towns.areasKm2[k]!.toFixed(2)}/${t.targetKm2}`).join(', ')} km²`);

  const cover = classifyCover(height, slope, relief.land, relief.distToSea, relief.area, towns.density, [airport.field], P.cover);

  const transitStop = stopOf(P.transit.stops);
  const { offUrban, offRoad, grade: transitGrade, bridge: transitBridge, interchangeRadius } = P.transit;
  const transit = routeTransit(height, relief.land, blocked, wet, towns.density, highways, {
    offUrban,
    offRoad,
    grade: transitGrade,
    bridge: transitBridge,
    interchangeRadius,
    lines: P.transit.lines.map((l) => ({ ...l, branches: l.branches.map((b) => b.map(transitStop)) })),
  });
  report.push(`transit: ${transit.lines.map((l) => l.id).join(', ')}; ${transit.stations.length} stations, ${transit.stations.filter((s) => s.interchange).length} interchanges`);
  const A = P.act1;
  const track = transit.lines.find((l) => l.id === A.line)?.tracks[A.branch];
  if (!track || track.length < 2) throw new Error(`act1: no routed track for ${A.line} branch ${A.branch}`);
  // Districts refine density after the envelope and the routing: nothing above is recomputed.
  const metroLines = new Set(transit.lines.filter((l) => l.mode === 'metro').map((l) => l.id));
  const districtBlocked = mask(shape);
  for (let i = 0; i < districtBlocked.data.length; i++) districtBlocked.data[i] = riverMask.data[i] || cover[i] === COVER_MANGROVE ? 1 : 0;
  const airfieldMask = mask(shape);
  for (let gy = 0; gy < shape.h; gy++)
    for (let gx = 0; gx < shape.w; gx++) if (insideRing({ x: (gx + 0.5) * cell, y: (gy + 0.5) * cell }, airport.field)) airfieldMask.data[gy * shape.w + gx] = 1;
  const districts = growDistricts(shape, P.districts, {
    suitability: suit,
    blocked: districtBlocked,
    roads: highways,
    distToSea: relief.distToSea,
    stations: transit.stations.filter((s) => s.lines.some((l) => metroLines.has(l))).map((s) => s.at),
    routeCells: new Map(planRoads.paths.map((r) => [r.id, r.cells] as const)),
    airfield: airfieldMask,
  });
  if (P.districts.items.length) report.push(`districts: ${districts.ids.map((id, k) => `${id} ${districts.areasKm2[k]!.toFixed(2)} km²`).join(', ')}; dense ${districts.denseKm2.toFixed(2)} km²`);
  const act1 = placeAct1(track, towns.owner, towns.density, relief.land, lake.lake, { ...A, town: A.townIndex });
  report.push(
    `act1: ${A.line} → ${A.branchTo} at ${A.anchorAt}: anchor (${act1.anchor.x.toFixed(0)}, ${act1.anchor.y.toFixed(0)})${act1.anchorDry ? '' : ' NOT DRY'}, ` +
      `barrio ${A.barrioRadius} m ${(act1.townShare * 100).toFixed(0)}% ${A.town}, strip ${(act1.strip.lengthM / 1000).toFixed(2)} km × ${2 * A.stripHalfWidth} m`,
  );
  const sidewalkMax = Math.max(0, ...Object.values(spec.streetProfiles).map((sp) => sp.sidewalk));
  const clearOf = roads.paths
    .filter((r) => r.kind !== 'rail')
    .map((r) => ({ points: r.points, clear: (spec.streetProfiles[r.kind]?.width ?? 0) / 2 + sidewalkMax }));
  const landmarks = placeLandmarks(P.landmarks, act1, airport, towns.owner, height, A.townIndex, clearOf, {
    routes: roads.paths,
    canal: canal.centreline,
  });
  report.push(`landmarks: ${landmarks.map((l) => `${l.id} (${l.at.x.toFixed(0)}, ${l.at.y.toFixed(0)})`).join(', ')}`);
  // Trails come last and read only earlier stages: nothing above depends on them.
  const trails = P.trails.length
    ? routeTrails({ height, land: relief.land, lake: lake.lake, wet, built: towns.owner, airport, rect: act1Rect({ act1 }, P.game.rectMargin, spec.bounds) }, P.trails)
    : [];
  if (trails.length) report.push(`trails: ${trails.map((t) => `${t.id} ${t.found ? `${t.length.toFixed(0)} m` : 'NO ROUTE'}`).join(', ')}`);
  return { relief, height, lake, rivers, canal, airport, roads, towns, districts, cover, transit, act1, landmarks, trails, report };
}

const RIVER_BLUE: [number, number, number] = [52, 112, 166];
const CANAL_BLUE: [number, number, number] = [46, 108, 156];
const ROAD_TAN: [number, number, number] = [214, 192, 140];
const ROAD_CASE: [number, number, number] = [120, 104, 76];
const RAIL: [number, number, number] = [70, 62, 56];

export function isthmusRenderInput(iso: Isthmus): RenderInput {
  const strokes: Stroke[] = [];
  for (const r of iso.rivers) strokes.push({ points: r.points, width: r.width, color: RIVER_BLUE });
  // Split the canal centreline into runs over land (dug channel), over the lake (navigation channel)
  // and over the sea (not drawn).
  const runs: { kind: 'land' | 'lake' | 'sea'; pts: Vec2[] }[] = [];
  for (const q of iso.canal.centreline) {
    const i = cellAt(iso.height, q.x, q.y);
    const kind = !iso.relief.land.data[i] ? 'sea' : iso.lake.lake.data[i] ? 'lake' : 'land';
    const last = runs[runs.length - 1];
    if (last && last.kind === kind) last.pts.push(q);
    else runs.push({ kind, pts: last ? [last.pts[last.pts.length - 1]!, q] : [q] });
  }
  for (const r of runs) {
    if (r.kind === 'land') strokes.push({ points: r.pts, width: 90, color: CANAL_BLUE });
    else if (r.kind === 'lake') strokes.push({ points: r.pts, width: 55, color: [70, 138, 176] });
  }
  for (const r of iso.roads.paths) {
    if (r.kind === 'rail') strokes.push({ points: r.points, width: 6, color: RAIL, casing: 4, casingColor: [150, 140, 120] });
    else strokes.push({ points: r.points, width: r.kind === 'highway' ? 16 : 10, color: ROAD_TAN, casing: 4, casingColor: ROAD_CASE });
  }
  for (const l of iso.transit.lines) {
    for (const t of l.tracks) {
      if (l.mode === 'rail') {
        strokes.push({ points: t, width: 11, color: l.color, casing: 3, casingColor: [250, 250, 250] });
        strokes.push({ points: t, width: 3, color: [250, 250, 250], dash: [14, 10] });
      } else strokes.push({ points: t, width: 13, color: l.color, casing: 3, casingColor: [250, 250, 250] });
    }
  }
  const tw = iso.airport.taxiway;
  strokes.push({ points: [tw.a, tw.b], width: tw.width, color: [150, 150, 146] });
  for (const rw of iso.airport.runways) {
    strokes.push({ points: [rw.a, rw.b], width: rw.width, color: [84, 84, 88], casing: 5, casingColor: [214, 214, 208] });
    strokes.push({ points: [rw.a, rw.b], width: 2.5, color: [235, 235, 230], dash: [30, 25] });
  }
  // Airfield: mown grass with the apron and terminal on the city side (runways are strokes).
  const fills: { ring: readonly Vec2[]; color: readonly [number, number, number] }[] = [
    { ring: iso.airport.field, color: [132, 156, 98] },
    { ring: iso.airport.apronRing, color: [176, 176, 172] },
    { ring: iso.airport.buildingRing, color: [222, 224, 226] },
  ];
  fills.push(...iso.canal.locks.flatMap((l) => {
    const n = { x: -l.dir.y, y: l.dir.x };
    const len = 320 * l.steps;
    const ring = (off: number) => [
      { x: l.at.x - l.dir.x * len * 0.5 + n.x * (off - 22), y: l.at.y - l.dir.y * len * 0.5 + n.y * (off - 22) },
      { x: l.at.x + l.dir.x * len * 0.5 + n.x * (off - 22), y: l.at.y + l.dir.y * len * 0.5 + n.y * (off - 22) },
      { x: l.at.x + l.dir.x * len * 0.5 + n.x * (off + 22), y: l.at.y + l.dir.y * len * 0.5 + n.y * (off + 22) },
      { x: l.at.x - l.dir.x * len * 0.5 + n.x * (off + 22), y: l.at.y - l.dir.y * len * 0.5 + n.y * (off + 22) },
    ];
    return [
      { ring: ring(0), color: [196, 196, 192] as [number, number, number] },
      { ring: ring(-30), color: [180, 180, 176] as [number, number, number] },
    ];
  }));
  const lineColor = new Map(iso.transit.lines.map((l) => [l.id, l.color] as const));
  const dots: Dot[] = iso.transit.stations.map((st) =>
    st.interchange
      ? { at: st.at, radius: 30, fill: [250, 250, 250], ring: [30, 30, 30], ringWidth: 7, core: { radius: 13, color: [30, 30, 30] } }
      : { at: st.at, radius: st.terminal ? 26 : 19, fill: [250, 250, 250], ring: lineColor.get(st.lines[0]!) ?? [0, 0, 0], ringWidth: st.terminal ? 9 : 7 },
  );
  // Act 1 overlay (orange): the barrio ring, the strip's edges, and the landmarks placed by rule.
  const ACT1: [number, number, number] = [236, 112, 24];
  const { centre, radius } = iso.act1.barrio;
  const circle = Array.from({ length: 73 }, (_, k) => ({ x: centre.x + radius * Math.cos((k * Math.PI) / 36), y: centre.y + radius * Math.sin((k * Math.PI) / 36) }));
  strokes.push({ points: circle, width: 9, color: ACT1, dash: [40, 22] });
  const line = iso.act1.strip.centreline;
  for (const side of [1, -1]) {
    const edge = line.map((q, k) => {
      const a = line[Math.max(0, k - 12)]!; // windowed normal: the routed track zigzags cell to cell
      const b = line[Math.min(line.length - 1, k + 12)]!;
      const l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      return { x: q.x - (side * (b.y - a.y) * iso.act1.strip.halfWidth) / l, y: q.y + (side * (b.x - a.x) * iso.act1.strip.halfWidth) / l };
    });
    strokes.push({ points: edge.filter((_, k) => k % 6 === 0 || k === edge.length - 1), width: 6, color: ACT1, dash: [26, 26] });
  }
  // Hiking trails: a cream dashed line with a dark casing, readable over the jungle hillshade and unlike the solid tan roads.
  for (const tr of iso.trails) {
    if (tr.points.length < 2) continue;
    strokes.push({ points: tr.points, width: 26, color: [40, 28, 12], dash: [40, 24] });
    strokes.push({ points: tr.points, width: 16, color: [248, 232, 176], dash: [40, 24] });
  }
  for (const lm of iso.landmarks) dots.push({ at: lm.at, radius: 24, fill: ACT1, ring: [40, 24, 10], ringWidth: 6 });
  return {
    dots,
    height: iso.height,
    land: iso.relief.land,
    shore: iso.relief.shore,
    lake: iso.lake.lake,
    lakeLevel: iso.lake.level,
    cover: iso.cover,
    urban: iso.towns.density,
    strokes,
    fills,
  };
}
