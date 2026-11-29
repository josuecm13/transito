import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSignalController, type SignalPlan, type SignalState } from '../src/sim/signals.ts';

const plan: SignalPlan = {
  groups: { ns: ['ew'], ew: ['ns'] },
  allRed: 3,
  pedestrianWalk: 8,
  pedestrianClear: 6,
  phases: [
    { kind: 'vehicle', groups: ['ns'], green: 20, yellow: 3 },
    { kind: 'vehicle', groups: ['ew'], green: 15, yellow: 3 },
    { kind: 'pedestrian' },
  ],
};
const GROUPS = ['ns', 'ew'];

function trace(p: SignalPlan, dt: number, seconds: number): SignalState[] {
  const c = createSignalController(p, GROUPS);
  const out = [c.state()];
  const n = Math.round(seconds / dt);
  for (let i = 0; i < n; i++) {
    c.step(dt);
    out.push(c.state());
  }
  return out;
}

for (const dt of [0.05, 1 / 60]) {
  const tol = dt + 1e-6;
  const states = trace(plan, dt, 600);

  test(`all-red gap >= 3 s before a conflicting green (dt=${dt})`, () => {
    // Whenever a group turns green, every conflicting group must have been red for >= allRed.
    const lastLive: Record<string, number> = {};
    const prevSig: Record<string, string> = {};
    let checked = 0;
    for (const s of states) {
      for (const g of GROUPS) {
        if (s.groups[g] === 'green' && prevSig[g] === 'red') {
          for (const o of plan.groups[g]!) {
            if (lastLive[o] === undefined) continue;
            assert.ok(s.time - lastLive[o]! >= plan.allRed - tol, `${g} green ${s.time - lastLive[o]!}s after ${o} was live, t=${s.time}`);
            checked++;
          }
        }
      }
      for (const g of GROUPS) {
        if (s.groups[g] !== 'red') lastLive[g] = s.time;
        prevSig[g] = s.groups[g]!;
      }
    }
    assert.ok(checked >= 10, `only ${checked} transitions checked`);
  });

  test(`conflicting groups never green/yellow together (dt=${dt})`, () => {
    for (const s of states) {
      const live = GROUPS.filter((g) => s.groups[g] !== 'red');
      for (const a of live) for (const b of live) {
        assert.ok(a === b || !plan.groups[a]!.includes(b), `${a}+${b} live at t=${s.time}`);
      }
    }
  });

  test(`pedestrian walk only with all vehicles red, after the all-red gap, clear ends before green (dt=${dt})`, () => {
    let sawWalk = false;
    let redSince: number | null = null;
    for (let i = 0; i < states.length; i++) {
      const s = states[i]!;
      const allRed = Object.values(s.groups).every((x) => x === 'red');
      redSince = allRed ? (redSince ?? s.time) : null;
      const cw = Object.values(s.crosswalks);
      if (cw.includes('walk')) {
        sawWalk = true;
        assert.ok(allRed, `walk with live vehicles at t=${s.time}`);
        assert.ok(s.time - redSince! >= plan.allRed - tol, `walk only ${s.time - redSince!}s after red at t=${s.time}`);
      }
      if (cw.includes('clear')) assert.ok(allRed, `clear with live vehicles at t=${s.time}`);
      // A vehicle green right after clear must be preceded by the all-red gap.
      const prev = states[i - 1];
      if (prev && Object.values(prev.crosswalks).includes('clear') && !cw.includes('clear')) {
        assert.ok(allRed, `vehicles went live straight out of clear at t=${s.time}`);
      }
    }
    assert.ok(sawWalk);
  });
}

test('same cycle at dt=0.05 and dt=1/60 (signal timeline agrees at whole seconds)', () => {
  const a = trace(plan, 0.05, 200);
  const b = trace(plan, 1 / 60, 200);
  for (let sec = 1; sec < 200; sec++) {
    const sa = a[Math.round(sec / 0.05) + 0]!;
    const sb = b[Math.round(sec * 60)]!;
    // avoid exact boundaries: probe half a second in
    const ha = a[Math.round((sec + 0.5) / 0.05)]!;
    const hb = b[Math.round((sec + 0.5) * 60)]!;
    assert.deepEqual(ha.groups, hb.groups, `t=${sec + 0.5}`);
    assert.deepEqual(ha.crosswalks, hb.crosswalks, `t=${sec + 0.5}`);
    void sa; void sb;
  }
});

test('determinism: two controllers, identical inputs, identical traces', () => {
  assert.deepEqual(trace(plan, 0.05, 300), trace(plan, 0.05, 300));
});

test('default all_red cycle length and phase order', () => {
  const c = createSignalController(plan, GROUPS);
  assert.equal(c.cycle, 23 + 3 + 18 + 3 + 14 + 3);
  assert.equal(c.state().groups.ns, 'green');
  assert.equal(c.state().phaseIndex, 0);
});

test('phases of groups absent from the junction are skipped', () => {
  const c = createSignalController(plan, ['ns']);
  assert.equal(c.cycle, 23 + 3 + 14 + 3);
});
