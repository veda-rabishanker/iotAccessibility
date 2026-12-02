# Handoff: research, fixes and new features after the first walk (2026-12-01, evening)

For Arnav, from Rohan. This picks up where your [`HANDOFF-2026-12-01-walk-test.md`](HANDOFF-2026-12-01-walk-test.md) left off. Read [`HANDOFF.md`](HANDOFF.md) first (still the main reference; it is updated for everything below), then this file.

**Short version:**
- We did a research pass on both main features. The report is [`reports/Walking obstacle and veer detection.md`](../reports/Walking%20obstacle%20and%20veer%20detection.md), with source notes in `research_notes/`. Everything below follows from it.
- **Why your walk mapped 0 obstacles (most likely):** the three ONNX models were fighting over the CPU. Each session spun a thread per core. That is fixed now: the mapping model went from 1.1 Hz to 1.9 Hz, and CPU use from 94% to 29%. There is also a new `--map-only` mode.
- **Veer cues came too late:** veer now cues on **sideways drift (0.75 m)** instead of 12° of heading.
- **"Crossing ahead" came too early:** it now measures distance **along the route**, waits until 25 m, needs good GPS, and adds "At the crossing" when you stop at the kerb.
- **New: spoken turn-by-turn directions** ("In 30 metres, turn left onto Oak Street."), because the phone is in a pocket.
- **New: live camera warnings are spoken on the phone** ("Chair ahead. Pass on the right."). They need no GPS, so they work indoors.
- **Back-to-back crossings** (a corner, or a median) now work without stopping in between.
- **Nothing here has been tried on a real walk yet.** All of it is unit-tested, plus one end-to-end check of the live warnings against the real viewer with the laptop webcam.

---

## 1. Commits

| Commit | What |
|---|---|
| `7246339` | Research report + notes (`reports/`, `research_notes/`) |
| `304b0c0` | Veer on sideways drift; crossing announcer along the route; ONNX thread fix; `--map-only` |
| `38f4f7f` | Back-to-back crossings (announcer + chained start); router asked for turn instructions |
| `d3cc78c` | Spoken turn-by-turn directions; chaining wired into the app |
| `3dc7c4f` | Live camera warnings spoken on the phone |

Test counts at `3dc7c4f`: **JS 49 + 91**, **Python 142**, all passing. `tsc` and `expo lint` are clean. The commands are in `HANDOFF.md` section 3 (now including `src/lib/live-cues.test.ts`).

## 2. What the research said (the parts we acted on)

Full report: `reports/Walking obstacle and veer detection.md`. The short version:

- **Veer:** blind walkers leave a ~1.8 m crosswalk while their *average* heading error is only 5–9° (Kallie et al. 2007; Guth et al. 2017). A 12° trigger is therefore late by design, and a steady 8° drift never fires at all. Cue on **lateral offset** instead.
- **Crossing timing:** phone GPS downtown is off by 7–20 m, with about 2 s of lag. Measure distance along the route, gate on reported accuracy, and use **stopping at the kerb** as the "you're here" signal.
- **Mapped crossing bearing:** don't use it as the veer reference, because compass and pocket error turn into false drift. Useful only as a check before stepping off. (Not built.)
- **Obstacles:** the failure was most likely scheduling, not the model. Next, fine-tune one small fixed-class detector on your own camera frames; zero-shot open-vocabulary detection is weak on unusual footage. Use depth as the "something is in my path" safety net. Keep alerts few: extra alerts slowed walkers without reducing collisions.
- **Phone vs laptop:** stay on the laptop until a real walk confirms obstacles, then move to the iPhone. There, YOLO26n is about 5 ms and Depth Anything V2 Small about 31 ms on the Neural Engine. It needs a dev build and an Apple Developer account.
- **Cue style:** short tones or vibration beat speech for veer (speech takes ~1.5 s, and one study user turned the wrong way on "veer left"). **Not changed yet; it's a product decision** (section 8).

## 3. Obstacle detection: the CPU fix and `--map-only`

