// Same cases as computer-vision/detector/tracker_test.py, quality_test.py and
// hold_memory_test.py. Run:
//   node --experimental-strip-types --import ./src/lib/obstacle-map/test-resolve.mjs --test src/lib/detector/*.test.ts
/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { applyHoldMemory } from './hold-memory';
import { frameIsUsable } from './quality';
import { isConfirmed, Tracker, type TrackView } from './tracker';
import { quiet, type Box, type Cue } from './types';

function person(x0: number, y0: number, x1: number, y1: number): Box {
  return { className: 'person', rank: 2, confidence: 0.9, x0, y0, x1, y1, mover: true };
}

test('steady box is confirmed but not approaching', () => {
  const tracker = new Tracker();
  let views: TrackView[] = [];
  for (let step = 0; step < 8; step++) views = tracker.update([person(100, 200, 200, 400)], step * 0.125);
  assert.equal(views.length, 1);
  assert.ok(isConfirmed(views[0]));
  assert.equal(views[0].approaching, false);
  assert.equal(views[0].secondsToContact, null);
});

test('growing box is approaching with seconds to contact', () => {
  const tracker = new Tracker();
  let views: TrackView[] = [];
  // Height grows 100 -> 150 over 1.0 s: growth 1.5, contact about 2 s away.
  for (let step = 0; step < 9; step++) {
    const t = step * 0.125;
    const h = 100 + 50 * (t / 1.0);
    views = tracker.update([person(100, 400 - h, 200, 400)], t);
  }
  assert.equal(views[0].approaching, true);
  const s = views[0].secondsToContact as number;
  assert.ok(s > 1.5 && s < 2.5, String(s));
});

test('two people keep separate ids', () => {
  const tracker = new Tracker();
  const left = person(0, 200, 100, 400);
  const right = person(500, 200, 600, 400);
  const ids = (views: TrackView[]) => Object.fromEntries(views.map((v) => [Math.round(v.box.x0), v.trackId]));
  const first = ids(tracker.update([left, right], 0));
  const second = ids(tracker.update([right, left], 0.125));
  assert.deepEqual(first, second);
});

test('unseen track expires and restarts its count', () => {
  const tracker = new Tracker();
  for (let step = 0; step < 4; step++) tracker.update([person(100, 200, 200, 400)], step * 0.125);
  tracker.update([], 0.5);
  const views = tracker.update([person(100, 200, 200, 400)], 1.6);
  assert.equal(views[0].hits, 1);
  assert.ok(!isConfirmed(views[0]));
});

test('a different class overlapping loosely does not match', () => {
  const tracker = new Tracker();
  tracker.update([person(100, 200, 200, 400)], 0);
  const dog: Box = { ...person(140, 200, 240, 400), className: 'dog' }; // IoU 0.43
  assert.deepEqual(tracker.update([dog], 0.125).map((v) => v.hits), [1]);
});

test('a different class in the same place continues the track and keeps moving', () => {
  const tracker = new Tracker();
  tracker.update([person(100, 200, 200, 400)], 0);
  const chair: Box = { ...person(100, 200, 200, 400), className: 'chair', mover: false };
  const views = tracker.update([chair], 0.125);
  assert.equal(views[0].hits, 2);
  assert.equal(views[0].box.className, 'person'); // one misnaming does not rename it
  assert.equal(views[0].box.mover, true);
  const again = tracker.update([chair], 0.25);
  assert.equal(again[0].box.className, 'chair');
  assert.equal(again[0].box.mover, true);
});

test('jittery box of a still person is not approaching', () => {
  const tracker = new Tracker();
  const heights = [100, 118, 99, 101, 120, 100, 98, 119, 100];
  let views: TrackView[] = [];
  heights.forEach((h, step) => {
    views = tracker.update([person(100, 400 - h, 200, 400)], step * 0.125);
  });
  assert.equal(views[0].approaching, false);
});

// ---- quality.py ----

function pole(x0: number, confidence = 0.6): Box {
  return { className: 'pole', rank: 2, confidence, x0, y0: 150, x1: x0 + 12, y1: 450, mover: false };
}

test('a camera turn breaks a thin box without the shift', () => {
  // A 12 px pole; the walker's chest turns 20 px between frames. No overlap at all.
  const tracker = new Tracker();
  let views: TrackView[] = [];
  for (let step = 0; step < 4; step++) views = tracker.update([pole(300 + 20 * step)], step * 0.125);
  assert.equal(views[0].hits, 1);
});

