import * as Haptics from 'expo-haptics';
import { Accelerometer, Gyroscope } from 'expo-sensors';
import * as Speech from 'expo-speech';
import { useCallback, useEffect, useRef, useState } from 'react';

import { sendWrist } from '@/hooks/use-wrist';
import { HeadingTracker, SettleDetector, VeerMonitor, type VeerCue } from '@/lib/veer';
import { patternForDrift } from '@/lib/wrist-cues';

/** Sensor rate. 50 Hz is plenty for walking turns and easy on the battery. */
const SENSOR_INTERVAL_MS = 20;
/** How often the screen's numbers refresh and the log records a row. */
const UI_INTERVAL_S = 0.2;

export type VeerPhase = 'idle' | 'settling' | 'locking' | 'holding' | 'veering';

export type VeerLogRow = { t: number; heading: number; offset: number | null; cue?: string };

/** Raw sensor samples for replaying a walk: [t since Start (s), x, y, z]. */
export type RawSample = [number, number, number, number];
/** Keep every other raw sample (50 Hz in, 25 Hz logged): enough to replay a walk, small to share. */
const RAW_EVERY = 2;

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

/** Says and buzzes a cue (phone, and the wristband's correction pattern). Left: one long buzz. Right: two short ones. Speech is silent on
 * an iPhone in silent mode, so the buzz carries the cue on its own. */
export async function deliver(cue: VeerCue): Promise<void> {
  sendWrist(patternForDrift(cue.side));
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
 * `start()` resets the heading, waits until the phone has been still for a second (pocketed,
 * walker facing the crossing), locks that direction (spoken, one buzz) and cues "Veering left/right."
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
  const settle = useRef(new SettleDetector());
  const lockDecided = useRef(false);
  const startT = useRef<number | null>(null);
  const lastUiT = useRef(0);
  const lastCue = useRef<VeerCue | null>(null);
  const log = useRef<VeerLogRow[]>([]);
  const rawGyro = useRef<RawSample[]>([]);
  const rawAccel = useRef<RawSample[]>([]);
  const rawCount = useRef({ gyro: 0, accel: 0 });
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

  const record = useCallback((into: RawSample[], key: 'gyro' | 'accel', t: number, v: { x: number; y: number; z: number }) => {
    if (startT.current === null) return;
    rawCount.current[key] += 1;
    if (rawCount.current[key] % RAW_EVERY !== 0) return;
    const r = (n: number) => Math.round(n * 1000) / 1000;
    into.push([Math.round((t - startT.current) * 1000) / 1000, r(v.x), r(v.y), r(v.z)]);
  }, []);

  const onGyro = useCallback((t: number, gyro: { x: number; y: number; z: number }) => {
    if (startT.current === null) startT.current = t;
    record(rawGyro.current, 'gyro', t, gyro);
    const heading = tracker.current.updateGyro(t, gyro);
    const elapsed = t - startT.current;
    const announceLock = () => {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      Speech.speak('Direction locked. Walk.', { rate: 1.05 });
    };
    let cue: VeerCue | null = null;
    if (!lockDecided.current) {
      // Wait until the phone is still in the pocket (walker at the curb), then lock on that.
      const rate = Math.hypot(gyro.x, gyro.y, gyro.z);
      const decision = settle.current.update(elapsed, rate, heading);
      if (decision && 'lock' in decision) {
        monitor.current.lock(decision.lock);
        lockDecided.current = true;
        announceLock();
      } else if (decision) {
        monitor.current.lock(null); // never still: lock on the smoothed walking heading
        lockDecided.current = true;
      }
    } else {
      const wasLocked = monitor.current.locked !== null;
      cue = monitor.current.update(elapsed, heading);
      if (!wasLocked && monitor.current.locked !== null) announceLock();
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
      if (!lockDecided.current) phase = 'settling';
      else if (monitor.current.locked === null) phase = 'locking';
      else if (offset !== null && Math.abs(offset) >= monitor.current.thresholdDeg) phase = 'veering';
      setState((s) => ({ ...s, phase, heading, offset, lastCue: lastCue.current }));
    }
  }, [record]);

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
    settle.current.reset();
    lockDecided.current = false;
    startT.current = null;
    lastUiT.current = -Infinity;
    lastCue.current = null;
    log.current = [];
    rawGyro.current = [];
    rawAccel.current = [];
    rawCount.current = { gyro: 0, accel: 0 };
    Gyroscope.setUpdateInterval(SENSOR_INTERVAL_MS);
    Accelerometer.setUpdateInterval(SENSOR_INTERVAL_MS);
    subscriptions.current = [
      Accelerometer.addListener((m) => {
        tracker.current.updateAccel(m.timestamp, m);
        record(rawAccel.current, 'accel', m.timestamp, m);
      }),
      Gyroscope.addListener((m) => onGyro(m.timestamp, m)),
    ];
    setState((s) => ({ ...s, phase: 'settling', heading: 0, offset: null, lastCue: null, error: null }));
  }, [onGyro, record, unsubscribe]);

  const stop = useCallback(() => {
    unsubscribe();
    Speech.stop();
    setState((s) => ({ ...s, phase: 'idle' }));
  }, [unsubscribe]);

  /** The last run's readings (5 per second, plus every cue) and raw sensors (25 Hz),
   * for checking a test walk and replaying it offline. */
  const getLog = useCallback(
    () => ({ rows: log.current, gyro: rawGyro.current, accel: rawAccel.current }),
    [],
  );

  return { ...state, start, stop, getLog };
}
