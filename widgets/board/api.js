'use strict';

const { createApi } = require('../../lib/homey/views');

module.exports = createApi([
  'getBoard', 'showText', 'showDesign', 'clear', 'endTemporary', 'getDesigns',
]);
