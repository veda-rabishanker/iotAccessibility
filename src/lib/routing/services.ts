// The two open services routing uses, both free and keyless for a prototype:
// - Valhalla (FOSSGIS public server) for pedestrian routes, alternatives and avoid areas.
// - Valhalla's trace_attributes for which stretches of a route are crosswalks.
// - Overpass (OpenStreetMap), optionally, for which crossings have traffic lights.
// Both are community-run with fair-use policies; a production app should use its own
// server or a paid plan. They receive the start and end of a walk, nothing else.

import type { LatLng } from '../obstacle-map/types';
import { crossingKind, decodePolyline, distanceM } from './plan';
import type { CrossingNode, RawRoute, RouteEdge, RouteManeuver, RoutingDeps } from './types';

const VALHALLA_URL = 'https://valhalla1.openstreetmap.de/route';
const VALHALLA_ATTRIBUTES_URL = 'https://valhalla1.openstreetmap.de/trace_attributes';
// The main Overpass server is often busy (HTTP 429/502/504); public mirrors take over.
const OVERPASS_URLS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];
const TIMEOUT_MS = 15_000;
/** Traffic-light detail is optional: give each OpenStreetMap server only this long. */
const OVERPASS_TIMEOUT_MS = 5_000;
// Overpass refuses requests that don't name the app (HTTP 406). A generic name, nothing
// about the person or device.
const APP_HEADERS = { 'User-Agent': 'Strider-accessibility-prototype/0.1', Accept: 'application/json' };

type Fetch = typeof fetch;

async function withTimeout<T>(run: (signal: AbortSignal) => Promise<T>, ms = TIMEOUT_MS): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await run(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

type ValhallaManeuver = {
  type: number;
  instruction: string;
  verbal_pre_transition_instruction?: string;
  begin_shape_index: number;
};
type ValhallaTrip = { summary: { length: number; time: number }; legs: { shape: string; maneuvers?: ValhallaManeuver[] }[] };

export function valhallaRequest(from: LatLng, to: LatLng, options: { alternates: number; avoid: LatLng[][] }) {
  return {
    locations: [
      { lat: from.lat, lon: from.lng },
      { lat: to.lat, lon: to.lng },
    ],
    costing: 'pedestrian',
    units: 'kilometers',
    directions_type: 'instructions',
    ...(options.alternates > 0 ? { alternates: options.alternates } : {}),
    ...(options.avoid.length > 0 ? { exclude_polygons: options.avoid.map((ring) => ring.map((p) => [p.lng, p.lat])) } : {}),
  };
}

export function parseValhalla(body: { trip?: ValhallaTrip; alternates?: { trip: ValhallaTrip }[] }): RawRoute[] {
  const trips = [body.trip, ...(body.alternates ?? []).map((a) => a.trip)].filter((t): t is ValhallaTrip => !!t);
  return trips.map((trip) => {
    const points: LatLng[] = [];
    const maneuvers: RouteManeuver[] = [];
    for (const leg of trip.legs) {
      const offset = points.length; // shape indices count from each leg's own first point
      points.push(...decodePolyline(leg.shape, 6));
      for (const m of leg.maneuvers ?? []) {
        maneuvers.push({
          alongM: offset + m.begin_shape_index, // index for now; metres below
          type: m.type,
          instruction: m.instruction,
          speech: m.verbal_pre_transition_instruction || m.instruction,
        });
      }
    }
    const along = cumulativeM(points);
    return {
      points,
      distanceM: Math.round(trip.summary.length * 1000),
      durationS: Math.round(trip.summary.time),
      maneuvers: maneuvers.map((m) => ({ ...m, alongM: Math.round(along[Math.min(m.alongM, along.length - 1)] ?? 0) })),
    };
  });
}

/** Metres along `points` at each point. */
function cumulativeM(points: readonly LatLng[]): number[] {
  const out = [0];
  for (let i = 1; i < points.length; i++) out.push(out[i - 1] + distanceM(points[i - 1], points[i]));
  return out;
}

export async function fetchValhallaRoutes(
  from: LatLng,
  to: LatLng,
  options: { alternates: number; avoid: LatLng[][] },
  fetchImpl: Fetch = fetch,
): Promise<RawRoute[]> {
  return withTimeout(async (signal) => {
    const res = await fetchImpl(VALHALLA_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...APP_HEADERS },
      body: JSON.stringify(valhallaRequest(from, to, options)),
      signal,
    });
    const body = await res.json();
    // 442 "No path could be found" is an answer, not a failure.
    if (!res.ok) {
      if (body?.error_code === 442) return [];
      throw new Error(`Routing failed (${res.status}): ${body?.error ?? 'unknown error'}`);
    }
    return parseValhalla(body);
  });
}

