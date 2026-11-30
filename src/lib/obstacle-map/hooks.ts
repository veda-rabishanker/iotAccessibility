// React hooks the screens use to read the obstacle map.

import * as Location from 'expo-location';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';

import { obstacleMap } from './index';
import type { LatLng } from './types';

/** How often a focused screen re-reads the map, so reports from other phones show up. */
const REFRESH_MS = 10_000;

export type LoadState<T> =
  | { kind: 'loading' }
  | { kind: 'ready'; data: T }
  | { kind: 'no-location' }
  | { kind: 'error'; message: string };

export type CurrentLocation = { location: LatLng; accuracyM: number };

/** Asks for foreground location permission and returns one fix, or null if not allowed. */
export async function getCurrentLocation(): Promise<CurrentLocation | null> {
  const { granted } = await Location.requestForegroundPermissionsAsync();
  if (!granted) return null;
  const fix = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
  return {
    location: { lat: fix.coords.latitude, lng: fix.coords.longitude },
    accuracyM: fix.coords.accuracy ?? 999,
  };
}

/** Street name for a point, e.g. "Maple Street", if the platform can look it up. */
export async function streetNameAt(p: LatLng): Promise<string | undefined> {
  try {
    const [address] = await Location.reverseGeocodeAsync({ latitude: p.lat, longitude: p.lng });
    return address?.street ?? address?.name ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * Runs `load` when the screen gains focus and every REFRESH_MS while it stays focused.
 * Keeps showing the last good data while refreshing.
 */
export function useFocusedLoad<T>(load: () => Promise<LoadState<T>>, deps: unknown[]): {
  state: LoadState<T>;
  reload: () => void;
} {
  // Results are tagged with the deps they were loaded for, so switching (say) tabs shows
  // "loading" instead of the previous tab's data.
  const key = JSON.stringify(deps);
  const [entry, setEntry] = useState<{ key: string; state: LoadState<T> }>({ key, state: { kind: 'loading' } });
  const loadRef = useRef({ load, key });
  useEffect(() => {
    loadRef.current = { load, key };
  });

  const run = useCallback(async () => {
    const { load: current, key: forKey } = loadRef.current;
    try {
      const next = await current();
      setEntry((prev) => (loadRef.current.key === forKey ? { key: forKey, state: next } : prev));
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setEntry((prev) => {
        if (loadRef.current.key !== forKey) return prev;
        // Keep showing good data through a failed refresh.
        if (prev.key === forKey && prev.state.kind === 'ready') return prev;
        return { key: forKey, state: { kind: 'error', message } };
      });
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      loadRef.current = { load, key };
      run();
      const timer = setInterval(run, REFRESH_MS);
      return () => clearInterval(timer);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [run, key]),
  );

  const state: LoadState<T> = entry.key === key ? entry.state : { kind: 'loading' };
  return { state, reload: run };
}

export { obstacleMap };
