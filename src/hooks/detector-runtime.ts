/**
 * The live obstacle models on the phone, in ONNX Runtime with the Core ML execution provider
 * (Neural Engine / GPU where Core ML can place the layers, CPU for the rest), and Skia to
 * decode the camera JPEG and resize it natively:
 * - YOLOE-26n (`yoloe26n_walk.onnx`, the laptop's exact file): named obstacles and movers.
 * - Depth Anything V2 Small (`depth_phone.onnx`, from `computer-vision/tools/export_depth.py`:
 *   standard operators and a fixed 182x238 input so Core ML can take it): anything in the path.
 *   Optional: without it the detector runs alone.
 * - A 64x48 grey thumbnail per frame for the camera's own motion and the "still" test.
 *
 * Everything that can be missing fails quietly with a reason, so the session falls back to
 * the laptop's warnings:
 * - not iOS (the models are only copied into the iOS app, by plugins/with-detector-model.js);
 * - the detector or its prompt file is not in this build (weights are never committed);
 * - the prompt file does not list exactly the WALK words (an old export);
 * - ONNX Runtime is not in this build (Expo Go has no such native module).
 */

import {
  AlphaType,
  ColorType,
  FilterMode,
  ImageFormat,
  MipmapMode,
  Skia,
  type SkImage,
  type SkSurface,
} from '@shopify/react-native-skia';
import { File, Paths } from 'expo-file-system';
import type { InferenceSession, Tensor } from 'onnxruntime-react-native';
import { Platform } from 'react-native';

import { depthToRgba, type DepthMap } from '@/lib/detector/corridor';
import { THUMB } from '@/lib/detector/motion';
import { DEPTH_HEIGHT, DEPTH_WIDTH, rgbaToDepthTensor, rgbaToGray, rgbaToTensor } from '@/lib/detector/preprocess';
import { statsAreUsable } from '@/lib/detector/quality';
import { LOW_CONFIDENCE_MIN } from '@/lib/detector/tracker';
import type { Box } from '@/lib/detector/types';
import { promptsMatch, WALK } from '@/lib/detector/vocab';
import { CONFIDENCE_MIN, INPUT_SIZE, LETTERBOX_FILL, letterbox, predictionsToBoxes } from '@/lib/detector/yolo';

export const MODEL_FILE = 'yoloe26n_walk.onnx';
export const PROMPT_FILE = 'yoloe26n_walk.json';
export const DEPTH_FILE = 'depth_phone.onnx';

/** Core ML EP flags (onnxruntime coreml_provider_factory.h): ML Program format, fixed shapes. */
const COREML_FLAG_ONLY_ALLOW_STATIC_INPUT_SHAPES = 0x008;
const COREML_FLAG_CREATE_MLPROGRAM = 0x010;

export type FrameDepth = { map: DepthMap; ms: number };

export type FrameResult =
  | { kind: 'skip' }
  | { kind: 'unsteady'; preMs: number }
  | {
      kind: 'boxes';
      /** Full-score boxes (at least `CONFIDENCE_MIN`). */
      boxes: Box[];
      /** Weaker boxes that may only continue a track. */
      low: Box[];
      width: number;
      height: number;
      /** 64x48 grey thumbnail, 0-255. */
      thumb: Float32Array;
      /** The depth map, when asked for and the depth model is in this build. */
      depth: FrameDepth | null;
      preMs: number;
      inferMs: number;
    };

export type DetectorRuntime = {
  /** 'coreml' or 'cpu': which execution provider the detector session was created with. */
  provider: string;
  /** Same for the depth model, or null when it is not in this build. */
  depthProvider: string | null;
  /** Why there is no depth model, when there is none. */
  depthMissing: string | null;
  /** One frame (a `data:image/jpeg;base64,...` URL or bare base64) to boxes (and depth). */
  run(jpeg: string, options?: { depth?: boolean }): Promise<FrameResult>;
  /** For the test screen: a depth map as a PNG data URL. */
  depthImage(map: DepthMap): string | null;
  dispose(): void;
};

export type LoadResult = { ok: true; runtime: DetectorRuntime } | { ok: false; reason: string };

type OrtModule = typeof import('onnxruntime-react-native');

