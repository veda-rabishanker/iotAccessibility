/**
 * Veer detection for street crossings, from the phone's motion sensors.
 *
 * The phone sits in a trouser pocket at an unknown tilt, so heading is measured as the
 * gyroscope's turn rate about the gravity direction (from the accelerometer). That is the
 * walker's turn regardless of how the phone sits. Only the change since the crossing
 * started matters, so a fixed angle between pocket and body cancels out.
 *
 * Every step twists the thigh 10-20 degrees back and forth; `VeerMonitor` averages the
 * heading over about two strides before comparing it with the locked heading.
 *
 * It catches turning off course. It cannot see a walker who keeps facing straight but
 * drifts sideways. The same logic, tuned on camera data, lives in
 * computer-vision/detector/veer.py.
 *
 * Pure functions only (no React Native imports) so it runs under Node for tests:
 *   node --experimental-strip-types --test src/lib/veer.test.ts
 */

export type Vec3 = { x: number; y: number; z: number };

export type VeerSide = 'left' | 'right';

export type VeerCue = {
  t: number;
  side: VeerSide;
  offByDeg: number;
  speech: string;
};

const RAD_TO_DEG = 180 / Math.PI;

function norm(v: Vec3): number {
  return Math.hypot(v.x, v.y, v.z);
}

/**
 * Integrates the turn about gravity into a heading in degrees, positive = turned right.
 *
 * `gyro` is the gyroscope in rad/s (Expo `Gyroscope`, device axes). `accel` is the
 * accelerometer (Expo `Accelerometer`, any unit). On iOS the accelerometer reads gravity
 * as pointing down, so its low-passed direction is "down"; a right turn (clockwise seen
 * from above) is then a positive rotation about "down". `downSign` flips this if a
 * platform reports the opposite (the test screen's turn check shows which).
 */
export class HeadingTracker {
  heading = 0;
  private down: Vec3 | null = null;
  private lastT: number | null = null;
  private lastAccelT: number | null = null;
  private readonly gravityTauS: number;
  private readonly downSign: number;

  constructor(options: { gravityTauS?: number; downSign?: 1 | -1 } = {}) {
    this.gravityTauS = options.gravityTauS ?? 1.0;
    this.downSign = options.downSign ?? 1;
  }

  reset(): void {
    this.heading = 0;
    this.down = null;
    this.lastT = null;
    this.lastAccelT = null;
  }

  /** Feed the latest accelerometer reading (any rate). */
  updateAccel(t: number, accel: Vec3): void {
    const previous = this.lastAccelT;
    this.lastAccelT = t;
    if (!this.down || previous === null || t - previous > 0.5) {
      this.down = { ...accel };
      return;
    }
    // Low-pass: gravity changes slowly; steps add sharp jolts on top of it.
    const dt = Math.max(0, t - previous);
    const a = dt / (this.gravityTauS + dt);
    this.down = {
      x: this.down.x + a * (accel.x - this.down.x),
      y: this.down.y + a * (accel.y - this.down.y),
      z: this.down.z + a * (accel.z - this.down.z),
    };
  }

  /** Feed a gyroscope reading (rad/s). Returns the heading so far, in degrees. */
  updateGyro(t: number, gyro: Vec3): number {
    const previous = this.lastT;
    this.lastT = t;
    if (previous === null || !this.down) return this.heading;
    const dt = t - previous;
    if (dt <= 0 || dt > 0.25) return this.heading; // Gap (app paused): skip, don't guess.
    const length = norm(this.down);
    if (length === 0) return this.heading;
    const yawRate =
      (this.downSign * (gyro.x * this.down.x + gyro.y * this.down.y + gyro.z * this.down.z)) / length;
    this.heading += yawRate * dt * RAD_TO_DEG;
    return this.heading;
  }
}

/**
 * Decides when to lock the crossing direction: once the phone has been still for `stillS`
 * (the walker standing at the curb, the phone settled in the pocket), lock on the average
 * heading of that still spell.
 *
 * Locking on a fixed delay failed on a real phone: pocketing took ~4.3 s, the lock averaged
 * in the pocketing rotation, and the walker was "17 degrees left" before taking a step.
 * If the walker never stands still, `update` returns `fallback` after `maxS` so the
 * monitor can lock on its smoothed walking heading instead.
 */
