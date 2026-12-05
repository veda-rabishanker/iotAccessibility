/// <reference types="node" />
// Run: node --experimental-strip-types --test src/lib/veer.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CrossingAssist, DriftMonitor, HeadingTracker, SettleDetector, VeerMonitor, type CrossingEvent, type Vec3 } from './veer.ts';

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

/**
 * The real pocket walk that failed (iPhone, front right pocket, upside down): heading at
 * 0.22 s steps, gyro magnitude from the raw log. Pocketing 0.5-4.3 s, standing 4.4-7.9 s at
 * about -77.7, walking 8-22 s with stride wobble around the same heading.
 */
function realPocketWalk(): { t: number; heading: number; rate: number }[] {
  const out: { t: number; heading: number; rate: number }[] = [];
  const pocketing = [0, -0.4, -0.3, -3.5, -3.7, 50.4, -2, -9.9, -1.8, 11, 6.5, -16.3, -31.7, -40.3, -48.8, -39.4, -41.4, -62.1, -56.5, -76.1];
  pocketing.forEach((h, i) => out.push({ t: i * 0.22, heading: h, rate: i < 2 ? 0.05 : 3 }));
  for (let t = 4.4; t < 7.95; t += 0.22) out.push({ t, heading: -77.7 + 0.3 * Math.sin(t), rate: 0.05 });
  for (let t = 8.0; t < 22; t += 0.22) out.push({ t, heading: -78 + 14 * Math.sin(2 * Math.PI * 0.9 * t), rate: 2 });
  return out;
}

function runWithSettle(samples: { t: number; heading: number; rate: number }[]) {
  const settle = new SettleDetector();
  const monitor = new VeerMonitor();
  let locked = false;
  let lockedAt: number | null = null;
  const cues = [];
  for (const s of samples) {
    if (!locked) {
      const r = settle.update(s.t, s.rate, s.heading);
      if (r && 'lock' in r) {
        monitor.lock(r.lock);
        locked = true;
        lockedAt = r.lock;
      } else if (r) {
        monitor.lock(null);
        locked = true;
      } else {
        continue;
      }
    }
    const cue = monitor.update(s.t, s.heading);
    if (cue) cues.push(cue);
  }
  return { cues, lockedAt };
}

test('real pocket walk: locks after the phone settles, then stays quiet walking straight', () => {
  const { cues, lockedAt } = runWithSettle(realPocketWalk());
  assert.ok(lockedAt !== null && Math.abs(lockedAt + 77.7) < 1, `locked at ${lockedAt}`);
  assert.deepEqual(cues, []);
});

test('the old fixed-delay lock reproduces the false "veering left" on that walk', () => {
  // 3 s settle + the monitor's own 2 s window, as before: it averages in the pocketing.
  const monitor = new VeerMonitor();
  const cues = realPocketWalk()
    .filter((s) => s.t >= 3)
    .map((s) => monitor.update(s.t, s.heading))
    .filter((c) => c !== null);
  assert.ok(cues.length > 0 && cues[0].side === 'left');
});

test('settle: a brief pause while still pocketing is not enough', () => {
  const settle = new SettleDetector();
  assert.equal(settle.update(0.5, 0.1, 5), null);
  assert.equal(settle.update(1.2, 0.1, 5), null); // still only 0.7 s
  assert.equal(settle.update(1.3, 2.0, 30), null); // moved again: start over
  assert.equal(settle.update(1.5, 0.1, -40), null);
  assert.deepEqual(settle.update(2.6, 0.1, -40), { lock: -40 });
});

test('settle: never still within 8 s falls back to locking while walking', () => {
  const settle = new SettleDetector();
  let result = null;
  for (let t = 0; t <= 8.1 && !result; t += 0.1) result = settle.update(t, 2.0, 0);
  assert.deepEqual(result, { fallback: true });
});

// ---- Automatic crossing start/end -------------------------------------------------

type Segment = { seconds: number; kind: 'walk' | 'stand'; heading: (t: number) => number };

