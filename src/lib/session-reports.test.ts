import assert from 'node:assert/strict';
import test from 'node:test';

import type { LiveCue } from './live-cues';
import { reportableFor, SAME_TIME_MS, SessionReporter, sightingFor } from './session-reports';

function cue(className: string | null, extra: Partial<LiveCue> = {}): LiveCue {
  return {
    speech: 'Chair ahead. Keep right.',
    reason: 'pass',
    side: 'center',
    className,
    distance: 'near',
    timestamp: 0,
    ageS: 0,
    ...extra,
  };
}

const here = { lat: 30.2849, lng: -97.7341 };
/** About 40 m north of `here`. */
const further = { lat: 30.28526, lng: -97.7341 };

test('a chair goes on the map as a blocked sidewalk', () => {
  assert.deepEqual(reportableFor(cue('chair')), { kind: 'blocked-sidewalk', label: 'Chair on the sidewalk' });
  // Walking straight at it ("Chair close") counts too.
  assert.ok(reportableFor(cue('chair', { reason: 'approaching', speech: 'Chair close.' })));
});

test('people, vehicles and unnamed warnings never go on the map', () => {
  assert.equal(reportableFor(cue('person', { reason: 'approaching' })), null);
  assert.equal(reportableFor(cue('vehicle', { reason: 'approaching' })), null);
  assert.equal(reportableFor(cue(null, { reason: 'approaching', speech: 'Watch out, ahead.' })), null);
  assert.equal(reportableFor(cue(null, { reason: 'path', speech: 'Obstacle ahead.' })), null);
});

test('the sighting carries the GPS fix, side and a camera source', () => {
  const s = sightingFor(cue('chair', { side: 'left' }), { location: here, accuracyM: 8 }, 'dev-1', Date.UTC(2026, 11, 5, 18), 'Speedway');
  assert.ok(s);
  assert.equal(s.kind, 'blocked-sidewalk');
  assert.equal(s.label, 'Chair on the sidewalk');
  assert.deepEqual(s.location, here);
  assert.equal(s.accuracyM, 8);
  assert.equal(s.side, 'left');
  assert.equal(s.source, 'camera');
  assert.equal(s.place, 'Speedway');
  assert.equal(s.seenAt, '2026-12-05T18:00:00.000Z');
  assert.equal(sightingFor(cue('chair', { side: 'center' }), { location: here, accuracyM: 8 }, 'd', 0)?.side, 'ahead');
  assert.equal(sightingFor(cue('person'), { location: here, accuracyM: 8 }, 'd', 0), null);
});

test('the same chair is filed once, a chair further on is filed again', () => {
  const r = new SessionReporter();
  assert.ok(r.shouldFile(cue('chair'), 0, here));
  r.markFiled(cue('chair'), 0, here);
  assert.equal(r.shouldFile(cue('chair', { side: 'left' }), 5_000, here), false);
  assert.equal(r.shouldFile(cue('chair'), 10 * 60_000, here), false); // still the same place
  assert.ok(r.shouldFile(cue('chair'), 30_000, further));
  // A different kind in the same place is a different obstacle.
  assert.ok(r.shouldFile(cue('barrier'), 5_000, here));
});

test('without GPS the same kind is filed once a minute at most', () => {
  const r = new SessionReporter();
  r.markFiled(cue('chair'), 0, null);
  assert.equal(r.shouldFile(cue('chair'), SAME_TIME_MS - 1, null), false);
  assert.ok(r.shouldFile(cue('chair'), SAME_TIME_MS, null));
});
