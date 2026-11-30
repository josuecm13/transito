import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GLINT, planSkylineGlints } from '../src/sim/skyline-glints.ts';
import { GLINT_OPACITY, glintOpacity } from '../src/sim/night.ts';

const tower = (cx: number, cy: number, height: number, angle = 0.4) => ({ center: { x: cx, y: cy }, width: 30, depth: 20, height, angle });

test('only towers of GLINT.minHeight or more get glints, count follows height and the cap', () => {
  const out = planSkylineGlints([tower(0, 0, GLINT.minHeight - 0.1), tower(100, 0, 60), tower(200, 0, 300)]);
  assert.equal(out.length, Math.floor(60 / GLINT.perMetres) + GLINT.maxPerTower);
});

test('every glint is on a wall of its tower: stood off by the offset, inside the wall span, facing outward, within the height', () => {
  const b = tower(500, -300, 120, 0.7);
  const glints = planSkylineGlints([b], 3.4, () => 10);
  assert.ok(glints.length > 0);
  const cos = Math.cos(-b.angle);
  const sin = Math.sin(-b.angle);
  for (const g of glints) {
    const dx = g.x - b.center.x;
    const dy = g.y - b.center.y;
    const lx = dx * cos - dy * sin; // back to the tower's local axes
    const ly = dx * sin + dy * cos;
    const onX = Math.abs(Math.abs(lx) - (b.width / 2 + GLINT.offset)) < 1e-9 && Math.abs(ly) <= b.depth * (0.5 - GLINT.edge) + 1e-9;
    const onY = Math.abs(Math.abs(ly) - (b.depth / 2 + GLINT.offset)) < 1e-9 && Math.abs(lx) <= b.width * (0.5 - GLINT.edge) + 1e-9;
    assert.ok(onX || onY, `glint at local (${lx.toFixed(2)}, ${ly.toFixed(2)}) is not on a wall`);
    assert.ok(dx * g.nx + dy * g.ny > 0, 'normal points into the tower');
    assert.ok(Math.abs(Math.hypot(g.nx, g.ny) - 1) < 1e-9);
    assert.ok(g.h > 0 && g.h < b.height, `h ${g.h}`);
    assert.equal(g.elevation, 10 + g.h);
    assert.ok(g.brightness >= 0.6 && g.brightness <= 1);
  }
});

test('deterministic, and different towers get different patterns', () => {
  const a = planSkylineGlints([tower(10, 20, 100)]);
  assert.deepEqual(planSkylineGlints([tower(10, 20, 100)]), a);
  const b = planSkylineGlints([tower(900, 700, 100)]);
  assert.notDeepEqual(a.map((g) => g.h), b.map((g) => g.h));
});

test('glint opacity: exactly off by day, faint at night, scales with the night factor', () => {
  assert.equal(glintOpacity(0), 0);
  assert.equal(glintOpacity(1), GLINT_OPACITY);
  assert.ok(GLINT_OPACITY <= 0.5, 'glints must stay faint');
  assert.ok(glintOpacity(0.5) < glintOpacity(1) && glintOpacity(0.5) > 0);
});
