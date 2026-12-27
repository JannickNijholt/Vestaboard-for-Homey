'use strict';

const net = require('node:net');

/** How many addresses to try at once, to go easy on Homey and the router. */
const CONCURRENCY = 128;

/**
 * The part of an address that everything on a home network shares.
 *
 * @param {string|null|undefined} address
 */
const getNetwork = (address) => /^(\d+\.\d+\.\d+)\.\d+/.exec(address ?? '')?.[1] ?? null;

/**
 * @param {string} host
 * @param {number} port
 * @param {number} timeout
 * @returns {Promise<boolean>} Whether something accepts connections there.
 */
function isOpen(host, port, timeout) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    /** @param {boolean} result */
    const finish = (result) => {
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(timeout, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.on('error', () => finish(false));
  });
}

/**
 * Try every address in the same network. Homey doesn't notice every device by
 * itself, and not every board answers to its name.
 *
 * @param {string|null} address An address in the network, with or without a port.
 * @param {number} port
 * @param {{ timeout?: number }} [options]
 * @returns {Promise<string[]>} The other addresses that accept connections.
 */
async function findHosts(address, port, { timeout = 1200 } = {}) {
  const network = getNetwork(address);
  if (!network) return [];
  const queue = Array.from({ length: 254 }, (_, index) => `${network}.${index + 1}`)
    .filter((host) => host !== address?.split(':')[0]);
  /** @type {string[]} */
  const found = [];
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    for (let host = queue.shift(); host; host = queue.shift()) {
      if (await isOpen(host, port, timeout)) found.push(host);
    }
  }));
  return found;
}

module.exports = { findHosts, getNetwork };
