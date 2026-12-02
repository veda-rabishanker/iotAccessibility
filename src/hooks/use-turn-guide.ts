import * as Haptics from 'expo-haptics';
import * as Speech from 'expo-speech';
import { useEffect, useRef, useState } from 'react';

import { routeIntro, spokenDistance, TurnGuide } from '@/lib/routing/turns';
import type { PlannedRoute } from '@/lib/routing/types';
import type { WalkFix } from '@/lib/sighting-bridge';

export type TurnGuideStatus = {
  /** For the screen: "Next: Turn left onto Oak Street. In 40 metres." (null without directions). */
  text: string | null;
};

/**
 * Spoken turn-by-turn directions for the chosen route, for a walker whose phone is in a
 * pocket: the route and first instruction when the walk starts, "In 30 metres, turn left
 * onto ..." before each turn, the instruction at the turn, arrival, and off/back on route.
 * While `quiet` (mid-crossing, when veer cues must be heard) fixes are not checked; a turn
 * reached meanwhile is said once the crossing ends.
 */
export function useTurnGuide(
  enabled: boolean,
  route: PlannedRoute | null,
  fix: WalkFix | null,
  quiet: boolean,
): TurnGuideStatus {
  const guide = useRef<TurnGuide | null>(null);
  const [text, setText] = useState<string | null>(null);
  const maneuvers = route?.maneuvers ?? [];

  useEffect(() => {
    if (!enabled || !route || maneuvers.length === 0) {
      guide.current = null;
      return undefined;
    }
    guide.current = new TurnGuide(route.points, maneuvers);
    Speech.speak(routeIntro(route.distanceM, route.durationS, maneuvers), { rate: 1.0 });
    return undefined;
    // A route's maneuvers never change; the route object stands in for them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, route]);

  useEffect(() => {
    const current = guide.current;
    if (!enabled || !current || !fix || quiet) return;
    const said = current.update({ lat: fix.lat, lng: fix.lng }, fix.accuracyM);
    for (const s of said) {
      Speech.speak(s.speech, { rate: 1.0 });
      if (s.kind === 'now' || s.kind === 'arrive' || s.kind === 'off-route') {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      }
    }
    const next = current.next;
    setText(next ? `Next: ${next.maneuver.instruction} In ${spokenDistance(next.aheadM)}.` : null);
  }, [enabled, fix, quiet]);

  if (!enabled || !route || maneuvers.length === 0) return { text: null };
  return { text };
}
