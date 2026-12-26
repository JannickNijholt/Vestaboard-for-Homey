'use strict';

const zlib = require('node:zlib');
const { BLANK, SPECIAL, isChip } = require('../characters');
const { resolveFilled } = require('../grid');
const { encodePng } = require('./png');
const {
  BOARD_COLORS, CHIP_COLORS, HEART_COLOR, SIZES,
} = require('./theme');
/** Drawings of all characters, made by `npm run build:assets`. */
const atlas = require('./glyphs.json');

const HEART_GLYPH = 'heart';

/** @type {Map<string, Uint8Array>|null} */
let glyphs = null;

/** @returns {Map<string, Uint8Array>} Opacity from 0 to 15 per pixel, by character code. */
function loadGlyphs() {
  if (glyphs) return glyphs;
  const packed = zlib.inflateSync(Buffer.from(atlas.data, 'base64'));
  const size = atlas.width * atlas.height;
  glyphs = new Map(atlas.names.map((name, index) => {
    const pixels = new Uint8Array(size);
    for (let i = 0; i < size; i++) {
      const position = index * size + i;
      const pair = packed[position >> 1];
      pixels[i] = position & 1 ? pair & 15 : pair >> 4;
    }
    return [name, pixels];
  }));
  return glyphs;
}

/** @param {string} hex */
function toRgb(hex) {
  return [1, 3, 5].map((start) => parseInt(hex.slice(start, start + 2), 16));
}

/**
 * @param {number[]} from
 * @param {number[]} to
 * @param {number} amount
 */
function blend(from, to, amount) {
  return from.map((value, index) => Math.round(value + (to[index] - value) * amount));
}

/**
 * Draw a board as PNG, for the device page and for Flows.
 *
 * @param {number[][]} source
 * @param {object} options
 * @param {'black'|'white'} options.boardColor
 * @param {boolean} [options.heart]
 * @param {number} [options.tileRows] Size of the Notes in an array, to show the space between them.
 * @param {number} [options.tileCols]
 * @returns {Buffer}
 */
function renderBoard(source, {
  boardColor, heart = false, tileRows = source.length, tileCols = source[0].length,
}) {
  const grid = resolveFilled(source, boardColor);
  const {
    flapWidth, flapHeight, gapX, gapY, margin, seam,
  } = SIZES;
  const colors = BOARD_COLORS[boardColor];
  const flap = toRgb(colors.flap);

  /** @type {number[][]} */
  const palette = [toRgb(colors.frame), toRgb(colors.line)];
  const ink = palette.length;
  for (let i = 0; i <= 15; i++) palette.push(blend(flap, toRgb(colors.ink), i / 15));
  const red = palette.length;
  for (let i = 0; i <= 15; i++) palette.push(blend(flap, toRgb(HEART_COLOR), i / 15));
  /** @type {Map<number, number>} */
  const chips = new Map();
  for (const [code, color] of Object.entries(CHIP_COLORS)) {
    chips.set(Number(code), palette.length);
    palette.push(toRgb(color), blend(toRgb(color), [0, 0, 0], 0.25));
  }

  /** Extra space where one Note ends and the next begins. */
  const left = (/** @type {number} */ x) => margin + x * (flapWidth + gapX) + Math.floor(x / tileCols) * seam;
  const top = (/** @type {number} */ y) => margin + y * (flapHeight + gapY) + Math.floor(y / tileRows) * seam;
  const rows = grid.length;
  const cols = grid[0].length;
  const width = left(cols - 1) + flapWidth + margin;
  const height = top(rows - 1) + flapHeight + margin;
  const pixels = new Uint8Array(width * height);
  const middle = Math.floor(flapHeight / 2);

  grid.forEach((row, y) => row.forEach((code, x) => {
    const glyph = code === BLANK || isChip(code)
      ? null
      : loadGlyphs().get(code === SPECIAL && heart ? HEART_GLYPH : String(code));
    const shade = code === SPECIAL && heart ? red : ink;
    const chip = chips.get(code);
    for (let row2 = 0; row2 < flapHeight; row2++) {
      const start = (top(y) + row2) * width + left(x);
      for (let col = 0; col < flapWidth; col++) {
        // Round the corners a little
        const isCorner = (row2 === 0 || row2 === flapHeight - 1) && (col === 0 || col === flapWidth - 1);
        if (isCorner) continue;
        let color;
        if (chip !== undefined) color = row2 === middle ? chip + 1 : chip;
        else if (row2 === middle) color = 1;
        else color = shade + (glyph ? glyph[row2 * flapWidth + col] : 0);
        pixels[start + col] = color;
      }
    }
  }));

  return encodePng(width, height, pixels, palette);
}

module.exports = { renderBoard };
