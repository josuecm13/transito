import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Mesh, MeshStandardMaterial, Scene, SpotLight } from 'three/webgpu';
import { LIGHTING, TIMES_OF_DAY, stepTransition, TRANSITION_SECONDS, type Transition } from '../src/sim/time-of-day.ts';
import {
  GLOW_OPACITY, HEADLAMP_DAY, HEADLIGHT_INTENSITY, WINDOW_EMISSIVE, glowOpacity, headlampEmissive, headlightIntensity, lampHeadScale,
  nightFactor, nightVisible, windowEmissiveIntensity,
} from '../src/sim/night.ts';
import {
  ATLAS_HEIGHT, ATLAS_WIDTH, SEED_COUNT, atlasBytes, atlasBytesBudget, bandBytes, paneCell, paneLayout, paneUv,
} from '../src/sim/window-glow.ts';
import { LAMP_DEFAULTS, lampsAlong, streetLamps, type LampGraph } from '../src/sim/street-lamps.ts';
import { SURFACE_COLORS, surfaceBytes } from '../src/world/surface-bytes.ts';
import { buildingsMesh } from '../src/engine/meshes.ts';
import { readFileSync } from 'node:fs';
import { configureSurfaces, createSurfaces, disposeSurfaces, surfaces } from '../src/engine/surfaces.ts';
import { applyNight, disposeNightResources, lampsGroup, tagNight } from '../src/engine/night-lights.ts';
import { currentNight } from '../src/engine/night-level.ts';
import { disposeObject } from '../src/engine/dispose-object.ts';

// 1. the night factor --------------------------------------------------------------------------
test('night factor: 0 for every day time, 1 at night, interpolates through a transition, clamps junk', () => {
  for (const t of TIMES_OF_DAY) assert.equal(nightFactor(LIGHTING[t]), t === 'night' ? 1 : 0, t);
  assert.equal(nightFactor({ night: -3 }), 0);
  assert.equal(nightFactor({ night: 7 }), 1);
  assert.equal(nightFactor({ night: Number.NaN }), 0);
  const tr: Transition = { from: LIGHTING.midday, to: LIGHTING.night, progress: 0 };
  const seen: number[] = [];
  for (let i = 0; i < 30; i++) seen.push(nightFactor(stepTransition(tr, TRANSITION_SECONDS / 30)));
  for (let i = 1; i < seen.length; i++) assert.ok((seen[i] as number) >= (seen[i - 1] as number), 'monotonic');
  assert.ok(seen.some((n) => n > 0.1 && n < 0.9), 'passes through intermediate values');
  assert.equal(seen[seen.length - 1], 1);
  // and back
  const back: Transition = { from: LIGHTING.night, to: LIGHTING['golden-hour'], progress: 0 };
  assert.ok(nightFactor(stepTransition(back, TRANSITION_SECONDS / 2)) < 1);
});

test('every night feature is exactly off at factor 0 and on at 1', () => {
  assert.equal(windowEmissiveIntensity(0), 0);
  assert.equal(lampHeadScale(0), 0);
  assert.equal(glowOpacity(0), 0);
  assert.equal(headlightIntensity(0), 0);
  assert.equal(nightVisible(0), false);
  assert.equal(headlampEmissive(0), HEADLAMP_DAY);
  assert.equal(windowEmissiveIntensity(1), WINDOW_EMISSIVE);
  assert.equal(glowOpacity(1), GLOW_OPACITY);
  assert.equal(headlightIntensity(1), HEADLIGHT_INTENSITY);
  assert.equal(nightVisible(0.01), true);
  assert.ok(windowEmissiveIntensity(0.5) > 0 && windowEmissiveIntensity(0.5) < windowEmissiveIntensity(1));
});

