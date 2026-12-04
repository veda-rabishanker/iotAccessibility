/// <reference types="node" />
// Run: node --experimental-strip-types --import ./src/lib/obstacle-map/test-resolve.mjs --test src/lib/wrist-cues.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { LiveCue } from './live-cues.ts';
import { cueUrl, patternForDrift, patternForLiveCue, WRIST_PATTERNS } from './wrist-cues.ts';

function cue(over: Partial<LiveCue> = {}): LiveCue {
  return { speech: 'Chair ahead. Keep right.', reason: 'pass', side: 'center', className: 'chair', distance: 'near', timestamp: 1, ageS: 0, ...over };
}

test('camera warnings: urgent ones buzz urgent, the rest obstacle', () => {
  assert.equal(patternForLiveCue(cue()), 'obstacle');
  assert.equal(patternForLiveCue(cue({ reason: 'approaching' })), 'urgent');
  assert.equal(patternForLiveCue(cue({ reason: 'drop' })), 'urgent');
  assert.equal(patternForLiveCue(cue({ distance: 'very near' })), 'urgent');
});

test('drifting left buzzes the correction to the right, and the other way', () => {
  assert.equal(patternForDrift('left'), 'correct-right');
  assert.equal(patternForDrift('right'), 'correct-left');
});

test('every pattern has a title; the URL names it', () => {
  assert.equal(new Set(WRIST_PATTERNS.map((p) => p.name)).size, 7);
  assert.equal(cueUrl('172.20.10.7', 'correct-left'), 'http://172.20.10.7/cue?name=correct-left');
});
