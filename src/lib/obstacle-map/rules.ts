// Pure rules for the community obstacle map: merging, confirming, expiring, resolving,
// rejecting, and the geometry behind the queries. No network or React Native imports,
// so the fake map uses this directly and it runs under `node --test`.
//
// Only `import type` here: Node strips it, so this file needs no other module at runtime.
// The Supabase backend mirrors the same numbers in supabase/migrations; if you change a
// constant below, change it there too (search for "keep in sync with rules.ts").

import type {
  Bounds,
  LatLng,
  MappedObstacle,
  ObstacleKind,
  ObstacleSighting,
  ObstacleStatus,
  RejectReason,
  RouteObstacle,
} from './types';

// ---------------------------------------------------------------------------
// Tunable numbers. Starting points from the spec; keep them all here.
// ---------------------------------------------------------------------------

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** A new sighting joins an obstacle of the same kind within this many metres. */
export const MERGE_RADIUS_M: Record<ObstacleKind, number> = {
  construction: 25,
  'blocked-sidewalk': 25,
  overhead: 10,
  pole: 10,
  barrier: 10,
  surface: 10,
  other: 10,
};

/** How long an obstacle stays up after its last sighting or "still there". */
export const LIFETIME_MS: Record<ObstacleKind, number> = {
  'blocked-sidewalk': 1 * DAY_MS,
  barrier: 14 * DAY_MS,
  construction: 14 * DAY_MS,
  overhead: 60 * DAY_MS,
  pole: 60 * DAY_MS,
  surface: 60 * DAY_MS,
  other: 60 * DAY_MS,
};

/** Cap on the lifetime of an obstacle only one device has reported. */
export const UNCONFIRMED_MAX_LIFETIME_MS = 3 * DAY_MS;

/** Distinct devices needed to confirm an obstacle. */
export const CONFIRM_DEVICES = 2;
/** Distinct devices saying "not there any more" (after the last sighting) to resolve it. */
export const RESOLVE_DEVICES = 2;

export const MAX_ACCURACY_M = 30;
export const MIN_CONFIDENCE = 0.5;
export const MAX_FUTURE_MS = 10 * MINUTE_MS;
export const MAX_PAST_MS = 24 * HOUR_MS;

const EARTH_RADIUS_M = 6371008.8;
const DEG = Math.PI / 180;

// ---------------------------------------------------------------------------
// Stored state. Both the fake and (conceptually) the database keep this per obstacle.
// ---------------------------------------------------------------------------

export type ObstacleRecord = {
  id: string;
  kind: ObstacleKind;
  label: string;
  place?: string;
  firstSeenMs: number;
  lastSeenMs: number;
  sightings: number;
  /** Running sums for the accuracy-weighted average location. */
  weightSum: number;
  latWeighted: number;
  lngWeighted: number;
  /** Distinct devices that reported it or said it is still there. */
  reporterIds: string[];
  /** Latest "not there any more" from each device. */
  denials: { deviceId: string; atMs: number }[];
};

// ---------------------------------------------------------------------------
// Rejecting reports
// ---------------------------------------------------------------------------

/** Returns why a sighting must be dropped, or null if it is acceptable. */
export function validateSighting(s: ObstacleSighting, nowMs: number): RejectReason | null {
  const { lat, lng } = s.location ?? ({} as LatLng);
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    Math.abs(lat) > 90 ||
    Math.abs(lng) > 180 ||
    !s.deviceId ||
    !s.label?.trim() ||
    !(s.kind in MERGE_RADIUS_M)
  ) {
    return 'invalid';
  }
  if (!Number.isFinite(s.accuracyM) || s.accuracyM < 0 || s.accuracyM > MAX_ACCURACY_M) return 'accuracy';
  if (!Number.isFinite(s.confidence) || s.confidence < MIN_CONFIDENCE || s.confidence > 1) return 'confidence';
  const seenMs = Date.parse(s.seenAt);
  if (!Number.isFinite(seenMs)) return 'time';
  if (seenMs > nowMs + MAX_FUTURE_MS || seenMs < nowMs - MAX_PAST_MS) return 'time';
  return null;
}

// ---------------------------------------------------------------------------
// Status and expiry
// ---------------------------------------------------------------------------

export function isConfirmed(r: ObstacleRecord): boolean {
  return r.reporterIds.length >= CONFIRM_DEVICES;
}

export function expiresAtMs(r: ObstacleRecord): number {
  const lifetime = isConfirmed(r)
    ? LIFETIME_MS[r.kind]
    : Math.min(LIFETIME_MS[r.kind], UNCONFIRMED_MAX_LIFETIME_MS);
  return r.lastSeenMs + lifetime;
}

export function isResolved(r: ObstacleRecord): boolean {
  const recent = new Set(r.denials.filter((d) => d.atMs > r.lastSeenMs).map((d) => d.deviceId));
  return recent.size >= RESOLVE_DEVICES;
}

