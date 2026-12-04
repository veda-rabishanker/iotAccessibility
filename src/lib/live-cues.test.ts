/// <reference types="node" />
// Run: node --experimental-strip-types --test src/lib/live-cues.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isUrgent, LiveCueSpeaker, parseLiveCue } from './live-cues.ts';

/** A /api/cue reply as the laptop sends it. */
function reply(over: Record<string, unknown> = {}) {
  return {
    kind: 'obstacle',
    speech: 'Chair ahead. Keep right.',
    reason: 'pass',
    side: 'center',
    class_name: 'chair',
    distance: 'near',
    timestamp: 1000,
    now: 1000.2,
    ...over,
  };
}

test('parses a spoken cue, ignores quiet and holding ones', () => {
  const cue = parseLiveCue(reply());
  assert.equal(cue?.speech, 'Chair ahead. Keep right.');
  assert.ok(cue && Math.abs(cue.ageS - 0.2) < 1e-9);
  assert.equal(parseLiveCue(reply({ kind: 'quiet', reason: 'holding' })), null);
  assert.equal(parseLiveCue({ kind: 'quiet', speech: '' }), null);
  assert.equal(parseLiveCue(null), null);
});

test('each new cue is spoken once, however often it is polled', () => {
  const s = new LiveCueSpeaker();
  const cue = parseLiveCue(reply());
  assert.ok(s.next(cue, 0, false));
  assert.equal(s.next(cue, 0.4, false), null);
  assert.equal(s.next(cue, 0.8, false), null);
});

test('a stale cue (laptop fell behind) is dropped', () => {
  const s = new LiveCueSpeaker();
  assert.equal(s.next(parseLiveCue(reply({ now: 1002 })), 0, false), null);
});

test('the same warning again within 8 s is not repeated; a different one is', () => {
  const s = new LiveCueSpeaker();
  assert.ok(s.next(parseLiveCue(reply()), 0, false));
  assert.equal(s.next(parseLiveCue(reply({ timestamp: 1005, now: 1005.1 })), 5, false), null);
  assert.ok(s.next(parseLiveCue(reply({ timestamp: 1005.5, now: 1005.6, reason: 'head', speech: 'High obstacle ahead.' })), 5.5, false));
  assert.ok(s.next(parseLiveCue(reply({ timestamp: 1009, now: 1009.1 })), 9, false));
});

test('mid-crossing only an approaching vehicle or a drop gets through', () => {
  const s = new LiveCueSpeaker();
  assert.equal(s.next(parseLiveCue(reply()), 0, true), null);
  const car = parseLiveCue(reply({ timestamp: 1001, now: 1001.1, reason: 'approaching', speech: 'Car approaching, left.', class_name: 'car', side: 'left' }));
  assert.ok(s.next(car, 1, true));
  assert.ok(car && isUrgent(car));
});

test('the same thing getting nearer is warned again inside 8 s', () => {
  const s = new LiveCueSpeaker();
  assert.ok(s.next(parseLiveCue(reply()), 0, false));
  assert.ok(s.next(parseLiveCue(reply({ timestamp: 1002, now: 1002.1, distance: 'very near' })), 2, false));
});

test('something closing in may be warned again after 3 s', () => {
  const s = new LiveCueSpeaker();
  const closing = (t: number) =>
    parseLiveCue(reply({ timestamp: 1000 + t, now: 1000.1 + t, reason: 'approaching', speech: 'Watch out, ahead.', class_name: null }));
  assert.ok(s.next(closing(0), 0, false));
  assert.equal(s.next(closing(2), 2, false), null);
  assert.ok(s.next(closing(3.5), 3.5, false));
});
