'use strict';

const { VestaboardError, translateError } = require('../errors');

/** @type {Record<string, number>} */
const UNITS = { seconds: 1000, minutes: 60 * 1000, hours: 60 * 60 * 1000 };

/**
 * @param {{ amount?: number, unit?: string }} args
 * @returns {number|undefined} Milliseconds, or nothing for a message that lasts.
 */
function readDuration({ amount, unit = 'minutes' }) {
  const value = Number(amount);
  return value > 0 ? value * (UNITS[unit] ?? UNITS.minutes) : undefined;
}

/**
 * Connect the Flow cards to the boards.
 *
 * @param {any} app
 */
function registerFlowCards(app) {
  const { homey } = app;

  /**
   * Run a card, and explain in the language of the user what went wrong.
   *
   * @param {(args: any) => Promise<any>|any} action
   */
  const wrap = (action) => async (/** @type {any} */ args) => {
    try {
      return await action(args);
    } catch (error) {
      if (!(error instanceof VestaboardError)) app.error(error);
      throw new Error(translateError(homey, error), { cause: error });
    }
  };

  /** @type {Record<string, (args: any) => Promise<any>|any>} */
  const actions = {
    show_text: ({ device, text }) => device.showText(text),
    show_text_layout: ({
      device, text, justify, align, transition, speed,
    }) => device.showText(text, {
      justify, align, transition, speed,
    }),
    show_text_temporary: ({ device, text, ...args }) => device.showText(text, { duration: readDuration(args) ?? 1000 }),
    show_text_urgent: ({ device, text, ...args }) => device.showText(text, { duration: readDuration(args), urgent: true }),
    show_lines: ({ device, justify, ...args }) => {
      const lines = [1, 2, 3, 4, 5, 6].map((number) => String(args[`line${number}`] ?? ''));
      while (lines.length > 1 && !lines[lines.length - 1].trim()) lines.pop();
      return device.showLines(lines, { justify });
    },
    show_code: ({ device, code }) => device.showCode(code),
    show_design: ({ device, design }) => device.showDesign(design.id),
    show_design_temporary: ({ device, design, ...args }) => device.showDesign(design.id, { duration: readDuration(args) ?? 1000 }),
    save_design: ({ device, name }) => device.saveDesign(name),
    fill: ({ device, color }) => device.fill(color),
    clear: ({ device }) => device.clear(),
    end_temporary: ({ device }) => device.endTemporary(),
    mute: ({ device, period }) => device.mute(period),
    unmute: ({ device }) => device.unmute(),
    show_text_everywhere: ({ text }) => app.showTextEverywhere(text),
  };
  for (const [id, action] of Object.entries(actions)) {
    const run = wrap(action);
    homey.flow.getActionCard(id).registerRunListener(async (/** @type {any} */ args) => {
      await run(args);
      return true;
    });
  }

  /** @type {Record<string, (args: any) => boolean>} */
  const conditions = {
    contains: ({ device, text }) => device.contains(text),
    is_blank: ({ device }) => device.isBlank(),
    is_temporary: ({ device }) => device.engine.isTemporary,
  };
  for (const [id, condition] of Object.entries(conditions)) {
    homey.flow.getConditionCard(id).registerRunListener(wrap(condition));
  }

  for (const id of ['show_design', 'show_design_temporary']) {
    homey.flow.getActionCard(id).registerArgumentAutocompleteListener('design', (/** @type {string} */ query, /** @type {any} */ { device }) => {
      const designs = device ? app.designs.listFor(device.geometry) : app.designs.list();
      const wanted = String(query ?? '').toLowerCase();
      return designs
        .filter((/** @type {any} */ { name }) => name.toLowerCase().includes(wanted))
        .map((/** @type {any} */ { id: designId, name, grid }) => ({
          id: designId, name, description: `${grid[0].length} × ${grid.length}`,
        }));
    });
  }
}

module.exports = { registerFlowCards, readDuration };
