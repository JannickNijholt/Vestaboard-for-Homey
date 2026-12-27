'use strict';

const { ErrorCode, VestaboardError } = require('./errors');
const { resolveNames } = require('./mdns');
const { findHosts, getNetwork } = require('./network');
const { DEFAULT_PORT, LocalBoard } = require('./transports/local');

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
 * Finds Vestaboards on the local network: by the MAC addresses Homey sees, by
 * the names the boards announce, and by trying every address. None of these
 * finds every board on every network.
 */
class BoardDiscovery {

  /**
   * @param {object} options
   * @param {() => { address: string, mac: string|null }[]} options.getMacResults
   * @param {() => Promise<string|null>} [options.getLocalAddress] The address of Homey.
   * @param {typeof resolveNames} [options.resolve]
   * @param {typeof findHosts} [options.scan]
   * @param {import('./http').HttpRequest} [options.request]
   * @param {(...args: any[]) => void} [options.log]
   */
  constructor({
    getMacResults, getLocalAddress = async () => null, resolve = resolveNames, scan = findHosts, request, log = () => {},
  }) {
    this.getMacResults = getMacResults;
    this.getLocalAddress = getLocalAddress;
    this.resolve = resolve;
    this.scan = scan;
    this.scannedAt = -Infinity;
    /** @type {string[]} */
    this.scanned = [];
    /** @type {Promise<string[]>|null} The scan that is going on. */
    this.scanning = null;
    /** @type {Promise<FoundBoard[]>|null} The search that is going on. */
    this.discovering = null;
    this.request = request;
    this.log = log;
  }

  /** @returns {Promise<string|null>} */
  async findLocalAddress() {
    try {
      return await this.getLocalAddress();
    } catch (error) {
      this.log('Own address is unknown:', /** @type {Error} */ (error).message);
      return null;
    }
  }

  /**
   * All addresses with something on the port of the Local API, which may well be
   * another device. Never scans twice at the same time.
   *
   * @param {number} maxAge How old an earlier answer may be, in milliseconds.
   */
  async scanNetwork(maxAge) {
    if (!this.scanning && Date.now() - this.scannedAt < maxAge) return this.scanned;
    this.scanning ??= this.findLocalAddress()
      .then((address) => this.scan(address, DEFAULT_PORT))
      .then((hosts) => {
        this.scannedAt = Date.now();
        this.scanned = hosts;
        return hosts;
      })
      .finally(() => {
        this.scanning = null;
      });
    return this.scanning;
  }

  /**
   * Addresses that may belong to a Vestaboard.
   *
   * @param {{ maxScanAge: number }} options
   * @returns {Promise<Map<string, { mac: string|null, name: string|null }>>}
   */
  async findCandidates({ maxScanAge }) {
    /** @type {Map<string, { mac: string|null, name: string|null }>} */
    const candidates = new Map();
    const [names, scanned] = await Promise.all([this.resolve(HOSTNAMES), this.scanNetwork(maxScanAge)]);
    for (const { address, mac } of this.getMacResults()) {
      if (address) candidates.set(address, { mac: normalizeMac(mac), name: null });
    }
    for (const [name, addresses] of names) {
      for (const address of addresses) candidates.set(address, { mac: candidates.get(address)?.mac ?? null, name });
    }
    for (const address of scanned) {
      if (!candidates.has(address)) candidates.set(address, { mac: null, name: null });
    }
    return candidates;
  }

  /** @returns {Promise<FoundBoard[]>} */
  async discover() {
    this.discovering ??= this.findBoards().finally(() => {
      this.discovering = null;
    });
    return this.discovering;
  }

  /** @returns {Promise<FoundBoard[]>} */
  async findBoards() {
    const [candidates, address] = await Promise.all([this.findCandidates({ maxScanAge: 0 }), this.findLocalAddress()]);
    const isNear = (/** @type {FoundBoard} */ board) => getNetwork(board.host) === getNetwork(address);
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
      // A board can have an address in another network too, that works less well
      .sort((a, b) => Number(b.enabled) - Number(a.enabled) || Number(isNear(b)) - Number(isNear(a))
        || a.host.localeCompare(b.host, undefined, { numeric: true }));
  }

  /**
   * @param {string} host The address of a Vestaboard.
   * @param {string[]} keys
   * @returns {Promise<string|null>} The key that belongs to it, if any.
   */
  async findKey(host, keys) {
    for (const key of keys) {
      try {
        await new LocalBoard(host, key, { request: this.request, retryDelay: 300 }).read();
        return key;
      } catch (error) {
        const isOther = error instanceof VestaboardError && error.code === ErrorCode.INVALID_KEY;
        if (!isOther) return null;
      }
    }
    return null;
  }

  /**
   * Find a board again after it got another IP address. The key tells which
   * board is which, so this works without knowing the MAC address.
   *
   * @param {{ host: string, key: string, mac?: string|null }} tile
   * @param {string[]} [exclude] Addresses that are already accounted for.
   * @param {{ maxScanAge?: number }} [options]
   * @returns {Promise<string|null>} The new address, if any.
   */
  async relocate(tile, exclude = [], { maxScanAge = 0 } = {}) {
    const candidates = Array.from(await this.findCandidates({ maxScanAge }))
      .filter(([host]) => host !== tile.host && !exclude.includes(host))
      // Try the board with the right MAC address first
      .sort(([, a], [, b]) => Number(b.mac !== null && b.mac === tile.mac) - Number(a.mac !== null && a.mac === tile.mac));
    for (const [host, { mac, name }] of candidates) {
      try {
        const board = new LocalBoard(host, tile.key, { request: this.request, retryDelay: 300 });
        // Never send the key to a device that may be something else
        if (!mac && !name) await board.probe();
        await board.read();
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