/** Ask the router to describe a route it gave us: which stretches are crosswalks. */
export function valhallaAttributesRequest(points: readonly LatLng[]) {
  return {
    shape: points.map((p) => ({ lat: p.lat, lon: p.lng })),
    costing: 'pedestrian',
    shape_match: 'walk_or_snap', // walks its own route's edges exactly, and map-matches when that fails (it did on campus)
    filters: { attributes: ['edge.use', 'edge.begin_shape_index', 'edge.end_shape_index'], action: 'include' },
  };
}

export function parseValhallaEdges(body: {
  edges?: { use?: string; begin_shape_index?: number; end_shape_index?: number }[];
}): RouteEdge[] {
  return (body.edges ?? [])
    .filter((e) => typeof e.begin_shape_index === 'number' && typeof e.end_shape_index === 'number')
    .map((e) => ({ use: e.use ?? 'unknown', begin: e.begin_shape_index as number, end: e.end_shape_index as number }));
}

export async function fetchValhallaEdges(points: LatLng[], fetchImpl: Fetch = fetch): Promise<RouteEdge[]> {
  return withTimeout(async (signal) => {
    const res = await fetchImpl(VALHALLA_ATTRIBUTES_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...APP_HEADERS },
      body: JSON.stringify(valhallaAttributesRequest(points)),
      signal,
    });
    if (!res.ok) throw new Error(`Crossing lookup failed (${res.status})`);
    return parseValhallaEdges(await res.json());
  });
}

export function overpassQuery(box: { south: number; west: number; north: number; east: number }): string {
  const b = [box.south, box.west, box.north, box.east].map((v) => v.toFixed(6)).join(',');
  return `[out:json][timeout:20];node["highway"="crossing"](${b});out;`;
}

export function parseOverpass(body: { elements?: { id: number; lat: number; lon: number; tags?: Record<string, string> }[] }): CrossingNode[] {
  return (body.elements ?? []).map((e) => ({
    id: e.id,
    location: { lat: e.lat, lng: e.lon },
    kind: crossingKind(e.tags ?? {}),
  }));
}

/** Ask every Overpass server at once and take the first answer; give up after
 * OVERPASS_TIMEOUT_MS overall (the traffic-light detail is optional). */
export async function fetchOverpassCrossings(
  box: { south: number; west: number; north: number; east: number },
  fetchImpl: Fetch = fetch,
): Promise<CrossingNode[]> {
  return withTimeout(async (signal) => {
    const body = `data=${encodeURIComponent(overpassQuery(box))}`;
    const attempts = OVERPASS_URLS.map(async (url) => {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...APP_HEADERS },
        body,
        signal,
      });
      if (!res.ok) throw new Error(`Crossings lookup failed (${res.status})`);
      return parseOverpass(await res.json());
    });
    try {
      return await Promise.any(attempts);
    } catch {
      throw new Error('Traffic-light lookup unavailable (OpenStreetMap servers busy)');
    }
  }, OVERPASS_TIMEOUT_MS);
}

/** The real network services, with obstacles from the given map. */
export function liveRoutingDeps(obstaclesAlongRoute: RoutingDeps['obstaclesAlongRoute']): RoutingDeps {
  return {
    fetchRoutes: (from, to, options) => fetchValhallaRoutes(from, to, options),
    fetchRouteEdges: (points) => fetchValhallaEdges(points),
    fetchCrossingNodes: (box) => fetchOverpassCrossings(box),
    obstaclesAlongRoute,
  };
}