/** Gyro activity and heading at 50 Hz: walking has stride wobble and a busy gyro. */
function day(segments: Segment[]): { t: number; rate: number; heading: number }[] {
  const out: { t: number; rate: number; heading: number }[] = [];
  let t0 = 0;
  for (const seg of segments) {
    for (let i = 0; i < seg.seconds * 50; i++) {
      const local = i / 50;
      const t = t0 + local;
      const walking = seg.kind === 'walk';
      const stride = walking ? 14 * Math.sin(2 * Math.PI * 0.9 * t) : 0.3 * Math.sin(t);
      // Walking gyro magnitude swings 0.2-2.5 rad/s with the stride; standing ~0.05.
      const rate = walking ? 1.3 + 1.1 * Math.sin(2 * Math.PI * 1.8 * t) : 0.05;
      out.push({ t, rate, heading: seg.heading(local) + stride });
    }
    t0 += seg.seconds;
  }
  return out;
}

function events(samples: { t: number; rate: number; heading: number }[]): CrossingEvent[] {
  const assist = new CrossingAssist();
  return samples.flatMap((s) => assist.update(s.t, s.rate, s.heading));
}

const straight = (h: number) => () => h;

test('crossing: stop at the curb, then walk off, starts a crossing locked on the curb direction', () => {
  const ev = events(day([
    { seconds: 6, kind: 'walk', heading: straight(0) },
    { seconds: 4, kind: 'stand', heading: straight(30) }, // turned to face the crossing
    { seconds: 12, kind: 'walk', heading: straight(30) },
  ]));
  const start = ev.find((e) => e.type === 'start');
  assert.ok(start && start.type === 'start' && Math.abs(start.lock - 30) < 2, JSON.stringify(start));
  assert.ok(start.t >= 10 && start.t <= 11, `started at ${start.t}`);
  assert.equal(ev.filter((e) => e.type === 'cue').length, 0);
});

test('crossing: a slow drift right during the crossing cues right', () => {
  const ev = events(day([
    { seconds: 4, kind: 'stand', heading: straight(0) },
    { seconds: 3, kind: 'walk', heading: straight(0) },
    { seconds: 10, kind: 'walk', heading: (t) => 3 * t },
  ]));
  const cues = ev.filter((e) => e.type === 'cue');
  assert.ok(cues.length > 0 && cues.every((c) => c.type === 'cue' && c.cue.side === 'right'));
});

test('crossing: re-aligning at the curb uses the latest direction', () => {
  const ev = events(day([
    { seconds: 2, kind: 'stand', heading: straight(0) },
    { seconds: 0.4, kind: 'walk', heading: (t) => 40 * t }, // shuffle round
    { seconds: 2.5, kind: 'stand', heading: straight(16) },
    { seconds: 6, kind: 'walk', heading: straight(16) },
  ]));
  const start = ev.find((e) => e.type === 'start');
  assert.ok(start && start.type === 'start' && Math.abs(start.lock - 16) < 2, JSON.stringify(start));
  assert.equal(ev.filter((e) => e.type === 'cue').length, 0);
});

test('crossing: walking without stopping never starts one', () => {
  const ev = events(day([{ seconds: 40, kind: 'walk', heading: (t) => (t < 20 ? 0 : 25) }]));
  assert.deepEqual(ev, []);
});

test('crossing: a short pause (under 1.5 s) does not arm it', () => {
  const ev = events(day([
    { seconds: 5, kind: 'walk', heading: straight(0) },
    { seconds: 1, kind: 'stand', heading: straight(0) },
    { seconds: 8, kind: 'walk', heading: straight(0) },
  ]));
  assert.deepEqual(ev, []);
});

test('crossing: turning the corner onto the far sidewalk ends it without a cue', () => {
  const ev = events(day([
    { seconds: 4, kind: 'stand', heading: straight(0) },
    { seconds: 8, kind: 'walk', heading: straight(0) },
    { seconds: 1.5, kind: 'walk', heading: (t) => -60 * t }, // 90 degrees left, quickly
    { seconds: 6, kind: 'walk', heading: straight(-90) },
  ]));
  assert.equal(ev.filter((e) => e.type === 'cue').length, 0);
  const end = ev.find((e) => e.type === 'end');
  assert.ok(end && end.type === 'end' && end.reason === 'turned', JSON.stringify(end));
});

