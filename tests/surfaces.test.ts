import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BoxGeometry, BufferGeometry, Float32BufferAttribute, Mesh, MeshStandardMaterial, Object3D, PlaneGeometry, RepeatWrapping, NearestFilter, NearestMipmapNearestFilter, SRGBColorSpace } from 'three/webgpu';
import {
  CELL_WIDTH, GROUND_TILE_METRES, REALISTIC_COLORS, REALISTIC_TINTS, SURFACE_COLORS, SURFACE_NAMES, TEXTURE_SIZE,
  parseHex, surfaceBytes, surfaceBytesBudget,
} from '../src/world/surface-bytes.ts';
import { groundCoords, metricUvs, wallCoords } from '../src/world/metric-uv.ts';
import { applyMetricUvs, configureSurfaces, createSurfaceTextures, disposeSurfaces, surfaces, textureBytes } from '../src/engine/surfaces.ts';
import { disposeObject } from '../src/engine/dispose-object.ts';
import { buildingsMesh, farGroundMesh, groundMesh, surfaceMesh } from '../src/engine/meshes.ts';
import { parseTexturesFlag } from '../src/sim/launch-flags.ts';
import type { Building } from '../src/world/blockout.ts';

const BUDGET_BYTES = 262_144; // 6 textures of 64x64 RGBA with mipmaps is 131_070; the budget leaves headroom, not a free-for-all
const STOREY = 3;
const REPEATS = { facade: { u: 2 * CELL_WIDTH, v: 2 * STOREY }, tile: GROUND_TILE_METRES.roof };

// 1. textures -----------------------------------------------------------------------------------
test('textures: same seed -> identical bytes, different seed -> different bytes, for every texture', () => {
  const a = surfaceBytes(SURFACE_COLORS, 7);
  const b = surfaceBytes(SURFACE_COLORS, 7);
  const c = surfaceBytes(SURFACE_COLORS, 8);
  for (const k of SURFACE_NAMES) {
    assert.deepEqual(Array.from(a[k]), Array.from(b[k]), `${k} not deterministic`);
    assert.equal(a[k].length, TEXTURE_SIZE * TEXTURE_SIZE * 4);
  }
  assert.notDeepEqual(Array.from(a.roof), Array.from(c.roof));
});

test('textures: DataTextures repeat, are mipmapped sRGB, and fit the byte budget', () => {
  const set = createSurfaceTextures(1);
  for (const [k, tex] of Object.entries(set)) {
    assert.equal(tex.wrapS, RepeatWrapping, k);
    assert.equal(tex.wrapT, RepeatWrapping, k);
    assert.equal(tex.magFilter, NearestFilter, k);
    assert.equal(tex.minFilter, NearestMipmapNearestFilter, k);
    assert.equal(tex.generateMipmaps, true, k);
    assert.equal(tex.colorSpace, SRGBColorSpace, k);
    assert.equal(tex.userData.shared, true, k);
    assert.equal(tex.image.width, 64);
  }
  const bytes = textureBytes(set);
  assert.equal(bytes, surfaceBytesBudget(6));
  assert.ok(bytes > 0 && bytes <= BUDGET_BYTES, `${bytes} bytes`);
  console.log(`texture set: ${Object.keys(set).length} textures, ${bytes} bytes with mipmaps`);
});

const lum = (d: Uint8Array, x: number, y: number): number => {
  const i = (y * TEXTURE_SIZE + x) * 4;
  return d[i]! + d[i + 1]! + d[i + 2]!;
};

test('textures tile: the facade repeats every 2 cells x 2 floors (pixel period 32, only the +-5% noise differs)', () => {
  const d = surfaceBytes(SURFACE_COLORS, 3).facade;
  let worst = 0;
  for (let y = 0; y < 32; y++) {
    for (let x = 0; x < 32; x++) {
      const a = lum(d, x, y);
      worst = Math.max(worst, ...[lum(d, x + 32, y), lum(d, x, y + 32), lum(d, x + 32, y + 32)].map((b) => Math.abs(a - b) / Math.max(a, b, 1)));
    }
  }
  assert.ok(worst < 0.12, `worst relative difference between repeats ${worst}`);
  // and it is not flat: windows are much darker than the wall
  assert.ok(lum(d, 16, 16) < lum(d, 2, 2) * 0.6);
});

