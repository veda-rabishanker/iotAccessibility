// Same cases as computer-vision/detector/yolo_test.py and vocab_test.py. Run:
//   node --experimental-strip-types --import ./src/lib/obstacle-map/test-resolve.mjs --test src/lib/detector/*.test.ts
/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { COCO, lookup, promptsMatch, SPOKEN_BY_CLASS, WALK, walkPrompts } from './vocab';
import { letterbox, predictionsToBoxes, pyRound } from './yolo';

const N = 8400;

function emptyOutput(classes = 80): { data: Float32Array; dims: number[] } {
  return { data: new Float32Array((4 + classes) * N), dims: [1, 4 + classes, N] };
}

function setColumn(
  out: { data: Float32Array },
  col: number,
  cx: number,
  cy: number,
  w: number,
  h: number,
  classId: number,
  score: number,
) {
  out.data[col] = cx;
  out.data[N + col] = cy;
  out.data[2 * N + col] = w;
  out.data[3 * N + col] = h;
  out.data[(4 + classId) * N + col] = score;
}

const letter640x480 = () => letterbox(640, 480);
const near = (a: number, b: number) => Math.abs(a - b) < 1;

test('person kept, chair discarded (COCO)', () => {
  const out = emptyOutput();
  setColumn(out, 0, 90, 460, 100, 160, 0, 0.9);
  setColumn(out, 1, 500, 120, 40, 40, 56, 0.99);
  const boxes = predictionsToBoxes(out.data, out.dims, letter640x480());
  assert.equal(boxes.length, 1);
  const box = boxes[0];
  assert.equal(box.className, 'person');
  assert.equal(box.rank, 2);
  assert.equal(box.confidence, 0.9);
  assert.ok(near(box.x0, 40) && near(box.y0, 300) && near(box.x1, 140) && near(box.y1, 460));
});

test('overlapping persons: NMS keeps the higher score', () => {
  const out = emptyOutput();
  setColumn(out, 0, 90, 460, 100, 160, 0, 0.9);
  setColumn(out, 1, 100, 460, 100, 160, 0, 0.6);
  const boxes = predictionsToBoxes(out.data, out.dims, letter640x480());
  assert.equal(boxes.length, 1);
  assert.equal(boxes[0].confidence, 0.9);
});

test('person below confidence is dropped', () => {
  const out = emptyOutput();
  setColumn(out, 0, 90, 460, 100, 160, 0, 0.2);
  assert.deepEqual(predictionsToBoxes(out.data, out.dims, letter640x480()), []);
});

test('letterbox maps the network centre to the original centre', () => {
  const letter = letter640x480();
  assert.equal(letter.scale, 1);
  assert.equal(letter.padX, 0);
  assert.equal(letter.padY, 80);
  assert.equal(letter.top, 80);
  assert.equal(letter.newWidth, 640);
  assert.equal(letter.newHeight, 480);
  const out = emptyOutput();
  setColumn(out, 0, 320, 320, 20, 20, 0, 0.9);
  const boxes = predictionsToBoxes(out.data, out.dims, letter);
  assert.equal(boxes.length, 1);
  assert.ok(near((boxes[0].x0 + boxes[0].x1) / 2, 320));
  assert.ok(near((boxes[0].y0 + boxes[0].y1) / 2, 240));
});

test('letterbox of other frame sizes matches the Python numbers', () => {
  // HD 1280x720: scale 0.5, 640x360, pad 140 top.
  const hd = letterbox(1280, 720);
  assert.equal(hd.scale, 0.5);
  assert.equal(hd.newHeight, 360);
  assert.equal(hd.top, 140);
  // QVGA 320x240 scales up by 2.
  const qvga = letterbox(320, 240);
  assert.equal(qvga.scale, 2);
  assert.equal(qvga.padY, 80);
  // Python round() sends halves to even.
  assert.equal(pyRound(0.5), 0);
  assert.equal(pyRound(1.5), 2);
  assert.equal(pyRound(2.5), 2);
  assert.equal(pyRound(2.6), 3);
});

test('WALK vocabulary reads the class count from the tensor', () => {
  const out = emptyOutput(WALK.size);
  const bollard = walkPrompts().indexOf('bollard');
  setColumn(out, 0, 320, 400, 30, 160, bollard, 0.7);
  const boxes = predictionsToBoxes(out.data, out.dims, letter640x480(), WALK);
  assert.equal(boxes.length, 1);
  assert.equal(boxes[0].className, 'pole');
  assert.equal(boxes[0].mover, false);
});

test('end-to-end head rows are corners', () => {
  const data = new Float32Array(300 * 6);
  data.set([40, 380, 140, 540, 0.9, 0], 0); // person, letterbox pixels
  data.set([0, 80, 50, 120, 0.95, 56], 6); // chair, dropped
  const boxes = predictionsToBoxes(data, [1, 300, 6], letter640x480());
  assert.equal(boxes.length, 1);
  assert.equal(boxes[0].className, 'person');
  assert.equal(boxes[0].mover, true);
  assert.ok(near(boxes[0].y0, 300) && near(boxes[0].y1, 460));
});

test('COCO keeps walker classes and drops clutter', () => {
  assert.equal(lookup(COCO, 0)?.className, 'person');
  assert.equal(lookup(COCO, 2)?.className, 'vehicle');
  assert.equal(lookup(COCO, 10)?.className, 'hydrant');
  assert.equal(lookup(COCO, 56), null);
  assert.equal(lookup(COCO, 9), null);
});

test('WALK order matches the prompts (22 classes, indoor last)', () => {
  const prompts = walkPrompts();
  assert.equal(prompts.length, WALK.size);
  assert.equal(WALK.size, 22);
  assert.equal(lookup(WALK, prompts.indexOf('bollard'))?.className, 'pole');
  assert.equal(lookup(WALK, prompts.indexOf('electric scooter'))?.mover, true);
  assert.equal(lookup(WALK, prompts.indexOf('traffic cone'))?.mover, false);
  assert.equal(lookup(WALK, prompts.indexOf('chair'))?.rank, 2);
  assert.equal(lookup(WALK, prompts.indexOf('door'))?.rank, 1);
  assert.equal(lookup(WALK, WALK.size), null);
});

test('every class has a spoken name', () => {
  for (const vocab of [COCO, WALK]) {
    for (const meaning of vocab.byIndex.values()) {
      assert.equal(SPOKEN_BY_CLASS.get(meaning.className), meaning.spoken);
    }
  }
});

test('prompt file must match exactly', () => {
  assert.ok(promptsMatch(JSON.stringify({ prompts: walkPrompts() })));
  assert.ok(!promptsMatch(JSON.stringify({ prompts: walkPrompts().slice(0, -1) })));
  // The 18-prompt file exported before the indoor words were added is refused.
  assert.ok(!promptsMatch(JSON.stringify({ prompts: walkPrompts().slice(0, 18) })));
  assert.ok(!promptsMatch('not json'));
  assert.ok(!promptsMatch(JSON.stringify(['car'])));
});
