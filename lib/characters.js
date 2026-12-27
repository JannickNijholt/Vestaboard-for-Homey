'use strict';

/**
 * Vestaboard character codes.
 *
 * The colour chips follow the meaning the Cloud API gives them, on every board:
 * 69 looks white and 70 looks black. The Local API swaps the two on a white
 * Vestaboard; the local transport takes care of that.
 *
 * @see https://docs.vestaboard.com/docs/characterCodes
 */
const BLANK = 0;
const SPECIAL = 62; // Degree sign, or a heart on Notes and newer Flagships
const FILLED = 71;

const CHIP = Object.freeze({
  red: 63,
  orange: 64,
  yellow: 65,
  green: 66,
  blue: 67,
  violet: 68,
  white: 69,
  black: 70,
  filled: FILLED,
});

/** Markers in an encoded text that aren't characters on the board. */
const NEWLINE = -1;
const SPRING = -2;

/** @type {Record<string, number>} */
const CODE_BY_CHAR = { ' ': BLANK };
'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').forEach((char, index) => {
  CODE_BY_CHAR[char] = index + 1;
});
'1234567890'.split('').forEach((char, index) => {
  CODE_BY_CHAR[char] = index + 27;
});
Object.assign(CODE_BY_CHAR, {
  '!': 37,
  '@': 38,
  '#': 39,
  $: 40,
  '(': 41,
  ')': 42,
  '-': 44,
  '+': 46,
  '&': 47,
  '=': 48,
  ';': 49,
  ':': 50,
  '\'': 52,
  '"': 53,
  '%': 54,
  ',': 55,
  '.': 56,
  '/': 59,
  '?': 60,
});

/** @type {Record<number, string>} */
const CHAR_BY_CODE = Object.fromEntries(
  Object.entries(CODE_BY_CHAR).map(([char, code]) => [code, char]),
);

const VALID_CODES = new Set([
  ...Object.values(CODE_BY_CHAR), SPECIAL, ...Object.values(CHIP),
]);

/** @type {Record<number, string>} */
const EMOJI_BY_CHIP = {
  63: '🟥', 64: '🟧', 65: '🟨', 66: '🟩', 67: '🟦', 68: '🟪', 69: '⬜', 70: '⬛', 71: '⬜',
};

/**
 * Characters without a flap of their own, and what to show instead. Currencies
 * are written out, as showing euros as "$" would be misleading.
 *
 * @type {Record<string, string>}
 */
const REPLACEMENTS = {
  '\t': ' ',
  '\u00a0': ' ',
  '\u2009': ' ',
  '\u202f': ' ',
  '…': '...',
  '‘': '\'',
  '’': '\'',
  '‚': ',',
  '‛': '\'',
  '`': '\'',
  '´': '\'',
  '′': '\'',
  '“': '"',
  '”': '"',
  '„': '"',
  '″': '"',
  '«': '"',
  '»': '"',
  '‹': '\'',
  '›': '\'',
  '‐': '-',
  '‑': '-',
  '‒': '-',
  '–': '-',
  '—': '-',
  '―': '-',
  '−': '-',
  '_': '-',
  '~': '-',
  '•': '-',
  '·': '-',
  '[': '(',
  ']': ')',
  '{': '(',
  '}': ')',
  '\\': '/',
  '⁄': '/',
  '÷': '/',
  '×': 'X',
  '±': '+/-',
  '¿': '?',
  '¡': '!',
  '€': 'EUR',
  '£': 'GBP',
  '¥': 'YEN',
  '¢': 'CT',
  'ß': 'SS',
  'ẞ': 'SS',
  'Æ': 'AE',
  'Œ': 'OE',
  'Ø': 'O',
  'Ł': 'L',
  'Đ': 'D',
  'Ð': 'D',
  'Þ': 'TH',
  'Ħ': 'H',
  'Ŋ': 'NG',
  'ı': 'I',
  '⬆': '+',
  '⬇': '-',
};

/**
 * Emoji that can be written with the characters on a board.
 *
 * @type {Record<string, string>}
 */
