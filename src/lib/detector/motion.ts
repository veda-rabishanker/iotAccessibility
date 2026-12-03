/**
 * How far the whole picture moved between two frames: the walker's chest turning and bouncing.
 * Mirrors `computer-vision/detector/motion.py` line for line.
 *
 * The ESP32-CAM has no motion sensor, so this is measured from the pictures: a 64x48 grey
 * thumbnail per frame (drawn natively by Skia, see `detector-runtime.ts`) with its mean
 * brightness removed, then the offset with the lowest mean absolute difference (full search at
 * 32x24, +-1 cell at 64x48, a parabola for the fraction). About 80k subtract-and-compare steps
 * per frame. The tracker moves its boxes by this shift before matching.
 *
 * Pure logic (no React Native imports) so it runs under `node --test`.
 */

/** Thumbnail size in cells: [width, height]. */
export const THUMB: readonly [number, number] = [64, 48];
export const COARSE_X = 4;
export const COARSE_Y = 3;
export const MIN_GAIN = 0.5;

/** A grey image as row-major values. */
export type Gray = { data: Float32Array; width: number; height: number };

/** A 64x48 grey thumbnail with its mean removed. */
export function prepare(thumb: ArrayLike<number>, width: number = THUMB[0], height: number = THUMB[1]): Gray {
  const n = width * height;
  const data = new Float32Array(n);
  let sum = 0;
  for (let i = 0; i < n; i++) sum += thumb[i];
  const mean = sum / n;
  for (let i = 0; i < n; i++) data[i] = thumb[i] - mean;
  return { data, width, height };
}

function halve(t: Gray): Gray {
  const width = t.width >> 1;
  const height = t.height >> 1;
  const data = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = 2 * y * t.width + 2 * x;
      data[y * width + x] = 0.25 * (t.data[i] + t.data[i + t.width] + t.data[i + 1] + t.data[i + t.width + 1]);
    }
  }
  return { data, width, height };
}

/** Mean |cur(x, y) - prev(x - dx, y - dy)| over the overlap: content moved by (dx, dy). */
function cost(prev: Gray, cur: Gray, dx: number, dy: number): number {
  const w = cur.width;
  const h = cur.height;
  const x0 = Math.max(0, dx);
  const x1 = Math.min(w, w + dx);
  const y0 = Math.max(0, dy);
  const y1 = Math.min(h, h + dy);
  let sum = 0;
  for (let y = y0; y < y1; y++) {
    const a = y * w;
    const b = (y - dy) * w - dx;
    for (let x = x0; x < x1; x++) sum += Math.abs(cur.data[a + x] - prev.data[b + x]);
  }
  const count = (x1 - x0) * (y1 - y0);
  return count > 0 ? sum / count : Infinity;
}

/** Offset (-0.5..0.5) of a parabola's lowest point through three equally spaced costs. */
function vertex(minus: number, centre: number, plus: number): number {
  const curve = minus - 2 * centre + plus;
  if (curve <= 1e-9) return 0;
  return Math.max(-0.5, Math.min(0.5, (0.5 * (minus - plus)) / curve));
}

/**
 * Pixels [dx, dy] the picture content moved from `prev` to `cur` (both from `prepare`), in a
 * frame of `frameWidth` x `frameHeight`. Right and down are positive.
 */
export function estimateShift(prev: Gray, cur: Gray, frameWidth: number, frameHeight: number): [number, number] {
  const coarsePrev = halve(prev);
  const coarseCur = halve(cur);
  let best: [number, number] = [0, 0];
  let bestCost = cost(coarsePrev, coarseCur, 0, 0);
  for (let dy = -COARSE_Y; dy <= COARSE_Y; dy++) {
    for (let dx = -COARSE_X; dx <= COARSE_X; dx++) {
      const c = cost(coarsePrev, coarseCur, dx, dy);
      if (c < bestCost) {
        best = [dx, dy];
        bestCost = c;
      }
    }
  }

  const centre: [number, number] = [2 * best[0], 2 * best[1]];
  const costs = new Map<string, number>();
  const at = (dx: number, dy: number): number => {
    const key = `${dx},${dy}`;
    let c = costs.get(key);
    if (c === undefined) {
      c = cost(prev, cur, dx, dy);
      costs.set(key, c);
    }
    return c;
  };
  let fine: [number, number] = centre;
  let fineCost = Infinity;
  for (let dy = centre[1] - 1; dy <= centre[1] + 1; dy++) {
    for (let dx = centre[0] - 1; dx <= centre[0] + 1; dx++) {
      const c = at(dx, dy);
      if (c < fineCost) {
        fine = [dx, dy];
        fineCost = c;
      }
    }
  }

  if (at(0, 0) - fineCost < MIN_GAIN) return [0, 0];

  const fx = fine[0] + vertex(at(fine[0] - 1, fine[1]), fineCost, at(fine[0] + 1, fine[1]));
  const fy = fine[1] + vertex(at(fine[0], fine[1] - 1), fineCost, at(fine[0], fine[1] + 1));
  return [(fx * frameWidth) / prev.width, (fy * frameHeight) / prev.height];
}

/** Mean absolute difference of two equal-size thumbnails (0-255): the "camera is still" test. */
export function viewDiff(a: ArrayLike<number>, b: ArrayLike<number>): number {
  const n = Math.min(a.length, b.length);
  if (n === 0) return Infinity;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += Math.abs(a[i] - b[i]);
  return sum / n;
}
