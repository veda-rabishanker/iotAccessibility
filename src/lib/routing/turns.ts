// Spoken turn-by-turn directions for a walk with the phone in a pocket.
//
// From the router's maneuvers (placed along the route) and each GPS fix:
//   - at the start: the route length and the first instruction ("Walk east on Main Street.
//     Then turn left onto Oak Street.");
//   - about 30 m before each turn: "In 30 metres, turn left onto Oak Street.";
//   - at the turn (10 m or less, GPS lags ~2 s): the instruction itself;
//   - arriving: "You have arrived at your destination.";
//   - more than 25 m from the route on two fixes in a row: "You are off the route.", and
//     "Back on the route." once within 15 m again.
// Distances are rounded to 5 m and never said with a poor fix (worse than 25 m).
//
// Pure logic (no React Native imports) so it runs under `node --test`.

import { locateOnRoute } from '../obstacle-map/rules';
import type { LatLng } from '../obstacle-map/types';
import type { RouteManeuver } from './types';

/** Say "In N metres, ..." this far before a turn (m). */
export const TURN_ALERT_M = 30;
/** Say the instruction itself this close to the turn (m). */
export const TURN_NOW_M = 10;
/** Skip the advance warning when the turn comes sooner than this after the last one (m). */
export const MIN_ALERT_GAP_M = 15;
/** A fix worse than this can't place the walker along the route. */
export const MAX_ACCURACY_M = 25;
/** Further than this from the route on two fixes in a row: off the route. */
export const OFF_ROUTE_M = 25;
/** Back within this: on the route again. */
export const BACK_ON_ROUTE_M = 15;

const ARRIVE_TYPES = new Set([4, 5, 6]);
const START_TYPES = new Set([1, 2, 3]);

function lowerFirst(s: string): string {
  return s.length > 0 ? s[0].toLowerCase() + s.slice(1) : s;
}

/** "850 metres" / "1.2 kilometres". */
export function spokenDistance(m: number): string {
  if (m < 1000) return `${Math.max(5, Math.round(m / 10) * 10)} metres`;
  return `${(Math.round(m / 100) / 10).toString()} kilometres`;
}

/** What to say when the walk starts. */
export function routeIntro(distanceM: number, durationS: number, maneuvers: readonly RouteManeuver[]): string {
  const minutes = Math.max(1, Math.round(durationS / 60));
  const first = maneuvers.find((m) => START_TYPES.has(m.type)) ?? maneuvers[0];
  const lead = `Route: ${spokenDistance(distanceM)}, about ${minutes} minute${minutes === 1 ? '' : 's'}.`;
  return first ? `${lead} ${first.speech}` : lead;
}

export type TurnSpeech = { kind: 'alert' | 'now' | 'arrive' | 'off-route' | 'on-route'; speech: string };

export class TurnGuide {
  private readonly route: readonly LatLng[];
  private readonly turns: RouteManeuver[];
  private readonly alerted = new Set<number>();
  private readonly done = new Set<number>();
  private offCount = 0;
  private off = false;
  /** The next instruction and metres to it, after the last usable fix (for the screen). */
  next: { maneuver: RouteManeuver; aheadM: number } | null = null;

  constructor(route: readonly LatLng[], maneuvers: readonly RouteManeuver[]) {
    this.route = route;
    // The start instruction is said by routeIntro; guide the rest in order.
    this.turns = maneuvers.filter((m) => !START_TYPES.has(m.type)).sort((a, b) => a.alongM - b.alongM);
  }

  update(here: LatLng, accuracyM: number): TurnSpeech[] {
    if (!Number.isFinite(accuracyM) || accuracyM > MAX_ACCURACY_M || this.route.length < 2) return [];
    const { distanceM: offRoute, alongM: progress } = locateOnRoute(this.route, here);
    const out: TurnSpeech[] = [];

    // Off the route: say so once, and once more when back. No turn talk while off it.
    if (offRoute > OFF_ROUTE_M) {
      this.offCount += 1;
      if (this.offCount >= 2 && !this.off) {
        this.off = true;
        out.push({ kind: 'off-route', speech: 'You are off the route.' });
      }
      return out;
    }
    this.offCount = 0;
    if (this.off) {
      if (offRoute > BACK_ON_ROUTE_M) return out;
      this.off = false;
      out.push({ kind: 'on-route', speech: 'Back on the route.' });
    }

    this.next = null;
    let previousAlongM = 0;
    for (const m of this.turns) {
      const aheadM = m.alongM - progress;
      if (this.done.has(m.alongM)) {
        previousAlongM = m.alongM;
        continue;
      }
      if (aheadM <= TURN_NOW_M) {
        // At it (or GPS says we're past it): say it now, once.
        this.done.add(m.alongM);
        this.alerted.add(m.alongM);
        previousAlongM = m.alongM;
        if (aheadM < -TURN_ALERT_M) continue; // long past (e.g. a jump in GPS): stay quiet
        out.push(ARRIVE_TYPES.has(m.type) ? { kind: 'arrive', speech: m.speech } : { kind: 'now', speech: m.speech });
        break; // one instruction per fix; a turn right after this one is said on the next fix
      }
      if (this.next === null) this.next = { maneuver: m, aheadM };
      if (
        !this.alerted.has(m.alongM) &&
        aheadM <= TURN_ALERT_M &&
        !ARRIVE_TYPES.has(m.type) &&
        m.alongM - previousAlongM >= MIN_ALERT_GAP_M
      ) {
        this.alerted.add(m.alongM);
        const metres = Math.max(TURN_NOW_M, Math.round(aheadM / 5) * 5);
        out.push({ kind: 'alert', speech: `In ${metres} metres, ${lowerFirst(m.instruction)}` });
      }
      break; // only the next turn matters
    }
    return out;
  }
}
