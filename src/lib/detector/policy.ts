/**
 * Turn tracked detections (and, on the laptop, a depth finding) into one walking cue.
 * Mirrors `computer-vision/detector/policy.py`. The phone runs the detector only (no depth
 * model yet, like the laptop's `--no-depth`), so it always passes `depth = null`; the depth
 * branches are kept so the two stay line-for-line comparable and a phone depth model can
 * plug in later.
 *
 * Choosing, most urgent first (only the winner is cued):
 * 1. something closing in: a tracked box growing fast that is a person/vehicle anywhere, or
 *    anything else in the walking path; else the view itself growing fast (`looming.py` /
 *    `looming.ts`)
 * 2. drop (depth)
 * 3. the NEAREST of: head height (depth), a named obstacle in the path, or (only with no
 *    named one) an unnamed obstacle in the path (depth). "Very near" beats "near"; on a tie,
 *    head height > named > unnamed.
 *
 * The same cue is held for `HOLD_SECONDS`; during a hold only a strictly more urgent cue may
 * interrupt, including the same cue getting nearer ("near" to "very near"). The policy never says the path is clear.
 *
 * Pure logic (no React Native imports) so it runs under `node --test`.
 */

import { isConfirmed, type TrackView } from './tracker';
import { quiet, type Box, type Cue } from './types';
import { SPOKEN_BY_CLASS } from './vocab';

export const HOLD_SECONDS = 4.0;
export const LEFT_FRACTION = 0.35;
export const RIGHT_FRACTION = 0.65;
export const NEAR_BOTTOM_FRACTION = 0.55;
export const NEAR_HEIGHT_FRACTION = 0.12;
export const VERY_NEAR_BOTTOM_FRACTION = 0.9;
export const VERY_NEAR_HEIGHT_FRACTION = 0.5;
export const CONTACT_SECONDS = 3.0;
export const VERY_NEAR_CONTACT_SECONDS = 1.5;
export const VERY_NEAR_DEPTH_STRENGTH = 0.6;

const PRIORITY: Record<string, number> = {
  approaching: 50,
  drop: 45,
  head: 40,
  pass: 20,
  blocked: 20,
  path: 10,
};
const ALWAYS_FIRST = new Set(['approaching', 'drop']);
const VERY_NEAR_BONUS = 100;
const ALWAYS_FIRST_VERY_NEAR = 2;

/** `corridor.py`'s DepthFinding; always null on the phone for now. */
export type DepthFinding = { kind: 'drop' | 'head' | 'path'; strength: number };
/** `looming.py` / `looming.ts`'s LoomingFinding. */
export type LoomingFinding = { side: string; secondsToContact: number };

type Key = string;

export type PolicyState = {
  key: Key | null;
  priority: number;
  holdUntil: number;
  /** Every cue spoken while the camera has stayed still since (any source; all of them, as a
   * still view can alternate between two). */
  spokenStill: readonly Key[];
};

export const INITIAL_POLICY_STATE: PolicyState = { key: null, priority: 0, holdUntil: 0, spokenStill: [] };

function keyOf(cue: Cue): Key {
  return JSON.stringify([cue.reason, cue.className, cue.side]);
}

export function decide(
  tracks: TrackView[],
  depth: DepthFinding | null,
  width: number,
  height: number,
  now: number,
  state: PolicyState,
  still = false,
  looming: LoomingFinding | null = null,
): [Cue, PolicyState] {
  if (!still && state.spokenStill.length > 0) state = { ...state, spokenStill: [] };
  const candidate = choose(tracks, depth, width, height, looming);
  if (candidate === null) {
    const pending = tracks.some((t) => !isConfirmed(t) && isNear(t.box, height));
    return [quiet(pending ? 'pending' : 'clear'), state];
  }

  const priority = urgency(candidate);
  const key = keyOf(candidate);
  if (still && state.spokenStill.includes(key)) {
    return [quiet('holding', candidate.side, candidate.className), state];
  }
  const holding = now < state.holdUntil;
  if (holding && priority <= state.priority) {
    return [quiet('holding', candidate.side, candidate.className), state];
  }
  const spokenStill = state.spokenStill.includes(key) ? state.spokenStill : [...state.spokenStill, key];
  return [candidate, { key, priority, holdUntil: now + HOLD_SECONDS, spokenStill }];
}

/** How urgent a cue is: approaching/drop first, then nearness, then kind. */
export function urgency(cue: Cue): number {
  const base = PRIORITY[cue.reason];
  if (ALWAYS_FIRST.has(cue.reason)) {
    return 10 * VERY_NEAR_BONUS + base + (cue.distance === 'very near' ? ALWAYS_FIRST_VERY_NEAR : 0);
  }
  return (cue.distance === 'very near' ? VERY_NEAR_BONUS : 0) + base;
}

function obstacle(fields: Omit<Cue, 'kind' | 'timestamp'>): Cue {
  return { kind: 'obstacle', timestamp: 0, ...fields };
}

