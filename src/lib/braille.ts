/**
 * Six-dot braille entry (English, Grade 1, uncontracted): the dots pressed for one cell ->
 * the letter. The number sign (dots 3 4 5 6) makes the following a-j cells digits 1-0 until
 * a space. Pure logic so it runs under `node --test`.
 */

export type Dot = 1 | 2 | 3 | 4 | 5 | 6;

const LETTERS: Record<string, string> = {
  '1': 'a', '12': 'b', '14': 'c', '145': 'd', '15': 'e', '124': 'f', '1245': 'g', '125': 'h', '24': 'i', '245': 'j',
  '13': 'k', '123': 'l', '134': 'm', '1345': 'n', '135': 'o', '1234': 'p', '12345': 'q', '1235': 'r', '234': 's', '2345': 't',
  '136': 'u', '1236': 'v', '2456': 'w', '1346': 'x', '13456': 'y', '1356': 'z',
};
const DIGITS: Record<string, string> = { a: '1', b: '2', c: '3', d: '4', e: '5', f: '6', g: '7', h: '8', i: '9', j: '0' };
export const NUMBER_SIGN = '3456';

/** Dots as the usual spoken key, "14" for dots 1 and 4. */
export function cellKey(dots: Iterable<Dot>): string {
  return [...new Set(dots)].sort((a, b) => a - b).join('');
}

/** The letter for these dots, or null if they are not a letter. */
export function letterFor(dots: Iterable<Dot>): string | null {
  return LETTERS[cellKey(dots)] ?? null;
}

/** "Dots 1 4 = c" for the status line (and screen reader). */
export function cellLabel(dots: Iterable<Dot>, numberMode = false): string {
  const key = cellKey(dots);
  if (!key) return 'No dots';
  const spaced = key.split('').join(' ');
  if (key === NUMBER_SIGN) return `Dots ${spaced} = number sign`;
  const letter = LETTERS[key];
  if (!letter) return `Dots ${spaced}: not a letter`;
  return `Dots ${spaced} = ${numberMode && DIGITS[letter] ? DIGITS[letter] : letter}`;
}

/**
 * Adds one cell to `text`. Returns the new text and whether number mode is on afterwards,
 * or null when the dots are not a letter (nothing added).
 */
export function addCell(text: string, dots: Iterable<Dot>, numberMode: boolean): { text: string; numberMode: boolean } | null {
  const key = cellKey(dots);
  if (key === NUMBER_SIGN) return { text, numberMode: true };
  const letter = LETTERS[key];
  if (!letter) return null;
  if (numberMode && DIGITS[letter]) return { text: text + DIGITS[letter], numberMode: true };
  // Capitalise the first letter of each word, as place names are written.
  const startOfWord = text === '' || text.endsWith(' ');
  return { text: text + (startOfWord ? letter.toUpperCase() : letter), numberMode: false };
}
