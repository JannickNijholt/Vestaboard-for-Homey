'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { CHIP, encodeText, gridToText, isValidCode } = require('../lib/characters');
const { PICTURES, findPicture } = require('../lib/emoji');

const read = (text, options) => gridToText([encodeText(text, options)], options);

test('writes smileys as text', () => {
  assert.equal(read('Hoi 🙂'), 'HOI :)');
  assert.equal(read('😢 ☹️ 👍🏽 💯'), ':\'( :( +1 100');
  assert.equal(read('😍', { heart: true }), ':)❤');
  assert.deepEqual(encodeText('😍').at(-1), CHIP.red);
});

test('leaves out emoji a board can not write', () => {
  assert.equal(read('a🦄b'), 'AB');
});

test('has drawings that fit on every board', () => {
  assert.equal(new Set(PICTURES.map(({ emoji }) => emoji)).size, PICTURES.length);
  for (const { emoji, grid } of PICTURES) {
    assert.equal(grid.length, 3, emoji);
    assert.ok(grid[0].length <= 7, emoji);
    assert.ok(grid.every((line) => line.length === grid[0].length), emoji);
    assert.ok(grid.flat().every((code) => code === null || isValidCode(code)), emoji);
    assert.ok(grid.flat().some((code) => code !== null), emoji);
  }
});

test('finds the drawing for an emoji from a keyboard', () => {
  assert.equal(findPicture('hey 🎄')?.emoji, '🎄');
  assert.equal(findPicture('☀')?.emoji, '☀️');
  assert.equal(findPicture('🇳🇱')?.emoji, '🇳🇱');
  assert.equal(findPicture('🇧🇪'), null);
  // These are written as text, also when there is a drawing
  assert.equal(findPicture('🙂 ❤️'), null);
  assert.equal(findPicture('hey'), null);
});
