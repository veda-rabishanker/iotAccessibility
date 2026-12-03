# Building Strider on a Mac for an iPhone

This guide puts Strider on your own iPhone as a **development build**. You need one to try **live detection on the phone**: the phone runs the obstacle model itself instead of the laptop. Expo Go can't do this, because it doesn't include the ONNX Runtime and Skia native code.

That feature is **off by default** and has **not been run on an iPhone yet**. You'll be the first, so please write down what happens. Section 7 lists what to note.

Time: about an hour the first time, mostly Xcode and CocoaPods installing. After that a rebuild takes a few minutes.

---

## 1. What you need

- A Mac with **Xcode** from the App Store. Open it once and accept the license, and let it install its extra components.
- **Xcode command-line tools:** `xcode-select --install`. If it says they're already installed, that's fine.
- **Node.js LTS**, from https://nodejs.org or `brew install node`.
- **CocoaPods:** `brew install cocoapods`, or `sudo gem install cocoapods`.
- **Git**, with access to the repo `veda-rabishanker/iotAccessibility`.
- An **iPhone** and its USB cable.
- A **free Apple ID** is enough. A paid Developer account isn't needed to install on your own phone (see section 6 for the limits).
- From a teammate, sent privately (never commit these):
  - **`.env.local`**, the Supabase URL and key for the map. Without it the app still builds, but map features stay off.
  - **The model files `yoloe26n_walk.onnx`, `yoloe26n_walk.json` and `depth_phone.onnx`** (about 110 MB together). They aren't in git. You can also export them yourself (step 3b). Without `depth_phone.onnx` the app still works, but only warns about things the detector can name.

## 2. Prepare the iPhone

1. **Turn on Developer Mode:** Settings → Privacy & Security → Developer Mode → On. The phone restarts.
2. **Trust the Mac:** plug the phone into the Mac and tap **Trust** on the phone.

## 3. Get the code and the model

```bash
git clone git@github.com:veda-rabishanker/iotAccessibility.git
cd iotAccessibility
npm install
```

Put `.env.local` in the repo root, next to `package.json`.

### 3a. Copy the model (easiest)

Put the two model files here:

```
computer-vision/detector/weights/yoloe26n_walk.onnx
computer-vision/detector/weights/yoloe26n_walk.json
computer-vision/detector/weights/depth_phone.onnx
```

Create the `weights` folder if it doesn't exist. **The `.json` must list 22 prompts.** An older 18-prompt export makes the app ignore the model and fall back to the laptop. Exports from 2026-12-02 onwards have 22.

### 3b. Or export the model yourself

This needs Python 3 and downloads about 1 GB once.

```bash
cd computer-vision
python3 -m venv tools/.venv-export
tools/.venv-export/bin/python -m pip install torch --index-url https://download.pytorch.org/whl/cpu
tools/.venv-export/bin/python -m pip install -r tools/requirements-export.txt
tools/.venv-export/bin/python tools/export_models.py --only walk
tools/.venv-export/bin/python tools/export_depth.py
cd ..
```

The first export should end with `yoloe26n_walk.onnx: output [1, 26, 8400] ok` and `done`. The second downloads Depth Anything V2 Small from Hugging Face and writes `depth_phone.onnx` (97 MB), after checking it matches the original model.

## 4. Generate the iOS project

```bash
npx expo prebuild --platform ios --clean
```

- **If it asks for an iOS bundle identifier**, enter one unique to you, such as `com.<yourname>.strider`. A free Apple ID can't use an ID someone else has already registered. **Don't commit** the `app.json` change this makes, so teammates can each use their own.
- **Check that it worked:**
  - The output must **not** contain `[with-detector-model] … not found`.
  - The file `ios/Strider/yoloe26n_walk.onnx` must exist (`ls ios/Strider/`).
- **If `pod install` fails with a duplicate `onnxruntime-react-native` dependency:** remove the line `"onnxruntime-react-native",` from the `plugins` list in `app.json`, run the prebuild command again, and tell the team so we can fix it properly.

`ios/` is generated and ignored by git, so never edit it by hand. Run this command again whenever `app.json`, the native packages or the model files change.

## 5. Build and install on the iPhone

With the phone plugged in and unlocked:

```bash
npx expo run:ios --device
```

1. Pick your iPhone from the list.
2. **If it stops with a signing error:** open `ios/Strider.xcworkspace` in Xcode, select the **Strider** target, then **Signing & Capabilities**.
   - Tick **Automatically manage signing**.
   - Under **Team**, choose your Apple ID. If it isn't listed, use **Add an Account…**.
   - Run the command again.
3. **The first time it opens, the phone may say "Untrusted Developer".** Go to Settings → General → VPN & Device Management → your Apple ID → **Trust**, then open Strider again.

This is a **debug build**. It loads its JavaScript from the Mac (Metro, which `run:ios` starts), so the phone and the Mac must be on the same network. For a walk away from the Mac, see section 8.

## 6. Free Apple ID limits

