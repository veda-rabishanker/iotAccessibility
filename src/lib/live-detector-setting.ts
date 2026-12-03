// Which device runs the live obstacle detector: this phone (default: the product runs on the
// phone alone, YOLOE-26n plus depth, needs a development build with the models inside) or the
// laptop (the test bench). A build without the models falls back to the laptop by itself.
// Stored on the phone only.

import AsyncStorage from '@react-native-async-storage/async-storage';

export type LiveDetectorSource = 'laptop' | 'phone';

const KEY = 'strider.liveDetector';

/** Build-time override for testing: EXPO_PUBLIC_STRIDER_LIVE_DETECTOR=laptop. */
const ENV_DEFAULT: LiveDetectorSource = process.env.EXPO_PUBLIC_STRIDER_LIVE_DETECTOR === 'laptop' ? 'laptop' : 'phone';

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