test('crossing: stopping on the far side ends it', () => {
  const ev = events(day([
    { seconds: 4, kind: 'stand', heading: straight(0) },
    { seconds: 10, kind: 'walk', heading: straight(0) },
    { seconds: 3, kind: 'stand', heading: straight(0) },
  ]));
  const end = ev.find((e) => e.type === 'end');
  assert.ok(end && end.type === 'end' && end.reason === 'stopped', JSON.stringify(end));
});

test('crossing: ends after 30 s of walking', () => {
  const ev = events(day([
    { seconds: 4, kind: 'stand', heading: straight(0) },
    { seconds: 40, kind: 'walk', heading: straight(0) },
  ]));
  const end = ev.find((e) => e.type === 'end');
  assert.ok(end && end.type === 'end' && end.reason === 'timeout', JSON.stringify(end));
});

test('crossing: the real pocket walk starts on its own when walking off, locked at -77.7, no cues', () => {
  const assist = new CrossingAssist();
  const ev = realPocketWalk().flatMap((s) => assist.update(s.t, s.rate, s.heading));
  const start = ev.find((e) => e.type === 'start');
  assert.ok(start && start.type === 'start' && Math.abs(start.lock + 77.7) < 1, JSON.stringify(start));
  assert.ok(start.t >= 7.9 && start.t <= 9, `started at ${start.t}`);
  assert.equal(ev.filter((e) => e.type === 'cue').length, 0);
});

test('crossing: not armed (no route crossing nearby) means a stop does not start one', () => {
  const assist = new CrossingAssist();
  assist.armed = false;
  const samples = day([
    { seconds: 4, kind: 'stand', heading: straight(0) },
    { seconds: 6, kind: 'walk', heading: straight(0) },
  ]);
  assert.deepEqual(samples.flatMap((s) => assist.update(s.t, s.rate, s.heading)), []);
  // Arriving at a crossing (armed) while standing: walking off now starts it.
  const later = new CrossingAssist();
  const ev = day([
    { seconds: 4, kind: 'stand', heading: straight(0) },
    { seconds: 6, kind: 'walk', heading: straight(0) },
  ]).flatMap((s) => later.update(s.t, s.rate, s.heading));
  assert.equal(ev.filter((e) => e.type === 'start').length, 1);
});

// ---- Sideways drift (DriftMonitor) -----------------------------------------------
// Blind walkers leave a crosswalk while their heading is only 5-9 degrees off, so cues
// come from metres to the side, not from the angle.

/** Feed a crossing to a DriftMonitor at 50 Hz with stride twist; returns cues and the
 * monitor. `heading(t)` is degrees off the curb direction, positive = right. */
function drift(seconds: number, heading: (t: number) => number, twistDeg = 14) {
  const m = new DriftMonitor();
  m.start(0, 0);
  const cues = [];
  for (let i = 1; i <= seconds * 50; i++) {
    const t = i / 50;
    const cue = m.update(t, heading(t) + twistDeg * Math.sin(2 * Math.PI * 0.9 * t));
    if (cue) cues.push({ ...cue, lateralM: m.lateralM });
  }
  return { cues, m };
}

test('drift: a steady 8-degree drift (never cued by the old 12-degree rule) cues before 1 m off', () => {
  // Facing straight for the first 3 s (passes the step-off check), then 8 degrees right.
  const { cues } = drift(20, (t) => (t < 3 ? 0 : 8));
  assert.ok(cues.length > 0, 'expected a cue');
  assert.equal(cues[0].side, 'right');
  assert.ok(cues[0].lateralM >= 0.75 && cues[0].lateralM < 1.0, `cued at ${cues[0].lateralM.toFixed(2)} m`);
  // The old heading rule on the same walk: silent.
  assert.deepEqual(cuesFor(walk(20, (t) => -8 * Math.min(1, Math.max(0, (t - 3) / 0.5)))), []);
});

