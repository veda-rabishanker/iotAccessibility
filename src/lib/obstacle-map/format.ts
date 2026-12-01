// Turning obstacles into short on-screen text and screen-reader / spoken text.
// Pure, so it can be tested under Node.

import type { MappedObstacle, ObstacleKind } from './types';

const KIND_NAME: Record<ObstacleKind, string> = {
  overhead: 'Overhead',
  pole: 'Pole',
  barrier: 'Barrier',
  construction: 'Construction',
  'blocked-sidewalk': 'Blocked sidewalk',
  surface: 'Ground',
  other: 'Obstacle',
};

const KIND_ICON: Record<ObstacleKind, string> = {
  overhead: '↓',
  pole: '│',
  barrier: '▬',
  construction: '△',
  'blocked-sidewalk': '■',
  surface: '↯',
  other: '!',
};

export function kindName(kind: ObstacleKind): string {
  return KIND_NAME[kind];
}

export function kindIcon(kind: ObstacleKind): string {
  return KIND_ICON[kind];
}

/** "Overhead: low branch" */
export function obstacleTitle(o: MappedObstacle): string {
  const label = o.label.charAt(0).toLowerCase() + o.label.slice(1);
  return o.kind === 'other' ? o.label : `${kindName(o.kind)}: ${label}`;
}

/** "Maple St" style short place for the detail line. */
export function shortPlace(place: string): string {
  return place.replace(/\bStreet\b/g, 'St').replace(/\bAvenue\b/g, 'Ave').replace(/\bBoulevard\b/g, 'Blvd');
}

/**
 * How confirmation is said aloud and shown. Open question 3 in the spec: change the wording
 * here once the team decides.
 */
export function statusPhrase(o: MappedObstacle): string {
  if (o.status === 'confirmed') return 'confirmed';
  return o.sightings > 1 ? 'reported by one person' : 'reported once';
}

/** Short: "12 min ago", "1 h ago", "2 d ago". */
export function agoShort(iso: string, nowMs: number): string {
  const min = Math.max(0, Math.round((nowMs - Date.parse(iso)) / 60_000));
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
}

/** Spoken: "12 minutes ago", "1 hour ago". */
export function agoSpoken(iso: string, nowMs: number): string {
  const min = Math.max(0, Math.round((nowMs - Date.parse(iso)) / 60_000));
  const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'} ago`;
  if (min < 1) return 'just now';
  if (min < 60) return plural(min, 'minute');
  const h = Math.round(min / 60);
  if (h < 24) return plural(h, 'hour');
  return plural(Math.round(h / 24), 'day');
}

const METRES_PER_MILE = 1609.344;

/** "0.1 mi" on screen, "0.1 miles" aloud. Under 0.1 mi uses feet. */
export function distanceShort(m: number): string {
  const miles = m / METRES_PER_MILE;
  if (miles < 0.095) return `${Math.max(10, Math.round((m * 3.28084) / 10) * 10)} ft`;
  return `${miles.toFixed(1)} mi`;
}

export function distanceSpoken(m: number): string {
  const short = distanceShort(m);
  return short.endsWith(' ft') ? short.replace(' ft', ' feet') : short.replace(' mi', ' miles');
}

/** Detail line for a card: "Maple St · confirmed · 12 min ago" */
export function obstacleDetail(o: MappedObstacle, nowMs: number, extra: string[] = []): string {
  return [o.place ? shortPlace(o.place) : undefined, ...extra, statusPhrase(o), agoShort(o.lastSeen, nowMs)]
    .filter(Boolean)
    .join(' · ');
}

/** "Low branch, Maple Street, confirmed, seen 12 minutes ago." */
export function obstacleSpoken(o: MappedObstacle, nowMs: number, extra: string[] = []): string {
  return `${[o.label, o.place, ...extra, statusPhrase(o), `seen ${agoSpoken(o.lastSeen, nowMs)}`]
    .filter(Boolean)
    .join(', ')}.`;
}
