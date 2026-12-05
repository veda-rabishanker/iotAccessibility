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
  /** Metres to the side of the line, for cues from `DriftMonitor`. */
  offByM?: number;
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

export type DriftOptions = {
  /** Walking speed when nothing better is known (m/s). Blind cane travellers walk ~1 m/s. */
  speedMps?: number;
  /** Cue once the walker is this far to the side of the line (m), held for `holdS`. */
  cueM?: number;
  /** Cue at once past this (m), no hold. */
  urgentM?: number;
  holdS?: number;
  /** Back within this (m): the veer is over and the next one cues afresh. */
  releaseM?: number;
  /** Already turning back toward the line by at least this (degrees): don't nag. */
  turnBackDeg?: number;
  repeatS?: number;
  /** Heading average for "turning back" (about one stride, so the thigh twist cancels). */
  smoothS?: number;
  /** The first `checkS` of walking is compared with the curb direction... */
  checkS?: number;
  /** ...and if it is this far off, the walker turned while stepping off: use the walking
   * direction instead. */
  recheckDeg?: number;
};

/**
 * Turns a heading stream into "Veering left/right." cues from how far the walker has
 * drifted SIDEWAYS off the line they set out on, not from the heading angle.
 *
 * Why: blind walkers leave a 1.8 m crosswalk while their average heading error is only
 * 5-9 degrees (Kallie et al. 2007; Guth et al. 2017), so a 12-degree trigger fires after
 * they are already off it, and a steady 8-degree drift never fires at all. Sideways
 * distance is `sum(speed * dt * sin(heading - reference))`; it cues at ~0.75 m, which
 * leaves room before the edge of a typical crosswalk.
 *
 * The reference is the direction locked at the curb (standing still, so stride twist
 * doesn't bias it). If the first `checkS` of walking runs more than `recheckDeg` off it,
 * the walker turned as they stepped off and the walking direction is used instead.
 * Heading is relative (gyro), so compass error near cars and the pocket angle cancel.
 */
export class DriftMonitor {
  reference: number | null = null;
  /** Metres to the side of the line, positive = right. */
  lateralM = 0;
  /** Metres walked since the crossing started. */
  walkedM = 0;
  /** Set from GPS when it has a trustworthy speed; otherwise `speedMps` is used. */
  speedMps: number;
  private startT = 0;
  private lastT: number | null = null;
  private checked = false;
  private early: { t: number; h: number }[] = [];
  private recent: { t: number; h: number }[] = [];
  private offSince: number | null = null;
  private cuedThisVeer = false;
  private lastCueT = -Infinity;
  readonly o: Required<DriftOptions>;

  constructor(options: DriftOptions = {}) {
    this.o = {
      speedMps: options.speedMps ?? 1.0,
      cueM: options.cueM ?? 0.75,
      urgentM: options.urgentM ?? 1.2,
      holdS: options.holdS ?? 0.6,
      releaseM: options.releaseM ?? 0.4,
      turnBackDeg: options.turnBackDeg ?? 5,
      repeatS: options.repeatS ?? 3,
      smoothS: options.smoothS ?? 1.1,
      checkS: options.checkS ?? 2.5,
      recheckDeg: options.recheckDeg ?? 15,
    };
    this.speedMps = this.o.speedMps;
  }

  /** Start a crossing at `t`, heading `curbHeading` (degrees, positive = right). */
  start(t: number, curbHeading: number): void {
    this.reference = curbHeading;
    this.lateralM = 0;
    this.walkedM = 0;
    this.startT = t;
    this.lastT = t;
    this.checked = false;
    this.early = [];
    this.recent = [];
    this.offSince = null;
    this.cuedThisVeer = false;
    this.lastCueT = -Infinity;
  }

  /** Smoothed degrees off the reference (positive = right), or null before a start. */
  offsetDeg(): number | null {
    if (this.reference === null || this.recent.length === 0) return null;
    return this.recent.reduce((a, r) => a + r.h, 0) / this.recent.length - this.reference;
  }

  /**
   * The side the walker is still off to after a "Veering" cue, until they are back within
   * `releaseM` of the line (for the screen's veer arrow); null otherwise.
   */
  veeringSide(): VeerSide | null {
    if (!this.cuedThisVeer || Math.abs(this.lateralM) < this.o.releaseM) return null;
    return this.lateralM > 0 ? 'right' : 'left';
  }

