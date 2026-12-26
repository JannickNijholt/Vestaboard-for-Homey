'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { gridToLines } = require('../lib/characters');
const { parseCode, composeVbml } = require('../lib/vbml');

const NOTE = { rows: 3, cols: 15 };
const FLAGSHIP = { rows: 6, cols: 22 };
const lines = (grid) => gridToLines(grid).split('\n');
const hasCode = (code) => (/** @type {any} */ error) => error.code === code;

test('composes components next to and below each other', () => {
  const grid = composeVbml({
    components: [
      { template: 'left', style: { width: 8, height: 1 } },
      { template: 'right', style: { width: 7, height: 1, justify: 'right' } },
      { template: 'below', style: { height: 2, align: 'bottom', justify: 'center' } },
    ],
  }, NOTE);
  assert.deepEqual(lines(grid), ['LEFT      RIGHT', '', '     BELOW']);
});

test('fills in props before reading codes', () => {
  const grid = composeVbml({
    props: { hours: '{36}{33}', minutes: 35 },
    components: [{ template: '{{hours}}:{{ minutes }}{{missing}}' }],
  }, NOTE);
  assert.equal(lines(grid)[0], '07:35');
});

test('places components with a position on top', () => {
  const grid = composeVbml({
    components: [
      { rawCharacters: [[63, 64]], style: { absolutePosition: { x: 14, y: 2 } } },
      { template: 'hello' },
    ],
  }, NOTE);
  assert.deepEqual(lines(grid), ['HELLO', '', '              🟥']);
});

test('shows a heart on a Note', () => {
  const vbml = { components: [{ template: 'I❤️U' }] };
  assert.deepEqual(composeVbml(vbml, { ...NOTE, heart: true })[0].slice(0, 3), [9, 62, 21]);
});

test('accepts VBML, characters and bare rows as text', () => {
  const rows = Array.from({ length: 3 }, () => new Array(15).fill(63));
  assert.deepEqual(parseCode(JSON.stringify(rows), NOTE), rows);
  assert.deepEqual(parseCode(JSON.stringify({ characters: rows }), NOTE), rows);
  assert.equal(lines(parseCode('{"components":[{"template":"hi"}]}', NOTE))[0], 'HI');
});

test('explains what is wrong', () => {
  assert.throws(() => parseCode('{oops', NOTE), hasCode('invalid_vbml'));
  assert.throws(() => parseCode('{}', NOTE), hasCode('invalid_vbml'));
  assert.throws(() => parseCode('null', NOTE), hasCode('invalid_vbml'));
  assert.throws(() => parseCode('[[1,2],[3]]', NOTE), hasCode('invalid_vbml'));
  assert.throws(() => parseCode('[[1,2],[3,4]]', NOTE), hasCode('wrong_size'));
  assert.throws(() => parseCode({ components: [{ template: '{99}' }] }, NOTE), hasCode('invalid_vbml'));
  assert.throws(() => parseCode({ components: [{ template: 'a', style: { justify: 'middle' } }] }, NOTE), hasCode('invalid_vbml'));
  assert.throws(() => parseCode({ components: [{ rawCharacters: [[999]] }] }, NOTE), hasCode('invalid_vbml'));
  assert.throws(() => parseCode({ style: { height: 6, width: 22 }, components: [] }, NOTE), hasCode('wrong_size'));
});

test('stays within the board', () => {
  const grid = composeVbml({
    components: [
      { template: 'x', style: { height: 99, width: 99 } },
      { template: 'y', style: { absolutePosition: { x: 500, y: 500 } } },
    ],
  }, FLAGSHIP);
  assert.equal(grid.length, 6);
  assert.equal(grid.every((row) => row.length === 22), true);
});
