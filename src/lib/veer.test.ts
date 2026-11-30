/// <reference types="node" />
// Run: node --experimental-strip-types --test src/lib/veer.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { HeadingTracker, VeerMonitor, type Vec3 } from './veer.ts';

const RATE = 50; // Hz, the sensor rate the app asks for.

type Mat = number[][];

function rotZ(a: number): Mat {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [[c, -s, 0], [s, c, 0], [0, 0, 1]];
}
function rotX(a: number): Mat {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [[1, 0, 0], [0, c, -s], [0, s, c]];
}
function rotY(a: number): Mat {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [[c, 0, s], [0, 1, 0], [-s, 0, c]];
}
function mul(a: Mat, b: Mat): Mat {
  return a.map((row) => [0, 1, 2].map((j) => row[0] * b[0][j] + row[1] * b[1][j] + row[2] * b[2][j]));
}
function transposeApply(m: Mat, v: number[]): Vec3 {
  // m^T v: a world vector expressed in device axes (m maps device -> world).
  return {
    x: m[0][0] * v[0] + m[1][0] * v[1] + m[2][0] * v[2],
    y: m[0][1] * v[0] + m[1][1] * v[1] + m[2][1] * v[2],
    z: m[0][2] * v[0] + m[1][2] * v[1] + m[2][2] * v[2],
  };
}

/**
 * Simulated trouser-pocket walk. `walkYawDeg(t)` is the walker's heading in the usual
 * maths sense (counter-clockwise from above, world z up), so a RIGHT turn makes it go
 * DOWN. The phone is tilted in the pocket, the thigh twists with each stride, and steps
 * jolt the accelerometer. Returns the tracker's heading (positive = right) over time.
 */
function walk(
  seconds: number,
  walkYawDeg: (t: number) => number,
  options: { twistDeg?: number; joltG?: number; tilt?: Mat } = {},
): { t: number; heading: number; truthRightDeg: number }[] {
  const twistDeg = options.twistDeg ?? 15;
  const joltG = options.joltG ?? 0.3;
  const tilt = options.tilt ?? mul(rotX(1.2), rotY(0.4)); // ~70 deg and ~23 deg: phone on its side in the pocket
  const tracker = new HeadingTracker();
  const yawAt = (t: number) => ((walkYawDeg(t) + twistDeg * Math.sin(2 * Math.PI * 0.9 * t)) * Math.PI) / 180;
  const out: { t: number; heading: number; truthRightDeg: number }[] = [];
  const dt = 1 / RATE;
  for (let i = 0; i <= seconds * RATE; i++) {
    const t = i * dt;
    const orientation = mul(rotZ(yawAt(t)), tilt);
    // iOS accelerometer reads gravity pointing down (-z world), in g, plus step jolts.
    const jolt = joltG * Math.sin(2 * Math.PI * 1.8 * t);
    const accel = transposeApply(orientation, [jolt * 0.5, jolt * 0.3, -1 + jolt]);
    // Gyro: world angular velocity about +z (numerical derivative), in device axes.
    const yawRate = (yawAt(t + 1e-4) - yawAt(t - 1e-4)) / 2e-4;
    const gyro = transposeApply(orientation, [0, 0, yawRate]);
    tracker.updateAccel(t, accel);
    const heading = tracker.updateGyro(t, gyro);
    out.push({ t, heading, truthRightDeg: -(walkYawDeg(t) - walkYawDeg(0)) });
  }
  return out;
}

function cuesFor(samples: { t: number; heading: number }[], monitor = new VeerMonitor()) {
  return samples.map((s) => monitor.update(s.t, s.heading)).filter((c) => c !== null);
}