// 2. the lit-pane rule -------------------------------------------------------------------------
test('panes: lit rule is deterministic, ~25% dense, mixes tones, varies between neighbouring areas', () => {
  let lit = 0;
  let cool = 0;
  const N = 400;
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const a = paneCell(x, y, 5);
      assert.deepEqual(a, paneCell(x, y, 5));
      if (a.lit) { lit++; if (a.cool) cool++; }
    }
  }
  const density = lit / (N * N);
  assert.ok(Math.abs(density - 0.25) < 0.01, `density ${density} (the source's 0.25)`);
  assert.ok(Math.abs(cool / lit - 0.3) < 0.02, `cool share ${cool / lit}`);
  // The rule depends on the seed.
  let differ = 0;
  for (let i = 0; i < 1000; i++) if (paneCell(i, 3, 5).lit !== paneCell(i, 3, 6).lit) differ++;
  assert.ok(differ > 100, `seeds differ in ${differ}/1000 cells`);
  // Neighbouring 4 x 4 zones (the size of a small building facade) have visibly different density.
  const zoneDensity = (zx: number, zy: number): number => {
    let n = 0;
    for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) if (paneCell(zx * 4 + x, zy * 4 + y).lit) n++;
    return n / 16;
  };
  const zones = Array.from({ length: 200 }, (_, i) => zoneDensity(i, 0));
  const mean = zones.reduce((a, b) => a + b, 0) / zones.length;
  const sd = Math.sqrt(zones.reduce((a, b) => a + (b - mean) ** 2, 0) / zones.length);
  assert.ok(sd > 0.08, `zone density spread ${sd}`);
  let neighbours = 0;
  for (let i = 0; i < 199; i++) if (zoneDensity(i, 0) !== zoneDensity(i + 1, 0)) neighbours++;
  assert.ok(neighbours > 100, `${neighbours}/199 neighbouring zones differ`);
});

// 3. the pane atlas ----------------------------------------------------------------------------
const FACADE_STOREY = 3;

test('pane layout: deterministic, spreads over all 8 seeds, neighbours differ, no Math.random', () => {
  assert.equal(SEED_COUNT, 8);
  const counts = new Array<number>(8).fill(0);
  const N = 200;
  for (let i = 0; i < N; i++) {
    for (let j = 0; j < N; j++) {
      const l = paneLayout(i * 23.7, j * 31.3, 10);
      assert.deepEqual(l, paneLayout(i * 23.7, j * 31.3, 10));
      counts[l.seed]!++;
    }
  }
  for (const [k, c] of counts.entries()) {
    const share = c / (N * N);
    assert.ok(share > 0.5 / 8 && share < 1.5 / 8, `seed ${k} used ${share}`);
  }
  // Neighbouring buildings (25 m apart) mostly use another seed or another offset.
  let same = 0;
  for (let i = 0; i < 2000; i++) {
    const a = paneLayout(i * 25, 400, 10);
    const b = paneLayout(i * 25 + 25, 400, 10);
    if (a.seed === b.seed && a.colOffset === b.colOffset && a.rowOffset === b.rowOffset) same++;
  }
  assert.ok(same < 20, `${same}/2000 neighbours identical`);
  const src = readFileSync(new URL('../src/sim/window-glow.ts', import.meta.url), 'utf8');
  assert.ok(!/Math\.random/.test(src));
});

