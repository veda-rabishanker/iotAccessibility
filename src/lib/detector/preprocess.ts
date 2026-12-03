/**
 * From the letterboxed RGBA pixels (drawn natively by Skia) to the model's input tensor:
 * float32 `[1, 3, size, size]`, RGB, 0-1, as `pipeline.py` builds it
 * (`rgb.astype(float32) / 255`, HWC -> CHW). The same pass measures the grey level of the
 * picture area for the quality gate (`quality.py` on `cv2.COLOR_BGR2GRAY`), so the frame is
 * only walked once.
 *
 * This is the one per-pixel loop left in JS (640 x 640 = 409,600 pixels). It runs at most
 * ~8 times a second on the newest frame only; measure it on the iPhone (see the hook's
 * `preMs`).
 *
 * Pure logic (no React Native imports) so it runs under `node --test`.
 */

import { statsFromSums, type GrayStats } from './quality';
import type { Letterbox } from './yolo';

const INV_255 = new Float32Array(256).map((_, i) => i / 255);

export type Prepared = { tensor: Float32Array; gray: GrayStats };

/**
 * `rgba` is `size * size * 4` bytes, row-major, already letterboxed. `out` may be passed in
 * to reuse one buffer between frames.
 */
export function rgbaToTensor(rgba: Uint8Array, letter: Letterbox, out?: Float32Array): Prepared {
  const size = letter.size;
  const plane = size * size;
  const tensor = out && out.length === 3 * plane ? out : new Float32Array(3 * plane);
  let sum = 0;
  let sumSq = 0;
  let count = 0;
  const x0 = letter.left;
  const x1 = letter.left + letter.newWidth;
  const y0 = letter.top;
  const y1 = letter.top + letter.newHeight;
  for (let y = 0; y < size; y++) {
    const inRows = y >= y0 && y < y1;
    let p = y * size;
    let o = p * 4;
    for (let x = 0; x < size; x++, p++, o += 4) {
      const r = rgba[o];
      const g = rgba[o + 1];
      const b = rgba[o + 2];
      tensor[p] = INV_255[r];
      tensor[plane + p] = INV_255[g];
      tensor[2 * plane + p] = INV_255[b];
      if (inRows && x >= x0 && x < x1) {
        // OpenCV's BGR2GRAY in its exact fixed-point form (0.299 R + 0.587 G + 0.114 B, rounded).
        const grey = (r * 4899 + g * 9617 + b * 1868 + 8192) >> 14;
        sum += grey;
        sumSq += grey * grey;
        count++;
      }
    }
  }
  return { tensor, gray: statsFromSums(sum, sumSq, count) };
}

/** Depth Anything V2's input: 182 x 238 (`depth.py` picks this for 640x480 and 320x240). */
export const DEPTH_HEIGHT = 182;
export const DEPTH_WIDTH = 238;
const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

/**
 * RGBA pixels already resized to `width` x `height` (Skia does that natively) to the depth
 * model's float32 `[1, 3, height, width]` input: RGB, 0-1, ImageNet mean/std, as `depth.py`.
 */
export function rgbaToDepthTensor(
  rgba: Uint8Array,
  width: number = DEPTH_WIDTH,
  height: number = DEPTH_HEIGHT,
  out?: Float32Array,
): Float32Array {
  const plane = width * height;
  const tensor = out && out.length === 3 * plane ? out : new Float32Array(3 * plane);
  for (let c = 0; c < 3; c++) {
    const scale = 1 / (255 * STD[c]);
    const shift = MEAN[c] / STD[c];
    const base = c * plane;
    for (let p = 0, o = c; p < plane; p++, o += 4) tensor[base + p] = rgba[o] * scale - shift;
  }
  return tensor;
}

/** RGBA pixels (already shrunk to the thumbnail size) to grey 0-255, OpenCV's BGR2GRAY weights. */
export function rgbaToGray(rgba: Uint8Array, count: number, out?: Float32Array): Float32Array {
  const gray = out && out.length === count ? out : new Float32Array(count);
  for (let p = 0, o = 0; p < count; p++, o += 4) {
    gray[p] = (rgba[o] * 4899 + rgba[o + 1] * 9617 + rgba[o + 2] * 1868 + 8192) >> 14;
  }
  return gray;
}
