/**
 * What the session screen's indicators show, around the mascot:
 * - dots on the ring for what the phone's camera is tracking right now: red for people,
 *   amber for obstacles, placed by where each is across the picture and moving with it,
 *   for as long as it stays in view (`sceneDots`, `SceneHold`). Without a live scene (the
 *   laptop's camera, the demo script), the last spoken warning, for `SHOW_MS`;
 * - the veer arrow: which way the walker is drifting, from the cue until back near the line.
 *
 * Spoken and buzzed warnings are unchanged by this; these are for sighted helpers and
 * demos: the walker gets the same cues by voice and vibration.
 *
 * Pure logic (no React Native imports) so it runs under `node --test`.
 */

import { isUrgent, type LiveCue } from './live-cues';

export const SHOW_MS = 3500;

export type IndicatorSide = 'left' | 'center' | 'right';

/** People are drawn red, everything else amber. */
export type DotKind = 'person' | 'obstacle';

export type ObstacleIndicator = {
  side: IndicatorSide;
  kind: DotKind;
  urgent: boolean;
  /** Short caption under the stage, e.g. "Chair close, left". */
  label: string;
};

export type VeerIndicator = { side: 'left' | 'right'; label: string };

/** A camera cue as an obstacle indicator, or null once it is older than `SHOW_MS`. */
export function obstacleIndicator(cue: LiveCue | null, shownAtMs: number | null, nowMs: number): ObstacleIndicator | null {
  if (!cue || shownAtMs === null || nowMs - shownAtMs >= SHOW_MS) return null;
  const side: IndicatorSide = cue.side === 'left' || cue.side === 'right' ? cue.side : 'center';
  return { side, kind: kindOf(cue.className), urgent: isUrgent(cue), label: cue.speech.replace(/\.\s*$/, '').replace(/\.\s+/g, '. ') };
}

/** A drift cue ("Veering left.") as an arrow, or null once it is older than `SHOW_MS`. */
export function veerIndicator(side: 'left' | 'right' | null, shownAtMs: number | null, nowMs: number): VeerIndicator | null {
  if (side === null || shownAtMs === null || nowMs - shownAtMs >= SHOW_MS) return null;
  return { side, label: `Drifting ${side}` };
}

/** Where on the ring (degrees, 0 = right, -90 = top) a cue from `side` is drawn. */
export function ringAngleDeg(side: IndicatorSide): number {
  if (side === 'left') return -150;
  if (side === 'right') return -30;
  return -90;
}

/** Position (from the ring's centre, y down) of a point on a ring of `radius` at `side`. */
export function ringPoint(side: IndicatorSide, radius: number): { x: number; y: number } {
  const a = (ringAngleDeg(side) * Math.PI) / 180;
  return { x: radius * Math.cos(a), y: radius * Math.sin(a) };
}

export function kindOf(className: string | null | undefined): DotKind {
  return className === 'person' ? 'person' : 'obstacle';
}

// --- Live scene: what the phone's detector is tracking right now -------------------------

/** A tracked thing in view: where across the picture it is (0 = left edge, 1 = right). */
export type SceneDot = { id: number; kind: DotKind; x: number; urgent: boolean; label: string };

/** At most this many dots, the biggest (nearest) first. */
export const SCENE_MAX = 8;
/** A dot stays this long after its track was last seen, so a missed frame doesn't blink it. */
export const SCENE_HOLD_MS = 600;
/** Positions snap to this step so the screen redraws only when something really moves. */
const X_STEP = 1 / 25;

type TrackLike = {
  trackId: number;
  hits: number;
  approaching: boolean;
  box: { className: string; x0: number; x1: number; y0: number; y1: number };
};

/**
 * Everything tracked in this frame (what the detector draws, not only confirmed tracks) as
 * dots, biggest (nearest) first. Spoken warnings still need confirmed tracks (policy).
 */
export function sceneDots(tracks: readonly TrackLike[], width: number): SceneDot[] {
  return [...tracks]
    .sort((a, b) => b.box.y1 - b.box.y0 - (a.box.y1 - a.box.y0))
    .slice(0, SCENE_MAX)
    .map((t) => {
      const x = Math.min(1, Math.max(0, (t.box.x0 + t.box.x1) / 2 / width));
      return {
        id: t.trackId,
        kind: kindOf(t.box.className),
        x: Math.round(x / X_STEP) * X_STEP,
        urgent: t.approaching,
        label: t.box.className.charAt(0).toUpperCase() + t.box.className.slice(1),
      };
    });
}

/** Keeps each dot up for `SCENE_HOLD_MS` after it was last seen (at its last position). */
export class SceneHold {
  private seen = new Map<number, { dot: SceneDot; atMs: number }>();

  update(dots: readonly SceneDot[], nowMs: number): SceneDot[] {
    for (const dot of dots) this.seen.set(dot.id, { dot, atMs: nowMs });
    for (const [id, { atMs }] of this.seen) if (nowMs - atMs > SCENE_HOLD_MS) this.seen.delete(id);
    return [...this.seen.values()].map((v) => v.dot).sort((a, b) => a.id - b.id);
  }

  clear(): void {
    this.seen.clear();
  }
}

export function sameScene(a: readonly SceneDot[], b: readonly SceneDot[]): boolean {
  return (
    a.length === b.length &&
    a.every((d, i) => d.id === b[i].id && d.x === b[i].x && d.kind === b[i].kind && d.urgent === b[i].urgent)
  );
}

/** Left / ahead / right thirds of the picture. */
export function sideOf(x: number): IndicatorSide {
  return x < 1 / 3 ? 'left' : x > 2 / 3 ? 'right' : 'center';
}

/** "Person left", "Chair ahead". */
export function dotLabel(dot: Pick<SceneDot, 'label' | 'x'>): string {
  const side = sideOf(dot.x);
  return `${dot.label} ${side === 'center' ? 'ahead' : side}`;
}

/**
 * Position on the ring for a picture position: the left edge of the picture is up-left
 * (-150 degrees), the middle is the top, the right edge up-right (-30 degrees).
 */
export function ringPointAt(x: number, radius: number): { x: number; y: number } {
  const a = ((-150 + 120 * Math.min(1, Math.max(0, x))) * Math.PI) / 180;
  return { x: radius * Math.cos(a), y: radius * Math.sin(a) };
}

/** Where a spoken cue's side sits across the picture (for drawing it like a scene dot). */
export function sideX(side: IndicatorSide): number {
  return side === 'left' ? 0 : side === 'right' ? 1 : 0.5;
}

/**
 * The laptop's published scene (`/api/cue` → `scene`: confirmed tracks with id, class_name,
 * x across the picture 0..1, box height h, approaching) as dots, the same way as the phone's.
 */
export function parseScene(data: unknown): SceneDot[] {
  const raw = (data as { scene?: unknown } | null)?.scene;
  if (!Array.isArray(raw)) return [];
  const tracks: TrackLike[] = [];
  for (const item of raw) {
    const t = item as { id?: unknown; class_name?: unknown; x?: unknown; h?: unknown; approaching?: unknown };
    if (typeof t.id !== 'number' || typeof t.class_name !== 'string' || typeof t.x !== 'number') continue;
    const h = typeof t.h === 'number' ? t.h : 0;
    tracks.push({
      trackId: t.id,
      hits: 1,
      approaching: t.approaching === true,
      box: { className: t.class_name, x0: t.x, x1: t.x, y0: 0, y1: h },
    });
  }
  return sceneDots(tracks, 1);
}
