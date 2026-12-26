'use strict';

const { ErrorCode, VestaboardError } = require('./errors');
const { resolveNames } = require('./mdns');
const { LocalBoard } = require('./transports/local');

/** Boards call themselves `vestaboard`, then `vestaboard-2` and so on. */
const HOSTNAMES = ['vestaboard.local', ...Array.from({ length: 11 }, (_, index) => `vestaboard-${index + 2}.local`)];

/**
 * @typedef {object} FoundBoard
 * @property {string} host IP address.
 * @property {string|null} mac
 * @property {string|null} name Hostname.
 * @property {boolean} enabled Whether its Local API answers.
 * @property {string|null} version
 */

/** @param {any} mac */
function normalizeMac(mac) {
  const digits = String(mac ?? '').toLowerCase().replace(/[^0-9a-f]/g, '');
  return digits.length === 12 ? /** @type {string[]} */ (digits.match(/../g)).join(':') : null;
}

/**
 * Finds Vestaboards on the local network: by the MAC addresses Homey sees, and
 * by the names the boards announce.
 */
class BoardDiscovery {

  /**
   * @param {object} options
   * @param {() => { address: string, mac: string|null }[]} options.getMacResults
   * @param {typeof resolveNames} [options.resolve]
   * @param {import('./http').HttpRequest} [options.request]
   * @param {(...args: any[]) => void} [options.log]
   */
  constructor({
    getMacResults, resolve = resolveNames, request, log = () => {},
  }) {
    this.getMacResults = getMacResults;
    this.resolve = resolve;
    this.request = request;
    this.log = log;
  }

  /**
   * Addresses that may belong to a Vestaboard, without contacting them.
   *
   * @returns {Promise<Map<string, { mac: string|null, name: string|null }>>}
   */
  async findCandidates() {
    /** @type {Map<string, { mac: string|null, name: string|null }>} */
    const candidates = new Map();
    for (const { address, mac } of this.getMacResults()) {
      if (address) candidates.set(address, { mac: normalizeMac(mac), name: null });
    }
    for (const [name, address] of await this.resolve(HOSTNAMES)) {
      candidates.set(address, { mac: candidates.get(address)?.mac ?? null, name });
    }
    return candidates;
  }

  /** @returns {Promise<FoundBoard[]>} */
  async discover() {
    const candidates = await this.findCandidates();
    const boards = await Promise.all(Array.from(candidates, async ([host, { mac, name }]) => {
      try {
        const { version } = await new LocalBoard(host, '', { request: this.request, retryDelay: 300 }).probe();
        return {
          host, mac, name, enabled: true, version,
        };
      } catch (error) {
        this.log(`No Local API at ${host}:`, /** @type {Error} */ (error).message);
        // The MAC address says it is a Vestaboard, so its Local API must be off
        return mac ? {
          host, mac, name, enabled: false, version: null,
        } : null;
      }
    }));
    return boards
      .filter((board) => board !== null)
      .sort((a, b) => Number(b.enabled) - Number(a.enabled)
        || a.host.localeCompare(b.host, undefined, { numeric: true }));
  }

  /**
   * Find a board again after it got another IP address. The key tells which
   * board is which, so this works without knowing the MAC address.
   *
   * @param {{ host: string, key: string, mac?: string|null }} tile
   * @param {string[]} [exclude] Addresses that are already accounted for.
   * @returns {Promise<string|null>} The new address, if any.
   */
  async relocate(tile, exclude = []) {
    const candidates = Array.from(await this.findCandidates())
      .filter(([host]) => host !== tile.host && !exclude.includes(host))
      // Try the board with the right MAC address first
      .sort(([, a], [, b]) => Number(b.mac !== null && b.mac === tile.mac) - Number(a.mac !== null && a.mac === tile.mac));
    for (const [host] of candidates) {
      try {
        await new LocalBoard(host, tile.key, { request: this.request, retryDelay: 300 }).read();
        return host;
      } catch (error) {
        const isOther = error instanceof VestaboardError && error.code === ErrorCode.INVALID_KEY;
        if (!isOther) this.log(`Skipping ${host}:`, /** @type {Error} */ (error).message);
      }
    }
    return null;
  }

}

module.exports = { BoardDiscovery, HOSTNAMES, normalizeMac };
