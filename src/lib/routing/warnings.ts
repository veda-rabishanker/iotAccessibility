// "Obstacle ahead" warnings during a walk, from the community map: the obstacles along the
// chosen route (obstaclesAlongRoute) and the walker's GPS progress along it. Each obstacle
// is announced once, about 30 m before the walker reaches it, with the side of the route
// it is on: "Low branch ahead, on the right."
//
// Pure logic (no React Native imports) so it runs under `node --test`. It never says the
// way is clear and never gives distances as guidance; it only names what was reported.

import { locateOnRoute } from '../obstacle-map/rules';
import type { LatLng, MappedObstacle, RouteObstacle } from '../obstacle-map/types';

/** Announce an obstacle this far before the walker reaches it (metres along the route). */
export const WARN_AHEAD_M = 30;
/** Past an obstacle by this much: it is behind the walker, never announce it late. */
export const PASSED_M = 10;
/** Further than this from the route the walker has left it; stay quiet. */
export const OFF_ROUTE_M = 40;
/** A fix worse than this cannot say where along the route the walker is. */
export const MAX_ACCURACY_M = 30;
/** An obstacle within this of the route line is on the walker's path ("ahead"). */
export const ON_PATH_M = 3;

export type RouteSide = 'left' | 'right' | 'ahead';

export type RouteWarning = {
  obstacleId: string;
  side: RouteSide;
  speech: string;
  /** Metres along the route to the obstacle when announced; for the helper's display only. */
  aheadM: number;
};

const DEG = Math.PI / 180;
const M_PER_DEG_LAT = 6_371_008.8 * DEG;

/** Which side of the walking direction `p` lies on, at the route segment nearest it. */
export function sideOfRoute(route: readonly LatLng[], p: LatLng): RouteSide {
  if (route.length < 2) return 'ahead';
  const origin = route[0];
  const mPerDegLng = M_PER_DEG_LAT * Math.cos(origin.lat * DEG);
  const xy = (q: LatLng) => ({ x: (q.lng - origin.lng) * mPerDegLng, y: (q.lat - origin.lat) * M_PER_DEG_LAT });
  const pt = xy(p);
  let best = { d: Infinity, cross: 0 };
  for (let i = 0; i < route.length - 1; i++) {
    const a = xy(route[i]);
    const b = xy(route[i + 1]);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    if (len2 === 0) continue;
    const t = Math.max(0, Math.min(1, ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / len2));
    const d = Math.hypot(pt.x - (a.x + t * dx), pt.y - (a.y + t * dy));
    if (d < best.d) {
      // x east, y north: a positive cross product means p is to the left of a -> b.
      best = { d, cross: (dx * (pt.y - a.y) - dy * (pt.x - a.x)) / Math.sqrt(len2) };
    }
  }
  if (best.d === Infinity || Math.abs(best.cross) <= ON_PATH_M) return 'ahead';
  return best.cross > 0 ? 'left' : 'right';
}

/** "Pole ahead, on the left." / "Sidewalk closed ahead." */
export function warningSpeech(obstacle: Pick<MappedObstacle, 'label'>, side: RouteSide): string {
  const where = side === 'ahead' ? '' : `, on the ${side}`;
  return `${obstacle.label} ahead${where}.`;
}

/** Tracks which of a route's mapped obstacles have been announced. One per walk. */
export class RouteWarner {
  private readonly route: readonly LatLng[];
  private obstacles: RouteObstacle[] = [];
  private readonly done = new Set<string>();

  constructor(route: readonly LatLng[], obstacles: readonly RouteObstacle[] = []) {
    this.route = route;
    this.setObstacles(obstacles);
  }

  /** Replace the obstacle list (e.g. a refresh that picked up new camera reports). Already
   * announced obstacles stay announced. */
  setObstacles(obstacles: readonly RouteObstacle[]): void {
    this.obstacles = [...obstacles].sort((a, b) => a.alongM - b.alongM);
  }

  get count(): number {
    return this.obstacles.length;
  }

  /** Feed each GPS fix; returns the warnings to give now, nearest first. */
  update(here: LatLng, accuracyM: number): RouteWarning[] {
    if (!Number.isFinite(accuracyM) || accuracyM > MAX_ACCURACY_M || this.route.length < 2) return [];
    const { distanceM: offRoute, alongM: progress } = locateOnRoute(this.route, here);
    if (offRoute > OFF_ROUTE_M) return [];
    const out: RouteWarning[] = [];
    for (const { obstacle, alongM } of this.obstacles) {
      if (this.done.has(obstacle.id)) continue;
      const ahead = alongM - progress;
      if (ahead < -PASSED_M) {
        this.done.add(obstacle.id); // behind the walker: too late to be useful
        continue;
      }
      if (ahead > WARN_AHEAD_M) continue;
      this.done.add(obstacle.id);
      const side = sideOfRoute(this.route, obstacle.location);
      out.push({ obstacleId: obstacle.id, side, speech: warningSpeech(obstacle, side), aheadM: Math.max(0, Math.round(ahead)) });
    }
    return out;
  }
}
