'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  encodeText, gridToText, gridToLines, isDrawing, decodeCode, isValidCode, NEWLINE, SPRING, CODE_BY_CHAR,
} = require('../lib/characters');

const show = (text, options) => encodeText(text, options).map((code) => decodeCode(code, options)).join('');

test('encodes letters, digits and punctuation', () => {
  assert.deepEqual(encodeText('Az 190!'), [1, 26, 0, 27, 35, 36, 37]);
  assert.deepEqual(encodeText('.,/?:;\'"%&=+-()$#@'), [56, 55, 59, 60, 50, 49, 52, 53, 54, 47, 48, 46, 44, 41, 42, 40, 39, 38]);
});

test('every character survives a round trip', () => {
  for (const [char, code] of Object.entries(CODE_BY_CHAR)) {
    assert.deepEqual(encodeText(char), [code]);
    assert.equal(decodeCode(code), char);
  }
});

test('replaces characters the board lacks', () => {
  assert.equal(show('Één café à la crème'), 'EEN CAFE A LA CREME');
  assert.equal(show('Straße Ærø Łódź œuvre'), 'STRASSE AERO LODZ OEUVRE');
  assert.equal(show('“Hi” ‘yo’ – [a] {b} c_d…'), '"HI" \'YO\' - (A) (B) C-D...');
  assert.equal(show('€ 5 of £3'), 'EUR 5 OF GBP3');
  assert.equal(show('½ ² ™'), '1/2 2 TM');
  assert.equal(show('Feest 🎉!'), 'FEEST !');
});

test('shows a degree sign or a heart, depending on the board', () => {
  assert.deepEqual(encodeText('21°C'), [28, 27, 62, 3]);
  assert.deepEqual(encodeText('21°C', { heart: true }), [28, 27, 3]);
  assert.deepEqual(encodeText('I❤️U', { heart: true }), [9, 62, 21]);
  assert.deepEqual(encodeText('I❤️U'), [9, 63, 21]);
  assert.equal(decodeCode(62, { heart: true }), '❤');
});

test('reads codes, colour names and emoji', () => {
  assert.deepEqual(encodeText('{63}{red}{ROOD}🟥🔴'), [63, 63, 63, 63, 63]);
  assert.deepEqual(encodeText('a{fill}b\nc\r\nd'), [1, SPRING, 2, NEWLINE, 3, NEWLINE, 4]);
  assert.deepEqual(encodeText('{99}'), [41, 35, 35, 42]);
  assert.throws(() => encodeText('{99}', { strict: true }), RangeError);
  assert.throws(() => encodeText('{constructor}', { strict: true }), RangeError);
});

test('copes with values that aren\'t text', () => {
  assert.deepEqual(encodeText(/** @type {any} */ (null)), []);
  assert.deepEqual(encodeText(/** @type {any} */ (12)), [27, 28]);
  assert.equal(isValidCode(43), false);
  assert.equal(isValidCode('1'), false);
});

test('turns a board back into text', () => {
  const grid = [[63, 8, 9, 0], [0, 25, 15, 0]];
  assert.equal(gridToText(grid), 'HI YO');
  assert.equal(gridToLines(grid), '🟥HI\n YO');
  assert.equal(gridToText([[63, 63], [66, 0]]), '🟥🟩');
  assert.equal(gridToText([[0, 0]]), '');
});

test('keeps a drawing in one piece', () => {
  const drawing = [[65, 0, 65], [0, 67, 0]];
  assert.equal(gridToLines(drawing), '🟨⬛🟨\n⬛🟦⬛');
  assert.equal(gridToLines(drawing, { boardColor: 'white' }), '🟨⬜🟨\n⬜🟦⬜');
  assert.deepEqual([drawing, [[65, 65]], [[0, 0]], [[65, 1]]].map(isDrawing), [true, false, false, false]);
});
