'use strict';

/**
 * How a Vestaboard changes from one message to the next.
 *
 * The names are those of the Vestaboard app and the Cloud API. The Local API
 * calls them differently, and offers a few more.
 */
const TRANSITIONS = Object.freeze({
  classic: { local: null, cloud: 'classic' },
  wave: { local: 'column', cloud: 'wave' },
  drift: { local: 'reverse-column', cloud: 'drift' },
  curtain: { local: 'edges-to-center', cloud: 'curtain' },
  row: { local: 'row', cloud: null },
  diagonal: { local: 'diagonal', cloud: null },
  random: { local: 'random', cloud: null },
});

/** @typedef {keyof typeof TRANSITIONS} Transition */
/** @typedef {'gentle'|'fast'} TransitionSpeed */

const TRANSITION_IDS = Object.freeze(/** @type {Transition[]} */ (Object.keys(TRANSITIONS)));
const SPEEDS = Object.freeze(/** @type {TransitionSpeed[]} */ (['gentle', 'fast']));

/** Time between two steps of a gentle animation. Without it steps follow at once. */
const GENTLE_STEP_MS = 1000;

/**
 * Steps an animation takes on one physical board.
 *
 * @param {string} strategy
 * @param {number} rows
 * @param {number} cols
 */
function countSteps(strategy, rows, cols) {
  switch (strategy) {
    case 'edges-to-center': return Math.ceil(cols / 2);
    case 'row': return rows;
    case 'diagonal': return rows + cols - 1;
    case 'random': return rows * cols;
    default: return cols;
  }
}

/** A gentle animation shouldn't take longer than this on any board. */
const GENTLE_MAX_MS = 20000;

/**
 * Fields that make the Local API animate a message.
 *
 * @param {string|undefined} transition
 * @param {string|undefined} speed
 * @param {{ rows: number, cols: number }} size Size of one physical board.
 * @returns {{ strategy?: string, step_interval_ms?: number, step_size?: number }}
 */
function toLocalAnimation(transition, speed, { rows, cols }) {
  const strategy = transition ? TRANSITIONS[/** @type {Transition} */ (transition)]?.local : null;
  if (!strategy) return {};
  if (speed !== 'gentle') return { strategy };
  const steps = countSteps(strategy, rows, cols);
  const stepSize = Math.max(1, Math.ceil((steps * GENTLE_STEP_MS) / GENTLE_MAX_MS));
  return { strategy, step_interval_ms: GENTLE_STEP_MS, step_size: stepSize };
}

/**
 * The transition the Cloud API offers for a name, or `null`.
 *
 * @param {string|undefined} transition
 * @returns {string|null}
 */
function toCloudTransition(transition) {
  return (transition && TRANSITIONS[/** @type {Transition} */ (transition)]?.cloud) || null;
}

module.exports = {
  TRANSITIONS,
  TRANSITION_IDS,
  SPEEDS,
  toLocalAnimation,
  toCloudTransition,
};