test('textures tile: water and forest are continuous across the wrap seam (no step bigger than inside the tile)', () => {
  const bytes = surfaceBytes(SURFACE_COLORS, 3);
  const rowDiff = (d: Uint8Array, y0: number, y1: number): number => {
    let s = 0;
    for (let x = 0; x < TEXTURE_SIZE; x++) s += Math.abs(lum(d, x, y0) - lum(d, x, y1));
    return s / TEXTURE_SIZE;
  };
  const colDiff = (d: Uint8Array, x0: number, x1: number): number => {
    let s = 0;
    for (let y = 0; y < TEXTURE_SIZE; y++) s += Math.abs(lum(d, x0, y) - lum(d, x1, y));
    return s / TEXTURE_SIZE;
  };
  for (const k of ['water', 'forest'] as const) {
    const d = bytes[k];
    if (k === 'water') {
      // water is smooth, so it can be held tight: across 3 seeds the wrapped step stays within 1.25x an inner step (a broken period gives >= 1.34x)
      for (const seed of [1, 3, 9]) {
        const w = surfaceBytes(SURFACE_COLORS, seed).water;
        let inner = 0;
        for (let i = 0; i < TEXTURE_SIZE - 1; i++) inner += rowDiff(w, i, i + 1);
        inner /= TEXTURE_SIZE - 1;
        assert.ok(rowDiff(w, TEXTURE_SIZE - 1, 0) <= inner * 1.25, `water seed ${seed}: seam ${rowDiff(w, TEXTURE_SIZE - 1, 0)} vs inner ${inner}`);
      }
    }
    let rowAvg = 0;
    let colAvg = 0;
    for (let i = 0; i < TEXTURE_SIZE - 1; i++) { rowAvg += rowDiff(d, i, i + 1); colAvg += colDiff(d, i, i + 1); }
    rowAvg /= TEXTURE_SIZE - 1;
    colAvg /= TEXTURE_SIZE - 1;
    assert.ok(rowDiff(d, TEXTURE_SIZE - 1, 0) <= rowAvg * 2 + 4, `${k}: vertical seam ${rowDiff(d, TEXTURE_SIZE - 1, 0)} vs inside ${rowAvg}`);
    assert.ok(colDiff(d, TEXTURE_SIZE - 1, 0) <= colAvg * 2 + 4, `${k}: horizontal seam ${colDiff(d, TEXTURE_SIZE - 1, 0)} vs inside ${colAvg}`);
  }
});

test('tint colours parse (the source theme values and the game bases); a bad colour throws', () => {
  for (const hex of [...Object.values(REALISTIC_COLORS), ...Object.values(REALISTIC_TINTS), ...Object.values(SURFACE_COLORS)]) {
    const rgb = parseHex(hex);
    assert.ok(rgb.every((c) => Number.isInteger(c) && c >= 0 && c <= 255), hex);
  }
  assert.deepEqual(parseHex('#c9c0b8'), [0xc9, 0xc0, 0xb8]);
  assert.deepEqual(parseHex('#fff'), [255, 255, 255]);
  assert.throws(() => parseHex('#zzzzzz'), /bad colour/);
  assert.throws(() => parseHex(''), /bad colour/);
});

// 2. UVs ------------------------------------------------------------------------------------------
test('wallCoords / groundCoords: the source rules (tangent (-nz, nx), roofs cut at |ny| > 0.5)', () => {
  assert.deepEqual(wallCoords(5, 2, 9, 0, 0, 1), { u: -5, v: 2 }); // wall facing +z: tangent (-1, 0)
  assert.deepEqual(wallCoords(5, 2, 9, 1, 0, 0), { u: 9, v: 2 }); // wall facing +x: tangent (0, 1)
  assert.equal(wallCoords(1, 1, 1, 0, 1, 0), null);
  assert.equal(wallCoords(1, 1, 1, 0, 0, 0), null);
  assert.deepEqual(groundCoords(16, 32, 8), { u: 2, v: 4 });
});