- **The app stops opening after 7 days.** Plug the phone in and run `npx expo run:ios --device` again.
- **You can have at most 3 of your own apps** on the phone at once.
- A paid Developer account ($99/yr) removes these limits and makes cloud builds with `eas build` possible. You don't need it for testing.

## 7. Try live detection on the phone

**Start here: Camera → Detection preview** (the "Detection test" screen). No session or route is needed. Stop the laptop viewer first. The video updates only as fast as the detector runs, at most 8 times a second.

What it shows:
- **Top lines:** Core ML or CPU for the detector and for depth; frames per second; ms for preparing the picture, the detector and depth; and "frame to decision" (how old a frame is when its warning is decided).
- **The picture:** each tracked object with its number, name, score and hits (`2/3` until confirmed). **Red with "approaching 2.1s"** means the policy sees it coming, with the seconds until it reaches you. Orange = person or vehicle, green = still object, dashed white = a weak box that can only keep a track alive.
- **Overlay** (switch): the depth map (bright = near) and the walking corridor: the two vertical lines are its sides, and the three horizontal lines split it into head height, path and ground.
- **Card under the picture:** the warning chosen this frame ("Warning: …" or "Quiet: …"), what is approaching, what depth sees ("maybe" until it has seen it 3 passes in a row), and how far the camera moved.
- **Switches:** Speak (off still logs warnings), Depth, Overlay. **Test alert** speaks and buzzes a sample urgent warning.
- **Spoken warnings:** the last 8, with times; urgent ones in red.

**The demo check, with a helper:**
1. Wear the collar camera, open Detection test, Speak on.
2. Have the helper start about 8 m away and walk straight at you at a normal pace. Expected: their box turns red with "approaching" and you hear "Person approaching." plus a strong buzz while they are still about 2-3 m away.
3. Have them walk past you sideways instead. Expected: no "approaching" (maybe "Person left. Keep right." if they are in your path).
4. Stand facing a chair, bin or box in the middle of your path with nothing else around. Expected: "Chair ahead. Keep right." for named things, "Obstacle ahead." from depth for anything else, once (it is not repeated while you stand still).
5. Walk the demo route once with Speak on, and write down every wrong or missing warning with its time from the log.

To try it during a real session:

1. Start the collar camera and connect it the usual way (the setup page or hotspot, see `docs/HANDOFF.md`). **Stop the laptop viewer** if it's reading the camera, because the camera serves one viewer at a time.
2. In Strider, open **Camera** and check **"Find obstacles on this phone"** is on (it is by default; off uses the laptop).
3. Start a session. The helper line on the session screen should say:

   `Camera warnings (this phone, Core ML): on. A + B ms per frame.`

   - **A** is the phone's JavaScript preparation time, and **B** is the model.
   - **"CPU"** instead of "Core ML" means Core ML couldn't take the model. It still works, just slower.
   - **"…; using the laptop."** means it fell back, and the text says why: model not in this build, prompt list mismatch, and so on.
4. Walk toward a chair, door, bin or person and check that a warning is spoken.

**Please report back:**
- Whether it says Core ML or CPU.
- The two ms numbers.
- Whether the warnings arrive and how quickly.
- Whether the video or warnings freeze after a while. A hidden web view reads the stream, and iOS may slow it down.
- Any crash. In Xcode, Window → Devices and Simulators → your phone → Open Console, or the Metro terminal.

**What phone mode doesn't do yet:**
- Depth thresholds come from indoor and dataset tests, not your route; expect to tune them (section 6 of `docs/HANDOFF.md`).
- Glass doors and mirrors look like open space to depth.
- It doesn't upload obstacles to the community map; that still needs laptop mode.
- It doesn't work on Android.

Turn the switch off to go back to the laptop.

## 8. Optional: a build that runs without the Mac

For a walking test where the phone isn't near the Mac:

```bash
npx expo run:ios --device --configuration Release
```

This puts the JavaScript inside the app. The 7-day limit still applies with a free Apple ID.

## 9. Troubleshooting

| Problem | Fix |
| --- | --- |
| `[with-detector-model] … not found` | The model files aren't in `computer-vision/detector/weights/`. Add them (step 3), then run the prebuild again. |
| Helper line says "prompt list doesn't match" or falls back | Old 18-prompt export. Get or export a fresh one (step 3), then prebuild and build again. |
| "No script URL provided" / red screen on launch | Metro isn't reachable. Put the Mac and phone on the same Wi-Fi and run `npx expo start`, or use the Release build (section 8). |
| `pod install` errors | `cd ios && pod repo update && cd ..`, then the prebuild again. Duplicate ONNX Runtime: see step 4. |
| App won't open after a week | Free Apple ID expiry. Run `npx expo run:ios --device` again. |
| Signing error | Section 5, step 2. Also make sure the bundle identifier is unique to you. |

More background (why the phone path exists, how it works, what's been verified): `docs/HANDOFF.md`, section 6, "Live detection on the phone".
