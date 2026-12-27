'use strict';

const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const dgram = require('node:dgram');
const net = require('node:net');
const { request } = require('../lib/http');
const { encodeQuery, decodeAnswers, resolveNames } = require('../lib/mdns');
const { BoardDiscovery, normalizeMac } = require('../lib/discovery');
const { findHosts, getNetwork } = require('../lib/network');
const { MockLocalBoard } = require('./helpers/mock-boards');

/** @type {(() => any)[]} */
let cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups) await cleanup();
  cleanups = [];
});

/** An answer that points back to the name in the question, as real ones do. */
function buildAnswer(name, address) {
  const question = encodeQuery([name]);
  const header = Buffer.alloc(12);
  header.writeUInt16BE(0x8400, 2);
  header.writeUInt16BE(1, 4);
  header.writeUInt16BE(1, 6);
  const record = Buffer.concat([
    Buffer.from([0xc0, 12, 0, 1, 0x80, 1, 0, 0, 0, 120, 0, 4]),
    Buffer.from(address.split('.').map(Number)),
  ]);
  return Buffer.concat([header, question.subarray(12), record]);
}

test('reads mDNS answers', () => {
  assert.deepEqual(decodeAnswers(buildAnswer('vestaboard.local', '192.168.1.20')), [
    { name: 'vestaboard.local', address: '192.168.1.20' },
  ]);
  assert.deepEqual(decodeAnswers(encodeQuery(['vestaboard.local'])), []);
});

test('survives broken packets', () => {
  const answer = buildAnswer('vestaboard.local', '192.168.1.20');
  for (let length = 0; length < answer.length; length++) decodeAnswers(answer.subarray(0, length));
  const loop = Buffer.from([0, 0, 0x84, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0xc0, 12, 0, 1, 0, 1]);
  assert.deepEqual(decodeAnswers(loop), []);
});

test('looks up names', async () => {
  const responder = dgram.createSocket('udp4');
  cleanups.push(() => responder.close());
  responder.on('message', (packet, { port, address }) => {
    responder.send(buildAnswer('Vestaboard.local', '10.0.0.7'), port, address);
  });
  await new Promise((resolve) => {
    responder.bind(0, '127.0.0.1', () => resolve(undefined));
  });
  const found = await resolveNames(['vestaboard.local', 'vestaboard-2.local'], {
    address: '127.0.0.1', port: responder.address().port, timeout: 200,
  });
  assert.deepEqual([...found], [['vestaboard.local', ['10.0.0.7']]]);
  assert.equal((await resolveNames([])).size, 0);
});

async function startBoard(options) {
  const board = new MockLocalBoard(options);
  await board.start();
  cleanups.push(() => board.stop());
  return board;
}

test('lists boards, and which of them still need their Local API enabled', async () => {
  const board = await startBoard();
  const other = await startBoard();
  other.headers = {};
  other.intercept = () => ({ status: 200, body: 'printer' });
  const discovery = new BoardDiscovery({
    getMacResults: () => [
      { address: '127.0.0.1:1', mac: '4C:93:A6:00:00:01' },
      { address: board.host, mac: '4c93a6000002' },
    ],
    resolve: async () => new Map([['vestaboard.local', [board.host]], ['vestaboard-2.local', [other.host]]]),
  });
  assert.deepEqual(await discovery.discover(), [
    {
      host: board.host, mac: '4c:93:a6:00:00:02', name: 'vestaboard.local', enabled: true, version: '2.4.1',
    },
    {
      host: '127.0.0.1:1', mac: '4c:93:a6:00:00:01', name: null, enabled: false, version: null,
    },
  ]);
});

test('keeps every address of a name', async () => {
  const responder = dgram.createSocket('udp4');
  cleanups.push(() => responder.close());
  responder.on('message', (packet, { port, address }) => {
    for (const host of ['192.168.1.57', '10.0.0.7', '192.168.1.57']) {
      responder.send(buildAnswer('vestaboard.local', host), port, address);
    }
  });
  await new Promise((resolve) => {
    responder.bind(0, '127.0.0.1', () => resolve(undefined));
  });
  const found = await resolveNames(['vestaboard.local', 'vestaboard-2.local'], {
    address: '127.0.0.1', port: responder.address().port, timeout: 200,
  });
  assert.deepEqual(found.get('vestaboard.local'), ['192.168.1.57', '10.0.0.7']);
});