test('metricUvs on a known box: walls u along the wall and v = height in metres, roof by world x,z', () => {
  const geo = new BoxGeometry(7, 6, 7); // centred: x,z in [-3.5, 3.5], y in [-3, 3]
  geo.translate(10, 3, 20); // x [6.5, 13.5], z [16.5, 23.5], y [0, 6]
  const pos = geo.getAttribute('position');
  const uv = metricUvs(pos.array, geo.getAttribute('normal').array, REPEATS);
  const nor = geo.getAttribute('normal');
  const seenWalls = new Set<string>();
  let roofs = 0;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i); const y = pos.getY(i); const z = pos.getZ(i);
    const u = uv[i * 2]!; const v = uv[i * 2 + 1]!;
    if (Math.abs(nor.getY(i)) > 0.5) {
      assert.ok(Math.abs(u - x / GROUND_TILE_METRES.roof) < 1e-6 && Math.abs(v - z / GROUND_TILE_METRES.roof) < 1e-6, 'roof/floor by world x,z');
      roofs++;
    } else {
      // v is the height: y in [0, 6] metres over a 6 m (2 storey) repeat -> [0, 1]
      assert.ok(Math.abs(v - y / (2 * STOREY)) < 1e-6, `wall v ${v} for y ${y}`);
      const expected = wallCoords(x, y, z, nor.getX(i), 0, nor.getZ(i))!.u / REPEATS.facade.u;
      assert.ok(Math.abs(u - expected) < 1e-6);
      seenWalls.add(`${nor.getX(i)},${nor.getZ(i)}`);
    }
  }
  assert.equal(roofs, 8); // top + bottom
  assert.equal(seenWalls.size, 4);
  // one wall is 7 m wide = exactly one repeat of 2 cells (7 m) in u: its two edges differ by 1
  const nzIdx = [...Array(pos.count).keys()].filter((i) => nor.getZ(i) === 1);
  const us = nzIdx.map((i) => uv[i * 2]!);
  assert.ok(Math.abs(Math.max(...us) - Math.min(...us) - 1) < 1e-6, 'a 7 m wall spans 1 facade repeat');
});

test('metricUvs on a flat quad: ground uv are world x,z over the tile size, whatever the quad does to y', () => {
  const geo = new PlaneGeometry(16, 16);
  geo.rotateX(-Math.PI / 2);
  geo.translate(100, 0.5, -40);
  applyMetricUvs(geo, { facade: REPEATS.facade, tile: GROUND_TILE_METRES.asphalt });
  const pos = geo.getAttribute('position');
  const uv = geo.getAttribute('uv');
  assert.equal(uv.count, pos.count);
  for (let i = 0; i < pos.count; i++) {
    assert.ok(Math.abs(uv.getX(i) - pos.getX(i) / 8) < 1e-5);
    assert.ok(Math.abs(uv.getY(i) - pos.getZ(i) / 8) < 1e-5);
  }
  // 16 m of quad over an 8 m tile = exactly 2 repeats
  assert.ok(Math.abs(Math.abs(uv.getX(1) - uv.getX(0)) - 2) < 1e-5);
});

test('applyMetricUvs: geometry without normals, without uv, or without position does not crash', () => {
  const bare = new BufferGeometry();
  bare.setAttribute('position', new Float32BufferAttribute([0, 0, 0, 8, 0, 0, 0, 0, 8], 3));
  assert.doesNotThrow(() => applyMetricUvs(bare, REPEATS));
  assert.deepEqual(Array.from(bare.getAttribute('uv').array), [0, 0, 8 / 16, 0, 0, 8 / 16]);
  assert.doesNotThrow(() => applyMetricUvs(new BufferGeometry(), REPEATS));
  assert.doesNotThrow(() => applyMetricUvs(new BoxGeometry(1, 1, 1), REPEATS, true));
  assert.doesNotThrow(() => metricUvs([], undefined, REPEATS));
});