test('pane bands: same seed identical bytes, different seeds differ, atlas size and byte budget', () => {
  assert.deepEqual(Array.from(bandBytes(2)), Array.from(bandBytes(2)));
  for (let k = 1; k < 8; k++) assert.notDeepEqual(Array.from(bandBytes(0)), Array.from(bandBytes(k)), `band ${k} equals band 0`);
  const atlas = atlasBytes();
  assert.equal(ATLAS_WIDTH, 32);
  assert.equal(ATLAS_HEIGHT, 2560);
  assert.equal(atlas.length, 32 * 2560 * 4);
  assert.deepEqual(Array.from(atlas.subarray(0, 32 * 320 * 4)), Array.from(bandBytes(0)), 'band 0 is the bottom of the atlas');
  assert.deepEqual(Array.from(atlas.subarray(5 * 32 * 320 * 4, 6 * 32 * 320 * 4)), Array.from(bandBytes(5)));
  const budget = atlasBytesBudget();
  assert.ok(budget < 512 * 1024, `${budget} bytes`);
  console.log(`pane atlas: 32x2560 RGBA, 8 bands of 80 storeys, ${budget} bytes with mipmaps (limit 524288)`);
  // Density ~0.25 over the whole atlas (a texel per pane is enough: count lit cells from the bytes), and both tones present.
  let lit = 0;
  let cool = 0;
  for (let k = 0; k < 8; k++) {
    const d = bandBytes(k);
    for (let cy = 0; cy < 80; cy++) for (let cx = 0; cx < 8; cx++) {
      const i = ((cy * 4 + 1) * 32 + cx * 4 + 1) * 4; // a texel inside the pane
      if ((d[i] as number) + (d[i + 1] as number) + (d[i + 2] as number) > 0) { lit++; if ((d[i + 2] as number) > (d[i] as number)) cool++; }
    }
  }
  const share = lit / (8 * 80 * 8);
  assert.ok(Math.abs(share - 0.25) < 0.03, `lit share ${share}`);
  assert.ok(cool / lit > 0.2 && cool / lit < 0.4, `cool share ${cool / lit}`);
});

test('a 68-storey tower does not repeat: no vertical period under 68 storeys, stacked 16-storey blocks differ', () => {
  const d = bandBytes(3);
  const rowBytes = (cy: number): string => Array.from(d.subarray(cy * 4 * 32 * 4, (cy * 4 + 4) * 32 * 4)).join(',');
  const rows = Array.from({ length: 80 }, (_, cy) => rowBytes(cy));
  for (let period = 1; period < 68; period++) {
    let equal = true;
    for (let cy = 0; cy + period < 80 && equal; cy++) if (rows[cy] !== rows[cy + period]) equal = false;
    assert.ok(!equal, `pattern repeats every ${period} storeys`);
  }
  for (let block = 0; block < 4; block++) {
    assert.notEqual(rows.slice(block * 16, block * 16 + 16).join('|'), rows.slice(block * 16 + 16, block * 16 + 32).join('|'), `blocks ${block} and ${block + 1} equal`);
  }
});

test('pane uv: stays strictly inside the building\'s band (no bleed), floors and bays stay whole cells, seeds separate', () => {
  for (const [storeys, x, y] of [[1, 0, 0], [4, 31.5, 77], [30, 900, 12.5], [68, 123.4, 567.8], [68, 5, 5], [77, 1, 2]] as const) {
    const l = paneLayout(x, y, storeys);
    const [lo, hi] = [l.seed / 8, (l.seed + 1) / 8];
    const bottom = paneUv(l, 0, 0, FACADE_STOREY);
    const top = paneUv(l, 0, storeys * FACADE_STOREY, FACADE_STOREY);
    assert.ok(bottom.v > lo + 0.5 / 640 && top.v < hi - 0.5 / 640, `${storeys} storeys: v ${bottom.v}..${top.v} outside (${lo}, ${hi})`);
    assert.ok(Number.isInteger(l.rowOffset) && Number.isInteger(l.colOffset));
    assert.ok(Math.abs((top.v - bottom.v) * 640 - storeys) < 1e-6, 'one storey is one atlas row (no stretch)');
    assert.ok(Math.abs(paneUv(l, 3.5, 0, FACADE_STOREY).u - bottom.u - 1 / 8) < 1e-12, 'one bay is one atlas column');
  }
  // 100 storeys do not fit a band: compressed into it, never wrapped into the next seed.
  const tall = paneLayout(9, 9, 100);
  const top = paneUv(tall, 0, 100 * FACADE_STOREY, FACADE_STOREY);
  assert.ok(top.v < (tall.seed + 1) / 8 && paneUv(tall, 0, 0, FACADE_STOREY).v > tall.seed / 8);
  // The same inputs under different seeds land in different bands.
  const a = { seed: 1, colOffset: 2, rowOffset: 3, squeeze: 1 };
  const b = { ...a, seed: 6 };
  assert.ok(Math.abs(paneUv(b, 10, 10, 3).v - paneUv(a, 10, 10, 3).v - 5 / 8) < 1e-12);
  // Every random-ish building, any height up to 204 m, stays inside.
  for (let i = 0; i < 3000; i++) {
    const storeys = 1 + (i % 68);
    const l = paneLayout(i * 13.1, i * 7.7, storeys);
    const v0 = paneUv(l, 0, 0, 3).v;
    const v1 = paneUv(l, 0, storeys * 3, 3).v;
    assert.ok(v0 > l.seed / 8 && v1 < (l.seed + 1) / 8, `building ${i}`);
  }
});

