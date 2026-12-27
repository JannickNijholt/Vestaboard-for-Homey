'use strict';

const { createApi } = require('../../lib/homey/views');

module.exports = createApi([
  'getBoard', 'showText', 'showGrid', 'showDesign', 'clear', 'endTemporary', 'getDesigns',
]);
