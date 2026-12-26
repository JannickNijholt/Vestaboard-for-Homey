'use strict';

const { BLANK } = require('../characters');
const { ErrorCode, VestaboardError } = require('../errors');
const {
  blankChip, cloneGrid, createGrid, isBlank, isGrid, resolveFilled,
} = require('../grid');
const { request: httpRequest, parseJson } = require('../http');
const { toCloudTransition } = require('../transitions');

/** Can be pointed at a stand-in during development. */
const BASE_URL = process.env.VESTABOARD_CLOUD_URL || 'https://cloud.vestaboard.com';
const TIMEOUT = 10000;

/** The cloud drops messages that follow each other faster than this. */
const MIN_INTERVAL = 15000;

/** Time a board gets to pick up a message before its own transition returns. */
const RESTORE_TRANSITION_DELAY = 20000;

/** @typedef {'half-hour'|'one-hour'|'rest-of-day'|'one-year'} MuteDuration */

/** @type {readonly MuteDuration[]} */
const MUTE_DURATIONS = Object.freeze(['half-hour', 'one-hour', 'rest-of-day', 'one-year']);

/**
 * The Cloud API of Vestaboard. Works for every model, Note Arrays included.
 *
 * @see https://docs.vestaboard.com/docs/read-write-api/introduction
 */
class CloudTransport {

  /**
   * @param {object} options
   * @param {string} options.token Token of the board, or of the whole Note Array.
   * @param {'black'|'white'} [options.boardColor]
   * @param {import('../http').HttpRequest} [options.request]
   * @param {() => number} [options.now]
   * @param {string} [options.baseUrl]
   * @param {(...args: any[]) => void} [options.log]
   */
  constructor({
    token, boardColor = 'black', request = httpRequest, now = Date.now, baseUrl = BASE_URL, log = () => {},
  }) {
    this.kind = /** @type {const} */ ('cloud');
    this.token = token;
    this.boardColor = boardColor;
    this.request = request;
    this.now = now;
    this.baseUrl = baseUrl;
    this.log = log;
    this.lastWrite = -Infinity;
    /** @type {{ transition: string, transitionSpeed: string }|null} */
    this.originalTransition = null;
    /** @type {NodeJS.Timeout|null} */
    this.restoreTimer = null;
  }

  /**
   * @param {string} method
   * @param {string} path
   * @param {any} [json]
   * @returns {Promise<any>}
   */
  async call(method, path, json) {
    const response = await this.request(`${this.baseUrl}${path}`, {
      method, json, timeout: TIMEOUT, headers: { 'X-Vestaboard-Token': this.token },
    });
    const { status, text } = response;
    const body = parseJson(text);
    // Not modified: the board already shows this message
    if ((status >= 200 && status < 300) || status === 304) return body ?? {};

    const detail = (body?.message || text || `HTTP ${status}`).toString().slice(0, 200);
    const message = `Vestaboard cloud answered HTTP ${status}: ${detail}`;
    switch (true) {
      case status === 401 || status === 403:
        throw new VestaboardError(ErrorCode.INVALID_TOKEN, message, { status });
      case status === 404 && /paired|device|board/i.test(detail):
        throw new VestaboardError(ErrorCode.NO_PAIRED_BOARD, message, { status });
      case status === 423:
        throw new VestaboardError(ErrorCode.MUTED, message, { status });
      case status === 429:
        throw new VestaboardError(ErrorCode.RATE_LIMITED, message, { status, retryAfter: MIN_INTERVAL });
      case status >= 500:
        throw new VestaboardError(ErrorCode.SERVER_ERROR, message, { status, tokens: { status } });
      default:
        throw new VestaboardError(ErrorCode.REJECTED, message, { status, tokens: { detail } });
    }
  }

  /**
   * @returns {Promise<import('./local').ReadResult>}
   *   No grid when the board never had a message.
   */
  async read() {
    const body = await this.call('GET', '/');
    const current = body.currentMessage;
    const layout = typeof current?.layout === 'string' ? parseJson(current.layout) : current?.layout;
    if (layout === undefined || layout === null) {
      if (body.currentMessage === undefined) {
        throw new VestaboardError(ErrorCode.BAD_RESPONSE, 'The Vestaboard cloud returned no message');
      }
      return {
        grid: null, id: null, failures: [], via: this.kind,
      };
    }
    if (!isGrid(layout)) {
      throw new VestaboardError(ErrorCode.BAD_RESPONSE, 'The Vestaboard cloud returned an unknown message');
    }
    const grid = isBlank(layout, this.boardColor)
      ? createGrid(layout.length, layout[0].length)
      : resolveFilled(layout, this.boardColor);
    return {
      grid, id: current.id ?? null, failures: [], via: this.kind,
    };
  }

