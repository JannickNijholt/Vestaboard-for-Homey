'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  createGrid, gridsEqual, isGrid, isBlank, sliceGrid, pasteGrid, cloneGrid,
} = require('../lib/grid');
const { createGeometry, detectGeometry } = require('../lib/models');
const { toLocalAnimation, toCloudTransition, TRANSITION_IDS } = require('../lib/transitions');

test('compares and copies grids', () => {
  const grid = createGrid(3, 15, 5);
  const copy = cloneGrid(grid);
  assert.equal(gridsEqual(grid, copy), true);
  copy[2][14] = 0;
  assert.equal(gridsEqual(grid, copy), false);
  assert.equal(gridsEqual(null, copy), false);
  assert.equal(gridsEqual(createGrid(3, 15), createGrid(6, 22)), false);
});

test('recognises grids', () => {
  assert.equal(isGrid([[1]]), true);
  for (const value of [null, [], [[]], [1], [[1], [1, 2]], [['1']], 'x']) assert.equal(isGrid(value), false);
});

test('treats a chip in the colour of the board as empty', () => {
  const grid = createGrid(3, 15);
  grid[2][14] = 70;
  assert.equal(isBlank(grid, 'black'), true);
  assert.equal(isBlank(grid, 'white'), false);
  grid[2][14] = 69;
  assert.equal(isBlank(grid, 'white'), true);
});

test('cuts and pastes tiles', () => {
  const whole = createGrid(6, 30);
  pasteGrid(whole, createGrid(3, 15, 7), 3, 15);
  assert.equal(isBlank(sliceGrid(whole, 0, 0, 3, 15)), true);
  assert.equal(gridsEqual(sliceGrid(whole, 3, 15, 3, 15), createGrid(3, 15, 7)), true);
  pasteGrid(whole, createGrid(9, 9, 1), 5, 28);
  assert.equal(whole.length, 6);
  assert.equal(whole[5].length, 30);
});

test('recognises models by their size', () => {
  assert.equal(detectGeometry(6, 22)?.model, 'flagship');
  assert.equal(detectGeometry(3, 15)?.model, 'note');
  assert.deepEqual(detectGeometry(6, 30), createGeometry('note-array', 2, 2));
  assert.deepEqual(detectGeometry(12, 15), createGeometry('note-array', 1, 4));
  assert.equal(detectGeometry(5, 22), null);
  assert.equal(detectGeometry(0, 0), null);
});

test('translates transitions for both connections', () => {
  const size = { rows: 6, cols: 22 };
  assert.deepEqual(toLocalAnimation('classic', 'gentle', size), {});
  assert.deepEqual(toLocalAnimation(undefined, undefined, size), {});
  assert.deepEqual(toLocalAnimation('curtain', 'fast', size), { strategy: 'edges-to-center' });
  assert.equal(toCloudTransition('diagonal'), null);
  assert.equal(toCloudTransition('drift'), 'drift');
  for (const transition of TRANSITION_IDS) {
    const animation = toLocalAnimation(transition, 'gentle', size);
    if (transition !== 'classic') assert.ok(animation.step_size >= 1 && animation.step_interval_ms > 0);
  }
});
