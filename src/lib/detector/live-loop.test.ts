// The phone's detector loop around the models (pipeline.py's _infer_once/_depth_once/_publish),
// the newest-frame gate, and the preprocessing passes. Run:
//   node --experimental-strip-types --import ./src/lib/obstacle-map/test-resolve.mjs --test src/lib/detector/*.test.ts
/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { LiveCueSpeaker } from '../live-cues';
import { LiveDetectorLoop, NewestFrame, toLiveCue } from './live-loop';
import { scene, view } from './looming-fixture';
import { rgbaToDepthTensor, rgbaToGray, rgbaToTensor } from './preprocess';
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
  assert.equal(said.speech, 'Chair ahead. Keep right.');
  assert.equal(said.timestamp, 100.25);
  const held = loop.step(frame([chair]), 0.375, 100.375);
  assert.equal(held.kind, 'quiet');
  assert.equal(held.reason, 'holding');
  assert.equal(held.speech, 'Chair ahead. Keep right.');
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
  assert.deepEqual(spoken, ['Chair ahead. Keep right.', 'Chair ahead. Keep right.']);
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


// ---- the camera's own motion, weak boxes, depth ----------------------------------------

const [TW, TH] = [64, 48];

/** A textured 64x48 thumbnail whose content moved by `dx` cells (10 px each at 640 wide). */
function thumb(dx: number): Float32Array {
  const out = new Float32Array(TW * TH);
  for (let y = 0; y < TH; y++) {
    for (let xx = 0; xx < TW; xx++) {
      const x = xx - dx;
      out[y * TW + xx] = 128 + 50 * Math.sin(0.37 * x + 0.21 * y) + 30 * Math.cos(0.23 * x - 0.41 * y);
    }
  }
  return out;
}

function person(x0: number, h: number, confidence = 0.8): Box {
  // Feet at y = 470, 0.4 x as wide as tall.
  return { className: 'person', rank: 2, confidence, x0, y0: 470 - h, x1: x0 + 0.4 * h, y1: 470, mover: true };
}

/**
 * Someone walking straight at the walker: their box grows from 120 to 200 px tall over 1.5 s
 * (about 5 m to 3 m), while the collar camera sways 30 px left and right every frame.
 */
function approachWithSway(useThumbnails: boolean): string[] {
  const loop = new LiveDetectorLoop();
  const said: string[] = [];
  for (let i = 0; i <= 12; i++) {
    const t = i * 0.125;
    const sway = i % 2 === 0 ? 0 : 30; // px, the whole picture
    const h = 120 + (80 * t) / 1.5;
    const box = person(300 - 0.2 * h + sway, h);
    const cue = loop.step(
      { kind: 'boxes', boxes: [box], width: 640, height: 480, thumb: useThumbnails ? thumb(sway / 10) : null },
      t,
      t,
    );
    if (cue.kind === 'obstacle') said.push(cue.speech);
  }
  return said;
}

test('a person walking at a swaying camera is announced as approaching', () => {
  assert.ok(approachWithSway(true).includes('Person approaching.'), approachWithSway(true).join(' | '));
});

test('without the camera shift the same sway hides the approach', () => {
  assert.ok(!approachWithSway(false).includes('Person approaching.'));
});

test('weak boxes keep a flickering person on their track', () => {
  const loop = new LiveDetectorLoop();
  const strong = person(280, 150);
  const weak = person(280, 150, 0.3);
  loop.step({ kind: 'boxes', boxes: [strong], width: 640, height: 480 }, 0, 0);
  loop.step({ kind: 'boxes', boxes: [], low: [weak], width: 640, height: 480 }, 0.125, 0.125);
  const cue = loop.step({ kind: 'boxes', boxes: [], low: [weak], width: 640, height: 480 }, 0.25, 0.25);
  assert.equal(loop.tracks[0].hits, 3);
  assert.equal(cue.speech, 'Person ahead. Keep right.');
});

const W = 238;
const H = 182;

/** A depth map: ground receding toward the horizon, plus an optional near block in the path. */
function depthMap(block: boolean): { data: Float32Array; width: number; height: number } {
  const data = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    const row = y / (H - 1);
    for (let x = 0; x < W; x++) data[y * W + x] = 0.05 + 0.95 * (row > 0.4 ? (row - 0.4) / 0.6 : 0);
  }
  if (block) for (let y = 90; y < 140; y++) for (let x = 85; x < 155; x++) data[y * W + x] = 1;
  return { data, width: W, height: H };
}

test('an unnamed obstacle in the path is said after three depth passes', () => {
  const loop = new LiveDetectorLoop();
  const spoken: string[] = [];
  for (let i = 0; i < 4; i++) {
    const t = i * 0.25;
    const result = loop.depth(depthMap(true), [], 640, 480, t);
    assert.equal(result.raw?.kind, 'path');
    const cue = loop.step({ kind: 'boxes', boxes: [], width: 640, height: 480, thumb: thumb(i) }, t, t);
    if (cue.kind === 'obstacle') spoken.push(cue.speech);
  }
  assert.deepEqual(spoken, ['Obstacle ahead.']);
});

