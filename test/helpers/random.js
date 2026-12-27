'use strict';

/**
 * Picks one of its arguments, in the same way for the same seed (mulberry32).
 *
 * @param {number} seed
 */
function createPicker(seed) {
  let state = seed;
  const random = () => {
    state = (state + 0x6D2B79F5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 2 ** 32;
  };
  /**
   * @template T
   * @param {...T} options
   * @returns {T}
   */
  return (...options) => options[Math.floor(random() * options.length)];
}

module.exports = { createPicker };
