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
  - **The model files `yoloe26n_walk.onnx` and `yoloe26n_walk.json`.** They aren't in git. You can also export them yourself (step 3b).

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
cd ..
```

It should end with `yoloe26n_walk.onnx: output [1, 26, 8400] ok` and `done`.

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

**Quickest check: Camera → Detection preview.** It shows the frame the phone's detector last looked at, with boxes and labels (orange = moving, green = still) like the laptop viewer, the warning it chose ("Warning: …" or "Quiet: …"), Core ML or CPU, and the ms per frame. It speaks warnings too. No session or route is needed, and the switch below doesn't have to be on. Stop the laptop viewer first. The video updates only as fast as the detector runs, at most 8 times a second.

To try it during a real session:

1. Start the collar camera and connect it the usual way (the setup page or hotspot, see `docs/HANDOFF.md`). **Stop the laptop viewer** if it's reading the camera, because the camera serves one viewer at a time.
2. In Strider, open **Camera** and turn on **"Find obstacles on this phone"**.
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
- It doesn't run the depth model, so there are no stairs, curb or head-height warnings.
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
