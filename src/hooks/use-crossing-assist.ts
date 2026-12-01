import * as Haptics from 'expo-haptics';
import * as Location from 'expo-location';
import { Accelerometer, Gyroscope } from 'expo-sensors';
import * as Speech from 'expo-speech';
import { useEffect, useRef, useState } from 'react';

import { deliver } from '@/hooks/use-veer';
import { ARM_RADIUS_M, crossingAheadSpoken, nearestCrossing } from '@/lib/routing/plan';
import type { RouteCrossing } from '@/lib/routing/types';
import { CrossingAssist, HeadingTracker, type CrossingState, type VeerCue } from '@/lib/veer';

const SENSOR_INTERVAL_MS = 20;

export type CrossingAssistStatus = {
  /** 'off' while disabled or before the sensors start. */
  state: CrossingState | 'off';
  lastCue: VeerCue | null;
  /** True when following a route's crossings (GPS working); false when any stop arms it. */
  routeAware: boolean;
  /** Metres to the nearest crossing on the route, when route-aware. */
  nearestCrossingM: number | null;
  error: string | null;
};

/**
 * Veer detection that starts and stops itself during a walking session: stopping at a
 * curb arms it, walking off starts a crossing ("Crossing."), drifting off the curb
 * direction cues "Veering left/right.", and turning the corner, stopping again or 30 s
 * ends it. Phone in a trouser pocket; no button. Sensors run only while `enabled`.
 *
 * With the route's `crossings`, it watches GPS: it says "Crossing ahead" within ~30 m of
 * each one and only arms there, so a stop at a shop door does not start a crossing. If
 * location is off or unavailable, any stop arms it.
 */
export function useCrossingAssist(enabled: boolean, crossings: RouteCrossing[] | null = null): CrossingAssistStatus {
  const [status, setStatus] = useState<CrossingAssistStatus>({
    state: 'off',
    lastCue: null,
    routeAware: false,
    nearestCrossingM: null,
    error: null,
  });
  const tracker = useRef(new HeadingTracker());
  const assist = useRef(new CrossingAssist());
  const startT = useRef<number | null>(null);
  const crossingKey = crossings ? crossings.map((c) => Math.round(c.alongM)).join(',') : '';

  useEffect(() => {
    if (!enabled) {
      setStatus((s) => ({ ...s, state: 'off' }));
      return undefined;
    }
    let cancelled = false;
    const subscriptions: { remove: () => void }[] = [];
    tracker.current.reset();
    assist.current = new CrossingAssist();
    startT.current = null;
    const announced = new Set<number>();

    (async () => {
      try {
        const [gyroOk, accelOk] = await Promise.all([Gyroscope.isAvailableAsync(), Accelerometer.isAvailableAsync()]);
        if (!gyroOk || !accelOk) throw new Error('no motion sensors');
        const permission = await Gyroscope.requestPermissionsAsync();
        if (!permission.granted) throw new Error('Motion access is off. Turn it on in Settings for crossing help.');
      } catch (err) {
        if (!cancelled) setStatus((s) => ({ ...s, state: 'off', error: String((err as Error).message ?? err) }));
        return;
      }
      if (cancelled) return;
      Gyroscope.setUpdateInterval(SENSOR_INTERVAL_MS);
      Accelerometer.setUpdateInterval(SENSOR_INTERVAL_MS);
      subscriptions.push(
        Accelerometer.addListener((m) => tracker.current.updateAccel(m.timestamp, m)),
        Gyroscope.addListener((m) => {
          if (startT.current === null) startT.current = m.timestamp;
          const t = m.timestamp - startT.current;
          const heading = tracker.current.updateGyro(m.timestamp, m);
          const before = assist.current.state;
          for (const event of assist.current.update(t, Math.hypot(m.x, m.y, m.z), heading)) {
            if (event.type === 'start') {
              Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
              Speech.speak('Crossing.', { rate: 1.05 });
            } else if (event.type === 'cue') {
              void deliver(event.cue);
              setStatus((s) => ({ ...s, lastCue: event.cue }));
            }
          }
          if (assist.current.state !== before) setStatus((s) => ({ ...s, state: assist.current.state }));
        }),
      );
      setStatus((s) => ({ ...s, state: assist.current.state, lastCue: null, error: null }));

      // Route-aware arming: only near the route's crossings, while GPS works.
      if (!crossings || crossings.length === 0) return;
      assist.current.armed = false; // until GPS shows a crossing nearby
      try {
        const { granted } = await Location.requestForegroundPermissionsAsync();
        if (!granted) {
          assist.current.armed = true; // location refused: fall back to arming on any stop
          return;
        }
        if (cancelled) return;
        const watch = await Location.watchPositionAsync(
          { accuracy: Location.Accuracy.BestForNavigation, distanceInterval: 3, timeInterval: 1000 },
          (fix) => {
            const near = nearestCrossing({ lat: fix.coords.latitude, lng: fix.coords.longitude }, crossings);
            const close = !!near && near.distanceM <= ARM_RADIUS_M;
            assist.current.armed = close;
            if (close && near && !announced.has(near.crossing.alongM) && assist.current.state !== 'crossing') {
              announced.add(near.crossing.alongM);
              Speech.speak(crossingAheadSpoken(near.crossing), { rate: 1.05 });
            }
            setStatus((s) => ({ ...s, routeAware: true, nearestCrossingM: near ? Math.round(near.distanceM) : null }));
          },
        );
        if (cancelled) watch.remove();
        else subscriptions.push(watch);
      } catch {
        assist.current.armed = true; // no location: fall back to arming on any stop
      }
    })();

    return () => {
      cancelled = true;
      subscriptions.forEach((s) => s.remove());
      Speech.stop();
    };
    // crossingKey stands in for `crossings` (same route => same key).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, crossingKey]);

  return status;
}
