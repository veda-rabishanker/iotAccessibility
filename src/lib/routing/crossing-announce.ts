// When to say "Crossing ahead" and "At the crossing" during a walk.
//
// The old rule spoke within 30 m (straight line) of a crossing's kerb. Phone GPS downtown
// is off by 7-20 m with ~2 s of lag, so that could mean half a block early. Now:
//   - distance is measured ALONG the route (map-matched), not as the crow flies, so a
//     crossing on a parallel street or behind the walker doesn't trigger it;
//   - "Crossing ahead" needs a fix good to 15 m, and the crossing 25 m or less ahead;
//   - "At the crossing" is said once the walker has STOPPED (standing at the kerb) within
//     max(10 m, 1.5 x GPS accuracy) of it. Stopping is what a blind traveller does at a
//     kerb, so it pins the moment better than any distance can.
//
// Pure logic (no React Native imports) so it runs under `node --test`.

import { locateOnRoute } from '../obstacle-map/rules';
import type { LatLng } from '../obstacle-map/types';
import { crossingAheadSpoken, crossingKindWords } from './plan';
import type { RouteCrossing } from './types';
import { OFF_ROUTE_M } from './warnings';

/** Say "Crossing ahead" this far before the kerb, along the route (m). */
export const ANNOUNCE_AHEAD_M = 25;
/** ...only with a fix at least this good (m). */
export const ANNOUNCE_MAX_ACCURACY_M = 15;
/** Standing within max(this, 1.5 x accuracy) of the kerb counts as "at the crossing" (m). */
export const AT_CROSSING_MIN_M = 10;
/** Worse than this, GPS can't say where along the route the walker is. */
export const MAX_ACCURACY_M = 30;

export type CrossingAnnouncement = {
  kind: 'ahead' | 'at';
  crossing: RouteCrossing;
  speech: string;
  /** Metres along the route to the kerb (negative = already past it). */
  aheadM: number;
};

export class CrossingAnnouncer {
  private readonly route: readonly LatLng[];
  private readonly crossings: readonly RouteCrossing[];
  private readonly said = new Map<number, Set<'ahead' | 'at'>>();
  /** The next crossing and how far along the route it is, after the last good fix. */
  next: { crossing: RouteCrossing; aheadM: number } | null = null;

  constructor(route: readonly LatLng[], crossings: readonly RouteCrossing[]) {
    this.route = route;
    this.crossings = [...crossings].sort((a, b) => a.alongM - b.alongM);
  }

  private has(c: RouteCrossing, kind: 'ahead' | 'at'): boolean {
    return this.said.get(c.alongM)?.has(kind) ?? false;
  }

  private mark(c: RouteCrossing, kind: 'ahead' | 'at'): void {
    const set = this.said.get(c.alongM) ?? new Set();
    set.add(kind);
    this.said.set(c.alongM, set);
  }

  /** Feed each GPS fix; `standing` is true when the walker has stopped (CrossingAssist). */
  update(here: LatLng, accuracyM: number, standing: boolean): CrossingAnnouncement[] {
    if (!Number.isFinite(accuracyM) || accuracyM > MAX_ACCURACY_M || this.route.length < 2) return [];
    const { distanceM: offRoute, alongM: progress } = locateOnRoute(this.route, here);
    if (offRoute > OFF_ROUTE_M) return [];
    const atM = Math.max(AT_CROSSING_MIN_M, 1.5 * accuracyM);
    const out: CrossingAnnouncement[] = [];
    this.next = null;
    for (const c of this.crossings) {
      const aheadM = c.alongM - progress;
      if (aheadM < -(c.lengthM + atM)) continue; // crossed it already
      // Stood at this one and have stepped onto it: it's behind us, even if GPS still puts
      // us near its kerb. Back-to-back crossings (a median, a corner) need the next one.
      if (this.has(c, 'at') && aheadM < 0) continue;
      if (this.next === null) this.next = { crossing: c, aheadM };
      if (standing && Math.abs(aheadM) <= atM && !this.has(c, 'at')) {
        this.mark(c, 'at');
        this.mark(c, 'ahead'); // too late for "ahead" now
        out.push({ kind: 'at', crossing: c, aheadM, speech: `At the crossing${crossingKindWords(c)}.` });
      } else if (
        !this.has(c, 'ahead') &&
        accuracyM <= ANNOUNCE_MAX_ACCURACY_M &&
        aheadM >= 0 &&
        aheadM <= ANNOUNCE_AHEAD_M
      ) {
        this.mark(c, 'ahead');
        out.push({ kind: 'ahead', crossing: c, aheadM, speech: crossingAheadSpoken(c) });
      }
      break; // only the next crossing matters
    }
    return out;
  }
}