test('applyMetricUvs groundOnly: a steep draped triangle is still ground, not read as a wall', () => {
  const geo = new BufferGeometry();
  geo.setAttribute('position', new Float32BufferAttribute([0, 0, 0, 16, 9, 0, 0, 0, 16], 3));
  geo.setAttribute('normal', new Float32BufferAttribute([1, 0, 0, 1, 0, 0, 1, 0, 0], 3)); // a "wall" normal
  applyMetricUvs(geo, REPEATS, true);
  assert.equal(geo.getAttribute('uv').getX(1), 1); // x / 16, not a wall u
  applyMetricUvs(geo, REPEATS, false);
  assert.notEqual(geo.getAttribute('uv').getX(2), 1); // read as a wall: u = z-based
});

// 3. shared materials and teardown ------------------------------------------------------------------
const bld = (x: number): Building => ({ center: { x, y: 0 }, width: 7, depth: 10, height: 9, angle: 0.3, district: 'd' });
const soup = { positions: [0, 0, 10, 0, 0, 10], indices: [0, 1, 2] };

function sectorScene(x: number): Object3D {
  const g = new Object3D();
  g.add(groundMesh([{ soup, y: 0, color: 0x808080 }], `g${x}`));
  g.add(farGroundMesh(soup, { heightAt: () => 0, normalAt: () => ({ x: 0, y: 0, z: 1 }) }, () => 0x336633));
  g.add(surfaceMesh({ positions: [0, 0, 0, 10, 0, 0, 0, 10, 0], indices: [0, 1, 2] }, 0x2a6a9a, 'water', 'w'));
  g.add(buildingsMesh([bld(x), bld(x + 20)]));
  return g;
}

test('meshes share one material set and one texture set across sectors; buildings carry metric uv', () => {
  configureSurfaces({ enabled: true, storey: STOREY });
  try {
    const a = sectorScene(0);
    const b = sectorScene(100);
    const mats = (o: Object3D) => { const out: unknown[] = []; o.traverse((c) => { const m = (c as Mesh).material; if (m) out.push(...(Array.isArray(m) ? m : [m])); }); return out; };
    const ma = mats(a);
    const mb = mats(b);
    assert.equal(ma.length, 5); // ground, far, water, facade, roof
    assert.deepEqual(ma, mb, 'same material objects in two sectors');
    assert.equal(new Set([...ma, ...mb]).size, 5);
    const maps = new Set([...ma, ...mb].map((m) => (m as MeshStandardMaterial).map));
    assert.equal(maps.size, 5);
    for (const m of ma as MeshStandardMaterial[]) { assert.ok(m.map); assert.equal(m.vertexColors, true); }
    // buildings: 2 buildings x (4 walls + roof) x 4 vertices, two groups, uv inside every attribute
    const city = a.children.find((c) => c.name === 'buildings') as Mesh;
    assert.equal(city.geometry.getAttribute('position').count, 2 * 5 * 4);
    assert.equal(city.geometry.getAttribute('uv').count, 2 * 5 * 4);
    assert.equal(city.geometry.getAttribute('color').count, 2 * 5 * 4);
    assert.deepEqual(city.geometry.groups.map((g) => [g.start, g.count, g.materialIndex]), [[0, 48, 0], [48, 12, 1]]);
    const pos = city.geometry.getAttribute('position');
    for (let i = 0; i < pos.count; i++) assert.ok(pos.getY(i) >= 0 && pos.getY(i) <= 9 + 1e-6);
    // wall v spans exactly height / (2 storeys) = 1.5 repeats, from 0 at the base
    const vs: number[] = [];
    for (let i = 0; i < 16; i++) vs.push(city.geometry.getAttribute('uv').getY(i));
    assert.ok(Math.abs(Math.min(...vs)) < 1e-6 && Math.abs(Math.max(...vs) - 1.5) < 1e-6, `${Math.min(...vs)}..${Math.max(...vs)}`);
  } finally {
    disposeSurfaces();
  }
});

