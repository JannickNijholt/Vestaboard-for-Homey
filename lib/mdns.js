'use strict';

const dgram = require('node:dgram');

const ADDRESS = '224.0.0.251';
const PORT = 5353;
const TYPE_A = 1;
const CLASS_IN = 1;
/** Ask for an answer straight to us, as we don't listen on the mDNS port. */
const UNICAST_RESPONSE = 0x8000;

/** @param {string} name */
function encodeName(name) {
  const labels = name.split('.').filter(Boolean).map((label) => {
    const bytes = Buffer.from(label, 'utf8').subarray(0, 63);
    return Buffer.concat([Buffer.from([bytes.length]), bytes]);
  });
  return Buffer.concat([...labels, Buffer.from([0])]);
}

/**
 * @param {string[]} names
 * @returns {Buffer} One packet that asks for the IPv4 address of every name.
 */
function encodeQuery(names) {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(names.length, 4);
  const questions = names.map((name) => {
    const suffix = Buffer.alloc(4);
    suffix.writeUInt16BE(TYPE_A, 0);
    suffix.writeUInt16BE(CLASS_IN | UNICAST_RESPONSE, 2);
    return Buffer.concat([encodeName(name), suffix]);
  });
  return Buffer.concat([header, ...questions]);
}

/**
 * @param {Buffer} packet
 * @param {number} start
 * @returns {{ name: string, end: number }}
 */
function decodeName(packet, start) {
  /** @type {string[]} */
  const labels = [];
  let position = start;
  let end = -1;
  let jumps = 0;
  for (;;) {
    const length = packet.readUInt8(position);
    if (length === 0) {
      if (end < 0) end = position + 1;
      return { name: labels.join('.'), end };
    }
    if ((length & 0xc0) === 0xc0) {
      // The rest of the name is found elsewhere in the packet
      if (end < 0) end = position + 2;
      jumps += 1;
      if (jumps > 20) throw new RangeError('Too many pointers');
      position = packet.readUInt16BE(position) & 0x3fff;
    } else {
      labels.push(packet.toString('utf8', position + 1, position + 1 + length));
      position += 1 + length;
    }
  }
}

/**
 * @param {Buffer} packet
 * @returns {{ name: string, address: string }[]} All IPv4 addresses in an answer.
 */
function decodeAnswers(packet) {
  /** @type {{ name: string, address: string }[]} */
  const answers = [];
  try {
    const isResponse = (packet.readUInt16BE(2) & 0x8000) !== 0;
    if (!isResponse) return answers;
    const questions = packet.readUInt16BE(4);
    const records = packet.readUInt16BE(6) + packet.readUInt16BE(8) + packet.readUInt16BE(10);
    let position = 12;
    for (let i = 0; i < questions; i++) position = decodeName(packet, position).end + 4;
    for (let i = 0; i < records; i++) {
      const { name, end } = decodeName(packet, position);
      const type = packet.readUInt16BE(end);
      const length = packet.readUInt16BE(end + 8);
      const data = end + 10;
      if (type === TYPE_A && length === 4) {
        answers.push({ name, address: Array.from(packet.subarray(data, data + 4)).join('.') });
      }
      position = data + length;
    }
  } catch (error) {
    // Anyone on the network can send packets: keep what made sense
    if (!(error instanceof RangeError)) throw error;
  }
  return answers;
}

/**
 * Look up hostnames on the local network, such as `vestaboard.local`.
 *
 * @param {string[]} names
 * @param {{ timeout?: number, address?: string, port?: number }} [options]
 * @returns {Promise<Map<string, string[]>>} IP addresses by lower case name, as
 *   more than one device can use a name. Names that nobody answers for are
 *   missing; this never fails.
 */
function resolveNames(names, { timeout = 2500, address = ADDRESS, port = PORT } = {}) {
  /** @type {Map<string, string[]>} */
  const found = new Map();
  const wanted = new Set(names.map((name) => name.toLowerCase()));
  if (wanted.size === 0) return Promise.resolve(found);

  return new Promise((resolve) => {
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    /** @type {NodeJS.Timeout[]} */
    const timers = [];
    const finish = () => {
      timers.forEach(clearTimeout);
      timers.length = 0;
      socket.removeAllListeners('message');
      try {
        socket.close();
      } catch {
        // Already closed
      }
      resolve(found);
    };

    socket.on('error', finish);
    socket.on('message', (packet) => {
      for (const answer of decodeAnswers(packet)) {
        const name = answer.name.toLowerCase();
        const addresses = found.get(name) ?? [];
        if (wanted.has(name) && !addresses.includes(answer.address)) found.set(name, [...addresses, answer.address]);
      }
      if (found.size === wanted.size) finish();
    });
    socket.bind(0, () => {
      const query = encodeQuery([...wanted]);
      const send = () => socket.send(query, port, address, (error) => {
        if (error) finish();
      });
      send();
      // Multicast gets lost now and then, on Wi-Fi in particular
      timers.push(setTimeout(send, Math.min(700, timeout / 3)), setTimeout(finish, timeout));
    });
  });
}

module.exports = { encodeQuery, decodeAnswers, resolveNames };