test('the camera shift keeps a thin box on its track', () => {
  const tracker = new Tracker();
  let views: TrackView[] = [];
  for (let step = 0; step < 4; step++) {
    views = tracker.update([pole(300 + 20 * step)], step * 0.125, [step ? 20 : 0, 0]);
  }
  assert.equal(views[0].hits, 4);
  assert.ok(isConfirmed(views[0]));
});

test('a track unseen for a frame still follows the camera', () => {
  const tracker = new Tracker();
  tracker.update([pole(300)], 0);
  tracker.update([], 0.125, [20, 0]);
  const views = tracker.update([pole(340)], 0.25, [20, 0]);
  assert.equal(views[0].hits, 2);
});

test('a low-score box continues a track', () => {
  const tracker = new Tracker();
  tracker.update([pole(300, 0.6)], 0);
  tracker.update([], 0.125, [0, 0], [pole(300, 0.25)]);
  const views = tracker.update([], 0.25, [0, 0], [pole(300, 0.3)]);
  assert.equal(views.length, 1);
  assert.equal(views[0].hits, 3);
  assert.ok(isConfirmed(views[0]));
});

test('a low-score box never starts a track', () => {
  const tracker = new Tracker();
  let views: TrackView[] = [];
  for (let step = 0; step < 5; step++) views = tracker.update([], step * 0.125, [0, 0], [pole(300, 0.3)]);
  assert.deepEqual(views, []);
});

test('a full-score box wins over a low one for the same track', () => {
  const tracker = new Tracker();
  tracker.update([pole(300, 0.6)], 0);
  const views = tracker.update([pole(302, 0.7)], 0.125, [0, 0], [pole(300, 0.25)]);
  assert.equal(views.length, 1);
  assert.equal(views[0].box.confidence, 0.7);
});

test('black, white and flat frames are not usable; a textured mid-grey one is', () => {
  assert.equal(frameIsUsable(new Uint8Array(100)), false);
  assert.equal(frameIsUsable(new Uint8Array(100).fill(255)), false);
  assert.equal(frameIsUsable(new Uint8Array(100).fill(128)), false);
  const noisy = new Uint8Array(100).map((_, i) => (i % 2 === 0 ? 100 : 156));
  assert.equal(frameIsUsable(noisy), true);
});

// ---- hold_memory.py ----

function cue(over: Partial<Cue>): Cue {
  return { ...quiet(''), ...over };
}
const PASS = cue({ kind: 'obstacle', speech: 'Person left. Keep right.', reason: 'pass', side: 'left', className: 'person' });
const BLOCKED = cue({ kind: 'obstacle', speech: 'Path blocked.', reason: 'blocked', side: 'center', className: 'person' });
const HOLD = cue({ reason: 'holding', side: 'left', className: 'person' });

test('holding replays the remembered pass sentence', () => {
  let [published, remembered] = applyHoldMemory(PASS, null);
  assert.equal(published, PASS);
  [published, remembered] = applyHoldMemory(HOLD, remembered);
  assert.equal(published.reason, 'holding');
  assert.equal(published.kind, 'quiet');
  assert.equal(published.speech, PASS.speech);
  assert.equal(published.className, 'person');
  assert.equal(published.side, 'left');
});

test('holding replays the remembered blocked sentence', () => {
  const [, remembered] = applyHoldMemory(BLOCKED, null);
  const [published] = applyHoldMemory(HOLD, remembered);
  assert.equal(published.speech, 'Path blocked.');
  assert.equal(published.side, 'center');
});

test('holding without memory stays empty', () => {
  const [published, remembered] = applyHoldMemory(HOLD, null);
  assert.equal(published.speech, '');
  assert.equal(published.reason, 'holding');
  assert.equal(remembered, null);
});

test('clear reasons drop the remembered sentence', () => {
  for (const reason of ['clear', 'pending', 'unsteady', 'camera-missing', 'model-missing']) {
    let [, remembered] = applyHoldMemory(PASS, null);
    let published: Cue;
    [published, remembered] = applyHoldMemory(quiet(reason), remembered);
    assert.equal(remembered, null);
    assert.equal(published.speech, '');
    assert.equal(published.reason, reason);
    const [held] = applyHoldMemory(HOLD, remembered);
    assert.equal(held.speech, '');
  }
});
