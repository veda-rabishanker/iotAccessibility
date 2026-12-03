// Which device runs the live obstacle detector: the laptop (default: the team has no Mac to
// make the iOS development build, so the app runs in Expo Go) or this phone (YOLOE-26n plus
// depth; needs a development build with the models inside, and falls back to the laptop by
// itself without them). Stored on the phone only.

import AsyncStorage from '@react-native-async-storage/async-storage';

export type LiveDetectorSource = 'laptop' | 'phone';

const KEY = 'strider.liveDetector';

/** Build-time override for a development build: EXPO_PUBLIC_STRIDER_LIVE_DETECTOR=phone. */
const ENV_DEFAULT: LiveDetectorSource = process.env.EXPO_PUBLIC_STRIDER_LIVE_DETECTOR === 'phone' ? 'phone' : 'laptop';

export async function getLiveDetectorSource(): Promise<LiveDetectorSource> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    return raw === 'phone' || raw === 'laptop' ? raw : ENV_DEFAULT;
  } catch {
    return ENV_DEFAULT;
  }
}

export async function setLiveDetectorSource(source: LiveDetectorSource): Promise<void> {
  await AsyncStorage.setItem(KEY, source);
}
