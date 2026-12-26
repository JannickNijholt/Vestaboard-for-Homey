'use strict';

const { BLANK, NEWLINE, SPRING, encodeText, isChip } = require('./characters');
const { createGrid } = require('./grid');

/** @typedef {'left'|'center'|'right'|'justified'} Justify */
/** @typedef {'top'|'center'|'bottom'|'justified'} Align */

/** @type {readonly Justify[]} */
const JUSTIFY = Object.freeze(['left', 'center', 'right', 'justified']);
/** @type {readonly Align[]} */
const ALIGN = Object.freeze(['top', 'center', 'bottom', 'justified']);

/** @param {number[]} line */
function trimEnd(line) {
  let end = line.length;
  while (end > 0 && line[end - 1] === BLANK) end -= 1;
  return line.slice(0, end);
}

/** @param {number[]} line */
function trimStart(line) {
  let start = 0;
  while (start < line.length && line[start] === BLANK) start += 1;
  return line.slice(start);
}

/**
 * Flaps a line takes up. Springs only fill what is left, so they don't count.
 *
 * @param {number[]} line
 */
function lineWidth(line) {
  return line.filter((code) => code !== SPRING).length;
}

/**
 * Break one line into as many as needed, preferably between words. Every colour
 * chip is a word by itself, so a row of them continues on the next line.
 *
 * @param {number[]} codes
 * @param {number} width
 * @returns {number[][]}
 */
function wrapLine(codes, width) {
  /** @type {number[][]} */
  const lines = [];
  /** @type {number[]} */
  let line = [];
  /** @type {number[]} */
  let gap = [];
  /** @type {number[]} */
  let word = [];

  const flushWord = () => {
    if (word.length === 0) return;
    if (lineWidth(line) + lineWidth(gap) + word.length > width) {
      if (lineWidth(line) > 0) lines.push(line);
      line = [];
      gap = [];
      // Words that don't fit on any line are cut into pieces
      while (word.length > width) {
        lines.push(word.slice(0, width));
        word = word.slice(width);
      }
    }
    line = [...line, ...gap, ...word];
    gap = [];
    word = [];
  };

  for (const code of codes) {
    if (code === BLANK || code === SPRING) {
      flushWord();
      gap.push(code);
    } else if (isChip(code)) {
      flushWord();
      word.push(code);
      flushWord();
    } else {
      word.push(code);
    }
  }
  flushWord();
  // A spring at the end pushes the text before it to the left
  if (gap.includes(SPRING)) line = [...line, ...gap.filter((code) => code === SPRING)];
  lines.push(line);
  return lines;
}

/**
 * Give every spring in a line its share of the space that is left.
 *
 * @param {number[]} line
 * @param {number} width
 * @returns {number[]}
 */
function stretchLine(line, width) {
  const springs = line.filter((code) => code === SPRING).length;
  if (springs === 0) return line;
  const space = Math.max(0, width - lineWidth(line));
  let used = 0;
  let seen = 0;
  return line.flatMap((code) => {
    if (code !== SPRING) return [code];
    seen += 1;
    const until = Math.floor((space * seen) / springs);
    const share = until - used;
    used = until;
    return new Array(share).fill(BLANK);
  });
}

/**
 * Lay out character codes on a board, or on part of one.
 *
 * `justified` puts the text as a block in the middle of the board, with its
 * lines starting below each other. This is what the Vestaboard app does.
 *
 * @param {number[]} codes From `encodeText`.
 * @param {object} options
 * @param {number} options.rows
 * @param {number} options.cols
 * @param {Justify} [options.justify]
 * @param {Align} [options.align]
 * @param {boolean} [options.keepSpaces] Keep spaces at the start of a line and
 *   empty lines around the text, instead of dropping them like VBML does.
 * @returns {{ grid: number[][], overflow: boolean }} `overflow` tells whether
 *   part of the text didn't fit.
 */
function layoutCodes(codes, {
  rows, cols, justify = 'left', align = 'top', keepSpaces = false,
}) {
  /** @type {number[][]} */
  const sourceLines = [[]];
  for (const code of codes) {
    if (code === NEWLINE) sourceLines.push([]);
    else sourceLines[sourceLines.length - 1].push(code);
  }

  let lines = sourceLines.flatMap((source) => wrapLine(
    trimEnd(keepSpaces && justify === 'left' ? source : trimStart(source)),
    cols,
  ));
  lines = lines.map((line) => stretchLine(line, cols));
  if (!keepSpaces) {
    while (lines.length > 0 && lines[0].length === 0) lines.shift();
    while (lines.length > 0 && lines[lines.length - 1].length === 0) lines.pop();
  }

  const overflow = lines.length > rows;
  if (overflow) lines = align === 'bottom' ? lines.slice(-rows) : lines.slice(0, rows);

  const spareRows = rows - lines.length;
  let top = 0;
  if (align === 'center') top = Math.floor(spareRows / 2);
  else if (align === 'justified') top = Math.ceil(spareRows / 2);
  else if (align === 'bottom') top = spareRows;

  const longest = Math.max(0, ...lines.map((line) => line.length));
  const grid = createGrid(rows, cols);
  lines.forEach((line, index) => {
    let left = 0;
    if (justify === 'center') left = Math.floor((cols - line.length) / 2);
    else if (justify === 'justified') left = Math.floor((cols - longest) / 2);
    else if (justify === 'right') left = cols - line.length;
    line.forEach((code, offset) => {
      grid[top + index][left + offset] = code;
    });
  });
  return { grid, overflow };
}

/**
 * Lay out plain text on a board.
 *
 * @param {string} text
 * @param {{ rows: number, cols: number, justify?: Justify, align?: Align, heart?: boolean }} options
 */
function layoutText(text, options) {
  return layoutCodes(encodeText(text, { heart: options.heart }), { keepSpaces: true, ...options });
}

/**
 * Put every text on a line of its own, cutting off what doesn't fit.
 *
 * @param {string[]} texts
 * @param {{ rows: number, cols: number, justify?: Justify, align?: Align, heart?: boolean }} options
 */
function layoutLines(texts, options) {
  const { rows, cols, heart } = options;
  let overflow = texts.length > rows;
  /** @type {number[]} */
  const codes = [];
  texts.slice(0, rows).forEach((text, index) => {
    let line = encodeText(text, { heart }).map((code) => (code === NEWLINE ? BLANK : code));
    if (lineWidth(line) > cols) {
      overflow = true;
      let used = 0;
      line = line.filter((code) => {
        if (code === SPRING) return true;
        used += 1;
        return used <= cols;
      });
    }
    if (index > 0) codes.push(NEWLINE);
    codes.push(...line);
  });
  const result = layoutCodes(codes, { keepSpaces: true, ...options });
  return { grid: result.grid, overflow: overflow || result.overflow };
}

module.exports = {
  JUSTIFY,
  ALIGN,
  layoutCodes,
  layoutText,
  layoutLines,
};