**Problem:** `pipeline.py` (live YOLOE-26n, 8 Hz), the depth loop (4 Hz) and `mapping.py` (YOLOE-26m, 2 Hz) each created an ONNX Runtime session with default options, so each one ran about a core's worth of *spinning* threads. Together they pinned the CPU.

**Fix:** `computer-vision/detector/ort_session.py`, with `cpu_session(path, threads)`. It caps `intra_op_num_threads`, sets `inter_op = 1` and turns off spinning (`session.intra_op.allow_spinning = 0`). The pipeline, depth and mapping all use it now. `threads_per_session()` gives `cpus // 4` (max 6) with three models running, or up to 12 for one model alone. Override it with the env var `STRIDER_ORT_THREADS`.

Measured on Rohan's laptop (24 logical CPUs), all three running together with random inputs, 20 s:

| | Defaults (before) | `cpu_session` (now) |
|---|---|---|
| Live YOLOE-26n | 127 ms, 6.5 Hz | 54 ms, 7.8 Hz |
| Depth Anything | 387 ms, 2.4 Hz | 165 ms, 3.8 Hz |
| Mapping YOLOE-26m | 849 ms, **1.1 Hz** | 361 ms, **1.9 Hz** |
| CPU | 94% | 29% |

`--map-only` (6 or 12 threads alone): 383 → 252 ms, **3.1 Hz**.

**Why it matters:** a sighting needs ≥3 detections over ≥1 s with gaps ≤2 s (`sightings.py`). At 1.1 Hz a passing pole rarely gets three. **Your laptop has a different core count, so please re-measure** with the script idea in section 7.

**`--map-only`:** `python viewer/server.py --lan --esp32 http://<ip> --map-only`
- skips the live detector and depth loops (`Pipeline.start(live=False)`)
- runs the mapping detector every 0.3 s (`MAP_ONLY_DETECT_PERIOD_S`) with the bigger thread share
- the viewer page shows **no video or cues**, and the phone gets **no live warnings** in this mode

**On a new machine:** `yoloe26m_map.onnx` isn't in git. Run `tools/.venv-export/Scripts/python.exe tools/export_models.py --only map` (about 1 minute; it downloads YOLOE-26m the first time).

## 4. Live camera warnings on the phone (new)

Before this, the laptop worked out live warnings but only showed them on its own web page. Now the phone speaks them.

