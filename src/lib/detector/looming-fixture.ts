// Synthetic camera views for the looming tests (not a test file itself): a textured scene
// seen through a camera zoomed into its centre, like walking straight at it.
import { SIZE } from './looming.ts';

const [W, H] = SIZE;

/** Seeded random numbers (mulberry32), so the scene is the same every run. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A textured grey picture twice the working size (blurred noise: like a cluttered room). */
export function scene(seed = 1): { data: Float32Array; w: number; h: number } {
  const w = W * 2;
  const h = H * 2;
  const r = rng(seed);
  let data = Float32Array.from({ length: w * h }, () => Math.floor(r() * 256));
  // Gaussian blur, sigma 1.5 (the laptop test uses 3 at twice this size).
  const sigma = 1.5;
  const radius = 5;
  const kernel = Array.from({ length: 2 * radius + 1 }, (_, i) => Math.exp(-((i - radius) ** 2) / (2 * sigma * sigma)));
  const total = kernel.reduce((a, b) => a + b, 0);
  for (const horizontal of [true, false]) {
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let sum = 0;
        for (let k = -radius; k <= radius; k++) {
          const xx = horizontal ? Math.min(w - 1, Math.max(0, x + k)) : x;
          const yy = horizontal ? y : Math.min(h - 1, Math.max(0, y + k));
          sum += data[yy * w + xx] * kernel[k + radius];
        }
        out[y * w + x] = sum / total;
      }
    }
    data = out;
  }
  return { data, w, h };
}

/** The `SIZE` frame seen through a camera zoomed `zoom` times into the scene centre, slid by (dx, dy). */
export function view(s: { data: Float32Array; w: number; h: number }, zoom: number, dx = 0, dy = 0): Float32Array {
  const out = new Float32Array(W * H);
  const cx = s.w / 2 + (dx * 2) / zoom;
  const cy = s.h / 2 + (dy * 2) / zoom;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const sx = Math.min(s.w - 1.001, Math.max(0, ((x - W / 2) * 2) / zoom + cx));
      const sy = Math.min(s.h - 1.001, Math.max(0, ((y - H / 2) * 2) / zoom + cy));
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const fx = sx - x0;
      const fy = sy - y0;
      const at = (xx: number, yy: number) => s.data[yy * s.w + xx];
      out[y * W + x] =
        (at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx) * (1 - fy) + (at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx) * fy;
    }
  }
  return out;
}
