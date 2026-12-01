// Run with: node --experimental-strip-types --test src/lib/obstacle-map/rules.test.ts
/// <reference types="node" />
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  applyConfirm,
  applySighting,
  distanceM,
  type ObstacleRecord,
  pointAlongRoute,
  queryAlongRoute,
  queryInBounds,
  queryNear,
  statusAt,
  toMapped,
  validateSighting,
  // @ts-ignore TS5097: the .ts extension is what lets Node run this file directly.
} from './rules.ts';
import type { LatLng, ObstacleKind, ObstacleSighting } from './types';

const T0 = Date.parse('2026-12-01T15:00:00Z');
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const ORIGIN: LatLng = { lat: 30.2862, lng: -97.742 }; // Guadalupe St by UT Austin
const M_PER_DEG_LAT = 111_195;

/** A point `north` / `east` metres from ORIGIN. */
function at(north: number, east = 0): LatLng {
  return {
    lat: ORIGIN.lat + north / M_PER_DEG_LAT,
    lng: ORIGIN.lng + east / (M_PER_DEG_LAT * Math.cos((ORIGIN.lat * Math.PI) / 180)),
  };
}

function sighting(over: Partial<ObstacleSighting> = {}): ObstacleSighting {
  return {
    kind: 'overhead',
    label: 'Low branch',
    location: ORIGIN,
    accuracyM: 5,
    confidence: 0.9,
    seenAt: new Date(T0).toISOString(),
    deviceId: 'phone-a',
    source: 'camera',
    ...over,
  };
}

/** Feeds sightings through validate + apply, like the fake map does. */
function run(sightings: { s: ObstacleSighting; now?: number }[]) {
  let records: ObstacleRecord[] = [];
  let n = 0;
  const results = sightings.map(({ s, now = T0 }) => {
    assert.equal(validateSighting(s, now), null);
    const r = applySighting(records, s, now, () => `o${++n}`);
    records = r.records;
    return r;
  });
  return { records, results };
}

describe('merging', () => {
  test('two sightings 8 m apart, same kind, become one obstacle', () => {
    const { records, results } = run([{ s: sighting() }, { s: sighting({ location: at(8) }) }]);
    assert.equal(records.length, 1);
    assert.deepEqual(results.map((r) => r.merged), [false, true]);
    assert.equal(records[0].sightings, 2);
  });

  test('15 m apart become two obstacles for a 10 m kind', () => {
    const { records } = run([{ s: sighting() }, { s: sighting({ location: at(15) }) }]);
    assert.equal(records.length, 2);
  });

  test('construction merges up to 25 m', () => {
    const c = { kind: 'construction' as ObstacleKind, label: 'Sidewalk closed' };
    assert.equal(run([{ s: sighting(c) }, { s: sighting({ ...c, location: at(20) }) }]).records.length, 1);
    assert.equal(run([{ s: sighting(c) }, { s: sighting({ ...c, location: at(30) }) }]).records.length, 2);
  });

  test('different kinds at the same spot stay separate', () => {
    const { records } = run([{ s: sighting() }, { s: sighting({ kind: 'pole', label: 'Pole' }) }]);
    assert.equal(records.length, 2);
  });

  test('merged location is the accuracy-weighted average', () => {
    // 4 m fix at 0 m, 8 m fix at 8 m north: weights 1/16 and 1/64, so 8 * (1/64) / (5/64) = 1.6 m north.
    const { records } = run([
      { s: sighting({ accuracyM: 4 }) },
      { s: sighting({ accuracyM: 8, location: at(8) }) },
    ]);
    const o = toMapped(records[0], T0);
    assert.ok(Math.abs(distanceM(ORIGIN, o.location) - 1.6) < 0.05);
  });

  test('a sighting joins the nearest of two candidates', () => {
    const { records, results } = run([
      { s: sighting() },
      { s: sighting({ location: at(12) }) },
      { s: sighting({ location: at(7) }) }, // 7 m from first, 5 m from second
    ]);
    assert.equal(records.length, 2);
    assert.equal(results[2].obstacleId, 'o2');
  });

  test('a sighting near an expired obstacle starts a new one', () => {
    const { records } = run([
      { s: sighting() },
      { s: sighting({ seenAt: new Date(T0 + 4 * DAY).toISOString() }), now: T0 + 4 * DAY },
    ]);
    assert.equal(records.length, 2);
    assert.equal(statusAt(records[0], T0 + 4 * DAY), 'expired');
  });
});

