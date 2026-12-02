// Run with:
//   node --experimental-strip-types --import ./src/lib/obstacle-map/test-resolve.mjs --test src/lib/routing/crossing-announce.test.ts
/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { LatLng } from '../obstacle-map/types';
import { CrossingAnnouncer } from './crossing-announce';
import type { RouteCrossing } from './types';

const M_PER_DEG_LAT = 111_195;
const ORIGIN: LatLng = { lat: 30.2849, lng: -97.7341 };

function at(north: number, east = 0): LatLng {
  return {
    lat: ORIGIN.lat + north / M_PER_DEG_LAT,
    lng: ORIGIN.lng + east / (M_PER_DEG_LAT * Math.cos((ORIGIN.lat * Math.PI) / 180)),
  };
}

/** A straight 200 m route north, crossing a street from 100 m to 115 m. */
const ROUTE = [at(0), at(200)];
const CROSSING: RouteCrossing = { start: at(100), end: at(115), alongM: 100, lengthM: 15, bearingDeg: 0, kind: 'traffic-signals' };

test('"Crossing ahead" waits until 25 m before the kerb, not 30 m as the crow flies', () => {
  const a = new CrossingAnnouncer(ROUTE, [CROSSING]);
  assert.deepEqual(a.update(at(72), 5, false), []); // 28 m to go
  const said = a.update(at(76), 5, false);
  assert.equal(said.length, 1);
  assert.equal(said[0].kind, 'ahead');
  assert.equal(said[0].speech, 'Crossing ahead, with traffic lights.');
  assert.deepEqual(a.update(at(80), 5, false), []); // once only
});

test('a poor fix (20 m) never says "Crossing ahead"', () => {
  const a = new CrossingAnnouncer(ROUTE, [CROSSING]);
  for (let n = 60; n <= 100; n += 4) assert.deepEqual(a.update(at(n), 20, false), []);
});

test('stopping at the kerb says "At the crossing", even when GPS was too poor for "ahead"', () => {
  const a = new CrossingAnnouncer(ROUTE, [CROSSING]);
  a.update(at(80), 20, false);
  const said = a.update(at(94), 20, true); // 6 m short, 20 m accuracy: within 30 m
  assert.equal(said.length, 1);
  assert.equal(said[0].kind, 'at');
  assert.equal(said[0].speech, 'At the crossing, with traffic lights.');
  assert.deepEqual(a.update(at(95), 20, true), []);
});

test('stopping far from the kerb (a shop door) says nothing', () => {
  const a = new CrossingAnnouncer(ROUTE, [CROSSING]);
  assert.deepEqual(a.update(at(60), 5, true), []);
});

test('a walker on a parallel street 50 m away hears nothing', () => {
  const a = new CrossingAnnouncer(ROUTE, [CROSSING]);
  assert.deepEqual(a.update(at(90, 50), 5, false), []);
  assert.deepEqual(a.update(at(100, 50), 5, true), []);
});

test('after crossing, the next crossing is the one tracked', () => {
  const second: RouteCrossing = { ...CROSSING, start: at(180), end: at(190), alongM: 180, lengthM: 10, kind: 'marked' };
  const a = new CrossingAnnouncer(ROUTE, [CROSSING, second]);
  a.update(at(140), 5, false);
  assert.equal(a.next?.crossing.alongM, 180);
  const said = a.update(at(160), 5, false);
  assert.equal(said[0]?.speech, 'Crossing ahead, marked crosswalk.');
});

test('back-to-back crossings: stopping at the second kerb right after the first still announces it', () => {
  // First crossing 100-115 m, second starts 5 m later at 120 m (a corner or a median).
  const second: RouteCrossing = { ...CROSSING, start: at(120), end: at(135), alongM: 120, lengthM: 15, kind: 'marked' };
  const a = new CrossingAnnouncer(ROUTE, [CROSSING, second]);
  assert.equal(a.update(at(98), 8, true)[0]?.kind, 'at'); // at the first kerb
  a.update(at(108), 8, false); // crossing it
  const said = a.update(at(118), 8, true); // stopped at the second kerb
  assert.equal(said.length, 1, JSON.stringify(said));
  assert.equal(said[0].speech, 'At the crossing, marked crosswalk.');
  assert.equal(said[0].crossing.alongM, 120);
});