export class SettleDetector {
  private stillSince: number | null = null;
  private stillHeadings: number[] = [];
  readonly stillRate: number;
  readonly stillS: number;
  readonly minS: number;
  readonly maxS: number;

  constructor(options: { stillRate?: number; stillS?: number; minS?: number; maxS?: number } = {}) {
    this.stillRate = options.stillRate ?? 0.35; // rad/s: below this the phone counts as still
    this.stillS = options.stillS ?? 1.0;
    this.minS = options.minS ?? 1.0;
    this.maxS = options.maxS ?? 8.0;
  }

  reset(): void {
    this.stillSince = null;
    this.stillHeadings = [];
  }

  /** `t` seconds since Start, `rate` the gyro magnitude (rad/s), `heading` in degrees. */
  update(t: number, rate: number, heading: number): { lock: number } | { fallback: true } | null {
    if (rate > this.stillRate) {
      this.stillSince = null;
      this.stillHeadings = [];
    } else {
      if (this.stillSince === null) this.stillSince = t;
      this.stillHeadings.push(heading);
      if (t >= this.minS && t - this.stillSince >= this.stillS) {
        const mean = this.stillHeadings.reduce((a, h) => a + h, 0) / this.stillHeadings.length;
        return { lock: mean };
      }
    }
    return t >= this.maxS ? { fallback: true } : null;
  }
}

/**
 * Turns a heading stream into "Veering left/right." cues during a crossing.
 *
 * The heading is averaged over `smoothS` (two strides in a trouser pocket). A cue fires
 * when that average is more than `thresholdDeg` off the locked heading for `holdS`, repeats
 * every `repeatS` while still off, and resets once the walker is back within `releaseDeg`.
 */
export class VeerMonitor {
  locked: number | null = null;
  private recent: { t: number; h: number }[] = [];
  private offSince: number | null = null;
  private offSide: VeerSide | null = null;
  private lastCueT = -Infinity;
  private cuedThisVeer = false;
  readonly thresholdDeg: number;
  readonly holdS: number;
  readonly releaseDeg: number;
  readonly smoothS: number;
  readonly repeatS: number;

  constructor(
    options: { thresholdDeg?: number; holdS?: number; releaseDeg?: number; smoothS?: number; repeatS?: number } = {},
  ) {
    this.thresholdDeg = options.thresholdDeg ?? 12;
    this.holdS = options.holdS ?? 1;
    this.releaseDeg = options.releaseDeg ?? 6;
    this.smoothS = options.smoothS ?? 2;
    this.repeatS = options.repeatS ?? 2.5;
  }

  /** Start a crossing. With no heading, the first smoothed reading becomes the lock. */
  lock(heading: number | null = null): void {
    this.locked = heading;
    this.recent = [];
    this.offSince = null;
    this.offSide = null;
    this.lastCueT = -Infinity;
    this.cuedThisVeer = false;
  }

  smoothed(): number | null {
    if (this.recent.length === 0) return null;
    return this.recent.reduce((sum, r) => sum + r.h, 0) / this.recent.length;
  }

  /** Degrees off the locked heading (positive = right), or null before the lock. */
  offset(): number | null {
    const s = this.smoothed();
    return s === null || this.locked === null ? null : s - this.locked;
  }

  update(t: number, heading: number): VeerCue | null {
    this.recent.push({ t, h: heading });
    while (this.recent.length > 0 && this.recent[0].t < t - this.smoothS) this.recent.shift();
    const current = this.smoothed() as number;
    if (this.locked === null) {
      // Wait for a full smoothing window so the lock isn't one twisted step.
      if (t - this.recent[0].t >= this.smoothS * 0.9) this.locked = current;
      return null;
    }
    const off = current - this.locked;
    const side: VeerSide = off > 0 ? 'right' : 'left';
    if (Math.abs(off) <= this.releaseDeg || (this.offSide !== null && side !== this.offSide)) {
      this.offSince = null;
      this.offSide = null;
      this.cuedThisVeer = false;
    }
    if (Math.abs(off) < this.thresholdDeg) return null;
    if (this.offSince === null) {
      this.offSince = t;
      this.offSide = side;
    }
    if (t - this.offSince < this.holdS) return null;
    if (this.cuedThisVeer && t - this.lastCueT < this.repeatS) return null;
    this.lastCueT = t;
    this.cuedThisVeer = true;
    return { t, side, offByDeg: Math.round(Math.abs(off) * 10) / 10, speech: `Veering ${side}.` };
  }
}
