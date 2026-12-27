'use strict';

const { randomUUID } = require('node:crypto');
const { ErrorCode, VestaboardError } = require('./errors');
const {
  assertGrid, createGrid, gridsEqual, isGrid, pasteGrid, resolveFilled,
} = require('./grid');

const SETTINGS_KEY = 'designs';
const MAX_NAME_LENGTH = 60;
const MAX_DESIGNS = 200;

/** @typedef {{ id: string, name: string, grid: number[][] }} Design */

/**
 * Boards the user drew, or saved from what was on a board. They are kept in the
 * settings of the app, and can be used on every board they fit on.
 */
class DesignStore {

  /** @param {{ get(key: string): any, set(key: string, value: any): any }} settings */
  constructor(settings) {
    this.settings = settings;
  }

  /** @returns {Design[]} */
  list() {
    const designs = this.settings.get(SETTINGS_KEY);
    return Array.isArray(designs) ? designs.filter((design) => design?.id && isGrid(design.grid)) : [];
  }

  /**
   * @param {{ rows: number, cols: number }} size
   * @returns {Design[]} Designs that fit on a board, with those made for it first.
   */
  listFor({ rows, cols }) {
    /** @param {Design} design */
    const isExact = ({ grid }) => grid.length === rows && grid[0].length === cols;
    return this.list()
      .filter(({ grid }) => grid.length <= rows && grid[0].length <= cols)
      .sort((a, b) => Number(isExact(b)) - Number(isExact(a)) || a.name.localeCompare(b.name));
  }

  /** @param {string} id */
  get(id) {
    const design = this.list().find((candidate) => candidate.id === id);
    if (!design) throw new VestaboardError(ErrorCode.DESIGN_NOT_FOUND, `No design with id ${id}`);
    return design;
  }

  /**
   * The design as a full board. A smaller one ends up in the middle.
   *
   * @param {string} id
   * @param {{ rows: number, cols: number }} size
   */
  render(id, { rows, cols }) {
    return this.place(this.get(id), { rows, cols });
  }

  /**
   * @param {number[][]} grid What a board shows.
   * @param {'black'|'white'} [boardColor]
   * @returns {Design|null} The design it is, if any.
   */
  find(grid, boardColor = 'black') {
    const size = { rows: grid.length, cols: grid[0].length };
    return this.listFor(size).find((design) => gridsEqual(resolveFilled(this.place(design, size), boardColor), resolveFilled(grid, boardColor))) ?? null;
  }

  /**
   * @param {Design} design
   * @param {{ rows: number, cols: number }} size
   */
  place({ grid, name }, { rows, cols }) {
    if (grid.length > rows || grid[0].length > cols) {
      throw new VestaboardError(ErrorCode.DESIGN_WRONG_SIZE, `"${name}" is too large`, {
        tokens: { name, expected: `${cols} × ${rows}`, actual: `${grid[0].length} × ${grid.length}` },
      });
    }
    const top = Math.floor((rows - grid.length) / 2);
    const left = Math.floor((cols - grid[0].length) / 2);
    return pasteGrid(createGrid(rows, cols), grid, top, left);
  }

  /**
   * Add a design, or change the one with the same id.
   *
   * @param {object} input
   * @param {string} [input.id]
   * @param {string} input.name
   * @param {number[][]} input.grid
   * @param {boolean} [input.replace] Take the place of a design with the same
   *   name and size. Otherwise that fails.
   * @returns {Design}
   */
  save({
    id, name, grid, replace = false,
  }) {
    const size = isGrid(grid) ? { rows: grid.length, cols: grid[0].length } : { rows: 0, cols: 0 };
    assertGrid(grid, size);
    const cleanName = String(name ?? '').trim().slice(0, MAX_NAME_LENGTH);
    if (!cleanName) throw new VestaboardError(ErrorCode.NAME_REQUIRED, 'A design needs a name');

    const designs = this.list();
    /** @param {Design} design */
    const isNamesake = (design) => design.id !== id
      && design.name.toLowerCase() === cleanName.toLowerCase()
      && design.grid.length === size.rows && design.grid[0].length === size.cols;
    const namesake = designs.find(isNamesake);
    if (namesake && !replace) {
      throw new VestaboardError(ErrorCode.NAME_TAKEN, `There is another "${cleanName}"`, { tokens: { name: cleanName } });
    }
    const design = { id: id ?? namesake?.id ?? randomUUID(), name: cleanName, grid };
    const index = designs.findIndex((candidate) => candidate.id === design.id);
    if (index >= 0) {
      designs[index] = design;
    } else {
      if (designs.length >= MAX_DESIGNS) {
        throw new VestaboardError(ErrorCode.TOO_MANY_DESIGNS, 'Too many designs', { tokens: { max: MAX_DESIGNS } });
      }
      designs.push(design);
    }
    this.settings.set(SETTINGS_KEY, designs);
    return design;
  }

  /** @param {string} id */
  remove(id) {
    this.settings.set(SETTINGS_KEY, this.list().filter((design) => design.id !== id));
  }

}

module.exports = { DesignStore, SETTINGS_KEY };