describe('confirmation', () => {
  test('the same device reporting twice stays unconfirmed', () => {
    const { records } = run([{ s: sighting() }, { s: sighting({ location: at(2) }) }]);
    const o = toMapped(records[0], T0);
    assert.equal(o.status, 'unconfirmed');
    assert.equal(o.sightings, 2);
    assert.equal(o.reporters, 1);
  });

  test('a second device makes it confirmed', () => {
    const { records } = run([{ s: sighting() }, { s: sighting({ deviceId: 'phone-b' }) }]);
    assert.equal(toMapped(records[0], T0).status, 'confirmed');
  });

  test('confirm(true) from a second device also confirms it', () => {
    const { records } = run([{ s: sighting() }]);
    const after = applyConfirm(records, 'o1', true, 'phone-b', T0 + MIN).records;
    assert.equal(statusAt(after[0], T0 + MIN), 'confirmed');
  });
});

describe('expiry', () => {
  function expiresAfter(kind: ObstacleKind, devices: string[]) {
    const { records } = run(devices.map((deviceId) => ({ s: sighting({ kind, deviceId }) })));
    return Date.parse(toMapped(records[0], T0).expiresAt) - T0;
  }

  test('confirmed obstacles live for their kind', () => {
    assert.equal(expiresAfter('blocked-sidewalk', ['a', 'b']), 1 * DAY);
    assert.equal(expiresAfter('barrier', ['a', 'b']), 14 * DAY);
    assert.equal(expiresAfter('construction', ['a', 'b']), 14 * DAY);
    assert.equal(expiresAfter('overhead', ['a', 'b']), 60 * DAY);
    assert.equal(expiresAfter('pole', ['a', 'b']), 60 * DAY);
    assert.equal(expiresAfter('surface', ['a', 'b']), 60 * DAY);
    assert.equal(expiresAfter('other', ['a', 'b']), 60 * DAY);
  });

  test('unconfirmed obstacles are capped at 3 days', () => {
    assert.equal(expiresAfter('overhead', ['a']), 3 * DAY);
    assert.equal(expiresAfter('construction', ['a']), 3 * DAY);
    assert.equal(expiresAfter('blocked-sidewalk', ['a']), 1 * DAY); // already shorter
  });

  test('status flips to expired at expiresAt and it disappears from queries', () => {
    const { records } = run([{ s: sighting() }]);
    assert.equal(statusAt(records[0], T0 + 3 * DAY - 1), 'unconfirmed');
    assert.equal(statusAt(records[0], T0 + 3 * DAY), 'expired');
    assert.equal(queryNear(records, ORIGIN, 100, T0 + 3 * DAY).length, 0);
  });

  test('a new sighting pushes expiry forward', () => {
    const { records } = run([
      { s: sighting() },
      { s: sighting({ seenAt: new Date(T0 + 2 * DAY).toISOString() }), now: T0 + 2 * DAY },
    ]);
    assert.equal(Date.parse(toMapped(records[0], T0).expiresAt), T0 + 5 * DAY);
  });

  test('confirm(true) pushes expiry forward', () => {
    const { records } = run([{ s: sighting() }, { s: sighting({ deviceId: 'b' }) }]);
    const after = applyConfirm(records, 'o1', true, 'c', T0 + 10 * DAY).records;
    assert.equal(Date.parse(toMapped(after[0], T0 + 10 * DAY).expiresAt), T0 + 70 * DAY);
  });

  test('confirm on an expired obstacle does nothing', () => {
    const { records } = run([{ s: sighting() }]);
    const after = applyConfirm(records, 'o1', true, 'b', T0 + 4 * DAY);
    assert.equal(after.found, true);
    assert.equal(statusAt(after.records[0], T0 + 4 * DAY), 'expired');
  });
});

