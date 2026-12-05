/**
 * Looming: whatever is straight ahead is filling more of the view, fast. Mirrors
 * `computer-vision/detector/looming.py` (read its docstring for the why).
 *
 * Works on any object, named or not: the detector can miss a thing, but it cannot stop the
 * picture from growing. Take the middle of the picture from about `LOOK_BACK` seconds ago,
 * enlarge it by each of `SCALES` and find where it fits the current frame best (normalised
 * correlation, so the chest bouncing, which only slides the picture, does not count). If an
 * enlarged copy fits clearly better than the original size, the view grew by that scale `s`
 * over `dt`, and something at that scale reaches the camera in `dt / (s - 1)` seconds.
 *
 * Differences from the laptop, both for speed in JavaScript:
 * - it works on the 64x48 thumbnail the phone already makes (the laptop uses 128x96); the
 *   template fractions, scales and thresholds are the same;
 * - the picture's slide (chest bounce, turning) is found once, at the original size, within
 *   `SEARCH_RADIUS` px (8 px here is 16 px on the laptop's frame); each enlarged copy is then
 *   only tried within `FINE_RADIUS` px of that slid position (growth is about the same
 *   centre). The laptop searches the whole frame at every scale.
 *
 * Pure logic (no React Native imports) so it runs under `node --test`.
 */

export const SIZE: readonly [number, number] = [64, 48];
export const TEMPLATE_X: readonly [number, number] = [0.33, 0.67];
export const TEMPLATE_Y: readonly [number, number] = [0.2, 0.65];
export const LOOK_BACK = 0.5;
export const LOOK_BACK_RANGE: readonly [number, number] = [0.3, 0.8];
export const SCALES: readonly number[] = Array.from({ length: 21 }, (_, i) => Math.round((1 + 0.03 * i) * 100) / 100);
export const MIN_GAIN = 0.04;
export const MIN_SCORE = 0.5;
export const MIN_TEXTURE = 6.0;
export const LOOM_SECONDS = 2.0;
export const VERY_NEAR_SECONDS = 0.9;
export const CONFIRM = 2;
export const CONFIRM_OF = 3;
export const SEARCH_RADIUS = 8;
export const FINE_RADIUS = 2;

export type LoomingFinding = { side: string; secondsToContact: number };

/** Bilinear resize (OpenCV INTER_LINEAR pixel-centre convention). */
export function resize(src: Float32Array, sw: number, sh: number, tw: number, th: number): Float32Array {
  const out = new Float32Array(tw * th);
  const fx = sw / tw;
  const fy = sh / th;
  for (let y = 0; y < th; y++) {
    let sy = (y + 0.5) * fy - 0.5;
    if (sy < 0) sy = 0;
    if (sy > sh - 1) sy = sh - 1;
    const y0 = Math.floor(sy);
    const y1 = Math.min(sh - 1, y0 + 1);
    const wy = sy - y0;
    for (let x = 0; x < tw; x++) {
      let sx = (x + 0.5) * fx - 0.5;
      if (sx < 0) sx = 0;
      if (sx > sw - 1) sx = sw - 1;
      const x0 = Math.floor(sx);
      const x1 = Math.min(sw - 1, x0 + 1);
      const wx = sx - x0;
      const top = src[y0 * sw + x0] * (1 - wx) + src[y0 * sw + x1] * wx;
      const bottom = src[y1 * sw + x0] * (1 - wx) + src[y1 * sw + x1] * wx;
      out[y * tw + x] = top * (1 - wy) + bottom * wy;
    }
  }
  return out;
}

/** Summed-area tables of the image and its square, (w+1) x (h+1). */
function integrals(image: ArrayLike<number>, w: number, h: number): [Float64Array, Float64Array] {
  const s = new Float64Array((w + 1) * (h + 1));
  const s2 = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    let row2 = 0;
    for (let x = 0; x < w; x++) {
      const v = image[y * w + x];
      row += v;
      row2 += v * v;
      s[(y + 1) * (w + 1) + x + 1] = s[y * (w + 1) + x + 1] + row;
      s2[(y + 1) * (w + 1) + x + 1] = s2[y * (w + 1) + x + 1] + row2;
    }
  }
  return [s, s2];
}

function boxSum(table: Float64Array, w: number, x: number, y: number, tw: number, th: number): number {
  const W = w + 1;
  return table[(y + th) * W + x + tw] - table[y * W + x + tw] - table[(y + th) * W + x] + table[y * W + x];
}

/**
 * Best normalised correlation (OpenCV TM_CCOEFF_NORMED) of `template` (tw x th) in `image`
 * (w x h), over top-left positions within `radius` of (cx, cy), and where it was.
 */
function bestMatch(
  image: ArrayLike<number>,
  w: number,
  h: number,
  sums: [Float64Array, Float64Array],
  template: Float32Array,
  tw: number,
  th: number,
  cx: number,
  cy: number,
  radius: number,
): { score: number; x: number; y: number } {
  const n = tw * th;
  let mean = 0;
  for (let i = 0; i < n; i++) mean += template[i];
  mean /= n;
  const centred = new Float32Array(n);
  let tVar = 0;
  for (let i = 0; i < n; i++) {
    centred[i] = template[i] - mean;
    tVar += centred[i] * centred[i];
  }
  const [s, s2] = sums;
  let best = -Infinity;
  let bx = cx;
  let by = cy;
  const xFrom = Math.max(0, cx - radius);
  const xTo = Math.min(w - tw, cx + radius);
  const yFrom = Math.max(0, cy - radius);
  const yTo = Math.min(h - th, cy + radius);
  for (let y = yFrom; y <= yTo; y++) {
    for (let x = xFrom; x <= xTo; x++) {
      const sum = boxSum(s, w, x, y, tw, th);
      const iVar = boxSum(s2, w, x, y, tw, th) - (sum * sum) / n;
      const denom = Math.sqrt(tVar * iVar);
      if (!(denom > 1e-6)) continue;
      let dot = 0;
      for (let ty = 0; ty < th; ty++) {
        const row = (y + ty) * w + x;
        const trow = ty * tw;
        for (let tx = 0; tx < tw; tx++) dot += centred[trow + tx] * image[row + tx];
      }
      const score = dot / denom;
      if (score > best) {
        best = score;
        bx = x;
        by = y;
      }
    }
  }
  return { score: best === -Infinity ? 0 : best, x: bx, y: by };
}

