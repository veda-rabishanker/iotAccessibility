// The route the walker chose on Route ready, for the session to use (crossings to arm veer
// detection at, obstacles to warn about). Kept in memory for the app run.

import type { PlannedRoute } from './types';

let active: { destination: string; route: PlannedRoute } | null = null;

export function setActiveRoute(destination: string, route: PlannedRoute): void {
  active = { destination, route };
}

/** The chosen route for this destination, or null (e.g. a session opened without one). */
export function getActiveRoute(destination: string): PlannedRoute | null {
  return active && active.destination === destination ? active.route : null;
}
