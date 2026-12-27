'use strict';

const { test, describe, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { CHIP } = require('../lib/characters');
const { DesignStore } = require('../lib/designs');
const { createGrid } = require('../lib/grid');

const hasCode = (code) => (error) => error.code === code;

describe('designs', () => {
  /** @type {DesignStore} */
  let designs;
  beforeEach(() => {
    const values = {};
    designs = new DesignStore({
      get: (key) => structuredClone(values[key]) ?? null,
      set: (key, value) => {
        values[key] = structuredClone(value);
      },
    });
  });
  const names = () => designs.list().map(({ name }) => name);

  test('never take the place of another one by accident', () => {
    const first = designs.save({ name: 'Heart', grid: createGrid(3, 15, 1) });
    assert.throws(() => designs.save({ name: ' heart ', grid: createGrid(3, 15, 2) }), hasCode('name_taken'));
    const second = designs.save({ name: 'Sun', grid: createGrid(3, 15, 2) });
    assert.throws(() => designs.save({ ...second, name: 'Heart' }), hasCode('name_taken'));
    assert.deepEqual(designs.get(first.id).grid, createGrid(3, 15, 1));
    // The same name for another size is fine, and so is its own name
    designs.save({ name: 'Heart', grid: createGrid(6, 22, 1) });
    designs.save({ ...first, name: 'HEART' });
    assert.deepEqual(names(), ['HEART', 'Sun', 'Heart']);
  });

  test('are recognised on both colors of board', () => {
    const { id } = designs.save({ name: 'Rain', grid: createGrid(3, 15, CHIP.filled) });
    assert.equal(designs.find(createGrid(3, 15, CHIP.white), 'black')?.id, id);
    assert.equal(designs.find(createGrid(3, 15, CHIP.black), 'white')?.id, id);
    assert.equal(designs.find(createGrid(3, 15, CHIP.filled), 'white')?.id, id);
    assert.equal(designs.find(createGrid(3, 15, CHIP.white), 'white'), null);
  });

  test('can be replaced by name when asked to', () => {
    const { id } = designs.save({ name: 'Mine', grid: createGrid(3, 15, 1), replace: true });
    const again = designs.save({ name: 'mine', grid: createGrid(3, 15, 2), replace: true });
    assert.equal(again.id, id);
    assert.deepEqual(designs.list(), [{ id, name: 'mine', grid: createGrid(3, 15, 2) }]);
  });

  test('fit on boards of their own size and larger', () => {
    const { id } = designs.save({ name: 'B', grid: createGrid(3, 15, 1) });
    designs.save({ name: 'A', grid: createGrid(3, 15, 1) });
    designs.save({ name: 'C', grid: createGrid(6, 22, 1) });
    assert.deepEqual(designs.listFor({ rows: 6, cols: 22 }).map(({ name }) => name), ['C', 'A', 'B']);
    assert.deepEqual(designs.listFor({ rows: 3, cols: 15 }).map(({ name }) => name), ['A', 'B']);
    const grid = designs.render(id, { rows: 6, cols: 22 });
    assert.deepEqual([grid[0][5], grid[1][2], grid[1][3], grid[3][17], grid[3][18]], [0, 0, 1, 1, 0]);
    assert.throws(() => designs.render(id, { rows: 3, cols: 10 }), hasCode('design_wrong_size'));
    assert.throws(() => designs.get('gone'), hasCode('design_not_found'));
  });
});
