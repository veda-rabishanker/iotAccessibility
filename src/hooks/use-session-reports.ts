import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo } from 'react-native';

import { getCurrentLocation, obstacleMap, streetNameAt } from '@/lib/obstacle-map/hooks';
import { getDeviceId, RejectedSightingError, usingFakeObstacleMap } from '@/lib/obstacle-map/index';
import type { LiveCue } from '@/lib/live-cues';
import type { WalkFix } from '@/lib/sighting-bridge';
import { reportableFor, SessionReporter, sightingFor, type Fix } from '@/lib/session-reports';

export type SessionReportStatus = {
  /** "Added to Route Alerts: Chair on the sidewalk", or why it wasn't. */
  text: string | null;
  ok: boolean;
  /** Phone clock (ms) of the last result. */
  atMs: number | null;
};

const IDLE: SessionReportStatus = { text: null, ok: false, atMs: null };

/**
 * Files what the camera warned about (things that stay put: a chair, a bin...) on the shared
 * community map during a walk, once per obstacle (`session-reports.ts`). `cue` / `cueAtMs`:
 * the newest spoken warning from any source (laptop, this phone, the demo script). The
 * result shows on the session screen; the walker isn't told aloud (VoiceOver announces it).
 */
export function useSessionReports(enabled: boolean, cue: LiveCue | null, cueAtMs: number | null, fix: WalkFix | null): SessionReportStatus {
  const [status, setStatus] = useState<SessionReportStatus>(IDLE);
  const [reporter] = useState(() => new SessionReporter());
  const fixRef = useRef<WalkFix | null>(fix);
  useEffect(() => {
    fixRef.current = fix;
  }, [fix]);

  useEffect(() => {
    if (!enabled || !cue || cueAtMs === null || !reportableFor(cue)) return;
    let cancelled = false;
    const file = async () => {
      const walk = fixRef.current;
      let here: Fix | null = walk ? { location: { lat: walk.lat, lng: walk.lng }, accuracyM: walk.accuracyM } : null;
      if (!here) {
        const current = await getCurrentLocation().catch(() => null);
        here = current ? { location: current.location, accuracyM: current.accuracyM } : null;
      }
      if (cancelled) return;
      if (!reporter.shouldFile(cue, cueAtMs, here?.location ?? null)) return;
      reporter.markFiled(cue, cueAtMs, here?.location ?? null);
      const label = reportableFor(cue)?.label ?? 'Obstacle';
      const show = (text: string, ok: boolean) => {
        setStatus({ text, ok, atMs: Date.now() });
        AccessibilityInfo.announceForAccessibility(text);
      };
      if (!here) {
        show(`${label} not added to the map: location is off.`, false);
        return;
      }
      try {
        const [deviceId, place] = await Promise.all([getDeviceId(), streetNameAt(here.location).catch(() => undefined)]);
        const sighting = sightingFor(cue, here, deviceId, cueAtMs, place);
        if (!sighting) return;
        const { merged } = await obstacleMap.reportSighting(sighting);
        const where = usingFakeObstacleMap ? ' (this phone only: no Supabase in this build)' : '';
        show(merged ? `${label}: already on Route Alerts, report added${where}` : `Added to Route Alerts: ${label}${where}`, true);
      } catch (e) {
        if (e instanceof RejectedSightingError && e.reason === 'accuracy') {
          show(`${label} not added to the map: GPS too weak here (${Math.round(here.accuracyM)} m).`, false);
        } else {
          show(`${label} not added to the map: ${(e as Error).message}`, false);
        }
      }
    };
    void file();
    return () => {
      cancelled = true;
    };
  }, [enabled, cue, cueAtMs, reporter]);

  return enabled ? status : IDLE;
}
