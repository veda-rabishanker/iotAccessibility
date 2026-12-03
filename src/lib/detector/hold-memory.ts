/**
 * Remember the last obstacle sentence so a holding cue still has speech.
 * Mirrors `computer-vision/detector/hold_memory.py`.
 *
 * Pure logic (no React Native imports) so it runs under `node --test`.
 */

import type { Cue } from './types';

export const SPOKEN_REASONS: ReadonlySet<string> = new Set(['pass', 'blocked', 'approaching', 'head', 'drop', 'path']);
export const CLEAR_REASONS: ReadonlySet<string> = new Set([
  'clear',
  'pending',
  'unsteady',
  'camera-missing',
  'model-missing',
]);

/**
 * Return the cue to publish and the obstacle sentence to keep. A spoken cue is remembered.
 * While the latest reason is `holding`, the published cue carries the remembered sentence
 * and its fields. Quiet reasons that mean "nothing to say" clear the memory.
 */
export function applyHoldMemory(cue: Cue, remembered: Cue | null): [Cue, Cue | null] {
  if (SPOKEN_REASONS.has(cue.reason)) return [cue, cue];
  if (CLEAR_REASONS.has(cue.reason)) return [cue, null];
  if (cue.reason === 'holding' && remembered !== null) {
    return [{ ...remembered, kind: cue.kind, reason: 'holding' }, remembered];
  }
  return [cue, remembered];
}
