import { useCallback, useEffect, useRef, useState } from 'react';

import { deliverLiveCue } from '@/hooks/use-live-cues';
import { loadDetector, type DetectorRuntime } from '@/hooks/detector-runtime';
import type { DepthFinding } from '@/lib/detector/policy';
import type { TrackView } from '@/lib/detector/tracker';
import type { Box, Cue } from '@/lib/detector/types';
import {
  DEPTH_PERIOD_MS,
  FRAME_STALE_MS,
  LiveDetectorLoop,
  NewestFrame,
  toLiveCue,
  type LoopInput,
} from '@/lib/detector/live-loop';
import { isUrgent, LiveCueSpeaker, type LiveCue } from '@/lib/live-cues';
import { sameScene, SceneHold, sceneDots, type SceneDot } from '@/lib/session-indicators';

const NO_SCENE: SceneDot[] = [];

/** Look for a frame to run this often; the gate itself limits passes to 8 Hz. */
const TICK_MS = 20;
/** This many failed passes in a row gives up and hands warnings back to the laptop. */
const MAX_FAILURES = 5;
/** Spoken warnings kept for the test screen. */
const LOG_SIZE = 8;
/** The test screen's depth picture is redrawn at most this often. */
const DEPTH_IMAGE_MS = 500;

type ModelState =
  | { kind: 'off' }
  | { kind: 'loading' }
  | { kind: 'ready'; provider: string; depthProvider: string | null; depthMissing: string | null }
  | { kind: 'unavailable'; reason: string };

/** The frame the detector last looked at, what it found there, and the cue it decided on. */
export type DetectionPreview = {
  frameUri: string;
  boxes: Box[];
  /** Weak boxes (only continue tracks), drawn dashed. */
  low: Box[];
  tracks: TrackView[];
  width: number;
  height: number;
  cue: Cue;
  /** Pixels the picture moved since the previous frame (the camera's own motion). */
  shift: [number, number];
  /** The last depth pass: what it saw this pass and what is confirmed (3 passes in a row). */
  depth: { raw: DepthFinding | null; confirmed: DepthFinding | null } | null;
  /** The last depth map as a picture (near = bright), when asked for. */
  depthUri: string | null;
};

export type SpokenEntry = { atMs: number; speech: string; urgent: boolean };

export type DetectorTiming = {
  /** Decode, resize and thumbnail. */
  preMs: number;
  /** Detector model. */
  inferMs: number;
  /** Depth model, on the passes that run it. */
  depthMs: number | null;
  /** Detector passes actually completed per second. */
  passesPerSecond: number;
  /** How old the frame was when its cue was decided (camera to cue on this phone). */
  frameAgeMs: number;
};

export type OnDeviceCuesStatus = {
  /** The model is loaded: mount the camera reader and pass its frames to `onFrame`. */
  ready: boolean;
  /** Enabled, but the phone cannot run the detector: use the laptop's warnings instead. */
  fallbackToLaptop: boolean;
  /** For the screen. */
  text: string;
  last: LiveCue | null;
  /** The last few warnings spoken (or, when muted, that would have been), newest first. */
  spoken: SpokenEntry[];
  onFrame: (dataUrl: string) => void;
  /** What is in view right now (confirmed tracks), for the session screen's dots. Updated
   * only when something appears, leaves or moves. */
  scene: SceneDot[];
  /** Only with `{ preview: true }`: updated after every detector pass (up to 8 Hz). */
  preview: DetectionPreview | null;
  timing: DetectorTiming | null;
  provider: string | null;
  /** 'coreml' / 'cpu' for the depth model, or null when it is not running. */
  depthProvider: string | null;
  /** Why depth is not running, when it is not. */
  depthMissing: string | null;
};

export type OnDeviceOptions = {
  /** Publish frame, boxes, tracks and depth for a test screen (re-renders at 8 Hz). */
  preview?: boolean;
  /** Run the depth model (default true). */
  depth?: boolean;
  /** Also render the depth map as a picture (test screen only). */
  depthImage?: boolean;
  /** Speak and buzz (default true). Muted, warnings are still logged. */
  speak?: boolean;
};

