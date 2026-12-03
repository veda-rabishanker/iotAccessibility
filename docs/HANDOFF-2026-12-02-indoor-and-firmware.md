# Handoff: indoor live-warning test, setup-page firmware on hardware (2026-12-02)

For Rohan, from Arnav. This picks up from your [`HANDOFF-2026-12-01-research-and-fixes.md`](HANDOFF-2026-12-01-research-and-fixes.md). [`HANDOFF.md`](HANDOFF.md) is still the main reference; section 4 item 7 is updated for the firmware.

**Short version:**
- **Two decisions** (your section 8 questions): models stay on the laptop for now, and spoken veer cues are temporary because the wrist vibration unit will replace them.
- **Indoor test of spoken live warnings (your step 1): done.** The first run was unusable: "Obstacle at head height" 37 times in 4 minutes, nothing for a chair walked into. After four fixes (`824352b`) it "works mostly, still not perfect but manageable".
- **Setup-page firmware (your step 2): flashed and tested, all 8 steps pass**, with two findings. A follow-up build fixing both is committed (`8ac1a20`) but **not flashed yet**.
- **Your CPU fix on my laptop (12 logical CPUs):** the mapping model reaches only 1.6 Hz with all three models running. Use `--map-only` (3.3 Hz) for mapping walks.
- **Outdoor walk (your step 3):** we went out as a team in the evening. Results aren't written up yet; I'll add them. One thing seen: the viewer stopped mid-walk (cause unknown) and had to be restarted.

---

## 1. Commits

| Commit | What | Tested how |
|---|---|---|
| `824352b` | Indoor false alarms: nearer-than-floor head check, nearest cue wins, say a depth cue once while the camera is still, live model names chair/table/door/stairs | Python 149 passing; indoor retest with the collar camera and phone |
| `8ac1a20` | Setup page: 2-minute search after a save, same-phone instructions on the "Saved" page, 200 page for the iPhone sign-in sheet, de-duplicated network list; docs | Compiles (1,078,513 bytes, 34%). **Not flashed** |

