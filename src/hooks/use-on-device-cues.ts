import { useCallback, useEffect, useRef, useState } from 'react';

import { deliverLiveCue } from '@/hooks/use-live-cues';
import { loadDetector, type DetectorRuntime } from '@/hooks/detector-runtime';
import type { Box, Cue } from '@/lib/detector/types';
import { FRAME_STALE_MS, LiveDetectorLoop, NewestFrame, toLiveCue, type LoopInput } from '@/lib/detector/live-loop';
import { LiveCueSpeaker, type LiveCue } from '@/lib/live-cues';

/** Look for a frame to run this often; the gate itself limits passes to 8 Hz. */
const TICK_MS = 20;
/** This many failed passes in a row gives up and hands warnings back to the laptop. */
const MAX_FAILURES = 5;

type ModelState =
  | { kind: 'off' }
  | { kind: 'loading' }
  | { kind: 'ready'; provider: string }
  | { kind: 'unavailable'; reason: string };

/** The frame the detector last looked at, what it found there, and the cue it decided on. */
export type DetectionPreview = {
  frameUri: string;
  boxes: Box[];
  width: number;
  height: number;
  cue: Cue;
};

export type OnDeviceCuesStatus = {
  /** The model is loaded: mount the camera reader and pass its frames to `onFrame`. */
  ready: boolean;
  /** Enabled, but the phone cannot run the detector: use the laptop's warnings instead. */
  fallbackToLaptop: boolean;
  /** For the screen. */
  text: string;
  last: LiveCue | null;
  onFrame: (dataUrl: string) => void;
  /** Only with `{ preview: true }`: updated after every detector pass (up to 8 Hz). */
  preview: DetectionPreview | null;
  /** Smoothed per-frame times once known, and the runtime ('coreml' or 'cpu'). */
  timing: { preMs: number; inferMs: number } | null;
  provider: string | null;
};

/**
 * Live obstacle warnings worked out on the phone (YOLOE-26n via ONNX Runtime + Core ML), the
 * same way the laptop does in `--no-depth` mode: quality gate, detector, tracker, cue policy,
 * hold memory. Then the same rules and voice as the laptop's warnings (`LiveCueSpeaker`,
 * `deliverLiveCue`): no stale cues, no repeat within 8 s, mid-crossing only approaching
 * vehicles. Only the newest camera frame is ever used, at most 8 times a second.
 */
