// Behaviour every ObstacleMap must have, run against the fake and against a live database.
// Uses real time and a fresh random spot each run, so it works on a database that already
// has data. Expiry needs a controllable clock, so it is covered in rules.test.ts instead.
/// <reference types="node" />
import assert from 'node:assert/strict';
import { before, describe, test } from 'node:test';

import type { LatLng, ObstacleKind, ObstacleMap, ObstacleSighting } from './types';

const M_PER_DEG_LAT = 111_195;

export function runObstacleMapContract(name: string, makeMap: () => ObstacleMap | Promise<ObstacleMap>) {
  describe(`ObstacleMap contract: ${name}`, () => {
    let map: ObstacleMap;
    // Somewhere in the open Atlantic, far from any real report, different every run.
    const base: LatLng = { lat: 10 + Math.random() * 20, lng: -40 + Math.random() * 10 };
    let nextSpot = 0;

    /** A fresh 2 km-apart spot for each test, then points `north`/`east` metres from it. */
    function spot() {
      const n = nextSpot++;
      const origin = { lat: base.lat + (n * 2000) / M_PER_DEG_LAT, lng: base.lng };
      const at = (north: number, east = 0): LatLng => ({
        lat: origin.lat + north / M_PER_DEG_LAT,
        lng: origin.lng + east / (M_PER_DEG_LAT * Math.cos((origin.lat * Math.PI) / 180)),
      });
      const device = (d: string) => `contract-${n}-${d}-${Math.random().toString(36).slice(2, 8)}`;
      return { origin, at, device };
    }

    function sighting(over: Partial<ObstacleSighting> & { location: LatLng; deviceId: string }): ObstacleSighting {
      return {
        kind: 'overhead',
        label: 'Low branch',
        accuracyM: 5,
        confidence: 0.9,
        seenAt: new Date().toISOString(),
        source: 'manual',
        ...over,
      };
    }

    const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

    before(async () => {
      map = await makeMap();
    });

    test('8 m apart merges, 15 m apart does not (10 m kinds)', async () => {
      const { at, device } = spot();
      const a = device('a');
      const first = await map.reportSighting(sighting({ location: at(0), deviceId: a }));
      const close = await map.reportSighting(sighting({ location: at(8), deviceId: a }));
      assert.equal(first.merged, false);
      assert.deepEqual(close, { obstacleId: first.obstacleId, merged: true });

      const { at: at2 } = spot();
      const p = await map.reportSighting(sighting({ location: at2(0), deviceId: a }));
      const far = await map.reportSighting(sighting({ location: at2(15), deviceId: a }));
      assert.equal(far.merged, false);
      assert.notEqual(far.obstacleId, p.obstacleId);
    });

    test('different kinds at the same spot stay separate', async () => {
      const { at, device } = spot();
      const one = await map.reportSighting(sighting({ location: at(0), deviceId: device('a') }));
      const two = await map.reportSighting(
        sighting({ location: at(0), deviceId: device('a'), kind: 'pole' as ObstacleKind, label: 'Pole' }),
      );
      assert.notEqual(one.obstacleId, two.obstacleId);
    });

    test('one device stays unconfirmed; a second confirms; place is kept', async () => {
      const { origin, at, device } = spot();
      const a = device('a');
      await map.reportSighting(sighting({ location: at(0), deviceId: a, place: 'Test Street' }));
      await map.reportSighting(sighting({ location: at(2), deviceId: a }));
      let [o] = await map.obstaclesNear(origin, 50);
      assert.equal(o.status, 'unconfirmed');
      assert.equal(o.sightings, 2);
      assert.equal(o.reporters, 1);
      assert.equal(o.place, 'Test Street');

      await map.reportSighting(sighting({ location: at(1), deviceId: device('b') }));
      [o] = await map.obstaclesNear(origin, 50);
      assert.equal(o.status, 'confirmed');
      assert.equal(o.reporters, 2);
    });

    test('confirm(true) from another device confirms', async () => {
      const { origin, at, device } = spot();
      const { obstacleId } = await map.reportSighting(sighting({ location: at(0), deviceId: device('a') }));
      await map.confirm(obstacleId, true, device('b'));
      const [o] = await map.obstaclesNear(origin, 50);
      assert.equal(o.status, 'confirmed');
    });

    test('two "not there" from different devices resolve it; a new sighting reopens it', async () => {
      const { origin, at, device } = spot();
      const { obstacleId } = await map.reportSighting(sighting({ location: at(0), deviceId: device('a') }));
      await pause(20);
      await map.confirm(obstacleId, false, device('c'));
      assert.equal((await map.obstaclesNear(origin, 50)).length, 1);
      await map.confirm(obstacleId, false, device('d'));
      assert.equal((await map.obstaclesNear(origin, 50)).length, 0);

      await pause(20);
      const again = await map.reportSighting(sighting({ location: at(1), deviceId: device('e') }));
      assert.deepEqual(again, { obstacleId, merged: true });
      assert.equal((await map.obstaclesNear(origin, 50))[0]?.id, obstacleId);
    });

    test('rejects bad reports', async () => {
      const { at, device } = spot();
      const ok = { location: at(0), deviceId: device('a') };
      const reasonOf = async (s: ObstacleSighting) => {
        try {
          await map.reportSighting(s);
          return 'accepted';
        } catch (e) {
          return (e as { reason?: string }).reason ?? 'other error';
        }
      };
      assert.equal(await reasonOf(sighting({ ...ok, accuracyM: 31 })), 'accuracy');
      assert.equal(await reasonOf(sighting({ ...ok, confidence: 0.4 })), 'confidence');
      assert.equal(await reasonOf(sighting({ ...ok, seenAt: new Date(Date.now() + 11 * 60_000).toISOString() })), 'time');
      assert.equal(await reasonOf(sighting({ ...ok, seenAt: new Date(Date.now() - 25 * 3600_000).toISOString() })), 'time');
      assert.equal(await reasonOf(sighting({ ...ok, kind: 'car' as ObstacleKind })), 'invalid');
    });

    test('obstaclesNear is nearest first and respects the radius', async () => {
      const { origin, at, device } = spot();
      const a = device('a');
      const far = await map.reportSighting(sighting({ location: at(300), deviceId: a }));
      const near = await map.reportSighting(sighting({ location: at(50), deviceId: a }));
      await map.reportSighting(sighting({ location: at(900), deviceId: a }));
      const ids = (await map.obstaclesNear(origin, 500)).map((o) => o.id);
      assert.deepEqual(ids, [near.obstacleId, far.obstacleId]);
    });

    test('obstaclesInBounds returns what is inside the box', async () => {
      const { origin, at, device } = spot();
      const a = device('a');
      const inside = await map.reportSighting(sighting({ location: at(0), deviceId: a }));
      await map.reportSighting(sighting({ location: at(500), deviceId: a }));
      const d = 0.001;
      const box = { south: origin.lat - d, north: origin.lat + d, west: origin.lng - d, east: origin.lng + d };
      assert.deepEqual((await map.obstaclesInBounds(box)).map((o) => o.id), [inside.obstacleId]);
    });

    test('obstaclesAlongRoute is in route order with metres along, and skips the corridor outside', async () => {
      const { at, device } = spot();
      const a = device('a');
      const route = [at(0), at(400), at(400, 300)]; // 400 m north, then 300 m east
      const third = await map.reportSighting(sighting({ location: at(400, 200), deviceId: a }));
      const first = await map.reportSighting(sighting({ location: at(100, 5), deviceId: a }));
      const second = await map.reportSighting(sighting({ location: at(300, -8), deviceId: a }));
      await map.reportSighting(sighting({ location: at(200, 40), deviceId: a })); // 40 m off
      await map.reportSighting(sighting({ location: at(-30), deviceId: a })); // before the start

      const along = await map.obstaclesAlongRoute(route, 15);
      assert.deepEqual(
        along.map((x) => x.obstacle.id),
        [first.obstacleId, second.obstacleId, third.obstacleId],
      );
      [100, 300, 600].forEach((m, i) =>
        assert.ok(Math.abs(along[i].alongM - m) < 3, `alongM ${along[i].alongM} should be about ${m}`),
      );
    });
  });
}