/**
 * Live obstacle warnings worked out on the phone: quality gate, YOLOE-26n, the camera's own
 * motion, tracker, Depth Anything every 250 ms with the corridor check, cue policy, hold
 * memory. Then the same rules and voice as the laptop's warnings (`LiveCueSpeaker`,
 * `deliverLiveCue`): no stale cues, no repeat within 8 s, mid-crossing only approaching
 * vehicles and drops. Only the newest camera frame is ever used, each at most once, at most
 * 8 times a second.
 */
export function useOnDeviceCues(enabled: boolean, crossing: boolean, options: OnDeviceOptions = {}): OnDeviceCuesStatus {
  const wantPreview = options.preview === true;
  const wantDepth = options.depth !== false;
  const wantDepthImage = wantPreview && options.depthImage === true;
  const speak = options.speak !== false;
  const [preview, setPreview] = useState<DetectionPreview | null>(null);
  // Result of loading the model for the current enabled period; null while loading.
  const [loaded, setLoaded] = useState<ModelState | null>(null);
  const model: ModelState = !enabled ? { kind: 'off' } : (loaded ?? { kind: 'loading' });
  const [last, setLast] = useState<LiveCue | null>(null);
  const [spoken, setSpoken] = useState<SpokenEntry[]>([]);
  const [timing, setTiming] = useState<DetectorTiming | null>(null);
  const [scene, setScene] = useState<SceneDot[]>([]);
  const runtimeRef = useRef<DetectorRuntime | null>(null);
  const gateRef = useRef(new NewestFrame<string>());
  const crossingRef = useRef(crossing);
  const speakRef = useRef(speak);
  const depthRef = useRef(wantDepth);
  const depthImageRef = useRef(wantDepthImage);
  useEffect(() => {
    crossingRef.current = crossing;
    speakRef.current = speak;
    depthRef.current = wantDepth;
    depthImageRef.current = wantDepthImage;
  }, [crossing, speak, wantDepth, wantDepthImage]);

  // Load the models while enabled; release them when disabled or unmounted.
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
          setLoaded({
            kind: 'ready',
            provider: result.runtime.provider,
            depthProvider: result.runtime.depthProvider,
            depthMissing: result.runtime.depthMissing,
          });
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
    let lastDepthStartMs = -Infinity;
    let lastDepthImageMs = -Infinity;
    let lastDepthMs: number | null = null;
    let lastDepth: DetectionPreview['depth'] = null;
    let depthUri: string | null = null;
    let smoothed: { preMs: number; inferMs: number; frameAgeMs: number } | null = null;
    let passes: number[] = [];
    let lastTimingUpdate = 0;
    const hold = new SceneHold();
    let shownScene: SceneDot[] = [];
    const showScene = (dots: SceneDot[], nowMs: number) => {
      const next = hold.update(dots, nowMs);
      if (!sameScene(next, shownScene)) {
        shownScene = next;
        setScene(next);
      }
    };

    const publish = (input: LoopInput, frameAtMs: number): Cue => {
      const nowMs = Date.now();
      const cue = loop.step(input, performance.now() / 1000, nowMs / 1000);
      const said = speaker.next(toLiveCue(cue, frameAtMs / 1000, nowMs / 1000), nowMs / 1000, crossingRef.current);
      if (said) {
        if (speakRef.current) deliverLiveCue(said);
        setLast(said);
        setSpoken((log) => [{ atMs: nowMs, speech: said.speech, urgent: isUrgent(said) }, ...log].slice(0, LOG_SIZE));
      }
      return cue;
    };

    const tick = () => {
      const runtime = runtimeRef.current;
      if (cancelled || !runtime) return;
      const nowMs = Date.now();
      const newest = gate.newestAtMs();
      if (newest === null || nowMs - newest > FRAME_STALE_MS) {
        showScene([], nowMs);
        // Camera gone: quiet (clears the held sentence), once a second is plenty.
        if (nowMs - lastMissingMs > 1000) {
          lastMissingMs = nowMs;
          publish({ kind: 'camera-missing' }, nowMs);
        }
        return;
      }
      const frame = gate.take(nowMs);
      if (!frame) return;
      const runDepth = depthRef.current && runtime.depthProvider !== null && nowMs - lastDepthStartMs >= DEPTH_PERIOD_MS;
      if (runDepth) lastDepthStartMs = nowMs;
      runtime
        .run(frame.value, { depth: runDepth })
        .then((result) => {
          if (cancelled) return;
          failures = 0;
          if (result.kind === 'skip') return;
          if (result.kind === 'unsteady') {
            showScene([], Date.now());
            const cue = publish({ kind: 'unsteady' }, frame.atMs);
            if (wantPreview) {
              setPreview((prev) => ({
                frameUri: frame.value,
                boxes: [],
                low: [],
                tracks: [],
                width: prev?.width ?? 640,
                height: prev?.height ?? 480,
                cue,
                shift: [0, 0],
                depth: null,
                depthUri: prev?.depthUri ?? null,
              }));
            }
            return;
          }
          const monoNow = performance.now() / 1000;
          if (result.depth) {
            lastDepth = loop.depth(result.depth.map, result.boxes, result.width, result.height, monoNow);
            lastDepthMs = lastDepthMs === null ? result.depth.ms : 0.8 * lastDepthMs + 0.2 * result.depth.ms;
            if (depthImageRef.current && nowMs - lastDepthImageMs >= DEPTH_IMAGE_MS) {
              lastDepthImageMs = nowMs;
              depthUri = runtime.depthImage(result.depth.map);
            }
          }
          const cue = publish(
            {
              kind: 'boxes',
              boxes: result.boxes,
              low: result.low,
              width: result.width,
              height: result.height,
              thumb: result.thumb,
            },
            frame.atMs,
          );
          showScene(sceneDots(loop.tracks, result.width), Date.now());
          if (wantPreview) {
            setPreview({
              frameUri: frame.value,
              boxes: result.boxes,
              low: result.low,
              tracks: loop.tracks,
              width: result.width,
              height: result.height,
              cue,
              shift: loop.shift,
              depth: depthRef.current ? lastDepth : null,
              depthUri: depthImageRef.current ? depthUri : null,
            });
          }
          const doneMs = Date.now();
          const sample = { preMs: result.preMs, inferMs: result.inferMs, frameAgeMs: doneMs - frame.atMs };
          smoothed = smoothed
            ? {
                preMs: 0.8 * smoothed.preMs + 0.2 * sample.preMs,
                inferMs: 0.8 * smoothed.inferMs + 0.2 * sample.inferMs,
                frameAgeMs: 0.8 * smoothed.frameAgeMs + 0.2 * sample.frameAgeMs,
              }
            : sample;
          passes = [...passes.filter((t) => doneMs - t < 2000), doneMs];
          if (doneMs - lastTimingUpdate > 1000) {
            lastTimingUpdate = doneMs;
            setTiming({ ...smoothed, depthMs: lastDepthMs, passesPerSecond: passes.length / 2 });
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
      hold.clear();
      setPreview(null);
      setScene([]);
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
      const speed = timing ? ` ${Math.round(timing.preMs + timing.inferMs)} ms per frame.` : '';
      const depth = model.depthProvider ? '' : ' No depth.';
      text = `Camera warnings (this phone, ${model.provider === 'coreml' ? 'Core ML' : 'CPU'}): on.${depth}${speed}${last ? ` Last: ${last.speech}` : ''}`;
    }
  }
  return {
    ready,
    fallbackToLaptop,
    text,
    last: enabled ? last : null,
    spoken: enabled ? spoken : [],
    onFrame,
    scene: ready ? scene : NO_SCENE,
    preview: ready ? preview : null,
    timing: ready ? timing : null,
    provider: model.kind === 'ready' ? model.provider : null,
    depthProvider: model.kind === 'ready' && wantDepth ? model.depthProvider : null,
    depthMissing: model.kind === 'ready' ? (wantDepth ? model.depthMissing : 'depth switched off') : null,
  };
}
