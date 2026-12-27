'use strict';

const { after, before, beforeEach, afterEach, describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { CHIP } = require('../lib/characters');
const { createGrid } = require('../lib/grid');
const { BoardDiscovery } = require('../lib/discovery');
const { ErrorCode, VestaboardError } = require('../lib/errors');
const { request } = require('../lib/http');
const { FakeHomey } = require('./helpers/fake-homey');
const { MockCloud, MockLocalBoard } = require('./helpers/mock-boards');

/** Wait until something is true, for what happens in the background. */
async function until(check, what = 'condition', ms = 4000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((resolve) => {
      setTimeout(resolve, 10);
    });
  }
  assert.fail(`Took too long: ${what}`);
}

/** Send something to a pairing session that has to work. */
async function ask(session, event, data) {
  const answer = await session.emit(event, data);
  assert.equal(answer.ok, true, answer.message);
  return answer.result;
}

/** A board with text on its first line, in codes. */
function grid(rows, cols, codes = []) {
  const result = createGrid(rows, cols);
  codes.forEach((code, index) => {
    result[0][index] = code;
  });
  return result;
}

describe('app', () => {
  /** @type {FakeHomey} */
  let homey;
  /** @type {MockCloud} */
  let cloud;
  /** @type {any[]} */
  let servers;

  before(async () => {
    cloud = await new MockCloud().start();
    process.env.VESTABOARD_CLOUD_URL = cloud.url;
  });
  after(async () => {
    delete process.env.VESTABOARD_CLOUD_URL;
    await cloud.stop();
  });

  beforeEach(async () => {
    servers = [];
    cloud.boards.clear();
    cloud.requests = [];
    cloud.intercept = null;
    homey = await new FakeHomey().start();
    homey.app.discovery = { discover: async () => [], relocate: async () => null, findKey: async () => null };
  });

  afterEach(async () => {
    await homey.stop();
    await Promise.all(servers.map((server) => server.stop()));
    assert.deepEqual(homey.errors, []);
    assert.deepEqual([...homey.missingTexts], []);
  });

  async function createLocalBoard(options) {
    const board = await new MockLocalBoard(options).start();
    servers.push(board);
    return board;
  }

  async function pairLocal(driverId, board, finish = {}) {
    const session = await homey.pair(driverId);
    await ask(session, 'connect_local', { host: board.host, credential: board.key });
    const device = await session.createDevice(await ask(session, 'finish', finish));
    await until(() => device.engine.shown, 'first look at the board');
    return device;
  }

  async function pairCloud(driverId, token, finish = {}) {
    const session = await homey.pair(driverId);
    await ask(session, 'connect_cloud', { token });
    const device = await session.createDevice(await ask(session, 'finish', finish));
    await until(() => device.engine.shown, 'first look at the board');
    return device;
  }

  const text = (device) => device.getCapabilityValue('vestaboard_message');

  describe('a Flagship on the local network', () => {
    it('is added with an enablement token', async () => {
      const board = await createLocalBoard();
      const session = await homey.pair('flagship');
      const context = await ask(session, 'context');
      assert.deepEqual([context.model, context.isRepair, context.tiles, context.hasCloud], ['flagship', false, [], false]);

      const result = await ask(session, 'connect_local', { host: board.host, credential: 'enablement-token' });
      assert.deepEqual(result.newKeys, ['local-key']);
      assert.equal(result.isComplete, true);

      const fields = await ask(session, 'finish', { name: 'Hallway', boardColor: 'white', specialFlap: 'heart' });
      assert.equal(fields.name, 'Hallway');
      const device = await session.createDevice(fields);
      await until(() => device.engine.shown);
      assert.equal(device.getSetting('address'), board.host);
      assert.equal(device.getSetting('cloud_status'), 'Not set up');
      assert.equal(device.config.boardColor, 'white');
      assert.equal(device.config.heart, true);
      assert.equal(text(device), '');
    });

    it('shows messages, and tells Homey about them', async () => {
      const board = await createLocalBoard();
      const device = await pairLocal('flagship', board);
      assert.equal(await homey.runAction('show_text', { device, text: 'Hello world' }), true);
      assert.deepEqual(board.grid[2].slice(5, 16), [8, 5, 12, 12, 15, 0, 23, 15, 18, 12, 4]);
      await until(() => text(device) === 'HELLO WORLD');
      const [trigger] = homey.triggers;
      assert.equal(trigger.id, 'message_changed');
      assert.equal(trigger.tokens.text, 'HELLO WORLD');
      assert.equal(trigger.tokens.external, false);
      const png = await trigger.tokens.image.read();
      assert.equal(png.subarray(1, 4).toString(), 'PNG');
      assert.ok(trigger.tokens.image.updates > 0);
      assert.equal(device.camera.title, 'Board');
    });

    it('notices messages from elsewhere', async () => {
      const board = await createLocalBoard();
      const device = await pairLocal('flagship', board);
      board.grid = grid(6, 22, [8, 9]);
      await homey.press(device, 'button.refresh');
      await until(() => homey.triggers.length === 1);
      assert.equal(homey.triggers[0].tokens.external, true);
      assert.equal(homey.triggers[0].tokens.text, 'HI');
      assert.equal(await homey.checkCondition('contains', { device, text: 'hi' }), true);
      assert.equal(await homey.checkCondition('contains', { device, text: 'bye' }), false);
      assert.equal(await homey.checkCondition('is_blank', { device }), false);
    });

    it('returns to the previous message after a temporary one', async () => {
      const board = await createLocalBoard();
      const device = await pairLocal('flagship', board);
      await homey.runAction('show_text', { device, text: 'first' });
      await homey.runAction('show_text_temporary', { device, text: 'second', amount: 1, unit: 'hours' });
      assert.equal(await homey.checkCondition('is_temporary', { device }), true);
      await until(() => text(device) === 'SECOND');
      await homey.runAction('end_temporary', { device });
      await until(() => text(device) === 'FIRST');
      assert.equal(await homey.checkCondition('is_temporary', { device }), false);
      assert.ok(homey.triggers.some(({ id }) => id === 'temporary_ended'));

      await homey.runAction('show_text_temporary', { device, text: 'short', amount: 1, unit: 'seconds' });
      await until(() => text(device) === 'SHORT');
      await until(() => text(device) === 'FIRST', 'end of the message');
    });

    it('continues with a temporary message after a restart', async () => {
      const board = await createLocalBoard();
      const device = await pairLocal('flagship', board);
      await homey.runAction('show_text', { device, text: 'first' });
      await homey.runAction('show_text_temporary', { device, text: 'second', amount: 2, unit: 'seconds' });
      await until(() => text(device) === 'SECOND');
      const { fields } = device;
      await homey.stop();
      assert.ok(fields.store.engine, 'state is kept');

      homey = await new FakeHomey().start();
      const again = await homey.addDevice('flagship', fields);
      assert.equal(again.engine.isTemporary, true);
      await until(() => text(again) === 'FIRST', 'end of the message');
      assert.deepEqual(board.grid[2].slice(8, 13), [6, 9, 18, 19, 20]);
    });

    it('runs every kind of card', async () => {
      const board = await createLocalBoard();
      const device = await pairLocal('flagship', board);
      await homey.runAction('fill', { device, color: 'red' });
      assert.ok(board.grid.flat().every((code) => code === CHIP.red));
      await homey.runAction('clear', { device });
      assert.ok(board.grid.flat().every((code) => code === 0));
      assert.equal(await homey.checkCondition('is_blank', { device }), true);

      await homey.runAction('show_text_layout', {
        device, text: 'hi', justify: 'left', align: 'top', transition: 'wave', speed: 'fast',
      });
      assert.deepEqual(board.grid[0].slice(0, 3), [8, 9, 0]);
      assert.equal(board.lastAnimation.strategy, 'column');

      await homey.runAction('show_lines', {
        device, line1: 'a', line2: '', line3: 'b', line4: '', line5: '', line6: 'c', justify: 'left',
      });
      assert.deepEqual(board.grid.map((row) => row[0]), [1, 0, 2, 0, 0, 3]);

      await homey.runAction('show_code', { device, code: JSON.stringify({ components: [{ template: 'vbml' }] }) });
      assert.deepEqual(board.grid[0].slice(0, 4), [22, 2, 13, 12]);

      await homey.runAction('save_design', { device, name: 'Mine' });
      const [design] = await homey.flow.cards['actions.show_design'].autocomplete.design('mi', { device });
      assert.equal(design.name, 'Mine');
      await homey.runAction('clear', { device });
      await homey.runAction('show_design', { device, design });
      assert.deepEqual(board.grid[0].slice(0, 4), [22, 2, 13, 12]);
      await homey.runAction('show_design_temporary', { device, design, amount: 5, unit: 'minutes' });
      assert.equal(device.engine.isTemporary, true);
      await homey.runAction('show_text_everywhere', { text: 'all' });
      await homey.runAction('show_text_urgent', { device, text: 'fire', amount: 0, unit: 'minutes' });
      await until(() => text(device) === 'FIRE');
      await homey.press(device, 'button.clear');
      await until(() => text(device) === '');
    });

    it('says what is wrong, in the language of the user', async () => {
      await homey.stop();
      homey = await new FakeHomey({ language: 'nl' }).start();
      const board = await createLocalBoard();
      const device = await pairLocal('flagship', board);
      await assert.rejects(homey.runAction('mute', { device, period: 'one-hour' }), /cloud nodig/);
      await assert.rejects(homey.runAction('show_code', { device, code: '{oops' }), /Deze code klopt niet/);
      await assert.rejects(homey.runAction('show_design', { device, design: { id: 'gone' } }), /bestaat niet meer/);
      await assert.rejects(homey.changeSettings(device, { connection: 'cloud' }), /cloud nodig/);
      await assert.rejects(homey.changeSettings(device, { quiet_enabled: true, quiet_start: 'laat' }), /22:00/);
      await assert.rejects(homey.changeSettings(device, { address: 'not an address' }), /geldig adres/);
    });

    it('becomes unavailable when it is gone, and comes back', async () => {
      const board = await createLocalBoard();
      const device = await pairLocal('flagship', board);
      await board.stop();
      for (let i = 0; i < 3; i++) await device.engine.sync().catch(() => {});
      await until(() => !device.getAvailable());
      assert.match(device.availability.message, /can't be reached/);
      assert.equal(homey.triggers.at(-1).id, 'connection_lost');
      await board.start();
      await device.engine.sync();
      await until(() => device.getAvailable());
      assert.equal(homey.triggers.at(-1).id, 'connection_restored');
    });

    it('follows a board to another address', async () => {
      const board = await createLocalBoard();
      await homey.stop();
      homey = await new FakeHomey({ macs: { [board.host]: '4C:93:A6:00:00:01' } }).start();
      const device = await pairLocal('flagship', board);
      assert.equal(device.connections.tiles[0].mac, '4c:93:a6:00:00:01');
      await board.stop();
      await board.start(0);
      const strategy = homey.discovery.getStrategy('vestaboard');
      const { EventEmitter } = require('node:events');
      strategy.emit('result', Object.assign(new EventEmitter(), { id: '4c93a6000001', mac: '4c:93:a6:00:00:01', address: board.host }));
      await until(() => device.getSetting('address') === board.host);
      await homey.runAction('show_text', { device, text: 'moved' });
      assert.equal(board.grid.flat().filter(Boolean).length, 5);
    });

    it('notices at the start that a board has moved', async () => {
      const board = await createLocalBoard();
      const device = await pairLocal('flagship', board);
      const { fields } = device;
      fields.store.tiles[0].mac = '4c:93:a6:00:00:01';
      await homey.stop();
      await board.stop();
      await board.start(0);

      homey = await new FakeHomey().start();
      homey.discovery.getStrategy('vestaboard').results = {
        a: { id: '4c93a6000001', address: board.host },
        b: { id: '4c93a6000001' },
        c: { id: 'unknown', address: '192.0.2.1' },
      };
      const again = await homey.addDevice('flagship', fields);
      await until(() => again.getSetting('address') === board.host);
      await again.engine.sync();
      assert.equal(again.getAvailable(), true);
      await again.storeTiles([{ ...again.connections.tiles[0], mac: null }]);
      await again.onAddressFound(null, '192.0.2.1');
      assert.equal(again.connections.tiles[0].host, board.host);
    });

    it('keeps a temporary message that can\'t be seen', async () => {
      const board = await createLocalBoard();
      const device = await pairLocal('flagship', board);
      await homey.runAction('show_text', { device, text: 'first' });
      const code = JSON.stringify(createGrid(6, 22, CHIP.black));
      await device.showCode(code, { duration: 60000 });
      device.engine.settleUntil = 0;
      await device.engine.sync();
      assert.equal(await homey.checkCondition('is_temporary', { device }), true);
      assert.equal(await homey.checkCondition('is_blank', { device }), true);
    });

    it('saves everything before it stops', async () => {
      const board = await createLocalBoard();
      const device = await pairLocal('flagship', board);
      await homey.runAction('show_text_temporary', { device, text: 'hi', amount: 1, unit: 'hours' });
      const { setStoreValue } = device;
      device.setStoreValue = async (...args) => {
        await new Promise((resolve) => {
          setTimeout(resolve, 20);
        });
        return setStoreValue.apply(device, args);
      };
      await device.onUninit();
      assert.ok(device.fields.store.engine.temporary.until > Date.now());
      assert.ok(device.fields.store.cloudMemory);
    });

    it('searches when another device took over the address', async () => {
      const [board, other] = [await createLocalBoard(), await createLocalBoard({ key: 'other-key' })];
      const device = await pairLocal('flagship', board);
      homey.app.discovery.relocate = async (tile, taken) => {
        assert.deepEqual([tile.key, taken], ['local-key', []]);
        return board.host;
      };
      await device.storeTiles([{ ...device.connections.tiles[0], host: other.host }]);
      device.replaceTransport();
      await assert.rejects(device.engine.sync());
      await until(() => device.connections.tiles[0].host === board.host);
      await until(() => device.getAvailable());
    });

    it('keeps an address that works when Homey reports another one', async () => {
      const board = await createLocalBoard();
      const device = await pairLocal('flagship', board);
      await device.storeTiles([{ ...device.connections.tiles[0], mac: '4c:93:a6:00:00:01' }]);
      homey.app.discovery = new BoardDiscovery({ getMacResults: () => [] });
      await device.onAddressFound('4c:93:a6:00:00:01', '192.0.2.1');
      assert.equal(device.connections.tiles[0].host, board.host);
    });

    it('searches less often for a board that stays away', async () => {
      const board = await createLocalBoard();
      const device = await pairLocal('flagship', board);
      await device.engine.sync();
      const MINUTE = 60 * 1000;
      const ages = [];
      homey.app.discovery.relocate = async (tile, taken, { maxScanAge }) => {
        ages.push(maxScanAge / MINUTE);
        return null;
      };
      const { now } = Date;
      const start = now();
      try {
        for (const minutes of [0, 1, 5, 60, 6 * 60, 7 * 24 * 60]) {
          Date.now = () => start + minutes * MINUTE;
          await device.relocate(() => true);
        }
      } finally {
        Date.now = now;
      }
      assert.deepEqual(ages, [4, 4, 30, 180, 720]);
      await homey.press(device, 'button.refresh');
      await device.relocate(() => true);
      assert.equal(ages.at(-1), 4, 'soon again when the user asks for it');
    });

    it('does not search for a board when only the internet is gone', async () => {
      const board = await createLocalBoard();
      const device = await pairLocal('flagship', board);
      cloud.addBoard('token');
      const session = await homey.repair(device);
      await ask(session, 'connect_cloud', { token: 'token' });
      await ask(session, 'finish', { connection: 'cloud' });
      await homey.changeSettings(device, { fallback: false });
      assert.equal(device.transport.kind, 'cloud');
      homey.app.discovery.relocate = async () => assert.fail('The board is still where it was');
      for (let i = 0; i < 3; i++) device.onFailure(new VestaboardError(ErrorCode.UNREACHABLE, 'No internet'));
      assert.equal(device.missingSince, null);
    });

    it('is repaired at another address without entering the key again', async () => {
      const board = await createLocalBoard();
      const device = await pairLocal('flagship', board);
      await board.stop();
      await board.start(0);
      const session = await homey.repair(device);
      await ask(session, 'connect_local', { host: board.host, credential: '' });
      await ask(session, 'finish', {});
      assert.equal(device.getSetting('address'), board.host);
      await homey.runAction('show_text', { device, text: 'back' });
      assert.equal(board.grid.flat().filter(Boolean).length, 4);
    });

    it('can be written on where it is repaired', async () => {
      const board = await createLocalBoard();
      const device = await pairLocal('flagship', board);
      const message = createGrid(6, 22);
      message[4][7] = 8;
      const session = await homey.repair(device);
      assert.deepEqual((await ask(session, 'context')).board.grid, board.grid);
      assert.deepEqual(await ask(session, 'show_grid', { grid: message }), { outcome: 'shown' });
      assert.deepEqual(board.grid, message);
      assert.equal(device.engine.isTemporary, false);
      const wrong = await session.emit('show_grid', { grid: [[1]] });
      assert.equal(wrong.ok, false);
      const pairing = await homey.pair('flagship');
      assert.equal((await ask(pairing, 'context')).board, null);
      assert.equal((await pairing.emit('show_grid', { grid: message })).ok, false);
    });

    it('tells the widgets when it comes and goes', async () => {
      const board = await createLocalBoard();
      const device = await pairLocal('flagship', board);
      await until(() => homey.realtime.at(-1)?.data.isAvailable === true);
      await board.stop();
      for (let i = 0; i < 3; i++) await device.engine.sync().catch(() => {});
      await until(() => homey.realtime.at(-1).data.isAvailable === false, 'news about the failure');
      await board.start();
      await device.engine.sync();
      await until(() => homey.realtime.at(-1).data.isAvailable === true, 'news about the recovery');
    });

    it('tells the widgets how long a temporary message lasts', async () => {
      const board = await createLocalBoard();
      const device = await pairLocal('flagship', board);
      const ends = [];
      for (const amount of [1, 2]) {
        await homey.runAction('show_text_temporary', { device, text: 'same', amount, unit: 'hours' });
        await until(() => homey.realtime.at(-1).data.temporaryUntil > (ends.at(-1) ?? 0), 'a new end time');
        ends.push(homey.realtime.at(-1).data.temporaryUntil);
      }
      assert.ok(ends[1] - ends[0] >= 3600 * 1000);
    });

    it('removes a warning from before a restart', async () => {
      const board = await createLocalBoard();
      const device = await pairLocal('flagship', board);
      assert.equal(device.warning, null);
      device.warningText = 'old';
      device.warning = undefined;
      await device.engine.sync();
      await until(() => device.warningText === null);
    });

    it('takes over settings', async () => {
      const board = await createLocalBoard();
      const device = await pairLocal('flagship', board);
      await homey.changeSettings(device, { justify: 'left', align: 'bottom', special_flap: 'heart' });
      await homey.runAction('show_text', { device, text: 'x{heart}' });
      assert.deepEqual(board.grid[5].slice(0, 3), [24, 62, 0]);
      await until(() => text(device) === 'X❤');
      await homey.changeSettings(device, { board_color: 'white' });
      await until(() => homey.realtime.at(-1).data.boardColor === 'white');
    });

    it('waits during quiet hours, except when it is urgent', async () => {
      const board = await createLocalBoard();
      const device = await pairLocal('flagship', board);
      await homey.changeSettings(device, { quiet_enabled: true, quiet_start: '00:00', quiet_end: '23:59' });
      await homey.runAction('show_text', { device, text: 'later' });
      assert.ok(board.grid.flat().every((code) => code === 0));
      await homey.runAction('show_text_urgent', { device, text: 'now', amount: 0, unit: 'minutes' });
      assert.ok(board.grid.flat().some((code) => code !== 0));
    });
  });

  describe('a board in the cloud', () => {
    it('is added with a token and shows messages', async () => {
      const board = cloud.addBoard('token', { grid: grid(6, 22, [8, 9]) });
      const device = await pairCloud('flagship', ' token ');
      assert.equal(device.getSetting('connection'), 'cloud');
      assert.equal(device.getSetting('cloud_status'), 'Connected');
      await until(() => text(device) === 'HI');
      await homey.runAction('show_text', { device, text: 'cloud' });
      assert.equal(board.grid.flat().filter(Boolean).length, 5);
      await homey.runAction('mute', { device, period: 'one-hour' });
      assert.equal(board.muted, true);
      await homey.runAction('unmute', { device });
      assert.equal(board.muted, false);
    });

    it('puts the transition of the board back, also after a restart', async () => {
      const board = cloud.addBoard('token');
      const device = await pairCloud('flagship', 'token');
      await homey.runAction('show_text_layout', {
        device, text: 'hi', justify: 'left', align: 'top', transition: 'wave', speed: 'fast',
      });
      assert.equal(board.shownWith.transition, 'wave');
      const { fields } = device;
      await homey.stop();
      assert.equal(fields.store.cloudMemory.originalTransition.transition, 'classic');

      homey = await new FakeHomey().start();
      const again = await homey.addDevice('flagship', fields);
      // The cloud still needs time between messages
      await homey.runAction('show_text', { device: again, text: 'later' });
      assert.equal(again.engine.isRateLimited, true);
      await homey.removeDevice(again);
      await until(() => board.transition.transition === 'classic');
    });

    it('refuses the wrong model, a wrong token and a board that is there already', async () => {
      cloud.addBoard('token');
      cloud.addBoard('note', { rows: 3, cols: 15 });
      const session = await homey.pair('flagship');
      assert.equal((await session.emit('connect_cloud', { token: 'nope' })).code, 'invalid_token');
      assert.equal((await session.emit('connect_cloud', { token: '' })).code, 'invalid_token');
      const wrong = await session.emit('connect_cloud', { token: 'note' });
      assert.equal(wrong.code, 'wrong_model');
      assert.match(wrong.message, /15 × 3/);
      await pairCloud('flagship', 'token');
      assert.equal((await session.emit('connect_cloud', { token: 'token' })).code, 'already_paired');
      assert.equal((await session.emit('finish', {})).code, 'not_configured');
    });

    it('becomes unavailable when the token stops working, and can be repaired', async () => {
      cloud.addBoard('token');
      const device = await pairCloud('flagship', 'token');
      cloud.boards.clear();
      cloud.addBoard('new-token');
      await device.engine.sync().catch(() => {});
      await until(() => !device.getAvailable());
      assert.match(device.availability.message, /Repair/);

      const session = await homey.repair(device);
      assert.equal((await ask(session, 'context')).isRepair, true);
      await ask(session, 'connect_cloud', { token: 'new-token' });
      assert.equal(await ask(session, 'finish', {}), null);
      await until(() => device.getAvailable());
    });
  });

  describe('a Note', () => {
    it('works on the local network', async () => {
      const board = await createLocalBoard({ rows: 3, cols: 15 });
      const device = await pairLocal('note', board);
      await homey.runAction('show_text', { device, text: 'hi {heart}' });
      assert.deepEqual(board.grid[1].slice(4, 10), [0, 8, 9, 0, 62, 0]);
      await homey.runAction('show_lines', {
        device, line1: '1', line2: '2', line3: '3', line4: '4', line5: '', line6: '', justify: 'left',
      });
      assert.deepEqual(board.grid.map((row) => row[0]), [27, 28, 29]);
    });

    it('is refused as a Flagship, without losing the new key', async () => {
      const board = await createLocalBoard({ rows: 3, cols: 15 });
      const session = await homey.pair('flagship');
      const answer = await session.emit('connect_local', { host: board.host, credential: 'enablement-token' });
      assert.equal(answer.code, 'wrong_model');
      assert.equal(answer.newKey, 'local-key');

      // The board doesn't take the token again, but Homey does
      const other = await homey.pair('note');
      const result = await ask(other, 'connect_local', { host: board.host, credential: 'enablement-token' });
      assert.deepEqual(result.newKeys, ['local-key']);
      assert.equal(board.requests.filter(({ path }) => path === '/local-api/enablement').length, 1);
    });
  });

  describe('a drawing', () => {
    it('is described by its colors, or by the name of its design', async () => {
      const board = await createLocalBoard({ rows: 3, cols: 15 });
      board.grid = grid(3, 15, [CHIP.yellow, CHIP.blue, CHIP.yellow]);
      const device = await pairLocal('note', board);
      await until(() => text(device) === 'Drawing 🟨🟦');
      await device.saveDesign('Duck');
      await until(() => text(device) === 'Duck');

      await device.fill('red');
      await until(() => text(device) === '🟥');
      const { id } = homey.app.designs.list()[0];
      await device.showDesign(id);
      await until(() => homey.triggers.length === 2);
      assert.equal(homey.triggers[1].tokens.text, 'Duck');
      assert.equal(homey.triggers[1].tokens.lines.split('\n')[0], `🟨🟦🟨${'⬛'.repeat(12)}`);
      homey.app.designs.remove(id);
      await until(() => text(device) === 'Drawing 🟨🟦');
    });
  });

  describe('looking for boards', () => {
    const NEAR = '10.0.0.7';
    const FAR = '192.168.1.57';
    const OTHER = '10.0.0.8';

    /** Boards at made-up addresses. */
    function serve(addresses) {
      homey.app.discovery = new BoardDiscovery({
        getMacResults: () => [],
        resolve: async () => new Map(),
        scan: async () => Object.keys(addresses),
        request: (url, options) => {
          const { hostname, pathname } = new URL(url);
          return request(`http://${addresses[hostname]}${pathname}`, options);
        },
      });
    }

    it('lists a board with two addresses once', async () => {
      const board = await createLocalBoard({ key: 'mine' });
      const other = await createLocalBoard({ key: 'other' });
      serve({ [NEAR]: board.host, [FAR]: board.host, [OTHER]: other.host });
      const list = async (session) => (await ask(session, 'discover')).map(({ host, inUse }) => [host, inUse]);
      assert.deepEqual(await list(await homey.pair('flagship')), [[NEAR, false], [OTHER, false], [FAR, false]]);

      const device = await homey.addDevice('flagship', {
        name: 'Hall',
        data: { id: 'hall' },
        store: { tiles: [{ row: 0, col: 0, host: NEAR, key: 'mine', mac: null }] },
      });
      assert.deepEqual(await list(await homey.pair('flagship')), [[NEAR, true], [OTHER, false]]);
      assert.deepEqual(await list(await homey.repair(device)), [[NEAR, false], [OTHER, false]]);

      // After it moved, its new address is what the user looks for
      serve({ [FAR]: board.host, [OTHER]: other.host });
      assert.deepEqual(await list(await homey.pair('flagship')), [[OTHER, false], [FAR, true]]);
      assert.deepEqual(await list(await homey.repair(device)), [[OTHER, false], [FAR, false]]);
      await homey.removeDevice(device);
    });
  });

  describe('a view that closes too early', () => {
    it('goes on where it was', async () => {
      const board = await createLocalBoard();
      cloud.addBoard('token');
      let session = await homey.pair('flagship');
      assert.equal((await ask(session, 'context')).isResumed, false);
      await ask(session, 'connect_local', { host: board.host, credential: 'enablement-token' });

      session = await homey.pair('flagship');
      let context = await ask(session, 'context');
      assert.deepEqual([context.isResumed, context.hasCloud, context.newKeys], [true, false, ['local-key']]);
      assert.deepEqual(context.tiles, [{ row: 0, col: 0, host: board.host }]);
      await ask(session, 'connect_cloud', { token: 'token' });

      session = await homey.pair('flagship');
      context = await ask(session, 'context');
      assert.deepEqual([context.hasCloud, context.tiles.length], [true, 1]);
      assert.equal((await ask(await homey.pair('note'), 'context')).isResumed, false);
      const device = await session.createDevice(await ask(session, 'finish', {}));
      await until(() => device.engine.shown);
      assert.equal(device.connections.tiles[0].key, 'local-key');
      assert.equal(device.connections.cloudToken, 'token');

      // A next board starts from scratch
      context = await ask(await homey.pair('flagship'), 'context');
      assert.deepEqual([context.isResumed, context.hasCloud, context.tiles, context.newKeys], [false, false, [], []]);
    });

    it('goes on with a half connected Note Array, or starts over', async () => {
      const board = await createLocalBoard({ rows: 3, cols: 15 });
      let session = await homey.pair('note-array');
      await ask(session, 'set_layout', { tilesX: 3, tilesY: 1 });
      await ask(session, 'connect_local', {
        host: board.host, credential: board.key, row: 0, col: 1,
      });
      session = await homey.pair('note-array');
      let context = await ask(session, 'context');
      assert.deepEqual([context.isResumed, context.tilesX, context.tiles.length], [true, 3, 1]);
      context = await ask(session, 'restart');
      assert.deepEqual([context.isResumed, context.tilesX, context.tiles], [false, 1, []]);
      assert.equal((await ask(await homey.pair('note-array'), 'context')).isResumed, false);
    });

    it('forgets what is too old, or in use by now', async () => {
      const board = await createLocalBoard();
      await ask(await homey.pair('flagship'), 'connect_local', { host: board.host, credential: board.key });
      const { draft } = homey.driverById.flagship;
      await pairLocal('flagship', board);
      homey.driverById.flagship.draft = draft;
      assert.equal((await ask(await homey.pair('flagship'), 'context')).isResumed, false);

      const other = await createLocalBoard({ key: 'other' });
      await ask(await homey.pair('flagship'), 'connect_local', { host: other.host, credential: other.key });
      homey.driverById.flagship.draft.savedAt -= 61 * 60 * 1000;
      assert.equal((await ask(await homey.pair('flagship'), 'context')).isResumed, false);
    });
  });

  describe('a Note Array', () => {
    async function pairArray(tilesX, tilesY) {
      const boards = [];
      const session = await homey.pair('note-array');
      await ask(session, 'set_layout', { tilesX, tilesY });
      for (let row = 0; row < tilesY; row++) {
        for (let col = 0; col < tilesX; col++) {
          const board = await createLocalBoard({ rows: 3, cols: 15, key: `key-${row}-${col}` });
          boards.push(board);
          const { isComplete } = await ask(session, 'connect_local', {
            host: board.host, credential: board.key, row, col,
          });
          assert.equal(isComplete, boards.length === tilesX * tilesY);
        }
      }
      const device = await session.createDevice(await ask(session, 'finish', { name: 'Wall' }));
      await until(() => device.engine.shown);
      return { device, boards };
    }

    it('spreads a message over its Notes', async () => {
      const { device, boards } = await pairArray(2, 2);
      await homey.runAction('fill', { device, color: 'blue' });
      assert.ok(boards.every((board) => board.grid.flat().every((code) => code === CHIP.blue)));
      await homey.runAction('show_text_layout', {
        device, text: 'a long message over two', justify: 'left', align: 'top', transition: 'default', speed: 'default',
      });
      assert.equal(boards[0].grid[0].at(-1), 0);
      assert.deepEqual(boards[1].grid[0].slice(0, 3), [15, 22, 5]);
      assert.match(device.getSetting('address'), /^1\.1: 127.*\n1\.2: 127.*\n2\.1: 127.*\n2\.2: /);
    });

    it('warns when a Note is missing, and catches up later', async () => {
      const { device, boards } = await pairArray(2, 1);
      await boards[1].stop();
      await homey.runAction('fill', { device, color: 'green' });
      await until(() => device.warningText !== null);
      assert.match(device.warningText, /1\.2/);
      assert.equal(device.getAvailable(), true);
      await boards[1].start();
      await device.engine.sync();
      await until(() => device.warningText === null);
      assert.ok(boards[1].grid.flat().every((code) => code === CHIP.green));
    });

    it('works through the cloud', async () => {
      const board = cloud.addBoard('array', { rows: 3, cols: 60 });
      const session = await homey.pair('note-array');
      const result = await ask(session, 'connect_cloud', { token: 'array' });
      assert.deepEqual([result.isLayoutKnown, result.tilesX, result.tilesY], [true, 4, 1]);
      const device = await session.createDevice(await ask(session, 'finish', {}));
      await homey.runAction('show_text', { device, text: 'wide' });
      assert.equal(board.grid.length, 3);
      assert.equal(board.grid[1].length, 60);
    });

    it('catches up after a restart', async () => {
      const { device, boards } = await pairArray(2, 1);
      await boards[1].stop();
      await homey.runAction('fill', { device, color: 'green' });
      const { fields } = device;
      await homey.stop();
      await boards[1].start();
      homey = await new FakeHomey().start();
      const again = await homey.addDevice('note-array', fields);
      await again.engine.sync();
      assert.ok(boards[1].grid.flat().every((code) => code === CHIP.green));
      assert.deepEqual(again.engine.missed, []);
    });

    it('can get another arrangement when it is repaired', async () => {
      const { device } = await pairArray(2, 1);
      await homey.runAction('fill', { device, color: 'green' });
      const session = await homey.repair(device);
      await ask(session, 'set_layout', { tilesX: 2, tilesY: 2 });
      for (const col of [0, 1]) {
        const board = await createLocalBoard({ rows: 3, cols: 15, key: `lower-${col}` });
        await ask(session, 'connect_local', {
          host: board.host, credential: board.key, row: 1, col,
        });
      }
      await ask(session, 'finish', {});
      assert.deepEqual([device.geometry.rows, device.geometry.cols], [6, 30]);
      await until(() => device.engine.shown?.length === 6);
      const lower = servers.at(-1);
      await homey.runAction('fill', { device, color: 'red' });
      assert.ok(lower.grid.flat().every((code) => code === CHIP.red));
      await until(() => homey.realtime.at(-1).data.grid?.[5][29] === CHIP.red);
      const png = await device.image.read();
      assert.ok(png.length > 0);
    });

    it('needs an arrangement when the cloud doesn\'t know it', async () => {
      cloud.addBoard('array', { rows: 6, cols: 30, grid: null });
      const session = await homey.pair('note-array');
      assert.equal((await ask(session, 'connect_cloud', { token: 'array' })).isLayoutKnown, false);
      assert.equal((await session.emit('finish', {})).code, 'wrong_size');
      await ask(session, 'set_layout', { tilesX: 2, tilesY: 2 });
      await ask(session, 'finish', {});
    });

    it('refuses the same Note twice and impossible sizes', async () => {
      const board = await createLocalBoard({ rows: 3, cols: 15 });
      const session = await homey.pair('note-array');
      assert.equal((await session.emit('set_layout', { tilesX: 1, tilesY: 1 })).code, 'wrong_size');
      assert.equal((await session.emit('set_layout', { tilesX: 100, tilesY: 1 })).code, 'wrong_size');
      await ask(session, 'set_layout', { tilesX: 2, tilesY: 1 });
      await ask(session, 'connect_local', { host: board.host, credential: board.key, row: 0, col: 0 });
      const again = await session.emit('connect_local', { host: board.host, credential: board.key, row: 0, col: 1 });
      assert.equal(again.code, 'already_paired');
      assert.equal((await session.emit('finish', {})).code, 'not_configured');
    });
  });

  describe('two connections', () => {
    it('uses the cloud when the local board fails, and says so', async () => {
      const board = await createLocalBoard();
      const online = cloud.addBoard('token');
      const session = await homey.pair('flagship');
      await ask(session, 'connect_local', { host: board.host, credential: board.key });
      await ask(session, 'connect_cloud', { token: 'token' });
      const device = await session.createDevice(await ask(session, 'finish', { connection: 'local' }));
      await homey.runAction('show_text', { device, text: 'local' });
      assert.equal(online.grid.flat().filter(Boolean).length, 0);
      await board.stop();
      await homey.runAction('show_text', { device, text: 'backup' });
      assert.equal(online.grid.flat().filter(Boolean).length, 6);
      await until(() => /cloud/.test(device.warningText ?? ''));
      assert.equal(device.getAvailable(), true);
    });

    it('can be added and removed when repairing', async () => {
      const board = await createLocalBoard();
      cloud.addBoard('token');
      const device = await pairLocal('flagship', board);
      let session = await homey.repair(device);
      await ask(session, 'connect_cloud', { token: 'token' });
      await ask(session, 'finish', { connection: 'cloud' });
      assert.equal(device.getSetting('connection'), 'cloud');
      assert.equal(device.transport.kind, 'cloud');
      session = await homey.repair(device);
      const context = await ask(session, 'forget', { connection: 'local' });
      assert.deepEqual([context.tiles, context.hasCloud], [[], true]);
      await ask(session, 'finish', {});
      assert.equal(device.getSetting('address'), '');
      assert.deepEqual(device.connections.tiles, []);
    });
  });

  describe('views', () => {
    it('get boards and designs, and can change them', async () => {
      const board = await createLocalBoard();
      const device = await pairLocal('flagship', board, { name: 'Hallway' });
      const [snapshot] = await homey.callApi(null, 'GET', '/boards');
      assert.deepEqual([snapshot.name, snapshot.rows, snapshot.cols, snapshot.isAvailable], ['Hallway', 6, 22, true]);

      await homey.callApi('board', 'POST', `/boards/${device.getId()}/text`, { text: 'one | two', duration: 0 });
      await until(() => text(device) === 'ONE TWO');
      const design = await homey.callApi(null, 'POST', '/designs', { name: 'Red', grid: createGrid(3, 15, CHIP.red) });
      assert.ok(homey.realtime.some(({ event }) => event === 'designs'));
      await homey.callApi('board', 'POST', `/boards/${device.getId()}/design`, { design: design.id, duration: 60 });
      assert.equal((await homey.callApi('board', 'GET', `/boards/${device.getId()}`)).isTemporary, true);
      assert.deepEqual([board.grid[1][2], board.grid[1][3], board.grid[1][17], board.grid[1][18]], [0, CHIP.red, CHIP.red, 0]);
      await homey.callApi('board', 'POST', `/boards/${device.getId()}/end-temporary`, {});
      await until(() => text(device) === 'ONE TWO');
      await homey.callApi('board', 'POST', `/boards/${device.getId()}/clear`, {});
      await homey.callApi(null, 'POST', `/boards/${device.getId()}/grid`, { grid: createGrid(6, 22, 1) });
      assert.equal(board.grid[5][21], 1);
      await homey.callApi(null, 'DELETE', `/designs/${design.id}`);
      assert.deepEqual(await homey.callApi('board', 'GET', '/designs'), []);
      await assert.rejects(homey.callApi('board', 'GET', '/boards/nope'), /isn't in Homey/);
      await assert.rejects(homey.callApi(null, 'POST', '/designs', { name: '', grid: createGrid(3, 15) }), /name/);
    });

    it('forget a board that is removed', async () => {
      const board = await createLocalBoard();
      const device = await pairLocal('flagship', board);
      await homey.removeDevice(device);
      assert.deepEqual(await homey.callApi(null, 'GET', '/boards'), []);
      assert.equal(homey.timers.size, 0);
      assert.equal(device.image.isUnregistered, true);
    });
  });
});