**After pulling, re-export the live model** (model files aren't in git; its word list changed from 18 to 22 classes):
```bash
cd computer-vision/tools
./.venv-export/Scripts/python.exe export_models.py --only walk
```
The viewer refuses a model whose prompt file doesn't match `vocab.py`, so an old `yoloe26n_walk.onnx` shows as "not exported". The mapping model (`yoloe26m_map.onnx`) is **unchanged** and needs no re-export.

## 2. Decisions

1. **No models on the phone for now.** Detection stays on the laptop (the viewer, map upload bridge and live cues). No dev build, Core ML or Apple Developer account work.
2. **Veer cue sound: leave it as is.** "Veering left/right" is a stand-in. The second part of Strider is a separate ESP32 driving a vibration motor on the wrist. It already works on the bench and will be tested later, and it becomes the veer output. Don't spend time on tones in the app.

## 3. CPU on my laptop (12 logical CPUs, plugged in)

Your recipe: each model in its own thread with `cpu_session`, live every 0.125 s, depth every 0.25 s, map every 0.5 s, random inputs, 20 s.

| Setup | Live YOLOE-26n | Depth | Map YOLOE-26m | CPU |
|---|---|---|---|---|
| All three, default (`cpus // 4` = 3 threads each) | 85 ms, 7.5 Hz | 210 ms, 3.8 Hz | 603 ms, **1.6 Hz** | 88% |
| All three, `STRIDER_ORT_THREADS=2` | 78 ms, 7.8 Hz | 196 ms, 4.0 Hz | 616 ms, **1.6 Hz** | **52%** |
| `--map-only` (6 threads) | — | — | 281 ms, **3.3 Hz** | 57% |

- `STRIDER_ORT_THREADS=2` gives the same rates for far less CPU. That's the headroom you want on battery, where Windows throttles. I ran full mode with it all day.
- 1.6 Hz is borderline for the sightings rule (3 detections over at least 1 s, gaps up to 2 s). **On machines like mine, mapping walks should use `--map-only`.**
- Maybe the default should be 2 threads when `cpus <= 12`? Your call; I didn't change `threads_per_session`.

## 4. Indoor test of spoken live warnings

**Setup:** viewer in full mode, app in **Depth perception** mode, camera held at chest height. I picked Depth perception because Crosswalk assistance and General guidance turn on crossing detection, which mutes most live cues mid-"crossing" if a route crossing is within 30 m. Live warnings run in any session; there's no way to start a session without planning a route, so I picked "Home to Class".

**First run (before the fixes).** I logged every cue the laptop published (`/api/cue` polled every 0.3 s, about 4 minutes):
- **37 × "Obstacle at head height."**, all from depth, including with the camera lying still on a desk, where it repeated every 4–5 s.
- 1 × "Person ahead. Pass on the right."
- **Nothing** for a chair walked straight into. Mirrors were missed (expected for any depth model).
- I also reported some false "Drop ahead".

**Causes:**
1. **Head height used 0.8 × the floor's closeness.** Depth Anything is relative, so `corridor.py` compares everything with the floor at the bottom of the frame, about 2 m ahead for a chest camera. 0.8× means anything within about 2.6 m, and indoors every wall and door is that close.
2. **Head height beat everything except approaching vehicles.** So the wall at head height hid the chair in front, and "path" was never reached.
3. **The chair had no word in the live model** (`WALK` had no indoor classes), so it relied entirely on depth.
4. **Nothing stopped a still camera repeating** the same depth cue every 4 s hold.

**Fixes (`824352b`):**

| File | Change |
|---|---|
| `corridor.py` | Head: `HEAD_RATIO` 0.8 → **1.3** (nearer than ~1.5 m). Path: `PATH_RATIO` 0.9 → **1.0**. Drop: a fall to **< 40%** (`DROP_RATIO` 0.5 → 0.6) across **4 of 5** strips (was 3 of 5). `CONFIRM_PASSES` 2 → **3** (~0.75 s at 4 Hz) |
| `policy.py` | Order: approaching → drop → **the nearest** of head height, named obstacle, or (with no named one) unnamed path. "Very near" beats "near"; ties go head > named > unnamed (`urgency()`). New `still` argument: a depth cue isn't repeated while the view is unchanged (`PolicyState.spoken_still`) |
| `pipeline.py` | `still` = mean absolute difference of 40×30 grey thumbnails since the last depth cue < `STILL_DIFF` (6.0 on 0–255; JPEG noise on a still ESP32 view is ~1) |
| `vocab.py` | `STREET_PROMPTS` (shared) + `INDOOR_PROMPTS` (live only): chair (rank 2), table (2), door (1, so named only when it's the only thing near), stairs (3). `MAP_PROMPTS` = street + pole wordings, unchanged |
| Tests | New: wall as near as the floor isn't head height; desk isn't head height; very near chair beats near head; very near path beats near head; drop beats a very near chair; a still camera hears a depth cue once; a new kind still gets through. 149 Python passing |

**Retest:** "Seems to work mostly, still not perfect but manageable." I didn't log the retest.

**Known limits:**
- **The desk edge reads as "Drop ahead".** To the camera it is a drop-off. With the still rule it's said once.
- **Mirrors and glass doors** read as open space to any monocular depth model.
- **All depth thresholds are still guesses.** Tune them on a recorded walk (your step 8). The phone side (`live-cues.ts`) is unchanged apart from its header comment.

## 5. Setup-page firmware on hardware

Flashed over COM3 with your firmware as the base and my usual `config.h` (arnav-phone). Your 8-step table from my walk-test handoff, section 3:

| # | Result |
|---|---|
| 1 Normal join with `config.h` | **Pass.** One scan, `KNOWN "arnav-phone"`, joined at the same IP; stream about 184 KB/s at VGA (10 fps) |
| 2 Hotspot off + RST → `Strider-CAM` | **Pass** (after fixing my serial reader, below) |
| 3 Setup page opens | **Partial.** The page works, and every address in Safari leads to it, but **the iPhone's automatic sign-in sheet didn't appear** |
| 4 Save a different hotspot | **Pass only after a workaround** (the same-phone trap, below) |
| 5 Page on the new network, Forget | **Pass** (`http://172.20.10.6/wifi` from Safari on the hotspot phone) |
| 6 Hotspot turned on late, no RST | **Pass:** the 20 s retry joined about 90 s after the phone left `Strider-CAM` |
| 7 5-character password refused | **Pass** |
| 8 Saved hotspots survive a reflash | Not run separately; it happens when the next build is flashed |

**The same-phone trap (main finding).** I renamed my iPhone to `arnav-test`, saved that from the setup page on the same phone, and the camera never found it. An iPhone **can't broadcast its hotspot while it's joined to a Wi-Fi network**. After the camera's restart the phone **auto-rejoined `Strider-CAM` within seconds**, and the 20 s retry deliberately pauses while a phone is joined. It joined only after I turned off Auto-Join for `Strider-CAM` and opened Personal Hotspot. A blind user will nearly always set up the camera with the same phone that provides the hotspot, so this has to work without that workaround.

**Fixes in `8ac1a20` (compiled, not flashed):**
- **NVS flag `fresh`**, set on save. The next boot keeps looking for a known hotspot every ~2 s for **2 minutes** (`FRESH_SEARCH_MS`) with **no** `Strider-CAM` on the air, so the phone has nothing to rejoin. After that, `Strider-CAM` returns as before.
- **The "Saved" page** now has steps: leave `Strider-CAM` (Settings → Wi-Fi), open Personal Hotspot and stay there.
- **Sign-in sheet:** unknown pages on `Strider-CAM` answer **200** with a small page that refreshes and links to `/wifi`, instead of a **302**. With the redirect the iPhone didn't open its sheet (a common iOS behaviour with ESP32 portals; untested whether this fixes it).
- **Network list:** each name once. Campus buildings show the same name for several access points.
- Retry success now prints `Mode: sta` / `IP:` like a boot join.

**To test after flashing (about 10 minutes):** step 8 first (are `arnav-phone`/saved entries still known?). Then hotspot off + RST, join `Strider-CAM`, and check that **the sign-in sheet opens by itself**. Save your own phone's hotspot, follow the "Saved" page, and check it joins **without** touching Auto-Join, well within 2 minutes. Also check a wrong password: about 2 minutes later `Strider-CAM` should come back.

**Serial gotcha (cost me a confusing 5 minutes):** in pyserial, after `open()` set **both** `dtr = False` and `rts = False`. I left `rts` asserted in a "don't reset" reader. That holds EN low, so the board sits in reset: dead, broadcasting nothing, and it looks like a firmware bug. Now in `HANDOFF.md` section 4 item 7.

## 6. Small things seen today

- **The viewer page says "Camera unreachable" when the *viewer* is down**, not the camera (`app.js` `refreshCue` failure → `setPill("offline")`). Mid-walk the viewer process had exited (no `server.py`, nothing on port 8080) while the camera was fine on the hotspot. Easy fix: a separate "Viewer not running" state. Not done. **Why it exited is unknown.** Possibly the laptop slept in the bag (the lid setting alone isn't enough; set "Make my device sleep after" to Never on battery), or a crash whose output was lost.
- **`npx expo start --clear` with the viewer running** crawled at about 0.1%/s (CPU contention). Plain `npx expo start` is fine.
- `package-lock.json` shows local changes after `npx expo start`. I didn't make them, and they're left out of every commit.

## 7. Next steps, in order

1. **Write up the outdoor walk** (me): directions, crossing timing, drift veer cues, back-to-back crossings, live warnings. It was evening, so camera results are weak by nature; lighting is noted.
2. **Flash `8ac1a20` and run the test in section 5.**
3. **Daylight mapping walk with `--map-only`**, then the same route again to hear "Pole ahead, on the left." Still never heard.
4. **Mount the camera** (chest strap + ~10° wedge). Still hand-held.
5. **Mapping counters on `/api/mapping`**, if the daylight walk still finds 0 (your step 6).
6. **"Viewer not running" state on the viewer page** (section 6).
7. Then your steps 7–9: crossing recorder, record/replay a walk, fine-tune a detector. Later, connect the wrist vibration unit as the veer output.