export function useOnDeviceCues(
  enabled: boolean,
  crossing: boolean,
  options: { preview?: boolean } = {},
): OnDeviceCuesStatus {
  const wantPreview = options.preview === true;
  const [preview, setPreview] = useState<DetectionPreview | null>(null);
  // Result of loading the model for the current enabled period; null while loading.
  const [loaded, setLoaded] = useState<ModelState | null>(null);
  const model: ModelState = !enabled ? { kind: 'off' } : (loaded ?? { kind: 'loading' });
  const [last, setLast] = useState<LiveCue | null>(null);
  const [timing, setTiming] = useState<{ preMs: number; inferMs: number } | null>(null);
  const runtimeRef = useRef<DetectorRuntime | null>(null);
  const gateRef = useRef(new NewestFrame<string>());
  const crossingRef = useRef(crossing);
  useEffect(() => {
    crossingRef.current = crossing;
  }, [crossing]);

  // Load the model while enabled; release it when disabled or unmounted.
  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    const gate = gateRef.current;
    loadDetector()
      .then((result) => {
        if (cancelled) {
          if (result.ok) result.runtime.dispose();
          return;
        }
        if (result.ok) {
          runtimeRef.current = result.runtime;
          setLoaded({ kind: 'ready', provider: result.runtime.provider });
        } else {
          setLoaded({ kind: 'unavailable', reason: result.reason });
        }
      })
      .catch(() => {
        if (!cancelled) setLoaded({ kind: 'unavailable', reason: 'model failed to load' });
      });
    return () => {
      cancelled = true;
      runtimeRef.current?.dispose();
      runtimeRef.current = null;
      gate.clear();
      setLoaded(null);
    };
  }, [enabled]);

  const ready = enabled && model.kind === 'ready';

  // The detector loop.
  useEffect(() => {
    if (!ready) return undefined;
    const loop = new LiveDetectorLoop();
    const speaker = new LiveCueSpeaker();
    const gate = gateRef.current;
    let cancelled = false;
    let failures = 0;
    let lastMissingMs = 0;
    let smoothed: { preMs: number; inferMs: number } | null = null;
    let lastTimingUpdate = 0;

    const publish = (input: LoopInput, frameAtMs: number): Cue => {
      const nowMs = Date.now();
      const cue = loop.step(input, performance.now() / 1000, nowMs / 1000);
      const said = speaker.next(toLiveCue(cue, frameAtMs / 1000, nowMs / 1000), nowMs / 1000, crossingRef.current);
      if (said) {
        deliverLiveCue(said);
        setLast(said);
      }
      return cue;
    };

    const tick = () => {
      const runtime = runtimeRef.current;
      if (cancelled || !runtime) return;
      const nowMs = Date.now();
      const newest = gate.newestAtMs();
      if (newest === null || nowMs - newest > FRAME_STALE_MS) {
        // Camera gone: quiet (clears the held sentence), once a second is plenty.
        if (nowMs - lastMissingMs > 1000) {
          lastMissingMs = nowMs;
          publish({ kind: 'camera-missing' }, nowMs);
        }
        return;
      }
      const frame = gate.take(nowMs);
      if (!frame) return;
      runtime
        .run(frame.value)
        .then((result) => {
          if (cancelled) return;
          failures = 0;
          if (result.kind === 'skip') return;
          if (result.kind === 'unsteady') {
            const cue = publish({ kind: 'unsteady' }, frame.atMs);
            if (wantPreview) {
              setPreview((prev) => ({
                frameUri: frame.value,
                boxes: [],
                width: prev?.width ?? 640,
                height: prev?.height ?? 480,
                cue,
              }));
            }
            return;
          }
          const cue = publish({ kind: 'boxes', boxes: result.boxes, width: result.width, height: result.height }, frame.atMs);
          if (wantPreview) {
            setPreview({ frameUri: frame.value, boxes: result.boxes, width: result.width, height: result.height, cue });
          }
          const sample = { preMs: result.preMs, inferMs: result.inferMs };
          smoothed = smoothed
            ? { preMs: 0.8 * smoothed.preMs + 0.2 * sample.preMs, inferMs: 0.8 * smoothed.inferMs + 0.2 * sample.inferMs }
            : sample;
          if (nowMs - lastTimingUpdate > 1000) {
            lastTimingUpdate = nowMs;
            setTiming(smoothed);
          }
        })
        .catch(() => {
          if (cancelled) return;
          failures += 1;
          if (failures >= MAX_FAILURES) {
            setLoaded({ kind: 'unavailable', reason: 'model kept failing' });
          }
        })
        .finally(() => gate.done());
    };

    const interval = setInterval(tick, TICK_MS);
    return () => {
      cancelled = true;
      clearInterval(interval);
      gate.clear();
      setPreview(null);
    };
  }, [ready, wantPreview]);

  const onFrame = useCallback((dataUrl: string) => {
    gateRef.current.put(dataUrl, Date.now());
  }, []);

  const fallbackToLaptop = enabled && model.kind === 'unavailable';
  let text = '';
  if (enabled) {
    if (model.kind === 'loading') text = 'Camera warnings (this phone): loading the model…';
    else if (model.kind === 'unavailable') text = `Camera warnings (this phone): ${model.reason}; using the laptop.`;
    else if (model.kind === 'ready') {
      const speed = timing ? ` ${Math.round(timing.preMs)} + ${Math.round(timing.inferMs)} ms per frame.` : '';
      text = `Camera warnings (this phone, ${model.provider === 'coreml' ? 'Core ML' : 'CPU'}): on.${speed}${last ? ` Last: ${last.speech}` : ''}`;
    }
  }
  return {
    ready,
    fallbackToLaptop,
    text,
    last: enabled ? last : null,
    onFrame,
    preview: ready ? preview : null,
    timing: ready ? timing : null,
    provider: model.kind === 'ready' ? model.provider : null,
  };
}
