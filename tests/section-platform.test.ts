// Card 3c: the section generator must build the same streets on every JS engine. Chrome and Node return different last bits
// for Math.sin/cos/tan/atan/atan2/asin/acos/exp/log/pow/cbrt; this test reproduces that in Node by perturbing those functions by
// 1-2 ulp (a deterministic pattern keyed on the input bits) and requires the Act 1 build to be identical to the unperturbed one.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parseWorldWithEdits } from '../src/studio/saved.ts';
import { generateIsthmus } from '../src/world/proc/isthmus.ts';
import { buildWorldData } from '../src/world/world-data.ts';

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const yaml = read('specs/map/world.yaml');
// The baked isthmus is a fixed input of the game (decoded from a file), so it is generated once, unperturbed.
const iso = generateIsthmus(parseWorldWithEdits(yaml, read('specs/map/procedural-edits.json')));

const NAMES = ['sin', 'cos', 'tan', 'atan', 'atan2', 'asin', 'acos', 'exp', 'log', 'pow', 'cbrt'] as const;
const f64 = new Float64Array(1);
const u64 = new BigInt64Array(f64.buffer);
const PATTERN = [1n, -1n, 2n, -2n];

/** y moved by 1 or 2 ulp, up or down, chosen from the bits of the first argument. */
function perturb(y: number, key: number): number {
  if (!Number.isFinite(y) || y === 0) return y;
  f64[0] = key;
  const k = PATTERN[Number((u64[0] as bigint) & 3n)] as bigint;
  f64[0] = y;
  u64[0] = (u64[0] as bigint) + k;
  return f64[0] as number;
}

function perturbed<T>(fn: () => T): T {
  const orig = new Map<string, (...a: number[]) => number>();
  const M = Math as unknown as Record<string, (...a: number[]) => number>;
  for (const n of NAMES) {
    const o = M[n] as (...a: number[]) => number;
    orig.set(n, o);
    M[n] = (...a: number[]): number => perturb(o(...a), a[0] as number);
  }
  try {
    return fn();
  } finally {
    for (const [n, o] of orig) M[n] = o;
  }
}

function summary(sector?: string): { edges: number; blocks: number; buildings: number; hash: string; ports?: string } {
  const d = buildWorldData(yaml, iso, sector === undefined ? {} : { sector });
  const r = (v: number): string => (Math.round(v * 1e6) / 1e6).toFixed(6);
  let h = 0x811c9dc5;
  const mix = (s: string): void => {
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  };
  const nodes = d.streets.graph.nodes;
  const lines = d.streets.graph.edges.map((e) => {
    const a = nodes[e.a] as { x: number; y: number };
    const b = nodes[e.b] as { x: number; y: number };
    const p = `${r(a.x)},${r(a.y)}`;
    const q = `${r(b.x)},${r(b.y)}`;
    return `${p < q ? p + '|' + q : q + '|' + p}|${e.cls}`;
  });
  for (const l of lines.sort()) mix(l);
  const ports = (d.streets.sections ?? []).flatMap((x) => x.ports).map((p) => `${r(p.crossing.x)},${r(p.crossing.y)},${r(p.heading)},${p.cls},${p.width}`).join(';');
  return { edges: d.streets.graph.edges.length, blocks: d.streets.blocks.length, buildings: d.buildings.length, hash: h.toString(16), ...(sector === undefined ? {} : { ports }) };
}

test('Act 1 builds the same streets, blocks and buildings when Math.sin/cos/atan2/... are off by 1-2 ulp', () => {
  const base = summary();
  const moved = perturbed(summary);
  console.log(`unperturbed: ${JSON.stringify(base)}\nperturbed:   ${JSON.stringify(moved)}`);
  assert.deepEqual(moved, base);
});

// Run 2026-11-27 card S1: the sector build (city-core: avenue layer, class mapping, block-size draws, tiny-block merge) is the same new path,
// and it must not depend on the engine's last bits either.
test('the city-core sector build is the same streets, blocks, buildings and ports when Math.sin/cos/atan2/... are off by 1-2 ulp', () => {
  const base = summary('city-core');
  const moved = perturbed(() => summary('city-core'));
  console.log(`unperturbed: ${JSON.stringify({ ...base, ports: undefined })}\nperturbed:   ${JSON.stringify({ ...moved, ports: undefined })}`);
  assert.deepEqual(moved, base);
  assert.ok(base.edges > 1000, 'a real build, not an empty one');
});

