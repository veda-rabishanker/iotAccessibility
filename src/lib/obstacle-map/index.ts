// The ObstacleMap the app should use: Supabase when it is configured, otherwise the
// in-memory fake (seeded with example alerts near UT Austin).
//
// Configure with EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_ANON_KEY in .env.local
// (see .env.example). Restart `npx expo start` after changing them.

import { createFakeObstacleMap } from './fake';
import { createSupabaseObstacleMap } from './supabase';
import type { ObstacleMap } from './types';

const url = process.env.EXPO_PUBLIC_SUPABASE_URL;
const anonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;

export const usingFakeObstacleMap = !(url && anonKey);

export const obstacleMap: ObstacleMap = usingFakeObstacleMap
  ? createFakeObstacleMap()
  : createSupabaseObstacleMap(url!, anonKey!);

export * from './types';
export { getDeviceId } from './device-id';