test('a 90-degree right turn reads about +90 with the phone tilted in a pocket', () => {
  const samples = walk(12, (t) => (t < 3 ? 0 : t < 6 ? -30 * (t - 3) : -90));
  const end = samples[samples.length - 1].heading;
  // The 15-degree stride twist is still in the raw reading; compare over a full stride.
  const lastStride = samples.filter((s) => s.t > 12 - 1 / 0.9);
  const mean = lastStride.reduce((a, s) => a + s.heading, 0) / lastStride.length;
  assert.ok(Math.abs(mean - 90) < 4, `mean heading ${mean.toFixed(1)}, last ${end.toFixed(1)}`);
});

test('a left turn reads negative', () => {
  const samples = walk(10, (t) => (t < 3 ? 0 : t < 5 ? 20 * (t - 3) : 40));
  const lastStride = samples.filter((s) => s.t > 10 - 1 / 0.9);
  const mean = lastStride.reduce((a, s) => a + s.heading, 0) / lastStride.length;
  assert.ok(Math.abs(mean + 40) < 3, `mean heading ${mean.toFixed(1)}`);
});

test('the phone upright or upside down in the pocket gives the same turn', () => {
  for (const tilt of [rotX(Math.PI / 2), rotX(-Math.PI / 2), mul(rotX(Math.PI / 2), rotY(Math.PI))]) {
    const samples = walk(8, (t) => (t < 2 ? 0 : t < 4 ? -15 * (t - 2) : -30), { tilt });
    const lastStride = samples.filter((s) => s.t > 8 - 1 / 0.9);
    const mean = lastStride.reduce((a, s) => a + s.heading, 0) / lastStride.length;
    assert.ok(Math.abs(mean - 30) < 3, `mean heading ${mean.toFixed(1)}`);
  }
});

test('walking straight with stride twist and jolts never cues', () => {
  assert.deepEqual(cuesFor(walk(30, () => 0, { twistDeg: 18, joltG: 0.5 })), []);
});

test('a slow drift right cues right within a few seconds of passing 12 degrees', () => {
  // Straight 4 s, then drifting right at 3 deg/s.
  const samples = walk(14, (t) => (t < 4 ? 0 : -3 * (t - 4)));
  const cues = cuesFor(samples);
  assert.ok(cues.length > 0, 'expected a cue');
  assert.equal(cues[0].side, 'right');
  assert.equal(cues[0].speech, 'Veering right.');
  // 12 deg at t = 8 s; plus ~1 s of smoothing lag and the 1 s hold.
  assert.ok(cues[0].t >= 8 && cues[0].t <= 11, `first cue at ${cues[0].t.toFixed(2)} s`);
});

test('a slow drift left cues left', () => {
  const cues = cuesFor(walk(14, (t) => (t < 4 ? 0 : 3 * (t - 4))));
  assert.ok(cues.length > 0 && cues[0].side === 'left');
});

test('a short sidestep around something does not cue', () => {
  // Turn 25 degrees right in a quarter second, hold half a second, turn back.
  const sidestep = (t: number) => {
    if (t < 4 || t > 5) return 0;
    if (t < 4.25) return -100 * (t - 4);
    if (t < 4.75) return -25;
    return -25 + 100 * (t - 4.75);
  };
  const cues = cuesFor(walk(12, sidestep));
  assert.deepEqual(cues, []);
});

test('the lock waits for a full stride so it is not one twisted step', () => {
  const monitor = new VeerMonitor();
  const samples = walk(20, () => 0, { twistDeg: 18 });
  cuesFor(samples, monitor);
  assert.ok(monitor.locked !== null && Math.abs(monitor.locked) < 4, `locked at ${monitor.locked}`);
});

test('a sensor gap skips time instead of inventing a turn', () => {
  const tracker = new HeadingTracker();
  tracker.updateAccel(0, { x: 0, y: 0, z: -1 });
  tracker.updateGyro(0, { x: 0, y: 0, z: 0 });
  // 2 s gap with a big rate reading at the end: should be ignored.
  tracker.updateAccel(2, { x: 0, y: 0, z: -1 });
  tracker.updateGyro(2, { x: 0, y: 0, z: 3 });
  assert.equal(tracker.heading, 0);
});
