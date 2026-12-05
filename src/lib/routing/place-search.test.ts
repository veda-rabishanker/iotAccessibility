import assert from 'node:assert/strict';
import test from 'node:test';

import { distanceLabel, parsePlaces, searchUrl } from './place-search';

const here = { lat: 30.2849, lng: -97.7341 };

test('the search is limited to a box around the walker', () => {
  const url = searchUrl(' perry castaneda ', here);
  assert.ok(url.startsWith('https://photon.komoot.io/api/?q=perry%20castaneda&'));
  const bbox = new URL(url).searchParams.get('bbox')!.split(',').map(Number);
  assert.ok(bbox[0] < here.lng && bbox[2] > here.lng && bbox[1] < here.lat && bbox[3] > here.lat);
  assert.ok(bbox[3] - bbox[1] > 0.3 && bbox[3] - bbox[1] < 0.4); // about 40 km tall
});

const reply = {
  features: [
    { geometry: { coordinates: [-97.7292852, 30.2858948] }, properties: { name: 'LBJ Library', street: 'Red River Street', housenumber: '2313', city: 'Austin' } },
    { geometry: { coordinates: [-97.7382081, 30.282757] }, properties: { name: 'Perry-Castañeda Library', street: 'East 21st Street', housenumber: '101', city: 'Austin' } },
    { geometry: { coordinates: [-97.7382500, 30.2827800] }, properties: { name: 'Perry-Castañeda Library', city: 'Austin' } },
    { geometry: { coordinates: [-97.74, 30.29] }, properties: { street: 'Speedway', housenumber: '2400', city: 'Austin' } },
    { geometry: {}, properties: { name: 'No position' } },
    { geometry: { coordinates: [-97.7, 30.3] }, properties: {} },
  ],
};

test('places come nearest first, named, with an address, without repeats', () => {
  const places = parsePlaces(reply, here);
  assert.deepEqual(
    places.map((p) => p.name),
    ['Perry-Castañeda Library', 'LBJ Library', '2400 Speedway'],
  );
  assert.equal(places[0].address, '101 East 21st Street, Austin');
  assert.equal(places[2].address, 'Austin'); // the name already is the street address
  assert.ok(places[0].distanceM > 200 && places[0].distanceM < 500);
});

test('a bad reply is no places', () => {
  assert.deepEqual(parsePlaces(null, here), []);
  assert.deepEqual(parsePlaces({ features: 'x' }, here), []);
});

test('distances read like a maps app', () => {
  assert.equal(distanceLabel(3), '10 m');
  assert.equal(distanceLabel(347), '350 m');
  assert.equal(distanceLabel(1234), '1.2 km');
  assert.equal(distanceLabel(15400), '15 km');
});