  update(t: number, heading: number): VeerCue | null {
    if (this.reference === null || this.lastT === null) return null;
    const dt = Math.max(0, Math.min(0.25, t - this.lastT));
    this.lastT = t;
    this.recent.push({ t, h: heading });
    while (this.recent.length > 0 && this.recent[0].t < t - this.o.smoothS) this.recent.shift();

    if (!this.checked) {
      this.early.push({ t, h: heading });
      if (t - this.startT >= this.o.checkS) {
        this.checked = true;
        const walking = this.early.reduce((a, r) => a + r.h, 0) / this.early.length;
        if (Math.abs(walking - this.reference) > this.o.recheckDeg) {
          // Turned while stepping off: measure from the way they are actually walking.
          this.reference = walking;
          this.lateralM = 0;
        }
      }
    }

    const step = this.speedMps * dt;
    this.walkedM += step;
    this.lateralM += step * Math.sin(((heading - this.reference) * Math.PI) / 180);
    const off = Math.abs(this.lateralM);
    const side: VeerSide = this.lateralM > 0 ? 'right' : 'left';

    if (off < this.o.releaseM) {
      this.offSince = null;
      this.cuedThisVeer = false;
      return null;
    }
    if (off < this.o.cueM) {
      this.offSince = null;
      return null;
    }
    if (this.offSince === null) this.offSince = t;
    const urgent = off >= this.o.urgentM;
    if (!urgent && t - this.offSince < this.o.holdS) return null;
    // Already turning back toward the line: let them finish the correction.
    const smoothed = this.offsetDeg() ?? 0;
    const turningBack = side === 'right' ? smoothed <= -this.o.turnBackDeg : smoothed >= this.o.turnBackDeg;
    if (turningBack) return null;
    if (this.cuedThisVeer && t - this.lastCueT < this.o.repeatS) return null;
    this.lastCueT = t;
    this.cuedThisVeer = true;
    return {
      t,
      side,
      offByDeg: Math.round(Math.abs(smoothed) * 10) / 10,
      offByM: Math.round(off * 100) / 100,
      speech: `Veering ${side}.`,
    };
  }
}

export type CrossingState = 'walking' | 'standing' | 'crossing';

export type CrossingEvent =
  | { type: 'start'; t: number; lock: number; chained: boolean }
  | { type: 'cue'; t: number; cue: VeerCue }
  | { type: 'end'; t: number; reason: 'stopped' | 'turned' | 'timeout' | 'crossed' };

/**
 * Starts and ends veer monitoring on its own, with no button: a walker stops at the curb,
 * lines up, then steps off. Standing still for `standS` arms it; the direction is the
 * average of the latest still second (so re-aligning at the curb counts); walking off
 * starts the crossing with that direction locked.
 *
 * During a crossing, drifting about 0.75 m sideways cues "Veering left/right."
 * (`DriftMonitor`). A quick turn (more than `quickTurnDeg` within 1.5 s) is taken as
 * deliberate and not cued; turning `turnEndDeg` or more, stopping for `stopEndS`,
 * `maxCrossS` passing, or walking the crossing's length plus `pastEndM` ends it.
 * Set `crossingLengthM` (from the route) and `speedMps` (from GPS) when known.
 *
 * Feed it every gyroscope sample: `rate` is the gyro magnitude (rad/s), `heading` the
 * tracker's heading (degrees, positive = right). Set `armed` to limit starts to known
 * crossings (from the route); it is true by default, so any stop arms it.
 */
export class CrossingAssist {
  state: CrossingState = 'walking';
  /** Whether a stop may start a crossing. With a planned route, the app sets this from GPS
   * (near one of the route's crossings); without one it stays true, so any stop arms it. */
  armed = true;
  /** Length of the crossing being approached (m), from the route; null if unknown. */
  crossingLengthM: number | null = null;
  readonly monitor: DriftMonitor;
  private activity = 0;
  private lastT: number | null = null;
  private stillSince: number | null = null;
  private stillBuf: { t: number; h: number }[] = [];
  private candidate: number | null = null;
  private movingSince: number | null = null;
  private crossStart = 0;
  /** Set by the app when the next route crossing starts right after this one (a corner,
   * a median): the walker often goes straight on without stopping, so no stop can arm it. */
  chainNext = false;
  private chainUntil = -Infinity;
  private chainBuf: { t: number; h: number }[] = [];
  private offsets: { t: number; off: number }[] = [];
  /** Step times from the accelerometer (`updateAccel`). Once it has been fed, "moving" also
   * needs real steps, so turning the phone over in a hand is not walking (2026-12-04: veer
   * cues while standing still, phone in hand). Without it (tests, old callers), gyro only. */
  private steps: number[] = [];
  private accelSeen = false;
  private stepArmed = true;
  private readonly o: Required<Omit<CrossingAssistOptions, 'drift'>>;

