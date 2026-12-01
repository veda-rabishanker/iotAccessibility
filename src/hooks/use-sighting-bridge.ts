import Constants from 'expo-constants';
import { useEffect, useRef, useState } from 'react';

import { getDeviceId } from '@/lib/obstacle-map';
import { getBodyHeightM } from '@/lib/profile';
import {
  bridgeStatusText,
  bridgeUrl,
  fixBody,
  parseReply,
  REQUEST_TIMEOUT_MS,
  SEND_EVERY_MS,
  type BridgeReply,
  type WalkFix,
} from '@/lib/sighting-bridge';

type BridgeState = 'off' | 'no-laptop' | 'connecting' | 'sending' | 'unreachable';
type Answer = 'sending' | 'unreachable' | null;

export type SightingBridgeStatus = { state: BridgeState; reply: BridgeReply | null; text: string };

/** The laptop viewer; fixed for the app run (see bridgeUrl). */
const BRIDGE_URL = bridgeUrl(Constants.expoConfig?.hostUri, process.env.EXPO_PUBLIC_STRIDER_BRIDGE_URL);

/**
 * Sends the walker's GPS fix to the laptop viewer while `enabled`, so the laptop can place
 * and upload what the collar camera sees (camera -> community map). Fire-and-forget: a
 * missing laptop never affects guidance, it only shows on the helper's status line.
 */
export function useSightingBridge(enabled: boolean, fix: WalkFix | null): SightingBridgeStatus {
  const [answer, setAnswer] = useState<Answer>(null);
  const [reply, setReply] = useState<BridgeReply | null>(null);
  const identity = useRef<{ deviceId: string; bodyHeightM: number | null } | null>(null);
  const lastSent = useRef(0);
  const inFlight = useRef(false);

  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    (async () => {
      const [deviceId, bodyHeightM] = await Promise.all([getDeviceId(), getBodyHeightM()]);
      if (!cancelled) identity.current = { deviceId, bodyHeightM };
    })();
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  useEffect(() => {
    const base = BRIDGE_URL;
    const who = identity.current;
    if (!enabled || !fix || !base || !who || inFlight.current) return;
    if (Date.now() - lastSent.current < SEND_EVERY_MS) return;
    lastSent.current = Date.now();
    inFlight.current = true;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    fetch(`${base}/api/fix`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(fixBody(fix, who.deviceId, who.bodyHeightM)),
      signal: controller.signal,
    })
      .then(async (response) => {
        const parsed = parseReply(await response.json());
        setReply(parsed);
        setAnswer(response.ok ? 'sending' : 'unreachable');
      })
      .catch(() => setAnswer('unreachable'))
      .finally(() => {
        clearTimeout(timer);
        inFlight.current = false;
      });
  }, [enabled, fix]);

  const shown: BridgeState = !enabled ? 'off' : !BRIDGE_URL ? 'no-laptop' : (answer ?? 'connecting');
  return { state: shown, reply, text: bridgeStatusText(shown, reply) };
}
