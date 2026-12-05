# Strider handoff (as of 2026-12-01, `main` at the commit that added this file)

**LATEST REBUILD (2026-12-05, demo day): Priya, see [`HANDOFF-2026-12-05-crosswalk-fix.md`](HANDOFF-2026-12-05-crosswalk-fix.md).** Just `git pull` + `npx expo run:ios --device --configuration Release` (no prebuild): routes now find their crosswalks on campus, and side-of-path warnings are gone.

**REBUILD NEEDED (2026-12-04, evening): Priya, do this before the demo.** This push adds two native modules (`expo-speech-recognition` for "Speak a destination", `react-native-svg` for the icons), so reloading the old build is not enough: the app has to be rebuilt. On the Mac, in the repo:
1. `git pull` (your ONNX Runtime patch and bundle id `com.priya.strider` are kept).
2. `npm install`. It runs `patch-package` at the end; the output must include `onnxruntime-react-native@1.24.3 ✔`.
3. The model files must be in `computer-vision/detector/weights/` (gitignored, sent by Arnav): `yoloe26n_walk.onnx`, `yoloe26n_walk.json`, and since 2026-12-04 evening `depth_phone.onnx` (97 MB, the phone's depth model; made with `tools/export_depth.py`). With it, the phone matches the laptop: detector + depth ("Obstacle ahead", "High obstacle ahead", "Drop ahead") + looming ("Watch out, ahead"). After adding it, step 5 (prebuild) must run again; check `ios/Strider/depth_phone.onnx` exists.
4. `.env.local` in the repo root: the two Supabase values, plus `EXPO_PUBLIC_STRIDER_LIVE_DETECTOR=phone` (detection runs on the phone for the demo, no laptop).
5. `npx expo prebuild --platform ios --clean`, then check that `ios/Strider/yoloe26n_walk.onnx` exists.
6. Plug in the iPhone, then `npx expo run:ios --device --configuration Release` (the demo uses a release build: the JavaScript and the `.env.local` values are built into the app, so no Metro server is needed, and **every code change needs this step again**; `prebuild` only again when native modules or `app.json` plugins/permissions change).
7. Check on the phone:
   - Sign in with the passcode: the fourth digit signs in by itself.
   - Choose destination → Voice: the app asks for the microphone and speech recognition the first time (allow both), then listens, then the spoken place is searched. If it says "Speech needs the latest app build", step 5 or 6 did not run on this pull.
   - The search box text is spaced normally; Keyboard / Voice / Braille fit on one line; typing a place lists matching places by distance.
   - During a session: a red dot for each person and an amber dot for each obstacle in view, moving left/right with them; the veer arrow stays while drifting.

What changed in this push: sign-in and home redone from Shaurya's design (no battery, no depth), "Where to?" search with real place results (Photon), voice and braille destination entry, the feedback screen removed, design icons (SVG) instead of image icons, Route Alerts icons per obstacle kind, live tracking dots and a veer arrow that stays while drifting.

**Demo deploy (2026-12-04), building on a Mac:** detection runs on the laptop; the phone only polls it. The phone finds the laptop from the Metro server's address, so if you serve or build the app from a different Mac, put the laptop's hotspot address in your own `.env.local`: `EXPO_PUBLIC_STRIDER_BRIDGE_URL=http://<laptop ip>:8080` (it was `172.20.10.3` on the arnav-phone hotspot), plus the two Supabase values from Arnav (never commit `.env.local`). Laptop: `cd computer-vision && python viewer/server.py --lan --esp32 http://<camera ip>`. The viewer turns the camera picture 180 degrees on connect, for Rohan's case (cable in from the top); `STRIDER_FLIP=0` for a camera used without the case. Firmware with the flip saved on the camera (default on) compiles but is not flashed; the viewer's flip makes flashing optional for the demo.

**Demo features (2026-12-04):** during a session, a camera warning about something that stays put (chair, table, bench, bin, barrier, pole, hydrant, branch; never people or vehicles) is filed on the community map at the phone's GPS position, once per obstacle (`src/lib/session-reports.ts`, `src/hooks/use-session-reports.ts`), and "Added to Route Alerts: Chair on the sidewalk" shows under the mascot. It needs location on and a fix better than 30 m (outdoors), and the Supabase values in `.env.local` (without them it goes on a fake map on this phone only). A banner above the mascot shows the crossing state (Crossing ahead / At the curb / Crossing). Long-pressing the mascot plays the scripted demo: a crosswalk (ahead, curb, crossing, veer left, veer right, complete) and then a chair, which is filed on the map like a real warning.

**Latest: [`HANDOFF-2026-12-02-indoor-and-firmware.md`](HANDOFF-2026-12-02-indoor-and-firmware.md)**: team decisions (models stay on the laptop; the wrist vibration unit replaces spoken veer cues), the indoor live-warning test and its fixes (re-export the live model after pulling), the setup-page firmware tested on hardware plus an unflashed follow-up build, CPU numbers on a 12-thread laptop.

**Before that: [`HANDOFF-2026-12-01-research-and-fixes.md`](HANDOFF-2026-12-01-research-and-fixes.md)**: research on both features, the CPU fix behind the 0-obstacle walk, sideways-drift veer cues, crossing announcements along the route, spoken turn-by-turn directions, live camera warnings on the phone, and what's left. Before it: [`HANDOFF-2026-12-01-walk-test.md`](HANDOFF-2026-12-01-walk-test.md) (the first real walk, and the untested Wi-Fi setup-page firmware). Read both after this file.

Read this before working on Strider. It records what exists, what is tested and what is not, the measurements behind the decisions, the hardware gotchas, and what to do next. `CLAUDE.md` (shared) has the Expo SDK 58 rules: read versioned docs before using an API, `npx expo install`, lint + typecheck before done.

## 1. What Strider is

A walking aid for blind and low-vision people that **adds to the white cane, never replaces it**. Two main features:

1. **Veer detection while crossing a street.** Tells the walker "Veering left/right." if they drift off their direction mid-crossing.
2. **Obstacle detection and a shared map.** A collar camera spots obstacles that stay put (poles, bins, barriers, low branches, construction). They are uploaded with GPS to a community map; other users get **alternative routes** that avoid them and **warnings** as they approach ones on their route. Live warnings for the walker themself ("Pole ahead") are also wanted.

Hard rules from the original design: never say the path is clear, never give distances in feet or metres as guidance, never say a crossing is safe. Moving things (cars, bikes, people) are never put on the map.

## 2. Hardware and how the pieces talk

- **Collar camera:** AI-Thinker ESP32-CAM, **OV2640** sensor, 4 MB PSRAM. Firmware in `computer-vision/firmware/esp32_cam_stream/`. Joins the walker's **iPhone hotspot** (SSID/password in a gitignored `config.h`; copy `config.h.example`), or falls back to its own `Strider-CAM` hotspot (192.168.4.1, password `strider-cam`).
- **Demo enclosure:** [Micro-USB collar case, printable STLs and fit checks](../computer-vision/hardware/collar-case/README.md). Designed for the ESP32-CAM-MB adapter and an external power bank. Physical fit and the worn stream still need a test.
- **Phone (iPhone, Expo app):** finds the camera on the hotspot, shows the live view, runs veer detection from its own motion sensors, plans routes, talks to the Supabase map.
- **Laptop (Python, `computer-vision/`):** runs the detection models today (YOLOE + Depth Anything) on the camera stream, plus all evaluation tools. The phone can also run the live detector itself (2026-12-02, off by default, **not yet built or tried on an iPhone**; see "Live detection on the phone" in section 6).
- **Supabase:** project "Strider - Clip On" (ref `jsoqfbhmtjejjahkfidq`) holds the community map.

```
ESP32-CAM --Wi-Fi (iPhone hotspot)--> iPhone app (live view, veer, routing, map)
     \                                    |
      \--> laptop viewer/detectors        +--> Supabase (obstacle map RPCs)
                                          +--> Valhalla + Overpass (routing, crossings)
```

## 3. Running things

**App** (repo root):
```bash
npm install
npx expo start --tunnel          # scan the QR with Expo Go on the iPhone
npx tsc --noEmit && npx expo lint
```
Real map needs `.env.local` (gitignored, never commit): `EXPO_PUBLIC_SUPABASE_URL=https://jsoqfbhmtjejjahkfidq.supabase.co` and `EXPO_PUBLIC_SUPABASE_ANON_KEY=<publishable key, sb_publishable_...>` (Supabase dashboard > Project Settings > API Keys; never the secret/service_role key). Without it the app uses an in-memory fake map with example alerts. Restart Expo after changing it.

**JS tests** (Node's own runner, no Jest):
```bash
node --experimental-strip-types --test src/lib/veer.test.ts src/lib/height.test.ts src/lib/sighting-bridge.test.ts src/lib/live-cues.test.ts
node --experimental-strip-types --import ./src/lib/obstacle-map/test-resolve.mjs --test src/lib/obstacle-map/*.test.ts src/lib/routing/*.test.ts src/lib/session-indicators.test.ts src/lib/wrist-cues.test.ts
node --experimental-strip-types --import ./src/lib/obstacle-map/test-resolve.mjs --test src/lib/detector/*.test.ts
```
(`test-resolve.mjs` lets Node resolve the app's extensionless imports.) Counts: 51 + 104 + 91, all passing (2026-12-04).

**Python** (`computer-vision/`): `python -m pip install -r requirements.txt`, then `python -m pytest detector tools -q` (185 passing, 2026-12-04).

**Camera → map upload bridge** (laptop on the iPhone hotspot, ESP on a power bank):
```bash
cd computer-vision
python viewer/server.py --lan --esp32 http://<camera-ip>     # e.g. http://172.20.10.6
python viewer/server.py --lan --esp32 http://<camera-ip> --no-depth   # detector only: smoother, but no drop/head-height/unnamed-obstacle cues
```
`--lan` listens on the hotspot so the phone can send GPS (Windows asks to allow Python through the firewall: allow **Private networks**). `--esp32` starts on the collar stream instead of the webcam. The startup lines say whether uploads go to Supabase (needs `.env.local` at the repo root; the laptop reads the same file as the app) and which live detector is loaded (mapping uses its boxes; there is no separate mapping model and no `--map-only` any more). Then start a walking session in the app (loaded from this laptop's Metro, not `--tunnel`, or set `EXPO_PUBLIC_STRIDER_BRIDGE_URL`). Status: `GET http://localhost:8080/api/mapping`; every report and its upload result: `computer-vision/logs/sightings-<date>.jsonl`. Viewer: `python viewer/server.py` → http://127.0.0.1:8080 (see `computer-vision/README.md` and `viewer/README.md`). Model weights are gitignored; `detector/download_model.py` and `tools/export_models.py` (needs `tools/.venv-export` with Ultralytics) create them.

**Firmware:** Arduino CLI lives inside the Arduino IDE (not on PATH): `C:/Users/<you>/AppData/Local/Programs/Arduino IDE/resources/app/lib/backend/resources/arduino-cli.exe`. FQBN `esp32:esp32:esp32cam:PartitionScheme=huge_app`.
```bash
arduino-cli compile --fqbn esp32:esp32:esp32cam:PartitionScheme=huge_app --output-dir build .
arduino-cli upload -p COM8 --fqbn esp32:esp32:esp32cam:PartitionScheme=huge_app --input-dir build .
```
The ESP32-CAM-MB USB board auto-resets (no GPIO0 jumper). Only one program can hold the serial port: close the Arduino Serial Monitor before uploading. To read serial from Python: open the port, then set `dtr=False` and pulse `rts` True→False to reset into normal boot (setting both False *before* `open()` once left the board in download mode).

## 4. Camera facts that cost us hours (keep them)

All measured; details and tables in `computer-vision/firmware/README.md`.

1. **Power:** a laptop USB port starves it (3-6 fps, ~25 KB/s). Use a **5 V ≥1 A** phone charger or power bank (12-22 fps before the clock fix). A 470-1000 µF capacitor across 5V/GND at the board helps.
2. **Camera clock 8 MHz, not 20** (`XCLK_MHZ`): at 20 MHz the camera's clock jams the board's Wi-Fi (camera on ~12-25 KB/s, camera off ~1 MB/s). At 8 MHz: QVGA 9.6→19.9 fps, VGA 4.3→10 fps, 12→346 KB/s plain data. (Tip from Reddit; confirmed.)
3. **Frame size: VGA 640×480, quality 12 is the default.** Steady 10 fps; matches the detector's 640 px input. The OV2640's own timing steps the rate: QVGA 20, VGA 10, XGA/HD 5, SXGA 4, UXGA 2-3 fps (not Wi-Fi). QVGA is too small for the detector. Any size up to UXGA can be switched live: `/control?size=HD&quality=12`.
4. **Orientation:** upside-down frames wreck detection (a bottle: 0.01-0.11 upside down vs 0.46-0.85 upright). `/control?flip=1` rotates 180° in the sensor if a board must be mounted upside down. Default off.
5. **iOS and MJPEG:** iOS splits `multipart/x-mixed-replace` into separate responses, which stalls `fetch()` after one frame. The app requests `/stream?raw=1` (same bytes as `application/octet-stream`). A WebView reads it and posts JPEG frames to React Native; `expo-image` draws them (the WebView itself painted nothing on iOS).
6. **One viewer at a time:** the stream server serves one client. Close Safari tabs / the app's Live view before recording or measuring from the laptop.
7. **Joining the hotspot (setup-page firmware, hardware-tested 2026-12-02):** the camera joins hotspots saved from its setup page (newest first, up to 5), then `config.h`'s. With none in range it starts `Strider-CAM` (password `strider-cam`); open **http://192.168.4.1/wifi** in Safari (the iPhone's automatic sign-in sheet did not appear with the first build; the next build answers with a page instead of a redirect, untested). While nobody is joined to `Strider-CAM` it rescans every 20 s, so a hotspot turned on late is found without RST (seen: joined ~90 s after the phone left `Strider-CAM`). **Same-phone trap:** an iPhone cannot broadcast its hotspot while joined to `Strider-CAM`, and it auto-rejoins `Strider-CAM` after the camera restarts, so with the first build a hotspot saved from the same phone was never found until Auto-Join for `Strider-CAM` was turned off. The next build stays off the air and keeps looking for a just-saved hotspot for 2 minutes, and the "Saved" page tells the user to leave `Strider-CAM` and open Personal Hotspot (compiled, **not yet flashed**). iPhones still hide the hotspot unless the Personal Hotspot screen is open or something is connected; turn on Maximise Compatibility (2.4 GHz).
   - **Reading serial from Python:** after `open()`, set **both** `dtr = False` and `rts = False` (pulse `rts` True→False to reset). Leaving `rts` asserted holds the board in reset: it looks dead and broadcasts nothing.
8. **Routes:** port 80 `/status` (JSON incl. `sensor`, `xclk_mhz`, `flip`, `rssi`), `/control`; port 81 `/stream`, `/stream?raw=1`, `/speed` (1 MB throughput test; `?cam=off` stops the camera first).

## 5. Status of every part

| Part | Status | Where | Notes |
|---|---|---|---|
| Camera streaming | Done, measured | firmware | VGA 10 fps on a charger/power bank |
| Live camera view | Done, used on iPhone | `src/app/live-view.tsx` | "Camera X fps · shown Y fps" readout; phone draws 10 fps at VGA |
| Veer, manual test screen | **Tested by the user, "works good enough"** | `src/app/veer-test.tsx`, `src/hooks/use-veer.ts`, `src/lib/veer.ts` | Phone in trouser pocket |
| Veer, automatic start/stop | Built, **not tried on a phone** | `CrossingAssist` in `src/lib/veer.ts`, `src/hooks/use-crossing-assist.ts`, `src/app/session.tsx` | 23 tests incl. a replay of a real pocket walk |
| Veer arms only at route crossings | Built, **not tried on a phone** | `use-crossing-assist.ts` + routing | "Crossing ahead (with traffic lights)" 25 m before, along the route, only with a fix ≤15 m; "At the crossing" on stopping at the kerb (`src/lib/routing/crossing-announce.ts`) |
| Routing (alternatives, obstacle scoring, detours, crossings) | Built, live services checked from Node, **screens not tried on a phone** | `src/lib/routing/*`, `src/app/route-ready.tsx` | Valhalla + Overpass, keyless public servers |
| Community map (Supabase) | **Connected and verified live** | `src/lib/obstacle-map/*`, `supabase/migrations/*` | 6/6 live checks; see section 7 |
| Manual obstacle report | Built (by the map's author) | `src/app/report-obstacle.tsx` | Saves to Supabase when `.env.local` is set |
| Height onboarding | Built, **not tried on a phone** | `src/app/height.tsx`, `src/lib/height.ts`, `src/lib/profile.ts` | Asked once after sign-in; Camera > Your height |
| Camera → map sightings | Logic done + evaluated on dataset | `computer-vision/detector/sightings.py` | ~15/16 real on ADVIO with YOLOE-26m + pole prompts; now fed the live YOLOE-26n boxes (fewer poles, see section 6) |
| Upload bridge (phone GPS → laptop detector → Supabase) | Built, unit-tested, endpoints checked; **not tried on a walk** | `detector/mapping.py`, `detector/supabase_client.py`, `viewer/server.py`, `src/hooks/use-sighting-bridge.ts` | See "Upload bridge" below |
| Mapping model (YOLOE-26m + pole wordings) | **Disabled for now** (2026-12-02): still exportable (`tools/export_models.py --only map`, `vocab.MAP_PROMPTS`) but nothing loads it; `try_sightings.py --weights ... --min-confidence 0.2` can still try it | `detector/weights/yoloe26m_map.onnx` | Live warnings get the CPU to themselves |
| Warnings for mapped obstacles along a route | Built, unit-tested; **not tried on a phone** | `src/lib/routing/warnings.ts`, `src/hooks/use-route-warnings.ts` | ~30 m before, once each, with side |
| Automatic camera tilt | Done, evaluated | `computer-vision/detector/tilt.py` | 1.2-1.7° median error per minute on ADVIO |
| Live cane-level warnings | Laptop viewer only, thresholds untuned on the collar | `computer-vision/detector/pipeline.py`, `policy.py`, `corridor.py` | From before this work |
| Live detection on the phone | Built behind a switch (Camera > "Find obstacles on this phone", default off); tsc/lint/tests pass, TS decode matches Python on 12 ADVIO frames; **not built or run on an iPhone** | `src/lib/detector/*`, `src/hooks/detector-runtime.ts`, `src/hooks/use-on-device-cues.ts`, `plugins/with-detector-model.js` | Needs a development build (Mac + Xcode); no depth model |
| Battery / device status | Placeholder | `src/app/home.tsx` | "battery 82%" is fake |
| Cue preferences | UI only | `src/app/cue-preferences.tsx` | Not wired into how cues are delivered |
| Route ready map drawing | Decorative | `src/app/route-ready.tsx` | Routes and numbers are real; the picture is not |

## 6. How each feature works, and why it is built that way

### Veer detection (phone, `src/lib/veer.ts`)
- **Why the phone and not the camera:** camera-only veer (frame-to-frame heading, `computer-vision/detector/veer.py`) caught 73-83% of veers with 1.9-3.5 false alerts per 2 min on ADVIO (`tools/eval_veer.py`); the phone gyroscope scored 100% / 0-1.2. A false "veering right" mid-street is dangerous, so the phone leads; the camera code stays as a future cross-check.
- `HeadingTracker`: gyroscope turn rate about gravity (accelerometer low-pass), so any pocket tilt works; heading in degrees, **positive = turned right**.
- `VeerMonitor`: smooths over ~2 strides (trouser-pocket thigh twist), cues past **12°** for **1 s**, repeats every 2.5 s, resets within 6°. Still used by the veer test screen only.
- `DriftMonitor` (used by `CrossingAssist` since 2026-12-01): cues on **sideways distance**, not angle: `sum(speed·dt·sin(heading − reference))`, cue at **0.75 m** held 0.6 s or at once past **1.2 m**, released under 0.4 m, no repeat while already turning back ≥5°, repeats every 3 s. Speed is GPS speed when the fix is ≤20 m and it looks like walking, else 1.0 m/s. Reference = curb direction, unless the first 2.5 s of walking is >15° off it (turned while stepping off). Why: blind walkers leave a 1.8 m crosswalk with only 5–9° average heading error, so the 12° rule fired late and a steady 8° drift never fired (see `reports/Walking obstacle and veer detection.md`).
- `SettleDetector`: locks the direction once the phone has been **still for 1 s**. A fixed 3 s delay failed on a real phone: pocketing took 4.3 s and the lock averaged it in ("veering left" while standing). That real walk is replayed in the tests.
- `CrossingAssist` (no button): stand still 1.5 s → armed; keeps the latest still second as the direction (re-aligning at the curb counts); walk off → "Crossing."; slow drift → cue; a quick turn (>22° in 1.5 s) is deliberate, no cue; ends on turning ≥45°, stopping 1 s, 30 s, or walking the crossing's length + 2 m (length from the route). **Back-to-back crossings:** when the next route crossing starts within 20 m of this one's far kerb (a corner, a median), the app sets `chainNext`; after this crossing ends, the next starts without a stop once the walking direction is steady (two strides agreeing within 6°), locked on that direction.
- **Live camera warnings on the phone** (`src/lib/live-cues.ts`, `src/hooks/use-live-cues.ts`, 2026-12-01): during a session the phone polls the laptop's `GET /api/cue` every 400 ms and speaks each NEW cue once (the laptop's policy picks one cue by priority and holds it 4 s; the reply now carries the laptop clock `now`). Dropped: cues older than 1.5 s, the same warning within 8 s, and mid-crossing anything but an approaching vehicle or a drop. Urgent cues interrupt speech and buzz hard. No GPS needed, so it works indoors. Always on now that `--map-only` is gone (the map bridge reuses the live detector).
- **Spoken directions** (`src/lib/routing/turns.ts`, `src/hooks/use-turn-guide.ts`): Valhalla is asked for `directions_type: 'instructions'`; each maneuver is placed in metres along the route. On Start: "Route: 850 metres, about 11 minutes. Walk east on …". Then "In 30 metres, turn left onto …", the instruction itself within 10 m, arrival, and "You are off the route." / "Back on the route." (25 m / 15 m). Silent with a fix worse than 25 m, and held during a crossing (said after it). Routes planned before this change have no maneuvers, so plan the route again. With a route, `armed` is set from GPS: only within 30 m of one of the route's crossings.
- Cues are spoken (`expo-speech`; **muted by the iPhone silent switch**) and buzzed (`expo-haptics`; left one long, right two short).

### Routing (`src/lib/routing/`)
- `services.ts`: **Valhalla** public server (`valhalla1.openstreetmap.de`, pedestrian costing) for the route + 2 alternatives and `exclude_polygons` detours; Valhalla `trace_attributes` for which stretches are crosswalks (`pedestrian_crossing` edges → kerb, far kerb, width, bearing); **Overpass** (3 mirrors at once, 5 s cap) only to mark traffic lights. Overpass's free servers are often busy; that's why crossings come from Valhalla. Requests carry a generic `User-Agent` (Overpass returns 406 without one).
- `plan.ts`: score = length + per-obstacle penalty (construction 300 m, overhead 250, blocked sidewalk 200, surface 150, barrier 120, other 100, pole 60; unconfirmed half). If every route has obstacles, ask again avoiding ~24 m squares around them. Labels: Recommended / No reported obstacles / Fewest obstacles / Shortest / Goes around reported obstacles.
- `hooks.ts`: saved routes ("Home to Class", "Home to Bus stop") use fixed campus endpoints; anything typed is geocoded on the phone (`expo-location`, nearest match, ≤20 km) and routed from the current location. `active-route.ts` hands the chosen route to the session.
- Live check near UT: 2 routes in ~3 s, 9 crossings each (9-27 m wide), 5 with traffic lights.
- **Production caveat:** both servers are community-run with fair-use policies (the Valhalla server says not for production). A launch needs our own server or a paid plan. They receive the walk's start and end points.

### Camera → map sightings (`computer-vision/detector/sightings.py`)
- Maps only static classes (pole, hydrant→pole, barrier, bin→blocked-sidewalk, branch→overhead); never movers or benches.
- The open-vocabulary detector scores real bollards only 0.15-0.6 and flickers, so mapping keeps boxes ≥0.2 and confirms by repetition: ≥3 hits over ≥1 s, mean ≥0.25, best ≥0.3, gaps up to 2 s.
- Placement: bearing from the box centre and lens `fx`; distance from where the box meets the ground (camera height + tilt). Reports only once a view is close enough to place (≤8 m, nearest view by lowest box bottom). Dedupe 10 m / 120 s locally (the map merges within 10 m anyway).
- Output dicts match the app's `ObstacleSighting` exactly (camelCase), ready for `reportSighting`.
- **Detector choice for mapping:** on 72 hand-labelled ADVIO frames, YOLOE-26n with today's prompts found poles in 1/12 pole frames; **YOLOE-26m with extra pole wordings** ("metal bollard", "street post", "lamp post", "sign pole", "short post", "parking meter") found 10/12 with 3 false of 53, ~226 ms/frame on a laptop CPU. A 6.4 min street walk then gave 16 reports, ~15 real.
- **The 26m model is disabled for now (2026-12-02):** live obstacle warnings get the laptop CPU to themselves, so mapping no longer runs a model; it uses the live YOLOE-26n detections (see "Upload bridge"). Expect poles to be found much less often (the 1/12 vs 10/12 above), and only boxes the live decode keeps (score ≥ 0.45, `yolo.CONFIDENCE_MIN`, vs the 0.2 the mapping model was decoded at). The export (`--only map`) and `vocab.MAP_PROMPTS` are kept for when it comes back.
- Geometry (`CameraGeometry`): default VGA (640×480, fx 614), height 1.3 m, tilt 10° until known. `for_frame()` scales fx with frame width; `with_pose()` applies height/tilt; `SightingReporter.update(frame_size=...)` follows the frame size.

### Upload bridge (until models run on the phone)
- **Phone** (`use-walk-fix.ts` → `use-sighting-bridge.ts`, pure parts in `src/lib/sighting-bridge.ts`): during an active session, POSTs `{lat, lng, accuracyM, courseDeg, speedMps, deviceId, bodyHeightM}` to `http://<laptop>:8080/api/fix` about once a second. The laptop address is the Metro host the app was loaded from (`Constants.expoConfig.hostUri`), or `EXPO_PUBLIC_STRIDER_BRIDGE_URL`. Fire-and-forget: a missing laptop only shows on the session screen's helper line ("Map camera: …").
- **Heading is GPS course, not the compass:** the phone is in a pocket, so its compass says nothing about where the collar faces. The laptop uses the phone's course when moving ≥0.5 m/s, else the direction between fixes ≥3 m apart in the last 10 s, else the last walking direction.
- **Laptop** (`detector/mapping.py`): only while fixes are fresh (≤3 s), takes the newest frame up to 5×/s for `TiltEstimator` and feeds every new **live detector result** (`Pipeline.recent_detections()`: the last 10 results' boxes, frame size, sequence number and time, published by the live loop without copying the frame) to `SightingReporter` with the fix, the phone's device id and camera height from body height. Each result is used once (by sequence number); results older than 1 s are skipped. It runs no model of its own, so mapping needs the live detector running (no `--map-only`; `--no-depth` still works). Same class filter, multi-frame gates and placement as before, but the boxes come from the live decode (floor 0.45, not 0.2). `/api/mapping`'s `detector` names the live detector's weights. Reports go to a retrying upload queue (network failures stay queued; map rejections are dropped and counted) and to `logs/sightings-<date>.jsonl`.
- **Confidence scale:** the map rejects confidence < 0.5 (it means "how sure is this report"). The detector's raw scores for real poles are 0.15-0.6, so a report that passed the multi-frame gates is sent as `0.5 + (mean score − 0.25)`, capped at 1 (`sightings.map_confidence`). Before this, most camera reports would have been rejected.
- **Upload:** `supabase_client.report_sighting` calls the same public `report_sighting` RPC with the same arguments as the app (`rpc_args` mirrors `supabase.ts`); key from the repo's `.env.local`; refuses an `sb_secret_` key.

### Live detection on the phone (2026-12-02, untested on a device; off by default)
- **Team decision (2026-12-02, later): the demo runs the models on the laptop.** Nobody has easy access to a Mac for the iOS development build, so the app runs in Expo Go and `strider.liveDetector` defaults to `laptop` again. The phone path below stays built and tested in Node, ready if a Mac turns up. The laptop pipeline has the same tracker and speech changes (checked by streaming an ADVIO walk through a fake ESP32 into `viewer/server.py`: no errors, "Vehicle approaching, right." and "Person approaching." spoken).
- **Demo plan built (2026-12-02):** the phone runs everything the laptop's live path does:
  - **Depth on the phone:** `depth_phone.onnx`, Depth Anything V2 Small re-exported by `computer-vision/tools/export_depth.py` for Core ML: opset 20 (native Gelu), fixed 1×3×182×238 input, Shape/Gather folded away, only standard operators, one file (97 MB). Matches PyTorch to 1.8e-6, and the laptop model on ADVIO frames (correlation 1.0000, same corridor finding 39/39). Run every 250 ms; `src/lib/detector/corridor.ts` mirrors `corridor.py` (300/300 identical findings on real ADVIO depth maps). Optional: a build without it warns from the detector alone. **Core ML speed on an iPhone is not measured yet.**
  - **Tracker** (`tracker.ts`/`tracker.py`, `motion.ts`/`motion.py`): frames already seen are skipped; the camera's own shift is estimated from 64×48 grey thumbnails (median error 7-8 px vs optical flow on ADVIO, 0.6 ms) and applied to tracks before matching; 0.2-0.45 boxes continue but never start tracks. ADVIO: detections inside a confirmed track 0.12→0.63 (static), 0.18→0.48 (movers). A unit test checks a person walking at a camera swaying 30 px every frame is announced as approaching (and is not without the shift).
  - **Shorter speech:** "Person approaching." / "Car approaching, left.", "Chair ahead. Keep right.", "Person left. Keep right.", "High obstacle ahead.", "Obstacle ahead.", "Drop ahead. Stop.", "Path blocked." Urgent cues interrupt speech and buzz hard (unchanged).
  - **Test screen:** Camera → Detection preview (now "Detection test"): tracks with ids, hits and seconds-to-contact, weak boxes, depth heatmap and corridor lines, per-stage ms and frames/s, the last 8 spoken warnings, switches for speech/depth/overlay, and a Test alert button. Demo check steps in [`IPHONE-BUILD.md`](IPHONE-BUILD.md) section 7.
  - **YOLOE-26m was not adopted** for live use: it finds more poles but costs speed for everything else.
- **Why:** cut latency. Laptop path: ESP32 → Wi-Fi → laptop CPU → Wi-Fi → phone. Phone path: ESP32 → Wi-Fi → phone's Neural Engine.
- **Team decision conflict:** `HANDOFF-2026-12-02-indoor-and-firmware.md` decision #1 said "no models on the phone for now". This was built on request anyway and is off by default; confirm with the team.
- **Runtime:** `onnxruntime-react-native` with the Core ML execution provider runs the same `yoloe26n_walk.onnx` as the laptop (no conversion); falls back to CPU if Core ML refuses it. `@shopify/react-native-skia` decodes the JPEG and letterboxes to 640×640 natively; one JS pass makes the float tensor (1.6 ms in Node; time on Hermes unknown).
- **Logic:** `src/lib/detector/` mirrors `yolo.py`, `vocab.py`, `quality.py`, `tracker.py`, `policy.py` (depth always null), `hold_memory.py` and the `--no-depth` steps of the pipeline. **Any change to `vocab.py` must be mirrored in `vocab.ts`**; a prompt-file mismatch falls back to the laptop.
- **Frames:** a hidden 2×2 WebView (`src/components/camera-frame-source.tsx`) reads the ESP32 stream; only the newest frame is used, at most every 125 ms. WKWebView may throttle a hidden view: first suspect if the rate is bad.
- **Switch:** AsyncStorage `strider.liveDetector` = `laptop` (default) or `phone`; `EXPO_PUBLIC_STRIDER_LIVE_DETECTOR=phone` changes the default. Falls back to the laptop when: not iOS, model missing, prompt mismatch, Expo Go, session creation fails, or 5 failures in a row.
- **One stream viewer:** in phone mode the laptop gets no frames, so no map uploads (mapping reuses the laptop's live boxes). Mapping walks stay in laptop mode.
- **Build on a Mac:** full step-by-step guide in [`docs/IPHONE-BUILD.md`](IPHONE-BUILD.md). Short version: `npm install`; copy `yoloe26n_walk.onnx` + `.json` into `computer-vision/detector/weights/` (gitignored) or export them (`tools/export_models.py --only walk`); `npx expo prebuild --platform ios --clean` (check `ios/Strider/yoloe26n_walk.onnx` exists; re-run after every re-export); `npx expo run:ios --device` (personal team signing is fine); `npx expo start`. Session helper line should read "this phone, Core ML … ms per frame". If `pod install` reports a duplicate ONNX Runtime dependency, drop `"onnxruntime-react-native"` from `app.json` plugins.

### Route obstacle warnings (`src/lib/routing/warnings.ts`)
- `RouteWarner` starts from the obstacles found at planning (`route.obstacles`), refreshed with `obstaclesAlongRoute` every 60 s so new camera reports show up mid-walk.
- Each GPS fix: progress along the route (`locateOnRoute`); an obstacle ≤30 m ahead is spoken once ("Low branch ahead, on the right."), side from the route segment nearest it (≤3 m from the line = "ahead"). Never announced once ≥10 m behind; quiet with a fix worse than 30 m or more than 40 m off the route; held while a crossing is in progress so veer cues are heard.

### Height and tilt (no user calibration)
- Height: asked once after sign-in (`src/app/height.tsx`, spoken question; typed, keyboard-dictated, or Taller/Shorter by the inch). `src/lib/height.ts` parses "5'9", "5 foot 9", "five foot nine", "175 cm", "1.75", "69 inches"… Collar height = **0.72 × body height** (same ratio in `tilt.py`'s `camera_height_from_body_height`). Stored on the phone (`src/lib/profile.ts`, AsyncStorage). Not yet sent anywhere: the upload bridge should carry it.
- Tilt: `tilt.py`'s `TiltEstimator` reads it from walking (essential-matrix travel direction vs viewing direction; median over walking frames; standing still skipped). `tools/eval_tilt.py` on ADVIO: 1.2-1.7° median, 3.4° worst per minute. `tools/try_sightings.py --auto-tilt --body-height 1.75` runs the mapping chain the way the app will.
- The lens (`fx`) and the mount angle are fixed per hardware design; measure once per collar/mount design with objects at 2/4/6 m (not a user step).

## 7. Supabase

- Project "Strider - Clip On", ref `jsoqfbhmtjejjahkfidq`, Postgres 17, PostGIS. Tables `obstacles`, `sightings`, `obstacle_reporters`, `obstacle_denials`, RLS on all; the app has no direct table access. Public RPCs (SECURITY DEFINER, `search_path=''`, validated): `report_sighting`, `confirm_obstacle`, `obstacles_near`, `obstacles_in_bounds`, `obstacles_along_route`. Supabase's advisor warns that anon can execute those five; that is the intended no-accounts design (revisit if accounts are added).
- Migrations in `supabase/migrations/` are applied **by hand in the SQL editor**; the project's migration history is empty. If you switch to `supabase db push`, register the two existing versions first or it will try to re-run them.
  - `20261130000000_community_obstacle_map.sql`: the schema.
  - `20261201000000_cap_sighting_time_at_server_clock.sql`: `last_seen` now uses `least(p_seen_at, now())`. Before, a phone clock running fast (reports may be ≤10 min ahead) made obstacles unresolvable and expire late; found live with a laptop 4.5 s fast. Mirrored in `applySighting` in `src/lib/obstacle-map/rules.ts`. **Applied to the live project.**
- The 18 obstacles / 22 sightings in the project are the map author's **test data, placed in the mid-Atlantic** (≈12.4°N 35.1°W) on purpose. Leave them unless the map's author says otherwise.
- End-to-end check used during setup (all 6 pass): report → second phone merges → confirmed → found near → found along a route → bad GPS rejected → two "gone" reports resolve it. Test rows used device ids `claude-check-*` and were deleted afterwards.

## 8. Data and evaluation tools (`computer-vision/`)

- `datasets/` and `recordings/` are gitignored. ADVIO (Aalto, ECCV 2018, **CC BY-NC 4.0**, non-commercial) sequences 22-23 (urban walks with ground-truth pose) were downloaded from Zenodo into `datasets/advio/`.
- `tools/advio_to_esp.py`: ESP-like clips (320×240 or `--width 640`, `--fps`) with true `heading_deg` and `pitch_down_deg` per frame.
- `tools/eval_veer.py`: camera-veer scoring (pass/fail zones: ≥18° for 1 s must cue within 3 s; a cue within 6° is a false alert).
- `tools/eval_tilt.py`: tilt estimate vs truth per minute.
- `tools/try_sightings.py`: detection → sightings over a clip with GPS; writes `reports*.json/.jpg` showing the view that placed each report; `--weights`, `--min-confidence`, `--auto-tilt`, `--body-height`. Defaults mirror the viewer's bridge (live YOLOE-26n, live decode floor 0.45); the old mapping setup is `--weights detector/weights/yoloe26m_map.onnx --min-confidence 0.2`.
- `tools/record.py`: record the live camera stream (raw JPEGs + times) for real-walk tests.

## 9. What to do next (in order)

0. **Decided (2026-12-02): the camera stays the ESP32 collar** (lighter than a chest-worn phone), and **the final product runs on the phone with no laptop.** The laptop is a test bench only. Existing systems ([`reports/Phone obstacle detection prior art.md`](../reports/Phone%20obstacle%20detection%20prior%20art.md)) wear the phone on the chest; Strider takes their lessons, not their hardware.
   - **Whichever camera:** put **geometry first** (something in the path, at this height) and object names second. On 10 min of outdoor footage the live detector produced only 75 static-obstacle boxes, while all 5 depth cues were real obstacles it had missed.
   - **Tracker fixes** (phone `src/lib/detector/tracker.ts` first, Python mirrored for replay): skip frames already seen; correct for camera turning before the 30% overlap test (a shift estimate from small greyscale thumbnails, since the ESP32-CAM has no motion sensor); let 0.2–0.45 boxes continue, but never start, a track (ByteTrack). Replayed on ADVIO, detections in a confirmed track rose from 0.12 to 0.63 (static obstacles) and from 0.18 to 0.48 (people and vehicles); optical flow would give 0.65 / 0.52, not worth its cost. **Built in both, see section 6.**
1. **Real-walk test of what's untested** (phone only, no ESP): Crosswalk assistance → pick a route → Start session, phone in a trouser pocket, cross a few streets. Check "Crossing ahead" near crossings, "Crossing." on stepping off, veer cues, silence on sidewalks. Also try the height question after a fresh sign-in.
2. **Record a collar walk** past poles/bins/cones/signs: ESP on a **power bank** (laptop USB is too weak), laptop in a backpack on the hotspot running `tools/record.py`; then `tools/try_sightings.py --auto-tilt --body-height <m>` on it. First real-footage check of mapping.
3. ~~Upload bridge~~, ~~"Obstacle ahead" warnings~~, ~~YOLOE-26m mapping model~~: built (see section 6; the 26m model is disabled for now and mapping uses the live boxes). **Try them on a walk:** viewer with `--lan --esp32`, session with a route, phone in pocket; check the helper line says "Map camera: N found, N uploaded", the jsonl log, and that a pole you walked past shows up in Community. Walk the same route again (or have a second phone) to hear "… ahead, on the …".
4. **Live detection on the phone: first build on a Mac** ([`IPHONE-BUILD.md`](IPHONE-BUILD.md), including `tools/export_depth.py`). On the Detection test screen check Core ML vs CPU for both models, ms per stage, frames/s, that the hidden WebView keeps streaming, and run the demo check (person walking at you → "Person approaching." 2-3 m out). If depth is slow (over ~150 ms), switch it off on that screen and report the number.
   - **Then tune on the demo route:** pick a route with a few people, a chair or bin, a pole and a step; walk it with the laptop recording (`tools/record.py`), replay it through the Python pipeline (same logic as the phone) and adjust `corridor.py` thresholds; mirror any change in `corridor.ts`.
5. Smaller loose ends: "Class to Library" in Navigate isn't a real saved route; `expo-doctor` reports 13 packages a few patches behind SDK 58 (pre-existing); cue preferences not wired; battery is fake.
6. **Later: camera Wi-Fi setup over Bluetooth**, so the phone never joins `Strider-CAM` and the same-phone trap goes away. Planned in [`superpowers/specs/2026-12-02-ble-camera-setup.md`](superpowers/specs/2026-12-02-ble-camera-setup.md); not scheduled. Needs the development build for the app side; the firmware can be tried earlier with Espressif's own app.
## 10. Conventions used so far

- Commit messages explain *why* and include measurements; work lands on `main` (fast-forward) once tests pass.
- Pure logic lives in `src/lib/*` (no React Native imports) with Node tests next to it; hooks in `src/hooks/`; screens in `src/app/` (Expo Router).
- Every new screen: screen-reader labels and hints, `allowFontScaling`, 56 px minimum touch targets, speech for anything the walker must hear.
- Never commit `.env.local`, `config.h`, `datasets/`, `recordings/`, or model weights.
