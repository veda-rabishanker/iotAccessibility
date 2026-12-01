// Runs the shared ObstacleMap contract against the fake, and against Supabase when
// EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_ANON_KEY are set.
//
//   node --experimental-strip-types --import ./src/lib/obstacle-map/test-resolve.mjs --test src/lib/obstacle-map/contract.test.ts
//
// To hit the live database, load your .env.local first, e.g.
//   node --env-file=.env.local --experimental-strip-types --import ./src/lib/obstacle-map/test-resolve.mjs --test src/lib/obstacle-map/contract.test.ts
/// <reference types="node" />
import { runObstacleMapContract } from './contract';
import { FakeObstacleMap } from './fake';
import { createSupabaseObstacleMap } from './supabase';

runObstacleMapContract('fake', () => new FakeObstacleMap({ seed: false }));

const url = process.env.EXPO_PUBLIC_SUPABASE_URL;
const key = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
if (url && key) {
  runObstacleMapContract('supabase (live)', () => createSupabaseObstacleMap(url, key));
}
