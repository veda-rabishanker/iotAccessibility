import * as Haptics from 'expo-haptics';
import * as Location from 'expo-location';
import { Accelerometer, Gyroscope } from 'expo-sensors';
import * as Speech from 'expo-speech';
import { useEffect, useRef, useState } from 'react';

import { deliver } from '@/hooks/use-veer';
import { sendWrist } from '@/hooks/use-wrist';
import { CrossingAnnouncer } from '@/lib/routing/crossing-announce';
import { ARM_RADIUS_M, nearestCrossing } from '@/lib/routing/plan';
import type { PlannedRoute } from '@/lib/routing/types';
import { CrossingAssist, HeadingTracker, type CrossingState, type VeerCue } from '@/lib/veer';

const SENSOR_INTERVAL_MS = 20;
/** The next crossing starts within this of the last one's far kerb (a corner, a median):
 * start it without waiting for a stop. */
const CHAIN_GAP_M = 20;

export type CrossingAssistStatus = {
  /** 'off' while disabled or before the sensors start. */
  state: CrossingState | 'off';
  lastCue: VeerCue | null;
  /** Phone clock (ms) when `lastCue` was given. */
  lastCueAtMs: number | null;
  /** Still off to this side after a veer cue (until back near the line), for the screen. */
  veering: 'left' | 'right' | null;
  /** True when following a route's crossings (GPS working); false when any stop arms it. */
  routeAware: boolean;
  /** Metres to the nearest crossing on the route, when route-aware. */
  nearestCrossingM: number | null;
  error: string | null;
};

/**
 * Veer detection that starts and stops itself during a walking session: stopping at a
 * curb arms it, walking off starts a crossing ("Crossing."), drifting about 0.75 m
 * sideways cues "Veering left/right.", and turning the corner, stopping again, walking
 * past the far kerb or 30 s ends it. Phone in a trouser pocket; no button. Sensors run
 * only while `enabled`.
 *
 * With a planned `route`, it watches GPS: it says "Crossing ahead" 25 m before each
 * crossing (along the route, only with a good fix) and "At the crossing" when the walker
 * stops at the kerb, and only arms near one, so a stop at a shop door does not start a
 * crossing. GPS speed and the crossing's length feed the drift estimate. Without a route
 * with crossings, or without location, it never arms: crossing help only at real crosswalks.
 */
