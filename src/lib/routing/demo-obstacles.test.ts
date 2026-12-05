// Run with:
//   node --experimental-strip-types --import ./src/lib/obstacle-map/test-resolve.mjs --test src/lib/routing/demo-obstacles.test.ts
/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { HOME_TO_CLASS } from '../obstacle-map/placeholder-routes';
import { locateOnRoute, routeLengthM } from '../obstacle-map/rules';
import type { LatLng } from '../obstacle-map/types';
import { APART_M, placeDemoObstacles, withDemoObstacles } from './demo-obstacles';
import { planRoutes } from './planner';
import type { RawRoute, RoutingDeps } from './types';

const T0 = Date.parse('2026-12-01T15:00:00Z');
const START = HOME_TO_CLASS.points[0];
const END = HOME_TO_CLASS.points[HOME_TO_CLASS.points.length - 1];
/** West first, then north: the other way round the block from Home to Class. */
const OTHER_WAY: LatLng[] = [START, { lat: START.lat, lng: END.lng }, END];

function raw(points: LatLng[]): RawRoute {
  const distanceM = routeLengthM(points);
  return { points, distanceM, durationS: distanceM / 1.3 };
}

function deps(answers: RawRoute[][]): RoutingDeps {
  let call = 0;
  return {
    fetchRoutes: async () => answers[Math.min(call++, answers.length - 1)],
    fetchRouteEdges: async () => [],
    obstaclesAlongRoute: async () => [],
  };
}

test('demo obstacles sit on the first route, away from the alternative', () => {
  const demo = placeDemoObstacles([raw(HOME_TO_CLASS.points), raw(OTHER_WAY)], T0);
  assert.equal(demo.length, 3);
  for (const o of demo) {
    assert.ok(locateOnRoute(HOME_TO_CLASS.points, o.location).distanceM < 1);
    assert.ok(locateOnRoute(OTHER_WAY, o.location).distanceM >= APART_M);
    assert.match(o.label, /\(demo\)$/);
  }
});

test('routes that overlap everywhere get one demo obstacle, mid-route, for a detour to avoid', () => {
  const placed = placeDemoObstacles([raw(HOME_TO_CLASS.points), raw(HOME_TO_CLASS.points)], T0);
  assert.equal(placed.length, 1);
  const { alongM } = locateOnRoute(HOME_TO_CLASS.points, placed[0].location);
  const length = routeLengthM(HOME_TO_CLASS.points);
  assert.ok(alongM > length * 0.3 && alongM < length * 0.7, `at ${alongM} of ${length} m`);
});

test('the plan recommends the obstacle-free alternative', async () => {
  const plan = await planRoutes(START, END, withDemoObstacles(deps([[raw(HOME_TO_CLASS.points), raw(OTHER_WAY)]]), T0));
  assert.equal(plan.routes.length, 2);
  assert.equal(plan.routes[0].obstacles.length, 0);
  assert.ok(plan.routes[0].labels.includes('Recommended'));
  assert.ok(plan.routes[0].labels.includes('No reported obstacles'));
  assert.equal(plan.routes[1].obstacles.length, 3);
});

test('with one route, the planner asks for a way around the demo obstacles', async () => {
  const plan = await planRoutes(START, END, withDemoObstacles(deps([[raw(HOME_TO_CLASS.points)], [raw(OTHER_WAY)]]), T0));
  assert.equal(plan.routes[0].obstacles.length, 0);
  assert.ok(plan.routes[0].avoidsObstacles);
});
