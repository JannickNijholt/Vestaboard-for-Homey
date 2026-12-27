'use strict';

const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { createGrid, gridsEqual } = require('../lib/grid');
const { createGeometry } = require('../lib/models');
const { layoutText } = require('../lib/layout');
const { request: httpRequest } = require('../lib/http');
const { ErrorCode, VestaboardError } = require('../lib/errors');
const {
  LocalTransport, LocalBoard, connectLocalBoard, normalizeHost,
} = require('../lib/transports/local');
const { CloudTransport } = require('../lib/transports/cloud');
const { FallbackTransport, COOLDOWN } = require('../lib/transports/fallback');
const { MockLocalBoard, MockCloud } = require('./helpers/mock-boards');

const hasCode = (code) => (/** @type {any} */ error) => {
  assert.equal(error.code, code, error.message);
  return true;
};
const fast = { retryDelay: 5 };

/** @type {{ stop(): Promise<void> }[]} */
let servers = [];
/** @template {{ start(): Promise<any>, stop(): Promise<void> }} T @param {T} server @returns {Promise<T>} */
async function start(server) {
  servers.push(server);
  await server.start();
  return server;
}
afterEach(async () => {
  await Promise.all(servers.map((server) => server.stop()));
  servers = [];
});

test('cleans up addresses', () => {
  assert.equal(normalizeHost(' 192.168.1.20 '), '192.168.1.20');
  assert.equal(normalizeHost('http://192.168.1.20:7000/local-api/message'), '192.168.1.20');
  assert.equal(normalizeHost('Vestaboard.local'), 'vestaboard.local');
  assert.equal(normalizeHost('192.168.1.20:7001'), '192.168.1.20:7001');
  assert.equal(normalizeHost('not an address'), '');
  assert.equal(normalizeHost('ftp://x'), '');
  assert.equal(normalizeHost(''), '');
});

