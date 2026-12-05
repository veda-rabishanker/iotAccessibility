import Constants from 'expo-constants';
import * as Haptics from 'expo-haptics';
import * as Speech from 'expo-speech';
import { useEffect, useRef, useState } from 'react';

import { sendWrist } from '@/hooks/use-wrist';
import { isUrgent, LiveCueSpeaker, parseLiveCue, POLL_MS, type LiveCue } from '@/lib/live-cues';
import { parseScene, sameScene, SceneHold, type SceneDot } from '@/lib/session-indicators';
import { patternForLiveCue } from '@/lib/wrist-cues';
import { bridgeUrl } from '@/lib/sighting-bridge';

const LAPTOP_URL = bridgeUrl(Constants.expoConfig?.hostUri, process.env.EXPO_PUBLIC_STRIDER_BRIDGE_URL);
const TIMEOUT_MS = 1500;

export type LiveCuesStatus = {
  /** For the screen: whether the laptop answers, and the last warning spoken. */
  text: string;
  last: LiveCue | null;
  /** Phone clock (ms) when `last` was given. */
  lastAtMs: number | null;
  /** The laptop answers and has camera frames ('on'), answers without a camera, or doesn't. */
  link: 'off' | 'connecting' | 'on' | 'no-camera' | 'no-laptop';
  /** What the laptop's detector is tracking right now, for the session screen's dots. */
  scene: SceneDot[];
};

const NO_SCENE: SceneDot[] = [];

/**
 * Say a live warning and buzz (phone and wristband): urgent ones interrupt other speech and
 * buzz hard, the rest buzz lightly. Shared by the laptop path (below) and the on-phone detector
 * (`use-on-device-cues.ts`), so both sound the same.
 */
export function deliverLiveCue(cue: LiveCue): void {
  if (isUrgent(cue)) {
    Speech.stop();
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
  } else {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  }
  Speech.speak(cue.speech, { rate: 1.1 });
  sendWrist(patternForLiveCue(cue));
}

/**
 * Speaks the collar camera's live obstacle warnings ("Chair ahead. Keep right.",
 * "High obstacle ahead.") while `enabled`, by polling the laptop viewer. Needs no GPS,
 * so it works indoors. While `crossing`, only an approaching vehicle or a drop is spoken.
 * Urgent warnings interrupt other speech and buzz hard; the rest buzz lightly.
 */
export function useLiveCues(enabled: boolean, crossing: boolean): LiveCuesStatus {
  const [connected, setConnected] = useState<boolean | null>(null);
  const [cameraMissing, setCameraMissing] = useState(false);
  const [last, setLast] = useState<{ cue: LiveCue; atMs: number } | null>(null);
  const [scene, setScene] = useState<SceneDot[]>(NO_SCENE);
  const crossingRef = useRef(crossing);
  useEffect(() => {
    crossingRef.current = crossing;
  }, [crossing]);

  useEffect(() => {
    if (!enabled || !LAPTOP_URL) return undefined;
    const speaker = new LiveCueSpeaker();
    let cancelled = false;
    let inFlight = false;
    const hold = new SceneHold();
    let shown: SceneDot[] = NO_SCENE;
    const showScene = (dots: SceneDot[]) => {
      const next = hold.update(dots, Date.now());
      if (!sameScene(next, shown)) {
        shown = next;
        setScene(next);
      }
    };
    const poll = async () => {
      if (inFlight || cancelled) return;
      inFlight = true;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
      try {
        const response = await fetch(`${LAPTOP_URL}/api/cue`, { signal: controller.signal });
        const data: unknown = await response.json();
        const cue = speaker.next(parseLiveCue(data), Date.now() / 1000, crossingRef.current);
        if (cancelled) return;
        setConnected(true);
        setCameraMissing((data as { reason?: unknown } | null)?.reason === 'camera-missing');
        showScene(parseScene(data));
        if (cue) {
          deliverLiveCue(cue);
          setLast({ cue, atMs: Date.now() });
        }
      } catch {
        if (!cancelled) {
          setConnected(false);
          showScene([]);
        }
      } finally {
        clearTimeout(timer);
        inFlight = false;
      }
    };
    const interval = setInterval(poll, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(interval);
      setScene(NO_SCENE);
    };
  }, [enabled]);

  if (!enabled) return { text: '', last: null, lastAtMs: null, link: 'off', scene: NO_SCENE };
  if (!LAPTOP_URL) return { text: 'Camera warnings: no laptop address.', last: null, lastAtMs: null, link: 'no-laptop', scene: NO_SCENE };
  const link = connected === null ? 'connecting' : !connected ? 'no-laptop' : cameraMissing ? 'no-camera' : 'on';
  const state = { connecting: 'connecting…', on: 'on', 'no-camera': 'laptop has no camera picture', 'no-laptop': 'laptop not answering' }[link];
  return {
    link,
    text: `Camera warnings: ${state}.${last ? ` Last: ${last.cue.speech}` : ''}`,
    last: last?.cue ?? null,
    lastAtMs: last?.atMs ?? null,
    scene,
  };
}
