'use strict';

const { CHIP, encodeText } = require('./characters');

/**
 * Small drawings for emoji, as a board only has flaps with letters and colours.
 * They are three flaps high, so they fit on every board. A dot leaves the flap
 * as it is.
 *
 * @type {[emoji: string, drawing: string][]}
 */
const DRAWINGS = [
  ['🙂', '.Y.Y. Y...Y .YYY.'],
  ['❤️', '.R.R. RRRRR ..R..'],
  ['⭐', '..Y.. YYYYY .Y.Y.'],
  ['☀️', 'Y.Y.Y .YYY. Y.Y.Y'],
  ['🌙', '.YY YY. .YY'],
  ['🌧️', '.FFF. FFFFF B.B.B'],
  ['🌈', '.RRRRR. ROOOOOR ROYYYOR'],
  ['🔥', '..R.. .ROR. .OYO.'],
  ['🌷', 'R.R RRR .G.'],
  ['🎄', '..Y.. .GRG. GBGYG'],
  ['🎁', 'RRYRR YYYYY RRYRR'],
  ['🎂', '.Y.Y. WRWRW OOOOO'],
  ['🎉', 'R.Y.B .G.V. O.R.Y'],
  ['🏠', '..R.. .RRR. .YBY.'],
  ['🦆', '.YY... OYYYYY ..YYY.'],
  ['🐟', '.BBB.B BWBBBB .BBB.B'],
  ['🍄', '.RWR. RWRWR ..W..'],
  ['✅', '....G G..G. .GG..'],
  ['❌', 'R.R .R. R.R'],
  ['🇳🇱', 'RRRRR WWWWW BBBBB'],
];

/** @type {Record<string, number|null>} */
const CODES = {
  '.': null,
  R: CHIP.red,
  O: CHIP.orange,
  Y: CHIP.yellow,
  G: CHIP.green,
  B: CHIP.blue,
  V: CHIP.violet,
  W: CHIP.white,
  // White on a black board, and black on a white one
  F: CHIP.filled,
};

/**
 * @typedef {object} Picture
 * @property {string} emoji
 * @property {(number|null)[][]} grid Codes; `null` leaves the flap as it is.
 */

/** @type {readonly Picture[]} */
const PICTURES = Object.freeze(DRAWINGS.map(([emoji, drawing]) => ({
  emoji,
  grid: drawing.split(' ').map((line) => Array.from(line, (letter) => CODES[letter])),
})));

/** Some emoji have an invisible addition that asks for a picture in colour. */
const simplify = (/** @type {string} */ text) => text.replace(/\ufe0f/g, '');

/**
 * The picture for an emoji in a text, unless the emoji can be written as text.
 *
 * @param {string} text
 * @returns {Picture|null}
 */
function findPicture(text) {
  const simple = simplify(text);
  return PICTURES.find(({ emoji }) => simple.includes(simplify(emoji)) && encodeText(emoji).length === 0) ?? null;
}

module.exports = { PICTURES, findPicture };
