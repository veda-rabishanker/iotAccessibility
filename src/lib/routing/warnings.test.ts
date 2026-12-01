// Run with:
//   node --experimental-strip-types --import ./src/lib/obstacle-map/test-resolve.mjs --test src/lib/routing/warnings.test.ts
/// <reference types="node" />
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import type { LatLng, MappedObstacle, RouteObstacle } from '../obstacle-map/types';
import { RouteWarner, sideOfRoute, warningSpeech } from './warnings';

const M_PER_DEG_LAT = 111_195;
const ORIGIN: LatLng = { lat: 30.2849, lng: -97.7341 };

/** A point `north`/`east` metres from the origin. */
function at(north: number, east = 0): LatLng {
  return {
    lat: ORIGIN.lat + north / M_PER_DEG_LAT,
    lng: ORIGIN.lng + east / (M_PER_DEG_LAT * Math.cos((ORIGIN.lat * Math.PI) / 180)),
  };
}

// 200 m north, then 200 m east.
const ROUTE = [at(0), at(200), at(200, 200)];

function obstacle(id: string, location: LatLng, alongM: number, label = 'Pole'): RouteObstacle {
  const o: MappedObstacle = {
    id,
    kind: 'pole',
    label,
    location,
    firstSeen: '2026-12-01T15:00:00Z',
    lastSeen: '2026-12-01T15:00:00Z',
    sightings: 2,
    reporters: 2,
    status: 'confirmed',
    expiresAt: '2026-12-15T15:00:00Z',
  };
  return { obstacle: o, alongM };
}

describe('sideOfRoute', () => {
  test('walking north, east of the line is right and west is left', () => {
    assert.equal(sideOfRoute(ROUTE, at(100, 6)), 'right');
    assert.equal(sideOfRoute(ROUTE, at(100, -6)), 'left');
    assert.equal(sideOfRoute(ROUTE, at(100, 1)), 'ahead');
  });

  test('after the turn east, north of the line is left', () => {
    assert.equal(sideOfRoute(ROUTE, at(206, 100)), 'left');
    assert.equal(sideOfRoute(ROUTE, at(194, 100)), 'right');
  });
});

test('speech names the obstacle and the side, never a distance', () => {
  assert.equal(warningSpeech({ label: 'Low branch' }, 'right'), 'Low branch ahead, on the right.');
  assert.equal(warningSpeech({ label: 'Sidewalk closed' }, 'ahead'), 'Sidewalk closed ahead.');
});

describe('RouteWarner', () => {
  test('warns once, about 30 m before, with the side', () => {
    const warner = new RouteWarner(ROUTE, [obstacle('p', at(100, -5), 100)]);
    assert.deepEqual(warner.update(at(50), 5), []); // 50 m away
    const [w] = warner.update(at(72), 5); // 28 m away
    assert.equal(w.obstacleId, 'p');
    assert.equal(w.speech, 'Pole ahead, on the left.');
    assert.equal(w.aheadM, 28);
    assert.deepEqual(warner.update(at(80), 5), []); // only once
  });

  test('nearest first when two come into range together', () => {
    const warner = new RouteWarner(ROUTE, [obstacle('far', at(125, 6), 125), obstacle('near', at(110), 110)]);
    assert.deepEqual(warner.update(at(96), 5).map((w) => w.obstacleId), ['near', 'far']);
  });

  test('never announces an obstacle already behind the walker', () => {
    const warner = new RouteWarner(ROUTE, [obstacle('behind', at(40), 40)]);
    assert.deepEqual(warner.update(at(60), 5), []); // 20 m past
    assert.deepEqual(warner.update(at(35), 5), []); // GPS jumps back: still not announced
  });

  test('quiet with a poor fix or off the route', () => {
    const warner = new RouteWarner(ROUTE, [obstacle('p', at(100), 100)]);
    assert.deepEqual(warner.update(at(80), 45), []); // 45 m accuracy
    assert.deepEqual(warner.update(at(80, 60), 5), []); // 60 m off the route
    assert.equal(warner.update(at(80), 5).length, 1); // back on: announced
  });

  test('a refreshed list keeps what was announced and adds new reports', () => {
    const warner = new RouteWarner(ROUTE, [obstacle('a', at(100), 100)]);
    assert.equal(warner.update(at(75), 5).length, 1);
    warner.setObstacles([obstacle('a', at(100), 100), obstacle('b', at(200, 20), 220, 'Barrier')]);
    assert.equal(warner.count, 2);
    assert.deepEqual(warner.update(at(85), 5), []);
    assert.deepEqual(warner.update(at(200, 2), 5).map((w) => w.speech), ['Barrier ahead.']);
  });
});
