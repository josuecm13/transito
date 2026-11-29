/**
 * Guards for the Interamericana's shore setback (card H, 2026-11-27; `procedural.roads.coast_setback` in world.yaml).
 * Each guard was mutation-checked when written: break the invariant in the source, see the test go red, restore.
 *   - the built highway keeps >= 200 m from the sea outside Act 1's rectangle (exact distance to the nearest sea cell box),
 *   - the cost term is a smooth pure function (1 at the shore, 0 from `distance`, 0 on the exempt rectangle),
 *   - the highway inside Act 1's rectangle is the planned one, vertex for vertex (so Act 1 is untouched),
 *   - the spec rejects a setback that names a missing route or an inverted exempt rectangle.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { before, test } from 'node:test';
import { exemptRamp, setbackCost } from '../src/world/proc/roads.ts';
import { generateIsthmus, type Isthmus } from '../src/world/proc/isthmus.ts';
import { parseWorldWithEdits } from '../src/studio/saved.ts';
import { parseWorldSpec } from '../src/world/spec.ts';

const yaml = readFileSync(new URL('../specs/map/world.yaml', import.meta.url), 'utf8');
// The world as the game builds it: world.yaml with the saved studio edits.
const edits = readFileSync(new URL('../specs/map/procedural-edits.json', import.meta.url), 'utf8');
const spec = parseWorldWithEdits(yaml, edits);
const setback = spec.procedural!.roads.coastSetback!;
let iso: Isthmus;
before(() => {
  iso = generateIsthmus(spec);
});

/** Exact distance (m) from p to the nearest sea cell (cell box), searched within `reach` m. */
function seaDistance(i: Isthmus, p: { x: number; y: number }, reach: number): number {
  const { w, h, cell } = i.height;
  const r = Math.ceil(reach / cell);
  const cx = Math.floor(p.x / cell);
  const cy = Math.floor(p.y / cell);
  let best = Infinity;
  for (let gy = Math.max(0, cy - r); gy <= Math.min(h - 1, cy + r); gy++)
    for (let gx = Math.max(0, cx - r); gx <= Math.min(w - 1, cx + r); gx++) {
      if (i.relief.land.data[gy * w + gx]) continue;
      const dx = Math.max(gx * cell - p.x, 0, p.x - (gx + 1) * cell);
      const dy = Math.max(gy * cell - p.y, 0, p.y - (gy + 1) * cell);
      best = Math.min(best, Math.hypot(dx, dy));
    }
  return best;
}

test('the Interamericana keeps >= 200 m from the sea outside Act 1 (100 m apron: its last stretch meets the fixed Act 1 road)', () => {
  const ex = setback.exempt;
  const apron = 100;
  const hw = iso.roads.paths.find((r) => r.id === 'interamericana')!;
  let min = Infinity;
  let at = '';
  let checked = 0;
  for (const p of hw.points) {
    if (p.x >= ex.min.x - apron && p.x <= ex.max.x + apron && p.y >= ex.min.y - apron && p.y <= ex.max.y + apron) continue;
    checked++;
    const d = seaDistance(iso, p, 260);
    if (d < min) {
      min = d;
      at = `(${p.x.toFixed(0)}, ${p.y.toFixed(0)})`;
    }
  }
  assert.ok(checked > 80, `only ${checked} points checked`);
  // Endpoints are exempt by construction: the first stop is 361 m inland and the last is the airport.
  assert.ok(min >= 200, `the highway comes within ${min.toFixed(1)} m of the sea at ${at}`);
});

test('setbackCost: 1 at the shore, 0 from `distance`, monotone and smooth; exemptRamp: 0 on the rectangle, 1 beyond its fade', () => {
  const D = setback.distance;
  assert.equal(setbackCost(0, D), 1);
  assert.equal(setbackCost(D, D), 0);
  assert.equal(setbackCost(D * 3, D), 0);
  let prev = 1;
  for (let d = 0; d <= D; d += D / 50) {
    const c = setbackCost(d, D);
    assert.ok(c <= prev + 1e-12, 'non-increasing');
    prev = c;
  }
  // Smooth at both ends: the slope vanishes where the term starts and stops (no kink for the router to hug).
  assert.ok(Math.abs(setbackCost(D - 1, D)) < 1e-4 && 1 - setbackCost(1, D) < 1e-3);
  const ex = setback.exempt;
  assert.equal(exemptRamp((ex.min.x + ex.max.x) / 2, (ex.min.y + ex.max.y) / 2, ex), 0);
  assert.equal(exemptRamp(ex.min.x - ex.fade, ex.min.y, ex), 1);
  assert.ok(exemptRamp(ex.min.x - ex.fade / 2, ex.min.y, ex) > 0.4 && exemptRamp(ex.min.x - ex.fade / 2, ex.min.y, ex) < 0.6);
});

test('inside Act 1 the built highway is the planned one: same vertices, so the Act 1 build is unchanged', () => {
  const plain = generateIsthmus(parseWorldWithEdits(yaml.replace(/^\s*coast_setback:.*$/m, ''), edits));
  const inRect = (p: { x: number; y: number }): boolean => p.x >= setback.exempt.min.x && p.x <= setback.exempt.max.x && p.y >= setback.exempt.min.y && p.y <= setback.exempt.max.y;
  const a = plain.roads.paths.find((r) => r.id === 'interamericana')!.points.filter(inRect);
  const b = iso.roads.paths.find((r) => r.id === 'interamericana')!.points.filter(inRect);
  assert.ok(a.length > 100, 'the highway crosses Act 1');
  assert.deepEqual(b, a);
  // And outside it the setback really moved the road (otherwise the guard above would be vacuous).
  const west = (r: Isthmus): number => {
    const pts = r.roads.paths.find((q) => q.id === 'interamericana')!.points.filter((p) => p.x > 2600 && p.x < 3400);
    return pts.reduce((s, p) => s + p.y, 0) / pts.length;
  };
  assert.ok(west(iso) > west(plain) + 100, `the highway runs inland of the unconstrained route (${west(iso).toFixed(0)} vs ${west(plain).toFixed(0)})`);
});

test('spec: coast_setback must name known routes and a proper exempt rectangle', () => {
  const line = /^\s*coast_setback:.*$/m.exec(yaml)![0];
  const problems = (y: string): string[] => {
    try {
      parseWorldSpec(y);
      return [];
    } catch (e) {
      return [(e as Error).message];
    }
  };
  assert.deepEqual(problems(yaml), []);
  assert.match(problems(yaml.replace(line, line.replace('[interamericana]', '[nope]'))).join('\n'), /coast_setback\.routes: unknown route "nope"/);
  assert.match(problems(yaml.replace(line, line.replace('from: [3588, 562], to: [5450, 3610]', 'from: [5450, 562], to: [3588, 3610]'))).join('\n'), /coast_setback\.exempt: expected from < to/);
  assert.match(problems(yaml.replace(line, line.replace('distance: 250', 'distance: 0'))).join('\n'), /coast_setback\.distance: must be > 0/);
});
