// Run with:
//   node --experimental-strip-types --import ./src/lib/obstacle-map/test-resolve.mjs --test src/lib/routing/turns.test.ts
/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { LatLng } from '../obstacle-map/types';
import { parseValhalla } from './services';
import { routeIntro, spokenDistance, TurnGuide } from './turns';
import type { RouteManeuver } from './types';

const M_PER_DEG_LAT = 111_195;
const ORIGIN: LatLng = { lat: 30.2849, lng: -97.7341 };

function at(north: number, east = 0): LatLng {
  return {
    lat: ORIGIN.lat + north / M_PER_DEG_LAT,
    lng: ORIGIN.lng + east / (M_PER_DEG_LAT * Math.cos((ORIGIN.lat * Math.PI) / 180)),
  };
}

/** 100 m north, turn right, 60 m east, arrive. */
const ROUTE = [at(0), at(100), at(100, 60)];
const MANEUVERS: RouteManeuver[] = [
  { alongM: 0, type: 1, instruction: 'Walk north on Guadalupe Street.', speech: 'Walk north on Guadalupe Street.' },
  { alongM: 100, type: 10, instruction: 'Turn right onto 24th Street.', speech: 'Turn right onto 24th Street.' },
  { alongM: 160, type: 4, instruction: 'You have arrived at your destination.', speech: 'You have arrived at your destination.' },
];

function walk(guide: TurnGuide, points: LatLng[], accuracyM = 5): string[] {
  return points.flatMap((p) => guide.update(p, accuracyM).map((s) => s.speech));
}

test('the intro gives length, time and the first instruction', () => {
  assert.equal(
    routeIntro(160, 130, MANEUVERS),
    'Route: 160 metres, about 2 minutes. Walk north on Guadalupe Street.',
  );
  assert.equal(spokenDistance(1234), '1.2 kilometres');
});

test('a walk: warned 30 m before the turn, told at the turn, then arrival', () => {
  const g = new TurnGuide(ROUTE, MANEUVERS);
  const said = walk(g, [at(10), at(50), at(72), at(80), at(92), at(100, 5), at(100, 30), at(100, 52)]);
  assert.deepEqual(said, [
    'In 30 metres, turn right onto 24th Street.',
    'Turn right onto 24th Street.',
    'You have arrived at your destination.',
  ]);
});

test('a poor fix (40 m) says nothing', () => {
  const g = new TurnGuide(ROUTE, MANEUVERS);
  assert.deepEqual(walk(g, [at(75), at(92)], 40), []);
});

test('off the route: said once after two fixes, then "Back on the route."', () => {
  const g = new TurnGuide(ROUTE, MANEUVERS);
  const said = walk(g, [at(20, 40), at(25, 40), at(30, 45), at(35, 3)]);
  assert.deepEqual(said, ['You are off the route.', 'Back on the route.']);
});

test('two turns close together: no advance warning for the second, each said in turn', () => {
  const route = [at(0), at(100), at(100, 8), at(150, 8)];
  const g = new TurnGuide(route, [
    { alongM: 100, type: 10, instruction: 'Turn right.', speech: 'Turn right. Then turn left.' },
    { alongM: 108, type: 15, instruction: 'Turn left.', speech: 'Turn left.' },
  ]);
  const said = walk(g, [at(72), at(92), at(100, 4), at(105, 8)]);
  assert.deepEqual(said, ['In 30 metres, turn right.', 'Turn right. Then turn left.', 'Turn left.']);
});

test('the router\'s maneuvers are placed in metres along the route', () => {
  // Valhalla precision-6 polyline for (0,0) -> (0.001,0) -> (0.001,0.001).
  const shape = encode([[0, 0], [0.001, 0], [0.001, 0.001]]);
  const [route] = parseValhalla({
    trip: {
      summary: { length: 0.22, time: 160 },
      legs: [{
        shape,
        maneuvers: [
          { type: 1, instruction: 'Walk north.', verbal_pre_transition_instruction: 'Walk north. Then turn right.', begin_shape_index: 0 },
          { type: 10, instruction: 'Turn right.', begin_shape_index: 1 },
          { type: 4, instruction: 'You have arrived at your destination.', begin_shape_index: 2 },
        ],
      }],
    },
  });
  assert.equal(route.points.length, 3);
  const m = route.maneuvers ?? [];
  assert.equal(m[0].speech, 'Walk north. Then turn right.');
  assert.equal(m[1].speech, 'Turn right.'); // falls back to the instruction
  assert.ok(Math.abs(m[1].alongM - 111) <= 1, `turn at ${m[1].alongM} m`);
  assert.ok(Math.abs(m[2].alongM - 222) <= 2, `arrive at ${m[2].alongM} m`);
});

/** Google/Valhalla polyline encoding at precision 6, for building a test shape. */
function encode(points: [number, number][]): string {
  let out = '';
  const last = [0, 0];
  for (const p of points) {
    for (let i = 0; i < 2; i++) {
      const v = Math.round(p[i] * 1e6);
      let d = v - last[i];
      last[i] = v;
      d = d < 0 ? ~(d << 1) : d << 1;
      while (d >= 0x20) {
        out += String.fromCharCode((0x20 | (d & 0x1f)) + 63);
        d >>= 5;
      }
      out += String.fromCharCode(d + 63);
    }
  }
  return out;
}
