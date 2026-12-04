/**
 * Follow detector boxes across frames and tell whether each one is coming closer.
 * Mirrors `computer-vision/detector/tracker.py`.
 *
 * A track is confirmed after `CONFIRM_HITS` matches. A track is approaching when its box
 * height grew by `APPROACH_GROWTH` over roughly the last second; seconds-to-contact comes
 * from that growth rate.
 *
 * Two things keep a track through a walk (checked on two outdoor walks on 2026-12-02:
 * detections inside a confirmed track rose from 0.12 to 0.63 for static obstacles and from
 * 0.18 to 0.48 for people and vehicles):
 * - `shift`: how far the whole picture moved since the last frame (`motion.ts`). Tracks are
 *   moved by it before matching, so a thin box still overlaps its next sighting.
 * - `low`: boxes scoring `LOW_CONFIDENCE_MIN` up to the live floor. They may continue a track
 *   a full-score box started, never start one, so a flickering score does not reset the count.
 *
 * Pure logic (no React Native imports) so it runs under `node --test`.
 */

import type { Box } from './types';
import { iou } from './yolo';

export const MATCH_IOU = 0.3;
/** A box of another class continues a track only with this much overlap (names flip). */
export const CROSS_CLASS_IOU = 0.5;
/** 1 s (was 0.5): the live model sees a thing only every few frames. */
export const EXPIRE_SECONDS = 1.0;
export const CONFIRM_HITS = 3;
export const APPROACH_WINDOW = 1.0;
export const APPROACH_MIN_SPAN = 0.4;
export const APPROACH_GROWTH = 1.15;
export const HISTORY_SECONDS = 2.0;
export const SMOOTH_SAMPLES = 3;
/** Decode floor for boxes that may only continue a track (the live floor is `CONFIDENCE_MIN`). */
export const LOW_CONFIDENCE_MIN = 0.2;

export type TrackView = {
  trackId: number;
  box: Box;
  hits: number;
  approaching: boolean;
  secondsToContact: number | null;
};

export function isConfirmed(view: TrackView): boolean {
  return view.hits >= CONFIRM_HITS;
}

type Track = {
  trackId: number;
  box: Box;
  hits: number;
  lastSeen: number;
  history: [number, number][];
  /** Name votes: summed confidence per class, and that class's latest box (rank, mover). */
  votes: Map<string, number>;
  byClass: Map<string, Box>;
};

function see(track: Track, box: Box): void {
  track.votes.set(box.className, (track.votes.get(box.className) ?? 0) + box.confidence);
  track.byClass.set(box.className, box);
}

/** The latest box, named by the vote (the live model flips names; the most-given wins). */
function namedBox(track: Track): Box {
  let name = track.box.className;
  let best = -Infinity;
  // Map keeps insertion order, like Python's dict: max() keeps the first of equals.
  for (const [c, v] of track.votes) {
    if (v > best) {
      best = v;
      name = c;
    }
  }
  if (name === track.box.className) return track.box;
  const named = track.byClass.get(name) as Box;
  return { ...track.box, className: name, rank: named.rank, mover: track.box.mover || named.mover };
}

export class Tracker {
  private tracks: Track[] = [];
  private nextId = 1;

  reset(): void {
    this.tracks = [];
  }

  /**
   * `boxes`: this frame's full-score boxes. `shift`: [dx, dy] pixels the picture moved since
   * the last update. `low`: weaker boxes that may only continue a track.
   */
  update(boxes: Box[], now: number, shift: readonly [number, number] = [0, 0], low: readonly Box[] = []): TrackView[] {
    this.tracks = this.tracks.filter((t) => now - t.lastSeen <= EXPIRE_SECONDS);
    const [dx, dy] = shift;
    if (dx || dy) {
      for (const track of this.tracks) {
        const b = track.box;
        track.box = { ...b, x0: b.x0 + dx, y0: b.y0 + dy, x1: b.x1 + dx, y1: b.y1 + dy };
      }
    }

    const usedTracks = new Set<number>();
    const usedBoxes = this.match(boxes, now, usedTracks);
    this.match(low, now, usedTracks);

    boxes.forEach((box, bi) => {
      if (usedBoxes.has(bi)) return;
      const track: Track = { trackId: this.nextId, box, hits: 1, lastSeen: now, history: [[now, height(box)]], votes: new Map(), byClass: new Map() };
      see(track, box);
      this.tracks.push(track);
      this.nextId += 1;
    });

    const views: TrackView[] = [];
    for (const track of this.tracks) {
      track.history = track.history.filter(([t]) => now - t <= HISTORY_SECONDS);
      if (track.lastSeen !== now) continue;
      const [approaching, seconds] = approach(track.history, now);
      views.push({
        trackId: track.trackId,
        box: namedBox(track),
        hits: track.hits,
        approaching,
        secondsToContact: seconds,
      });
    }
    return views;
  }

  /**
   * Match `boxes` to tracks not in `usedTracks` (best overlap first); update the matched
   * tracks and return the indices of the boxes used.
   */
  private match(boxes: readonly Box[], now: number, usedTracks: Set<number>): Set<number> {
    const pairs: [number, number, number][] = [];
    this.tracks.forEach((track, ti) => {
      if (usedTracks.has(ti)) return;
      boxes.forEach((box, bi) => {
        const overlap = iou(track.box, box);
        const needed = box.className === track.box.className ? MATCH_IOU : CROSS_CLASS_IOU;
        if (overlap >= needed) pairs.push([overlap, ti, bi]);
      });
    });
    // Python sorts the (overlap, ti, bi) tuples descending.
    pairs.sort((a, b) => b[0] - a[0] || b[1] - a[1] || b[2] - a[2]);

    const usedBoxes = new Set<number>();
    for (const [, ti, bi] of pairs) {
      if (usedTracks.has(ti) || usedBoxes.has(bi)) continue;
      usedTracks.add(ti);
      usedBoxes.add(bi);
      const track = this.tracks[ti];
      let box = boxes[bi];
      if (track.box.mover && !box.mover) box = { ...box, mover: true }; // a person misread as a chair still moves
      track.box = box;
      see(track, box);
      track.hits += 1;
      track.lastSeen = now;
      track.history.push([now, height(boxes[bi])]);
    }
    return usedBoxes;
  }
}

function height(box: Box): number {
  return Math.max(0, box.y1 - box.y0);
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function approach(history: [number, number][], now: number): [boolean, number | null] {
  if (history.length < 2) return [false, null];
  const window = history.filter(([t]) => now - t <= APPROACH_WINDOW + 0.2);
  if (window.length < 2 * SMOOTH_SAMPLES) return [false, null];
  // Median of a few samples at each end so one jittery box cannot fake an approach.
  const current = median(window.slice(-SMOOTH_SAMPLES).map(([, h]) => h));
  const thenHeight = median(window.slice(0, SMOOTH_SAMPLES).map(([, h]) => h));
  const thenTime = window[Math.floor(SMOOTH_SAMPLES / 2)][0];
  const span = now - thenTime;
  if (span < APPROACH_MIN_SPAN || thenHeight <= 0) return [false, null];
  const growth = current / thenHeight;
  if (growth < APPROACH_GROWTH) return [false, null];
  return [true, span / (growth - 1)];
}
