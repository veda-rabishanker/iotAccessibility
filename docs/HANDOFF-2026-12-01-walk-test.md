# Handoff: first real walk test (2026-12-01)

For Rohan, from Arnav. Read this together with [`HANDOFF.md`](HANDOFF.md), which is still the main reference. This file covers what changed since your handoff, what happened on the first real walk with the collar camera, what is broken or unknown, and what to do next, in order.

**Short version:**
- Steps 3, 4 and 5 from your plan (upload bridge, route obstacle warnings, YOLOE-26m mapping model) are built, unit-tested and committed.
- On the walk, the **camera → map path ran end to end but found 0 obstacles** after passing several poles. The cause isn't proven yet. The most likely cause is the laptop CPU being pinned at 100% (section 4).
- **Crossing assistance works, but too loosely:** "Crossing ahead" came too early, and "Veering left/right" came only after I'd already left the crosswalk (section 5).
- **New camera firmware** with a Wi-Fi setup page is written and compiles, but has **never been flashed**. Please test it (section 3).
- The camera still has no mount. I had to hold it against my chest for the whole walk.

---

## 1. What landed since your handoff

| Change | Commit | Tested how |
|---|---|---|
| Upload bridge: phone GPS → laptop detector → Supabase | `b434225` | Unit tests, endpoints checked, **one real walk (0 found)** |
| "Pole ahead, on the left." warnings for mapped obstacles on the route | `b434225` | Unit tests only; never heard on a walk, because walk 1 mapped nothing |
| YOLOE-26m mapping model with extra pole wordings, exported by `tools/export_models.py --only map` | `b434225` | Loads in the bridge; about 271 ms/frame on my laptop with nothing else running |
| Map confidence fix (`sightings.map_confidence`) | `b434225` | Unit tests. Without it, the map's 0.5 confidence floor would have rejected most camera reports |
| Viewer page no longer switches back to the webcam on load when started with `--esp32` | `b434225` | By hand |
| Route screen scrolls, and **Start session** is pinned at the bottom | with this file | On an iPhone: the session could be started after the fix. Before this, a long address plus 3 route choices pushed the button off-screen and it couldn't be reached |
| Camera Wi-Fi setup page (firmware) | with this file | **Compiles only. Not flashed.** |

Test counts at this commit: Python 140 passing; JS 33 + 78 passing. `tsc` and `expo lint` are clean.

## 2. How I ran the walk (so you can repeat it)

1. Set the laptop so closing the lid does **Do nothing** (Control Panel → Power Options → "Choose what closing the lid does"). Also set **"Make my device sleep after" → Never on battery**, or Windows sleeps in the bag after a few minutes and the viewer stops.
2. Open the iPhone **Personal Hotspot** screen with **Maximize Compatibility** on, then power the camera from a power bank. If it doesn't join within about 10 s, press **RST** with the hotspot screen still open. (This is what the new firmware fixes, see section 3.)
3. Connect the laptop to the hotspot. Find the camera by checking each address. Mine was `172.20.10.6`; the laptop was `.3`.
   ```bash
   for i in $(seq 2 14); do h=172.20.10.$i; r=$(curl -s --max-time 2 http://$h/status); [ -n "$r" ] && echo "$h $r"; done
   ```
4. In `computer-vision`, run `python viewer/server.py --lan --esp32 http://172.20.10.6`. It should print `Map uploads: Supabase` and the `yoloe26m_map` detector.
5. In the repo root, run `npx expo start` and open the app in Expo Go. Use plain `npx expo start`, **not `--clear`**: with the viewer also running, a clean rebuild crawled at about 0.1% per second. If you do need `--clear`, stop the viewer until the bundle has loaded.
6. In the app, go to Crosswalk assistance → enter a destination → pick a route → Start session. Confirm from the laptop that the phone is sending GPS: `curl localhost:8080/api/mapping` should show `"active": true` and a small `fixAgeS`.
7. Phone in a trouser pocket, laptop (lid closed) in a backpack, camera held against the chest, pointing about 10° down.