export function useCrossingAssist(
  enabled: boolean,
  route: Pick<PlannedRoute, 'points' | 'crossings'> | null = null,
): CrossingAssistStatus {
  const crossings = route?.crossings ?? null;
  const [status, setStatus] = useState<CrossingAssistStatus>({
    state: 'off',
    lastCue: null,
    lastCueAtMs: null,
    veering: null,
    routeAware: false,
    nearestCrossingM: null,
    error: null,
  });
  const tracker = useRef(new HeadingTracker());
  const assist = useRef(new CrossingAssist());
  const startT = useRef<number | null>(null);
  const veeringRef = useRef<'left' | 'right' | null>(null);
  const crossingKey = crossings ? crossings.map((c) => Math.round(c.alongM)).join(',') : '';

  useEffect(() => {
    if (!enabled) {
      veeringRef.current = null;
      setStatus((s) => ({ ...s, state: 'off', veering: null }));
      return undefined;
    }
    let cancelled = false;
    const subscriptions: { remove: () => void }[] = [];
    tracker.current.reset();
    assist.current = new CrossingAssist();
    startT.current = null;
    // Route crossings in walking order; which one a stop is next to, and which is underway.
    const ordered = [...(crossings ?? [])].sort((a, b) => a.alongM - b.alongM);
    let nearIdx = -1;
    let currentIdx = -1;
    const onStart = (chained: boolean) => {
      const idx = chained ? currentIdx + 1 : nearIdx;
      const c = ordered[idx];
      if (!c) return;
      currentIdx = idx;
      assist.current.crossingLengthM = c.lengthM;
      const following = ordered[idx + 1];
      assist.current.chainNext = !!following && following.alongM - (c.alongM + c.lengthM) <= CHAIN_GAP_M;
    };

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
        Accelerometer.addListener((m) => {
          tracker.current.updateAccel(m.timestamp, m);
          // Steps, so a phone turned over in the hand is not taken for walking.
          if (startT.current !== null) assist.current.updateAccel(m.timestamp - startT.current, Math.hypot(m.x, m.y, m.z));
        }),
        Gyroscope.addListener((m) => {
          if (startT.current === null) startT.current = m.timestamp;
          const t = m.timestamp - startT.current;
          const heading = tracker.current.updateGyro(m.timestamp, m);
          const before = assist.current.state;
          for (const event of assist.current.update(t, Math.hypot(m.x, m.y, m.z), heading)) {
            if (event.type === 'start') {
              onStart(event.chained);
              Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
              sendWrist('crossing');
              Speech.speak('Crossing.', { rate: 1.05 });
            } else if (event.type === 'cue') {
              void deliver(event.cue);
              setStatus((s) => ({ ...s, lastCue: event.cue, lastCueAtMs: Date.now() }));
            }
          }
          if (assist.current.state !== before) setStatus((s) => ({ ...s, state: assist.current.state }));
          const veering = assist.current.state === 'crossing' ? assist.current.monitor.veeringSide() : null;
          if (veering !== veeringRef.current) {
            veeringRef.current = veering;
            setStatus((s) => ({ ...s, veering }));
          }
        }),
      );
      setStatus((s) => ({ ...s, state: assist.current.state, lastCue: null, lastCueAtMs: null, error: null }));

      // Arming only at real crosswalks: near one of the route's crossings, by GPS. Without a
      // route with crossings, or without location (indoors), it never starts a crossing, so a
      // stop in a hallway is not taken for a curb.
      assist.current.armed = false;
      if (!crossings || crossings.length === 0) return;
      try {
        const { granted } = await Location.requestForegroundPermissionsAsync();
        if (!granted) return; // location refused: no crosswalks known, so never armed
        if (cancelled) return;
        const announcer = new CrossingAnnouncer(route?.points ?? [], crossings);
        const watch = await Location.watchPositionAsync(
          { accuracy: Location.Accuracy.BestForNavigation, distanceInterval: 0, timeInterval: 1000 },
          (fix) => {
            const here = { lat: fix.coords.latitude, lng: fix.coords.longitude };
            const accuracyM = fix.coords.accuracy ?? Infinity;
            const near = nearestCrossing(here, crossings);
            const close = !!near && near.distanceM <= ARM_RADIUS_M;
            assist.current.armed = close;
            assist.current.speedMps = accuracyM <= 20 ? fix.coords.speed : null;
            const standing = assist.current.state === 'standing';
            if (assist.current.state !== 'crossing') {
              for (const said of announcer.update(here, accuracyM, standing)) Speech.speak(said.speech, { rate: 1.05 });
            }
            // The crossing a stop here would start: the next one along the route if it's
            // close (at a corner the nearest kerb may be the one just crossed), else the nearest.
            const upcoming = announcer.next && Math.abs(announcer.next.aheadM) <= ARM_RADIUS_M ? announcer.next.crossing : null;
            const target = upcoming ?? (close && near ? near.crossing : null);
            nearIdx = target ? ordered.indexOf(target) : -1;
            const ahead = announcer.next ? Math.max(0, Math.round(announcer.next.aheadM)) : null;
            setStatus((s) => ({ ...s, routeAware: true, nearestCrossingM: ahead ?? (near ? Math.round(near.distanceM) : null) }));
          },
        );
        if (cancelled) watch.remove();
        else subscriptions.push(watch);
      } catch {
        // No location: no crosswalks known, so never armed.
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
