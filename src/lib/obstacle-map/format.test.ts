// Run with: node --experimental-strip-types --import ./src/lib/obstacle-map/test-resolve.mjs --test src/lib/obstacle-map/format.test.ts
/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { agoShort, distanceShort, distanceSpoken, obstacleDetail, obstacleSpoken, obstacleTitle } from './format';
import type { MappedObstacle } from './types';

const NOW = Date.parse('2026-12-01T15:00:00Z');
const branch: MappedObstacle = {
  id: 'x',
  kind: 'overhead',
  label: 'Low branch',
  place: 'Maple Street',
  location: { lat: 30.28, lng: -97.74 },
  firstSeen: new Date(NOW - 20 * 60_000).toISOString(),
  lastSeen: new Date(NOW - 12 * 60_000).toISOString(),
  sightings: 2,
  reporters: 2,
  status: 'confirmed',
  expiresAt: new Date(NOW + 60 * 86_400_000).toISOString(),
};

test('spoken label matches the spec example', () => {
  assert.equal(obstacleSpoken(branch, NOW), 'Low branch, Maple Street, confirmed, seen 12 minutes ago.');
});

test('on-screen title and detail', () => {
  assert.equal(obstacleTitle(branch), 'Overhead: low branch');
  assert.equal(obstacleDetail(branch, NOW), 'Maple St · confirmed · 12 min ago');
});

test('unconfirmed wording', () => {
  const once = { ...branch, status: 'unconfirmed' as const, sightings: 1, reporters: 1 };
  assert.equal(obstacleSpoken(once, NOW), 'Low branch, Maple Street, reported once, seen 12 minutes ago.');
});

test('times and distances', () => {
  assert.equal(agoShort(new Date(NOW - 60 * 60_000).toISOString(), NOW), '1 h ago');
  assert.equal(distanceShort(160), '0.1 mi');
  assert.equal(distanceSpoken(805), '0.5 miles');
  assert.equal(distanceShort(45), '150 ft');
});