function choose(
  tracks: TrackView[],
  depth: DepthFinding | null,
  width: number,
  height: number,
  looming: LoomingFinding | null = null,
): Cue | null {
  const confirmed = tracks.filter(isConfirmed);

  // Anything closing in, whatever its class: a person or vehicle anywhere in view, anything
  // else only in the walking path (things beside the path grow too as you pass them).
  const closing = confirmed.filter(
    (t) =>
      (t.box.mover || inPath(t.box, width)) &&
      t.approaching &&
      t.secondsToContact !== null &&
      t.secondsToContact < CONTACT_SECONDS,
  );
  if (closing.length > 0) {
    // min() keeps the first of equals.
    const track = closing.reduce((a, b) => ((b.secondsToContact as number) < (a.secondsToContact as number) ? b : a));
    const contact = track.secondsToContact as number;
    const side = boxSide(track.box, width);
    const name = spoken(track.box.className);
    const word = track.box.mover ? 'approaching' : 'close';
    return obstacle({
      speech: side === 'center' ? `${name} ${word}.` : `${name} ${word}, ${side}.`,
      reason: 'approaching',
      side,
      className: track.box.className,
      confidence: track.box.confidence,
      distance: contact < VERY_NEAR_CONTACT_SECONDS ? 'very near' : 'near',
      source: 'detector',
    });
  }
  if (looming !== null) {
    return obstacle({
      speech: looming.side === 'center' ? 'Watch out, ahead.' : `Watch out, ${looming.side}.`,
      reason: 'approaching',
      side: looming.side,
      className: null,
      confidence: null,
      distance: looming.secondsToContact < VERY_NEAR_CONTACT_SECONDS ? 'very near' : 'near',
      source: 'looming',
    });
  }

  if (depth !== null && depth.kind === 'drop') return depthCue(depth);

  const options: Cue[] = [];
  if (depth !== null && depth.kind === 'head') options.push(depthCue(depth));
  const boxes = confirmed.map((t) => t.box);
  const subject = selectSubject(boxes, width, height);
  if (subject !== null) {
    const side = boxSide(subject, width);
    const [speech, reason] = lineFor(subject, side, occupiedSides(boxes, width, height));
    options.push(
      obstacle({
        speech,
        reason,
        side,
        className: subject.className,
        confidence: subject.confidence,
        distance: boxDistance(subject, height),
        source: 'detector',
      }),
    );
  } else if (depth !== null && depth.kind === 'path') {
    options.push(depthCue(depth));
  }
  if (options.length === 0) return null;
  // Python's max() keeps the first of equals, and options are in tie-break order.
  return options.reduce((best, c) => (urgency(c) > urgency(best) ? c : best));
}

const DEPTH_SPEECH: Record<DepthFinding['kind'], string> = {
  head: 'High obstacle ahead.',
  drop: 'Drop ahead. Stop.',
  path: 'Obstacle ahead.',
};

function depthCue(depth: DepthFinding): Cue {
  return obstacle({
    speech: DEPTH_SPEECH[depth.kind],
    reason: depth.kind,
    side: 'center',
    className: null,
    confidence: Math.round(depth.strength * 100) / 100,
    distance: depth.strength >= VERY_NEAR_DEPTH_STRENGTH ? 'very near' : 'near',
    source: 'depth',
  });
}

function spoken(className: string): string {
  const known = SPOKEN_BY_CLASS.get(className);
  if (known) return known;
  const words = className.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1).toLowerCase();
}

function isNear(box: Box, height: number): boolean {
  return box.y1 > NEAR_BOTTOM_FRACTION * height && box.y1 - box.y0 >= NEAR_HEIGHT_FRACTION * height;
}

function boxDistance(box: Box, height: number): string {
  if (box.y1 > VERY_NEAR_BOTTOM_FRACTION * height || box.y1 - box.y0 >= VERY_NEAR_HEIGHT_FRACTION * height) {
    return 'very near';
  }
  return 'near';
}

/** The box reaches into the middle band the walker is heading into. */
function inPath(box: Box, width: number): boolean {
  return box.x1 > LEFT_FRACTION * width && box.x0 < RIGHT_FRACTION * width;
}

function boxSide(box: Box, width: number): string {
  const centerX = (box.x0 + box.x1) / 2;
  if (centerX < LEFT_FRACTION * width) return 'left';
  if (centerX > RIGHT_FRACTION * width) return 'right';
  return 'center';
}

/** max() by (rank, confidence), keeping the first of equals. */
function best(boxes: Box[]): Box {
  return boxes.reduce((a, b) => (b.rank > a.rank || (b.rank === a.rank && b.confidence > a.confidence) ? b : a));
}

function selectSubject(boxes: Box[], width: number, height: number): Box | null {
  // Only what reaches into the path: people and things wholly off to one side are not in
  // the way (outdoors they made a warning every few seconds).
  const near = boxes.filter((box) => isNear(box, height) && inPath(box, width));
  if (near.length === 0) return null;

  const ranked = near.filter((box) => box.rank >= 2);
  let candidates: Box[];
  if (ranked.length > 0) candidates = ranked;
  else if (near.length === 1) candidates = near;
  else return null;

  const center = candidates.filter((box) => boxSide(box, width) === 'center');
  return best(center.length > 0 ? center : candidates);
}

function occupiedSides(boxes: Box[], width: number, height: number): Record<'left' | 'center' | 'right', boolean> {
  const occupied = { left: false, center: false, right: false };
  for (const box of boxes) {
    if (box.rank < 2 || !isNear(box, height)) continue;
    occupied[boxSide(box, width) as 'left' | 'center' | 'right'] = true;
  }
  return occupied;
}

function lineFor(
  subject: Box,
  side: string,
  occupied: Record<'left' | 'center' | 'right', boolean>,
): [string, string] {
  const name = spoken(subject.className);
  if (side === 'left') {
    if (occupied.right) return ['Path blocked.', 'blocked'];
    return [`${name} left. Keep right.`, 'pass'];
  }
  if (side === 'right') {
    if (occupied.left) return ['Path blocked.', 'blocked'];
    return [`${name} right. Keep left.`, 'pass'];
  }
  if (occupied.left && occupied.right) return ['Path blocked.', 'blocked'];
  if (occupied.left) return [`${name} ahead. Keep right.`, 'pass'];
  if (occupied.right) return [`${name} ahead. Keep left.`, 'pass'];
  return [`${name} ahead. Keep right.`, 'pass'];
}
