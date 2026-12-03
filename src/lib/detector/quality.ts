/**
 * Frame quality gate. Mirrors `computer-vision/detector/quality.py`: too dark, too bright or
 * too flat (lens covered, camera starting up) means the frame is not used.
 *
 * Pure logic (no React Native imports) so it runs under `node --test`.
 */

export type GrayStats = { mean: number; std: number };

export function grayStats(gray: ArrayLike<number>): GrayStats {
  const n = gray.length;
  if (n === 0) return { mean: 0, std: 0 };
  let sum = 0;
  let sumSq = 0;
  for (let i = 0; i < n; i++) {
    const v = gray[i];
    sum += v;
    sumSq += v * v;
  }
  return statsFromSums(sum, sumSq, n);
}

/** Population mean and standard deviation (numpy's default) from running sums. */
export function statsFromSums(sum: number, sumSq: number, n: number): GrayStats {
  if (n === 0) return { mean: 0, std: 0 };
  const mean = sum / n;
  return { mean, std: Math.sqrt(Math.max(0, sumSq / n - mean * mean)) };
}

export function statsAreUsable({ mean, std }: GrayStats): boolean {
  if (mean < 25 || mean > 235) return false;
  if (std < 8) return false;
  return true;
}

export function frameIsUsable(gray: ArrayLike<number>): boolean {
  return statsAreUsable(grayStats(gray));
}
