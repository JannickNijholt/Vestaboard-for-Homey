'use strict';

const { isValidCode, BLANK, CHIP } = require('./characters');
const { VestaboardError, ErrorCode } = require('./errors');

/** @typedef {number[][]} Grid Character codes, by row and then by column. */

/**
 * @param {number} rows
 * @param {number} cols
 * @param {number} [code]
 * @returns {Grid}
 */
function createGrid(rows, cols, code = BLANK) {
  return Array.from({ length: rows }, () => new Array(cols).fill(code));
}

/** @param {Grid} grid */
function cloneGrid(grid) {
  return grid.map((row) => row.slice());
}

/**
 * @param {Grid|null|undefined} a
 * @param {Grid|null|undefined} b
 */
function gridsEqual(a, b) {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every((row, y) => row.length === b[y].length && row.every((code, x) => code === b[y][x]));
}

/** @param {any} value */
function isGrid(value) {
  return Array.isArray(value)
    && value.length > 0
    && Array.isArray(value[0])
    && value[0].length > 0
    && value.every((row) => Array.isArray(row)
      && row.length === value[0].length
      && row.every((code) => Number.isInteger(code)));
}

/**
 * Check a grid against the size of a board.
 *
 * @param {any} value
 * @param {{ rows: number, cols: number }} size
 * @returns {Grid}
 */
function assertGrid(value, { rows, cols }) {
  if (!isGrid(value)) {
    throw new VestaboardError(ErrorCode.INVALID_VBML, 'Not a two-dimensional array of character codes', {
      tokens: { detail: 'Not rows of character codes with the same length' },
    });
  }
  if (value.length !== rows || value[0].length !== cols) {
    throw new VestaboardError(
      ErrorCode.WRONG_SIZE,
      `Expected ${cols}x${rows}, got ${value[0].length}x${value.length}`,
      { tokens: { expected: `${cols} × ${rows}`, actual: `${value[0].length} × ${value.length}` } },
    );
  }
  for (const row of value) {
    for (const code of row) {
      if (!isValidCode(code)) {
        throw new VestaboardError(ErrorCode.INVALID_VBML, `Invalid character code ${code}`, {
          tokens: { detail: `Invalid character code: ${code}` },
        });
      }
    }
  }
  return value;
}

/**
 * The chip that looks the same as an empty flap.
 *
 * @param {'black'|'white'} boardColor
 */
function blankChip(boardColor) {
  return boardColor === 'white' ? CHIP.white : CHIP.black;
}

/**
 * Whether a grid shows nothing. A chip in the colour of the board counts as
 * empty: the eye can't tell the difference.
 *
 * @param {Grid|null|undefined} grid
 * @param {'black'|'white'} [boardColor]
 */
function isBlank(grid, boardColor = 'black') {
  if (!grid) return false;
  const chip = blankChip(boardColor);
  return grid.every((row) => row.every((code) => code === BLANK || code === chip));
}

/**
 * Whether the eye can tell two grids apart.
 *
 * @param {Grid} a
 * @param {Grid} b
 * @param {'black'|'white'} boardColor
 */
function looksSame(a, b, boardColor) {
  const chip = blankChip(boardColor);
  const see = (/** @type {number} */ code) => (code === chip ? BLANK : code);
  return a.length === b.length && a.every((row, y) => row.length === b[y].length
    && row.every((code, x) => see(code) === see(b[y][x])));
}

/**
 * Replace the "filled" chip, which the Local API doesn't know, by the chip with
 * the same look: white on a black board and black on a white board.
 *
 * @param {Grid} grid
 * @param {'black'|'white'} boardColor
 * @returns {Grid}
 */
function resolveFilled(grid, boardColor) {
  const chip = boardColor === 'white' ? CHIP.black : CHIP.white;
  return grid.map((row) => row.map((code) => (code === CHIP.filled ? chip : code)));
}

/**
 * Cut the part of one physical board out of a large grid.
 *
 * @param {Grid} grid
 * @param {number} top
 * @param {number} left
 * @param {number} rows
 * @param {number} cols
 * @returns {Grid}
 */
function sliceGrid(grid, top, left, rows, cols) {
  return grid.slice(top, top + rows).map((row) => row.slice(left, left + cols));
}

/**
 * Copy a grid into a larger one, in place. Whatever falls outside is dropped.
 *
 * @param {Grid} target
 * @param {Grid} source
 * @param {number} top
 * @param {number} left
 */
function pasteGrid(target, source, top, left) {
  source.forEach((row, y) => {
    const targetRow = target[top + y];
    if (!targetRow) return;
    row.forEach((code, x) => {
      const col = left + x;
      if (col >= 0 && col < targetRow.length) targetRow[col] = code;
    });
  });
  return target;
}

module.exports = {
  createGrid,
  cloneGrid,
  gridsEqual,
  isGrid,
  assertGrid,
  blankChip,
  isBlank,
  looksSame,
  resolveFilled,
  sliceGrid,
  pasteGrid,
};
