/**
 * What the session screen's two indicators show, around the mascot:
 * - the obstacle wave: a dot with waves on the ring where the last camera warning came from
 *   (front, left or right), amber when near, coral when urgent;
 * - the veer arrow: which way the walker is drifting.
 *
 * Both show the most recent cue for `SHOW_MS` after it was given (they mirror what was just
 * spoken or buzzed; they never show something that wasn't). They are for sighted helpers
 * and demos: the walker gets the same cue by voice and vibration.
 *
 * Pure logic (no React Native imports) so it runs under `node --test`.
 */

import { isUrgent, type LiveCue } from './live-cues';

export const SHOW_MS = 3500;

export type IndicatorSide = 'left' | 'center' | 'right';

export type ObstacleIndicator = {
  side: IndicatorSide;
  urgent: boolean;
  /** Short caption under the stage, e.g. "Chair close, left". */
  label: string;
};

export type VeerIndicator = { side: 'left' | 'right'; label: string };

/** A camera cue as an obstacle indicator, or null once it is older than `SHOW_MS`. */
export function obstacleIndicator(cue: LiveCue | null, shownAtMs: number | null, nowMs: number): ObstacleIndicator | null {
  if (!cue || shownAtMs === null || nowMs - shownAtMs >= SHOW_MS) return null;
  const side: IndicatorSide = cue.side === 'left' || cue.side === 'right' ? cue.side : 'center';
  return { side, urgent: isUrgent(cue), label: cue.speech.replace(/\.\s*$/, '').replace(/\.\s+/g, '. ') };
}

/** A drift cue ("Veering left.") as an arrow, or null once it is older than `SHOW_MS`. */
export function veerIndicator(side: 'left' | 'right' | null, shownAtMs: number | null, nowMs: number): VeerIndicator | null {
  if (side === null || shownAtMs === null || nowMs - shownAtMs >= SHOW_MS) return null;
  return { side, label: `Drifting ${side}` };
}

/** Where on the ring (degrees, 0 = right, -90 = top) a cue from `side` is drawn. */
export function ringAngleDeg(side: IndicatorSide): number {
  if (side === 'left') return -150;
  if (side === 'right') return -30;
  return -90;
}

/** Position (from the ring's centre, y down) of a point on a ring of `radius` at `side`. */
export function ringPoint(side: IndicatorSide, radius: number): { x: number; y: number } {
  const a = (ringAngleDeg(side) * Math.PI) / 180;
  return { x: radius * Math.cos(a), y: radius * Math.sin(a) };
}
