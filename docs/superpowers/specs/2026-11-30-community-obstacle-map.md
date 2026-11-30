# Community obstacle map (step 4)

Owner: separate from the vision work, merged later. Branch: `community-map`, from `main`.

## What it is for

Strider's collar camera spots obstacles that stay put while someone walks: construction, a closed sidewalk, barriers and cones, low branches, poles, broken curbs, bins or scooters blocking the path. Each sighting is tagged with the phone's location and uploaded. Other Strider users then:

1. see obstacles near them and on their saved routes (**Community** tab),
2. are offered alternative routes that avoid them (step 5, later),
3. get a warning as they approach one along the route they chose (step 6, later).

This step builds the shared map that all three read from: storing sightings, merging repeat sightings into one obstacle, confirming, expiring, and querying by place. It does **not** build detection (the camera side), routing (step 5), or along-route warnings (step 6), but it must give those the queries they need.

Moving things (cars, bikes, people) are never mapped. They are gone by the time anyone else walks there.

## The seam: one TypeScript interface

Everything outside this feature talks to the map only through `ObstacleMap` in `src/lib/obstacle-map/types.ts`. The camera code calls `reportSighting`; routing and warnings call the queries. Build a **fake in-memory implementation first**, so the rest of the app can use the map before the backend exists, then the real one behind the same interface.

```ts
// src/lib/obstacle-map/types.ts

/** What kind of obstacle. Kept small on purpose; `label` carries the detail. */
export type ObstacleKind =
  | 'overhead'          // low branch, sign, awning at head height
  | 'pole'              // pole, bollard, sign post, hydrant
  | 'barrier'           // cone, barrier, fence, scaffolding foot
  | 'construction'      // works, sidewalk closed
  | 'blocked-sidewalk'  // parked scooter, bins, car on the sidewalk
  | 'surface'           // broken curb, hole, uneven paving, step
  | 'other';

export type LatLng = { lat: number; lng: number };

/** One report from one phone: "I saw this here, now". */
export type ObstacleSighting = {
  kind: ObstacleKind;
  label: string;              // short and speakable: "Low branch", "Sidewalk closed"
  location: LatLng;           // where the obstacle is (the camera side estimates it a few metres ahead)
  accuracyM: number;          // GPS horizontal accuracy in metres; drop reports worse than 30 m
  side?: 'left' | 'ahead' | 'right'; // relative to the walker, if known
  confidence: number;         // 0..1 from the detector after multi-frame confirmation
  seenAt: string;             // ISO 8601
  deviceId: string;           // random per-install id, NOT a user identity
  source: 'camera' | 'manual';
};

export type ObstacleStatus = 'unconfirmed' | 'confirmed' | 'expired' | 'resolved';

/** The merged, shared view of one obstacle. */
export type MappedObstacle = {
  id: string;
  kind: ObstacleKind;
  label: string;
  location: LatLng;           // average of the merged sightings
  firstSeen: string;
  lastSeen: string;
  sightings: number;          // total reports merged in
  reporters: number;          // distinct deviceIds
  status: ObstacleStatus;
  expiresAt: string;
};

export type Bounds = { south: number; west: number; north: number; east: number };

export interface ObstacleMap {
  /** Store a sighting; merge it into a nearby obstacle of the same kind or create one. */
  reportSighting(s: ObstacleSighting): Promise<{ obstacleId: string; merged: boolean }>;

  /** Obstacles within `radiusM` of a point, nearest first. Community "Near me". */
  obstaclesNear(center: LatLng, radiusM: number): Promise<MappedObstacle[]>;

  /** Obstacles inside a box. For drawing a map view. */
  obstaclesInBounds(bounds: Bounds): Promise<MappedObstacle[]>;

  /**
   * Obstacles within `corridorM` of a walking route, in the order you meet them, with
   * the distance along the route. Step 5 compares routes with this; step 6 warns from it.
   */
  obstaclesAlongRoute(route: LatLng[], corridorM: number):
    Promise<{ obstacle: MappedObstacle; alongM: number }[]>;

  /** A walker passing by answers "Is it still there?". `false` from enough people resolves it. */
  confirm(obstacleId: string, stillThere: boolean, deviceId: string): Promise<void>;
}
```

Only `expired` and `resolved` obstacles are hidden from the queries by default. Unconfirmed ones are returned but marked, so the app can say "reported once" vs "confirmed".

## Rules (pure functions, unit-tested)

Put these in `src/lib/obstacle-map/rules.ts` as plain functions with no network or React Native imports, so both the fake and the real backend use the same logic and they can be tested under Node (see "Tests").

**Merging.** A new sighting joins an existing, not expired/resolved obstacle when the kind matches and it is within the merge radius; otherwise it creates a new obstacle. The merged location is the accuracy-weighted average of its sightings.

| Kind | Merge radius |
|---|---|
| construction, blocked-sidewalk | 25 m |
| overhead, pole, barrier, surface, other | 10 m |

**Confirmation.** `unconfirmed` → `confirmed` when **2 distinct devices** have reported it (sightings or `confirm(true)`). One phone walking past the same branch ten times is still one reporter.

**Expiry.** Each new sighting or `confirm(true)` pushes `expiresAt` forward:

