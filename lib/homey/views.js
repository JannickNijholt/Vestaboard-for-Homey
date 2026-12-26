'use strict';

const { VestaboardError, translateError } = require('../errors');

/**
 * What the widget and the settings page can ask for.
 *
 * @type {Record<string, (context: { homey: any, params: any, query: any, body: any }) => Promise<any>>}
 */
const endpoints = {
  async getBoards({ homey }) {
    return homey.app.getBoards().map((/** @type {any} */ board) => board.getSnapshot());
  },

  async getBoard({ homey, params }) {
    return homey.app.getBoard(params.id).getSnapshot();
  },

  async showText({ homey, params, body }) {
    const {
      text, justify, align, duration,
    } = body;
    const outcome = await homey.app.getBoard(params.id).showText(text, { justify, align, duration: readDuration(duration) });
    return { outcome };
  },

  async showGrid({ homey, params, body }) {
    const outcome = await homey.app.getBoard(params.id).showGrid(body.grid, { duration: readDuration(body.duration) });
    return { outcome };
  },

  async showDesign({ homey, params, body }) {
    const outcome = await homey.app.getBoard(params.id).showDesign(body.design, { duration: readDuration(body.duration) });
    return { outcome };
  },

  async clear({ homey, params }) {
    return { outcome: await homey.app.getBoard(params.id).clear() };
  },

  async endTemporary({ homey, params }) {
    return { ended: await homey.app.getBoard(params.id).endTemporary() };
  },

  async getDesigns({ homey }) {
    return homey.app.designs.list();
  },

  async saveDesign({ homey, body }) {
    return homey.app.designs.save({ id: body.id, name: body.name, grid: body.grid });
  },

  async deleteDesign({ homey, params }) {
    homey.app.designs.remove(params.id);
    return null;
  },
};

/** @param {any} seconds */
function readDuration(seconds) {
  const value = Number(seconds);
  return value > 0 ? value * 1000 : undefined;
}

/**
 * Pick endpoints for a view. Errors come out in the language of the user.
 *
 * @param {string[]} names
 */
function createApi(names) {
  return Object.fromEntries(names.map((name) => [name, async (/** @type {any} */ context) => {
    try {
      return await endpoints[name]({ params: {}, query: {}, body: {}, ...context });
    } catch (error) {
      if (!(error instanceof VestaboardError)) context.homey.app.error(error);
      throw new Error(translateError(context.homey, error), { cause: error });
    }
  }]));
}

module.exports = { createApi };
