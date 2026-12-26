'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { gridToLines } = require('../lib/characters');
const { layoutText, layoutLines } = require('../lib/layout');

const NOTE = { rows: 3, cols: 15 };
const lines = (result) => gridToLines(result.grid).split('\n');

test('wraps between words', () => {
  assert.deepEqual(lines(layoutText('The quick brown fox jumps', NOTE)), ['THE QUICK BROWN', 'FOX JUMPS', '']);
});

test('cuts words that are longer than a line', () => {
  assert.deepEqual(lines(layoutText('Hi hottentottententententoonstelling', NOTE)), ['HI', 'HOTTENTOTTENTEN', 'TENTENTOONSTELL']);
});

test('justifies and aligns', () => {
  const text = 'one two\nthree';
  assert.deepEqual(lines(layoutText(text, { ...NOTE, justify: 'center', align: 'center' })), ['    ONE TWO', '     THREE', '']);
  assert.deepEqual(lines(layoutText(text, { ...NOTE, justify: 'right', align: 'bottom' })), ['', '        ONE TWO', '          THREE']);
  assert.deepEqual(lines(layoutText(text, { ...NOTE, justify: 'justified', align: 'justified' })), ['', '    ONE TWO', '    THREE']);
});

test('keeps spaces and empty lines the user typed', () => {
  assert.deepEqual(lines(layoutText('\n  hi', NOTE)), ['', '  HI', '']);
  assert.deepEqual(lines(layoutText('a\n\nb', NOTE)), ['A', '', 'B']);
});

test('reports text that does not fit', () => {
  assert.equal(layoutText('a\nb\nc', NOTE).overflow, false);
  const result = layoutText('a\nb\nc\nd', NOTE);
  assert.equal(result.overflow, true);
  assert.deepEqual(lines(result), ['A', 'B', 'C']);
  assert.deepEqual(lines(layoutText('a\nb\nc\nd', { ...NOTE, align: 'bottom' })), ['B', 'C', 'D']);
});

test('spreads text with springs', () => {
  assert.deepEqual(lines(layoutText('in{fill}21C', NOTE)), ['IN          21C', '', '']);
  assert.deepEqual(lines(layoutText('a{fill}b{fill}c', NOTE)), ['A      B      C', '', '']);
  assert.deepEqual(lines(layoutText('{fill}hi', NOTE)), ['             HI', '', '']);
  assert.deepEqual(lines(layoutText('hi{fill}', { ...NOTE, justify: 'center' })), ['HI', '', '']);
});

test('continues a row of chips on the next line', () => {
  const { grid } = layoutText('{red}'.repeat(20), NOTE);
  assert.equal(grid[0].every((code) => code === 63), true);
  assert.equal(grid[1].filter((code) => code === 63).length, 5);
});

test('puts texts on lines of their own', () => {
  assert.deepEqual(lines(layoutLines(['one', '', 'a line that is too long'], NOTE)), ['ONE', '', 'A LINE THAT IS']);
  assert.equal(layoutLines(['a line that is too long'], NOTE).overflow, true);
  assert.equal(layoutLines(['1', '2', '3', '4'], NOTE).overflow, true);
  assert.equal(layoutLines(['1', '2', '3'], NOTE).overflow, false);
  assert.deepEqual(lines(layoutLines(['in{fill}21', 'out{fill}8'], NOTE)), ['IN           21', 'OUT           8', '']);
});

test('fits on every size of board', () => {
  for (const [rows, cols] of [[6, 22], [3, 15], [3, 60], [12, 15], [6, 30]]) {
    for (const justify of ['left', 'center', 'right', 'justified']) {
      for (const align of ['top', 'center', 'bottom', 'justified']) {
        const { grid } = layoutText('Lorem ipsum dolor sit amet, {red} consectetur {fill} adipiscing elit '.repeat(4), {
          rows, cols, justify: /** @type {any} */ (justify), align: /** @type {any} */ (align),
        });
        assert.equal(grid.length, rows);
        assert.equal(grid.every((row) => row.length === cols && row.every(Number.isInteger)), true);
      }
    }
  }
});