test('a depth finding goes stale, and an unusable frame restarts the count', () => {
  const loop = new LiveDetectorLoop();
  for (let i = 0; i < 3; i++) loop.depth(depthMap(true), [], 640, 480, i * 0.25);
  const late = loop.step({ kind: 'boxes', boxes: [], width: 640, height: 480 }, 0.5 + 0.9, 2);
  assert.equal(late.kind, 'quiet');
  loop.step({ kind: 'unsteady' }, 2, 2);
  assert.equal(loop.depth(depthMap(true), [], 640, 480, 2.1).confirmed, null);
});

test('a still camera hears a depth cue once', () => {
  const loop = new LiveDetectorLoop();
  const spoken: string[] = [];
  for (let i = 0; i < 40; i++) {
    const t = i * 0.25; // 10 s, camera resting: the same thumbnail every time
    loop.depth(depthMap(true), [], 640, 480, t);
    const cue = loop.step({ kind: 'boxes', boxes: [], width: 640, height: 480, thumb: thumb(0) }, t, t);
    if (cue.kind === 'obstacle') spoken.push(cue.speech);
  }
  assert.deepEqual(spoken, ['Obstacle ahead.']);
});

test('rgbaToDepthTensor applies ImageNet mean and std per channel, CHW', () => {
  const rgba = new Uint8Array([255, 0, 128, 255, 0, 255, 0, 255]); // 2x1 pixels
  const t = rgbaToDepthTensor(rgba, 2, 1);
  assert.equal(t.length, 6);
  assert.ok(Math.abs(t[0] - (1 - 0.485) / 0.229) < 1e-5); // R of pixel 0
  assert.ok(Math.abs(t[1] - (0 - 0.485) / 0.229) < 1e-5); // R of pixel 1
  assert.ok(Math.abs(t[3] - (1 - 0.456) / 0.224) < 1e-5); // G of pixel 1
  assert.ok(Math.abs(t[4] - (128 / 255 - 0.406) / 0.225) < 1e-5); // B of pixel 0
});

test('rgbaToGray uses OpenCV grey weights', () => {
  const g = rgbaToGray(new Uint8Array([255, 0, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255]), 3);
  assert.deepEqual(Array.from(g), [76, 29, 255]);
});

test('looming: walking straight at something unnamed warns "Watch out, ahead." on the phone too', () => {
  const loop = new LiveDetectorLoop();
  const s = scene(3);
  const cues = Array.from({ length: 10 }, (_, i) => {
    const t = i * 0.125;
    const thumb = view(s, 2.4 / (2.4 - 1.2 * t));
    return loop.step({ kind: 'boxes', boxes: [], width: 640, height: 480, thumb }, t, 1000 + t);
  });
  const said = cues.filter((c) => c.kind === 'obstacle');
  assert.ok(said.length > 0, 'expected a looming warning');
  assert.equal(said[0].speech, 'Watch out, ahead.');
  assert.equal(said[0].reason, 'approaching');
  assert.equal(said[0].source, 'looming');
});

test('looming: standing still in front of something says nothing', () => {
  const loop = new LiveDetectorLoop();
  const thumb = view(scene(3), 1.0);
  for (let i = 0; i < 12; i++) {
    const t = i * 0.125;
    assert.equal(loop.step({ kind: 'boxes', boxes: [], width: 640, height: 480, thumb }, t, t).kind, 'quiet');
  }
});

test('an abrupt change of the whole view drops depth findings from before it', () => {
  const loop = new LiveDetectorLoop();
  const bright = new Float32Array(64 * 48).fill(200);
  const dark = new Float32Array(64 * 48).fill(40);
  // corridor.test.ts's "close thing at head height": receding ground, a near block up high.
  const [mw, mh] = [160, 120];
  const near = new Float64Array(mw * mh);
  for (let y = 0; y < mh; y++) {
    const row = y / (mh - 1);
    for (let x = 0; x < mw; x++) near[y * mw + x] = 0.6 * (0.05 + 0.95 * (row > 0.4 ? (row - 0.4) / 0.6 : 0));
  }
  for (let y = 5; y < 45; y++) for (let x = 55; x < 105; x++) near[y * mw + x] = 1;
  let confirmed = null;
  for (let i = 0; i < 3; i++) {
    confirmed = loop.depth({ data: near, width: mw, height: mh }, [], mw, mh, i * 0.1).confirmed;
    loop.step({ kind: 'boxes', boxes: [], width: 640, height: 480, thumb: bright }, i * 0.1, i * 0.1);
  }
  // The view cuts (a hand over the lens): whatever depth had is forgotten.
  const cue = loop.step({ kind: 'boxes', boxes: [], width: 640, height: 480, thumb: dark }, 0.35, 0.35);
  assert.ok(confirmed, "the depth map should give a confirmed finding first");
  assert.notEqual(cue.source, "depth");
  assert.equal((loop as unknown as { depthFinding: unknown }).depthFinding, null);
});
