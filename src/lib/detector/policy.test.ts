// Same cases as computer-vision/detector/policy_test.py (depth ones included, so the port
// stays comparable even though the phone passes depth = null). Run:
//   node --experimental-strip-types --import ./src/lib/obstacle-map/test-resolve.mjs --test src/lib/detector/*.test.ts
/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { decide, INITIAL_POLICY_STATE, type DepthFinding, type LoomingFinding, type PolicyState } from './policy';
import type { TrackView } from './tracker';
import type { Box, Cue } from './types';

const WIDTH = 640;
const HEIGHT = 480;

function box(className: string, rank: number, x0: number, y0: number, x1: number, y1: number, confidence = 0.9): Box {
  return { className, rank, confidence, x0, y0, x1, y1, mover: ['person', 'vehicle', 'bike'].includes(className) };
}
const person = (x0: number, y0: number, x1: number, y1: number) => box('person', 2, x0, y0, x1, y1);
const vehicle = (x0: number, y0: number, x1: number, y1: number) => box('vehicle', 3, x0, y0, x1, y1);
const bag = (x0: number, y0: number, x1: number, y1: number) => box('bag', 1, x0, y0, x1, y1);

// Near boxes: y1 > 264 and height >= 57.6. Centres: left < 224, right > 416.
// Side boxes reach into the middle band (224-416 of 640): wholly-side ones stay quiet.
const LEFT_PERSON = person(100, 280, 240, 450);
const FAR_LEFT_PERSON = person(40, 280, 180, 450);
const RIGHT_PERSON = person(400, 280, 540, 450);
const FAR_RIGHT_PERSON = person(460, 280, 600, 450);
const CENTER_PERSON = person(250, 280, 390, 450);
const TOP_PERSON = person(250, 20, 390, 200);
const RIGHT_VEHICLE = vehicle(430, 200, 630, 470);
const CENTER_VEHICLE = vehicle(250, 260, 390, 450);
const CENTER_BAG = bag(280, 300, 360, 420);

let nextId = 1;
function track(b: Box, hits = 3, approaching = false, contact: number | null = null): TrackView {
  return { trackId: nextId++, box: b, hits, approaching, secondsToContact: contact };
}

function call(
  items: (Box | TrackView)[],
  now: number,
  state: PolicyState = INITIAL_POLICY_STATE,
  opts: { hits?: number; depth?: DepthFinding | null; still?: boolean; looming?: LoomingFinding | null } = {},
): [Cue, PolicyState] {
  const tracks = items.map((b) => ('trackId' in b ? b : track(b, opts.hits ?? 3)));
  return decide(tracks, opts.depth ?? null, WIDTH, HEIGHT, now, state, opts.still ?? false, opts.looming ?? null);
}

test('no boxes is clear', () => {
  const [cue] = call([], 0);
  assert.equal(cue.speech, '');
  assert.equal(cue.reason, 'clear');
  assert.equal(cue.kind, 'quiet');
  assert.equal(cue.side, null);
  assert.equal(cue.className, null);
});

test('person only in the top half is clear', () => {
  assert.equal(call([TOP_PERSON], 0)[0].reason, 'clear');
});

test('person on the left, right empty', () => {
  const [cue] = call([LEFT_PERSON], 0);
  assert.equal(cue.speech, 'Person left. Keep right.');
  assert.equal(cue.reason, 'pass');
  assert.equal(cue.kind, 'obstacle');
  assert.equal(cue.side, 'left');
  assert.equal(cue.className, 'person');
});

test('person on the right, left empty', () => {
  const [cue] = call([RIGHT_PERSON], 0);
  assert.equal(cue.speech, 'Person right. Keep left.');
  assert.equal(cue.side, 'right');
});

test('centre person, vehicle on the right', () => {
  const [cue] = call([CENTER_PERSON, RIGHT_VEHICLE], 0);
  assert.equal(cue.speech, 'Person ahead. Keep left.');
  assert.equal(cue.side, 'center');
  assert.equal(cue.className, 'person');
});

test('centre vehicle beats a person on the left', () => {
  const [cue] = call([CENTER_VEHICLE, LEFT_PERSON], 0);
  assert.equal(cue.speech, 'Vehicle ahead. Keep right.');
  assert.equal(cue.className, 'vehicle');
});

test('all three thirds: path blocked', () => {
  const [cue] = call([LEFT_PERSON, CENTER_PERSON, RIGHT_PERSON], 0);
  assert.equal(cue.speech, 'Path blocked.');
  assert.equal(cue.reason, 'blocked');
  assert.equal(cue.side, 'center');
});