- **Laptop:** unchanged logic. `detector/policy.py` picks **one** cue per moment by priority:
  1. an approaching car or bike (box growing, contact in <3 s)
  2. head height (depth)
  3. a drop (depth)
  4. a named obstacle in the path ("Pole ahead. Pass on the right." / "Path blocked.")
  5. anything in the path (depth: "Obstacle ahead.")

  It holds each one for 4 s and never says "clear". `GET /api/cue` now also returns `now` (the laptop's clock).
- **Phone:** `src/lib/live-cues.ts` (pure, tested) + `src/hooks/use-live-cues.ts`, used in `src/app/session.tsx`. The phone polls `/api/cue` every 400 ms and speaks each **new** cue once. It drops:
  - cues older than 1.5 s
  - the same warning again within 8 s
  - mid-crossing, everything except approaching vehicles and drops

  Urgent cues (approaching, drop, very near) interrupt other speech and buzz hard; the others buzz lightly.
- **The laptop address** comes from Metro's host (`bridgeUrl` in `sighting-bridge.ts`), the same as the upload bridge, or from `EXPO_PUBLIC_STRIDER_BRIDGE_URL`.
- **The session screen** shows "Camera warnings: on. Last: …" or "laptop not answering".
- **Checked end to end** with the real viewer and the laptop webcam: `/api/cue` returned "Person ahead. Pass on the right.", very near, live detector 56 ms, depth 170 ms. **Not yet heard through the phone.**

**Indoor test (no GPS needed):**
1. Run the viewer **without** `--map-only`.
2. Start any session in the app. Don't open Live view: the camera serves one stream at a time.
3. Hold the camera at chest height and walk toward things.

Expect:
- "Person ahead…" for people, bins and dogs (the only indoor-ish classes in `vocab.WALK`)
- "Obstacle ahead." for chairs, tables and walls (depth only; they're not in the word list)
- "Obstacle at head height." for shelves
- "Drop ahead. Stop." at a step down

Quickest check with no ESP32: run the viewer without `--esp32` (it uses the laptop webcam) and walk toward the laptop.

## 5. Veer detection: sideways drift

All in `src/lib/veer.ts`. Tests are in `src/lib/veer.test.ts` (44 with height and bridge).

**`DriftMonitor`** (used by `CrossingAssist`; the old `VeerMonitor` is only used by the veer test screen now):
- lateral offset `y += speed · dt · sin(heading − reference)`, in metres, positive = right
- **cue** when |y| ≥ **0.75 m** for 0.6 s, or at once past **1.2 m**
- **release** below 0.4 m
- **no repeat** while already turning back toward the line (≥5°); repeats every 3 s otherwise
- **speed:** GPS speed when the fix is ≤20 m and the value is 0.4–2.2 m/s, otherwise 1.0 m/s
- **reference:** the curb direction from standing still (no stride-twist bias). If the first 2.5 s of walking is >15° off it, the walker turned while stepping off, so it re-references to the walking direction.

| Case | Old 12°/1 s rule | Now |
|---|---|---|
| Steady 8° drift | never cues | cues at 0.75–1.0 m |
| 1°/s curve | cues late (>1 m off) | cues <1 m off |
| Straight 30 s with 18° stride twist | quiet | quiet (<0.2 m drift) |

**`CrossingAssist`** additions:
- **`crossingLengthM`:** the crossing ends with reason `'crossed'` after length + 2 m.
- **`chainNext` (back-to-back crossings):** if the app sets it, then after a crossing ends (`crossed` or `turned`) the next crossing starts **without a stop**. It waits until the walking direction is steady (two ~1.1 s halves within 6°) and locks on that direction. The flag is one-shot.
- The `start` event now has `chained: boolean`.

**In the app (`src/hooks/use-crossing-assist.ts`):**
- On each `start`, the hook works out which route crossing it is: the next one along the route if it's within 30 m, else the nearest kerb; for a chained start, the one after the last.
- It sets `crossingLengthM` from that crossing, and sets `chainNext` when the following crossing starts ≤20 m (`CHAIN_GAP_M`) after this one's far kerb.

**Known quirk:** if `chainNext` is set and the walker goes straight for a few metres before turning the corner, it can say "Crossing." once too early. The turn then ends that crossing ("turned"), and the next GPS fix re-arms the chain.

## 6. Crossing announcements and spoken directions

**`src/lib/routing/crossing-announce.ts`** (`CrossingAnnouncer`, replaces the old 30 m straight-line rule):
- **"Crossing ahead, with traffic lights."** when the kerb is ≤25 m ahead **along the route** and the fix is ≤15 m accurate.
- **"At the crossing, …"** when standing (from `CrossingAssist`) within max(10 m, 1.5 × accuracy) of the kerb. It works even if GPS was too poor for "ahead".
- Silent with a fix worse than 30 m or more than 40 m off the route.
- Back-to-back: after you've stood at a crossing and stepped onto it, the next crossing is the one tracked.
- Arming is unchanged (`ARM_RADIUS_M = 30` to either kerb).

**Turn-by-turn** (`src/lib/routing/turns.ts` + `src/hooks/use-turn-guide.ts`):
- `services.ts` now asks Valhalla for `directions_type: 'instructions'`. `parseValhalla` places each maneuver in metres along the route (`RouteManeuver`; `maneuvers?` on `RawRoute` / `PlannedRoute`).
- **On Start:** "Route: 850 metres, about 11 minutes. Walk east on … Then turn left onto …"
- **30 m before a turn:** "In 30 metres, turn left onto …" This is skipped when the turn is <15 m after the previous one.
- **Within 10 m:** the instruction itself, one per GPS fix.
- **Arrival:** "You have arrived at your destination."
- **Off route:** "You are off the route." after 2 fixes more than 25 m away, and "Back on the route." within 15 m.
- Silent with a fix worse than 25 m. Held during a crossing; a turn reached mid-crossing is said right after.
- **Routes planned before this change have no maneuvers.** Plan the route again after pulling.
- Valhalla often says "onto the walkway" where OSM has no street name. That's its wording, not a bug.

## 7. How to run (what's new)

```bash
# Laptop (computer-vision/)
python viewer/server.py --lan --esp32 http://<camera-ip>              # live warnings + mapping
python viewer/server.py --lan --esp32 http://<camera-ip> --map-only   # mapping walks only
curl localhost:8080/api/cue        # the live warning the phone will speak
curl localhost:8080/api/mapping    # map bridge status (unchanged)

# App (repo root): plain `npx expo start`, Expo Go, start a session
```

**Re-measuring the CPU on your laptop:** load each model with `cpu_session` in three threads, at 0.125 / 0.25 / 0.5 s periods, and time `session.run` for 20 s. Random inputs are fine: 1×3×640×640 for the detectors, 1×3×182×238 for depth. If the mapping model is still under 2 Hz, lower `STRIDER_ORT_THREADS` or use `--map-only`.

## 8. What's left, in order

**Test what's built (no code):**
1. **Indoor test** of live warnings (section 4). About 10 minutes.
2. **Flash and test the Wi-Fi setup-page firmware.** Still pending, from your walk-test handoff section 3.
3. **Outdoor walk** on a route with turns and a corner with two crossings. Check:
   - directions arrive on time
   - "Crossing ahead" and "At the crossing" are timed right
   - veer cues come **before** leaving the crosswalk
   - the second crossing starts by itself
   - live warnings are heard
4. **Mapping walk with `--map-only`**, then the same route again to hear "Pole ahead, on the left." (still never heard).

**Hardware:**

5. **Mount the camera:** a chest strap and a wedge tilted about 10° down. A hand-held camera breaks the several-frames-in-a-row confirmation.

**Code, best done with walk data:**

6. **Mapping counters** on `/api/mapping`: frames/s, raw boxes per class, candidates dropped and why. This is still the step that tells "never saw a pole" from "saw but never confirmed".
7. **A crossing recorder:** save sensor data and GPS during crossings, to tune the 0.75 m trigger on real data (the replay test in `veer.test.ts` is the place).
8. **Record a walk** (`tools/record.py`), replay it with `tools/try_sightings.py`, and tune thresholds on real ESP32 frames.
9. **Fine-tune a fixed-class detector** on 200–500 labelled frames from that recording, plus the Obstacle Dataset and SANPO (see the report).

**Decisions (ask Rohan):**

10. **Veer cue sound:** tones or vibration instead of "Veering left." Should it name the drift side or the way to correct?
11. **When to move models to the phone:** needs a dev build plus an Apple Developer account ($99/yr).

**Loose ends:**
- No rerouting when off the route; it only says so.
- The detector names no indoor objects.
- The pre-crossing check against the mapped crosswalk bearing (>20° off) isn't built.
- `computer-vision/detector/veer.py` (the camera version) still uses the old angle logic.

## 9. Gotchas

- **Re-plan routes after pulling**, or there are no spoken directions.
- **`--map-only` means no live warnings on the phone.** Use it only for mapping walks.
- **Live view and the viewer can't both have the camera stream.** Don't open Live view while the viewer runs.
- **The silent switch mutes all speech.** Vibration still works.
- **Several features speak:** directions, crossing announcements, veer cues, route warnings and live warnings. iOS queues them, but veer cues and urgent camera warnings call `Speech.stop()` first. If speech gets cluttered on a walk, that's the place to look.
- **Exported models aren't in git.** Run `export_models.py --only map` on each machine.