test('panes sit over the facade glass in every band', () => {
  const facade = surfaceBytes(SURFACE_COLORS, 1).facade;
  const lum = (x: number, y: number): number => ((facade[(y * 64 + x) * 4] as number) + (facade[(y * 64 + x) * 4 + 1] as number) + (facade[(y * 64 + x) * 4 + 2] as number)) / 3;
  let lit = 0;
  for (let k = 0; k < 8; k++) {
    const d = bandBytes(k);
    for (let y = 0; y < 320; y++) for (let x = 0; x < 32; x++) {
      const i = (y * 32 + x) * 4;
      if ((d[i] as number) + (d[i + 1] as number) + (d[i + 2] as number) === 0) continue;
      lit++;
      const fx = Math.floor((((x % 4) + 0.5) / 4) * 32);
      const fy = Math.floor((((y % 4) + 0.5) / 4) * 32);
      assert.ok(lum(fx, fy) < 0.6 * lum(0, 0), `pane texel ${x},${y} of band ${k} is not over glass`);
    }
  }
  assert.ok(lit > 1000);
});

test('facade material reads the atlas through the second uv set, intensity 0 by day; buildings carry uv1 inside their band', () => {
  const set = createSurfaces(3);
  const tex = set.materials.facade.emissiveMap!;
  assert.equal(tex, set.panes);
  assert.equal(tex.channel, 1);
  assert.equal(tex.repeat.x, 1);
  assert.equal(tex.repeat.y, 1);
  assert.equal(tex.image.width, 32);
  assert.equal(tex.image.height, 2560);
  assert.equal(set.materials.facade.emissiveIntensity, 0);
  assert.equal(tex.userData.shared, true);
  assert.equal(set.paneBytes, atlasBytesBudget());
  for (const m of Object.values(set.materials)) m.dispose();
  for (const t of Object.values(set.textures)) t.dispose();
  set.panes.dispose();

  configureSurfaces({ enabled: true, storey: 3 });
  const bs = [0, 1, 2, 3, 4, 5].map((i) => ({ center: { x: 50 + i * 37, y: 90 + i * 11 }, width: 20, depth: 12, height: 6 + i * 40, angle: i * 0.4, district: 'x' }));
  const mesh = buildingsMesh(bs) as Mesh;
  const uv1 = mesh.geometry.getAttribute('uv1');
  assert.ok(uv1, 'merged buildings have a uv1 attribute');
  const seen = new Set<number>();
  bs.forEach((b, i) => {
    const seed = paneLayout(b.center.x, b.center.y, b.height / 3).seed;
    seen.add(seed);
    for (let f = 0; f < 4; f++) for (let k = 0; k < 4; k++) {
      const v = uv1.getY(i * 16 + f * 4 + k); // walls come first: 4 faces x 4 vertices per building
      assert.ok(v > seed / 8 && v < (seed + 1) / 8, `building ${i} wall vertex v ${v} outside band ${seed}`);
    }
  });
  assert.ok(seen.size >= 2, 'the buildings use different seeds');
  disposeSurfaces();
});

