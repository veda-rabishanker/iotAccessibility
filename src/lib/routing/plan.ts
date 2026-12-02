// Pure route-planning logic: decode, score, compare and label routes, match crossings, and
// build the "avoid" areas around obstacles. No network or React Native imports, so it runs
// under Node's test runner.

import { distanceM, locateOnRoute } from '../obstacle-map/rules';
import type { LatLng, MappedObstacle, ObstacleKind, RouteObstacle } from '../obstacle-map/types';
import type { CrossingKind, CrossingNode, PlannedRoute, RawRoute, RouteCrossing, RouteEdge } from './types';

/** Obstacles within this many metres of a route count as on it (matches Route ready). */
export const ROUTE_CORRIDOR_M = 20;
/** A crossing node within this many metres of a crossing tells its kind. */
export const CROSSING_MATCH_M = 12;
/** Half the side of the square the router is asked to avoid around an obstacle. */
export const AVOID_HALF_SIZE_M = 12;
/** Two routes closer than this everywhere count as the same route. */
export const SAME_ROUTE_M = 15;

/**
 * How many extra metres an obstacle is worth avoiding. A walker would rather walk this much
 * further than pass it. Confirmed obstacles count fully; unconfirmed ones half.
 */
export const OBSTACLE_PENALTY_M: Record<ObstacleKind, number> = {
  construction: 300, // sidewalk closed: may force walking in the road
  overhead: 250, // head height: the cane misses it
  'blocked-sidewalk': 200,
  surface: 150, // broken curb, hole, step
  barrier: 120,
  pole: 60, // the cane finds it; mostly an annoyance
  other: 100,
};

/** Decode a Google/Valhalla encoded polyline (precision 6 for Valhalla). */
export function decodePolyline(encoded: string, precision = 6): LatLng[] {
  const factor = 10 ** precision;
  const points: LatLng[] = [];
  let index = 0;
  let lat = 0;
  let lng = 0;
  while (index < encoded.length) {
    for (const which of [0, 1]) {
      let shift = 0;
      let result = 0;
      let byte: number;
      do {
        byte = encoded.charCodeAt(index++) - 63;
        result |= (byte & 0x1f) << shift;
        shift += 5;
      } while (byte >= 0x20);
      const delta = result & 1 ? ~(result >> 1) : result >> 1;
      if (which === 0) lat += delta;
      else lng += delta;
    }
    points.push({ lat: lat / factor, lng: lng / factor });
  }
  return points;
}

export function obstaclePenaltyM(o: MappedObstacle): number {
  const base = OBSTACLE_PENALTY_M[o.kind];
  return o.status === 'confirmed' ? base : base / 2;
}

export function scoreRoute(distance: number, obstacles: readonly RouteObstacle[]): number {
  return distance + obstacles.reduce((sum, r) => sum + obstaclePenaltyM(r.obstacle), 0);
}

/** Largest distance from any point of `a` to the line of `b`, sampled every ~10 m. */
function maxDeviationM(a: readonly LatLng[], b: readonly LatLng[]): number {
  let worst = 0;
  for (let i = 0; i < a.length; i++) {
    worst = Math.max(worst, locateOnRoute(b, a[i]).distanceM);
    if (i + 1 < a.length) {
      const mid = { lat: (a[i].lat + a[i + 1].lat) / 2, lng: (a[i].lng + a[i + 1].lng) / 2 };
      worst = Math.max(worst, locateOnRoute(b, mid).distanceM);
    }
  }
  return worst;
}

/** Same route if each stays within SAME_ROUTE_M of the other everywhere. */
export function sameRoute(a: readonly LatLng[], b: readonly LatLng[]): boolean {
  return maxDeviationM(a, b) <= SAME_ROUTE_M && maxDeviationM(b, a) <= SAME_ROUTE_M;
}

/** Drop routes that duplicate an earlier one (the router often returns near-copies). */
export function distinctRoutes<T extends RawRoute>(routes: readonly T[]): T[] {
  const kept: T[] = [];
  for (const r of routes) if (!kept.some((k) => sameRoute(k.points, r.points))) kept.push(r);
  return kept;
}

/** A closed square ring (lat/lng) around each obstacle, for the router's avoid list. */
export function avoidAreas(obstacles: readonly MappedObstacle[], halfM = AVOID_HALF_SIZE_M): LatLng[][] {
  return obstacles.map(({ location: c }) => {
    const dLat = halfM / 111_320;
    const dLng = halfM / (111_320 * Math.cos((c.lat * Math.PI) / 180));
    return [
      { lat: c.lat - dLat, lng: c.lng - dLng },
      { lat: c.lat - dLat, lng: c.lng + dLng },
      { lat: c.lat + dLat, lng: c.lng + dLng },
      { lat: c.lat + dLat, lng: c.lng - dLng },
      { lat: c.lat - dLat, lng: c.lng - dLng },
    ];
  });
}

/** Uses the router gives crosswalks (OpenStreetMap footway=crossing). */
export const CROSSING_USES = new Set(['pedestrian_crossing']);

function bearingDeg(a: LatLng, b: LatLng): number {
  const dNorth = b.lat - a.lat;
  const dEast = (b.lng - a.lng) * Math.cos((a.lat * Math.PI) / 180);
  return ((Math.atan2(dEast, dNorth) * 180) / Math.PI + 360) % 360;
}

/**
 * Street crossings on a route from the router's edges. One crossing is often several short
 * crosswalk edges in a row (kerb, island, kerb), so touching crosswalk edges are joined.
 */