export function statusAt(r: ObstacleRecord, nowMs: number): ObstacleStatus {
  if (isResolved(r)) return 'resolved';
  if (nowMs >= expiresAtMs(r)) return 'expired';
  return isConfirmed(r) ? 'confirmed' : 'unconfirmed';
}

/** Queries hide only expired and resolved obstacles; unconfirmed ones are returned, marked. */
export function isVisible(status: ObstacleStatus): boolean {
  return status === 'unconfirmed' || status === 'confirmed';
}

export function recordLocation(r: ObstacleRecord): LatLng {
  return { lat: r.latWeighted / r.weightSum, lng: r.lngWeighted / r.weightSum };
}

export function toMapped(r: ObstacleRecord, nowMs: number): MappedObstacle {
  return {
    id: r.id,
    kind: r.kind,
    label: r.label,
    ...(r.place ? { place: r.place } : {}),
    location: recordLocation(r),
    firstSeen: new Date(r.firstSeenMs).toISOString(),
    lastSeen: new Date(r.lastSeenMs).toISOString(),
    sightings: r.sightings,
    reporters: r.reporterIds.length,
    status: statusAt(r, nowMs),
    expiresAt: new Date(expiresAtMs(r)).toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Merging
// ---------------------------------------------------------------------------

/** Accurate fixes count more: weight is 1 / accuracy². */
export function sightingWeight(accuracyM: number): number {
  const a = Math.max(accuracyM, 1);
  return 1 / (a * a);
}

/**
 * The obstacle a sighting should join, if any: same kind, within the merge radius of the
 * obstacle's current (averaged) location, not expired. Nearest wins.
 * A resolved obstacle can be joined: a fresh sighting reopens it rather than starting over.
 */
export function findMergeTarget(
  records: readonly ObstacleRecord[],
  s: ObstacleSighting,
  nowMs: number,
): ObstacleRecord | undefined {
  const radius = MERGE_RADIUS_M[s.kind];
  let best: ObstacleRecord | undefined;
  let bestDistance = Infinity;
  for (const r of records) {
    if (r.kind !== s.kind) continue;
    if (nowMs >= expiresAtMs(r)) continue; // expired, whether or not it was also resolved
    const d = distanceM(recordLocation(r), s.location);
    if (d <= radius && d < bestDistance) {
      best = r;
      bestDistance = d;
    }
  }
  return best;
}

function addReporter(ids: readonly string[], deviceId: string): string[] {
  return ids.includes(deviceId) ? [...ids] : [...ids, deviceId];
}

/** Apply an already validated sighting. Returns the new record list. */
export function applySighting(
  records: readonly ObstacleRecord[],
  s: ObstacleSighting,
  nowMs: number,
  newId: () => string,
): { records: ObstacleRecord[]; obstacleId: string; merged: boolean } {
  // Cap at the server's clock: a phone running fast would otherwise push "last seen" into
  // the future, so "it's gone" reports could not resolve it and it would expire late.
  // (Keep in sync with report_sighting in supabase/migrations.)
  const seenMs = Math.min(Date.parse(s.seenAt), nowMs);
  const w = sightingWeight(s.accuracyM);
  const target = findMergeTarget(records, s, nowMs);

  if (!target) {
    const created: ObstacleRecord = {
      id: newId(),
      kind: s.kind,
      label: s.label.trim(),
      ...(s.place?.trim() ? { place: s.place.trim() } : {}),
      firstSeenMs: seenMs,
      lastSeenMs: seenMs,
      sightings: 1,
      weightSum: w,
      latWeighted: s.location.lat * w,
      lngWeighted: s.location.lng * w,
      reporterIds: [s.deviceId],
      denials: [],
    };
    return { records: [...records, created], obstacleId: created.id, merged: false };
  }

  const updated: ObstacleRecord = {
    ...target,
    place: target.place ?? (s.place?.trim() || undefined),
    firstSeenMs: Math.min(target.firstSeenMs, seenMs),
    lastSeenMs: Math.max(target.lastSeenMs, seenMs),
    sightings: target.sightings + 1,
    weightSum: target.weightSum + w,
    latWeighted: target.latWeighted + s.location.lat * w,
    lngWeighted: target.lngWeighted + s.location.lng * w,
    reporterIds: addReporter(target.reporterIds, s.deviceId),
    denials: [...target.denials],
  };
  if (updated.place === undefined) delete updated.place;
  return {
    records: records.map((r) => (r.id === target.id ? updated : r)),
    obstacleId: target.id,
    merged: true,
  };
}

/**
 * "Is it still there?" `true` counts as a reporter and pushes expiry forward;
 * `false` counts towards resolving. Expired obstacles are left alone.
 */
export function applyConfirm(
  records: readonly ObstacleRecord[],
  obstacleId: string,
  stillThere: boolean,
  deviceId: string,
  nowMs: number,
): { records: ObstacleRecord[]; found: boolean } {
  const target = records.find((r) => r.id === obstacleId);
  if (!target) return { records: [...records], found: false };
  if (nowMs >= expiresAtMs(target)) return { records: [...records], found: true };

  const others = target.denials.filter((d) => d.deviceId !== deviceId);
  const updated: ObstacleRecord = stillThere
    ? {
        ...target,
        lastSeenMs: Math.max(target.lastSeenMs, nowMs),
        reporterIds: addReporter(target.reporterIds, deviceId),
        denials: others,
      }
    : { ...target, reporterIds: [...target.reporterIds], denials: [...others, { deviceId, atMs: nowMs }] };

  return { records: records.map((r) => (r.id === obstacleId ? updated : r)), found: true };
}

// ---------------------------------------------------------------------------
// Geometry
// ---------------------------------------------------------------------------

/** Great-circle distance in metres. */
export function distanceM(a: LatLng, b: LatLng): number {
  const dLat = (b.lat - a.lat) * DEG;
  const dLng = (b.lng - a.lng) * DEG;
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * DEG) * Math.cos(b.lat * DEG) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function inBounds(p: LatLng, b: Bounds): boolean {
  if (p.lat < b.south || p.lat > b.north) return false;
  // A box that crosses the antimeridian has west > east.
  return b.west <= b.east ? p.lng >= b.west && p.lng <= b.east : p.lng >= b.west || p.lng <= b.east;
}

/**
 * Where a point sits relative to a walking route: its distance from the route and how far
 * along the route (from the start) its nearest point is. Uses a flat projection around the
 * route's start, which is accurate to well under a metre over walking distances.
 */
export function locateOnRoute(route: readonly LatLng[], p: LatLng): { distanceM: number; alongM: number } {
  if (route.length === 0) return { distanceM: Infinity, alongM: 0 };
  if (route.length === 1) return { distanceM: distanceM(route[0], p), alongM: 0 };

  const origin = route[0];
  const mPerDegLat = EARTH_RADIUS_M * DEG;
  const mPerDegLng = mPerDegLat * Math.cos(origin.lat * DEG);
  const xy = (q: LatLng) => ({ x: (q.lng - origin.lng) * mPerDegLng, y: (q.lat - origin.lat) * mPerDegLat });

  const pt = xy(p);
  let best = { distanceM: Infinity, alongM: 0 };
  let walked = 0;
  for (let i = 0; i < route.length - 1; i++) {
    const a = xy(route[i]);
    const b = xy(route[i + 1]);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const len = Math.sqrt(len2);
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / len2));
    const d = Math.hypot(pt.x - (a.x + t * dx), pt.y - (a.y + t * dy));
    if (d < best.distanceM) best = { distanceM: d, alongM: walked + t * len };
    walked += len;
  }
  return best;
}