  constructor(options: CrossingAssistOptions = {}) {
    this.o = {
      standS: options.standS ?? 1.5,
      stillActivity: options.stillActivity ?? 0.25,
      moveActivity: options.moveActivity ?? 0.6,
      moveS: options.moveS ?? 0.4,
      stopEndS: options.stopEndS ?? 1.0,
      maxCrossS: options.maxCrossS ?? 30,
      turnEndDeg: options.turnEndDeg ?? 45,
      quickTurnDeg: options.quickTurnDeg ?? 22,
      activityTauS: options.activityTauS ?? 0.3,
      pastEndM: options.pastEndM ?? 2,
      chainWithinS: options.chainWithinS ?? 20,
      chainSteadyS: options.chainSteadyS ?? 2.2,
      chainSteadyDeg: options.chainSteadyDeg ?? 6,
      stepHighG: options.stepHighG ?? 1.12,
      stepLowG: options.stepLowG ?? 1.0,
      stepWindowS: options.stepWindowS ?? 1.5,
      minSteps: options.minSteps ?? 2,
    };
    this.monitor = new DriftMonitor(options.drift);
  }

  /** Walking speed from GPS; ignored unless it looks like walking. */
  set speedMps(v: number | null) {
    this.monitor.speedMps = v !== null && v >= 0.4 && v <= 2.2 ? v : this.monitor.o.speedMps;
  }

  /** Feed every accelerometer sample: `t` on the same clock as `update`, `magG` the
   * magnitude in g (1 at rest). A step is a rise above `stepHighG` after a dip below `stepLowG`. */
  updateAccel(t: number, magG: number): void {
    this.accelSeen = true;
    if (this.stepArmed && magG > this.o.stepHighG) {
      this.steps.push(t);
      this.stepArmed = false;
    } else if (!this.stepArmed && magG < this.o.stepLowG) {
      this.stepArmed = true;
    }
    while (this.steps.length > 0 && this.steps[0] < t - 3) this.steps.shift();
  }

  /** Walking by the accelerometer: at least `minSteps` steps in the last `stepWindowS`. */
  private stepping(t: number): boolean {
    if (!this.accelSeen) return true;
    return this.steps.filter((s) => s >= t - this.o.stepWindowS).length >= this.o.minSteps;
  }

  update(t: number, rate: number, heading: number): CrossingEvent[] {
    const dt = this.lastT === null ? 0 : Math.max(0, Math.min(0.25, t - this.lastT));
    this.lastT = t;
    // Smoothed activity: a walking leg's gyro dips briefly mid-stride; standing stays low.
    this.activity += dt === 0 ? rate : (dt / (this.o.activityTauS + dt)) * (rate - this.activity);
    const still = this.activity < this.o.stillActivity;
    const moving = this.activity > this.o.moveActivity && this.stepping(t);

    if (still) {
      if (this.stillSince === null) this.stillSince = t;
      this.stillBuf.push({ t, h: heading });
      while (this.stillBuf.length > 0 && this.stillBuf[0].t < t - 1) this.stillBuf.shift();
      this.movingSince = null;
    } else {
      this.stillSince = null;
      this.stillBuf = [];
      if (moving && this.movingSince === null) this.movingSince = t;
      if (!moving) this.movingSince = null;
    }
    const stillFor = this.stillSince === null ? 0 : t - this.stillSince;
    const movingFor = this.movingSince === null ? 0 : t - this.movingSince;

    if (this.state === 'crossing') return this.crossing(t, heading, stillFor);

    // Chained crossing: once walking steadily again (the corner turned, or straight on over
    // a median), start the next crossing on that walking direction without a stop.
    if (this.state === 'walking' && t <= this.chainUntil && this.armed) {
      this.chainBuf.push({ t, h: heading });
      while (this.chainBuf.length > 0 && this.chainBuf[0].t < t - this.o.chainSteadyS) this.chainBuf.shift();
      const span = this.chainBuf.length > 0 ? t - this.chainBuf[0].t : 0;
      if (moving && span >= this.o.chainSteadyS * 0.95) {
        // Two halves of the window (one stride each) agree: the turn is over.
        const mid = t - this.o.chainSteadyS / 2;
        const mean = (xs: { h: number }[]) => xs.reduce((a, x) => a + x.h, 0) / Math.max(1, xs.length);
        const first = mean(this.chainBuf.filter((x) => x.t < mid));
        const second = mean(this.chainBuf.filter((x) => x.t >= mid));
        if (Math.abs(first - second) <= this.o.chainSteadyDeg) {
          const lock = mean(this.chainBuf);
          this.chainUntil = -Infinity;
          this.chainBuf = [];
          this.state = 'crossing';
          this.crossStart = t;
          this.offsets = [];
          this.monitor.start(t, lock);
          return [{ type: 'start', t, lock, chained: true }];
        }
      }
    }

    if (stillFor >= this.o.standS) {
      this.state = 'standing';
      this.candidate = this.stillBuf.reduce((a, s) => a + s.h, 0) / this.stillBuf.length;
    }
    if (this.state === 'standing' && this.armed && movingFor >= this.o.moveS && this.candidate !== null) {
      this.state = 'crossing';
      this.crossStart = t;
      this.offsets = [];
      this.monitor.start(t, this.candidate);
      return [{ type: 'start', t, lock: this.candidate, chained: false }];
    }
    return [];
  }

