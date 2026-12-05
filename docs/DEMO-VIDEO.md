# Strider demo video: script and recording notes

Checked against `main` at `dd84ac7` (2026-12-04). Screen names and on-screen text below are what the app actually shows.

## 1. Demo voice-over (Rohan; 0:30 slot, the full text reads ~35 s)

Split screen the whole time: **left = real street, right = phone screen recording.** No persona, nobody acts blind.

| Time | Left (real life) | Right (app) | Voice-over |
|---|---|---|---|
| 0:00–0:06 | Walker at the corner, collar camera on, phone in hand | **Home** ("Ready to walk?", "Camera connected") → tap **Choose destination**, pick the place | "Here's Strider on a real street. The collar camera connects to the app, and we pick where we're going." |
| 0:06–0:13 | Walker glancing at phone, then pocketing it | **Route preview**: route choices with minutes and alert count, alert list, tap **Start session** | "Strider plans walking routes, counts every crossing, and flags obstacles other users have reported, so you can take the route that avoids them." |
| 0:13–0:24 | Walker stops at the curb, starts crossing, drifts left on purpose, corrects | **Active session**: banner "Crossing ahead" → "At the curb" → "Crossing: watching your direction", veer arrow appears, then clears | "At the crosswalk, Strider tracks your direction. Drift off line and you'll feel a long-then-short vibration on the wrist telling you to turn back right. Once you're straight, it goes quiet." |
| 0:24–0:36 | Walker approaches a chair on the sidewalk and steps around it | Amber dot for the chair, then the toast **"Added to Route Alerts: Chair on the sidewalk"** | "On the sidewalk, the camera spots the chair in real time and warns: *chair ahead, keep right.* And because it's something that stays put, it's uploaded to the shared map, so the next person's route already knows it's there." |

The full text is ~95 words, about 35 s at a normal pace. To fit the 0:30 slot, drop "counts every crossing," and "Once you're straight, it goes quiet." (or let the video run 35 s).

**Facts behind each line**
- Route preview shows `12 min · 0.6 mi · 9 crossings`-style summaries, up to 3 route choices labelled like "Recommended" / "Goes around reported obstacles", and numbered alerts from the Supabase map.
- Veer: the phone's motion sensors (in the trouser pocket) measure sideways drift during a crossing, about 0.75 m off line triggers it. The wristband pattern names the **correction**: drifted left → "long, then short" = turn back right; drifted right → "short, then long" = turn back left. The phone also says "Veering left." and buzzes in the pocket.
- Obstacle: the live warning is spoken ("Chair ahead. Keep right."). Only things that stay put are filed on the map (chair, bench, bin, barrier, pole, hydrant, branch); people and vehicles never are.

## 2. Tech stack slide (Rohan; 0:15, ~50 words)

> "As for our tech stack, the app is built in React Native with Expo. An ESP32-CAM on the collar streams video over Wi-Fi to the phone, where a YOLOE model finds and names obstacles every frame. On the backend, Supabase holds the shared obstacle map that routes are planned around."

**Checked true:**
- **ESP32-CAM:** AI-Thinker ESP32-CAM, OV2640 sensor, 640×480 at ~10 fps over the phone's hotspot (`computer-vision/firmware/esp32_cam_stream`).
- **React Native (Expo):** Expo SDK 58, React Native 0.88 (`package.json`).
- **YOLOE:** YOLOE-26n, an open-vocabulary detector run as ONNX. It gives the named warnings ("Chair ahead. Keep right.") and the names the map filing relies on (chair, bin, pole...).
- **Depth Anything is left out on purpose:** it does run (Depth Anything V2 Small), but it only adds "Drop ahead", "High obstacle ahead" and "Obstacle ahead" for things without a name. None of those happen in the demo and the pitch never mentions drops. If a judge asks about curbs or drop-offs, that's the answer.
- **Supabase:** Postgres + PostGIS project holding the community obstacle map; the app reports and queries it through RPCs.

**Don't say:** "Python and OpenCV find the crosswalk lines" (in the old script). Veer comes from the phone's motion sensors, not from seeing crosswalk lines. Also the camera is on the **collar**, not the chest.

