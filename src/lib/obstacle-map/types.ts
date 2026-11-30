// The one seam between the community obstacle map and the rest of Strider.
// Camera code calls `reportSighting`; screens, routing (step 5) and warnings (step 6)
// call the queries. Nothing outside src/lib/obstacle-map should depend on how it is stored.

/** What kind of obstacle. Kept small on purpose; `label` carries the detail. */
export type ObstacleKind =
  | 'overhead' // low branch, sign, awning at head height
  | 'pole' // pole, bollard, sign post, hydrant
  | 'barrier' // cone, barrier, fence, scaffolding foot
  | 'construction' // works, sidewalk closed
  | 'blocked-sidewalk' // parked scooter, bins, car on the sidewalk
  | 'surface' // broken curb, hole, uneven paving, step
  | 'other';

export const OBSTACLE_KINDS: readonly ObstacleKind[] = [
  'overhead',
  'pole',
  'barrier',
  'construction',
  'blocked-sidewalk',
  'surface',
  'other',
];

export type LatLng = { lat: number; lng: number };

/** One report from one phone: "I saw this here, now". */
export type ObstacleSighting = {
  kind: ObstacleKind;
  label: string; // short and speakable: "Low branch", "Sidewalk closed"
  location: LatLng; // where the obstacle is (the camera side estimates it a few metres ahead)
  accuracyM: number; // GPS horizontal accuracy in metres; reports worse than 30 m are dropped
  side?: 'left' | 'ahead' | 'right'; // relative to the walker, if known
  confidence: number; // 0..1 from the detector after multi-frame confirmation
  seenAt: string; // ISO 8601
  deviceId: string; // random per-install id, NOT a user identity
  source: 'camera' | 'manual';
  /** Optional street or place name, e.g. "Maple Street", filled in by the reporting phone. */
  place?: string;
};

export type ObstacleStatus = 'unconfirmed' | 'confirmed' | 'expired' | 'resolved';

/** The merged, shared view of one obstacle. */
export type MappedObstacle = {
  id: string;
  kind: ObstacleKind;
  label: string;
  /** Street or place name from the first report that had one. */
  place?: string;
  location: LatLng; // accuracy-weighted average of the merged sightings
  firstSeen: string;
  lastSeen: string;
  sightings: number; // total reports merged in
  reporters: number; // distinct deviceIds
  status: ObstacleStatus;
  expiresAt: string;
};

export type Bounds = { south: number; west: number; north: number; east: number };

export type RouteObstacle = { obstacle: MappedObstacle; alongM: number };

export interface ObstacleMap {
  /**
   * Store a sighting; merge it into a nearby obstacle of the same kind or create one.
   * Throws `RejectedSightingError` for reports that fail the quality rules.
   */
  reportSighting(s: ObstacleSighting): Promise<{ obstacleId: string; merged: boolean }>;

  /** Obstacles within `radiusM` of a point, nearest first. Community "Near me". */
  obstaclesNear(center: LatLng, radiusM: number): Promise<MappedObstacle[]>;

  /** Obstacles inside a box. For drawing a map view. */
  obstaclesInBounds(bounds: Bounds): Promise<MappedObstacle[]>;

  /**
   * Obstacles within `corridorM` of a walking route, in the order you meet them, with
   * the distance along the route. Step 5 compares routes with this; step 6 warns from it.
   */
  obstaclesAlongRoute(route: LatLng[], corridorM: number): Promise<RouteObstacle[]>;

  /** A walker passing by answers "Is it still there?". `false` from enough people resolves it. */
  confirm(obstacleId: string, stillThere: boolean, deviceId: string): Promise<void>;
}

export type RejectReason = 'accuracy' | 'confidence' | 'time' | 'invalid';

export class RejectedSightingError extends Error {
  readonly reason: RejectReason;
  constructor(reason: RejectReason, detail?: string) {
    super(`Sighting rejected (${reason})${detail ? `: ${detail}` : ''}`);
    this.name = 'RejectedSightingError';
    this.reason = reason;
  }
}