// 4. street lamps ------------------------------------------------------------------------------
const dist = (a: { x: number; y: number }, b: { x: number; y: number }): number => Math.hypot(a.x - b.x, a.y - b.y);

test('lamps along an edge: spacing within tolerance, inset from the ends, on the sidewalk strip, alternating, deterministic', () => {
  const a = { x: 100, y: 50 };
  const b = { x: 100 + 300, y: 50 + 400 }; // 500 m, diagonal
  const street = { width: 10, sidewalk: 3 };
  const lamps = lampsAlong(a, b, street);
  assert.deepEqual(lamps, lampsAlong(a, b, street));
  const len = 500;
  const dir = { x: 0.6, y: 0.8 };
  const along = lamps.map((p) => (p.x - a.x) * dir.x + (p.y - a.y) * dir.y);
  const across = lamps.map((p) => -(p.x - a.x) * dir.y + (p.y - a.y) * dir.x);
  assert.ok(lamps.length >= 12 && lamps.length <= 14, `${lamps.length} lamps on 500 m`);
  assert.ok(Math.abs((along[0] as number) - LAMP_DEFAULTS.margin) < 1e-6);
  assert.ok(Math.abs((along[along.length - 1] as number) - (len - LAMP_DEFAULTS.margin)) < 1e-6);
  for (let i = 1; i < along.length; i++) {
    const gap = (along[i] as number) - (along[i - 1] as number);
    assert.ok(Math.abs(gap - LAMP_DEFAULTS.spacing) <= LAMP_DEFAULTS.spacing * 0.12, `gap ${gap}`);
  }
  for (const [i, c] of across.entries()) {
    assert.ok(Math.abs(Math.abs(c) - (5 + 1.5)) < 1e-6, `${Math.abs(c)} m from the centre line: mid sidewalk strip`);
    assert.ok(i === 0 || Math.sign(c) !== Math.sign(across[i - 1] as number), 'alternates sides');
  }
  assert.deepEqual(lampsAlong(a, { x: 110, y: 50 }, street), [], 'too short for the end margins: none');
  const one = lampsAlong(a, { x: 100 + 30, y: 50 }, street);
  assert.equal(one.length, 1);
  assert.ok(Math.abs(one[0]!.x - 115) < 1e-9, 'a single lamp sits mid-edge');
});

const graph: LampGraph = {
  nodes: [{ x: 0, y: 0 }, { x: 400, y: 0 }, { x: 0, y: 400 }, { x: 400, y: 400 }],
  edges: [
    { id: 0, a: 0, b: 1, cls: 'local', width: 8, sidewalk: 2 },
    { id: 1, a: 0, b: 2, cls: 'alley', width: 4, sidewalk: 0 },
    { id: 2, a: 2, b: 3, cls: 'avenue', width: 20, sidewalk: 4 },
    { id: 3, a: 1, b: 3, cls: 'frame', width: 0, sidewalk: 0, frame: 'x' },
    { id: 4, a: 1, b: 3, cls: 'collector', width: 12, sidewalk: 3, frame: 'x' },
  ],
};

test('street lamps: only drivable street edges, hard cap by deterministic decimation, deterministic order', () => {
  const lamps = streetLamps(graph);
  assert.deepEqual(lamps, streetLamps(graph));
  assert.deepEqual([...new Set(lamps.map((l) => l.edge))].sort(), [0, 2], 'no alleys, no frame edges');
  assert.ok(lamps.length > 20);
  const capped = streetLamps(graph, { cap: 7 });
  assert.ok(capped.length <= 7 && capped.length >= 3, `${capped.length}`);
  assert.deepEqual(capped, streetLamps(graph, { cap: 7 }));
  assert.ok(capped.every((c) => lamps.some((l) => l.x === c.x && l.y === c.y)), 'decimation keeps a subset');
  // Not a copy of the constants: a wider avenue pushes its lamps further from the centre line.
  const wide = streetLamps({ ...graph, edges: [{ ...(graph.edges[2] as never as LampGraph['edges'][number]), width: 40 }] });
  const narrow = streetLamps({ ...graph, edges: [graph.edges[2] as LampGraph['edges'][number]] });
  assert.ok(Math.abs(wide[0]!.y - 400) > Math.abs(narrow[0]!.y - 400) + 5);
  assert.ok(dist(lamps[0] as never, { x: 12, y: 5 }) < 1.01, 'first lamp: 12 m in, 5 m beside a width-8 + sidewalk-2 street');
});