**Where the models run:** the 2026-12-04 demo build is set up to run the models **on the iPhone** (`EXPO_PUBLIC_STRIDER_LIVE_DETECTOR=phone`); the fallback is the laptop. The script says YOLOE runs "on the phone", so **the build used for the recording must have phone detection on** (session helper line names this phone, not the laptop). If the shoot falls back to the laptop, change the line to "...streams video over Wi-Fi, and a YOLOE model finds and names obstacles every frame."

## 3. Notes for the people recording

### Before you go out
- [ ] Phone: **silent switch OFF**, volume up (the silent switch mutes the spoken cues), Do Not Disturb on, brightness up.
- [ ] Release build with the Supabase values in `.env.local` (otherwise the chair goes on a fake on-phone map and nothing is really uploaded).
- [ ] Wristband: re-soldered and **felt** buzzing before the shoot (as of 2026-12-02 its patterns played but nothing had been felt yet). If it isn't working, change the veer line to: "...you'll feel a buzz from the phone in your pocket, and hear which way you've drifted."
- [ ] Camera in the case, cable in from the top, on a power bank (not a laptop USB port).
- [ ] A chair (or a trash bin) to put on the sidewalk past the crosswalk.
- [ ] Route preview may show alerts labelled "(demo)" (made-up alerts used when the map is empty). Either report a real obstacle on that route beforehand with **Report obstacle**, or build with `EXPO_PUBLIC_STRIDER_DEMO_OBSTACLES=0` and accept fewer alerts. Don't show "(demo)" text on camera.

### Location
- A quiet crosswalk with a signal, outdoors (GPS must be good: crossing help only turns on near the route's crossings, and map upload needs a fix better than 30 m).
- Plan the route from where you stand to a place across that street, so the first crossing on the route is the one you film.
- Sidewalk stretch just past the crosswalk for the chair.

### Crew
- **Camera operator:** films the walker. For the crossing, film from behind or high and to the side so the drift off the crosswalk line is visible. Then a close-up of the wristband for the buzz, and the chair approach from the side.
- **Phone:** start iOS screen recording (Control Centre, long-press, **Microphone on** so the app's voice is captured) before opening the app.
- **Spotter:** watches traffic. The drift only needs ~1 m; stay inside the crosswalk.

### Shooting
1. Start both recordings, then **clap once** in view of the camera, near the phone: the clap is in both audio tracks, so the editor can line them up.
2. Do the whole flow in one continuous take: Home → Choose destination → Route preview → Start session → pocket the phone → walk to the curb → **stand still ~2 s** at the curb (it locks your direction) → cross, drifting **left** on purpose → correct when it buzzes → keep walking to the chair → step around it.
3. Wait at least 5 s after the chair so the "Added to Route Alerts" toast is captured.
4. Do 3+ takes. Home and route preview can be re-shot separately if needed; the crossing and chair must be real.
5. Backup only: long-pressing the mascot during a session plays a scripted crosswalk + chair. It is **not live**: if you use any of it, the left side must not pretend to be the same moment.

### Editing
- 16:9 frame, two portrait panels side by side: street on the left, phone on the right.
- Caption the vibrations, since viewers can't feel them: **"Wrist: long–short = turn back right."**
- Zoom or highlight the toast "Added to Route Alerts: Chair on the sidewalk".
- Record the voice-over separately and lay it on top; keep the app's own speech ("Veering left.", "Chair ahead. Keep right.") audible underneath, ducked.
- Blur faces of passers-by and licence plates.

## 4. Other lines in the current pitch script to fix
- **Demo section:** the home screen now has two options (General guidance, Crosswalk assistance), not three; there is no "depth perception" mode. Distances are spoken in miles ("0.6 miles"), not kilometres.
- **Solution slide:** "A small camera clips to your chest" → "clips to your collar".
- **Tech stack, last line:** true as written: XIAO ESP32-C3 + DRV2605L haptic driver on the wrist, firmware written in Arduino.
