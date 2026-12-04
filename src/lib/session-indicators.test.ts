/// <reference types="node" />
// Run: node --experimental-strip-types --import ./src/lib/obstacle-map/test-resolve.mjs --test src/lib/session-indicators.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { LiveCue } from './live-cues.ts';
import { obstacleIndicator, ringPoint, SHOW_MS, veerIndicator } from './session-indicators.ts';

function cue(over: Partial<LiveCue> = {}): LiveCue {
  return { speech: 'Chair left. Keep right.', reason: 'pass', side: 'left', className: 'chair', distance: 'near', timestamp: 1, ageS: 0, ...over };
}

test('a camera warning shows on its side for a few seconds, then goes', () => {
  const shown = obstacleIndicator(cue(), 1000, 1000 + SHOW_MS - 1);
  assert.deepEqual(shown, { side: 'left', urgent: false, label: 'Chair left. Keep right' });
  assert.equal(obstacleIndicator(cue(), 1000, 1000 + SHOW_MS), null);
  assert.equal(obstacleIndicator(null, 1000, 1000), null);
});

test('something closing in is urgent; a cue with no side is in front', () => {
  const shown = obstacleIndicator(cue({ reason: 'approaching', side: null, speech: 'Watch out, ahead.' }), 0, 0);
  assert.equal(shown?.side, 'center');
  assert.equal(shown?.urgent, true);
  assert.equal(shown?.label, 'Watch out, ahead');
});

test('veer arrow shows the drift side, then goes', () => {
  assert.deepEqual(veerIndicator('right', 0, 100), { side: 'right', label: 'Drifting right' });
  assert.equal(veerIndicator('right', 0, SHOW_MS), null);
  assert.equal(veerIndicator(null, 0, 0), null);
});

test('front is the top of the ring; left and right are up to either side', () => {
  const top = ringPoint('center', 100);
  assert.ok(Math.abs(top.x) < 1e-9 && Math.abs(top.y + 100) < 1e-9);
  assert.ok(ringPoint('left', 100).x < -80 && ringPoint('left', 100).y < 0);
  assert.ok(ringPoint('right', 100).x > 80 && ringPoint('right', 100).y < 0);
});
