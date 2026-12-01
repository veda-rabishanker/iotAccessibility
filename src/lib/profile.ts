// What Strider remembers about the walker, on this phone only.

import AsyncStorage from '@react-native-async-storage/async-storage';

import { cameraHeightM, DEFAULT_HEIGHT_M } from './height';

const HEIGHT_KEY = 'strider.bodyHeightM';

/** The walker's height in metres, or null if they have not given it yet. */
export async function getBodyHeightM(): Promise<number | null> {
  try {
    const raw = await AsyncStorage.getItem(HEIGHT_KEY);
    const n = raw === null ? NaN : Number(raw);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

export async function setBodyHeightM(m: number): Promise<void> {
  await AsyncStorage.setItem(HEIGHT_KEY, String(m));
}

/** Collar camera height for distance estimates; a typical adult's until the walker says. */
export async function getCameraHeightM(): Promise<number> {
  return cameraHeightM((await getBodyHeightM()) ?? DEFAULT_HEIGHT_M);
}