describe('local', () => {
  /** @type {MockLocalBoard} */
  let board;
  const transport = (options = {}) => new LocalTransport({
    geometry: createGeometry('flagship'),
    tiles: [{
      row: 0, col: 0, host: board.host, key: 'local-key',
    }],
    ...fast,
    ...options,
  });
  beforeEach(async () => {
    board = await start(new MockLocalBoard());
  });

  test('sends and reads back a message', async () => {
    const local = transport();
    const { grid } = layoutText('Hello', { rows: 6, cols: 22 });
    const written = await local.write(grid);
    assert.deepEqual(written, {
      id: null, failures: [], missed: [], via: 'local',
    });
    assert.deepEqual(board.requests.at(-1).json, grid);
    assert.equal(gridsEqual((await local.read()).grid, grid), true);
    assert.equal(local.version, '2.4.1');
  });

  test('clears the board with an empty message', async () => {
    board.grid = createGrid(6, 22, 1);
    await transport().write(createGrid(6, 22));
    assert.equal(gridsEqual(board.grid, createGrid(6, 22)), true);
  });

  test('adds an animation', async () => {
    await transport().write(createGrid(6, 22, 1), { transition: 'curtain', speed: 'fast' });
    assert.equal(board.lastAnimation.strategy, 'edges-to-center');
    await transport().write(createGrid(6, 22, 1), { transition: 'random', speed: 'gentle' });
    assert.ok(board.lastAnimation.step_interval_ms > 0);
    await transport().write(createGrid(6, 22, 1), { transition: 'classic', speed: 'gentle' });
    assert.equal(board.lastAnimation, null);
  });

  test('swaps black and white on a white board, and replaces the filled chip', async () => {
    const grid = createGrid(6, 22);
    grid[0].splice(0, 3, 69, 70, 71);
    const white = transport({ boardColor: 'white' });
    await white.write(grid);
    assert.deepEqual(board.grid[0].slice(0, 3), [70, 69, 69]);
    assert.deepEqual((await white.read()).grid?.[0].slice(0, 3), [69, 70, 70]);
    await transport().write(grid);
    assert.deepEqual(board.grid[0].slice(0, 3), [69, 70, 69]);
  });

  test('understands a bare array as well', async () => {
    board.intercept = () => ({ status: 200, body: createGrid(6, 22, 2) });
    assert.equal((await transport().read()).grid?.[0][0], 2);
  });

  test('explains what went wrong', async () => {
    await assert.rejects(new LocalBoard(board.host, 'wrong').read(), hasCode('invalid_key'));
    board.intercept = () => ({ status: 200, body: {} });
    await assert.rejects(transport().read(), hasCode('bad_response'));
    board.intercept = () => ({ status: 200, body: { message: createGrid(3, 15) } });
    await assert.rejects(transport().read(), hasCode('wrong_model'));
    board.intercept = () => ({ status: 503, body: 'busy' });
    await assert.rejects(transport().write(createGrid(6, 22)), hasCode('server_error'));
    board.intercept = () => ({ status: 400, body: { message: 'Nope' } });
    await assert.rejects(transport().write(createGrid(6, 22)), hasCode('rejected'));
    await assert.rejects(transport({ tiles: [] }).read(), hasCode('not_configured'));
    await board.stop();
    await assert.rejects(transport().read(), hasCode('unreachable'));
  });

  test('recognises something that is not a Vestaboard', async () => {
    board.headers = {};
    board.intercept = () => ({ status: 200, body: '<html>Hi</html>' });
    await assert.rejects(new LocalBoard(board.host, 'x').read(), hasCode('not_a_vestaboard'));
    await assert.rejects(new LocalBoard(board.host).probe(), hasCode('not_a_vestaboard'));
  });

  test('tries once more when the board refuses the connection', async () => {
    const { port } = board;
    await board.stop();
    const reading = new LocalBoard(`127.0.0.1:${port}`, 'local-key', { retryDelay: 150 }).read();
    setTimeout(() => board.start(port), 50);
    assert.ok((await reading).grid);
  });

  test('does not repeat a message that may have arrived', async () => {
    board.intercept = () => ({ status: 0, hang: true });
    const impatient = (url, options) => httpRequest(url, { ...options, timeout: 100 });
    await assert.rejects(transport({ request: impatient }).write(createGrid(6, 22)), (/** @type {any} */ error) => {
      assert.equal(error.code, 'timeout');
      assert.equal(error.sent, true);
      return true;
    });
    assert.equal(board.writes().length, 1);
  });

  test('trades an enablement token for a key', async () => {
    const withKey = await connectLocalBoard(board.host, ' local-key ', fast);
    assert.equal(withKey.isNewKey, false);
    assert.equal(withKey.geometry.model, 'flagship');
    const withToken = await connectLocalBoard(board.host, 'enablement-token', fast);
    assert.equal(withToken.key, 'local-key');
    assert.equal(withToken.isNewKey, true);
    await assert.rejects(connectLocalBoard(board.host, 'nonsense', fast), hasCode('invalid_key'));
  });

  test('hands over a new key even when reading fails afterwards', async () => {
    board.intercept = ({ headers }) => (headers['x-vestaboard-local-api-key'] === 'local-key'
      ? { status: 500, body: 'rebooting' } : undefined);
    await assert.rejects(connectLocalBoard(board.host, 'enablement-token', fast), (/** @type {any} */ error) => {
      assert.equal(error.newKey, 'local-key');
      return true;
    });
  });
});