async function createSession(ort: OrtModule, uri: string): Promise<{ session: InferenceSession; provider: string }> {
  try {
    const session = await ort.InferenceSession.create(uri, {
      executionProviders: [
        { name: 'coreml', coreMlFlags: COREML_FLAG_CREATE_MLPROGRAM | COREML_FLAG_ONLY_ALLOW_STATIC_INPUT_SHAPES },
        'cpu',
      ],
      graphOptimizationLevel: 'all',
    });
    return { session, provider: 'coreml' };
  } catch {
    const session = await ort.InferenceSession.create(uri, { executionProviders: ['cpu'] });
    return { session, provider: 'cpu' };
  }
}

/** Draw `image` scaled into the whole of `surface` and read its RGBA pixels back. */
function drawScaled(surface: SkSurface, image: SkImage, width: number, height: number, paint: ReturnType<typeof Skia.Paint>): Uint8Array | null {
  const canvas = surface.getCanvas();
  canvas.drawImageRectOptions(
    image,
    Skia.XYWHRect(0, 0, image.width(), image.height()),
    Skia.XYWHRect(0, 0, width, height),
    FilterMode.Linear, // averaging when shrinking, like cv2's INTER_AREA
    MipmapMode.Linear,
    paint,
  );
  surface.flush();
  const snapshot = surface.makeImageSnapshot();
  const pixels = snapshot.readPixels(0, 0, { width, height, colorType: ColorType.RGBA_8888, alphaType: AlphaType.Unpremul });
  snapshot.dispose();
  return pixels instanceof Uint8Array ? pixels : null;
}

