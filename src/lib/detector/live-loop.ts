/**
 * The on-phone detector loop without the model: what `pipeline.py`'s `_infer_once` and
 * `_publish` do around the network, in `--no-depth` mode. Plus the frame gate that keeps
 * only the newest camera frame and paces the model to at most `INFER_PERIOD_MS`.
 *
 * Pure logic (no React Native imports) so it runs under `node --test`.
 */

import type { LiveCue } from '../live-cues';
import { applyHoldMemory } from './hold-memory';
import { decide, INITIAL_POLICY_STATE, type PolicyState } from './policy';
import { Tracker } from './tracker';
import { quiet, type Box, type Cue } from './types';

/** `pipeline.py`'s INFER_PERIOD (8 Hz), start to start. */
export const INFER_PERIOD_MS = 125;
/** No new camera frame for this long counts as the camera gone (quiet, like the laptop). */
export const FRAME_STALE_MS = 2000;

export type LoopInput =
  | { kind: 'camera-missing' }
  | { kind: 'unsteady' }
  | { kind: 'model-missing' }
  | { kind: 'boxes'; boxes: Box[]; width: number; height: number };

export class LiveDetectorLoop {
  private tracker = new Tracker();
  private policy: PolicyState = INITIAL_POLICY_STATE;
  private lastObstacle: Cue | null = null;

  reset(): void {
    this.tracker.reset();
    this.policy = INITIAL_POLICY_STATE;
    this.lastObstacle = null;
  }

  /**
   * One detector pass. `now` is a monotonic clock in seconds (tracker and holds);
   * `wallS` stamps obstacle cues like `time.time()` does on the laptop.
   */
  step(input: LoopInput, now: number, wallS: number): Cue {
    let cue: Cue;
    if (input.kind === 'boxes') {
      const tracks = this.tracker.update(input.boxes, now);
      // No depth model on the phone yet, so `still` (which only gates depth cues) is false.
      [cue, this.policy] = decide(tracks, null, input.width, input.height, now, this.policy, false);
      if (cue.kind === 'obstacle') cue = { ...cue, timestamp: wallS };
    } else {
      cue = quiet(input.kind);
    }
    const [published, remembered] = applyHoldMemory(cue, this.lastObstacle);
    this.lastObstacle = remembered;
    return published;
  }
}

/** The phone's version of the laptop reply that `parseLiveCue` reads: obstacle cues only. */
export function toLiveCue(cue: Cue, frameAtS: number, nowS: number): LiveCue | null {
  if (cue.kind !== 'obstacle' || cue.speech === '') return null;
  return {
    speech: cue.speech,
    reason: cue.reason,
    side: cue.side,
    className: cue.className,
    distance: cue.distance,
    timestamp: cue.timestamp,
    ageS: nowS - frameAtS,
  };
}

/**
 * Holds only the newest frame; older ones are dropped, never queued. `take()` hands it out
 * when the model is free, the frame has not been used yet, and at least `periodMs` has passed
 * since the last pass started.
 */
export class NewestFrame<T> {
  private frame: { value: T; seq: number; atMs: number } | null = null;
  private seq = 0;
  private usedSeq = 0;
  private busy = false;
  private lastStartMs = -Infinity;

  private readonly periodMs: number;

  constructor(periodMs: number = INFER_PERIOD_MS) {
    this.periodMs = periodMs;
  }

  put(value: T, atMs: number): void {
    this.seq += 1;
    this.frame = { value, seq: this.seq, atMs };
  }

  /** Arrival time (ms) of the newest frame, or null if none yet. */
  newestAtMs(): number | null {
    return this.frame?.atMs ?? null;
  }

  take(nowMs: number): { value: T; atMs: number } | null {
    if (this.busy || !this.frame || this.frame.seq === this.usedSeq) return null;
    if (nowMs - this.lastStartMs < this.periodMs) return null;
    this.busy = true;
    this.lastStartMs = nowMs;
    this.usedSeq = this.frame.seq;
    const { value, atMs } = this.frame;
    return { value, atMs };
  }

  done(): void {
    this.busy = false;
  }

  clear(): void {
    this.frame = null;
    this.busy = false;
  }
}