// 5. the toggling and ownership ----------------------------------------------------------------
test('night off: lamps, glow and headlight invisible and unlit, facade emissive 0; night on: all on; ownership', () => {
  configureSurfaces({ enabled: true, storey: 3 });
  const facade = surfaces()!.materials.facade;
  const scene = new Scene();
  const lamps = lampsGroup([{ x: 0, y: 0, z: 0 }, { x: 40, y: 0, z: 0 }]);
  const beam = tagNight(new SpotLight(0xffffff, 0), 'headlight');
  const lampMat = new MeshStandardMaterial({ emissiveIntensity: HEADLAMP_DAY });
  const headlamp = tagNight(new Mesh(undefined, lampMat), 'headlamp');
  scene.add(lamps, beam, headlamp);
  const [heads, glow] = lamps.children as [Mesh, Mesh];
  const glowMat = glow.material as MeshStandardMaterial;

  applyNight(scene, 0);
  assert.equal(lamps.visible, false);
  assert.equal(beam.visible, false);
  assert.equal(beam.intensity, 0);
  assert.equal(facade.emissiveIntensity, 0);
  assert.equal(glowMat.opacity, 0);
  assert.equal(lampMat.emissiveIntensity, HEADLAMP_DAY);
  assert.equal(currentNight(), 0);

  applyNight(scene, 0.5);
  assert.equal(lamps.visible, true);
  assert.ok(facade.emissiveIntensity > 0 && facade.emissiveIntensity < WINDOW_EMISSIVE);

  applyNight(scene, 1);
  assert.equal(lamps.visible, true);
  assert.equal(beam.visible, true);
  assert.equal(beam.intensity, HEADLIGHT_INTENSITY);
  assert.equal(facade.emissiveIntensity, WINDOW_EMISSIVE);
  assert.equal(glowMat.opacity, GLOW_OPACITY);
  assert.ok(lampMat.emissiveIntensity > HEADLAMP_DAY);

  // A lamp group built while it is night starts visible; back to day hides it again.
  const late = lampsGroup([{ x: 5, y: 0, z: 5 }]);
  assert.equal(late.visible, true);
  scene.add(late);
  applyNight(scene, 0);
  assert.equal(late.visible, false);

  // Sector teardown frees lamp geometry but not the shared materials.
  let disposed: string[] = [];
  const watch = (m: { addEventListener(t: 'dispose', f: () => void): void }, name: string): void => m.addEventListener('dispose', () => disposed.push(name));
  watch(heads.material as never, 'head-material');
  watch(glowMat as never, 'glow-material');
  watch(heads.geometry as never, 'head-geometry');
  watch(glow.geometry as never, 'glow-geometry');
  disposeObject(scene, lamps as never);
  assert.deepEqual(disposed.sort(), ['glow-geometry', 'head-geometry'], 'geometry freed, shared materials kept');
  assert.equal(lamps.parent, null);

  // Game stop releases them.
  disposed = [];
  watch(facade as never, 'facade');
  watch(surfaces()!.panes as never, 'panes');
  disposeNightResources();
  disposeSurfaces();
  assert.ok(disposed.includes('head-material') && disposed.includes('glow-material'), `night materials released: ${disposed}`);
  assert.ok(disposed.includes('facade') && disposed.includes('panes'), `surface set released: ${disposed}`);
  assert.equal(currentNight(), 0);
});
