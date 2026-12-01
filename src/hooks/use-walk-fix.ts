import * as Location from 'expo-location';
import { useEffect, useState } from 'react';

import type { WalkFix } from '@/lib/sighting-bridge';

export type WalkFixState = { fix: WalkFix | null; error: string | null };

/**
 * The walker's GPS position about once a second while `enabled`, for the map upload bridge
 * and route warnings. `courseDeg` is the direction of travel from GPS (the phone is in a
 * pocket, so its compass would not say where the walker faces).
 */
export function useWalkFix(enabled: boolean): WalkFixState {
  const [state, setState] = useState<WalkFixState>({ fix: null, error: null });

  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    let watch: Location.LocationSubscription | null = null;
    (async () => {
      try {
        const { granted } = await Location.requestForegroundPermissionsAsync();
        if (!granted) {
          if (!cancelled) setState({ fix: null, error: 'Location is off. Turn it on in Settings for map features.' });
          return;
        }
        const subscription = await Location.watchPositionAsync(
          { accuracy: Location.Accuracy.BestForNavigation, timeInterval: 1000, distanceInterval: 0 },
          (loc) => {
            setState({
              fix: {
                lat: loc.coords.latitude,
                lng: loc.coords.longitude,
                accuracyM: loc.coords.accuracy ?? 999,
                courseDeg: loc.coords.heading,
                speedMps: loc.coords.speed,
                t: loc.timestamp,
              },
              error: null,
            });
          },
        );
        if (cancelled) subscription.remove();
        else watch = subscription;
      } catch (err) {
        if (!cancelled) setState({ fix: null, error: String((err as Error).message ?? err) });
      }
    })();
    return () => {
      cancelled = true;
      watch?.remove();
    };
  }, [enabled]);

  return enabled ? state : IDLE;
}

const IDLE: WalkFixState = { fix: null, error: null };
