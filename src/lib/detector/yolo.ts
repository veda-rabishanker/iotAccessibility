/**
 * Letterbox geometry and YOLO output decoding. Mirrors `computer-vision/detector/yolo.py`.
 *
 * The phone draws the letterboxed picture natively (Skia), so `letterbox()` here returns only
 * the geometry: the same scale, padding and placement numbers the Python computes.
 *
 * Pure logic (no React Native imports) so it runs under `node --test`.
 */

import type { Box } from './types';
import { COCO, lookup, type ClassInfo, type Vocabulary } from './vocab';

export const CONFIDENCE_MIN = 0.45;
export const NMS_IOU = 0.5;
export const LETTERBOX_FILL = 114;
export const INPUT_SIZE = 640;

export type Letterbox = {
  size: number;
  scale: number;
  padX: number;
  padY: number;
  /** Where the resized picture is placed (integer pixels, as numpy slices it). */
  left: number;
  top: number;
  newWidth: number;
  newHeight: number;
  sourceWidth: number;
  sourceHeight: number;
};

/** Python's round(): halves go to the even neighbour. */
export function pyRound(x: number): number {
  const floor = Math.floor(x);
  const diff = x - floor;
  if (diff > 0.5) return floor + 1;
  if (diff < 0.5) return floor;
  return floor % 2 === 0 ? floor : floor + 1;
}

export function letterbox(width: number, height: number, size: number = INPUT_SIZE): Letterbox {
  const scale = size / Math.max(height, width);
  const newWidth = pyRound(width * scale);
  const newHeight = pyRound(height * scale);
  const padX = (size - newWidth) / 2;
  const padY = (size - newHeight) / 2;
  return {
    size,
    scale,
    padX,
    padY,
    left: pyRound(padX),
    top: pyRound(padY),
    newWidth,
    newHeight,
    sourceWidth: width,
    sourceHeight: height,
  };
}

/**
 * Turn a raw detector tensor into walker boxes in source-frame pixels.
 *
 * `data` is the tensor's flat row-major data and `dims` its shape. Accepts the one-to-many
 * head `[1, 4 + K, N]` (cx, cy, w, h, K scores; NMS applied here) and the end-to-end head
 * `[1, M, 6]` (x0, y0, x1, y1, score, class), both in letterboxed network pixels.
 */
export function predictionsToBoxes(
  data: ArrayLike<number>,
  dims: readonly number[],
  letter: Letterbox,
  vocab: Vocabulary = COCO,
  minConfidence: number | null = null,
): Box[] {
  const floor = minConfidence ?? CONFIDENCE_MIN;
  let shape = [...dims];
  if (shape.length === 3) shape = shape.slice(1);
  if (shape.length !== 2) return [];
  const [rows, cols] = shape;
  if (cols === 6 && rows !== 4 + vocab.size) return endToEndBoxes(data, rows, letter, vocab, floor);
  const classes = rows - 4;
  if (classes <= 0) return [];
  const candidates: Box[] = [];
  for (let i = 0; i < cols; i++) {
    let best = 0;
    let bestScore = data[4 * cols + i];
    for (let c = 1; c < classes; c++) {
      const score = data[(4 + c) * cols + i];
      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
    }
    if (!(bestScore >= floor)) continue;
    const meaning = lookup(vocab, best);
    if (!meaning) continue;
    const cx = data[i];
    const cy = data[cols + i];
    const w = data[2 * cols + i];
    const h = data[3 * cols + i];
    const [x0, y0, x1, y1] = mapCorners(cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2, letter);
    candidates.push(makeBox(meaning, bestScore, x0, y0, x1, y1));
  }
  return nms(candidates);
}

function endToEndBoxes(
  data: ArrayLike<number>,
  rows: number,
  letter: Letterbox,
  vocab: Vocabulary,
  floor: number,
): Box[] {
  const boxes: Box[] = [];
  for (let r = 0; r < rows; r++) {
    const o = r * 6;
    const confidence = data[o + 4];
    if (confidence < floor) continue;
    const meaning = lookup(vocab, Math.trunc(data[o + 5]));
    if (!meaning) continue;
    const [x0, y0, x1, y1] = mapCorners(data[o], data[o + 1], data[o + 2], data[o + 3], letter);
    boxes.push(makeBox(meaning, confidence, x0, y0, x1, y1));
  }
  return nms(boxes);
}

function makeBox(meaning: ClassInfo, confidence: number, x0: number, y0: number, x1: number, y1: number): Box {
  return {
    className: meaning.className,
    rank: meaning.rank,
    confidence: Math.round(confidence * 1000) / 1000,
    x0,
    y0,
    x1,
    y1,
    mover: meaning.mover,
  };
}

function mapCorners(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  letter: Letterbox,
): [number, number, number, number] {
  const unmap = (x: number, y: number): [number, number] => {
    const sx = (x - letter.padX) / letter.scale;
    const sy = (y - letter.padY) / letter.scale;
    return [Math.min(Math.max(sx, 0), letter.sourceWidth), Math.min(Math.max(sy, 0), letter.sourceHeight)];
  };
  const a = unmap(x0, y0);
  const b = unmap(x1, y1);
  return [a[0], a[1], b[0], b[1]];
}

export function iou(a: Box, b: Box): number {
  const ix0 = Math.max(a.x0, b.x0);
  const iy0 = Math.max(a.y0, b.y0);
  const ix1 = Math.min(a.x1, b.x1);
  const iy1 = Math.min(a.y1, b.y1);
  const inter = Math.max(0, ix1 - ix0) * Math.max(0, iy1 - iy0);
  const areaA = Math.max(0, a.x1 - a.x0) * Math.max(0, a.y1 - a.y0);
  const areaB = Math.max(0, b.x1 - b.x0) * Math.max(0, b.y1 - b.y0);
  const union = areaA + areaB - inter;
  if (union <= 0) return 0;
  return inter / union;
}

function nms(boxes: Box[]): Box[] {
  // Stable sort, highest confidence first (Python's sorted(reverse=True) keeps equal ones in order).
  const ordered = boxes
    .map((box, index) => ({ box, index }))
    .sort((a, b) => b.box.confidence - a.box.confidence || a.index - b.index)
    .map((e) => e.box);
  const kept: Box[] = [];
  for (const box of ordered) {
    if (kept.some((other) => iou(box, other) >= NMS_IOU)) continue;
    kept.push(box);
  }
  return kept;
}
