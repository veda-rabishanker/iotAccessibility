import assert from 'node:assert/strict';
import test from 'node:test';

import { addCell, cellLabel, letterFor, type Dot } from './braille';

test('every letter of the alphabet has its Grade 1 cell', () => {
  const cells: Dot[][] = [
    [1], [1, 2], [1, 4], [1, 4, 5], [1, 5], [1, 2, 4], [1, 2, 4, 5], [1, 2, 5], [2, 4], [2, 4, 5],
    [1, 3], [1, 2, 3], [1, 3, 4], [1, 3, 4, 5], [1, 3, 5], [1, 2, 3, 4], [1, 2, 3, 4, 5], [1, 2, 3, 5], [2, 3, 4], [2, 3, 4, 5],
    [1, 3, 6], [1, 2, 3, 6], [2, 4, 5, 6], [1, 3, 4, 6], [1, 3, 4, 5, 6], [1, 3, 5, 6],
  ];
  assert.equal(cells.map((c) => letterFor(c)).join(''), 'abcdefghijklmnopqrstuvwxyz');
});

test('the order dots are pressed in does not matter', () => {
  assert.equal(letterFor([4, 1]), 'c');
  assert.equal(letterFor([5, 1, 4, 1]), 'd');
});

test('the status line names the dots and the letter', () => {
  assert.equal(cellLabel([1, 4]), 'Dots 1 4 = c');
  assert.equal(cellLabel([]), 'No dots');
  assert.equal(cellLabel([3, 6]), 'Dots 3 6: not a letter');
  assert.equal(cellLabel([3, 4, 5, 6]), 'Dots 3 4 5 6 = number sign');
  assert.equal(cellLabel([1, 2], true), 'Dots 1 2 = 2');
});

test('words are capitalised like place names', () => {
  let t = { text: '', numberMode: false };
  for (const c of [[1, 2, 3], [2, 4], [1, 2]] as Dot[][]) t = addCell(t.text, c, t.numberMode) ?? t;
  assert.equal(t.text, 'Lib');
  assert.equal(addCell('Main ', [2, 3, 4], false)?.text, 'Main S');
});

test('the number sign turns a-j into digits', () => {
  let t = addCell('', [3, 4, 5, 6], false)!;
  assert.deepEqual(t, { text: '', numberMode: true });
  t = addCell(t.text, [1], t.numberMode)!;
  t = addCell(t.text, [2, 4, 5], t.numberMode)!;
  assert.equal(t.text, '10');
});

test('dots that are not a letter add nothing', () => {
  assert.equal(addCell('A', [3, 6], false), null);
});