test('tries every address in the network', async () => {
  const hosts = ['127.0.0.9', '127.0.0.200'];
  const servers = hosts.map(() => net.createServer((socket) => socket.destroy()));
  cleanups.push(...servers.map((server) => () => server.close()));
  await new Promise((resolve) => {
    servers[0].listen(0, hosts[0], () => resolve(undefined));
  });
  const { port } = servers[0].address();
  await new Promise((resolve) => {
    servers[1].listen(port, hosts[1], () => resolve(undefined));
  });
  assert.deepEqual((await findHosts('127.0.0.1:80', port)).sort(), hosts.sort());
  assert.deepEqual(await findHosts('127.0.0.9', port), ['127.0.0.200']);
  assert.deepEqual(await findHosts(null, port), []);
  assert.deepEqual([getNetwork('192.168.1.72:80'), getNetwork('fe80::1'), getNetwork(undefined)], ['192.168.1', null, null]);
});

test('finds boards that Homey and mDNS miss, those in its own network first', async () => {
  const [far, near, printer] = [await startBoard(), await startBoard(), await startBoard()];
  printer.headers = {};
  printer.intercept = () => ({ status: 200, body: 'printer' });
  const addresses = { '192.168.1.57': far.host, '10.0.0.7': near.host, '10.0.0.8': printer.host };
  const discovery = new BoardDiscovery({
    getMacResults: () => [],
    getLocalAddress: async () => '10.0.0.2:80',
    resolve: async () => new Map([['vestaboard.local', ['192.168.1.57']]]),
    scan: async (address, port) => {
      assert.deepEqual([address, port], ['10.0.0.2:80', 7000]);
      return ['10.0.0.7', '10.0.0.8'];
    },
    request: (url, options) => {
      const { hostname, pathname } = new URL(url);
      return request(`http://${addresses[hostname]}${pathname}`, options);
    },
  });
  assert.deepEqual((await discovery.discover()).map(({ host, name }) => [host, name]), [
    ['10.0.0.7', null], ['192.168.1.57', 'vestaboard.local'],
  ]);

  // The key is only for boards
  assert.equal(await discovery.relocate({ host: '10.0.0.9', key: 'none' }), null);
  const getKeys = (board) => board.requests.map(({ headers }) => headers['x-vestaboard-local-api-key']).filter(Boolean);
  assert.deepEqual(getKeys(near), ['none']);
  assert.deepEqual(getKeys(printer), []);
});

test('scans once for everyone who asks, and again when the answer is old', async () => {
  let scans = 0;
  let finish = () => {};
  const discovery = new BoardDiscovery({
    getMacResults: () => [],
    resolve: async () => new Map(),
    scan: () => {
      scans += 1;
      return new Promise((resolve) => {
        finish = () => resolve([]);
      });
    },
  });
  const tile = { host: '192.0.2.1', key: 'mine' };
  const searches = [discovery.discover(), discovery.discover(), discovery.relocate(tile)];
  await new Promise(setImmediate);
  finish();
  assert.deepEqual(await Promise.all(searches), [[], [], null]);
  assert.equal(scans, 1);

  assert.equal(await discovery.relocate(tile, [], { maxScanAge: 60000 }), null);
  assert.equal(scans, 1);
  discovery.scannedAt -= 60000;
  const again = discovery.relocate(tile, [], { maxScanAge: 60000 });
  await new Promise(setImmediate);
  finish();
  await again;
  assert.equal(scans, 2);
});

test('scans again after a scan that failed', async () => {
  let scans = 0;
  const discovery = new BoardDiscovery({
    getMacResults: () => [],
    resolve: async () => new Map(),
    scan: async () => {
      scans += 1;
      if (scans === 1) throw new Error('No network');
      return [];
    },
  });
  await assert.rejects(discovery.discover());
  assert.deepEqual(await discovery.discover(), []);
});

test('still finds boards when the address of Homey is unknown', async () => {
  const board = await startBoard();
  const discovery = new BoardDiscovery({
    getMacResults: () => [],
    getLocalAddress: async () => {
      throw new Error('No network');
    },
    resolve: async () => new Map([['vestaboard.local', [board.host]]]),
  });
  assert.equal((await discovery.discover()).length, 1);
});

test('finds a board again by its key', async () => {
  const other = await startBoard({ key: 'other' });
  const board = await startBoard({ key: 'mine' });
  const discovery = new BoardDiscovery({
    getMacResults: () => [{ address: other.host, mac: null }, { address: board.host, mac: null }],
    resolve: async () => new Map(),
  });
  const tile = { host: '192.0.2.1', key: 'mine' };
  assert.equal(await discovery.relocate(tile), board.host);
  assert.equal(await discovery.relocate(tile, [board.host]), null);
  assert.equal(await discovery.relocate({ ...tile, key: 'none' }), null);
});

test('normalises MAC addresses', () => {
  assert.equal(normalizeMac('4C-93-A6-0A-0B-0C'), '4c:93:a6:0a:0b:0c');
  assert.equal(normalizeMac('nope'), null);
  assert.equal(normalizeMac(undefined), null);
});