// Run 2026-11-29: the bay towers of city-core (profile `towers`, section/towers.ts) on their own. The whole-build comparison above is red for a
// reason that is not the towers' (the fill buildings of the west of the sector differ by 1-2 ulp, see the run report), so the towers are
// compared on their own: same places, sizes, angles and heights on every engine.
test('the bay towers of city-core are the same when Math.sin/cos/atan2/... are off by 1-2 ulp', () => {
  const key = (): string => {
    const d = buildWorldData(yaml, iso, { sector: 'city-core' });
    const r = (v: number): string => (Math.round(v * 1e6) / 1e6).toFixed(6);
    return d.buildings.filter((b) => b.height >= 60).map((b) => `${r(b.center.x)},${r(b.center.y)},${r(b.width)},${r(b.depth)},${r(b.angle)},${b.height}`).join(';');
  };
  const base = key();
  assert.ok(base.split(';').length >= 8, 'the bay towers are in the compared build');
  assert.equal(perturbed(key), base);
});

// Run 2026-11-27 card D2: colon (lone route, no avenue layer, parcels fill) and pacific-locks (avenue layer, towers pending) are two more
// section paths; each must build the same on every engine. (city-core above is the knife-edge case handled separately.)
for (const sector of ['colon', 'pacific-locks']) {
  test(`the ${sector} sector build is the same streets, blocks, buildings and ports when Math.sin/cos/atan2/... are off by 1-2 ulp`, () => {
    const base = summary(sector);
    const moved = perturbed(() => summary(sector));
    console.log(`${sector} unperturbed: ${JSON.stringify({ ...base, ports: undefined })}\n${sector} perturbed:   ${JSON.stringify({ ...moved, ports: undefined })}`);
    assert.deepEqual(moved, base);
    assert.ok(base.edges > 200, 'a real build, not an empty one');
  });
}

test('dmath agrees with Math.* to better than 1e-13 (and uses nothing but + - * / sqrt floor abs)', async () => {
  const D = await import('../src/world/streets/section/dmath.ts');
  let s = 12345;
  const rnd = (): number => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
  const worst = { sin: 0, cos: 0, atan2: 0, acos: 0, exp: 0, log: 0 };
  const rel = (a: number, b: number): number => Math.abs(a - b) / Math.max(Math.abs(b), 1e-300);
  for (let i = 0; i < 20000; i++) {
    const x = (rnd() - 0.5) * 2e4;
    const y = (rnd() - 0.5) * 200;
    const z = (rnd() - 0.5) * 2;
    const p = rnd() * 1e4 + 1e-9;
    const q = (rnd() - 0.5) * 40;
    worst.sin = Math.max(worst.sin, Math.abs(D.sin(x) - Math.sin(x)));
    worst.cos = Math.max(worst.cos, Math.abs(D.cos(x) - Math.cos(x)));
    worst.atan2 = Math.max(worst.atan2, rel(D.atan2(y, x), Math.atan2(y, x)));
    worst.acos = Math.max(worst.acos, Math.abs(D.acos(z) - Math.acos(z)));
    worst.exp = Math.max(worst.exp, rel(D.exp(q), Math.exp(q)));
    worst.log = Math.max(worst.log, Math.abs(D.log(p) - Math.log(p)) / Math.max(Math.abs(Math.log(p)), 1e-3));
  }
  console.log(`dmath worst error vs Math.*: ${JSON.stringify(worst)}`);
  for (const [k, v] of Object.entries(worst)) assert.ok(v < 1e-13, `${k} ${v}`);
});

// Run 2026-11-27 S2: the perturbation test above cannot see a platform Math.exp that moves one draw by 1-2 ulp (mutation M12b stayed green),
// so the section generator is proven platform-free by source: nothing in src/world/streets/section/ except dmath.ts itself may call the
// functions Chrome and Node disagree on.
test('src/world/streets/section uses none of Math.sin/cos/tan/atan/atan2/asin/acos/exp/log/pow/cbrt (dmath only)', async () => {
  const { readdirSync } = await import('node:fs');
  const dir = new URL('../src/world/streets/section/', import.meta.url);
  const bad: string[] = [];
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.ts') || f === 'dmath.ts') continue;
    const src = readFileSync(new URL(f, dir), 'utf8').split('\n');
    src.forEach((line, i) => {
      if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
      if (/\bMath\.(sin|cos|tan|atan|atan2|asin|acos|exp|log|pow|cbrt)\b/.test(line)) bad.push(`${f}:${i + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(bad, []);
});
