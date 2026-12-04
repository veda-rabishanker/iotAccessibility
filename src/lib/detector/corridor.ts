/**
 * Read a relative depth map for hazards a class list cannot name. Mirrors
 * `computer-vision/detector/corridor.py` line for line (same thresholds, same rounding).
 *
 * Input is a closeness map (higher = nearer) from Depth Anything V2 Small. Values are
 * relative, so each frame is normalised to 0..1 by percentiles and compared with the ground
 * just ahead of the walker (bottom of the walking corridor, about 2 m ahead for a chest
 * camera tilted ~10 degrees down).
 *
 * Findings, at most one per frame:
 * - `head`: something clearly nearer than that floor in the upper part of the corridor
 *   (spoken "High obstacle ahead."; with the collar's view this is chest to shoulder height).
 * - `drop`: the ground ahead suddenly falls away (step down, hole).
 * - `path`: something at least as near as the floor in the middle of the corridor that no
 *   detector box explains ("Obstacle ahead."): chairs, boxes, sign boards, walls.
 *
 * Thresholds are starting values from the 2026-12-02 indoor test; tune them on a recording of
 * the demo route. Pure logic (no React Native imports) so it runs under `node --test`.
 */

import type { DepthFinding } from './policy';
import type { Box } from './types';
import { pyRound } from './yolo';

export const CORRIDOR_X: readonly [number, number] = [0.3, 0.7];
export const HEAD_Y: readonly [number, number] = [0.0, 0.45];
export const PATH_Y: readonly [number, number] = [0.45, 0.8];
export const GROUND_Y: readonly [number, number] = [0.85, 1.0];
export const DROP_Y: readonly [number, number] = [0.5, 1.0];
export const DROP_BANDS = 8;
export const DROP_STRIPS = 5;
export const HEAD_RATIO = 1.3;
export const PATH_RATIO = 1.0;
/** ...and at least this much nearer on the 0..1 scale (see corridor.py). */
export const HEAD_MARGIN = 0.2;
export const PATH_MARGIN = 0.1;
export const DROP_RATIO = 0.6;
export const DROP_STRIP_SHARE = 0.8;
export const MIN_REGION_SHARE = 0.25;
/** Below this the bottom of the frame is not floor: say nothing (see corridor.py). */
export const GROUND_MIN = 0.4;
/** The drop scan's own floor (unchanged). */
export const DROP_GROUND_MIN = 0.15;
export const GROUND_COVERED_MAX = 0.5;
export const CONFIRM_PASSES = 3;

/** A closeness map: row-major, `height` rows of `width` values. */
export type DepthMap = { data: ArrayLike<number>; width: number; height: number };

export type ConfirmState = { kind: DepthFinding['kind'] | null; count: number };
export const INITIAL_CONFIRM: ConfirmState = { kind: null, count: 0 };

type Span = readonly [number, number];
type Range = [number, number];

/** numpy's percentile (linear) of already sorted values. */
function percentileSorted(sorted: Float32Array | Float64Array, q: number): number {
  const n = sorted.length;
  if (n === 0) return 0;
  const rank = (q / 100) * (n - 1);
  const lo = Math.floor(rank);
  const hi = Math.min(lo + 1, n - 1);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (rank - lo);
}

function median(values: Float64Array): number {
  values.sort();
  const n = values.length;
  if (n === 0) return NaN;
  const mid = n >> 1;
  return n % 2 === 1 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
}

/** Percentile-normalised copy (0..1): 2nd percentile -> 0, 98th -> 1. */
export function normalise(map: DepthMap): Float32Array {
  const n = map.width * map.height;
  const sorted = Float32Array.from({ length: n }, (_, i) => map.data[i]).sort();
  const lo = percentileSorted(sorted, 2);
  const hi = percentileSorted(sorted, 98);
  const out = new Float32Array(n);
  if (hi - lo < 1e-6) return out;
  const scale = 1 / (hi - lo);
  for (let i = 0; i < n; i++) out[i] = Math.min(1, Math.max(0, (map.data[i] - lo) * scale));
  return out;
}

function slice(size: number, span: Span): Range {
  const start = pyRound(span[0] * size);
  return [start, Math.max(pyRound(span[1] * size), start + 1)];
}

/** Values of `data` (w columns) inside the row and column ranges, row by row. */
function region(data: ArrayLike<number>, w: number, rows: Range, cols: Range): Float64Array {
  const r1 = Math.min(rows[1], data.length / w);
  const c1 = Math.min(cols[1], w);
  const out = new Float64Array(Math.max(0, r1 - rows[0]) * Math.max(0, c1 - cols[0]));
  let k = 0;
  for (let y = rows[0]; y < r1; y++) for (let x = cols[0]; x < c1; x++) out[k++] = data[y * w + x];
  return out;
}

function boxMask(boxes: readonly Box[], sx: number, sy: number, w: number, h: number): Uint8Array {
  const mask = new Uint8Array(w * h);
  for (const box of boxes) {
    const x0 = Math.max(0, Math.trunc(box.x0 * sx));
    const x1 = Math.min(w, Math.ceil(box.x1 * sx));
    const y0 = Math.max(0, Math.trunc(box.y0 * sy));
    const y1 = Math.min(h, Math.ceil(box.y1 * sy));
    for (let y = y0; y < y1; y++) mask.fill(1, y * w + x0, y * w + Math.max(x0, x1));
  }
  return mask;
}

