/**
 * The walker's height, asked once at onboarding, sets how high the collar camera sits:
 * the top of the sternum is at roughly 72% of standing height. The camera's distance
 * estimates need that height (with the tilt it measures itself while walking; see
 * computer-vision/detector/tilt.py, which uses the same 0.72).
 *
 * Pure functions only, so they run under Node's test runner:
 *   node --experimental-strip-types --test src/lib/height.test.ts
 */

export const COLLAR_HEIGHT_RATIO = 0.72;
export const MIN_HEIGHT_M = 1.0;
export const MAX_HEIGHT_M = 2.3;
/** Used until the walker gives their height. */
export const DEFAULT_HEIGHT_M = 1.7;

const CM_PER_IN = 2.54;

const WORDS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50,
  sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100,
};

/** "five foot nine" -> "5 foot 9"; "one seventy five" -> "1 75"; "a hundred and seventy" -> "170". */
function wordsToDigits(text: string): string {
  const tokens = text.split(/\s+/);
  const out: string[] = [];
  let pending: number | null = null;
  const flush = () => {
    if (pending !== null) out.push(String(pending));
    pending = null;
  };
  for (const raw of tokens) {
    const word = raw.replace(/[^a-z]/g, '');
    if (word === 'and' || word === 'a') {
      if (pending !== null) continue;
      if (word === 'a') continue;
    }
    if (word in WORDS) {
      const n = WORDS[word];
      if (n === 100) pending = (pending ?? 1) * 100;
      else if (pending !== null && pending >= 100) pending += n;
      else if (pending !== null && pending >= 20 && pending % 10 === 0 && n < 10) pending += n;
      else {
        flush();
        pending = n;
      }
    } else {
      flush();
      out.push(raw);
    }
  }
  flush();
  return out.join(' ');
}

function inRange(m: number): number | null {
  return m >= MIN_HEIGHT_M && m <= MAX_HEIGHT_M ? Math.round(m * 1000) / 1000 : null;
}

/**
 * A spoken or typed height -> metres, or null if it can't be read or is not a plausible
 * adult height. Accepts feet and inches ("5'9", "5 ft 9 in", "5 foot 9", "5 9",
 * "five foot nine"), inches ("69 in"), centimetres ("175", "175 cm") and metres
 * ("1.75", "1.75 m", "1 75").
 */
export function parseHeight(input: string): number | null {
  let text = input.toLowerCase().replace(/[”″]/g, '"').replace(/[’′]/g, "'").trim();
  if (!text) return null;
  text = wordsToDigits(text);
  const nums = (text.match(/\d+(?:[.,]\d+)?/g) ?? []).map((n) => Number(n.replace(',', '.')));
  if (nums.length === 0) return null;

  const feet = /(\d+(?:\.\d+)?)\s*(?:'|ft\b|feet\b|foot\b)/.exec(text);
  if (feet) {
    const ft = Number(feet[1]);
    const rest = text.slice(feet.index + feet[0].length);
    const inch = /(\d+(?:\.\d+)?)/.exec(rest);
    return inRange(((ft * 12 + (inch ? Number(inch[1]) : 0)) * CM_PER_IN) / 100);
  }
  if (/\bcm\b|centi/.test(text)) return inRange(nums[0] / 100);
  if (/\bin\b|inch/.test(text)) return inRange((nums[0] * CM_PER_IN) / 100);
  if (/\bm\b|met(er|re)/.test(text) && nums[0] < 3) {
    return inRange(nums.length >= 2 && Number.isInteger(nums[0]) ? nums[0] + nums[1] / 100 : nums[0]);
  }

  if (nums.length >= 2) {
    const [a, b] = nums;
    if (a >= 4 && a <= 7 && b < 12) return inRange(((a * 12 + b) * CM_PER_IN) / 100); // "5 9"
    if (a === 1 || a === 2) return inRange(a + b / 100); // "1 75" said as "one seventy five"
  }
  const n = nums[0];
  if (n >= 100 && n <= 230) return inRange(n / 100); // centimetres
  if (n >= 1 && n <= 2.3) return inRange(n); // metres
  if (n >= 48 && n <= 90) return inRange((n * CM_PER_IN) / 100); // inches
  return null;
}

/** Collar camera height for a walker of this height. */
export function cameraHeightM(bodyHeightM: number): number {
  return Math.round(COLLAR_HEIGHT_RATIO * bodyHeightM * 100) / 100;
}

/** 1.753 -> "5 feet 9 inches (175 centimetres)", for speech. */
export function heightSpoken(m: number): string {
  const totalIn = Math.round((m * 100) / CM_PER_IN);
  const ft = Math.floor(totalIn / 12);
  const inch = totalIn % 12;
  return `${ft} feet ${inch} inch${inch === 1 ? '' : 'es'} (${Math.round(m * 100)} centimetres)`;
}

/** 1.753 -> "5 ft 9 in · 175 cm", for the screen. */
export function heightShort(m: number): string {
  const totalIn = Math.round((m * 100) / CM_PER_IN);
  return `${Math.floor(totalIn / 12)} ft ${totalIn % 12} in · ${Math.round(m * 100)} cm`;
}

/** One inch taller or shorter, kept in range. */
export function stepHeight(m: number, inches: number): number {
  const next = Math.round((m * 100) / CM_PER_IN) + inches;
  return Math.min(MAX_HEIGHT_M, Math.max(MIN_HEIGHT_M, (next * CM_PER_IN) / 100));
}