| Kind | Lifetime after last sighting |
|---|---|
| blocked-sidewalk | 1 day |
| barrier, construction | 14 days |
| overhead, pole, surface, other | 60 days |
| any `unconfirmed` obstacle | at most 3 days unless confirmed |

**Resolving.** `resolved` when `confirm(false)` comes from 2 distinct devices more recently than the last sighting.

**Rejecting reports.** Drop sightings with `accuracyM > 30`, `confidence < 0.5`, or a `seenAt` more than 10 minutes in the future or 24 hours in the past.

These numbers are starting points; keep them as named constants in one place.

## Backend

Suggested: **Supabase** (Postgres with PostGIS for distance queries, a free tier, a JS client, row-level security). If you prefer Firebase, keep the same interface and rules.

- **Tables**: `obstacles` (the merged view, with a PostGIS `geography(Point)` column and a spatial index) and `sightings` (raw reports, each pointing at its obstacle).
- **Merge on the server**, in one Postgres function (RPC) `report_sighting(...)`, so two phones reporting at the same moment can't create duplicates.
- **Queries** as RPCs: `obstacles_near`, `obstacles_in_bounds`, `obstacles_along_route` (route as a LineString; `ST_DWithin` for the corridor, `ST_LineLocatePoint` for the distance along it).
- **Security**: anyone using the app can read obstacles; writes only through the RPCs; no direct table writes from the app (row-level security on).
- **Config**: `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY` in a gitignored `.env`; commit a `.env.example`. Never commit keys.
- **Migrations** in `supabase/migrations/`, so the database can be rebuilt from the repo.

**Privacy.** Store no photos, no names, no accounts. `deviceId` is a random id generated once per install (not the phone's hardware id) and is only used to count distinct reporters. Don't store a walker's full track; only the obstacle locations they report.

## App changes in this step

- `src/lib/obstacle-map/fake.ts`: in-memory `ObstacleMap` seeded with the current example alerts (Maple St low branch, Guadalupe St broken curb, Rio Grande St sidewalk closed, near UT Austin), used until the backend is ready and in tests.
- `src/lib/obstacle-map/supabase.ts`: the real `ObstacleMap`.
- `src/lib/obstacle-map/index.ts`: exports the one the app should use (real if the env vars are set, else fake).
- `src/app/community.tsx`: replace the hardcoded `nearbyAlerts` / `routeAlerts` with `obstaclesNear` (phone location via `expo-location`) and `obstaclesAlongRoute`. Keep the existing look and the screen-reader labels. Show when it was last seen and whether it is confirmed ("Low branch, Maple Street, confirmed, seen 12 minutes ago").
- `src/app/route-ready.tsx`: same, for the obstacle list along the chosen route (the route itself stays a placeholder until step 5).
- A small developer screen or button to file a **manual** report at your current location, so the whole loop (report on one phone, see it on another) can be tested without the camera.

Install packages with `npx expo install <package>` (it picks SDK 58 versions), read the SDK 58 docs before using an Expo API (see `AGENTS.md`), and run `npx tsc --noEmit` and `npx expo lint` before calling it done.

## Files: yours vs. ours

To merge cleanly, stay inside these, and talk to us before changing anything else:

| Yours | Ours (avoid editing) |
|---|---|
| `src/lib/obstacle-map/**` | `src/lib/veer.ts`, `src/hooks/use-veer.ts`, `src/app/veer-test.tsx` |
| `supabase/**`, `.env.example` | `computer-vision/**` |
| `src/app/community.tsx`, `src/app/route-ready.tsx` | `src/app/live-view.tsx`, `src/app/camera.tsx`, `src/hooks/use-strider-devices.ts` |
| a new dev/report screen under `src/app/` | `app.json` plugins we added (adding your own entry is fine) |

`package.json` and `package-lock.json` will both change; that conflict is expected and easy. Re-run `npx expo install` after merging.

## Tests

Run pure-logic tests with Node's built-in runner, the same way as `src/lib/veer.test.ts`:

```bash
node --experimental-strip-types --test src/lib/obstacle-map/rules.test.ts
```

Cover at least:

- two sightings 8 m apart, same kind → one obstacle; 15 m apart → two (for 10 m kinds)
- different kinds at the same spot → two obstacles
- same device reporting twice stays `unconfirmed`; a second device makes it `confirmed`
- expiry per kind, including the 3-day cap for unconfirmed
- two `confirm(false)` from different devices → `resolved`; a new sighting after that reopens it
- rejected reports (bad accuracy, low confidence, bad time)
- `obstaclesAlongRoute` returns obstacles in route order with sensible `alongM`, and skips ones outside the corridor

## Done when

- [ ] `ObstacleMap` interface, `rules.ts`, fake implementation, all with passing tests.
- [ ] Supabase project with migrations and the four RPCs; real implementation passes the same tests that make sense against a live database.
- [ ] Community tab and Route ready read real data, with screen-reader labels intact.
- [ ] Manual report: report on phone A, see it on phone B within a few seconds; second report from phone B marks it confirmed.
- [ ] No keys in git; `.env.example` documents the two variables.
- [ ] `npx tsc --noEmit` and `npx expo lint` pass.

## Questions to settle with us

1. Supabase or Firebase? (Supabase suggested.)
2. Should a walker be able to file a manual report by voice, or only the camera and a dev button for now?
3. How should the app word an unconfirmed obstacle when it is read aloud?
