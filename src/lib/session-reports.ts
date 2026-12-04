/**
 * Obstacles the camera warned about during a walk, filed on the shared community map so the
 * next walker's route knows about them (Route Alerts, route choice, route warnings).
 *
 * Only things that stay put (a chair, a bin, a barrier...), never people, vehicles or
 * anything moving, and never an unnamed "Watch out". Each obstacle is filed once: the same
 * kind is not filed again within `SAME_PLACE_M` of where it was last filed (or within
 * `SAME_TIME_MS` when there is no GPS position to compare). The map itself merges reports
 * from different phones.
 *
 * Pure logic (no React Native imports) so it runs under `node --test`.
 */

import type { LiveCue } from './live-cues';
import { distanceM } from './obstacle-map/rules';
import type { LatLng, ObstacleKind, ObstacleSighting } from './obstacle-map/types';

/** Camera class -> what goes on the map. Movers are never filed. */
export const REPORTABLE: Readonly<Record<string, { kind: ObstacleKind; label: string }>> = {
  chair: { kind: 'blocked-sidewalk', label: 'Chair on the sidewalk' },
  table: { kind: 'blocked-sidewalk', label: 'Table on the sidewalk' },
  bench: { kind: 'blocked-sidewalk', label: 'Bench in the way' },
  bin: { kind: 'blocked-sidewalk', label: 'Bin on the sidewalk' },
  barrier: { kind: 'barrier', label: 'Barrier' },
  pole: { kind: 'pole', label: 'Pole' },
  hydrant: { kind: 'pole', label: 'Fire hydrant' },
  branch: { kind: 'overhead', label: 'Low branch' },
};

/** The same kind within this distance of the last report is the same obstacle (m). */
export const SAME_PLACE_M = 25;
/** Without positions to compare, the same kind within this time is the same obstacle. */
export const SAME_TIME_MS = 60_000;
/** Detector confidence sent with a camera report (the cue was already confirmed over frames). */
export const CAMERA_CONFIDENCE = 0.8;

export type Fix = { location: LatLng; accuracyM: number };

/** What goes on the map for this cue, or null if it is not something that stays put. */
export function reportableFor(cue: LiveCue): { kind: ObstacleKind; label: string } | null {
  if (!cue.className) return null;
  return REPORTABLE[cue.className] ?? null;
}

/** The sighting to file for `cue`, seen at `fix`. */
export function sightingFor(cue: LiveCue, fix: Fix, deviceId: string, seenAtMs: number, place?: string): ObstacleSighting | null {
  const what = reportableFor(cue);
  if (!what) return null;
  const side = cue.side === 'left' || cue.side === 'right' ? cue.side : 'ahead';
  return {
    kind: what.kind,
    label: what.label,
    location: fix.location,
    accuracyM: fix.accuracyM,
    side,
    confidence: CAMERA_CONFIDENCE,
    seenAt: new Date(seenAtMs).toISOString(),
    deviceId,
    source: 'camera',
    ...(place ? { place } : {}),
  };
}

/** Remembers what this walk already filed, so each obstacle goes on the map once. */
export class SessionReporter {
  private filed: { kind: ObstacleKind; atMs: number; location: LatLng | null }[] = [];

  /** Whether `cue` should be filed now (it is reportable and not already filed here). */
  shouldFile(cue: LiveCue, nowMs: number, location: LatLng | null): boolean {
    const what = reportableFor(cue);
    if (!what) return false;
    return !this.filed.some((f) => {
      if (f.kind !== what.kind) return false;
      if (f.location && location) return distanceM(f.location, location) < SAME_PLACE_M;
      return nowMs - f.atMs < SAME_TIME_MS;
    });
  }

  /** Call when a report for `cue` was sent (or is being sent). */
  markFiled(cue: LiveCue, nowMs: number, location: LatLng | null): void {
    const what = reportableFor(cue);
    if (what) this.filed.push({ kind: what.kind, atMs: nowMs, location });
  }
}