/**
 * How much the middle of `before` grew to fit `after` (1 = not at all), or null when it can't
 * be told (too plain, or no scale fits well). Both are `SIZE` grey frames (0-255).
 */
export function growth(before: ArrayLike<number>, after: ArrayLike<number>, width = SIZE[0], height = SIZE[1]): number | null {
  const x0 = Math.trunc(TEMPLATE_X[0] * width);
  const x1 = Math.trunc(TEMPLATE_X[1] * width);
  const y0 = Math.trunc(TEMPLATE_Y[0] * height);
  const y1 = Math.trunc(TEMPLATE_Y[1] * height);
  const tw0 = x1 - x0;
  const th0 = y1 - y0;
  const template = new Float32Array(tw0 * th0);
  let mean = 0;
  for (let y = 0; y < th0; y++) {
    for (let x = 0; x < tw0; x++) {
      const v = before[(y0 + y) * width + x0 + x];
      template[y * tw0 + x] = v;
      mean += v;
    }
  }
  mean /= template.length;
  let variance = 0;
  for (let i = 0; i < template.length; i++) variance += (template[i] - mean) ** 2;
  if (Math.sqrt(variance / template.length) < MIN_TEXTURE) return null;

  const sums = integrals(after, width, height);
  // Where the middle's centre sits: growth about the centre keeps it there.
  const midX = (x0 + x1) / 2;
  const midY = (y0 + y1) / 2;
  const scores: number[] = [];
  // The slide, from the original size over the wide window; enlarged copies keep it.
  let slideX = 0;
  let slideY = 0;
  for (const scale of SCALES) {
    const tw = Math.round(tw0 * scale);
    const th = Math.round(th0 * scale);
    if (tw >= width || th >= height) break;
    const scaled = scale === 1 ? template : resize(template, tw0, th0, tw, th);
    const cx = Math.round(midX - tw / 2);
    const cy = Math.round(midY - th / 2);
    if (scores.length === 0) {
      const m = bestMatch(after, width, height, sums, scaled, tw, th, cx, cy, SEARCH_RADIUS);
      slideX = m.x - cx;
      slideY = m.y - cy;
      scores.push(m.score);
    } else {
      scores.push(bestMatch(after, width, height, sums, scaled, tw, th, cx + slideX, cy + slideY, FINE_RADIUS).score);
    }
  }
  if (scores.length === 0) return null;
  let best = 0;
  for (let i = 1; i < scores.length; i++) if (scores[i] > scores[best]) best = i;
  if (scores[best] < MIN_SCORE) return null;
  if (best === 0 || scores[best] - scores[0] < MIN_GAIN) return 1;
  let scale = SCALES[best];
  if (best > 0 && best < scores.length - 1) {
    // Parabola through the neighbours for a fraction of a step.
    const a = scores[best - 1];
    const b = scores[best];
    const c = scores[best + 1];
    const denom = a - 2 * b + c;
    if (denom < 0) scale += ((0.5 * (a - c)) / denom) * (SCALES[1] - SCALES[0]);
  }
  return scale;
}

export class LoomingDetector {
  private frames: { t: number; frame: ArrayLike<number> }[] = [];
  private recent: (number | null)[] = [];

  reset(): void {
    this.frames = [];
    this.recent = [];
  }

  /**
   * `small`: this frame as a `SIZE` grey image (0-255); `now`: seconds, monotonic. Returns a
   * finding when the middle of the view has been closing in fast for a few passes.
   */
  update(small: ArrayLike<number>, now: number): LoomingFinding | null {
    while (this.frames.length > 0 && now - this.frames[0].t > LOOK_BACK_RANGE[1]) this.frames.shift();
    let reference: { t: number; frame: ArrayLike<number> } | null = null;
    for (const f of this.frames) {
      const age = now - f.t;
      if (
        age >= LOOK_BACK_RANGE[0] &&
        age <= LOOK_BACK_RANGE[1] &&
        (reference === null || Math.abs(age - LOOK_BACK) < Math.abs(now - reference.t - LOOK_BACK))
      ) {
        reference = f;
      }
    }
    this.frames.push({ t: now, frame: small });

    let seconds: number | null = null;
    if (reference !== null) {
      const scale = growth(reference.frame, small);
      if (scale !== null && scale > 1) seconds = (now - reference.t) / (scale - 1);
    }
    this.recent.push(seconds);
    if (this.recent.length > CONFIRM_OF) this.recent.shift();
    const closing = this.recent.filter((s): s is number => s !== null && s < LOOM_SECONDS);
    if (seconds === null || seconds >= LOOM_SECONDS || closing.length < CONFIRM) return null;
    return { side: 'center', secondsToContact: Math.min(...closing.slice(-CONFIRM)) };
  }
}