describe('local Note Array', () => {
  /** @type {MockLocalBoard[]} */
  let notes;
  /** @type {LocalTransport} */
  let array;
  beforeEach(async () => {
    notes = await Promise.all([0, 1, 2, 3].map((index) => start(new MockLocalBoard({ rows: 3, cols: 15, key: `key-${index}` }))));
    array = new LocalTransport({
      geometry: createGeometry('note-array', 2, 2),
      tiles: notes.map((note, index) => ({
        row: Math.floor(index / 2), col: index % 2, host: note.host, key: `key-${index}`,
      })),
      ...fast,
    });
  });

  test('gives every Note its own part', async () => {
    const grid = createGrid(6, 30).map((row, y) => row.map((_, x) => (y < 3 ? 1 : 3) + (x < 15 ? 0 : 1)));
    await array.write(grid);
    notes.forEach((note, index) => assert.equal(gridsEqual(note.grid, createGrid(3, 15, index + 1)), true));
    assert.equal(gridsEqual((await array.read()).grid, grid), true);
  });

  /** Turn the last Note off, and send a message it misses. */
  async function missMessage() {
    await array.write(createGrid(6, 30, 5));
    await notes[3].stop();
    const { missed, failures } = await array.write(createGrid(6, 30, 6), { expected: createGrid(6, 30, 5) });
    assert.deepEqual(failures.map(({ row, col }) => [row, col]), [[1, 1]]);
    assert.deepEqual(missed, [{ row: 1, col: 1, before: [createGrid(3, 15, 5)] }]);
    return missed;
  }

  test('carries on without a Note that is off', async () => {
    const expected = createGrid(6, 30, 6);
    let missed = await missMessage();
    const away = await array.read({ expected, missed });
    assert.equal(away.failures.length, 1);
    assert.equal(gridsEqual(away.grid, expected), true);
    assert.deepEqual(away.missed, missed);

    // Another message in the meantime: it may show any of the ones before
    ({ missed } = await array.write(createGrid(6, 30, 7), { expected, missed: away.missed }));
    assert.deepEqual(missed[0].before, [createGrid(3, 15, 5), createGrid(3, 15, 6)]);

    // Once it is back, it gets the message it missed
    await notes[3].start();
    const back = await array.read({ expected: createGrid(6, 30, 7), missed });
    assert.deepEqual([back.failures, back.missed], [[], []]);
    assert.equal(gridsEqual(back.grid, createGrid(6, 30, 7)), true);
    assert.equal(gridsEqual(notes[3].grid, createGrid(3, 15, 7)), true);
  });

  test('doesn\'t put an old part over a newer message', async () => {
    const expected = createGrid(6, 30, 6);
    const missed = await missMessage();
    await notes[3].start();
    const writes = notes[3].writes().length;

    // All of them got another message
    notes.forEach((note) => {
      note.grid = createGrid(3, 15, 8);
    });
    const settling = await array.read({ expected, missed, isSettling: true });
    assert.deepEqual(settling.missed, missed, 'the others may still have to turn');
    const read = await array.read({ expected, missed });
    assert.equal(gridsEqual(read.grid, createGrid(6, 30, 8)), true);
    assert.deepEqual(read.missed, []);

    // Or just the one that was away
    notes.slice(0, 3).forEach((note) => {
      note.grid = createGrid(3, 15, 6);
    });
    assert.equal((await array.read({ expected, missed })).grid?.[5][29], 8);
    assert.equal(notes[3].writes().length, writes);
  });

  test('recognises what a Note may show when it is back', async () => {
    const expected = createGrid(6, 30, 7);
    const { missed } = await array.write(expected, { expected: createGrid(6, 30, 6), missed: await missMessage() });
    await notes[3].start();
    // The message before did arrive after all, or it lost its power
    for (const code of [6, 0]) {
      notes[3].grid = createGrid(3, 15, code);
      const { grid } = await array.read({ expected, missed });
      assert.equal(gridsEqual(grid, expected), true);
      assert.equal(gridsEqual(notes[3].grid, createGrid(3, 15, 7)), true);
    }
  });

  test('still knows what a Note showed after many messages', async () => {
    let missed = await missMessage();
    for (let code = 7; code < 20; code++) {
      ({ missed } = await array.write(createGrid(6, 30, code), { expected: createGrid(6, 30, code - 1), missed }));
    }
    assert.deepEqual(missed[0].before.map(([[code]]) => code), [5, 15, 16, 17, 18]);
    await notes[3].start();
    await array.read({ expected: createGrid(6, 30, 19), missed });
    assert.equal(gridsEqual(notes[3].grid, createGrid(3, 15, 19)), true);
  });

  test('updates a Note of which it never knew what it showed', async () => {
    notes[3].grid = createGrid(3, 15, 9);
    await notes[3].stop();
    let { missed } = await array.write(createGrid(6, 30, 1));
    ({ missed } = await array.write(createGrid(6, 30, 2), { expected: createGrid(6, 30, 1), missed }));
    assert.deepEqual(missed[0].before, []);
    await notes[3].start();
    await array.read({ expected: createGrid(6, 30, 2), missed });
    assert.equal(gridsEqual(notes[3].grid, createGrid(3, 15, 2)), true);
  });

  test('tries again when a Note fails to catch up', async () => {
    const expected = createGrid(6, 30, 6);
    const missed = await missMessage();
    await notes[3].start();
    notes[3].intercept = ({ method }) => (method === 'POST' ? { status: 500, body: 'Busy' } : undefined);
    const read = await array.read({ expected, missed });
    assert.equal(gridsEqual(read.grid, expected), true);
    assert.equal(read.failures.length, 1);
    assert.deepEqual(read.missed, missed);
  });

  test('sees a board that was cleared through the cloud as empty', async () => {
    notes[3].grid[2][14] = 70;
    assert.equal(gridsEqual((await array.read()).grid, createGrid(6, 30)), true);
  });

  test('looks whether a Note has the message when its answer is lost', async () => {
    // Two have it, one doesn't, and one is off
    const request = /** @type {typeof httpRequest} */ (async (url, options) => {
      const response = await httpRequest(url, options);
      const isLost = options?.method === 'POST' && !url.includes(notes[2].host);
      if (isLost) throw new VestaboardError(ErrorCode.TIMEOUT, 'No answer', { sent: true });
      return response;
    });
    array.tiles.forEach((tile) => {
      tile.board.request = request;
    });
    notes[2].intercept = ({ method }) => (method === 'POST' ? { status: 500, body: 'Busy' } : undefined);
    await notes[3].stop();
    const { missed } = await array.write(createGrid(6, 30, 6), { expected: createGrid(6, 30) });
    assert.deepEqual(missed.map(({ row, col }) => [row, col]).sort(), [[1, 0], [1, 1]]);
  });

  test('fails when no Note answers', async () => {
    await Promise.all(notes.map((note) => note.stop()));
    await assert.rejects(array.write(createGrid(6, 30)), hasCode('unreachable'));
  });
});

