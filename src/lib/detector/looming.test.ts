// Run with:
//   node --experimental-strip-types --import ./src/lib/obstacle-map/test-resolve.mjs --test src/lib/detector/looming.test.ts
// Mirrors computer-vision/detector/looming_test.py (same synthetic zooms, at the phone's 64x48).
/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { scene, view } from './looming-fixture.ts';
import { growth, LOOM_SECONDS, LoomingDetector, SIZE } from './looming.ts';

const [W, H] = SIZE;

test('growth measures a zoom', () => {
  const s = scene();
  const scale = growth(view(s, 1.0), view(s, 1.24));
  assert.ok(scale !== null && Math.abs(scale - 1.24) < 0.04, `measured ${scale}`);
});

test('a sliding picture (chest turning or bouncing) is not growth', () => {
  const s = scene(2);
  assert.equal(growth(view(s, 1.0), view(s, 1.0, 6, -4)), 1);
});

test('a plain view tells nothing', () => {
  const flat = new Float32Array(W * H).fill(120);
  assert.equal(growth(flat, flat), null);
});

function walk(zoomAt: (t: number) => number, times: number[]) {
  const detector = new LoomingDetector();
  const s = scene(3);
  return times.map((t) => detector.update(view(s, zoomAt(t), 0, 1.5 * Math.sin(9 * t)), t));
}

test('closing in fast fires after a few passes', () => {
  // Walking at 1.2 m/s toward something 2.4 m away: size = 2.4 / (2.4 - 1.2 t).
  const times = Array.from({ length: 10 }, (_, i) => i * 0.125);
  const findings = walk((t) => 2.4 / (2.4 - 1.2 * t), times);
  const fired = findings.filter((f) => f !== null);
  assert.ok(fired.length > 0, 'should warn while closing in');
  assert.equal(findings[3], null); // needs half a second of history first
  assert.equal(fired[fired.length - 1]!.side, 'center');
  assert.ok(fired[fired.length - 1]!.secondsToContact < LOOM_SECONDS);
});

test('something far away does not fire', () => {
  // 8 m away at walking pace: the view grows only ~8% over half a second.
  const times = Array.from({ length: 12 }, (_, i) => i * 0.125);
  assert.ok(walk((t) => 8.0 / (8.0 - 1.2 * t), times).every((f) => f === null));
});

test('standing still does not fire', () => {
  const times = Array.from({ length: 12 }, (_, i) => i * 0.125);
  assert.ok(walk(() => 1, times).every((f) => f === null));
});

test('cheap enough to run on every phone pass', () => {
  const s = scene(4);
  const a = view(s, 1.0);
  const b = view(s, 1.2);
  growth(a, b);
  const runs = 50;
  const t0 = performance.now();
  for (let i = 0; i < runs; i++) growth(a, b);
  const ms = (performance.now() - t0) / runs;
  // Node is several times faster than the phone's JavaScript engine; keep lots of headroom.
  console.log(`looming ${ms.toFixed(2)} ms per frame in Node`);
  assert.ok(ms < 5, `${ms.toFixed(2)} ms per frame in Node`);
});
