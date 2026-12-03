// Same cases as computer-vision/detector/corridor_test.py. Run with the detector tests:
//   node --experimental-strip-types --import ./src/lib/obstacle-map/test-resolve.mjs --test src/lib/detector/*.test.ts
/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { analyse, confirm, INITIAL_CONFIRM, type DepthMap } from './corridor';
import type { DepthFinding } from './policy';
import type { Box } from './types';

const H = 120;
const W = 160;

type Grid = Float64Array;

function grid(fill = 0): Grid {
  return new Float64Array(H * W).fill(fill);
}

/** numpy-style `g[y0:y1, x0:x1] = f(old)`. */
function paint(g: Grid, y0: number, y1: number, x0: number, x1: number, f: (old: number) => number): Grid {
  for (let y = y0; y < Math.min(y1, H); y++) for (let x = x0; x < Math.min(x1, W); x++) g[y * W + x] = f(g[y * W + x]);
  return g;
}

/** Open walkway: nearest at the bottom, receding smoothly toward the horizon. */
function groundRamp(): Grid {
  const g = grid();
  for (let y = 0; y < H; y++) {
    const row = y / (H - 1); // np.linspace(0, 1, H)
    const ramp = row > 0.4 ? (row - 0.4) / 0.6 : 0;
    for (let x = 0; x < W; x++) g[y * W + x] = 0.05 + 0.95 * ramp;
  }
  return g;
}

const map = (g: Grid): DepthMap => ({ data: g, width: W, height: H });
const scaled = (g: Grid, k: number): Grid => g.map((v) => v * k);

function box(className: string, x0: number, y0: number, x1: number, y1: number): Box {
  return { className, rank: 2, confidence: 0.9, x0, y0, x1, y1, mover: className === 'person' };
}

test('open walkway has no finding', () => {
  assert.equal(analyse(map(groundRamp()), [], W, H), null);
});

test('a close thing at head height in the corridor', () => {
  const depth = paint(scaled(groundRamp(), 0.6), 5, 45, 55, 105, () => 1);
  assert.equal(analyse(map(depth), [], W, H)?.kind, 'head');
});

test('a wall as near as the floor is not head height', () => {
  const depth = paint(groundRamp(), 5, 45, 55, 105, () => 0.95);
  assert.equal(analyse(map(depth), [], W, H), null);
});

test('a camera lying on a desk is not head height', () => {
  const depth = grid(0.55);
  paint(depth, 90, H, 0, W, () => 1);
  paint(depth, 10, 60, 40, 120, () => 0.8);
  const finding = analyse(map(depth), [], W, H);
  assert.ok(finding === null || finding.kind !== 'head');
});

test('a head-height thing inside a detector box is explained', () => {
  const depth = paint(scaled(groundRamp(), 0.6), 5, 45, 55, 105, () => 1);
  assert.equal(analyse(map(depth), [box('person', 50, 0, 110, 50)], W, H), null);
});

test('ground falling away is a drop', () => {
  const depth = paint(groundRamp(), 0, 84, 0, W, (old) => Math.min(old, 0.12));
  assert.equal(analyse(map(depth), [], W, H)?.kind, 'drop');
});

test('an object standing on the ground is path, not drop', () => {
  const depth = paint(groundRamp(), 55, 95, 55, 105, () => 1);
  assert.equal(analyse(map(depth), [], W, H)?.kind, 'path');
});

test('an object in the path explained by a detector box is quiet', () => {
  const depth = paint(groundRamp(), 55, 95, 55, 105, () => 1);
  assert.equal(analyse(map(depth), [box('pole', 50, 50, 110, 100)], W, H), null);
});

test('a flat map is quiet', () => {
  assert.equal(analyse(map(grid(0.5)), [], W, H), null);
});

test('boxes are scaled from frame pixels to the map', () => {
  const depth = paint(scaled(groundRamp(), 0.6), 5, 45, 55, 105, () => 1);
  assert.equal(analyse(map(depth), [box('person', 200, 0, 440, 200)], 640, 480), null);
});

test('confirm needs three passes of the same kind', () => {
  const head: DepthFinding = { kind: 'head', strength: 0.5 };
  const drop: DepthFinding = { kind: 'drop', strength: 0.5 };
  let [out, state] = confirm(head, INITIAL_CONFIRM);
  assert.equal(out, null);
  [out, state] = confirm(head, state);
  assert.equal(out, null);
  [out, state] = confirm(head, state);
  assert.equal(out, head);
  [out, state] = confirm(drop, state);
  assert.equal(out, null);
  [out, state] = confirm(null, state);
  assert.equal(out, null);
  assert.deepEqual(state, INITIAL_CONFIRM);
});

test('ground hidden by a detected person gives no depth finding', () => {
  const depth = grid(0.1);
  paint(depth, 30, H, 30, 130, () => 0.9);
  assert.equal(analyse(map(depth), [box('person', 30, 30, 130, 120)], W, H), null);
});

test('depth colours go from dark (far) to bright (near)', async () => {
  const { depthToRgba } = await import('./corridor');
  const data = new Float64Array(100).map((_, i) => i / 99);
  const rgba = depthToRgba({ data, width: 10, height: 10 });
  assert.equal(rgba.length, 400);
  const brightness = (i: number) => rgba[4 * i] + rgba[4 * i + 1] + rgba[4 * i + 2];
  assert.ok(brightness(99) > brightness(50) && brightness(50) > brightness(0));
  assert.equal(rgba[3], 255);
});