/** Total length of a route in metres. */
export function routeLengthM(route: readonly LatLng[]): number {
  let total = 0;
  for (let i = 0; i < route.length - 1; i++) total += distanceM(route[i], route[i + 1]);
  return total;
}

/** The point `alongM` metres from the start of a route (clamped to its ends). */
export function pointAlongRoute(route: readonly LatLng[], alongM: number): LatLng {
  if (route.length === 0) throw new Error('Empty route');
  let left = Math.max(0, alongM);
  for (let i = 0; i < route.length - 1; i++) {
    const seg = distanceM(route[i], route[i + 1]);
    if (left <= seg && seg > 0) {
      const t = left / seg;
      return {
        lat: route[i].lat + t * (route[i + 1].lat - route[i].lat),
        lng: route[i].lng + t * (route[i + 1].lng - route[i].lng),
      };
    }
    left -= seg;
  }
  return route[route.length - 1];
}

// ---------------------------------------------------------------------------
// Queries over records (the fake uses these; Supabase does the same in SQL)
// ---------------------------------------------------------------------------

function visibleMapped(records: readonly ObstacleRecord[], nowMs: number): MappedObstacle[] {
  return records.map((r) => toMapped(r, nowMs)).filter((o) => isVisible(o.status));
}

export function queryNear(
  records: readonly ObstacleRecord[],
  center: LatLng,
  radiusM: number,
  nowMs: number,
): MappedObstacle[] {
  return visibleMapped(records, nowMs)
    .map((o) => ({ o, d: distanceM(center, o.location) }))
    .filter(({ d }) => d <= radiusM)
    .sort((a, b) => a.d - b.d)
    .map(({ o }) => o);
}

export function queryInBounds(records: readonly ObstacleRecord[], bounds: Bounds, nowMs: number): MappedObstacle[] {
  return visibleMapped(records, nowMs).filter((o) => inBounds(o.location, bounds));
}

export function queryAlongRoute(
  records: readonly ObstacleRecord[],
  route: readonly LatLng[],
  corridorM: number,
  nowMs: number,
): RouteObstacle[] {
  if (route.length === 0) return [];
  return visibleMapped(records, nowMs)
    .map((obstacle) => ({ obstacle, ...locateOnRoute(route, obstacle.location) }))
    .filter(({ distanceM: d }) => d <= corridorM)
    .sort((a, b) => a.alongM - b.alongM)
    .map(({ obstacle, alongM }) => ({ obstacle, alongM }));
}
