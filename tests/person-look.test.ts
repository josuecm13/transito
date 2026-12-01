// Run 2026-11-30: people are a short oval body plus a round head instead of one capsule. Visual only, so the guard pins what must not
// move: the figure spans exactly the collider's height (feet on the ground, head top at bodyHeight), is no wider than the capsule,
// the body is shorter than the capsule's torso, and the head sits above it as a separate round shape.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PERSON, headOf, personBodyGeometry, personGeometry, personHeadGeometry } from '../src/engine/person.ts';
import { PEDESTRIAN_BODY, TITO_BODY, bodyHeight } from '../src/sim/body.ts';

for (const [name, b] of [['Tito', TITO_BODY], ['pedestrian', PEDESTRIAN_BODY]] as const) {
  test(`${name}: oval body + round head fit the collider capsule`, () => {
    const h = bodyHeight(b);
    const whole = personGeometry(b);
    whole.computeBoundingBox();
    const box = whole.boundingBox!;
    assert.ok(Math.abs(box.min.y + h / 2) < 1e-6, `feet at the ground (${box.min.y})`);
    assert.ok(Math.abs(box.max.y - h / 2) < 1e-6, `head top at the full height (${box.max.y})`);
    assert.ok(box.max.x <= b.radius + 1e-6 && box.max.z <= b.radius + 1e-6, 'no wider than the capsule');
    const body = personBodyGeometry(b);
    body.computeBoundingBox();
    const head = personHeadGeometry(b);
    head.computeBoundingBox();
    assert.ok(body.boundingBox!.max.y < h / 2 - 0.1, 'the oval body is shorter than the capsule');
    assert.ok(head.boundingBox!.min.y < body.boundingBox!.max.y, 'the head sits on the body (they touch)');
    const hw = head.boundingBox!.max.x - head.boundingBox!.min.x;
    const hh = head.boundingBox!.max.y - head.boundingBox!.min.y;
    assert.ok(Math.abs(hw - hh) < 0.01, 'the head is round');
    assert.ok(hw < (body.boundingBox!.max.x - body.boundingBox!.min.x), 'the head is narrower than the body');
    assert.ok(Math.abs(headOf(b).radius * 2 - hh) < 1e-6 && PERSON.headShare > 0.1);
  });
}
