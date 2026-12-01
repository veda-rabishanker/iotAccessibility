// Plans walking routes: asks the router for alternatives, scores each by the obstacles the
// community map has along it, asks once more to go around those obstacles if every route
// has some, then finds the street crossings on each route (from the router's own map).

import type { LatLng } from '../obstacle-map/types';
import {
  ROUTE_CORRIDOR_M,
  avoidAreas,
  boundsAround,
  crossingsFromEdges,
  distinctRoutes,
  rankAndLabel,
  scoreRoute,
  withCrossingKinds,
} from './plan';
import type { PlannedRoute, RawRoute, RoutePlan, RoutingDeps } from './types';

/** Routes offered at most. */
export const MAX_ROUTES = 3;

export async function planRoutes(from: LatLng, to: LatLng, deps: RoutingDeps): Promise<RoutePlan> {
  const raw = distinctRoutes(await deps.fetchRoutes(from, to, { alternates: 2, avoid: [] }));
  if (raw.length === 0) return { from, to, routes: [] };

  let planned = await Promise.all(raw.map((r, i) => withObstacles(r, `r${i}`, false, deps)));

  // Every route passes something: ask the router to go around the obstacles on the best one.
  if (planned.every((r) => r.obstacles.length > 0)) {
    const best = [...planned].sort((a, b) => a.scoreM - b.scoreM)[0];
    try {
      const around = await deps.fetchRoutes(from, to, {
        alternates: 0,
        avoid: avoidAreas(best.obstacles.map((o) => o.obstacle)),
      });
      const fresh = distinctRoutes([...raw, ...around]).slice(raw.length);
      const extra = await Promise.all(fresh.map((r, i) => withObstacles(r, `a${i}`, true, deps)));
      planned = planned.concat(extra);
    } catch {
      // The detour is a bonus; the plain alternatives still stand.
    }
  }

  const routes = rankAndLabel(planned).slice(0, MAX_ROUTES);

  // Crossings come from the router itself (which stretches are crosswalks); traffic lights
  // from OpenStreetMap when that answers in time. Both are extras: routes stand without them.
  let crossingsError: string | undefined;
  const found = await Promise.allSettled(routes.map((r) => deps.fetchRouteEdges(r.points)));
  found.forEach((result, i) => {
    if (result.status === 'fulfilled') routes[i].crossings = crossingsFromEdges(routes[i].points, result.value);
    else crossingsError = String((result.reason as Error)?.message ?? result.reason);
  });
  if (deps.fetchCrossingNodes && routes.some((r) => r.crossings.length > 0)) {
    try {
      const nodes = await deps.fetchCrossingNodes(boundsAround(routes.flatMap((r) => r.points)));
      for (const r of routes) r.crossings = withCrossingKinds(r.crossings, nodes);
    } catch {
      // Traffic-light detail unavailable (OpenStreetMap servers busy); crossings still known.
    }
  }
  return { from, to, routes, crossingsError };
}

async function withObstacles(raw: RawRoute, id: string, avoidsObstacles: boolean, deps: RoutingDeps): Promise<PlannedRoute> {
  const obstacles = await deps.obstaclesAlongRoute(raw.points, ROUTE_CORRIDOR_M);
  return {
    id,
    ...raw,
    obstacles,
    crossings: [],
    scoreM: scoreRoute(raw.distanceM, obstacles),
    labels: [],
    avoidsObstacles,
  };
}
