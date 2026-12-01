/// <reference types="node" />
// Run: node --experimental-strip-types --test src/lib/height.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { cameraHeightM, heightShort, heightSpoken, parseHeight, stepHeight } from './height.ts';

const FIVE_NINE = 1.753; // 69 inches

function near(actual: number | null, expected: number, label: string) {
  assert.ok(actual !== null && Math.abs(actual - expected) < 0.006, `${label}: got ${actual}, expected ${expected}`);
}

test('feet and inches, however they are written or dictated', () => {
  for (const said of ["5'9", '5\' 9"', '5’9”', '5 ft 9', '5 ft 9 in', '5 foot 9', '5 feet 9 inches', '5 9', 'five foot nine', 'Five feet nine inches']) {
    near(parseHeight(said), FIVE_NINE, said);
  }
  near(parseHeight('6 foot'), 1.829, '6 foot');
  near(parseHeight("5'"), 1.524, "5'");
});

test('centimetres, metres and inches', () => {
  near(parseHeight('175'), 1.75, '175');
  near(parseHeight('175 cm'), 1.75, '175 cm');
  near(parseHeight('175 centimetres'), 1.75, '175 centimetres');
  near(parseHeight('one hundred and seventy five'), 1.75, 'one hundred and seventy five');
  near(parseHeight('1.75'), 1.75, '1.75');
  near(parseHeight('1,75 m'), 1.75, '1,75 m');
  near(parseHeight('1 75'), 1.75, '1 75');
  near(parseHeight('one seventy five'), 1.75, 'one seventy five');
  near(parseHeight('1 metre 75'), 1.75, '1 metre 75');
  near(parseHeight('69 inches'), FIVE_NINE, '69 inches');
  near(parseHeight('69'), FIVE_NINE, '69');
});

test('nonsense and impossible heights are refused', () => {
  for (const said of ['', 'tall', '3 cm', '400', '12 feet', '0.5', 'about average']) {
    assert.equal(parseHeight(said), null, said);
  }
});

test('collar height is 72% of body height', () => {
  assert.equal(cameraHeightM(1.75), 1.26);
  assert.equal(cameraHeightM(1.6), 1.15);
});

test('spoken and short forms, and inch steps', () => {
  assert.equal(heightSpoken(FIVE_NINE), '5 feet 9 inches (175 centimetres)');
  assert.equal(heightShort(FIVE_NINE), '5 ft 9 in · 175 cm');
  near(stepHeight(FIVE_NINE, 1), 1.778, 'one inch taller');
  near(stepHeight(FIVE_NINE, -1), 1.727, 'one inch shorter');
  assert.equal(stepHeight(2.3, 5), 2.3);
});
