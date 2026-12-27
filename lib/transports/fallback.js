'use strict';

const { VestaboardError } = require('../errors');

/** How long to leave the preferred connection alone after it failed. */
const COOLDOWN = 2 * 60 * 1000;

/** @typedef {import('./local').LocalTransport | import('./cloud').CloudTransport} Transport */

/**
 * Uses the preferred connection of a board, and the other one when that fails.
 */
class FallbackTransport {

  /**
   * @param {object} options
   * @param {Transport} options.primary
   * @param {Transport} options.secondary
   * @param {() => number} [options.now]
   * @param {(...args: any[]) => void} [options.log]
   */
  constructor({
    primary, secondary, now = Date.now, log = () => {},
  }) {
    this.primary = primary;
    this.secondary = secondary;
    this.now = now;
    this.log = log;
    this.skipPrimaryUntil = -Infinity;
    /**
     * Why the other connection is in use, or `null` when all is well.
     *
     * @type {VestaboardError|null}
     */
    this.primaryError = null;
  }

  /** The connection in use. */
  get kind() {
    return this.primaryError ? this.secondary.kind : this.primary.kind;
  }

  /**
   * @template T
   * @param {(transport: Transport) => Promise<T>} action
   * @returns {Promise<T>}
   */
  async run(action) {
    if (this.now() >= this.skipPrimaryUntil) {
      try {
        const result = await action(this.primary);
        this.primaryError = null;
        this.skipPrimaryUntil = -Infinity;
        return result;
      } catch (error) {
        const isUsable = error instanceof VestaboardError && !error.isConnectivity && !error.isCredentials;
        if (isUsable || !(error instanceof VestaboardError)) throw error;
        this.log(`Falling back to ${this.secondary.kind}:`, error.message);
        this.primaryError = error;
        this.skipPrimaryUntil = this.now() + COOLDOWN;
      }
    }
    try {
      return await action(this.secondary);
    } catch (error) {
      // Both fail: don't wait before trying the preferred connection again
      if (error instanceof VestaboardError && (error.isConnectivity || error.isCredentials)) {
        this.skipPrimaryUntil = -Infinity;
        throw this.primaryError ?? error;
      }
      throw error;
    }
  }

  /**
   * @param {{ expected?: number[][]|null, missed?: import('./local').Missed[], isSettling?: boolean }} [options]
   * @returns {Promise<import('./local').ReadResult>}
   */
  read(options) {
    return this.run((transport) => /** @type {any} */ (transport).read(options));
  }

  /**
   * @param {number[][]} grid
   * @param {{ transition?: string, speed?: string, forced?: boolean, expected?: number[][]|null, missed?: import('./local').Missed[] }} [options]
   * @returns {Promise<import('./local').WriteResult>}
   */
  write(grid, options) {
    return this.run((transport) => transport.write(grid, options));
  }

  /** @param {{ isFinal?: boolean }} [options] */
  destroy(options) {
    for (const transport of [this.primary, this.secondary]) /** @type {any} */ (transport).destroy(options);
  }

}

module.exports = { FallbackTransport, COOLDOWN };