describe('resolving', () => {
  test('two confirm(false) from different devices resolve it', () => {
    let { records } = run([{ s: sighting() }, { s: sighting({ deviceId: 'b' }) }]);
    records = applyConfirm(records, 'o1', false, 'c', T0 + HOUR).records;
    assert.equal(statusAt(records[0], T0 + HOUR), 'confirmed');
    records = applyConfirm(records, 'o1', false, 'd', T0 + 2 * HOUR).records;
    assert.equal(statusAt(records[0], T0 + 2 * HOUR), 'resolved');
    assert.equal(queryNear(records, ORIGIN, 100, T0 + 2 * HOUR).length, 0);
  });

  test('a phone clock running fast cannot push "last seen" past the server clock', () => {
    // Two phones 5 minutes fast (allowed: up to 10 minutes ahead), then two denials 1 s later.
    const fast = new Date(T0 + 5 * MIN).toISOString();
    let { records } = run([
      { s: sighting({ seenAt: fast }), now: T0 },
      { s: sighting({ seenAt: fast, deviceId: 'b' }), now: T0 },
    ]);
    assert.equal(records[0].lastSeenMs, T0);
    records = applyConfirm(records, 'o1', false, 'c', T0 + 1000).records;
    records = applyConfirm(records, 'o1', false, 'd', T0 + 1000).records;
    assert.equal(statusAt(records[0], T0 + 1000), 'resolved');
  });

  test('the same device saying false twice does not resolve it', () => {
    let { records } = run([{ s: sighting() }]);
    records = applyConfirm(records, 'o1', false, 'c', T0 + HOUR).records;
    records = applyConfirm(records, 'o1', false, 'c', T0 + 2 * HOUR).records;
    assert.equal(statusAt(records[0], T0 + 2 * HOUR), 'unconfirmed');
  });

  test('a new sighting after it was resolved reopens it', () => {
    let { records } = run([{ s: sighting() }]);
    records = applyConfirm(records, 'o1', false, 'c', T0 + HOUR).records;
    records = applyConfirm(records, 'o1', false, 'd', T0 + HOUR).records;
    assert.equal(statusAt(records[0], T0 + HOUR), 'resolved');

    const now = T0 + 2 * HOUR;
    const r = applySighting(records, sighting({ seenAt: new Date(now).toISOString(), deviceId: 'e' }), now, () => 'new');
    assert.equal(r.merged, true);
    assert.equal(r.obstacleId, 'o1');
    assert.equal(statusAt(r.records[0], now), 'confirmed');
  });

  test('denials older than the last sighting do not count', () => {
    let { records } = run([{ s: sighting() }]);
    records = applyConfirm(records, 'o1', false, 'c', T0 + HOUR).records;
    const later = T0 + 2 * HOUR;
    records = applySighting(records, sighting({ seenAt: new Date(later).toISOString() }), later, () => 'x').records;
    records = applyConfirm(records, 'o1', false, 'd', later + MIN).records;
    assert.equal(statusAt(records[0], later + MIN), 'unconfirmed');
  });
});

