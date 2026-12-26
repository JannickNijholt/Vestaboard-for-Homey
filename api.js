'use strict';

const { createApi } = require('./lib/homey/views');

module.exports = createApi([
  'getBoards', 'getBoard', 'showGrid', 'getDesigns', 'saveDesign', 'deleteDesign',
]);
