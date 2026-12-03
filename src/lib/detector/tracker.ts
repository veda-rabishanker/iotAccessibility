/**
 * Follow detector boxes across frames and tell whether each one is coming closer.
 * Mirrors `computer-vision/detector/tracker.py`.
 *
 * A track is confirmed after `CONFIRM_HITS` matches. A track is approaching when its box
 * height grew by `APPROACH_GROWTH` over roughly the last second; seconds-to-contact comes
 * from that growth rate.
 *
 * Pure logic (no React Native imports) so it runs under `node --test`.
 */

import type { Box } from './types';
import { iou } from './yolo';

export const MATCH_IOU = 0.3;
export const EXPIRE_SECONDS = 0.5;
export const CONFIRM_HITS = 3;
export const APPROACH_WINDOW = 1.0;
export const APPROACH_MIN_SPAN = 0.4;
export const APPROACH_GROWTH = 1.15;
export const HISTORY_SECONDS = 2.0;
export const SMOOTH_SAMPLES = 3;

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
};

export class Tracker {
  private tracks: Track[] = [];
  private nextId = 1;

  reset(): void {
    this.tracks = [];
  }

  update(boxes: Box[], now: number): TrackView[] {
    this.tracks = this.tracks.filter((t) => now - t.lastSeen <= EXPIRE_SECONDS);

    const pairs: [number, number, number][] = [];
    this.tracks.forEach((track, ti) => {
      boxes.forEach((box, bi) => {
        if (box.className !== track.box.className) return;
        const overlap = iou(track.box, box);
        if (overlap >= MATCH_IOU) pairs.push([overlap, ti, bi]);
      });
    });
    // Python sorts the (overlap, ti, bi) tuples descending.
    pairs.sort((a, b) => b[0] - a[0] || b[1] - a[1] || b[2] - a[2]);

    const usedTracks = new Set<number>();
    const usedBoxes = new Set<number>();
    for (const [, ti, bi] of pairs) {
      if (usedTracks.has(ti) || usedBoxes.has(bi)) continue;
      usedTracks.add(ti);
      usedBoxes.add(bi);
      const track = this.tracks[ti];
      track.box = boxes[bi];
      track.hits += 1;
      track.lastSeen = now;
      track.history.push([now, height(boxes[bi])]);
    }

    boxes.forEach((box, bi) => {
      if (usedBoxes.has(bi)) return;
      this.tracks.push({ trackId: this.nextId, box, hits: 1, lastSeen: now, history: [[now, height(box)]] });
      this.nextId += 1;
    });

    const views: TrackView[] = [];
    for (const track of this.tracks) {
      track.history = track.history.filter(([t]) => now - t <= HISTORY_SECONDS);
      if (track.lastSeen !== now) continue;
      const [approaching, seconds] = approach(track.history, now);
      views.push({
        trackId: track.trackId,
        box: track.box,
        hits: track.hits,
        approaching,
        secondsToContact: seconds,
      });
    }
    return views;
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
