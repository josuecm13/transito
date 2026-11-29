import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_TIME, LIGHTING, TIMES_OF_DAY, TIME_LABEL, TRANSITION_SECONDS, blendLighting, nextTime, parseTimeOfDay,
  resolveInitialTime, stepTransition, easeInOut, type Lighting, type TimeOfDay,
} from '../src/sim/time-of-day.ts';
import { parseTimeFlag } from '../src/sim/launch-flags.ts';

const HEX = /^#[0-9a-f]{6}$/;

test('every time has valid lighting; night flag is 1 only for night', () => {
  assert.deepEqual([...TIMES_OF_DAY], ['dawn', 'midday', 'golden-hour', 'night']);
  for (const t of TIMES_OF_DAY) {
    const l = LIGHTING[t];
    const d = l.sunDirection;
    assert.ok(Math.abs(Math.hypot(d.x, d.y, d.z) - 1) < 1e-9, `${t} sun not unit`);
    assert.ok(d.y > 0, `${t} sun below horizon`);
    for (const c of [l.sunColor, l.skyColor, l.groundColor, l.horizon]) assert.match(c, HEX, t);
    assert.ok(l.sunIntensity > 0 && l.hemisphereIntensity > 0);
    assert.equal(l.night, t === 'night' ? 1 : 0, t);
    assert.ok(TIME_LABEL[t].length > 0);
  }
});

test('midday keeps the original fixed look of view.ts', () => {
  const m = LIGHTING.midday;
  assert.equal(m.sunColor, '#fff2d6');
  assert.equal(m.sunIntensity, 2);
  assert.equal(m.skyColor, '#ffffff');
  assert.equal(m.groundColor, '#556b2f');
  assert.equal(m.hemisphereIntensity, 1.2);
  assert.equal(m.horizon, '#87ceeb');
});

const same = (a: Lighting, b: Lighting): void => {
  for (const k of ['sunColor', 'skyColor', 'groundColor', 'horizon'] as const) assert.equal(a[k], b[k]);
  for (const k of ['sunIntensity', 'hemisphereIntensity', 'night', 'fogNear', 'fogFar'] as const) assert.ok(Math.abs(a[k] - b[k]) < 1e-9, k);
  for (const k of ['x', 'y', 'z'] as const) assert.ok(Math.abs(a.sunDirection[k] - b.sunDirection[k]) < 1e-9, k);
};

test('interpolation endpoints equal the table, midpoint stays valid', () => {
  for (const a of TIMES_OF_DAY) for (const b of TIMES_OF_DAY) {
    same(blendLighting(LIGHTING[a], LIGHTING[b], 0), LIGHTING[a]);
    same(blendLighting(LIGHTING[a], LIGHTING[b], 1), LIGHTING[b]);
    const mid = blendLighting(LIGHTING[a], LIGHTING[b], 0.5);
    const d = mid.sunDirection;
    assert.ok(Math.abs(Math.hypot(d.x, d.y, d.z) - 1) < 1e-9);
    assert.match(mid.horizon, HEX);
  }
});

test('transition takes 1.5 s and ends exactly on the target', () => {
  const tr = { from: LIGHTING.midday, to: LIGHTING.night, progress: 0 };
  assert.equal(TRANSITION_SECONDS, 1.5);
  assert.notEqual(stepTransition({ ...tr }, 1.49), LIGHTING.night, 'not finished at 1.49 s');
  assert.equal(stepTransition({ ...tr }, 1.5), LIGHTING.night, 'finished at 1.5 s');
  const half = stepTransition(tr, TRANSITION_SECONDS / 2);
  assert.ok(half.night > 0 && half.night < 1);
  assert.equal(stepTransition(tr, TRANSITION_SECONDS / 2), LIGHTING.night);
  assert.equal(tr.progress, 1);
});

