import { useCallback, useEffect, useRef, useState } from 'react';

type SpeechModule = typeof import('expo-speech-recognition');

/**
 * The speech recogniser is native code: it is in development builds (config plugin in
 * app.json) but not in Expo Go. Loaded lazily so the app still opens without it.
 */
let speech: SpeechModule | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  speech = require('expo-speech-recognition') as SpeechModule;
  if (!speech.ExpoSpeechRecognitionModule?.start) speech = null;
} catch {
  speech = null;
}

export const speechInputAvailable = speech !== null;

export type SpeechInputState = 'idle' | 'listening' | 'heard' | 'denied' | 'unavailable' | 'no-speech' | 'error';

/**
 * Speech to text for one short phrase (a destination). `start()` asks for the microphone the
 * first time, then listens; `transcript` (and `onText`) update as words are recognised and
 * the state goes to 'heard' when the phrase is finished.
 */
export function useSpeechInput(onText?: (text: string) => void) {
  const [state, setState] = useState<SpeechInputState>(speech ? 'idle' : 'unavailable');
  const [transcript, setTranscript] = useState('');
  const stateRef = useRef(state);
  const onTextRef = useRef(onText);
  useEffect(() => {
    stateRef.current = state;
    onTextRef.current = onText;
  }, [state, onText]);

  useEffect(() => {
    if (!speech) return undefined;
    const m = speech.ExpoSpeechRecognitionModule;
    const subs = [
      m.addListener('result', (event) => {
        const text = event.results[0]?.transcript ?? '';
        if (text) {
          setTranscript(text);
          onTextRef.current?.(text);
        }
        if (event.isFinal) setState(text ? 'heard' : 'no-speech');
      }),
      m.addListener('error', (event) => {
        if (event.error === 'aborted') return;
        setState(event.error === 'not-allowed' ? 'denied' : event.error === 'no-speech' || event.error === 'speech-timeout' ? 'no-speech' : 'error');
      }),
      m.addListener('end', () => {
        if (stateRef.current === 'listening') setState('idle');
      }),
    ];
    return () => {
      subs.forEach((s) => s.remove());
      m.abort();
    };
  }, []);

  const start = useCallback(async () => {
    if (!speech) {
      setState('unavailable');
      return;
    }
    const m = speech.ExpoSpeechRecognitionModule;
    const permission = await m.requestPermissionsAsync();
    if (!permission.granted) {
      setState('denied');
      return;
    }
    setTranscript('');
    setState('listening');
    m.start({ lang: 'en-US', interimResults: true, continuous: false, addsPunctuation: false, iosTaskHint: 'search' });
  }, []);

  const stop = useCallback(() => {
    speech?.ExpoSpeechRecognitionModule.stop();
  }, []);

  const cancel = useCallback(() => {
    speech?.ExpoSpeechRecognitionModule.abort();
    setState(speech ? 'idle' : 'unavailable');
  }, []);

  return { state, transcript, start, stop, cancel };
}
