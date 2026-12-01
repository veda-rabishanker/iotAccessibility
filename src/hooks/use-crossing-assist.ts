import * as Haptics from 'expo-haptics';
import { Accelerometer, Gyroscope } from 'expo-sensors';
import * as Speech from 'expo-speech';
import { useEffect, useRef, useState } from 'react';

import { deliver } from '@/hooks/use-veer';
import { CrossingAssist, HeadingTracker, type CrossingState, type VeerCue } from '@/lib/veer';

const SENSOR_INTERVAL_MS = 20;

export type CrossingAssistStatus = {
  /** 'off' while disabled or before the sensors start. */
  state: CrossingState | 'off';
  lastCue: VeerCue | null;
  error: string | null;
};

/**
 * Veer detection that starts and stops itself during a walking session: stopping at a
 * curb arms it, walking off starts a crossing ("Crossing."), drifting off the curb
 * direction cues "Veering left/right.", and turning the corner, stopping again or 30 s
 * ends it. Phone in a trouser pocket; no button. Sensors run only while `enabled`.
 */
export function useCrossingAssist(enabled: boolean): CrossingAssistStatus {
  const [status, setStatus] = useState<CrossingAssistStatus>({ state: 'off', lastCue: null, error: null });
  const tracker = useRef(new HeadingTracker());
  const assist = useRef(new CrossingAssist());
  const startT = useRef<number | null>(null);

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
      setStatus({ state: assist.current.state, lastCue: null, error: null });
    })();

    return () => {
      cancelled = true;
      subscriptions.forEach((s) => s.remove());
      Speech.stop();
    };
  }, [enabled]);

  return status;
}