const SMILEYS = {
  '🙂': ':)',
  '😊': ':)',
  '☺': ':)',
  '😀': ':D',
  '😃': ':D',
  '😄': ':D',
  '😁': ':D',
  '😆': ':D',
  '😂': ':\'D',
  '🤣': ':\'D',
  '😉': ';)',
  '😎': 'B)',
  '😍': ':)❤',
  '🥰': ':)❤',
  '😘': ':)❤',
  '😇': 'O:)',
  '😛': ':P',
  '😜': ';P',
  '😝': ':P',
  '😋': ':P',
  '😮': ':O',
  '😯': ':O',
  '😲': ':O',
  '😱': ':O',
  '😕': ':/',
  '😐': ':/',
  '🤔': ':/',
  '🙁': ':(',
  '☹': ':(',
  '😞': ':(',
  '😔': ':(',
  '😢': ':\'(',
  '😭': ':\'(',
  '👍': '+1',
  '👎': '-1',
  '💯': '100',
  '❗': '!',
  '❕': '!',
  '❓': '?',
  '❔': '?',
  '➕': '+',
  '➖': '-',
};

const DEGREES = new Set(['°', 'º', '˚']);

const HEARTS = new Set(['❤', '♥', '♡', '🧡', '💛', '💚', '💙', '💜', '🖤', '🤍', '🤎', '💗', '💖', '💕', '🩷', '🩵', '🩶']);

/** @type {Record<string, number>} */
const CHIP_BY_EMOJI = {
  '🟥': 63,
  '🔴': 63,
  '🟧': 64,
  '🟠': 64,
  '🟨': 65,
  '🟡': 65,
  '🟩': 66,
  '🟢': 66,
  '🟦': 67,
  '🔵': 67,
  '🟪': 68,
  '🟣': 68,
  '⬜': 69,
  '⚪': 69,
  '◻': 69,
  '⬛': 70,
  '⚫': 70,
  '◼': 70,
};

/**
 * Names that can be used between braces, such as `{red}` or `{rood}`.
 *
 * @type {Record<string, number>}
 */
const CODE_BY_NAME = {
  red: 63,
  orange: 64,
  yellow: 65,
  green: 66,
  blue: 67,
  violet: 68,
  purple: 68,
  white: 69,
  black: 70,
  filled: 71,
  rood: 63,
  oranje: 64,
  geel: 65,
  groen: 66,
  blauw: 67,
  paars: 68,
  wit: 69,
  zwart: 70,
  blank: BLANK,
  space: BLANK,
  spatie: BLANK,
  degree: SPECIAL,
  heart: SPECIAL,
  hart: SPECIAL,
  fill: SPRING,
};

/** @param {any} code */
function isValidCode(code) {
  return VALID_CODES.has(code);
}

/**
 * Codes for a single character, or an empty array when the board can't show it.
 *
 * @param {string} char
 * @param {boolean} heart Whether flap 62 is a heart rather than a degree sign.
 * @returns {number[]}
 */
function encodeChar(char, heart) {
  if (char === '\n') return [NEWLINE];
  if (CHIP_BY_EMOJI[char] !== undefined) return [CHIP_BY_EMOJI[char]];
  // A board has a degree sign or a heart, never both. Without a degree sign
  // "21°C" is best read as "21C"; without a heart a red chip comes closest.
  if (DEGREES.has(char)) return heart ? [] : [SPECIAL];
  if (HEARTS.has(char)) return heart ? [SPECIAL] : [CHIP.red];

  if (SMILEYS[char]) return Array.from(SMILEYS[char]).flatMap((part) => encodeChar(part, heart));

  const upper = char.toUpperCase();
  if (CODE_BY_CHAR[upper] !== undefined) return [CODE_BY_CHAR[upper]];
  const replacement = REPLACEMENTS[char] ?? REPLACEMENTS[upper];
  if (replacement !== undefined) {
    return Array.from(replacement, (part) => CODE_BY_CHAR[part]);
  }

  // Accented letters, superscripts, ligatures and the like
  const parts = Array.from(char.normalize('NFKD')).filter((part) => !/\p{M}/u.test(part));
  if (parts.length === 0 || (parts.length === 1 && parts[0] === char)) {
    // Some letters only change through their upper case, such as "ŉ"
    return upper !== char && upper.length > 1
      ? Array.from(upper).flatMap((part) => encodeChar(part, heart))
      : [];
  }
  return parts.flatMap((part) => encodeChar(part, heart));
}

