import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LOOK_UP_MAX_DEG, PITCH_LIMITS, chaseLookAt, chasePose, orbitLookStep, orbitStep } from '../src/sim/chase-camera.ts';

const K = 0.01; // rad per px: 1 px = 0.573 deg
const PX_PER_DEG = 1 / ((K * 180) / Math.PI);
const near = (a: number, b: number, eps = 1e-6): boolean => Math.abs(a - b) < eps;

test('above the floor it behaves exactly like orbitStep (no tilt)', () => {
  const a = orbitLookStep(0.3, 30, 0, 12, -20, K, false);
  const b = orbitStep(0.3, 30, 12, -20, K, false);
  assert.equal(a.lookUpDeg, 0);
  assert.ok(near(a.pitchDeg, b.pitchDeg) && near(a.yaw, b.yaw));
});

test('mouse up past the lowest orbit keeps the camera at the floor and tilts the view up', () => {
  const r = orbitLookStep(0, PITCH_LIMITS.minDeg + 2, 0, 0, -10 * PX_PER_DEG, K, false); // wants 10 deg up: 2 lowers, 8 tilts
  assert.ok(near(r.pitchDeg, PITCH_LIMITS.minDeg), `pitch ${r.pitchDeg}`);
  assert.ok(near(r.lookUpDeg, 8), `lookUp ${r.lookUpDeg}`);
});

test('mouse down undoes the tilt first, then raises the camera', () => {
  const r = orbitLookStep(0, PITCH_LIMITS.minDeg, 20, 0, 25 * PX_PER_DEG, K, false);
  assert.ok(near(r.lookUpDeg, 0), `lookUp ${r.lookUpDeg}`);
  assert.ok(near(r.pitchDeg, PITCH_LIMITS.minDeg + 5), `pitch ${r.pitchDeg}`);
});

test('tilt is clamped to LOOK_UP_MAX_DEG, pitch never leaves its limits, invert flips the direction', () => {
  assert.equal(orbitLookStep(0, 30, 0, 0, -1e6, K, false).lookUpDeg, LOOK_UP_MAX_DEG);
  assert.equal(orbitLookStep(0, 30, LOOK_UP_MAX_DEG, 0, 1e6, K, false).pitchDeg, PITCH_LIMITS.maxDeg);
  const inv = orbitLookStep(0, PITCH_LIMITS.minDeg, 0, 0, 10 * PX_PER_DEG, K, true); // inverted: mouse down looks up
  assert.ok(near(inv.lookUpDeg, 10), `lookUp ${inv.lookUpDeg}`);
});

test('yaw is unaffected by the tilt', () => {
  assert.ok(near(orbitLookStep(0, 10, 15, 100, 0, K, false).yaw, orbitStep(0, 10, 100, 0, K, false).yaw));
});

test('chaseLookAt: no tilt looks at the focus; a tilt raises the view by that angle without moving the camera', () => {
  const focus = { x: 0, y: 1.5, z: 0 };
  const pose = chasePose(focus, 0.7, PITCH_LIMITS.minDeg, 8);
  assert.deepEqual(chaseLookAt(pose.position, pose.lookAt, 0), pose.lookAt);
  const look = chaseLookAt(pose.position, pose.lookAt, 30);
  const dx = look.x - pose.position.x;
  const dy = look.y - pose.position.y;
  const dz = look.z - pose.position.z;
  const elevation = (Math.atan2(dy, Math.hypot(dx, dz)) * 180) / Math.PI;
  assert.ok(near(elevation, 30 - PITCH_LIMITS.minDeg, 1e-6), `elevation ${elevation}`); // the camera looked down by minDeg, now up by 30 - minDeg
  const was = { x: focus.x - pose.position.x, z: focus.z - pose.position.z };
  assert.ok(near(Math.atan2(dx, dz), Math.atan2(was.x, was.z)), 'heading changed');
  assert.ok(near(Math.hypot(dx, dy, dz), Math.hypot(focus.x - pose.position.x, focus.y - pose.position.y, focus.z - pose.position.z)), 'reach changed');
});

test('at the lowest orbit a full tilt looks well above the horizon (that is the point: sky and skyline)', () => {
  const pose = chasePose({ x: 0, y: 1.5, z: 0 }, 0, PITCH_LIMITS.minDeg, 10);
  const look = chaseLookAt(pose.position, pose.lookAt, LOOK_UP_MAX_DEG);
  assert.ok(look.y > pose.position.y + 5, `look.y ${look.y} vs camera ${pose.position.y}`);
});
