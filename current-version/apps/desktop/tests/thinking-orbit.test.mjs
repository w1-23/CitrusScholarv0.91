import test from 'node:test';
import assert from 'node:assert/strict';
import { ORBIT_PERIOD_MS, thinkingOrbit } from '../src/components/thinking-orbit.ts';

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);
const separation = ([a, b]) => Math.hypot(a.x - b.x, a.y - b.y);

test('three dots remain rigid, centered and separated throughout long-running motion', () => {
  let minimumGap = Infinity;
  for (let ms = 0; ms < 180_000; ms += 8) {
    const dots = thinkingOrbit(ms);
    for (const axis of ['x', 'y', 'z']) near(dots.reduce((sum, point) => sum + point[axis], 0), 0);
    for (const [i, point] of dots.entries()) {
      const next = dots[(i + 1) % dots.length];
      near(Math.hypot(point.x, point.y, point.z), 6);
      near(point.x * next.x + point.y * next.y + point.z * next.z, -18);
      minimumGap = Math.min(minimumGap, separation([point, next]) - 2 * (point.scale + next.scale));
      assert.ok(point.opacity >= 0.75 && point.opacity <= 1 && point.scale > 0.88 && point.scale < 1.12);
    }
  }
  assert.ok(minimumGap >= 2.5, `minimum screen edge separation: ${minimumGap}px`);
});

test('main spin boundary does not reset the slowly changing trajectory', () => {
  for (let cycle = 1; cycle <= 50; cycle++) {
    const boundary = ORBIT_PERIOD_MS * cycle;
    const before = thinkingOrbit(boundary - 1);
    const after = thinkingOrbit(boundary + 1);
    for (const [index, dot] of before.entries()) assert.ok(separation([dot, after[index]]) < 0.04);
  }
  assert.notDeepEqual(thinkingOrbit(0), thinkingOrbit(ORBIT_PERIOD_MS));
});
