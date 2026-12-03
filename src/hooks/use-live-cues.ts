import Constants from 'expo-constants';
import * as Haptics from 'expo-haptics';
import * as Speech from 'expo-speech';
import { useEffect, useRef, useState } from 'react';

import { isUrgent, LiveCueSpeaker, parseLiveCue, POLL_MS, type LiveCue } from '@/lib/live-cues';
import { bridgeUrl } from '@/lib/sighting-bridge';

const LAPTOP_URL = bridgeUrl(Constants.expoConfig?.hostUri, process.env.EXPO_PUBLIC_STRIDER_BRIDGE_URL);
const TIMEOUT_MS = 1500;

export type LiveCuesStatus = {
  /** For the screen: whether the laptop answers, and the last warning spoken. */
  text: string;
  last: LiveCue | null;
};

/**
 * Say a live warning and buzz: urgent ones interrupt other speech and buzz hard, the rest
 * buzz lightly. Shared by the laptop path (below) and the on-phone detector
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
}

/**
 * Speaks the collar camera's live obstacle warnings ("Chair ahead. Pass on the right.",
 * "Obstacle at head height.") while `enabled`, by polling the laptop viewer. Needs no GPS,
 * so it works indoors. While `crossing`, only an approaching vehicle or a drop is spoken.
 * Urgent warnings interrupt other speech and buzz hard; the rest buzz lightly.
 */
export function useLiveCues(enabled: boolean, crossing: boolean): LiveCuesStatus {
  const [connected, setConnected] = useState<boolean | null>(null);
  const [last, setLast] = useState<LiveCue | null>(null);
  const crossingRef = useRef(crossing);
  useEffect(() => {
    crossingRef.current = crossing;
  }, [crossing]);

  useEffect(() => {
    if (!enabled || !LAPTOP_URL) return undefined;
    const speaker = new LiveCueSpeaker();
    let cancelled = false;
    let inFlight = false;
    const poll = async () => {
      if (inFlight || cancelled) return;
      inFlight = true;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
      try {
        const response = await fetch(`${LAPTOP_URL}/api/cue`, { signal: controller.signal });
        const cue = speaker.next(parseLiveCue(await response.json()), Date.now() / 1000, crossingRef.current);
        if (cancelled) return;
        setConnected(true);
        if (cue) {
          deliverLiveCue(cue);
          setLast(cue);
        }
      } catch {
        if (!cancelled) setConnected(false);
      } finally {
        clearTimeout(timer);
        inFlight = false;
      }
    };
    const interval = setInterval(poll, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [enabled]);

  if (!enabled) return { text: '', last: null };
  if (!LAPTOP_URL) return { text: 'Camera warnings: no laptop address.', last: null };
  const state = connected === null ? 'connecting…' : connected ? 'on' : 'laptop not answering';
  return { text: `Camera warnings: ${state}.${last ? ` Last: ${last.speech}` : ''}`, last };
}
