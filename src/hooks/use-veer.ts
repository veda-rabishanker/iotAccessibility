import * as Haptics from 'expo-haptics';
import { Accelerometer, Gyroscope } from 'expo-sensors';
import * as Speech from 'expo-speech';
import { useCallback, useEffect, useRef, useState } from 'react';

import { HeadingTracker, VeerMonitor, type VeerCue } from '@/lib/veer';

/** Sensor rate. 50 Hz is plenty for walking turns and easy on the battery. */
const SENSOR_INTERVAL_MS = 20;
/** Time to put the phone in a pocket and face the crossing before the heading locks. */
const SETTLE_S = 3;
/** How often the screen's numbers refresh and the log records a row. */
const UI_INTERVAL_S = 0.2;

export type VeerPhase = 'idle' | 'settling' | 'locking' | 'holding' | 'veering';

export type VeerLogRow = { t: number; heading: number; offset: number | null; cue?: string };

export type VeerState = {
  available: boolean | null;
  phase: VeerPhase;
  /** Degrees turned since Start, positive = right. Includes stride twist. */
  heading: number;
  /** Smoothed degrees off the locked direction, positive = right; null before the lock. */
  offset: number | null;
  lastCue: VeerCue | null;
  error: string | null;
};

/** Says and buzzes a cue. Left: one long buzz. Right: two short ones. Speech is silent on
 * an iPhone in silent mode, so the buzz carries the cue on its own. */
async function deliver(cue: VeerCue): Promise<void> {
  Speech.stop();
  Speech.speak(cue.speech, { rate: 1.05 });
  if (cue.side === 'left') {
    await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
  } else {
    await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
    await new Promise((resolve) => setTimeout(resolve, 160));
    await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
  }
}

/**
 * Veer detection while crossing, from the phone in a trouser pocket.
 *
 * `start()` resets the heading, gives SETTLE_S to pocket the phone and face the crossing,
 * then locks the direction over about two strides (one buzz) and cues "Veering left/right."
 * whenever the walker drifts more than 12 degrees off it. Sensors run only between
 * `start()` and `stop()`.
 */
export function useVeer() {
  const [state, setState] = useState<VeerState>({
    available: null,
    phase: 'idle',
    heading: 0,
    offset: null,
    lastCue: null,
    error: null,
  });
  const tracker = useRef(new HeadingTracker());
  const monitor = useRef(new VeerMonitor());
  const startT = useRef<number | null>(null);
  const lastUiT = useRef(0);
  const lastCue = useRef<VeerCue | null>(null);
  const log = useRef<VeerLogRow[]>([]);
  const subscriptions = useRef<{ remove: () => void }[]>([]);

  useEffect(() => {
    let cancelled = false;
    Promise.all([Gyroscope.isAvailableAsync(), Accelerometer.isAvailableAsync()])
      .then(([gyro, accel]) => {
        if (!cancelled) setState((s) => ({ ...s, available: gyro && accel }));
      })
      .catch(() => {
        if (!cancelled) setState((s) => ({ ...s, available: false }));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const unsubscribe = useCallback(() => {
    subscriptions.current.forEach((s) => s.remove());
    subscriptions.current = [];
  }, []);

  useEffect(() => unsubscribe, [unsubscribe]);

  const onGyro = useCallback((t: number, gyro: { x: number; y: number; z: number }) => {
    if (startT.current === null) startT.current = t;
    const heading = tracker.current.updateGyro(t, gyro);
    const elapsed = t - startT.current;
    let cue: VeerCue | null = null;
    if (elapsed >= SETTLE_S) {
      const wasLocked = monitor.current.locked !== null;
      cue = monitor.current.update(elapsed, heading);
      if (!wasLocked && monitor.current.locked !== null) {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      }
    }
    if (cue) {
      lastCue.current = cue;
      void deliver(cue);
    }
    if (cue || elapsed - lastUiT.current >= UI_INTERVAL_S) {
      lastUiT.current = elapsed;
      const offset = monitor.current.offset();
      log.current.push({
        t: Math.round(elapsed * 100) / 100,
        heading: Math.round(heading * 10) / 10,
        offset: offset === null ? null : Math.round(offset * 10) / 10,
        ...(cue ? { cue: cue.side } : {}),
      });
      let phase: VeerPhase = 'holding';
      if (elapsed < SETTLE_S) phase = 'settling';
      else if (monitor.current.locked === null) phase = 'locking';
      else if (offset !== null && Math.abs(offset) >= monitor.current.thresholdDeg) phase = 'veering';
      setState((s) => ({ ...s, phase, heading, offset, lastCue: lastCue.current }));
    }
  }, []);

  const start = useCallback(async () => {
    unsubscribe();
    try {
      const permission = await Gyroscope.requestPermissionsAsync();
      if (!permission.granted) {
        setState((s) => ({ ...s, error: 'Motion access is off. Turn it on in Settings to use veer detection.' }));
        return;
      }
    } catch {
      // Some platforms need no motion permission; carry on.
    }
    tracker.current.reset();
    monitor.current.lock(null);
    startT.current = null;
    lastUiT.current = -Infinity;
    lastCue.current = null;
    log.current = [];
    Gyroscope.setUpdateInterval(SENSOR_INTERVAL_MS);
    Accelerometer.setUpdateInterval(SENSOR_INTERVAL_MS);
    subscriptions.current = [
      Accelerometer.addListener((m) => tracker.current.updateAccel(m.timestamp, m)),
      Gyroscope.addListener((m) => onGyro(m.timestamp, m)),
    ];
    setState((s) => ({ ...s, phase: 'settling', heading: 0, offset: null, lastCue: null, error: null }));
  }, [onGyro, unsubscribe]);

  const stop = useCallback(() => {
    unsubscribe();
    Speech.stop();
    setState((s) => ({ ...s, phase: 'idle' }));
  }, [unsubscribe]);

  /** The last run's readings (5 per second, plus every cue), for checking a test walk. */
  const getLog = useCallback(() => log.current, []);

  return { ...state, start, stop, getLog };
}