/**
 * Convert text into character codes, {@link NEWLINE} and {@link SPRING}.
 *
 * Besides plain characters the text may hold codes between braces, such as
 * `{63}`, `{red}` or `{fill}`.
 *
 * @param {string} text
 * @param {{ heart?: boolean, strict?: boolean }} [options]
 *   `strict` throws on an unknown code between braces instead of showing the
 *   braces as parentheses.
 * @returns {number[]}
 */
function encodeText(text, { heart = false, strict = false } = {}) {
  /** @type {number[]} */
  const codes = [];
  const normalized = String(text ?? '').replace(/\r\n?|\u2028|\u2029/g, '\n');
  for (const part of normalized.split(/(\{[^{}\n]*\})/)) {
    if (/^\{[^{}\n]*\}$/.test(part)) {
      const name = part.slice(1, -1).trim().toLowerCase();
      const code = /^\d+$/.test(name) ? Number(name) : CODE_BY_NAME[name];
      if (code === SPRING || isValidCode(code)) {
        codes.push(code);
        continue;
      }
      if (strict) throw new RangeError(`Invalid character code: ${part}`);
    }
    for (const char of part) codes.push(...encodeChar(char, heart));
  }
  return codes;
}

/**
 * @param {number} code
 * @param {{ heart?: boolean }} [options]
 * @returns {string}
 */
function decodeCode(code, { heart = false } = {}) {
  if (code === SPECIAL) return heart ? '❤' : '°';
  return CHAR_BY_CODE[code] ?? EMOJI_BY_CHIP[code] ?? ' ';
}

/** @param {number} code */
function isChip(code) {
  return code >= CHIP.red && code <= CHIP.filled;
}

/**
 * Whether a board shows a picture: different colours, and nothing to read.
 *
 * @param {number[][]} grid
 */
function isDrawing(grid) {
  const codes = new Set(grid.flat());
  return codes.size > 1 && Array.from(codes).every((code) => code === 0 || isChip(code));
}

/**
 * The words on a board as one line of text. Colour chips are decoration and
 * only appear when there is nothing else to read.
 *
 * @param {number[][]} grid
 * @param {{ heart?: boolean }} [options]
 * @returns {string}
 */
function gridToText(grid, options = {}) {
  const words = grid
    .map((row) => row.map((code) => (isChip(code) ? ' ' : decodeCode(code, options))).join('').trim())
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ');
  if (words) return words;
  const chips = new Set(grid.flat().filter(isChip).map((code) => EMOJI_BY_CHIP[code]));
  return Array.from(chips).join('');
}

/**
 * A board as text, line by line and including colour chips.
 *
 * @param {number[][]} grid
 * @param {{ heart?: boolean, boardColor?: string }} [options]
 * @returns {string}
 */
function gridToLines(grid, options = {}) {
  // A space is narrower than a chip, which would tear a drawing apart
  const blank = EMOJI_BY_CHIP[options.boardColor === 'white' ? CHIP.white : CHIP.black];
  const isPicture = isDrawing(grid);
  return grid
    .map((row) => row.map((code) => (isPicture && code === 0 ? blank : decodeCode(code, options))).join('').trimEnd())
    .join('\n');
}

module.exports = {
  BLANK,
  SPECIAL,
  CHIP,
  NEWLINE,
  SPRING,
  CHAR_BY_CODE,
  CODE_BY_CHAR,
  CODE_BY_NAME,
  VALID_CODES,
  isValidCode,
  isChip,
  encodeText,
  decodeCode,
  gridToText,
  isDrawing,
  gridToLines,
};
