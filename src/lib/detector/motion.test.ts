// Same cases as computer-vision/detector/motion_test.py, plus the same numbers as the Python
// for a formula texture both languages can draw exactly. Run with the detector tests:
//   node --experimental-strip-types --import ./src/lib/obstacle-map/test-resolve.mjs --test src/lib/detector/*.test.ts
/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { estimateShift, prepare, THUMB, viewDiff } from './motion';

const [W, H] = THUMB;

/** The texture as seen with its content moved by (dx, dy) cells (fractions allowed). */
function texture(dx: number, dy: number): Float32Array {
  const out = new Float32Array(W * H);
  for (let yy = 0; yy < H; yy++) {
    for (let xx = 0; xx < W; xx++) {
      const x = xx - dx;
      const y = yy - dy;
      out[yy * W + xx] =
        128 + 50 * Math.sin(0.37 * x + 0.21 * y) + 30 * Math.cos(0.23 * x - 0.41 * y) + 20 * Math.sin((0.05 * x * y) / 8);
    }
  }
  return out;
}

test('matches the Python numbers (motion.py) for the formula texture', () => {
  const base = prepare(texture(0, 0));
  // [content shift in cells, Python's estimate_shift for a 640x480 frame]
  const cases: [[number, number], [number, number]][] = [
    [[0, 0], [0, 0]],
    [[2, 0], [20.0015, -0.001]],
    [[-3.5, 1], [-34.9802, 8.5492]],
    [[5.25, -2.5], [50.3468, -23.3243]],
    [[-7, 4], [-70.0005, 39.9852]],
  ];
  for (const [[dx, dy], [px, py]] of cases) {
    const [sx, sy] = estimateShift(base, prepare(texture(dx, dy)), 640, 480);
    assert.ok(Math.abs(sx - px) < 0.05 && Math.abs(sy - py) < 0.05, `${dx},${dy}: ${sx},${sy} vs ${px},${py}`);
  }
});

test('still view is no shift', () => {
  const a = prepare(texture(0, 0));
  assert.deepEqual(estimateShift(a, prepare(texture(0, 0)), 640, 480), [0, 0]);
});

test('brightness change alone is not motion', () => {
  const brighter = texture(0, 0).map((v) => v + 40);
  assert.deepEqual(estimateShift(prepare(texture(0, 0)), prepare(brighter), 640, 480), [0, 0]);
});

test('featureless view is no shift', () => {
  const flat = prepare(new Float32Array(W * H).fill(120));
  assert.deepEqual(estimateShift(flat, prepare(new Float32Array(W * H).fill(120)), 640, 480), [0, 0]);
});

test('shift scales with frame size', () => {
  const [sx] = estimateShift(prepare(texture(0, 0)), prepare(texture(4, 0)), 320, 240);
  assert.ok(Math.abs(sx - 20) <= 1, String(sx));
});

test('view difference is the mean absolute difference', () => {
  assert.equal(viewDiff([0, 10, 20], [2, 10, 14]), 8 / 3);
  assert.equal(viewDiff([], []), Infinity);
});