test('bag alone in the centre', () => {
  const [cue] = call([CENTER_BAG], 0);
  assert.equal(cue.speech, 'Bag ahead. Keep right.');
  assert.equal(cue.className, 'bag');
});

test('bag beside a person: the person wins', () => {
  const [cue] = call([CENTER_BAG, LEFT_PERSON], 0);
  assert.equal(cue.speech, 'Person left. Keep right.');
});

test('unconfirmed near track is pending', () => {
  const [cue] = call([LEFT_PERSON], 0, INITIAL_POLICY_STATE, { hits: 2 });
  assert.equal(cue.reason, 'pending');
  assert.equal(cue.kind, 'quiet');
});

test('confirmed track speaks with extra fields', () => {
  const [cue] = call([LEFT_PERSON], 0);
  assert.equal(cue.confidence, 0.9);
  assert.equal(cue.distance, 'very near');
  assert.equal(cue.source, 'detector');
  assert.equal(call([person(100, 280, 240, 400)], 0)[0].distance, 'near');
});

test('one second after a spoken cue is holding; five seconds after speaks again', () => {
  const [, state] = call([LEFT_PERSON], 0);
  assert.equal(call([LEFT_PERSON], 1, state)[0].reason, 'holding');
  const [again] = call([LEFT_PERSON], 5, state);
  assert.equal(again.reason, 'pass');
  assert.equal(again.kind, 'obstacle');
});

test('approaching mover beats a static obstacle', () => {
  const farBike = box('bike', 3, 60, 150, 140, 260);
  const [cue] = call([CENTER_PERSON, track(farBike, 3, true, 2.0)], 0);
  assert.equal(cue.speech, 'Bike approaching, left.');
  assert.equal(cue.reason, 'approaching');
  assert.equal(cue.distance, 'near');
});

test('approaching too slowly is not cued as approaching', () => {
  assert.equal(call([track(CENTER_PERSON, 3, true, 6.0)], 0)[0].reason, 'pass');
});

test('head-height depth beats a near named obstacle', () => {
  const [cue] = call([LEFT_PERSON], 0, INITIAL_POLICY_STATE, { depth: { kind: 'head', strength: 0.7 } });
  assert.equal(cue.speech, 'High obstacle ahead.');
  assert.equal(cue.source, 'depth');
  assert.equal(cue.className, null);
  assert.equal(cue.distance, 'very near');
});

test('drop is cued', () => {
  const [cue] = call([], 0, INITIAL_POLICY_STATE, { depth: { kind: 'drop', strength: 0.4 } });
  assert.equal(cue.speech, 'Drop ahead. Stop.');
  assert.equal(cue.distance, 'near');
});

test('a very near named obstacle beats near head height', () => {
  const chair = box('chair', 2, 250, 200, 390, 470);
  const [cue] = call([chair], 0, INITIAL_POLICY_STATE, { depth: { kind: 'head', strength: 0.4 } });
  assert.equal(cue.className, 'chair');
  assert.equal(cue.distance, 'very near');
});

test('very near unnamed path beats near head height', () => {
  assert.equal(call([], 0, INITIAL_POLICY_STATE, { depth: { kind: 'path', strength: 0.8 } })[0].speech, 'Obstacle ahead.');
  assert.equal(
    call([], 0, INITIAL_POLICY_STATE, { depth: { kind: 'head', strength: 0.4 } })[0].speech,
    'High obstacle ahead.',
  );
});

test('drop beats a very near named obstacle', () => {
  const chair = box('chair', 2, 250, 200, 390, 470);
  assert.equal(call([chair], 0, INITIAL_POLICY_STATE, { depth: { kind: 'drop', strength: 0.4 } })[0].reason, 'drop');
});

test('a still camera hears a depth cue once', () => {
  const head: DepthFinding = { kind: 'head', strength: 0.7 };
  let [, state] = call([], 0, INITIAL_POLICY_STATE, { depth: head, still: true });
  let cue: Cue;
  [cue, state] = call([], 5, state, { depth: head, still: true });
  assert.equal(cue.kind, 'quiet');
  [cue, state] = call([], 60, state, { depth: head, still: true });
  assert.equal(cue.kind, 'quiet');
  [cue] = call([], 61, state, { depth: head, still: false });
  assert.equal(cue.speech, 'High obstacle ahead.');
});

test('a still camera still hears a new kind of depth cue', () => {
  const [, state] = call([], 0, INITIAL_POLICY_STATE, { depth: { kind: 'head', strength: 0.7 }, still: true });
  assert.equal(call([], 5, state, { depth: { kind: 'drop', strength: 0.7 }, still: true })[0].reason, 'drop');
});

