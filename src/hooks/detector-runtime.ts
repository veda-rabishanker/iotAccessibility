/**
 * The live obstacle detector on the phone: YOLOE-26n (the laptop's exact ONNX file) in
 * ONNX Runtime with the Core ML execution provider (Neural Engine / GPU where Core ML can
 * place the layers, CPU for the rest), and Skia to decode the camera JPEG and draw the
 * letterbox natively.
 *
 * Everything that can be missing fails quietly with a reason, so the session falls back to
 * the laptop's warnings:
 * - not iOS (the model is only copied into the iOS app, by plugins/with-detector-model.js);
 * - the model or its prompt file is not in this build (weights are never committed);
 * - the prompt file does not list exactly the WALK words (an old export);
 * - ONNX Runtime is not in this build (Expo Go has no such native module).
 */

import { AlphaType, ColorType, FilterMode, MipmapMode, Skia, type SkSurface } from '@shopify/react-native-skia';
import { File, Paths } from 'expo-file-system';
import type { InferenceSession, Tensor } from 'onnxruntime-react-native';
import { Platform } from 'react-native';

import { rgbaToTensor } from '@/lib/detector/preprocess';
import { statsAreUsable } from '@/lib/detector/quality';
import type { Box } from '@/lib/detector/types';
import { promptsMatch, WALK } from '@/lib/detector/vocab';
import { INPUT_SIZE, LETTERBOX_FILL, letterbox, predictionsToBoxes } from '@/lib/detector/yolo';

export const MODEL_FILE = 'yoloe26n_walk.onnx';
export const PROMPT_FILE = 'yoloe26n_walk.json';

/** Core ML EP flags (onnxruntime coreml_provider_factory.h): ML Program format, fixed shapes. */
const COREML_FLAG_ONLY_ALLOW_STATIC_INPUT_SHAPES = 0x008;
const COREML_FLAG_CREATE_MLPROGRAM = 0x010;

export type FrameResult =
  | { kind: 'skip' }
  | { kind: 'unsteady'; preMs: number }
  | { kind: 'boxes'; boxes: Box[]; width: number; height: number; preMs: number; inferMs: number };

export type DetectorRuntime = {
  /** 'coreml' or 'cpu': which execution provider the session was created with. */
  provider: string;
  /** One frame (a `data:image/jpeg;base64,...` URL or bare base64) to walker boxes. */
  run(jpeg: string): Promise<FrameResult>;
  dispose(): void;
};

export type LoadResult = { ok: true; runtime: DetectorRuntime } | { ok: false; reason: string };

type OrtModule = typeof import('onnxruntime-react-native');

export async function loadDetector(): Promise<LoadResult> {
  if (Platform.OS !== 'ios') return { ok: false, reason: 'phone detector is iOS only for now' };

  let modelUri: string;
  try {
    const model = new File(Paths.bundle, MODEL_FILE);
    const prompts = new File(Paths.bundle, PROMPT_FILE);
    if (!model.exists || !prompts.exists) return { ok: false, reason: 'model not in this build' };
    if (!promptsMatch(await prompts.text())) return { ok: false, reason: 'model words out of date (re-export it)' };
    modelUri = model.uri;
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
  let provider = 'coreml';
  try {
    session = await ort.InferenceSession.create(modelUri, {
      executionProviders: [
        { name: 'coreml', coreMlFlags: COREML_FLAG_CREATE_MLPROGRAM | COREML_FLAG_ONLY_ALLOW_STATIC_INPUT_SHAPES },
        'cpu',
      ],
      graphOptimizationLevel: 'all',
    });
  } catch {
    try {
      provider = 'cpu';
      session = await ort.InferenceSession.create(modelUri, { executionProviders: ['cpu'] });
    } catch {
      return { ok: false, reason: 'model failed to load' };
    }
  }

  const surface: SkSurface | null = Skia.Surface.Make(INPUT_SIZE, INPUT_SIZE);
  if (!surface) {
    void session.release();
    return { ok: false, reason: 'no drawing surface' };
  }
  const inputName = session.inputNames[0];
  const outputName = session.outputNames[0];
  const fill = Skia.Color(`rgb(${LETTERBOX_FILL}, ${LETTERBOX_FILL}, ${LETTERBOX_FILL})`);
  const paint = Skia.Paint();
  let buffer: Float32Array | undefined;

  const run = async (jpeg: string): Promise<FrameResult> => {
    const t0 = performance.now();
    const comma = jpeg.indexOf(',');
    const data = Skia.Data.fromBase64(jpeg.startsWith('data:') && comma >= 0 ? jpeg.slice(comma + 1) : jpeg);
    const image = Skia.Image.MakeImageFromEncoded(data);
    if (!image) {
      data.dispose();
      return { kind: 'skip' };
    }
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
    image.dispose();
    data.dispose();
    if (!(pixels instanceof Uint8Array)) return { kind: 'skip' };

    const prepared = rgbaToTensor(pixels, letter, buffer);
    buffer = prepared.tensor;
    const preMs = performance.now() - t0;
    if (!statsAreUsable(prepared.gray)) return { kind: 'unsteady', preMs };

    const t1 = performance.now();
    const input = new ort.Tensor('float32', prepared.tensor, [1, 3, INPUT_SIZE, INPUT_SIZE]);
    const outputs = await session.run({ [inputName]: input });
    const output: Tensor = outputs[outputName];
    if (output.dims.length !== 3 || output.dims[1] !== 4 + WALK.size) {
      throw new Error(`unexpected output shape ${output.dims.join('x')}`);
    }
    const boxes = predictionsToBoxes(output.data as Float32Array, output.dims, letter, WALK);
    return { kind: 'boxes', boxes, width, height, preMs, inferMs: performance.now() - t1 };
  };

  return {
    ok: true,
    runtime: {
      provider,
      run,
      dispose: () => {
        surface.dispose();
        paint.dispose();
        void session.release();
      },
    },
  };
}
