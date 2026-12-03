// Which device runs the live obstacle detector: the laptop (default, tested on walks) or
// this phone (on-device YOLOE-26n; needs a development build with the model inside, and is
// untested on a real iPhone). Stored on the phone only.

import AsyncStorage from '@react-native-async-storage/async-storage';

export type LiveDetectorSource = 'laptop' | 'phone';

const KEY = 'strider.liveDetector';

/** Build-time override for testing: EXPO_PUBLIC_STRIDER_LIVE_DETECTOR=phone. */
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