**Things that look broken but aren't:**
- **Live view in the app says "No video, no data after 8 s"** while the viewer is running. The camera serves **one stream at a time** and the laptop has it. Don't open Live view during a mapping walk.
- **No speech for camera detections.** In this version the camera only **adds things to the map**, silently; the session screen line "Map camera: N found, N uploaded" is all you see. You hear about an obstacle only on a **later** walk on a route that passes it ("Pole ahead, on the left."). Live "something in front of you" warnings from the camera are not wired to the phone.
- **Nothing is mapped indoors, on purpose.** The bridge discards every detection until it has a GPS walking direction (`headingDeg` in `/api/mapping`), which indoors it rarely gets. People and furniture, and **benches**, are never mapped. The map classes are pole (incl. sign posts, lamp posts, bollards, parking meters), fire hydrant, barrier, bin on the sidewalk and low branch.
- **The viewer page's video is choppy (about 1–2 fps).** That page shows frames *after* the models run. The camera itself still sends 10 fps. See section 4 for why the laptop is slow.

## 3. Please test: the camera Wi-Fi setup page (new firmware)

> **Update 2026-12-02: tested on hardware by Arnav.** All 8 steps pass, with two findings: the iPhone's sign-in sheet didn't open by itself (Safari reached the page), and a hotspot saved **from the same phone** wasn't found until that phone left `Strider-CAM` (it can't broadcast while joined; it auto-rejoins). The fix is compiled, not flashed: keep searching 2 minutes after a save, clearer "Saved" page, 200 page instead of a redirect, de-duplicated network list. See `HANDOFF.md` section 4 item 7.

**Why it exists:** right now every teammate has to edit `config.h` and reflash to use their own hotspot, and the camera only looks for the hotspot at boot (hence the RST). The setup page fixes both.

**What it does** (`computer-vision/firmware/esp32_cam_stream/esp32_cam_stream.ino`, section "Wi-Fi"):
- **At boot:** scans once, then joins the first known hotspot in range: first the ones **saved from the setup page** (newest first, up to 5, kept in flash under NVS namespace `wifi`, so they survive reflashing the sketch), then `config.h`'s `WIFI_SSID`. **Your existing `config.h` still works unchanged.**
- **If none are in range:** starts the `Strider-CAM` hotspot (password `strider-cam`, `192.168.4.1`) with a small DNS server, so every web address on that network leads to the setup page. Phones usually pop it up by themselves, like hotel Wi-Fi.
- **Setup page `GET /wifi`:** lists nearby networks, has a name and password form, and lists the saved hotspots with a **Forget** button each. It uses large controls (56 px) and screen-reader labels. Also reachable at `http://<camera-ip>/wifi` while the camera is already on a hotspot, to add a teammate's.
- **`POST /wifi/save`:** checks the name is 1–32 characters and the password is empty or 8–63, saves it, shows "Saved", and restarts after 1.5 s to join it. **`POST /wifi/forget`** removes one and redirects back.
- **No more RST:** while on `Strider-CAM` with **no phone connected to it**, the camera rescans for known hotspots every 20 s (`RETRY_MS`). On success it switches over, stops the DNS server and restarts mDNS. It doesn't rescan while someone is connected, so it never pulls the page out from under you.
- The struct is called `SavedNetwork` because `Network` clashes with a name in the ESP32 Arduino core.
- Build: 1,076,977 bytes (34% of the Huge APP partition). Compiled with:
  ```bash
  arduino-cli compile --fqbn esp32:esp32:esp32cam:PartitionScheme=huge_app --output-dir build .
  arduino-cli upload  -p COM3 --fqbn esp32:esp32:esp32cam:PartitionScheme=huge_app --input-dir build .
  ```
  (My board shows up on COM3; yours was COM8.)

**Test steps (about 10 minutes).** Watch the Serial Monitor at 115200 for steps 1–5.