export function crossingsFromEdges(points: readonly LatLng[], edges: readonly RouteEdge[]): RouteCrossing[] {
  const along: number[] = [0];
  for (let i = 1; i < points.length; i++) along.push(along[i - 1] + distanceM(points[i - 1], points[i]));
  const spans: { begin: number; end: number }[] = [];
  for (const e of [...edges].sort((a, b) => a.begin - b.begin)) {
    if (!CROSSING_USES.has(e.use)) continue;
    const last = spans[spans.length - 1];
    if (last && e.begin <= last.end) last.end = Math.max(last.end, e.end);
    else spans.push({ begin: e.begin, end: e.end });
  }
  return spans
    .filter((s) => s.begin >= 0 && s.end < points.length && s.end > s.begin)
    .map((s) => ({
      start: points[s.begin],
      end: points[s.end],
      alongM: along[s.begin],
      lengthM: along[s.end] - along[s.begin],
      bearingDeg: bearingDeg(points[s.begin], points[s.end]),
      kind: 'unknown' as CrossingKind,
    }));
}

/** Fill in how each crossing is controlled from nearby OpenStreetMap crossing nodes,
 * keeping the most informative kind within `withinM` of either kerb or the middle. */
export function withCrossingKinds(crossings: readonly RouteCrossing[], nodes: readonly CrossingNode[], withinM = CROSSING_MATCH_M): RouteCrossing[] {
  const rank = { 'traffic-signals': 3, marked: 2, unmarked: 1, unknown: 0 } as const;
  return crossings.map((c) => {
    const mid = { lat: (c.start.lat + c.end.lat) / 2, lng: (c.start.lng + c.end.lng) / 2 };
    let kind = c.kind;
    for (const n of nodes) {
      const near = Math.min(distanceM(n.location, c.start), distanceM(n.location, c.end), distanceM(n.location, mid));
      if (near <= withinM && rank[n.kind] > rank[kind]) kind = n.kind;
    }
    return { ...c, kind };
  });
}

/** OpenStreetMap crossing tags -> how the crossing is controlled. */
export function crossingKind(tags: Record<string, string>): CrossingNode['kind'] {
  const c = tags.crossing ?? '';
  if (c === 'traffic_signals' || tags['crossing:signals'] === 'yes') return 'traffic-signals';
  if (c === 'marked' || c === 'zebra' || ['zebra', 'yes', 'lines', 'ladder', 'surface'].includes(tags['crossing:markings'] ?? '')) return 'marked';
  if (c === 'unmarked' || tags['crossing:markings'] === 'no') return 'unmarked';
  if (c === 'uncontrolled') return 'marked'; // OSM's older tag for a marked crossing with no lights
  return 'unknown';
}

/** The box around some points, padded by `padM` metres. */
export function boundsAround(points: readonly LatLng[], padM = 30): { south: number; west: number; north: number; east: number } {
  const lats = points.map((p) => p.lat);
  const lngs = points.map((p) => p.lng);
  const dLat = padM / 111_320;
  const dLng = padM / (111_320 * Math.cos((lats[0] * Math.PI) / 180));
  return {
    south: Math.min(...lats) - dLat,
    north: Math.max(...lats) + dLat,
    west: Math.min(...lngs) - dLng,
    east: Math.max(...lngs) + dLng,
  };
}

/** Sort best first and say why each is offered. Mutates and returns `routes`. */
export function rankAndLabel(routes: PlannedRoute[]): PlannedRoute[] {
  routes.sort((a, b) => a.scoreM - b.scoreM);
  if (routes.length === 0) return routes;
  const shortest = routes.reduce((s, r) => (r.distanceM < s.distanceM ? r : s));
  const fewest = Math.min(...routes.map((r) => r.obstacles.length));
  for (const r of routes) {
    r.labels = [];
    if (r === routes[0]) r.labels.push('Recommended');
    if (r.obstacles.length === 0) r.labels.push('No reported obstacles');
    else if (r.obstacles.length === fewest && routes.length > 1) r.labels.push('Fewest obstacles');
    if (r === shortest && routes.length > 1) r.labels.push('Shortest');
    if (r.avoidsObstacles) r.labels.push('Goes around reported obstacles');
  }
  return routes;
}

/** Metres -> a few extra metres in words, for comparing routes ("120 m longer"). */
export function extraDistance(route: PlannedRoute, shortest: PlannedRoute): number {
  return Math.max(0, Math.round(route.distanceM - shortest.distanceM));
}

export { distanceM };

/** GPS error on a phone is often 5-15 m; arm a crossing within this of its kerb. */
export const ARM_RADIUS_M = 30;

/** The route crossing whose kerb is nearest `here`, and how far it is, or null if none. */
export function nearestCrossing(here: LatLng, crossings: readonly RouteCrossing[]): { crossing: RouteCrossing; distanceM: number } | null {
  let best: { crossing: RouteCrossing; distanceM: number } | null = null;
  for (const c of crossings) {
    const d = Math.min(distanceM(here, c.start), distanceM(here, c.end));
    if (!best || d < best.distanceM) best = { crossing: c, distanceM: d };
  }
  return best;
}

/** ", with traffic lights" (or "" when the kind is unknown), to follow a crossing cue. */
export function crossingKindWords(c: Pick<RouteCrossing, 'kind'>): string {
  return { 'traffic-signals': ', with traffic lights', marked: ', marked crosswalk', unmarked: ', no markings', unknown: '' }[c.kind];
}

/** "Crossing ahead, with traffic lights." */
export function crossingAheadSpoken(c: RouteCrossing): string {
  return `Crossing ahead${crossingKindWords(c)}.`;
}
