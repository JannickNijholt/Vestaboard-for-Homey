'use strict';

const { BLANK, encodeText, isValidCode } = require('./characters');
const { ErrorCode, VestaboardError } = require('./errors');
const { createGrid, assertGrid, isGrid, pasteGrid } = require('./grid');
const { layoutCodes, JUSTIFY, ALIGN } = require('./layout');

/**
 * Compose messages written in the Vestaboard Markup Language, without a round
 * trip to the cloud. Behaves like `POST /vbml/compose` of the Cloud API, with
 * two extras: colour names between braces, and `{fill}` to spread text.
 *
 * @see https://docs.vestaboard.com/docs/vbml/introduction
 */

/**
 * @param {string} message
 * @param {string} [detail] Shown to the user.
 */
function invalid(message, detail = message) {
  return new VestaboardError(ErrorCode.INVALID_VBML, message, { tokens: { detail } });
}

/**
 * @param {any} value
 * @param {number} fallback
 * @param {string} name
 * @param {number} min
 */
function readInteger(value, fallback, name, min) {
  if (value === undefined || value === null) return fallback;
  const number = Number(value);
  if (!Number.isInteger(number) || number < min) throw invalid(`"${name}" must be a whole number`);
  return number;
}

/**
 * @template {string} T
 * @param {any} value
 * @param {readonly T[]} options
 * @param {T} fallback
 * @param {string} name
 * @returns {T}
 */
function readOption(value, options, fallback, name) {
  if (value === undefined || value === null) return fallback;
  if (!options.includes(value)) throw invalid(`"${name}" must be one of ${options.join(', ')}`);
  return value;
}

/**
 * @param {string} template
 * @param {Record<string, any>} props
 */
function fillProps(template, props) {
  return template.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (match, name) => {
    const value = Object.prototype.hasOwnProperty.call(props, name) ? props[name] : undefined;
    return value === undefined || value === null ? '' : String(value);
  });
}

/**
 * @param {any} characters
 * @returns {number[][]}
 */
function readRawCharacters(characters) {
  const isValid = Array.isArray(characters) && characters.every((row) => Array.isArray(row)
    && row.every((code) => isValidCode(code)));
  if (!isValid) throw invalid('"rawCharacters" must be rows of character codes');
  return characters;
}

/**
 * @param {any} vbml
 * @param {{ rows: number, cols: number, heart?: boolean }} board
 * @returns {number[][]}
 */
function composeVbml(vbml, { rows, cols, heart = false }) {
  if (!vbml || typeof vbml !== 'object' || !Array.isArray(vbml.components)) {
    throw invalid('"components" is missing');
  }
  const props = vbml.props && typeof vbml.props === 'object' ? vbml.props : {};
  const height = readInteger(vbml.style?.height, rows, 'height', 1);
  const width = readInteger(vbml.style?.width, cols, 'width', 1);
  if (height !== rows || width !== cols) {
    throw new VestaboardError(ErrorCode.WRONG_SIZE, `VBML is made for ${width}x${height}`, {
      tokens: { expected: `${cols} × ${rows}`, actual: `${width} × ${height}` },
    });
  }

  const grid = createGrid(rows, cols);
  let x = 0;
  let y = 0;
  let lineHeight = 0;
  /** @type {{ part: number[][], left: number, top: number }[]} */
  const floating = [];

  vbml.components.forEach((/** @type {any} */ component, /** @type {number} */ index) => {
    if (!component || typeof component !== 'object') throw invalid(`Component ${index + 1} is empty`);
    const style = component.style && typeof component.style === 'object' ? component.style : {};
    const raw = component.rawCharacters ? readRawCharacters(component.rawCharacters) : null;
    const justify = readOption(style.justify, JUSTIFY, 'left', 'justify');
    const align = readOption(style.align, ALIGN, 'top', 'align');
    const position = style.absolutePosition;

    const componentRows = raw ? raw.length : readInteger(style.height, rows, 'height', 1);
    const componentCols = raw
      ? Math.max(0, ...raw.map((row) => row.length))
      : readInteger(style.width, cols, 'width', 1);

    let part = raw;
    if (!part) {
      let codes;
      try {
        codes = encodeText(fillProps(String(component.template ?? ''), props), { heart, strict: true });
      } catch (error) {
        throw invalid(/** @type {Error} */ (error).message);
      }
      part = layoutCodes(codes, {
        rows: Math.min(componentRows, rows), cols: Math.min(componentCols, cols), justify, align,
      }).grid;
    }

    if (position && typeof position === 'object') {
      floating.push({
        part,
        left: readInteger(position.x, 0, 'absolutePosition.x', 0),
        top: readInteger(position.y, 0, 'absolutePosition.y', 0),
      });
      return;
    }

    // Components follow each other like words: to the right, or on a new line
    if (x > 0 && x + componentCols > cols) {
      y += lineHeight;
      x = 0;
    }
    pasteGrid(grid, part, y, x);
    x += componentCols;
    lineHeight = componentRows;
  });
  // Components with a position of their own always lie on top
  for (const { part, left, top } of floating) pasteGrid(grid, part, top, left);

  return grid;
}

/**
 * Read what a user typed or pasted: VBML, `{"characters": [[…]]}`, or bare rows
 * of character codes.
 *
 * @param {string|object} input
 * @param {{ rows: number, cols: number, heart?: boolean }} board
 * @returns {number[][]}
 */
function parseCode(input, board) {
  let value = input;
  if (typeof input === 'string') {
    try {
      value = JSON.parse(input);
    } catch (error) {
      throw invalid(/** @type {Error} */ (error).message);
    }
  }
  const characters = Array.isArray(value) ? value : /** @type {any} */ (value)?.characters;
  if (characters !== undefined) {
    if (!isGrid(characters)) throw invalid('Not rows of character codes with the same length');
    return assertGrid(characters, board).map((/** @type {number[]} */ row) => row.map((code) => code || BLANK));
  }
  return composeVbml(value, board);
}

module.exports = { composeVbml, parseCode };
