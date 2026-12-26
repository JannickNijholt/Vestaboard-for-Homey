'use strict';

/**
 * What a Vestaboard looks like. Shared by the images Homey shows and by the
 * widget and the other views.
 */

/** Colours of the chips, by character code. */
const CHIP_COLORS = Object.freeze({
  63: '#da291c',
  64: '#fa7400',
  65: '#fcb81b',
  66: '#1f9a44',
  67: '#2083d5',
  68: '#702f8a',
  69: '#ffffff',
  70: '#1b1c1e',
});

const BOARD_COLORS = Object.freeze({
  black: {
    frame: '#0d0d0e', flap: '#1b1c1e', line: '#0b0b0c', ink: '#f4f4f2',
  },
  white: {
    frame: '#e3e3e6', flap: '#ffffff', line: '#dcdce0', ink: '#1b1c1e',
  },
});

const HEART_COLOR = '#da291c';

/** Sizes of the flaps and the space between them, in pixels. */
const SIZES = Object.freeze({
  flapWidth: 24, flapHeight: 41, gapX: 9, gapY: 17, margin: 26, seam: 6,
});

module.exports = {
  CHIP_COLORS, BOARD_COLORS, HEART_COLOR, SIZES,
};
