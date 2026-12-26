'use strict';

const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const dgram = require('node:dgram');
const { encodeQuery, decodeAnswers, resolveNames } = require('../lib/mdns');
const { BoardDiscovery, normalizeMac } = require('../lib/discovery');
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
  assert.deepEqual([...found], [['vestaboard.local', '10.0.0.7']]);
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
    resolve: async () => new Map([['vestaboard.local', board.host], ['vestaboard-2.local', other.host]]),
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
