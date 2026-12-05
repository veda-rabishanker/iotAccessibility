/**
 * The on-phone detector loop without the models: what `pipeline.py`'s `_infer_once`,
 * `_depth_once` and `_publish` do around the networks. Plus the frame gate that keeps only
 * the newest camera frame and paces the models to at most `INFER_PERIOD_MS`.
 *
 * Per camera frame (each at most once): the detector's boxes go to the tracker, moved by the
 * camera's own shift (`motion.ts`, from a 64x48 thumbnail) with weak boxes only continuing
 * tracks; the same thumbnail feeds the looming check (`looming.ts`: the middle of the view
 * closing in fast, any object); every `DEPTH_PERIOD_MS` the depth map goes through the
 * corridor check (`depth()`); an abrupt change of the whole view drops depth results from
 * before it; then the policy picks one cue from the tracks, looming and the latest confirmed
 * depth finding.
 *
 * Pure logic (no React Native imports) so it runs under `node --test`.
 */

import type { LiveCue } from '../live-cues';
import { analyse, confirm, INITIAL_CONFIRM, type ConfirmState, type DepthMap } from './corridor';
import { applyHoldMemory } from './hold-memory';
import { LoomingDetector } from './looming';
import { estimateShift, prepare, viewDiff, type Gray } from './motion';
import { decide, INITIAL_POLICY_STATE, type DepthFinding, type PolicyState } from './policy';
import { Tracker, type TrackView } from './tracker';
import { quiet, type Box, type Cue } from './types';

/** `pipeline.py`'s INFER_PERIOD (8 Hz), start to start. */
export const INFER_PERIOD_MS = 125;
/** `pipeline.py`'s DEPTH_PERIOD: run the depth model on at most one frame per 0.25 s. */
export const DEPTH_PERIOD_MS = 250;
/** A confirmed depth finding older than this is ignored (`pipeline.py`'s DEPTH_STALE_SECONDS). */
export const DEPTH_STALE_SECONDS = 0.8;
/** "The camera hasn't moved": thumbnails differ by less than this (0-255) since the last depth cue. */
export const STILL_DIFF = 6.0;
/**
 * An abrupt change of the whole view between passes (a hand or face entering or leaving, the
 * camera knocked): depth results from before it are dropped (`pipeline.py`'s SCENE_CUT_DIFF),
 * so a hand low in the frame cannot confirm a "Drop ahead" after it has gone.
 */
export const SCENE_CUT_DIFF = 30.0;
/** No new camera frame for this long counts as the camera gone (quiet, like the laptop). */
export const FRAME_STALE_MS = 2000;

export type LoopInput =
  | { kind: 'camera-missing' }
  | { kind: 'unsteady' }
  | { kind: 'model-missing' }
  | {
      kind: 'boxes';
      /** Full-score boxes (at least `CONFIDENCE_MIN`). */
      boxes: Box[];
      width: number;
      height: number;
      /** Weaker boxes (`LOW_CONFIDENCE_MIN` up to the floor): may only continue a track. */
      low?: Box[];
      /** This frame's 64x48 grey thumbnail (0-255), for the camera shift and the still test. */
      thumb?: Float32Array | null;
    };

/** What the last depth pass found: before and after the 3-pass confirmation. */
export type DepthResult = { raw: DepthFinding | null; confirmed: DepthFinding | null };

export class LiveDetectorLoop {
  private tracker = new Tracker();
  private policy: PolicyState = INITIAL_POLICY_STATE;
  private lastObstacle: Cue | null = null;
  private motionRef: Gray | null = null;
  private stillRef: Float32Array | null = null;
  private prevThumb: Float32Array | null = null;
  private looming = new LoomingDetector();
  private depthConfirm: ConfirmState = INITIAL_CONFIRM;
  private depthFinding: DepthFinding | null = null;
  private depthTime = -Infinity;
  /** For the test screen: the last pass's tracks and camera shift. */
  tracks: TrackView[] = [];
  shift: [number, number] = [0, 0];

  reset(): void {
    this.tracker.reset();
    this.policy = INITIAL_POLICY_STATE;
    this.lastObstacle = null;
    this.motionRef = null;
    this.stillRef = null;
    this.prevThumb = null;
    this.looming.reset();
    this.forgetDepth();
    this.tracks = [];
    this.shift = [0, 0];
  }

  private forgetDepth(): void {
    this.depthConfirm = INITIAL_CONFIRM;
    this.depthFinding = null;
    this.depthTime = -Infinity;
  }

  /**
   * One depth pass on the frame whose full-score `boxes` were just found (anything inside a
   * box is already explained). `now` is the same monotonic clock as `step`.
   */
  depth(closeness: DepthMap, boxes: readonly Box[], frameWidth: number, frameHeight: number, now: number): DepthResult {
    const raw = analyse(closeness, boxes, frameWidth, frameHeight);
    const [confirmed, state] = confirm(raw, this.depthConfirm);
    this.depthConfirm = state;
    this.depthFinding = confirmed;
    this.depthTime = now;
    return { raw, confirmed };
  }

  /**
   * One detector pass. `now` is a monotonic clock in seconds (tracker and holds);
   * `wallS` stamps obstacle cues like `time.time()` does on the laptop.
   */
  step(input: LoopInput, now: number, wallS: number): Cue {
    let cue: Cue;
    if (input.kind === 'boxes') {
      const thumb = input.thumb ?? null;
      if (thumb && this.prevThumb && viewDiff(thumb, this.prevThumb) > SCENE_CUT_DIFF) this.forgetDepth();
      this.prevThumb = thumb;
      let shift: [number, number] = [0, 0];
      if (thumb) {
        const motion = prepare(thumb);
        if (this.motionRef) shift = estimateShift(this.motionRef, motion, input.width, input.height);
        this.motionRef = motion;
      }
      this.shift = shift;
      const tracks = this.tracker.update(input.boxes, now, shift, input.low ?? []);
      this.tracks = tracks;
      const depth = now - this.depthTime <= DEPTH_STALE_SECONDS ? this.depthFinding : null;
      const still = thumb !== null && this.stillRef !== null && viewDiff(thumb, this.stillRef) < STILL_DIFF;
      // Class-free backstop: the middle of the view closing in fast.
      const looming = thumb ? this.looming.update(thumb, now) : null;
      [cue, this.policy] = decide(tracks, depth, input.width, input.height, now, this.policy, still, looming);
      if (cue.kind === 'obstacle' && thumb) this.stillRef = thumb;
      if (cue.kind === 'obstacle') cue = { ...cue, timestamp: wallS };
    } else {
      cue = quiet(input.kind);
      // An unusable or missing picture breaks the run of depth passes (`_depth_once`).
      this.forgetDepth();
      if (input.kind === 'camera-missing') {
        this.motionRef = null;
        this.prevThumb = null;
        this.looming.reset();
      }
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
