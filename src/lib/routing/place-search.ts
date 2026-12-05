/**
 * Destination search as you type, like a maps app: "library" -> the libraries, cafes, streets
 * and addresses with that name near the walker, nearest first. Uses Photon (OpenStreetMap
 * search built for type-ahead, the same map data as the routes), limited to a box about
 * `SEARCH_RADIUS_KM` around the walker, since routes further than 20 km are refused anyway.
 *
 * Pure request/response logic; `searchPlaces` is the only part that touches the network.
 */

import { distanceM } from '../obstacle-map/rules';
import type { LatLng } from '../obstacle-map/types';

export const PHOTON_URL = 'https://photon.komoot.io/api/';
export const SEARCH_RADIUS_KM = 20;
export const MAX_RESULTS = 6;
/** Wait this long after the last keystroke before searching (ms). */
export const TYPE_PAUSE_MS = 350;

export type Place = {
  /** "Perry-Castañeda Library" */
  name: string;
  /** "101 East 21st Street, Austin" */
  address: string;
  location: LatLng;
  distanceM: number;
};

/** The search URL for `query` near `here`. */
export function searchUrl(query: string, here: LatLng): string {
  const dLat = SEARCH_RADIUS_KM / 111;
  const dLng = SEARCH_RADIUS_KM / (111 * Math.cos((here.lat * Math.PI) / 180));
  const bbox = [here.lng - dLng, here.lat - dLat, here.lng + dLng, here.lat + dLat].map((v) => v.toFixed(4)).join(',');
  const params = [
    `q=${encodeURIComponent(query.trim())}`,
    `lat=${here.lat.toFixed(5)}`,
    `lon=${here.lng.toFixed(5)}`,
    `limit=${MAX_RESULTS * 2}`,
    `bbox=${bbox}`,
    'lang=en',
  ];
  return `${PHOTON_URL}?${params.join('&')}`;
}

type PhotonFeature = {
  geometry?: { coordinates?: [number, number] };
  properties?: Record<string, string | undefined>;
};

/** Photon's reply as places, nearest first, without repeats. */
export function parsePlaces(reply: unknown, here: LatLng): Place[] {
  const features = (reply as { features?: PhotonFeature[] })?.features ?? [];
  const places: Place[] = [];
  for (const f of features) {
    const c = f.geometry?.coordinates;
    const p = f.properties ?? {};
    if (!c || c.length < 2) continue;
    const street = [p.housenumber, p.street].filter(Boolean).join(' ');
    const name = p.name ?? street;
    if (!name) continue;
    const address = [street !== name ? street : '', p.city ?? p.district ?? p.locality ?? ''].filter(Boolean).join(', ');
    const location = { lat: c[1], lng: c[0] };
    // The same place listed twice (a building and its library, say): keep one.
    if (places.some((q) => q.name === name && distanceM(q.location, location) < 60)) continue;
    places.push({ name, address, location, distanceM: distanceM(here, location) });
  }
  return places.sort((a, b) => a.distanceM - b.distanceM).slice(0, MAX_RESULTS);
}

/** "350 m" / "1.2 km" */
export function distanceLabel(m: number): string {
  if (m < 950) return `${Math.max(10, Math.round(m / 10) * 10)} m`;
  return `${(m / 1000).toFixed(m < 9950 ? 1 : 0)} km`;
}

/** Places matching `query` near `here` (network). */
export async function searchPlaces(query: string, here: LatLng, signal?: AbortSignal): Promise<Place[]> {
  if (query.trim().length < 2) return [];
  const res = await fetch(searchUrl(query, here), { signal, headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`search failed (${res.status})`);
  return parsePlaces(await res.json(), here);
}
