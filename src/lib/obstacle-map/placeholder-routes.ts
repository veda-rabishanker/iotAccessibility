// Stand-in walking routes until routing (step 5) exists. Near UT Austin.
// The Community "My routes" list and Route ready read obstacles along these.

import type { LatLng } from './types';

export type PlaceholderRoute = { name: string; points: LatLng[] };

/** About 0.6 mi: north for ~560 m, then west for ~430 m. */
export const HOME_TO_CLASS: PlaceholderRoute = {
  name: 'Home to Class',
  points: [
    { lat: 30.283, lng: -97.7395 },
    { lat: 30.288, lng: -97.7395 },
    { lat: 30.288, lng: -97.744 },
  ],
};

/** About 0.4 mi: west for ~380 m, then south for ~280 m. */
export const HOME_TO_BUS_STOP: PlaceholderRoute = {
  name: 'Home to Bus stop',
  points: [
    { lat: 30.283, lng: -97.7395 },
    { lat: 30.283, lng: -97.7435 },
    { lat: 30.2805, lng: -97.7435 },
  ],
};

export const SAVED_ROUTES: PlaceholderRoute[] = [HOME_TO_CLASS, HOME_TO_BUS_STOP];

export function routeNamed(name: string): PlaceholderRoute {
  return SAVED_ROUTES.find((r) => r.name.toLowerCase() === name.toLowerCase()) ?? HOME_TO_CLASS;
}