| # | Do | Expect |
|---|---|---|
| 1 | Flash with your normal `config.h`, hotspot screen open | Joins your hotspot exactly as before; `/status` works; stream is still 10 fps at VGA |
| 2 | Turn the hotspot **off**, press RST | Serial prints the `Strider-CAM` line with `Setup page: http://192.168.4.1/wifi` |
| 3 | Join `Strider-CAM` from a phone | The setup page opens by itself. If not, open `http://192.168.4.1/wifi` in Safari |
| 4 | Save a **different** hotspot (a teammate's phone) | "Saved" page, the camera restarts and joins that hotspot within about 20 s |
| 5 | Visit `http://<camera-ip>/wifi` on the new network | Page loads; the saved hotspot is listed; **Forget** removes it and the page reloads |
| 6 | Power off. Power on with **no** hotspot on. Wait about 1 minute, then turn your hotspot on (screen open) | Joins within about 20 s **without RST** |
| 7 | Save with a 5-character password | Refused with a clear message, nothing saved |
| 8 | Reflash the sketch, power on | Hotspots saved in step 4 are still known |

**Worth watching:**
- Whether iOS really pops up the page on its own (captive-portal detection), or whether people need to type the address.
- Whether the 20 s rescan disturbs the `Strider-CAM` hotspot. It scans in `WIFI_AP_STA` mode, which can briefly drop the AP.

If it all passes, update section 4 item 7 in `HANDOFF.md` ("only looks for the hotspot at boot") and the status table.

## 4. Camera → map found 0 obstacles: what we know

**What the walk showed** (from `/api/mapping` afterwards):
```
configured: true   detector: yoloe26m_map.onnx   headingDeg: 325   tiltDeg: null
found: 0  sent: 0  merged: 0  rejected: 0  failed: 0  lastError: ""
```
- **The phone → laptop link works.** `active` was true during the walk, and the firewall was fine.
- **Heading worked.** A walking direction (325°) was set, so detections were *not* being thrown away for lack of a heading.
- **Tilt was never estimated** (`tiltDeg: null`). This does **not** block reports: `CameraGeometry.with_pose` keeps the default 10° when tilt is `None`. But it's a sign that `TiltEstimator` never got usable walking frames.
- **No reports were made at all,** so the upload path, Supabase and the confidence floor are not the problem. The failure is somewhere between "frame" and "confirmed sighting".
- No `sightings-*.jsonl` file was written, which fits 0 reports. `logs/eval-2026-12-01.jsonl` only has the viewer's live cues (801 lines, mostly depth-based "Obstacle ahead / at head height").

**Most likely causes, best guess first:**
1. **The laptop CPU was pinned at 100%, on battery.** The viewer runs three models at once on the same frames: the live YOLOE-26n (~190 ms), **Depth Anything (~780 ms, the biggest cost)**, and the mapping YOLOE-26m (~271 ms when idle, much slower under load). Windows also throttles on battery. A sighting needs **≥3 detections over ≥1 s, with gaps ≤2 s**, and the object must come within 8 m. At ~2 Hz, passing a pole gives maybe 6–10 chances; at a starved rate well under 1 Hz it may get only 1–2, so nothing is ever confirmed. The same starvation would explain tilt never being estimated (it wants frames at about 5 Hz).
2. **Hand-held camera.** I held it against my chest. Shake and small swings break the frame-to-frame matching that both the sighting tracker and `TiltEstimator` rely on.
3. **The detector's scores on ESP32 frames may be lower than on ADVIO.** The 0.2 / 0.25 / 0.3 thresholds came from ADVIO phone footage, which is sharper than the OV2640 at quality 12. Unverified.
4. Benches are never mapped (by design), so those passes were never going to count.

**What's missing to tell these apart:** `/api/mapping` only counts *finished* reports. It doesn't say how many frames the mapping detector ran, how fast, or how many raw boxes of each class it saw. So "detector never saw a pole" and "saw poles but never confirmed one" look identical.

**Suggested fix order:**
1. **Add counters to `MappingBridge.status()`:** detections run, average ms and achieved Hz, raw boxes per map class, candidate tracks started and dropped (and why: too few hits, too far, low mean). Show them on `/api/mapping`. About 30 lines, and it makes the next walk tell us the answer.
2. **Add a `--map-only` (or `--no-live` / `--no-depth`) flag to `viewer/server.py`** that skips the live YOLOE-26n and the depth loop in `detector/pipeline.py`, so the mapping model gets the whole CPU. Nobody watches the live cues during a mapping walk anyway. Run with the laptop **plugged in or on "Best performance"** if you can.
3. **Record the next walk** with `tools/record.py` (raw JPEGs + times; needs the stream, so not at the same time as the viewer unless you add a tee), then replay it offline with `tools/try_sightings.py --auto-tilt --body-height <m>`. That separates "detector on real ESP frames" from "bridge timing" with no walking needed, and lets you tune thresholds on real footage.
4. **Mount the camera.** Tape on a shirt didn't hold an angle. A backpack chest strap with a small cardboard wedge for about 10° down is the quickest fix; a proper clip is a to-do.
5. Then walk again: once to map, and a second time on the same route to hear the "… ahead, on the …" warnings, which are still untested.

## 5. Crossing assistance: walk feedback

What I noticed (phone in a trouser pocket, real crossings with traffic lights):
- **"Crossing ahead" came too early.** That fires within 30 m of a route crossing (`use-crossing-assist.ts` + routing). GPS error in a downtown street easily adds 10–20 m, so 30 m can mean half a block early.
- **"Veering left/right" came too late.** By the time it spoke I was already completely off the crosswalk.
- It does work in principle: it armed, said things at roughly the right places, and the veer side was a real drift.

Where to look (all in `src/lib/veer.ts`, constants listed in `HANDOFF.md` section 6):
- `VeerMonitor` cues past **12°** held for **1 s**, after smoothing over about 2 strides. That's a heading threshold, but what matters on a crosswalk is **sideways distance**. A slow 8° drift never cues but puts you about 2.5 m off line after 18 m of crosswalk. Consider cueing on accumulated lateral offset (heading error × distance walked, using step cadence or GPS speed) with a limit of about 1 m, or lower the angle and shorten the hold for crossings only.
- The armed → "Crossing." step needs **1.5 s standing still** and then walking off. If the start direction is captured while you're still turning to face the crossing, every later veer is measured from the wrong line. Check whether the locked direction matched the crosswalk bearing; the route has it (`crossings[].bearingDeg` from Valhalla). One option is to use the crosswalk bearing as the reference, or to warn if the locked direction is more than ~15° off it.
- For "too early": use a smaller announce distance (15–20 m), require that you're moving toward the crossing (GPS course within ~45° of it), or announce on stopping near the curb instead of on distance.
- The real-walk replay test in `veer.test.ts` is the place to pin any of this down. Recording a few crossings first (sensor log + where the crosswalk really was) would help more than tuning by feel.

## 6. Status table changes (for `HANDOFF.md` section 5)

| Part | New status |
|---|---|
| Veer, automatic start/stop | **Tried on one real walk:** arms and cues, but "Crossing ahead" is early and veer cues are late (section 5) |
| Routing screens | **Used on an iPhone.** Route choices and Start session work after the scroll fix |
| Upload bridge | **Tried on one walk:** phone → laptop works, heading works, **0 sightings** (section 4) |
| Warnings for mapped obstacles | Still untested (needs a walk that maps something first) |
| Camera Wi-Fi setup page | **Written and compiles, never flashed** (section 3) |

## 7. Next steps, in order

1. **Flash and test the setup-page firmware** (section 3). It's small, self-contained, and unblocks everyone else on the team.
2. **Instrument the mapping bridge and add a map-only mode** (section 4, items 1–2).
3. **Mount the camera** and do a recorded mapping walk; replay it offline with `try_sightings.py`.
4. **Fix crossing timing** (section 5), ideally after logging a few real crossings.
5. Walk the same route twice to test "… ahead, on the …" warnings end to end.
6. Then everything still listed in `HANDOFF.md` section 9: models on the phone, and the loose ends.

## 8. Practical gotchas from today

- **Expo login:** `npx expo login` crashes on Windows when it tries to open the browser (the `&` in the URL breaks `cmd /c start`). Use `npx expo login --no-browser`. The CLI and Expo Go must be signed in to the **same** account.
- **Git Bash:** `copy` isn't a command there; use `cp`.
- **fps tests:** close the app's Live view first, or port 81 just times out (one stream at a time).
- **Silent switch** mutes all spoken cues.
- **Untracked notes:** I keep `Parts List.txt`, `potential-schema.txt`, `strider-info.txt` and `supabase-schema.txt` at the repo root untracked. `supabase-schema.txt` is an old draft and is out of date; the real schema is in `supabase/migrations/`.
