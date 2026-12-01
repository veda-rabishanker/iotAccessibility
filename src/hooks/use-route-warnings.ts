import * as Haptics from 'expo-haptics';
import * as Speech from 'expo-speech';
import { useEffect, useRef, useState } from 'react';

import { obstacleMap } from '@/lib/obstacle-map';
import { ROUTE_CORRIDOR_M } from '@/lib/routing/plan';
import type { PlannedRoute } from '@/lib/routing/types';
import { RouteWarner, type RouteWarning } from '@/lib/routing/warnings';
import type { WalkFix } from '@/lib/sighting-bridge';

/** Re-read the map this often during a walk, to pick up reports made since planning. */
const REFRESH_MS = 60_000;

export type RouteWarningsStatus = {
  /** Mapped obstacles along the route (null without a route). */
  count: number | null;
  last: RouteWarning | null;
};

/**
 * "Pole ahead, on the left." about 30 m before each mapped obstacle on the chosen route,
 * once each. Starts from the obstacles found when the route was planned and refreshes
 * them every minute. While `quiet` (mid-crossing, when veer cues must be heard) fixes are
 * not checked, so nothing is spoken over them.
 */
export function useRouteWarnings(
  enabled: boolean,
  route: PlannedRoute | null,
  fix: WalkFix | null,
  quiet: boolean,
): RouteWarningsStatus {
  const warner = useRef<RouteWarner | null>(null);
  // Tagged with the route it describes, so a new route starts from its planned list.
  const [status, setStatus] = useState<RouteWarningsStatus & { route: PlannedRoute | null }>({
    route: null,
    count: null,
    last: null,
  });

  useEffect(() => {
    if (!enabled || !route) {
      warner.current = null;
      return undefined;
    }
    const current = new RouteWarner(route.points, route.obstacles);
    warner.current = current;
    let cancelled = false;
    const refresh = async () => {
      try {
        const latest = await obstacleMap.obstaclesAlongRoute(route.points, ROUTE_CORRIDOR_M);
        if (cancelled) return;
        current.setObstacles(latest);
        setStatus((s) => ({ route, count: current.count, last: s.route === route ? s.last : null }));
      } catch {
        // Keep the planned list; warnings must not depend on the network.
      }
    };
    void refresh();
    const timer = setInterval(refresh, REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [enabled, route]);

  useEffect(() => {
    const current = warner.current;
    if (!enabled || !current || !fix || quiet) return;
    const due = current.update({ lat: fix.lat, lng: fix.lng }, fix.accuracyM);
    if (due.length === 0) return;
    Speech.speak(due.map((w) => w.speech).join(' '), { rate: 1.05 });
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    setStatus({ route, count: current.count, last: due[due.length - 1] });
  }, [enabled, route, fix, quiet]);

  if (!enabled || !route) return { count: null, last: null };
  if (status.route !== route) return { count: route.obstacles.length, last: null };
  return { count: status.count, last: status.last };
}