describe('cloud', () => {
  /** @type {MockCloud} */
  let server;
  /** @type {any} */
  let board;
  let time = 0;
  const transport = (options = {}) => new CloudTransport({
    token: 'token', baseUrl: server.url, now: () => time, ...options,
  });
  beforeEach(async () => {
    time = 1_000_000;
    server = await start(new MockCloud());
    board = server.addBoard('token');
  });

  test('sends and reads back a message', async () => {
    const cloud = transport();
    const { grid } = layoutText('Hello', { rows: 6, cols: 22 });
    const written = await cloud.write(grid);
    assert.equal(written.id, 'message-1');
    assert.deepEqual(server.requests.at(-1)?.json, { characters: grid });
    const read = await cloud.read();
    assert.equal(read.id, 'message-1');
    assert.equal(gridsEqual(read.grid, grid), true);
  });

  test('clears the board although the cloud refuses empty messages', async () => {
    for (const [boardColor, chip] of /** @type {const} */ ([['black', 70], ['white', 69]])) {
      const cloud = transport({ boardColor });
      await cloud.write(createGrid(6, 22));
      assert.equal(board.grid[5][21], chip);
      assert.equal(gridsEqual((await cloud.read()).grid, createGrid(6, 22)), true);
    }
  });

  test('waits between messages', async () => {
    const cloud = transport();
    await cloud.write(createGrid(6, 22, 1));
    time += 5000;
    await assert.rejects(cloud.write(createGrid(6, 22, 2)), (/** @type {any} */ error) => {
      assert.equal(error.code, 'rate_limited');
      assert.equal(error.retryAfter, 10000);
      return true;
    });
    time += 10000;
    await cloud.write(createGrid(6, 22, 2));
    assert.equal(board.grid[0][0], 2);
    // Not for an hour when the clock is set back
    time -= 3600 * 1000;
    await assert.rejects(cloud.write(createGrid(6, 22, 3)), hasCode('rate_limited'));
    time += 15000;
    await cloud.write(createGrid(6, 22, 3));
    assert.equal(board.grid[0][0], 3);
  });

  test('explains what went wrong', async () => {
    await assert.rejects(transport({ token: 'other' }).read(), hasCode('invalid_token'));
    server.intercept = () => ({ status: 404, body: { status: 'error', message: 'No paired device found for board' } });
    await assert.rejects(transport().read(), hasCode('no_paired_board'));
    server.intercept = () => ({ status: 429, body: {} });
    await assert.rejects(transport().read(), hasCode('rate_limited'));
    server.intercept = () => ({ status: 502, body: '<html>Bad gateway</html>' });
    await assert.rejects(transport().read(), hasCode('server_error'));
    server.intercept = () => ({ status: 200, body: '<html>Captive portal</html>' });
    await assert.rejects(transport().read(), hasCode('bad_response'));
    server.intercept = () => ({ status: 304 });
    await transport().write(createGrid(6, 22, 1));
  });

  test('handles a board without a message', async () => {
    board.grid = null;
    assert.equal((await transport().read()).grid, null);
  });

  test('shows urgent messages on a muted board', async () => {
    const cloud = transport();
    await cloud.mute('one-hour');
    await assert.rejects(cloud.write(createGrid(6, 22, 1)), hasCode('muted'));
    await cloud.write(createGrid(6, 22, 1), { forced: true });
    assert.equal(board.grid[0][0], 1);
    time += 60000;
    await cloud.unmute();
    await cloud.write(createGrid(6, 22, 2));
    assert.equal(board.grid[0][0], 2);
  });

  test('uses a transition for one message only', async () => {
    const cloud = transport();
    await cloud.write(createGrid(6, 22, 1), { transition: 'wave', speed: 'fast' });
    assert.deepEqual(board.shownWith, { transition: 'wave', transitionSpeed: 'fast' });
    time += 60000;
    await cloud.write(createGrid(6, 22, 2));
    assert.deepEqual(board.shownWith, { transition: 'classic', transitionSpeed: 'gentle' });
    assert.deepEqual(board.transition, { transition: 'classic', transitionSpeed: 'gentle' });

    time += 60000;
    await cloud.write(createGrid(6, 22, 1), { transition: 'drift', speed: 'fast' });
    cloud.destroy({ isFinal: true });
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
    assert.equal(board.transition.transition, 'classic');
  });

  test('doesn\'t forget the transition of the board', async () => {
    const memory = { lastWrite: 0, originalTransition: null };
    let changes = 0;
    const options = {
      memory,
      onMemory: () => {
        changes += 1;
      },
    };
    const first = transport(options);
    await first.write(createGrid(6, 22, 1), { transition: 'wave', speed: 'fast' });
    assert.deepEqual(memory.originalTransition, { transition: 'classic', transitionSpeed: 'gentle' });
    first.destroy();

    // The next connection takes over, and doesn't give up after a failure
    const second = transport(options);
    assert.notEqual(second.restoreTimer, null);
    server.intercept = ({ path }) => (path === '/transition' ? { status: 500, body: {} } : undefined);
    await assert.rejects(second.restoreTransition(), hasCode('server_error'));
    assert.notEqual(memory.originalTransition, null);
    server.intercept = null;
    await second.restoreTransition();
    assert.equal(board.transition.transition, 'classic');
    assert.equal(memory.originalTransition, null);
    assert.equal(changes, 3, 'the message, and the transition twice');

    // It also knows about the last message
    await assert.rejects(second.write(createGrid(6, 22, 2)), hasCode('rate_limited'));
    second.destroy();
  });

  test('sends the message when the transition can\'t be set', async () => {
    server.intercept = ({ path }) => (path === '/transition' ? { status: 400, body: {} } : undefined);
    const cloud = transport();
    await cloud.write(createGrid(6, 22, 1), { transition: 'wave', speed: 'fast' });
    assert.equal(board.grid[0][0], 1);
    cloud.destroy();
  });
});