describe('rejecting reports', () => {
  test('accepts a good report', () => {
    assert.equal(validateSighting(sighting(), T0), null);
  });
  test('bad accuracy', () => {
    assert.equal(validateSighting(sighting({ accuracyM: 31 }), T0), 'accuracy');
    assert.equal(validateSighting(sighting({ accuracyM: 30 }), T0), null);
  });
  test('low confidence', () => {
    assert.equal(validateSighting(sighting({ confidence: 0.49 }), T0), 'confidence');
    assert.equal(validateSighting(sighting({ confidence: 0.5 }), T0), null);
  });
  test('bad time', () => {
    const iso = (ms: number) => new Date(ms).toISOString();
    assert.equal(validateSighting(sighting({ seenAt: iso(T0 + 11 * MIN) }), T0), 'time');
    assert.equal(validateSighting(sighting({ seenAt: iso(T0 + 9 * MIN) }), T0), null);
    assert.equal(validateSighting(sighting({ seenAt: iso(T0 - 25 * HOUR) }), T0), 'time');
    assert.equal(validateSighting(sighting({ seenAt: iso(T0 - 23 * HOUR) }), T0), null);
    assert.equal(validateSighting(sighting({ seenAt: 'yesterday' }), T0), 'time');
  });
  test('malformed reports', () => {
    assert.equal(validateSighting(sighting({ location: { lat: 91, lng: 0 } }), T0), 'invalid');
    assert.equal(validateSighting(sighting({ label: '  ' }), T0), 'invalid');
    assert.equal(validateSighting(sighting({ deviceId: '' }), T0), 'invalid');
    assert.equal(validateSighting(sighting({ kind: 'car' as ObstacleKind }), T0), 'invalid');
  });
});

describe('queries', () => {
  test('obstaclesNear returns nearest first within the radius', () => {
    const { records } = run([
      { s: sighting({ location: at(300) }) },
      { s: sighting({ location: at(50) }) },
      { s: sighting({ location: at(900) }) },
    ]);
    const near = queryNear(records, ORIGIN, 500, T0);
    assert.deepEqual(near.map((o) => o.id), ['o2', 'o1']);
  });

  test('obstaclesInBounds filters by box', () => {
    const { records } = run([{ s: sighting({ location: at(0) }) }, { s: sighting({ location: at(500) }) }]);
    const box = { south: ORIGIN.lat - 0.001, north: ORIGIN.lat + 0.001, west: ORIGIN.lng - 0.001, east: ORIGIN.lng + 0.001 };
    assert.deepEqual(queryInBounds(records, box, T0).map((o) => o.id), ['o1']);
  });

  test('unconfirmed obstacles are returned but marked', () => {
    const { records } = run([{ s: sighting() }]);
    assert.equal(queryNear(records, ORIGIN, 10, T0)[0].status, 'unconfirmed');
  });

  // An L-shaped route: 400 m north, then 300 m east.
  const route = [at(0), at(400), at(400, 300)];

  test('obstaclesAlongRoute returns route order with distance along the route', () => {
    const { records } = run([
      { s: sighting({ location: at(400, 200) }) }, // on the second leg, ~600 m along
      { s: sighting({ location: at(100, 5) }) }, // 5 m off the first leg, ~100 m along
      { s: sighting({ location: at(300, -8) }) }, // 8 m off, ~300 m along
    ]);
    const along = queryAlongRoute(records, route, 15, T0);
    assert.deepEqual(along.map((a) => a.obstacle.id), ['o2', 'o3', 'o1']);
    const expected = [100, 300, 600];
    along.forEach((a, i) => assert.ok(Math.abs(a.alongM - expected[i]) < 2, `alongM ${a.alongM} vs ${expected[i]}`));
  });

  test('obstaclesAlongRoute skips obstacles outside the corridor', () => {
    const { records } = run([
      { s: sighting({ location: at(200, 40) }) }, // 40 m off the first leg
      { s: sighting({ location: at(450, 150) }) }, // 50 m past the second leg
      { s: sighting({ location: at(-30) }) }, // 30 m before the start
    ]);
    assert.equal(queryAlongRoute(records, route, 20, T0).length, 0);
  });

  test('pointAlongRoute and obstaclesAlongRoute agree', () => {
    const p = pointAlongRoute(route, 520);
    const { records } = run([{ s: sighting({ location: p }) }]);
    const [hit] = queryAlongRoute(records, route, 5, T0);
    assert.ok(Math.abs(hit.alongM - 520) < 1);
  });

  test('empty route returns nothing', () => {
    const { records } = run([{ s: sighting() }]);
    assert.deepEqual(queryAlongRoute(records, [], 50, T0), []);
  });
});
