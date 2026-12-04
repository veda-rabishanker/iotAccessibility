/**
 * Live obstacle warnings from the collar camera, spoken by the phone.
 *
 * The camera models (on this phone, `detector/live-loop.ts`, or on the laptop viewer,
 * detector/policy.py) decide one cue at a time: an approaching person, car or bike, then a
 * drop, then the nearest of something at head height, a named obstacle in the path ("Chair
 * ahead. Keep right."), or anything else in the path from depth ("Obstacle ahead."). Each is
 * held for 4 s, a depth cue is said once while the camera stays still, and the way is never
 * said to be clear. Laptop cues come from polling `GET /api/cue`; each NEW cue is spoken once.
 *
 * Fewer alerts is better (extra alerts slowed walkers without fewer collisions, "The Cost
 * of Knowing" 2022), so the phone also drops: stale cues (laptop fell behind), a repeat of
 * the same warning within `REPEAT_S` (`APPROACH_REPEAT_S` for something closing in), and,
 * mid-crossing, everything except an approaching vehicle or a drop, so veer cues are heard.
 * The same thing getting nearer ("near" to "very near") is a new warning, not a repeat.
 *
 * Pure logic (no React Native imports) so it runs under `node --test`.
 */

/** Poll the laptop this often (ms). */
export const POLL_MS = 400;
/** A cue older than this (laptop clock) is about something already passed. */
export const MAX_AGE_S = 1.5;
/** The same warning (same reason, object and side) again within this is not repeated. */
export const REPEAT_S = 8;
/** Something closing in may be warned again this soon: it is the warning that matters most. */
export const APPROACH_REPEAT_S = 3;
/** What still gets through during a crossing. */
const CROSSING_REASONS = new Set(['approaching', 'drop']);

export type LiveCue = {
  speech: string;
  reason: string;
  side: string | null;
  className: string | null;
  distance: string | null;
  /** Laptop time the cue was made (s). */
  timestamp: number;
  /** Seconds old, by the laptop's clock. */
  ageS: number;
};

/** The useful part of a `GET /api/cue` reply, or null when there is nothing to say. */
export function parseLiveCue(data: unknown): LiveCue | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  if (d.kind !== 'obstacle' || typeof d.speech !== 'string' || d.speech === '') return null;
  if (typeof d.timestamp !== 'number' || typeof d.now !== 'number') return null;
  const text = (v: unknown) => (typeof v === 'string' ? v : null);
  return {
    speech: d.speech,
    reason: text(d.reason) ?? '',
    side: text(d.side),
    className: text(d.class_name),
    distance: text(d.distance),
    timestamp: d.timestamp,
    ageS: d.now - d.timestamp,
  };
}

export class LiveCueSpeaker {
  private lastTimestamp = -Infinity;
  private lastSaid = new Map<string, number>();

  /** The cue to speak now, or null. `nowS` is the phone's clock in seconds. */
  next(cue: LiveCue | null, nowS: number, crossing: boolean): LiveCue | null {
    if (!cue || cue.timestamp <= this.lastTimestamp) return null;
    this.lastTimestamp = cue.timestamp; // seen: never reconsider this one
    if (cue.ageS > MAX_AGE_S) return null;
    if (crossing && !CROSSING_REASONS.has(cue.reason)) return null;
    const key = `${cue.reason}|${cue.className ?? ''}|${cue.side ?? ''}|${cue.distance ?? ''}`;
    const last = this.lastSaid.get(key);
    const repeatS = cue.reason === 'approaching' ? APPROACH_REPEAT_S : REPEAT_S;
    if (last !== undefined && nowS - last < repeatS) return null;
    this.lastSaid.set(key, nowS);
    return cue;
  }
}

/** Urgent cues interrupt whatever is being said; the rest wait their turn. */
export function isUrgent(cue: LiveCue): boolean {
  return cue.reason === 'approaching' || cue.reason === 'drop' || cue.distance === 'very near';
}