function nearShare(depth: Float32Array, explained: Uint8Array, w: number, h: number, ys: Span, threshold: number): number {
  const rows = slice(h, ys);
  const cols = slice(w, CORRIDOR_X);
  const r1 = Math.min(rows[1], h);
  const c1 = Math.min(cols[1], w);
  let near = 0;
  let size = 0;
  for (let y = rows[0]; y < r1; y++) {
    for (let x = cols[0]; x < c1; x++) {
      const i = y * w + x;
      size++;
      if (depth[i] >= threshold && !explained[i]) near++;
    }
  }
  return size ? near / size : 0;
}

/** numpy's array_split of 0..n-1 into `parts` ranges: the first n % parts get one extra. */
function splitRanges(n: number, parts: number): Range[] {
  const base = Math.floor(n / parts);
  const extra = n % parts;
  const out: Range[] = [];
  let start = 0;
  for (let i = 0; i < parts; i++) {
    const size = base + (i < extra ? 1 : 0);
    out.push([start, start + size]);
    start += size;
  }
  return out;
}

function dropStrength(depth: Float32Array, w: number, h: number): number | null {
  const rowsAll = slice(h, DROP_Y);
  const colsAll = slice(w, CORRIDOR_X);
  const rows = Math.min(rowsAll[1], h) - rowsAll[0];
  const cols = Math.min(colsAll[1], w) - colsAll[0];
  if (rows < DROP_BANDS || cols < DROP_STRIPS) return null;
  const bands = splitRanges(rows, DROP_BANDS).map(([a, b]): Range => [rowsAll[0] + a, rowsAll[0] + b]);
  const strips = splitRanges(cols, DROP_STRIPS).map(([a, b]): Range => [colsAll[0] + a, colsAll[0] + b]);
  let hits = 0;
  let worst = 1;
  for (const strip of strips) {
    // Band medians from the bottom (nearest ground) upward.
    const values = [...bands].reverse().map((band) => median(region(depth, w, band, strip)));
    // A fall only counts while the strip still looks like ground receding from the walker; a
    // fall after a rise is the top edge of an object standing on the ground (the path check).
    const ratios: number[] = [];
    for (let i = 0; i < values.length - 1; i++) {
      if (values[i] <= DROP_GROUND_MIN) break;
      if (Math.max(...values.slice(0, i + 1)) > values[0] * 1.1) break;
      ratios.push(values[i + 1] / values[i]);
    }
    if (ratios.length === 0) continue;
    const lowest = Math.min(...ratios);
    if (lowest < 1 - DROP_RATIO) {
      hits++;
      worst = Math.min(worst, lowest);
    }
  }
  if (hits / DROP_STRIPS >= DROP_STRIP_SHARE) return Math.min(1, 1 - worst);
  return null;
}

/** The most urgent depth finding for one frame, or null. Boxes are in frame pixels. */
export function analyse(closeness: DepthMap, boxes: readonly Box[], frameWidth: number, frameHeight: number): DepthFinding | null {
  const { width: w, height: h } = closeness;
  const depth = normalise(closeness);
  const explained = boxMask(boxes, w / frameWidth, h / frameHeight, w, h);

  const covered = region(explained, w, slice(h, GROUND_Y), slice(w, CORRIDOR_X));
  let coveredSum = 0;
  for (const v of covered) coveredSum += v;
  if (covered.length && coveredSum / covered.length > GROUND_COVERED_MAX) {
    // The "ground" just ahead is a detected object (a person standing close): no ground to
    // compare against; the detector's cue covers it.
    return null;
  }
  const ground = median(region(depth, w, slice(h, GROUND_Y), slice(w, CORRIDOR_X)));
  // No near ground in view (camera pointed up or lens blocked): nothing to compare.
  if (!(ground >= GROUND_MIN)) return null;

  const head = nearShare(depth, explained, w, h, HEAD_Y, Math.max(ground * HEAD_RATIO, ground + HEAD_MARGIN));
  if (head >= MIN_REGION_SHARE) return { kind: 'head', strength: Math.min(1, head) };

  const drop = dropStrength(depth, w, h);
  if (drop !== null) return { kind: 'drop', strength: drop };

  const path = nearShare(depth, explained, w, h, PATH_Y, Math.max(ground * PATH_RATIO, ground + PATH_MARGIN));
  if (path >= MIN_REGION_SHARE) return { kind: 'path', strength: Math.min(1, path) };
  return null;
}

/** Pass a finding on only after it repeats for `CONFIRM_PASSES` depth passes. */
export function confirm(finding: DepthFinding | null, state: ConfirmState): [DepthFinding | null, ConfirmState] {
  if (finding === null) return [null, INITIAL_CONFIRM];
  const count = state.kind === finding.kind ? state.count + 1 : 1;
  const next: ConfirmState = { kind: finding.kind, count };
  return [count >= CONFIRM_PASSES ? finding : null, next];
}

/**
 * For the test screen: the depth map as RGBA pixels, near = bright yellow, far = dark purple
 * (like the laptop viewer's inferno overlay), normalised the same way the check sees it.
 */
export function depthToRgba(closeness: DepthMap): Uint8Array {
  const norm = normalise(closeness);
  const out = new Uint8Array(norm.length * 4);
  for (let i = 0, o = 0; i < norm.length; i++, o += 4) {
    const v = norm[i];
    out[o] = Math.round(255 * Math.min(1, 0.1 + 1.4 * v));
    out[o + 1] = Math.round(255 * Math.max(0, Math.min(1, 1.6 * v - 0.45)));
    out[o + 2] = Math.round(255 * Math.max(0, 0.45 - 0.9 * Math.abs(v - 0.3)));
    out[o + 3] = 255;
  }
  return out;
}
