// The phone's half of the camera -> community map upload bridge, while the detection models
// still run on a laptop (computer-vision/detector/mapping.py). During a walking session the
// app POSTs its GPS fix to the laptop viewer each second; the laptop runs the mapping
// detector on the collar camera's frames and uploads what it finds to Supabase with this
// phone's device id.
//
// Pure functions only (no React Native imports) so they run under `node --test`.

/** The laptop viewer's port (`python viewer/server.py --lan`). */
export const BRIDGE_PORT = 8080;
/** Send at most one fix this often. */
export const SEND_EVERY_MS = 1000;
/** Give up on one request after this long; the next fix tries again. */
export const REQUEST_TIMEOUT_MS = 2500;

/**
 * Where the laptop viewer is. An explicit URL (EXPO_PUBLIC_STRIDER_BRIDGE_URL) wins.
 * Otherwise, in development the app was loaded from the laptop's Metro server, so its
 * address (`hostUri`, e.g. "172.20.10.3:8081") is the laptop on the hotspot. A tunnel
 * address (`*.exp.direct`) is not reachable that way, so it gives null.
 */
export function bridgeUrl(hostUri: string | null | undefined, override?: string | null): string | null {
  const explicit = override?.trim();
  if (explicit) return explicit.replace(/\/+$/, '');
  if (!hostUri) return null;
  const host = hostUri.replace(/^[a-z]+:\/\//i, '').split('/')[0].replace(/:\d+$/, '');
  const isIPv4 = /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
  if (!isIPv4 && !host.endsWith('.local')) return null;
  return `http://${host}:${BRIDGE_PORT}`;
}

export type WalkFix = {
  lat: number;
  lng: number;
  accuracyM: number;
  /** Direction of travel from GPS, degrees from north; null when unknown (standing). */
  courseDeg: number | null;
  speedMps: number | null;
  /** Phone time of the fix, ms. */
  t: number;
};

export type FixBody = {
  lat: number;
  lng: number;
  accuracyM: number;
  courseDeg: number | null;
  speedMps: number | null;
  deviceId: string;
  bodyHeightM: number | null;
};

/** The POST /api/fix body. iOS reports -1 for an unknown course or speed; send null. */
export function fixBody(fix: WalkFix, deviceId: string, bodyHeightM: number | null): FixBody {
  const known = (v: number | null) => (v !== null && Number.isFinite(v) && v >= 0 ? v : null);
  return {
    lat: fix.lat,
    lng: fix.lng,
    accuracyM: fix.accuracyM,
    courseDeg: known(fix.courseDeg),
    speedMps: known(fix.speedMps),
    deviceId,
    bodyHeightM,
  };
}

/** What the laptop says back (a subset of GET /api/mapping). */
export type BridgeReply = {
  configured: boolean;
  detector: string | null;
  found: number;
  sent: number;
  lastLabel: string | null;
  lastError: string;
};

export function parseReply(data: unknown): BridgeReply | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  return {
    configured: d.configured === true,
    detector: typeof d.detector === 'string' ? d.detector : null,
    found: num(d.found),
    sent: num(d.sent),
    lastLabel: typeof d.lastLabel === 'string' ? d.lastLabel : null,
    lastError: typeof d.lastError === 'string' ? d.lastError : '',
  };
}

/** One line for a sighted helper on the session screen. */
export function bridgeStatusText(state: 'off' | 'no-laptop' | 'connecting' | 'sending' | 'unreachable', reply: BridgeReply | null): string {
  if (state === 'off') return '';
  if (state === 'no-laptop') return 'Map camera: laptop address unknown (set EXPO_PUBLIC_STRIDER_BRIDGE_URL).';
  if (state === 'connecting') return 'Map camera: connecting to the laptop…';
  if (state === 'unreachable') return 'Map camera: laptop not reachable. Is the viewer running with --lan?';
  if (!reply) return 'Map camera: sending location.';
  if (!reply.detector) return 'Map camera: laptop has no detector model.';
  const where = reply.configured ? 'uploaded' : 'logged on the laptop (map not set up)';
  const last = reply.lastLabel ? ` Last: ${reply.lastLabel}.` : '';
  return `Map camera: ${reply.found} found, ${reply.configured ? reply.sent : reply.found} ${where}.${last}`;
}
