// Run with:
//   node --experimental-strip-types --import ./src/lib/obstacle-map/test-resolve.mjs --test src/lib/routing/route-drawing.test.ts
/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { HOME_TO_CLASS } from '../obstacle-map/placeholder-routes';
import { layoutRoutes } from './route-drawing';

test('north is up and the route fits inside the padding', () => {
  const layout = layoutRoutes([HOME_TO_CLASS.points], 300, 200, 20);
  const [start, turn, end] = HOME_TO_CLASS.points.map(layout.project);
  assert.ok(turn.y < start.y, 'going north moves up');
  assert.ok(end.x < turn.x, 'going west moves left');
  for (const p of [start, turn, end]) {
    assert.ok(p.x >= 19.9 && p.x <= 280.1 && p.y >= 19.9 && p.y <= 180.1);
  }
});

test('segments keep the real turn: north leg vertical, west leg horizontal', () => {
  const layout = layoutRoutes([HOME_TO_CLASS.points], 300, 200, 20);
  const [north, west] = layout.segments(HOME_TO_CLASS.points);
  assert.ok(Math.abs(Math.abs(north.angleDeg) - 90) < 1);
  assert.ok(Math.abs(Math.abs(west.angleDeg) - 180) < 1);
  const a = layout.project(HOME_TO_CLASS.points[0]);
  const b = layout.project(HOME_TO_CLASS.points[1]);
  assert.ok(Math.abs(north.length - Math.hypot(b.x - a.x, b.y - a.y)) < 1e-6);
  assert.ok(Math.abs(north.left + north.length / 2 - (a.x + b.x) / 2) < 1e-6);
});