test('a still camera alternating between two cues hears each once', () => {
  // 2026-12-04: a camera lying against fabric gave head and path in turn for minutes.
  const spoken: string[] = [];
  let state = INITIAL_POLICY_STATE;
  for (let i = 0; i < 12; i++) {
    const depth: DepthFinding = { kind: i % 2 === 0 ? 'head' : 'path', strength: 0.7 };
    let cue;
    [cue, state] = call([], i * 5, state, { depth, still: true });
    if (cue.kind === 'obstacle') spoken.push(cue.reason);
  }
  assert.deepEqual(spoken, ['head', 'path']);
  assert.equal(call([], 61, state, { depth: { kind: 'head', strength: 0.7 }, still: false })[0].reason, 'head');
});

test('an unnamed path obstacle loses to a named one', () => {
  const path: DepthFinding = { kind: 'path', strength: 0.5 };
  assert.equal(call([CENTER_PERSON], 0, INITIAL_POLICY_STATE, { depth: path })[0].className, 'person');
  assert.equal(call([], 0, INITIAL_POLICY_STATE, { depth: path })[0].speech, 'Obstacle ahead.');
});

test('higher priority interrupts a hold; lower priority waits for it', () => {
  let [, state] = call([LEFT_PERSON], 0);
  assert.equal(call([LEFT_PERSON], 1, state, { depth: { kind: 'drop', strength: 0.5 } })[0].reason, 'drop');
  [, state] = call([], 0, INITIAL_POLICY_STATE, { depth: { kind: 'drop', strength: 0.5 } });
  assert.equal(call([LEFT_PERSON], 1, state)[0].reason, 'holding');
  assert.equal(call([LEFT_PERSON], 4.5, state)[0].reason, 'pass');
});

test('the policy never speaks the word clear', () => {
  for (const scene of [[], [LEFT_PERSON], [LEFT_PERSON, CENTER_PERSON, RIGHT_PERSON], [CENTER_BAG]]) {
    assert.ok(!call(scene, 0)[0].speech.toLowerCase().includes('clear'));
  }
});

test('anything in the path closing in is cued, not only movers', () => {
  const chair = box('chair', 2, 260, 300, 380, 470);
  const [cue] = call([track(chair, 3, true, 1.2)], 0);
  assert.equal(cue.reason, 'approaching');
  assert.equal(cue.speech, 'Chair close.');
  assert.equal(cue.distance, 'very near');
});

test('a static thing beside the path growing is not closing in', () => {
  const [cue] = call([track(bag(40, 300, 160, 420), 3, true, 1.2)], 0);
  assert.notEqual(cue.reason, 'approaching');
});

test('looming warns with no detection at all', () => {
  const [cue] = call([], 0, INITIAL_POLICY_STATE, { looming: { side: 'center', secondsToContact: 1.2 } });
  assert.equal(cue.speech, 'Watch out, ahead.');
  assert.equal(cue.reason, 'approaching');
  assert.equal(cue.source, 'looming');
});

test('getting nearer interrupts the hold', () => {
  const [first, state] = call([person(280, 270, 360, 400)], 0);
  assert.equal(first.distance, 'near');
  const [again] = call([person(200, 100, 440, 470)], 1, state);
  assert.equal(again.kind, 'obstacle');
  assert.equal(again.distance, 'very near');
});

test('approaching getting very near interrupts the hold', () => {
  const bike = box('bike', 3, 260, 200, 380, 400);
  const [, state] = call([track(bike, 3, true, 2.5)], 0);
  const [cue] = call([track(bike, 3, true, 1.0)], 1, state);
  assert.equal(cue.kind, 'obstacle');
  assert.equal(cue.distance, 'very near');
});

test('a still camera hears a named obstacle once', () => {
  const [first, s1] = call([CENTER_VEHICLE], 0, INITIAL_POLICY_STATE, { still: false });
  assert.equal(first.kind, 'obstacle');
  const [again, s2] = call([CENTER_VEHICLE], 5, s1, { still: true });
  assert.equal(again.kind, 'quiet');
  const [moved] = call([CENTER_VEHICLE], 6, s2, { still: false });
  assert.equal(moved.kind, 'obstacle');
});

test('a person wholly off to a side is not in the way', () => {
  for (const box of [FAR_LEFT_PERSON, FAR_RIGHT_PERSON]) {
    const [cue] = call([box], 0);
    assert.equal(cue.kind, 'quiet');
  }
});
