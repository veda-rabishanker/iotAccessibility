// React glue for routing: where the walk starts and ends, and the planned routes.

import * as Location from 'expo-location';
import { useEffect, useState } from 'react';

import { getCurrentLocation } from '../obstacle-map/hooks';
import { obstacleMap } from '../obstacle-map/index';
import { SAVED_ROUTES } from '../obstacle-map/placeholder-routes';
import { distanceM } from '../obstacle-map/rules';
import type { LatLng } from '../obstacle-map/types';
import { demoObstaclesEnabled, withDemoObstacles } from './demo-obstacles';
import { planRoutes } from './planner';
import { liveRoutingDeps } from './services';
import type { RoutePlan } from './types';

export type PlanState =
  | { kind: 'loading'; step: string }
  | { kind: 'ready'; plan: RoutePlan; plannedAtMs: number }
  | { kind: 'no-location' }
  | { kind: 'not-found'; message: string }
  | { kind: 'error'; message: string };

/**
 * Start and end of a walk. A saved route ("Home to Class") keeps its fixed endpoints so it
 * can be tried from anywhere; anything else is looked up with the phone's geocoder and
 * walked to from the current location, picking the match nearest to the walker.
 */
async function endpoints(destination: string, picked: LatLng | null): Promise<{ from: LatLng; to: LatLng } | PlanState> {
  const saved = SAVED_ROUTES.find((r) => r.name.toLowerCase() === destination.toLowerCase());
  if (saved && !picked) return { from: saved.points[0], to: saved.points[saved.points.length - 1] };
  const here = await getCurrentLocation();
  if (!here) return { kind: 'no-location' };
  if (picked) {
    // A place chosen from the search results: its own position, no second lookup.
    if (distanceM(here.location, picked) > 20_000) {
      return { kind: 'not-found', message: `"${destination}" is more than 20 km away. Try a nearer place.` };
    }
    return { from: here.location, to: picked };
  }
  let matches: Location.LocationGeocodedLocation[] = [];
  try {
    matches = await Location.geocodeAsync(destination);
  } catch {
    matches = [];
  }
  if (matches.length === 0) return { kind: 'not-found', message: `Could not find "${destination}".` };
  const from = here.location;
  const to = matches
    .map((m) => ({ lat: m.latitude, lng: m.longitude }))
    .reduce((best, p) => (distanceM(from, p) < distanceM(from, best) ? p : best));
  if (distanceM(from, to) > 20_000) {
    return { kind: 'not-found', message: `"${destination}" is more than 20 km away. Try a nearer place.` };
  }
  return { from, to };
}

/** Plans walking routes to `destination` (at `picked`, when chosen from search results);
 * re-plans when it changes. */
export function useRoutePlan(destination: string, picked: LatLng | null = null): PlanState {
  const pickedLat = picked?.lat ?? null;
  const pickedLng = picked?.lng ?? null;
  const [state, setState] = useState<{ for: string; state: PlanState }>({
    for: destination,
    state: { kind: 'loading', step: 'Finding the destination' },
  });
  useEffect(() => {
    let cancelled = false;
    const set = (s: PlanState) => {
      if (!cancelled) setState({ for: destination, state: s });
    };
    (async () => {
      set({ kind: 'loading', step: 'Finding the destination' });
      const ends = await endpoints(destination, pickedLat !== null && pickedLng !== null ? { lat: pickedLat, lng: pickedLng } : null);
      if (!('from' in ends)) return set(ends);
      set({ kind: 'loading', step: 'Finding walking routes' });
      try {
        const live = liveRoutingDeps((route, corridorM) => obstacleMap.obstaclesAlongRoute(route, corridorM));
        const plan = await planRoutes(
          ends.from,
          ends.to,
          demoObstaclesEnabled() ? withDemoObstacles(live, Date.now()) : live,
        );
        set(
          plan.routes.length
            ? { kind: 'ready', plan, plannedAtMs: Date.now() }
            : { kind: 'not-found', message: 'No walking route found.' },
        );
      } catch (err) {
        set({ kind: 'error', message: String((err as Error)?.message ?? err) });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [destination, pickedLat, pickedLng]);
  return state.for === destination ? state.state : { kind: 'loading', step: 'Finding the destination' };
}
