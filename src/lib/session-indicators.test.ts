/// <reference types="node" />
// Run: node --experimental-strip-types --import ./src/lib/obstacle-map/test-resolve.mjs --test src/lib/session-indicators.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { LiveCue } from './live-cues.ts';
import {
  dotLabel,
  obstacleIndicator,
  ringPoint,
  ringPointAt,
  parseScene,
  sameScene,
  SCENE_HOLD_MS,
  SCENE_MAX,
  sceneDots,
  SceneHold,
  SHOW_MS,
  veerIndicator,
} from './session-indicators.ts';

function cue(over: Partial<LiveCue> = {}): LiveCue {
  return { speech: 'Chair left. Keep right.', reason: 'pass', side: 'left', className: 'chair', distance: 'near', timestamp: 1, ageS: 0, ...over };
}

test('a camera warning shows on its side for a few seconds, then goes', () => {
  const shown = obstacleIndicator(cue(), 1000, 1000 + SHOW_MS - 1);
  assert.deepEqual(shown, { side: 'left', kind: 'obstacle', urgent: false, label: 'Chair left. Keep right' });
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

function track(id: number, className: string, cx: number, h = 100, hits = 5, approaching = false) {
  return { trackId: id, hits, approaching, box: { className, x0: cx - 20, x1: cx + 20, y0: 0, y1: h } };
}

test('a person warning is a person dot (red); anything else is an obstacle dot', () => {
  assert.equal(obstacleIndicator(cue({ className: 'person' }), 0, 0)?.kind, 'person');
  assert.equal(obstacleIndicator(cue({ className: 'bench' }), 0, 0)?.kind, 'obstacle');
});

test('scene: every tracked box becomes a dot placed across the picture, nearest first', () => {
  const dots = sceneDots([track(1, 'person', 80, 200), track(2, 'chair', 560, 120), track(3, 'pole', 320, 300, 1)], 640);
  assert.deepEqual(
    dots.map((d) => [d.id, d.kind, d.label]),
    [
      [3, 'obstacle', 'Pole'],
      [1, 'person', 'Person'],
      [2, 'obstacle', 'Chair'],
    ],
  );
  const [, person, chair] = dots;
  assert.ok(person.x < 0.2 && chair.x > 0.8);
  assert.equal(dotLabel(person), 'Person left');
  assert.equal(dotLabel(chair), 'Chair right');
  assert.equal(dotLabel({ label: 'Bench', x: 0.5 }), 'Bench ahead');
});

test('scene: at most a few dots, the biggest', () => {
  const many = Array.from({ length: 12 }, (_, i) => track(i, 'chair', 50 + i * 50, 50 + i * 10));
  const dots = sceneDots(many, 640);
  assert.equal(dots.length, SCENE_MAX);
  assert.deepEqual(dots.map((d) => d.id), [11, 10, 9, 8, 7, 6, 5, 4]);
});

test('scene: a person walking from left to right moves the same dot', () => {
  const hold = new SceneHold();
  const a = hold.update(sceneDots([track(4, 'person', 60)], 640), 0);
  const b = hold.update(sceneDots([track(4, 'person', 600)], 640), 125);
  assert.equal(a[0].id, b[0].id);
  assert.ok(a[0].x < 0.2 && b[0].x > 0.8);
  assert.ok(ringPointAt(a[0].x, 100).x < -60 && ringPointAt(b[0].x, 100).x > 60);
  assert.ok(Math.abs(ringPointAt(0.5, 100).y + 100) < 1e-9);
});

test('scene: a dot stays through a missed frame, then goes once out of view', () => {
  const hold = new SceneHold();
  const dots = sceneDots([track(9, 'person', 320)], 640);
  hold.update(dots, 0);
  assert.equal(hold.update([], SCENE_HOLD_MS - 1).length, 1);
  assert.equal(hold.update([], SCENE_HOLD_MS + 1).length, 0);
});

test('scene: tiny jitter does not count as a change; real movement does', () => {
  const a = sceneDots([track(1, 'person', 320)], 640);
  assert.ok(sameScene(a, sceneDots([track(1, 'person', 322)], 640)));
  assert.ok(!sameScene(a, sceneDots([track(1, 'person', 420)], 640)));
});

test('laptop scene: parsed into the same dots, nearest first; junk ignored', () => {
  const dots = parseScene({
    scene: [
      { id: 2, class_name: 'chair', x: 0.9, h: 120, approaching: false },
      { id: 1, class_name: 'person', x: 0.1, h: 300, approaching: true },
      { id: 'x', class_name: 'pole', x: 0.5 },
    ],
  });
  assert.deepEqual(dots.map((d) => [d.id, d.kind, d.urgent]), [
    [1, 'person', true],
    [2, 'obstacle', false],
  ]);
  assert.equal(dotLabel(dots[1]), 'Chair right');
  assert.deepEqual(parseScene({ kind: 'quiet' }), []);
  assert.deepEqual(parseScene(null), []);
});
