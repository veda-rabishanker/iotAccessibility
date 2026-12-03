/**
 * What each detector output index means to a walker. Mirrors
 * `computer-vision/detector/vocab.py` (the WALK vocabulary of the live YOLOE-26n model, and
 * COCO for completeness). The order of `WALK_PROMPTS` is the exported model's class order, so
 * a model whose prompt file does not list exactly these prompts is refused, as on the laptop.
 *
 * Pure logic (no React Native imports) so it runs under `node --test`.
 */

export type ClassInfo = {
  className: string;
  rank: number;
  spoken: string;
  mover: boolean;
};

export type Vocabulary = {
  name: string;
  byIndex: ReadonlyMap<number, ClassInfo>;
  size: number;
};

export function lookup(vocab: Vocabulary, index: number): ClassInfo | null {
  return vocab.byIndex.get(index) ?? null;
}

const info = (className: string, rank: number, spoken: string, mover: boolean): ClassInfo => ({
  className,
  rank,
  spoken,
  mover,
});

const VEHICLE = info('vehicle', 3, 'Vehicle', true);
const BIKE = info('bike', 3, 'Bike', true);
const SCOOTER = info('scooter', 3, 'Scooter', true);
const PERSON = info('person', 2, 'Person', true);
const DOG = info('dog', 2, 'Dog', true);
const POLE = info('pole', 2, 'Pole', false);
const BARRIER = info('barrier', 2, 'Barrier', false);
const HYDRANT = info('hydrant', 2, 'Hydrant', false);
const BIN = info('bin', 2, 'Bin', false);
const BENCH = info('bench', 2, 'Bench', false);
const BRANCH = info('branch', 2, 'Branch', false);
const CAR_DOOR = info('car_door', 3, 'Car door', false);
const BAG = info('bag', 1, 'Bag', false);
const CHAIR = info('chair', 2, 'Chair', false);
const TABLE = info('table', 2, 'Table', false);
const DOOR = info('door', 1, 'Door', false);
const STAIRS = info('stairs', 3, 'Stairs', false);

export const COCO: Vocabulary = {
  name: 'coco',
  byIndex: new Map<number, ClassInfo>([
    [0, PERSON],
    [1, BIKE],
    [2, VEHICLE],
    [3, BIKE],
    [5, VEHICLE],
    [7, VEHICLE],
    [10, HYDRANT],
    [13, BENCH],
    [16, DOG],
    [24, BAG],
    [26, BAG],
    [28, BAG],
  ]),
  size: 80,
};

/** Street prompts (shared by the live and mapping models on the laptop). */
export const STREET_PROMPTS: readonly (readonly [string, ClassInfo])[] = [
  ['car', VEHICLE],
  ['bus', VEHICLE],
  ['truck', VEHICLE],
  ['bicycle', BIKE],
  ['motorcycle', BIKE],
  ['electric scooter', SCOOTER],
  ['person', PERSON],
  ['dog', DOG],
  ['pole', POLE],
  ['bollard', POLE],
  ['sign post', POLE],
  ['traffic cone', BARRIER],
  ['construction barrier', BARRIER],
  ['fire hydrant', HYDRANT],
  ['trash can', BIN],
  ['bench', BENCH],
  ['tree branch', BRANCH],
  ['open car door', CAR_DOOR],
];

/** Indoor prompts, live model only. */
export const INDOOR_PROMPTS: readonly (readonly [string, ClassInfo])[] = [
  ['chair', CHAIR],
  ['table', TABLE],
  ['door', DOOR],
  ['stairs', STAIRS],
];

/** (prompt, meaning). Order is the exported YOLOE class order. */
export const WALK_PROMPTS: readonly (readonly [string, ClassInfo])[] = [...STREET_PROMPTS, ...INDOOR_PROMPTS];

export const WALK: Vocabulary = {
  name: 'walk',
  byIndex: new Map(WALK_PROMPTS.map(([, meaning], index) => [index, meaning] as const)),
  size: WALK_PROMPTS.length,
};

export const SPOKEN_BY_CLASS: ReadonlyMap<string, string> = new Map(
  [...COCO.byIndex.values(), ...WALK.byIndex.values()].map((c) => [c.className, c.spoken] as const),
);

export function walkPrompts(): string[] {
  return WALK_PROMPTS.map(([prompt]) => prompt);
}

/** The prompt list from an exported model's `.json` file, or null if unreadable. */
export function readPrompts(json: string): string[] | null {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const prompts = (data as Record<string, unknown>).prompts;
  if (!Array.isArray(prompts) || !prompts.every((p) => typeof p === 'string')) return null;
  return prompts as string[];
}

/** True when the prompt file lists exactly `expected` (default the WALK prompts). */
export function promptsMatch(json: string, expected: readonly string[] = walkPrompts()): boolean {
  const prompts = readPrompts(json);
  return prompts !== null && prompts.length === expected.length && prompts.every((p, i) => p === expected[i]);
}