test('teardown of one sector does not dispose the shared textures or materials; the owner does', () => {
  configureSurfaces({ enabled: true, storey: STOREY });
  try {
    const look = surfaces()!;
    const events: string[] = [];
    for (const [k, t] of Object.entries(look.textures)) t.addEventListener('dispose', () => events.push(`tex:${k}`));
    for (const [k, m] of Object.entries(look.materials)) m.addEventListener('dispose', () => events.push(`mat:${k}`));
    const scene = new Object3D();
    const a = sectorScene(0);
    const b = sectorScene(100);
    scene.add(a, b);
    let geoDisposed = 0;
    a.traverse((o) => (o as Mesh).geometry?.addEventListener('dispose', () => geoDisposed++));
    disposeObject(scene, a);
    assert.ok(geoDisposed >= 4, 'the sector geometries are disposed');
    assert.equal(events.length, 0, 'shared textures/materials survive a sector teardown');
    assert.equal(surfaces(), look, 'still the same set for the next sector');
    disposeObject(scene, b);
    assert.equal(events.length, 0);
    disposeSurfaces();
    assert.equal(events.filter((e) => e.startsWith('tex:')).length, 6);
    assert.equal(events.filter((e) => e.startsWith('mat:')).length, 5);
    assert.notEqual(surfaces(), look, 'a fresh set is built after the owner is gone');
  } finally {
    disposeSurfaces();
  }
});

test('disposeObject: a shared texture inside an unshared material is skipped, an unshared one is disposed', () => {
  const shared = createSurfaceTextures(1).roof;
  const own = createSurfaceTextures(1).facade;
  own.userData.shared = false;
  let sharedDisposed = 0;
  let ownDisposed = 0;
  shared.addEventListener('dispose', () => sharedDisposed++);
  own.addEventListener('dispose', () => ownDisposed++);
  const a = new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial({ map: shared }));
  const b = new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial({ map: own }));
  const scene = new Object3D();
  scene.add(a, b);
  disposeObject(scene, a);
  disposeObject(scene, b);
  assert.equal(sharedDisposed, 0);
  assert.equal(ownDisposed, 1);
});

test('textures off: flat vertex-colour look, no map, no uv, no shared set', () => {
  configureSurfaces({ enabled: false });
  try {
    assert.equal(surfaces(), undefined);
    const g = sectorScene(0);
    let meshes = 0;
    g.traverse((o) => {
      const mesh = o as Mesh;
      if (!mesh.geometry) return;
      meshes++;
      assert.equal((mesh.material as MeshStandardMaterial).map, null, `${o.name} has a map`);
      if (o.name !== 'buildings') assert.equal(mesh.geometry.getAttribute('uv'), undefined, `${o.name} has uv`); // (the flat instanced box keeps three's own box uv)
    });
    assert.equal(meshes, 4);
    assert.equal((g.children.find((c) => c.name === 'buildings') as { isInstancedMesh?: boolean }).isInstancedMesh, true);
  } finally {
    configureSurfaces({ enabled: true });
    disposeSurfaces();
  }
});

// 4. flag --------------------------------------------------------------------------------------------
test('?textures flag: default on; off / 0 / false / no / flat turn it off; junk stays on', () => {
  assert.equal(parseTexturesFlag(''), true);
  assert.equal(parseTexturesFlag('?sector=none'), true);
  assert.equal(parseTexturesFlag('?textures=on'), true);
  assert.equal(parseTexturesFlag('?textures='), true);
  assert.equal(parseTexturesFlag('?textures=banana'), true);
  for (const v of ['off', 'OFF', '0', 'false', 'no', 'flat']) assert.equal(parseTexturesFlag(`?time=night&textures=${v}`), false, v);
});
