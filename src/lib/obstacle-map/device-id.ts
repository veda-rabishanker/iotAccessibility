// A random id made once per install. Only used to count distinct reporters.
// It is not the phone's hardware id and is not tied to a person.

import AsyncStorage from '@react-native-async-storage/async-storage';

const KEY = 'strider.obstacle-map.device-id';
let cached: Promise<string> | undefined;

function randomId(): string {
  const bytes = new Uint8Array(16);
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function getDeviceId(): Promise<string> {
  cached ??= (async () => {
    try {
      const existing = await AsyncStorage.getItem(KEY);
      if (existing) return existing;
      const id = randomId();
      await AsyncStorage.setItem(KEY, id);
      return id;
    } catch {
      // Storage unavailable: still report, just with an id that lasts this session.
      return randomId();
    }
  })();
  return cached;
}
