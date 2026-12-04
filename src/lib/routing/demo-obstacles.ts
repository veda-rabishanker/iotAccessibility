// Demo obstacles: a few made-up alerts placed on the router's first route, only on the part
// no other route shares, so Route ready can show an alternative with none. For demos where
// the community map is empty along the walk. On unless EXPO_PUBLIC_STRIDER_DEMO_OBSTACLES=0.
//
// They are added on top of the real map's obstacles (never instead), only to the plan, and
// never uploaded. Labels end in "(demo)" so nobody mistakes them for real reports.

import { distanceM, locateOnRoute, pointAlongRoute, routeLengthM } from '../obstacle-map/rules';
import type { LatLng, MappedObstacle, ObstacleKind, RouteObstacle } from '../obstacle-map/types';
import { distinctRoutes } from './plan';
import type { RawRoute, RoutingDeps } from './types';

/** A demo obstacle sits at least this far from every other route, so those stay clear. */
export const APART_M = 40;
/** And at least this far from either end (not on the doorstep). */
const END_MARGIN_M = 60;
const STEP_M = 10;

const DEMO: { kind: ObstacleKind; label: string; at: number; agoMin: number }[] = [
  { kind: 'construction', label: 'Sidewalk closed (demo)', at: 0.3, agoMin: 20 },
  { kind: 'overhead', label: 'Low branch (demo)', at: 0.55, agoMin: 45 },
  { kind: 'surface', label: 'Broken curb (demo)', at: 0.8, agoMin: 90 },
];

export function demoObstaclesEnabled(): boolean {
  return process.env.EXPO_PUBLIC_STRIDER_DEMO_OBSTACLES !== '0';
}

/**
 * Demo obstacles along `routes[0]` (the router's choice), on the stretch at least `APART_M`
 * from every other route. With one route only, spread along the whole of it (the planner
 * then asks the router for a way around them). Empty when the routes overlap everywhere.
 */
export function placeDemoObstacles(routes: readonly RawRoute[], nowMs: number): MappedObstacle[] {
  if (routes.length === 0) return [];
  const [first, ...others] = routes;
  const length = routeLengthM(first.points);
  const spots: number[] = [];
  for (let along = END_MARGIN_M; along <= length - END_MARGIN_M; along += STEP_M) {
    const p = pointAlongRoute(first.points, along);
    if (others.every((o) => locateOnRoute(o.points, p).distanceM >= APART_M)) spots.push(along);
  }
  if (spots.length === 0) return [];
  return DEMO.map((d, i) => {
    const location = pointAlongRoute(first.points, spots[Math.min(spots.length - 1, Math.floor(d.at * spots.length))]);
    const seen = new Date(nowMs - d.agoMin * 60_000).toISOString();
    return {
      id: `demo-${i + 1}`,
      kind: d.kind,
      label: d.label,
      location,
      firstSeen: seen,
      lastSeen: seen,
      sightings: 3,
      reporters: 2,
      status: 'confirmed' as const,
      expiresAt: new Date(nowMs + 24 * 3_600_000).toISOString(),
    };
  }).filter((o, i, all) => all.findIndex((x) => distanceM(x.location, o.location) < 5) === i);
}

/** The demo obstacles within `corridorM` of `route`, as the map's query would return them. */
export function demoAlong(demo: readonly MappedObstacle[], route: readonly LatLng[], corridorM: number): RouteObstacle[] {
  return demo
    .map((obstacle) => ({ obstacle, ...locateOnRoute(route, obstacle.location) }))
    .filter((o) => o.distanceM <= corridorM)
    .map(({ obstacle, alongM }) => ({ obstacle, alongM }));
}

/**
 * `deps` with demo obstacles added: placed from the first answer of `fetchRoutes`, then
 * returned by `obstaclesAlongRoute` alongside the real ones.
 */
export function withDemoObstacles(deps: RoutingDeps, nowMs: number): RoutingDeps {
  let demo: MappedObstacle[] | null = null;
  return {
    ...deps,
    fetchRoutes: async (from, to, options) => {
      const routes = await deps.fetchRoutes(from, to, options);
      if (demo === null) demo = placeDemoObstacles(distinctRoutes(routes), nowMs);
      return routes;
    },
    obstaclesAlongRoute: async (route, corridorM) => {
      const real = await deps.obstaclesAlongRoute(route, corridorM);
      return [...real, ...demoAlong(demo ?? [], route, corridorM)].sort((a, b) => a.alongM - b.alongM);
    },
  };
}