test('drift: a slow 1 deg/s curve to the left cues left before 1 m off', () => {
  const { cues } = drift(20, (t) => -1 * t);
  assert.ok(cues.length > 0 && cues[0].side === 'left');
  assert.ok(Math.abs(cues[0].lateralM) < 1.0, `cued at ${cues[0].lateralM.toFixed(2)} m`);
});

test('drift: walking straight for 30 s with stride twist never cues', () => {
  const { cues, m } = drift(30, () => 0, 18);
  assert.deepEqual(cues, []);
  assert.ok(Math.abs(m.lateralM) < 0.2, `ended ${m.lateralM.toFixed(2)} m off`);
});

test('drift: no repeat while the walker is already turning back toward the line', () => {
  // 10 degrees right until past the cue, then turn back 15 degrees left of the line. The
  // only cue is the first one, until the over-correction itself goes 0.75 m left.
  const { cues } = drift(16, (t) => (t < 7 ? 10 : -15));
  assert.equal(cues[0].side, 'right');
  assert.ok(cues.slice(1).every((c) => c.side === 'left'), JSON.stringify(cues.map((c) => [c.t, c.side])));
});

test('drift: still off and not correcting, it repeats every 3 s', () => {
  const { cues } = drift(16, () => 10);
  assert.ok(cues.length >= 3, `got ${cues.length}`);
  for (let i = 1; i < cues.length; i++) assert.ok(cues[i].t - cues[i - 1].t >= 3 - 1e-9);
});

test('drift: turning while stepping off re-measures from the walking direction', () => {
  // Locked facing 0 at the curb, but walked off at 20 degrees and kept straight on that.
  const { cues, m } = drift(15, () => 20);
  assert.deepEqual(cues, []);
  assert.ok(m.reference !== null && Math.abs(m.reference - 20) < 3, `reference ${m.reference}`);
});

test('drift: faster walking (GPS speed) reaches the cue distance sooner', () => {
  const at = (speed: number) => {
    const m = new DriftMonitor();
    m.start(0, 0);
    m.speedMps = speed;
    for (let i = 1; i <= 1000; i++) {
      const cue = m.update(i / 50, 10);
      if (cue) return i / 50;
    }
    return Infinity;
  };
  assert.ok(at(1.4) < at(0.8));
});

test('crossing: ends on its own once past the far kerb when the length is known', () => {
  const assist = new CrossingAssist();
  assist.crossingLengthM = 12;
  const ev = day([
    { seconds: 4, kind: 'stand', heading: straight(0) },
    { seconds: 25, kind: 'walk', heading: straight(0) },
  ]).flatMap((s) => assist.update(s.t, s.rate, s.heading));
  const end = ev.find((e) => e.type === 'end');
  // 14 m at 1 m/s after stepping off at ~4.4 s.
  assert.ok(end && end.type === 'end' && end.reason === 'crossed' && end.t > 17 && end.t < 20, JSON.stringify(end));
});

// ---- Back-to-back crossings ------------------------------------------------------

test('chained: cross, turn the corner without stopping, and the next crossing starts on the new direction', () => {
  const assist = new CrossingAssist();
  assist.crossingLengthM = 10;
  assist.chainNext = true;
  const ev = day([
    { seconds: 4, kind: 'stand', heading: straight(0) },
    { seconds: 13, kind: 'walk', heading: straight(0) }, // crosses, ends at 12 m
    { seconds: 1.5, kind: 'walk', heading: (t) => 60 * t }, // turns the corner right
    { seconds: 15, kind: 'walk', heading: straight(90) }, // straight onto the next crossing
  ]).flatMap((s) => assist.update(s.t, s.rate, s.heading));
  const starts = ev.filter((e) => e.type === 'start');
  assert.equal(starts.length, 2, JSON.stringify(ev));
  const second = starts[1];
  assert.ok(second.type === 'start' && Math.abs(second.lock - 90) < 4, JSON.stringify(second));
  assert.ok(second.t > 17 && second.t < 21.5, `second start at ${second.t}`);
  assert.equal(ev.filter((e) => e.type === 'cue').length, 0);
});

