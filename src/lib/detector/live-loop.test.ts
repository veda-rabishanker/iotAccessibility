// The phone's detector loop around the model (pipeline.py's _infer_once/_publish in
// --no-depth mode), the newest-frame gate, and the preprocessing pass. Run:
//   node --experimental-strip-types --import ./src/lib/obstacle-map/test-resolve.mjs --test src/lib/detector/*.test.ts
/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { LiveCueSpeaker } from '../live-cues';
import { LiveDetectorLoop, NewestFrame, toLiveCue } from './live-loop';
import { rgbaToTensor } from './preprocess';
import { statsAreUsable } from './quality';
import type { Box } from './types';
import { letterbox } from './yolo';

const chair: Box = { className: 'chair', rank: 2, confidence: 0.8, x0: 250, y0: 280, x1: 390, y1: 420, mover: false };
const frame = (boxes: Box[]) => ({ kind: 'boxes' as const, boxes, width: 640, height: 480 });

test('a chair is said once after three hits, then held with its sentence', () => {
  const loop = new LiveDetectorLoop();
  assert.equal(loop.step(frame([chair]), 0, 100).reason, 'pending');
  assert.equal(loop.step(frame([chair]), 0.125, 100.125).reason, 'pending');
  const said = loop.step(frame([chair]), 0.25, 100.25);
  assert.equal(said.kind, 'obstacle');
  assert.equal(said.speech, 'Chair ahead. Pass on the right.');
  assert.equal(said.timestamp, 100.25);
  const held = loop.step(frame([chair]), 0.375, 100.375);
  assert.equal(held.kind, 'quiet');
  assert.equal(held.reason, 'holding');
  assert.equal(held.speech, 'Chair ahead. Pass on the right.');
  // A held cue is never handed to the speaker again.
  assert.equal(toLiveCue(held, 100.375, 100.4), null);
});

test('an unusable frame is quiet and forgets the held sentence', () => {
  const loop = new LiveDetectorLoop();
  for (let i = 0; i < 3; i++) loop.step(frame([chair]), i * 0.125, i);
  const cue = loop.step({ kind: 'unsteady' }, 0.5, 0.5);
  assert.equal(cue.reason, 'unsteady');
  assert.equal(cue.speech, '');
  assert.equal(loop.step({ kind: 'model-missing' }, 0.6, 0.6).reason, 'model-missing');
});

test('loop cues go through the same speaker as laptop cues', () => {
  const loop = new LiveDetectorLoop();
  const speaker = new LiveCueSpeaker();
  const spoken: string[] = [];
  for (let i = 0; i < 80; i++) {
    const t = i * 0.125; // 10 s at 8 Hz
    const cue = toLiveCue(loop.step(frame([chair]), t, 1000 + t), 1000 + t, 1000 + t + 0.1);
    const said = speaker.next(cue, 1000 + t, false);
    if (said) spoken.push(said.speech);
  }
  // Policy re-offers every 4 s hold; the phone's 8 s repeat rule lets it through twice in 10 s.
  assert.deepEqual(spoken, ['Chair ahead. Pass on the right.', 'Chair ahead. Pass on the right.']);
});

test('stale frames are not spoken', () => {
  const loop = new LiveDetectorLoop();
  let cue = loop.step(frame([chair]), 0, 0);
  cue = loop.step(frame([chair]), 0.125, 0.125);
  cue = loop.step(frame([chair]), 0.25, 0.25);
  const live = toLiveCue(cue, 0.25, 2.0);
  assert.ok(live && live.ageS > 1.5);
  assert.equal(new LiveCueSpeaker().next(live, 2.0, false), null);
});

test('newest frame only: older frames are dropped, never queued, and paced to 8 Hz', () => {
  const gate = new NewestFrame<string>(125);
  assert.equal(gate.take(0), null);
  gate.put('a', 0);
  gate.put('b', 10);
  const first = gate.take(20);
  assert.equal(first?.value, 'b');
  gate.put('c', 30);
  assert.equal(gate.take(40), null, 'busy');
  gate.done();
  assert.equal(gate.take(100), null, 'too soon after the last start');
  gate.put('d', 120);
  assert.equal(gate.take(145)?.value, 'd');
  gate.done();
  assert.equal(gate.take(400), null, 'already used');
});

test('rgbaToTensor builds CHW 0-1 RGB and measures only the picture area', () => {
  const letter = letterbox(4, 2, 4); // 4x2 picture in a 4x4 box: one grey row above and below
  assert.equal(letter.top, 1);
  const rgba = new Uint8Array(4 * 4 * 4).fill(114);
  for (let y = 1; y < 3; y++) {
    for (let x = 0; x < 4; x++) {
      const o = (y * 4 + x) * 4;
      rgba.set([255, 0, (x % 2) * 255, 255], o);
    }
  }
  const { tensor, gray } = rgbaToTensor(rgba, letter);
  assert.equal(tensor.length, 3 * 16);
  assert.ok(Math.abs(tensor[0] - 114 / 255) < 1e-6);
  assert.equal(tensor[4], 1); // R plane, row 1
  assert.equal(tensor[16 + 4], 0); // G plane
  assert.equal(tensor[32 + 5], 1); // B plane, x = 1
  // Grey of (255,0,0) = 76 and (255,0,255) = 105: mean 90.5, std 14.5.
  assert.ok(Math.abs(gray.mean - 90.5) < 1e-9);
  assert.ok(Math.abs(gray.std - 14.5) < 1e-9);
  assert.equal(statsAreUsable(gray), true);
});
