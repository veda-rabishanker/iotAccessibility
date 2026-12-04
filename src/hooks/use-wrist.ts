import { useEffect, useState } from 'react';

import { findStriderDevices } from '@/hooks/use-strider-devices';
import { cueUrl, type WristPattern } from '@/lib/wrist-cues';

/** The phone tells the board it is still there this often; silence for 6 s plays "lost". */
const ALIVE_MS = 2000;
/** Look for the board again this often while it is missing. */
const SEARCH_MS = 10_000;
const TIMEOUT_MS = 1500;

/** The wrist unit in use right now, or null. One per app: every cue source sends here. */
let wristHost: string | null = null;

async function get(url: string): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(url, { signal: controller.signal });
    // 409: a more urgent pattern is already playing. The board is fine.
    return response.ok || response.status === 409;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Buzz a pattern on the wrist unit, if one is connected (fire and forget: cues are also
 * spoken, so a missed buzz is not lost). Called by the live warnings, veer and crossing code.
 */
export function sendWrist(pattern: WristPattern): void {
  if (wristHost) void get(cueUrl(wristHost, pattern));
}

/** Play a pattern on a specific board (Learn patterns screen); true if it answered. */
export function playOnWrist(host: string, pattern: WristPattern): Promise<boolean> {
  return get(cueUrl(host, pattern));
}

export type WristStatus = { connected: boolean; host: string | null; text: string };

/**
 * While `enabled` (a walking session): find the wrist unit on the hotspot, buzz "ready",
 * keep it alive every 2 s (so it can tell the walker if the phone goes quiet), and end its
 * session when done. Cues reach it through `sendWrist`.
 */
export function useWristSession(enabled: boolean): WristStatus {
  const [host, setHost] = useState<string | null>(null);
  const [searched, setSearched] = useState(false);

  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    let current: string | null = null;
    let misses = 0;

    const search = async () => {
      const found = (await findStriderDevices()).find((d) => d.role === 'haptic');
      if (cancelled) return;
      setSearched(true);
      if (!found) return;
      current = found.host;
      wristHost = current;
      setHost(current);
      misses = 0;
      void get(cueUrl(current, 'ready'));
    };

    const tick = async () => {
      if (cancelled) return;
      if (!current) return;
      const ok = await get(`http://${current}/alive`);
      if (cancelled) return;
      misses = ok ? 0 : misses + 1;
      if (misses >= 3) {
        // Gone (out of range, battery): stop sending to it and look again.
        current = null;
        wristHost = null;
        setHost(null);
      }
    };

    void search();
    const alive = setInterval(tick, ALIVE_MS);
    const retry = setInterval(() => {
      if (!current) void search();
    }, SEARCH_MS);
    return () => {
      cancelled = true;
      clearInterval(alive);
      clearInterval(retry);
      if (current) void get(`http://${current}/alive?end=1`);
      wristHost = null;
      setHost(null);
    };
  }, [enabled]);

  if (!enabled) return { connected: false, host: null, text: '' };
  if (host) return { connected: true, host, text: 'Wristband: connected.' };
  return { connected: false, host: null, text: searched ? 'Wristband: not found (vibration on the phone only).' : 'Wristband: searching…' };
}
