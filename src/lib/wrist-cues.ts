/**
 * Which vibration pattern the wrist unit plays for each cue. The patterns live on the board
 * (computer-vision/firmware/strider_wrist, `GET /cue?name=`); the phone only names them.
 *
 * Veer patterns name the CORRECTION, not the drift: drifting left plays "correct-right"
 * (long then short = turn back to the right). Rohan's research found a walker turned the
 * wrong way when told which side they had drifted to.
 *
 * Pure logic (no React Native imports) so it runs under `node --test`.
 */

import { isUrgent, type LiveCue } from './live-cues';

export type WristPattern = 'ready' | 'obstacle' | 'correct-left' | 'correct-right' | 'crossing' | 'urgent' | 'lost';

/** Every pattern with what it means, for the Learn patterns screen. Mirrors the firmware. */
export const WRIST_PATTERNS: { name: WristPattern; title: string; feel: string }[] = [
  { name: 'ready', title: 'Session started', feel: 'Two short' },
  { name: 'obstacle', title: 'Obstacle ahead', feel: 'Three short' },
  { name: 'urgent', title: 'Stop: something closing in, or a drop', feel: 'Five fast, strong' },
  { name: 'correct-left', title: 'Turn back to the left', feel: 'Short, then long' },
  { name: 'correct-right', title: 'Turn back to the right', feel: 'Long, then short' },
  { name: 'crossing', title: 'Crossing started', feel: 'One long' },
  { name: 'lost', title: 'Guidance lost (phone out of reach)', feel: 'Three medium, pause, three medium' },
];

/** The pattern for a camera warning. */
export function patternForLiveCue(cue: LiveCue): WristPattern {
  return isUrgent(cue) ? 'urgent' : 'obstacle';
}

/** The pattern for drifting to `side`: the correction back the other way. */
export function patternForDrift(side: 'left' | 'right'): WristPattern {
  return side === 'left' ? 'correct-right' : 'correct-left';
}

/** The board's address for a pattern. */
export function cueUrl(host: string, pattern: WristPattern): string {
  return `http://${host}/cue?name=${encodeURIComponent(pattern)}`;
}