test('parseTimeOfDay / resolveInitialTime fall back to midday on junk', () => {
  for (const junk of [null, undefined, 3, {}, '', 'noon', 'NIGHTS', '{"time":"night"}', [], true]) {
    assert.equal(parseTimeOfDay(junk), undefined);
    assert.equal(resolveInitialTime(undefined, junk), DEFAULT_TIME);
  }
  assert.equal(DEFAULT_TIME, 'midday');
  assert.equal(parseTimeOfDay(' Golden-Hour '), 'golden-hour');
  assert.equal(resolveInitialTime(undefined, 'dawn'), 'dawn');
  assert.equal(resolveInitialTime('night', 'dawn'), 'night', 'flag beats stored');
});

test('?time flag parses the four values and ignores junk', () => {
  for (const t of TIMES_OF_DAY) assert.equal(parseTimeFlag(`?time=${t}`), t);
  assert.equal(parseTimeFlag('?sector=none&time=night'), 'night');
  for (const s of ['', '?time=', '?time=noon', '?time=night,dawn', '?other=night']) assert.equal(parseTimeFlag(s), undefined, s);
});

test('nextTime cycles all four and wraps, both ways', () => {
  let t: TimeOfDay = 'dawn';
  const seen: TimeOfDay[] = [t];
  for (let i = 0; i < 4; i++) { t = nextTime(t); seen.push(t); }
  assert.deepEqual(seen, ['dawn', 'midday', 'golden-hour', 'night', 'dawn']);
  assert.equal(nextTime('dawn', -1), 'night');
  assert.equal(nextTime(nextTime('midday'), -1), 'midday');
});

test('fog: every time has 0 < fogNear < fogFar, with the authored values', () => {
  for (const t of TIMES_OF_DAY) assert.ok(LIGHTING[t].fogNear > 0 && LIGHTING[t].fogNear < LIGHTING[t].fogFar, t);
  const got = TIMES_OF_DAY.map((t) => [LIGHTING[t].fogNear, LIGHTING[t].fogFar]);
  assert.deepEqual(got, [[25, 600], [60, 900], [50, 1100], [40, 700]]);
  assert.equal(LIGHTING.midday.fogNear, 60);
  assert.equal(LIGHTING.midday.fogFar, 900);
});

test('fog: blend endpoints equal the table and t=0.5 is the mean', () => {
  const a = LIGHTING.dawn, b = LIGHTING['golden-hour'];
  assert.equal(blendLighting(a, b, 0).fogNear, 25);
  assert.equal(blendLighting(a, b, 0).fogFar, 600);
  assert.equal(blendLighting(a, b, 1).fogNear, 50);
  assert.equal(blendLighting(a, b, 1).fogFar, 1100);
  assert.equal(blendLighting(a, b, 0.5).fogNear, 37.5);
  assert.equal(blendLighting(a, b, 0.5).fogFar, 850);
  assert.equal(easeInOut(0.25), 0.0625);
  assert.equal(easeInOut(0.5), 0.5);
  assert.equal(easeInOut(0.75), 0.9375);
});

test('fog: near < far during a whole blend, for every pair of times', () => {
  for (const x of TIMES_OF_DAY) for (const y of TIMES_OF_DAY) {
    for (let i = 0; i <= 100; i++) {
      const l = blendLighting(LIGHTING[x], LIGHTING[y], i / 100);
      assert.ok(l.fogNear > 0 && l.fogNear < l.fogFar, `${x}->${y} @${i}`);
    }
    const tr = { from: LIGHTING[x], to: LIGHTING[y], progress: 0 };
    for (let i = 0; i < 30; i++) {
      const l = stepTransition(tr, 0.05);
      assert.ok(l.fogNear > 0 && l.fogNear < l.fogFar, `${x}->${y} step ${i}`);
    }
  }
});

test('night fog/background is dark: darker than every other time and below a literal luminance', () => {
  const lum = (hex: string): number => {
    const n = parseInt(hex.slice(1), 16);
    return (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
  };
  assert.ok(lum(LIGHTING.night.horizon) < 0.06, `night horizon too pale: ${LIGHTING.night.horizon}`);
  for (const t of ['dawn', 'midday', 'golden-hour'] as const) {
    assert.ok(lum(LIGHTING[t].horizon) > 0.5, `${t} horizon should stay bright`);
  }
});