  private crossing(t: number, heading: number, stillFor: number): CrossingEvent[] {
    if (stillFor >= this.o.stopEndS) return this.end(t, 'stopped', 'standing');
    // No steps for a while: stopped, whatever the gyro says (a phone turned in the hand).
    if (this.accelSeen && !this.stepping(t) && t - this.crossStart > this.o.stepWindowS) {
      return this.end(t, 'stopped', 'standing');
    }
    if (t - this.crossStart > this.o.maxCrossS) return this.end(t, 'timeout', 'walking');
    const cue = this.monitor.update(t, heading);
    const off = this.monitor.offsetDeg() ?? 0;
    this.offsets.push({ t, off });
    while (this.offsets.length > 0 && this.offsets[0].t < t - 1.5) this.offsets.shift();
    if (Math.abs(off) >= this.o.turnEndDeg) return this.end(t, 'turned', 'walking');
    if (this.crossingLengthM !== null && this.monitor.walkedM >= this.crossingLengthM + this.o.pastEndM) {
      return this.end(t, 'crossed', 'walking');
    }
    if (!cue) return [];
    const change = Math.abs(off - this.offsets[0].off);
    if (change > this.o.quickTurnDeg) return []; // turning on purpose, not drifting
    return [{ type: 'cue', t, cue }];
  }

  private end(t: number, reason: 'stopped' | 'turned' | 'timeout' | 'crossed', next: CrossingState): CrossingEvent[] {
    this.state = next;
    this.candidate = null;
    this.chainBuf = [];
    this.chainUntil = this.chainNext && (reason === 'crossed' || reason === 'turned') ? t + this.o.chainWithinS : -Infinity;
    this.chainNext = false; // one chained start per flag; the app sets it again from the route
    if (next === 'standing') this.candidate = this.stillBuf.reduce((a, s) => a + s.h, 0) / Math.max(1, this.stillBuf.length);
    return [{ type: 'end', t, reason }];
  }
}

export type CrossingAssistOptions = {
  standS?: number;
  stillActivity?: number;
  moveActivity?: number;
  moveS?: number;
  stopEndS?: number;
  maxCrossS?: number;
  turnEndDeg?: number;
  quickTurnDeg?: number;
  activityTauS?: number;
  /** End the crossing this far past its far kerb (m), when its length is known. */
  pastEndM?: number;
  /** A chained crossing must start within this long after the last one ended (s)... */
  chainWithinS?: number;
  /** ...once the heading over this window (about two strides) is steady... */
  chainSteadyS?: number;
  /** ...to within this many degrees between its two halves. */
  chainSteadyDeg?: number;
  /** Step detection (only once `updateAccel` is fed): peak above / dip below, in g. */
  stepHighG?: number;
  stepLowG?: number;
  /** At least `minSteps` steps within `stepWindowS` counts as walking. */
  stepWindowS?: number;
  minSteps?: number;
  drift?: DriftOptions;
};
