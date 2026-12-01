# Strider

**Start with [`docs/HANDOFF.md`](docs/HANDOFF.md)**: what Strider is, the state of every part (what is tested and what is not), how to run and test each piece (app, Node tests, Python, ESP32 firmware), the measured camera facts, the Supabase setup, and the next steps in order.

## Expo app rules

This is an Expo SDK 58 / React Native app (Expo Router, routes in `src/app/`).

- Expo changes every SDK release: before using an Expo or React Native API, read the matching docs at `https://docs.expo.dev/versions/v58.0.0/` (index with corrections: `https://docs.expo.dev/llms.txt`). Don't answer from memory.
- Add packages with `npx expo install <package>` (picks SDK-compatible versions), never plain `npm install <package>`.
- Before calling anything done: `npx tsc --noEmit` and `npx expo lint`, plus the Node tests listed in the handoff.
- `ios/` and `android/` are generated; configure native behaviour in `app.json` and config plugins.
- Expo Go only has its bundled native modules; anything else needs a development build (`eas build --profile development`).
- Never commit `.env.local` (Supabase URL + publishable key), `computer-vision/firmware/esp32_cam_stream/config.h` (Wi-Fi), datasets, recordings or model weights.
