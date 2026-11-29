import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  debugFogFrame,
  debugFogRange,
  enterDebugFog,
  leaveDebugFog,
  toggleDebugFog,
  type DebugFog,
  type FogRange,
} from '../src/sim/debug-fog.ts';

const FAR: FogRange = { near: 30000, far: 60000 };
const MIDDAY: FogRange = { near: 60, far: 900 };
const NIGHT: FogRange = { near: 40, far: 700 };

/** Minimal scene fog: frames run the pure step and write its result, as the plugin does. */
function frame(state: DebugFog, fog: FogRange): DebugFog {
  const next = debugFogFrame(state, fog, FAR);
  fog.near = next.apply.near;
  fog.far = next.apply.far;
  return next.state;
}

test('debugFogRange: time-of-day range when on, far range when off', () => {
  assert.deepEqual(debugFogRange(true, MIDDAY, FAR), MIDDAY);
  assert.deepEqual(debugFogRange(false, MIDDAY, FAR), FAR);
});

test('entering debug mode keeps the time-of-day fog (toggle on by default)', () => {
  const fog = { ...MIDDAY };
  const s = enterDebugFog(fog);
  assert.equal(s.on, true);
  frame(s, fog);
  assert.deepEqual(fog, MIDDAY);
});

test('toggle off pushes the fog out of range, toggle on brings the time-of-day fog back', () => {
  const fog = { ...MIDDAY };
  let s = toggleDebugFog(enterDebugFog(fog));
  s = frame(s, fog);
  assert.deepEqual(fog, FAR);
  s = frame(s, fog); // stays off across frames
  assert.deepEqual(fog, FAR);
  s = frame(toggleDebugFog(s), fog);
  assert.deepEqual(fog, MIDDAY);
});

test('leaving debug mode restores the time-of-day fog in both toggle states', () => {
  const on = { ...MIDDAY };
  const sOn = frame(enterDebugFog(on), on);
  const rOn = leaveDebugFog(sOn, on);
  assert.deepEqual(rOn, MIDDAY);

  const off = { ...MIDDAY };
  const sOff = frame(toggleDebugFog(enterDebugFog(off)), off);
  assert.deepEqual(off, FAR);
  assert.deepEqual(leaveDebugFog(sOff, off), MIDDAY);

  // Toggled off but left before any frame wrote the far range: nothing to undo.
  const early = { ...MIDDAY };
  assert.deepEqual(leaveDebugFog(toggleDebugFog(enterDebugFog(early)), early), MIDDAY);
});

test('a time-of-day change during debug mode wins over the saved range', () => {
  const fog = { ...MIDDAY };
  let s = frame(toggleDebugFog(enterDebugFog(fog)), fog);
  // The time of day rewrites the scene fog (T pressed) before the next debug frame.
  Object.assign(fog, NIGHT);
  s = frame(s, fog);
  assert.deepEqual(fog, FAR, 'toggle off still holds after the rewrite');
  assert.deepEqual(leaveDebugFog(s, fog), NIGHT, 'restores the new time of day, not the stale one');

  const onFog = { ...MIDDAY };
  let t = frame(enterDebugFog(onFog), onFog);
  Object.assign(onFog, NIGHT);
  t = frame(t, onFog);
  assert.deepEqual(onFog, NIGHT, 'toggle on shows the new time-of-day fog');
  assert.deepEqual(leaveDebugFog(t, onFog), NIGHT);
});
