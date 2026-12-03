# Camera Wi-Fi setup over Bluetooth (later, not scheduled)

Status: **idea, written down for later.** Nothing here is built. Do it once the live warnings, mapping and the first iPhone development build work properly. Until then the setup page (`/wifi` on `Strider-CAM`) stays the way to set up the camera. The collar camera stays (decided 2026-12-02), so this spec still applies.

## The problem it solves

The collar camera has to learn the walker's iPhone hotspot name and password once. Today the phone gets them to the camera by **leaving its own Wi-Fi and joining the camera's `Strider-CAM` network** to open the setup page. That causes the **same-phone trap** (`HANDOFF.md` section 4 item 7, and `HANDOFF-2026-12-02-indoor-and-firmware.md` section 5): an iPhone can't broadcast its hotspot while it's joined to another Wi-Fi network. It also auto-rejoins `Strider-CAM` after the camera restarts, so the camera never finds the hotspot it was just given. Build `8ac1a20` works around this with a 2-minute search and step-by-step instructions. It still asks a blind user to switch Wi-Fi networks back and forth.

With Bluetooth (BLE) setup, the phone sends the hotspot name and password **over Bluetooth**. The phone's Wi-Fi is never touched, its hotspot stays on the whole time, and the trap can't happen.

BLE is only for setup. The video stays on Wi-Fi: the camera sends about 184 KB/s at VGA 10 fps, well beyond what an ESP32 (BLE 4.2) can push to an iPhone over Bluetooth.

## What the user does

One-time preparation on the iPhone:
- Settings → Personal Hotspot: **Allow Others to Join** on, **Maximise Compatibility** on (the camera only sees 2.4 GHz).
- **Stay on the Personal Hotspot screen during setup.** iPhones hide the hotspot otherwise. The password is shown on that screen, and VoiceOver reads it.

Setup:

| Step | User does | Notes |
|---|---|---|
| 1 | Switch on the camera | It turns on Bluetooth setup when no saved hotspot is in range |
| 2 | Strider app → Camera → **Set up camera**; allow Bluetooth | The permission is asked once, ever |
| 3 | (nothing) | The app finds the camera on its own; there is only one nearby |
| 4 | **Pick your hotspot from the list** | The camera scans and sends the list; the app reads it aloud. Your hotspot is named after your iPhone |
| 5 | **Type or dictate the password** | iOS doesn't let apps read it, so this can't be skipped |
| 6 | Wait, about 10–20 s | The app says "Camera connected." The camera remembers it |

Real input: **pick one name, type one password, once per phone.** The camera remembers up to 5 hotspots (`MAX_SAVED`), so a second phone or a helper's phone is one more run of the same steps.

## Design

### Firmware (`computer-vision/firmware/esp32_cam_stream/`)

- Use Espressif's **`WiFiProv`** library in BLE mode. It's already in the installed ESP32 Arduino core (3.3.3), so no new installs: `WiFiProv.beginProvision(NETWORK_PROV_SCHEME_BLE, NETWORK_PROV_SCHEME_HANDLER_FREE_BTDM, NETWORK_PROV_SECURITY_1, pop, "Strider-CAM-XXXX")`, with `XXXX` taken from the MAC address so two collars can be told apart.
- **When it advertises:** at boot, only after `join_known_network()` finds no saved hotspot (the same moment the firmware now starts `Strider-CAM`). Stop after about 5 minutes or once set up, and free the Bluetooth memory (`HANDLER_FREE_BTDM`). The camera never streams and runs Bluetooth at the same time, so Bluetooth can't cost frames.
- **Keep our own saved list.** `WiFiProv` remembers a single network in its own storage. On `ARDUINO_EVENT_PROV_CRED_RECV`, call the existing `remember_network()` so the 5-hotspot list, newest first, keeps working, then restart into the normal join path.
- **Keep the `Strider-CAM` setup page as a fallback** for phones without the development build (Expo Go) and for debugging. Easiest: Bluetooth first, and `Strider-CAM` starts once Bluetooth setup has timed out or been refused. Decide during the build whether both should run at once (memory allows it, but test it).
- Size: build `8ac1a20` is 1,078,513 bytes, 34% of the `huge_app` partition. The Bluetooth stack adds a few hundred KB, which fits. **Memory to watch:** Bluetooth uses internal RAM alongside the HTTP servers; camera frames are in PSRAM. Check with `ESP.getFreeHeap()` before and after.

### App

- Needs the **development build** (`docs/IPHONE-BUILD.md`). Expo Go has no Bluetooth. The same build will later talk to the wrist vibration unit over BLE, so one Bluetooth library serves both.
- Library: Espressif's provisioning protocol (protocomm over BLE, Security 1) has React Native wrappers, or it can be written on a plain BLE library. **Before choosing, read the Expo SDK 58 docs**, check the package works with SDK 58 and has a config plugin, and add it with `npx expo install` (rules in `CLAUDE.md`). The plugin must add the iOS Bluetooth permission text (`NSBluetoothAlwaysUsageDescription`) through `app.json`, not by editing `ios/`.
- Screen `src/app/camera-setup.tsx`: the screen-reader rules from `HANDOFF.md` section 10 (labels and hints, `allowFontScaling`, 56 px targets). Speak each step, read the hotspot list aloud, a **Try again** button, and speak the result ("Camera connected." / "Wrong password. Try again." / "Camera not found. Is it switched on?").
- Pure logic (the step machine, error messages) in `src/lib/camera-setup.ts` with Node tests, like the rest of `src/lib`.

### Security

- Use **Security 1** (encrypted session with a proof-of-possession code), **not Security 0**, which sends the password over the air unencrypted.
- The code (PoP) is the same for every collar and **built into the app**, so the user never types or scans it. That protects the password from anyone listening nearby. It doesn't stop someone else with the Strider app from giving the camera a network during the setup window. That window is short and only opens when no saved hotspot is in range, which is acceptable for now. If that changes, print a per-collar code on the collar.
- This corrects the earlier chat suggestion of "no code": with no code, the password would travel unencrypted.

## Trying it before the app work (about half a day)

Espressif's free iPhone app **ESP BLE Provisioning** does the phone side, so the firmware can be checked with no app changes:

1. Firmware with `WiFiProv` in BLE mode, a test PoP, and the `Strider-CAM` fallback.
2. Phone on the Personal Hotspot screen. In Espressif's app, choose "I don't have a QR code", pick `Strider-CAM-XXXX`, enter the PoP, pick the hotspot and type the password.
3. Check:
   - **The camera joins without touching any iPhone Wi-Fi setting**, with the hotspot and the setup on the same phone. This is the whole point.
   - The 5-hotspot list still works (save a second hotspot; both are known after a restart).
   - A wrong password gives an error in the app and Bluetooth setup comes back.
   - Free heap before and after; streaming afterwards is still about 184 KB/s at VGA.
   - Note whether Espressif's app works with **VoiceOver**. It matters only if we ever point users at it instead of building our own screen.

## What it doesn't fix

- **iPhones hide the hotspot** unless the Personal Hotspot screen is open or something is already connected. That affects reconnecting **every day**, not just setup, and Bluetooth setup doesn't change it. Watch for it on walks. It may matter more to users than setup does.
- The password still has to be typed once (iOS doesn't let apps read it).

## When to do it

After, in this order: the live warnings and mapping work on real walks; the first development build runs on an iPhone (`docs/IPHONE-BUILD.md`). The Espressif-app trial above can happen earlier if someone has half a day, since it touches only the firmware.
