// In-memory ObstacleMap. Used until the Supabase backend is configured, and in tests.
// It keeps everything on this one phone, so "report on phone A, see it on phone B"
// needs the real backend.

import { HOME_TO_CLASS } from './placeholder-routes';
import {
  applyConfirm,
  applySighting,
  type ObstacleRecord,
  pointAlongRoute,
  queryAlongRoute,
  queryInBounds,
  queryNear,
  validateSighting,
} from './rules';
import {
  type Bounds,
  type LatLng,
  type MappedObstacle,
  type ObstacleMap,
  type ObstacleSighting,
  RejectedSightingError,
  type RouteObstacle,
} from './types';

export type FakeObstacleMapOptions = {
  /** Start with the example alerts near UT Austin. Default true. */
  seed?: boolean;
  /** Clock override for tests. */
  now?: () => number;
};

export class FakeObstacleMap implements ObstacleMap {
  private records: ObstacleRecord[] = [];
  private nextId = 1;
  private readonly now: () => number;

  constructor({ seed = true, now = Date.now }: FakeObstacleMapOptions = {}) {
    this.now = now;
    if (seed) this.seedExamples();
  }

  async reportSighting(s: ObstacleSighting): Promise<{ obstacleId: string; merged: boolean }> {
    const nowMs = this.now();
    const reason = validateSighting(s, nowMs);
    if (reason) throw new RejectedSightingError(reason);
    const result = applySighting(this.records, s, nowMs, () => this.newId());
    this.records = result.records;
    return { obstacleId: result.obstacleId, merged: result.merged };
  }

  async obstaclesNear(center: LatLng, radiusM: number): Promise<MappedObstacle[]> {
    return queryNear(this.records, center, radiusM, this.now());
  }

  async obstaclesInBounds(bounds: Bounds): Promise<MappedObstacle[]> {
    return queryInBounds(this.records, bounds, this.now());
  }

  async obstaclesAlongRoute(route: LatLng[], corridorM: number): Promise<RouteObstacle[]> {
    return queryAlongRoute(this.records, route, corridorM, this.now());
  }

  async confirm(obstacleId: string, stillThere: boolean, deviceId: string): Promise<void> {
    const result = applyConfirm(this.records, obstacleId, stillThere, deviceId, this.now());
    if (!result.found) throw new Error(`No obstacle with id ${obstacleId}`);
    this.records = result.records;
  }

  private newId(): string {
    return `fake-${this.nextId++}`;
  }

  /** The three example alerts the Community screen used to hardcode, placed along Home to Class. */
  private seedExamples() {
    const nowMs = this.now();
    const MIN = 60_000;
    const examples: {
      kind: ObstacleSighting['kind'];
      label: string;
      place: string;
      alongM: number;
      agoMs: number;
      devices: string[];
    }[] = [
      { kind: 'overhead', label: 'Low branch', place: 'Maple Street', alongM: 160, agoMs: 12 * MIN, devices: ['seed-a', 'seed-b'] },
      { kind: 'surface', label: 'Broken curb', place: 'Guadalupe Street', alongM: 480, agoMs: 60 * MIN, devices: ['seed-a', 'seed-c', 'seed-d'] },
      { kind: 'construction', label: 'Sidewalk closed', place: 'Rio Grande Street', alongM: 800, agoMs: 180 * MIN, devices: ['seed-b'] },
    ];
    for (const ex of examples) {
      const location = pointAlongRoute(HOME_TO_CLASS.points, ex.alongM);
      ex.devices.forEach((deviceId, i) => {
        const seenMs = nowMs - ex.agoMs - (ex.devices.length - 1 - i) * 5 * MIN;
        const s: ObstacleSighting = {
          kind: ex.kind,
          label: ex.label,
          place: ex.place,
          location,
          accuracyM: 6,
          confidence: 0.9,
          seenAt: new Date(seenMs).toISOString(),
          deviceId,
          source: 'camera',
        };
        this.records = applySighting(this.records, s, nowMs, () => this.newId()).records;
      });
    }
  }
}

export function createFakeObstacleMap(options?: FakeObstacleMapOptions): ObstacleMap {
  return new FakeObstacleMap(options);
}