test('chained: straight over a median (no turn) starts the second crossing too', () => {
  const assist = new CrossingAssist();
  assist.crossingLengthM = 8;
  assist.chainNext = true;
  const ev = day([
    { seconds: 4, kind: 'stand', heading: straight(0) },
    { seconds: 25, kind: 'walk', heading: straight(0) },
  ]).flatMap((s) => assist.update(s.t, s.rate, s.heading));
  assert.equal(ev.filter((e) => e.type === 'start').length, 2, JSON.stringify(ev));
});

test('not chained: after a crossing, walking on along the sidewalk starts nothing', () => {
  const assist = new CrossingAssist();
  assist.crossingLengthM = 10;
  const ev = day([
    { seconds: 4, kind: 'stand', heading: straight(0) },
    { seconds: 30, kind: 'walk', heading: straight(0) },
  ]).flatMap((s) => assist.update(s.t, s.rate, s.heading));
  assert.equal(ev.filter((e) => e.type === 'start').length, 1);
});

/** Like `events`, also feeding the accelerometer: 1 g, plus a step peak every 0.5 s when `stepping`. */
function eventsWithSteps(samples: { t: number; rate: number; heading: number }[], stepping: (t: number) => boolean): CrossingEvent[] {
  const assist = new CrossingAssist();
  return samples.flatMap((s) => {
    const peak = stepping(s.t) && s.t % 0.5 < 0.08;
    assist.updateAccel(s.t, peak ? 1.3 : 0.98);
    return assist.update(s.t, s.rate, s.heading);
  });
}

test('crossing: a phone turned over in the hand (gyro busy, no steps) is not a crossing', () => {
  const ev = eventsWithSteps(
    day([
      { seconds: 4, kind: 'stand', heading: straight(0) },
      { seconds: 10, kind: 'walk', heading: (t) => 3 * t }, // gyro looks like walking and drifting
    ]),
    () => false,
  );
  assert.equal(ev.filter((e) => e.type === 'start' || e.type === 'cue').length, 0);
});

test('crossing: with real steps it starts and cues as before', () => {
  const ev = eventsWithSteps(
    day([
      { seconds: 4, kind: 'stand', heading: straight(0) },
      { seconds: 3, kind: 'walk', heading: straight(0) },
      { seconds: 10, kind: 'walk', heading: (t) => 3 * t },
    ]),
    (t) => t >= 4,
  );
  assert.ok(ev.some((e) => e.type === 'start'));
  assert.ok(ev.some((e) => e.type === 'cue'));
});

test('drift: the veer arrow side stays after the cue until the walker is back near the line', () => {
  // 8 degrees right for 9 s (cued), then 10 degrees left back to the line.
  const m = new DriftMonitor();
  m.start(0, 0);
  let cuedAt: number | null = null;
  const sides: { t: number; side: string | null; lat: number }[] = [];
  for (let i = 1; i <= 20 * 50; i++) {
    const t = i / 50;
    const cue = m.update(t, t < 3 ? 0 : t < 12 ? 8 : -10);
    if (cue && cuedAt === null) cuedAt = t;
    sides.push({ t, side: m.veeringSide(), lat: m.lateralM });
  }
  assert.ok(cuedAt !== null);
  assert.ok(sides.filter((s) => s.t < cuedAt!).every((s) => s.side === null), 'nothing before the cue');
  assert.ok(sides.filter((s) => s.t >= cuedAt! && s.t < 12).every((s) => s.side === 'right'), 'right while still off');
  const back = sides.find((s) => s.t > 12 && Math.abs(s.lat) < 0.4);
  assert.ok(back && back.side === null, 'cleared once back within 0.4 m');
});
