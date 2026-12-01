// The real ObstacleMap, backed by Supabase (Postgres + PostGIS).
// All merging, confirming and expiry happen in the database functions from
// supabase/migrations; this file only calls them and reshapes the results.

import { createClient } from '@supabase/supabase-js';

import {
  type Bounds,
  type LatLng,
  type MappedObstacle,
  type ObstacleMap,
  type ObstacleSighting,
  RejectedSightingError,
  type RejectReason,
  type RouteObstacle,
} from './types';

type RpcResult = { data: unknown; error: { message: string; code?: string } | null };

/** The one piece of the Supabase client this needs. Tests can pass anything with this shape. */
export type RpcClient = {
  rpc(fn: string, args?: Record<string, unknown>): PromiseLike<RpcResult>;
};

type RawObstacle = Omit<MappedObstacle, 'place'> & { place: string | null };

function iso(value: string): string {
  return new Date(value).toISOString();
}

function toMapped(raw: RawObstacle): MappedObstacle {
  const { place, ...rest } = raw;
  return {
    ...rest,
    ...(place ? { place } : {}),
    location: { lat: Number(raw.location.lat), lng: Number(raw.location.lng) },
    firstSeen: iso(raw.firstSeen),
    lastSeen: iso(raw.lastSeen),
    expiresAt: iso(raw.expiresAt),
  };
}

const REJECT_REASONS: RejectReason[] = ['accuracy', 'confidence', 'time', 'invalid'];

function toError(fn: string, error: NonNullable<RpcResult['error']>): Error {
  const match = /rejected: (\w+)/.exec(error.message);
  if (match) {
    const reason = REJECT_REASONS.includes(match[1] as RejectReason) ? (match[1] as RejectReason) : 'invalid';
    return new RejectedSightingError(reason, error.message);
  }
  return new Error(`Obstacle map ${fn} failed: ${error.message}`);
}

export class SupabaseObstacleMap implements ObstacleMap {
  private readonly client: RpcClient;

  constructor(client: RpcClient) {
    this.client = client;
  }

  private async call<T>(fn: string, args: Record<string, unknown>): Promise<T> {
    const { data, error } = await this.client.rpc(fn, args);
    if (error) throw toError(fn, error);
    return data as T;
  }

  async reportSighting(s: ObstacleSighting): Promise<{ obstacleId: string; merged: boolean }> {
    return this.call('report_sighting', {
      p_kind: s.kind,
      p_label: s.label,
      p_lat: s.location.lat,
      p_lng: s.location.lng,
      p_accuracy_m: s.accuracyM,
      p_confidence: s.confidence,
      p_seen_at: s.seenAt,
      p_device_id: s.deviceId,
      p_source: s.source,
      p_side: s.side ?? null,
      p_place: s.place ?? null,
    });
  }

  async obstaclesNear(center: LatLng, radiusM: number): Promise<MappedObstacle[]> {
    const rows = await this.call<RawObstacle[]>('obstacles_near', {
      p_lat: center.lat,
      p_lng: center.lng,
      p_radius_m: radiusM,
    });
    return rows.map(toMapped);
  }

  async obstaclesInBounds(bounds: Bounds): Promise<MappedObstacle[]> {
    const rows = await this.call<RawObstacle[]>('obstacles_in_bounds', {
      p_south: bounds.south,
      p_west: bounds.west,
      p_north: bounds.north,
      p_east: bounds.east,
    });
    return rows.map(toMapped);
  }

  async obstaclesAlongRoute(route: LatLng[], corridorM: number): Promise<RouteObstacle[]> {
    if (route.length === 0) return [];
    const rows = await this.call<{ obstacle: RawObstacle; alongM: number }[]>('obstacles_along_route', {
      p_route: route.map(({ lat, lng }) => ({ lat, lng })),
      p_corridor_m: corridorM,
    });
    return rows.map((r) => ({ obstacle: toMapped(r.obstacle), alongM: Number(r.alongM) }));
  }

  async confirm(obstacleId: string, stillThere: boolean, deviceId: string): Promise<void> {
    await this.call('confirm_obstacle', {
      p_obstacle_id: obstacleId,
      p_still_there: stillThere,
      p_device_id: deviceId,
    });
  }
}

/** Builds the real map from the project URL and anon (publishable) key. */
export function createSupabaseObstacleMap(url: string, anonKey: string): ObstacleMap {
  // No sign-in: the app reads and reports anonymously, so nothing needs storing.
  const client = createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  return new SupabaseObstacleMap(client);
}
