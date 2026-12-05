# Rebuild for the crosswalk fix (2026-12-05, demo day)

**Priya: one rebuild, about 10 minutes. No prebuild, no new files.**

## What to do (on the Mac, in the repo)

1. `git pull`
2. Plug in the demo iPhone.
3. `npx expo run:ios --device --configuration Release`

That's it. Don't run `npm install` or `prebuild`: no native modules or model files changed. Leave `.env.local` exactly as it was for your last build (the Supabase values and the detector setting), so everything else behaves the same as it did today.

## Check on the phone

1. Choose destination → **Littlefield Fountain** (from PCL).
2. The route preview should now count **2 crossings** (21st St, about 24 m, and South Mall, about 13 m). Before this fix it said 0.
3. Walking the route, the crossing banner shows near the crosswalk, and the veer arrow shows if you drift while crossing.

If it still says 0 crossings, the app on the phone is the old build: check that `git pull` brought in the commit "Find crosswalks on campus routes" and run step 3 again.

## What changed

- **Crosswalks were missing from routes (phone app).** After planning a route, the app asks the routing service (Valhalla) which stretches are crosswalks. It asked for an exact match of the route's edges, and on campus routes the service refused (`edge_walk algorithm failed`). The app treated that as "no crossings", so crossing help and the veer arrow never armed. It now asks with `walk_or_snap`, which tries the exact match first and falls back to map matching. Checked against the live service: PCL → Littlefield Fountain returns both crosswalks. (`src/lib/routing/services.ts`)
- **Fewer false warnings (laptop and phone detectors).** Warnings were given for anything near the walker, even when it was entirely to one side, so walking through campus gave "Person left. Keep right." or "Car door left." every few seconds (about 270 of the 307 warnings logged this morning). Now only things that reach into the middle of the path give a warning. Something ahead still gives "Chair ahead. Keep right."; people and vehicles closing in fast still warn as before. The laptop already runs this; the phone's on-device detector gets it with this rebuild. (`computer-vision/detector/policy.py`, `src/lib/detector/policy.ts`)

Tests: typecheck clean, lint has only the 2 known errors in `detector-runtime.ts`, 284 Node tests and 190 Python tests pass.