  /**
   * @param {number[][]} grid
   * @param {{ transition?: string, speed?: string, forced?: boolean }} [options]
   *   `forced` shows the message during quiet hours, and while the board is muted.
   * @returns {Promise<import('./local').WriteResult>}
   */
  async write(grid, { transition, speed, forced = false } = {}) {
    const wait = this.lastWrite + MIN_INTERVAL - this.now();
    if (wait > 0) {
      throw new VestaboardError(ErrorCode.RATE_LIMITED, 'Too soon after the previous message', { retryAfter: wait });
    }

    await this.prepareTransition(transition, speed);
    const characters = this.makeAcceptable(grid);
    const body = await this.call('POST', '/', forced ? { characters, forced: true } : { characters });
    this.lastWrite = this.now();
    return { id: body.id ?? null, failures: [], via: this.kind };
  }

  /**
   * The cloud refuses an empty message. A single chip in the colour of the board
   * is as good as empty.
   *
   * @param {number[][]} grid
   */
  makeAcceptable(grid) {
    if (!grid.every((row) => row.every((code) => code === BLANK))) return grid;
    const characters = cloneGrid(grid);
    characters[characters.length - 1][characters[0].length - 1] = blankChip(this.boardColor);
    return characters;
  }

  /**
   * In the cloud a transition belongs to the board and not to a message. So
   * change it just before the message, and put it back afterwards.
   *
   * @param {string|undefined} transition
   * @param {string|undefined} speed
   */
  async prepareTransition(transition, speed) {
    const cloudTransition = toCloudTransition(transition);
    if (this.restoreTimer) {
      clearTimeout(this.restoreTimer);
      this.restoreTimer = null;
    }
    try {
      if (!cloudTransition) {
        await this.restoreTransition();
        return;
      }
      const current = await this.getTransition();
      const wanted = { transition: cloudTransition, transitionSpeed: speed || current.transitionSpeed || 'gentle' };
      if (current.transition === wanted.transition && current.transitionSpeed === wanted.transitionSpeed) {
        if (this.originalTransition) this.scheduleRestore();
        return;
      }
      if (!this.originalTransition) this.originalTransition = current;
      await this.call('PUT', '/transition', wanted);
      this.scheduleRestore();
    } catch (error) {
      // The message matters more than the way it appears
      this.log('Could not set the transition:', /** @type {Error} */ (error).message);
    }
  }

  scheduleRestore() {
    this.restoreTimer = setTimeout(() => {
      this.restoreTimer = null;
      this.restoreTransition().catch((error) => this.log('Could not restore the transition:', error.message));
    }, RESTORE_TRANSITION_DELAY);
    this.restoreTimer.unref?.();
  }

  async restoreTransition() {
    if (!this.originalTransition) return;
    const { transition, transitionSpeed } = this.originalTransition;
    this.originalTransition = null;
    await this.call('PUT', '/transition', { transition, transitionSpeed });
  }

  /** @returns {Promise<{ transition: string, transitionSpeed: string }>} */
  async getTransition() {
    const { transition, transitionSpeed } = await this.call('GET', '/transition');
    return { transition, transitionSpeed };
  }

  /**
   * Change the transition of the board for good.
   *
   * @param {string} transition
   * @param {string} speed
   */
  async setTransition(transition, speed) {
    this.originalTransition = null;
    await this.call('PUT', '/transition', { transition: toCloudTransition(transition) ?? 'classic', transitionSpeed: speed });
  }

  /**
   * Have the board ignore messages from apps for a while.
   *
   * @param {MuteDuration} duration
   */
  async mute(duration) {
    return this.call('PUT', '/mute', { duration });
  }

  async unmute() {
    return this.call('DELETE', '/mute');
  }

  destroy() {
    if (this.restoreTimer) {
      clearTimeout(this.restoreTimer);
      this.restoreTimer = null;
      this.restoreTransition().catch(() => {});
    }
  }

}

module.exports = {
  CloudTransport, MUTE_DURATIONS, MIN_INTERVAL,
};
