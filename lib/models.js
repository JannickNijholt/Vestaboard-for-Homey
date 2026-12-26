'use strict';

/**
 * Physical Vestaboard models. A Note Array is a grid of Notes that acts as one
 * large board; its size follows from the number of Notes.
 */
const FLAGSHIP = Object.freeze({ id: 'flagship', rows: 6, cols: 22 });
const NOTE = Object.freeze({ id: 'note', rows: 3, cols: 15 });

const MODELS = Object.freeze({ flagship: FLAGSHIP, note: NOTE });

/** The arrangements the Vestaboard app offers. Any other grid works as well. */
const NOTE_ARRAY_PRESETS = Object.freeze([
  { tilesX: 2, tilesY: 1 },
  { tilesX: 4, tilesY: 1 },
  { tilesX: 1, tilesY: 2 },
  { tilesX: 1, tilesY: 4 },
  { tilesX: 2, tilesY: 2 },
]);

const MAX_TILES = 24;

/**
 * @typedef {object} Geometry
 * @property {'flagship'|'note'|'note-array'} model
 * @property {number} rows Rows of the whole board.
 * @property {number} cols Columns of the whole board.
 * @property {number} tilesX Number of physical boards next to each other.
 * @property {number} tilesY Number of physical boards on top of each other.
 * @property {number} tileRows Rows of one physical board.
 * @property {number} tileCols Columns of one physical board.
 */

/**
 * @param {'flagship'|'note'|'note-array'} model
 * @param {number} [tilesX]
 * @param {number} [tilesY]
 * @returns {Geometry}
 */
function createGeometry(model, tilesX = 1, tilesY = 1) {
  const base = model === 'flagship' ? FLAGSHIP : NOTE;
  const x = model === 'note-array' ? tilesX : 1;
  const y = model === 'note-array' ? tilesY : 1;
  return {
    model,
    rows: base.rows * y,
    cols: base.cols * x,
    tilesX: x,
    tilesY: y,
    tileRows: base.rows,
    tileCols: base.cols,
  };
}

/**
 * Recognise a board by the size of its message.
 *
 * @param {number} rows
 * @param {number} cols
 * @returns {Geometry|null} `null` for a size no Vestaboard has.
 */
function detectGeometry(rows, cols) {
  if (rows === FLAGSHIP.rows && cols === FLAGSHIP.cols) return createGeometry('flagship');
  if (rows === NOTE.rows && cols === NOTE.cols) return createGeometry('note');
  if (rows > 0 && cols > 0 && rows % NOTE.rows === 0 && cols % NOTE.cols === 0) {
    return createGeometry('note-array', cols / NOTE.cols, rows / NOTE.rows);
  }
  return null;
}

module.exports = {
  MODELS,
  NOTE_ARRAY_PRESETS,
  MAX_TILES,
  createGeometry,
  detectGeometry,
};