export async function loadDetector(): Promise<LoadResult> {
  if (Platform.OS !== 'ios') return { ok: false, reason: 'phone detector is iOS only for now' };

  let modelUri: string;
  let depthUri: string | null = null;
  try {
    const model = new File(Paths.bundle, MODEL_FILE);
    const prompts = new File(Paths.bundle, PROMPT_FILE);
    if (!model.exists || !prompts.exists) return { ok: false, reason: 'model not in this build' };
    if (!promptsMatch(await prompts.text())) return { ok: false, reason: 'model words out of date (re-export it)' };
    modelUri = model.uri;
    const depthFile = new File(Paths.bundle, DEPTH_FILE);
    if (depthFile.exists) depthUri = depthFile.uri;
  } catch {
    return { ok: false, reason: 'model not in this build' };
  }

  let ort: OrtModule;
  try {
    // Loaded only here: importing it in Expo Go (no native module) throws.
    ort = await import('onnxruntime-react-native');
  } catch {
    return { ok: false, reason: 'needs a development build' };
  }

  let session: InferenceSession;
  let provider: string;
  try {
    ({ session, provider } = await createSession(ort, modelUri));
  } catch {
    return { ok: false, reason: 'model failed to load' };
  }

  let depthSession: InferenceSession | null = null;
  let depthProvider: string | null = null;
  let depthMissing: string | null = depthUri ? null : 'depth model not in this build';
  if (depthUri) {
    try {
      ({ session: depthSession, provider: depthProvider } = await createSession(ort, depthUri));
    } catch {
      depthMissing = 'depth model failed to load';
    }
  }

  const surface: SkSurface | null = Skia.Surface.Make(INPUT_SIZE, INPUT_SIZE);
  const thumbSurface: SkSurface | null = Skia.Surface.Make(THUMB[0], THUMB[1]);
  const depthSurface: SkSurface | null = depthSession ? Skia.Surface.Make(DEPTH_WIDTH, DEPTH_HEIGHT) : null;
  if (!surface || !thumbSurface) {
    void session.release();
    if (depthSession) void depthSession.release();
    return { ok: false, reason: 'no drawing surface' };
  }
  const inputName = session.inputNames[0];
  const outputName = session.outputNames[0];
  const fill = Skia.Color(`rgb(${LETTERBOX_FILL}, ${LETTERBOX_FILL}, ${LETTERBOX_FILL})`);
  const paint = Skia.Paint();
  let buffer: Float32Array | undefined;
  let depthBuffer: Float32Array | undefined;
  let depthBroken = false;

  const runDepth = async (image: SkImage): Promise<FrameDepth | null> => {
    if (!depthSession || !depthSurface || depthBroken) return null;
    const t0 = performance.now();
    try {
      const pixels = drawScaled(depthSurface, image, DEPTH_WIDTH, DEPTH_HEIGHT, paint);
      if (!pixels) return null;
      depthBuffer = rgbaToDepthTensor(pixels, DEPTH_WIDTH, DEPTH_HEIGHT, depthBuffer);
      const input = new ort.Tensor('float32', depthBuffer, [1, 3, DEPTH_HEIGHT, DEPTH_WIDTH]);
      const outputs = await depthSession.run({ [depthSession.inputNames[0]]: input });
      const output: Tensor = outputs[depthSession.outputNames[0]];
      const dims = output.dims;
      const height = dims[dims.length - 2];
      const width = dims[dims.length - 1];
      // Copy: the output buffer belongs to ONNX Runtime.
      const data = Float32Array.from(output.data as Float32Array);
      return { map: { data, width, height }, ms: performance.now() - t0 };
    } catch {
      depthBroken = true; // keep the detector running without depth
      return null;
    }
  };

  const run = async (jpeg: string, options: { depth?: boolean } = {}): Promise<FrameResult> => {
    const t0 = performance.now();
    const comma = jpeg.indexOf(',');
    const data = Skia.Data.fromBase64(jpeg.startsWith('data:') && comma >= 0 ? jpeg.slice(comma + 1) : jpeg);
    const image = Skia.Image.MakeImageFromEncoded(data);
    if (!image) {
      data.dispose();
      return { kind: 'skip' };
    }
    try {
      const width = image.width();
      const height = image.height();
      const letter = letterbox(width, height);
      const canvas = surface.getCanvas();
      canvas.clear(fill);
      canvas.drawImageRectOptions(
        image,
        Skia.XYWHRect(0, 0, width, height),
        Skia.XYWHRect(letter.left, letter.top, letter.newWidth, letter.newHeight),
        FilterMode.Nearest, // yolo.py resizes with nearest neighbour; VGA needs no resize at all
        MipmapMode.None,
        paint,
      );
      surface.flush();
      const snapshot = surface.makeImageSnapshot();
      const pixels = snapshot.readPixels(0, 0, {
        width: INPUT_SIZE,
        height: INPUT_SIZE,
        colorType: ColorType.RGBA_8888,
        alphaType: AlphaType.Unpremul,
      });
      snapshot.dispose();
      if (!(pixels instanceof Uint8Array)) return { kind: 'skip' };

      const prepared = rgbaToTensor(pixels, letter, buffer);
      buffer = prepared.tensor;
      if (!statsAreUsable(prepared.gray)) return { kind: 'unsteady', preMs: performance.now() - t0 };
      const thumbPixels = drawScaled(thumbSurface, image, THUMB[0], THUMB[1], paint);
      if (!thumbPixels) return { kind: 'skip' };
      const thumb = rgbaToGray(thumbPixels, THUMB[0] * THUMB[1]);
      const preMs = performance.now() - t0;

      const t1 = performance.now();
      const input = new ort.Tensor('float32', prepared.tensor, [1, 3, INPUT_SIZE, INPUT_SIZE]);
      const outputs = await session.run({ [inputName]: input });
      const output: Tensor = outputs[outputName];
      if (output.dims.length !== 3 || output.dims[1] !== 4 + WALK.size) {
        throw new Error(`unexpected output shape ${output.dims.join('x')}`);
      }
      const decoded = predictionsToBoxes(output.data as Float32Array, output.dims, letter, WALK, LOW_CONFIDENCE_MIN);
      const inferMs = performance.now() - t1;
      const boxes = decoded.filter((b) => b.confidence >= CONFIDENCE_MIN);
      const low = decoded.filter((b) => b.confidence < CONFIDENCE_MIN);

      const depth = options.depth ? await runDepth(image) : null;
      return { kind: 'boxes', boxes, low, width, height, thumb, depth, preMs, inferMs };
    } finally {
      image.dispose();
      data.dispose();
    }
  };

  const depthImage = (map: DepthMap): string | null => {
    const bytes = Skia.Data.fromBytes(depthToRgba(map));
    const image = Skia.Image.MakeImage(
      { width: map.width, height: map.height, colorType: ColorType.RGBA_8888, alphaType: AlphaType.Unpremul },
      bytes,
      map.width * 4,
    );
    bytes.dispose();
    if (!image) return null;
    const encoded = image.encodeToBase64(ImageFormat.PNG);
    image.dispose();
    return encoded ? `data:image/png;base64,${encoded}` : null;
  };

  return {
    ok: true,
    runtime: {
      provider,
      depthProvider: depthSession ? depthProvider : null,
      depthMissing,
      run,
      depthImage,
      dispose: () => {
        surface.dispose();
        thumbSurface.dispose();
        depthSurface?.dispose();
        paint.dispose();
        void session.release();
        if (depthSession) void depthSession.release();
      },
    },
  };
}