describe('fallback', () => {
  test('uses the other connection until the preferred one is back', async () => {
    let time = 0;
    const local = await start(new MockLocalBoard());
    const cloud = await start(new MockCloud());
    const cloudBoard = cloud.addBoard('token');
    const transport = new FallbackTransport({
      primary: new LocalTransport({
        geometry: createGeometry('flagship'),
        tiles: [{
          row: 0, col: 0, host: local.host, key: 'local-key',
        }],
        ...fast,
      }),
      secondary: new CloudTransport({ token: 'token', baseUrl: cloud.url, now: () => time }),
      now: () => time,
    });

    assert.equal((await transport.write(createGrid(6, 22, 1))).via, 'local');
    const { port } = local;
    await local.stop();
    assert.equal((await transport.write(createGrid(6, 22, 2))).via, 'cloud');
    assert.equal(cloudBoard.grid[0][0], 2);
    assert.equal(transport.kind, 'cloud');
    assert.equal(transport.primaryError?.code, 'unreachable');

    // Still avoids the local connection, although it is back
    await local.start(port);
    assert.equal((await transport.read()).via, 'cloud');
    time += COOLDOWN;
    assert.equal((await transport.read()).via, 'local');
    assert.equal(transport.primaryError, null);
    transport.destroy();
  });

  test('reports the preferred connection when both fail', async () => {
    const local = await start(new MockLocalBoard());
    const cloud = await start(new MockCloud());
    const transport = new FallbackTransport({
      primary: new LocalTransport({
        geometry: createGeometry('flagship'),
        tiles: [{
          row: 0, col: 0, host: local.host, key: 'wrong',
        }],
        ...fast,
      }),
      secondary: new CloudTransport({ token: 'unknown', baseUrl: cloud.url }),
    });
    await assert.rejects(transport.read(), hasCode('invalid_key'));
  });

  test('does not hide that the board is muted', async () => {
    const local = await start(new MockLocalBoard());
    const cloud = await start(new MockCloud());
    cloud.addBoard('token', { muted: true });
    const transport = new FallbackTransport({
      primary: new CloudTransport({ token: 'token', baseUrl: cloud.url }),
      secondary: new LocalTransport({
        geometry: createGeometry('flagship'),
        tiles: [{
          row: 0, col: 0, host: local.host, key: 'local-key',
        }],
      }),
    });
    await assert.rejects(transport.write(createGrid(6, 22, 1)), hasCode('muted'));
    assert.equal(local.writes().length, 0);
  });
});
