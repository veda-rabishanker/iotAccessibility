// Walking routes for Strider: alternatives scored by the community obstacle map, with the
// street crossings along each route (where veer detection should arm).

import type { LatLng, RouteObstacle } from '../obstacle-map/types';

/** One turn-by-turn step from the router, placed along the route. */
export type RouteManeuver = {
  /** Metres along the route where it happens. */
  alongM: number;
  /** Valhalla maneuver type (1-3 start, 4-6 arrive; the rest are turns and the like). */
  type: number;
  /** Short text, e.g. "Turn left onto Oak Street." */
  instruction: string;
  /** What to say as the walker reaches it; may add "Then turn right." when the next follows close. */
  speech: string;
};

/** A route as the routing service returns it, before obstacles or crossings. */
export type RawRoute = {
  points: LatLng[];
  distanceM: number;
  durationS: number;
  /** Turn-by-turn steps, when the router gave them (routes planned before 2026-12-01 have none). */
  maneuvers?: RouteManeuver[];
};

/** How a crossing is controlled, from OpenStreetMap's crossing tags. */
export type CrossingKind = 'traffic-signals' | 'marked' | 'unmarked' | 'unknown';

/** A crossing node from OpenStreetMap (highway=crossing); used only to tell how a crossing
 * is controlled (traffic lights, markings). */
export type CrossingNode = { id: number; location: LatLng; kind: CrossingKind };

/** One stretch of a route as the router mapped it: what kind of path, and which route
 * points it spans (indices into the route's points). */
export type RouteEdge = { use: string; begin: number; end: number };

/** A street crossing on a route, in the order the walker meets it. */
export type RouteCrossing = {
  /** The kerb where the walker steps off. */
  start: LatLng;
  /** The far kerb. */
  end: LatLng;
  /** Metres along the route to `start`. */
  alongM: number;
  lengthM: number;
  /** Compass direction across the street, degrees (0 = north, 90 = east). */
  bearingDeg: number;
  kind: CrossingKind;
};

export type PlannedRoute = {
  id: string;
  points: LatLng[];
  distanceM: number;
  durationS: number;
  obstacles: RouteObstacle[];
  crossings: RouteCrossing[];
  /** Turn-by-turn steps for spoken directions (absent on routes planned before 2026-12-01). */
  maneuvers?: RouteManeuver[];
  /** Length plus obstacle penalties, in metres: lower is better. */
  scoreM: number;
  /** Short, speakable reasons this route is offered, e.g. "Fewest obstacles". */
  labels: string[];
  /** True when this route was found by asking the router to avoid known obstacles. */
  avoidsObstacles: boolean;
};

export type RoutePlan = {
  from: LatLng;
  to: LatLng;
  /** Best first. Empty when no walking route was found. */
  routes: PlannedRoute[];
  /** Set when crossings could not be loaded; routes are still usable. */
  crossingsError?: string;
};

/** Network calls the planner needs; injectable so the planning logic can be tested offline. */
export type RoutingDeps = {
  fetchRoutes: (from: LatLng, to: LatLng, options: { alternates: number; avoid: LatLng[][] }) => Promise<RawRoute[]>;
  /** The router's description of a route's stretches (which are crosswalks). */
  fetchRouteEdges: (points: LatLng[]) => Promise<RouteEdge[]>;
  /** Optional: crossing nodes in a box, to tell which crossings have traffic lights. */
  fetchCrossingNodes?: (box: { south: number; west: number; north: number; east: number }) => Promise<CrossingNode[]>;
  obstaclesAlongRoute: (route: LatLng[], corridorM: number) => Promise<RouteObstacle[]>;
};
