'use strict';

const { after, afterEach, before, beforeEach, describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { CHIP } = require('../../lib/characters');
const { createGrid } = require('../../lib/grid');
const { FakeHomey } = require('../helpers/fake-homey');
const { MockCloud, MockLocalBoard } = require('../helpers/mock-boards');
const { ViewHost } = require('../helpers/view-host');

describe('views', () => {
  /** @type {FakeHomey} */
  let homey;
  /** @type {ViewHost} */
  let host;
  /** @type {MockCloud} */
  let cloud;
  /** @type {any[]} */
  let servers;
  /** @type {any[]} */
  let found;

  before(async () => {
    cloud = await new MockCloud().start();
    process.env.VESTABOARD_CLOUD_URL = cloud.url;
    host = await new ViewHost(null).start();
  });
  after(async () => {
    await host.stop();
    await cloud.stop();
    delete process.env.VESTABOARD_CLOUD_URL;
  });

  beforeEach(async () => {
    servers = [];
    found = [];
    cloud.boards.clear();
    homey = await new FakeHomey().start();
    homey.app.discovery = { discover: async () => found, relocate: async () => null, findKey: async () => null };
    host.homey = homey;
  });
  afterEach(async () => {
    await homey.stop();
    await Promise.all(servers.map((server) => server.stop()));
    assert.deepEqual(host.pageErrors.splice(0), []);
    assert.deepEqual(homey.errors, []);
  });

  async function createBoard(options) {
    const board = await new MockLocalBoard(options).start();
    servers.push(board);
    return board;
  }

  /** Add a board without going through the view. */
  async function addFlagship(board) {
    const device = await homey.addDevice('flagship', {
      name: 'Hallway',
      data: { id: 'flagship' },
      store: { tiles: [{ row: 0, col: 0, host: board.host, key: board.key, mac: null }] },
    });
    await device.engine.sync();
    return device;
  }

  const submit = (page) => page.click('[type=submit]');
  const read = (page) => page.locator('#board').getAttribute('aria-label');

  describe('pairing', () => {
    it('adds a Flagship that was found on the network', async () => {
      const board = await createBoard();
      board.grid[0][0] = CHIP.red;
      found = [{ host: board.host, name: null, enabled: true, mac: null }];
      const { page, state } = await host.openPairing('flagship', await homey.pair('flagship'));
      await page.getByText('Local network').click();
      await page.waitForFunction((value) => /** @type {any} */ (document.querySelector('#vb-host')).value === value, board.host);

      await page.fill('#vb-key', 'nonsense');
      await submit(page);
      await page.getByText('Check whether you copied all of it').waitFor();

      await page.fill('#vb-key', 'enablement-token');
      await submit(page);
      await page.getByText('Keep this key').waitFor();
      assert.equal(await page.locator('.vb-key').textContent(), 'local-key');
      assert.equal(await page.locator('.vb-flap.is-chip').count(), 1);

      await page.fill('#vb-name', 'Kitchen');
      await page.getByText('White', { exact: true }).click();
      await page.locator('input[value=heart]').check();
      await submit(page);
      await waitFor(() => state.isDone);
      assert.equal(state.device.getName(), 'Kitchen');
      assert.equal(state.device.getSetting('board_color'), 'white');
      assert.equal(state.device.getSetting('special_flap'), 'heart');
      assert.equal(state.device.getSetting('connection'), 'local');
      await page.close();
    });

    it('goes on where it was when the screen closed', async () => {
      const board = await createBoard();
      const first = await host.openPairing('flagship', await homey.pair('flagship'));
      await first.page.getByText('Local network').click();
      await first.page.getByText('So first copy what you need').waitFor();
      // Following a link would end the pairing
      assert.equal(await first.page.locator('#vb-pair a').count(), 0);
      await first.page.fill('#vb-host', board.host);
      await first.page.fill('#vb-key', 'enablement-token');
      await submit(first.page);
      await first.page.getByText('Keep this key').waitFor();
      await first.page.close();

      const { page, state } = await host.openPairing('flagship', await homey.pair('flagship'));
      await page.getByText('You continue where you left off').waitFor();
      assert.equal(await page.locator('.vb-key').textContent(), 'local-key');
      await submit(page);
      await waitFor(() => state.isDone);
      assert.equal(state.device.connections.tiles[0].key, 'local-key');
      await page.close();
    });

    it('goes on with the next Note, or starts over', async () => {
      const board = await createBoard({ rows: 3, cols: 15 });
      const session = await homey.pair('note-array');
      await session.emit('set_layout', { tilesX: 2, tilesY: 1 });
      await session.emit('connect_local', {
        host: board.host, credential: board.key, row: 0, col: 0,
      });
      const { page } = await host.openPairing('note-array', await homey.pair('note-array'));
      await page.getByText('Row 1, column 2').first().waitFor();
      await page.getByText('Start over').click();
      await page.getByText('Vestaboard cloud').waitFor();
      // With a look of its own instead of the one Homey gives to buttons
      assert.equal(await page.locator('.vb-card').first().evaluate((element) => getComputedStyle(element).borderRadius), '10px');
      assert.equal(homey.driverById['note-array'].draft, null);
      await page.close();
    });

    it('adds a Note Array one Note at a time, with the cloud as backup', async () => {
      const boards = [];
      for (const key of ['left', 'right']) boards.push(await createBoard({ rows: 3, cols: 15, key }));
      cloud.addBoard('array-token', { rows: 3, cols: 30 });
      const { page, state } = await host.openPairing('note-array', await homey.pair('note-array'));
      await page.getByText('Local network').click();
      await page.getByText('2 × 1').click();
      await submit(page);
      await page.getByText('Row 1, column 1').waitFor();
      // The other way around: the second one first
      await page.getByRole('button', { name: 'Row 1, column 2' }).click();
      await page.fill('#vb-host', boards[1].host);
      await page.fill('#vb-key', 'right');
      await submit(page);
      await page.locator('p').getByText('Row 1, column 1').waitFor();
      await page.fill('#vb-host', boards[0].host);
      await page.fill('#vb-key', 'left');
      await submit(page);
      await page.getByText('2 Notes connected').waitFor();
      await page.getByRole('button', { name: 'Set up' }).click();
      await page.fill('#vb-token', 'array-token');
      await submit(page);
      await page.getByText('Preferred connection').waitFor();
      await page.locator('input[name=connection][value=cloud]').check();
      await submit(page);
      await waitFor(() => state.isDone);
      assert.deepEqual(state.device.connections.tiles.map(({ key, col }) => [key, col]).sort(), [['left', 0], ['right', 1]]);
      assert.equal(state.device.connections.cloudToken, 'array-token');
      assert.equal(state.device.getSetting('connection'), 'cloud');
      await page.close();
    });

    it('asks for the arrangement when the cloud does not know it', async () => {
      cloud.addBoard('empty', { rows: 6, cols: 30, grid: null });
      const { page, state } = await host.openPairing('note-array', await homey.pair('note-array'));
      await page.locator('.vb-card').getByText('Vestaboard cloud').click();
      await page.fill('#vb-token', 'empty');
      await submit(page);
      await page.getByText('Another arrangement').click();
      await page.fill('#vb-across', '2');
      await page.fill('#vb-down', '2');
      await page.getByText('Room for 30 × 6 characters').waitFor();
      // Without an arrangement there is nothing to finish
      await page.getByRole('button', { name: 'Back' }).click();
      await page.locator('#vb-token').waitFor();
      await page.getByRole('button', { name: 'Back' }).click();
      await page.locator('.vb-card').getByText('Vestaboard cloud').click();
      await page.fill('#vb-token', 'empty');
      await submit(page);
      await page.getByText('Another arrangement').click();
      await page.fill('#vb-across', '20');
      await page.fill('#vb-down', '2');
      await submit(page);
      await page.getByText('A Note Array has 2 to 24 Notes').waitFor();
      await page.fill('#vb-across', '2');
      await submit(page);
      await page.getByText('Almost there').waitFor();
      assert.equal(await page.locator('.vb-preview').count(), 0);
      await submit(page);
      await waitFor(() => state.isDone);
      assert.deepEqual([state.device.geometry.rows, state.device.geometry.cols], [6, 30]);
      await page.close();
    });

    it('asks for the arrangement again when the screen closed before that', async () => {
      cloud.addBoard('empty', { rows: 6, cols: 30, grid: null });
      const session = await homey.pair('note-array');
      await session.emit('connect_cloud', { token: 'empty' });
      const { page } = await host.openPairing('note-array', await homey.pair('note-array'));
      await page.getByText('You continue where you left off').waitFor();
      await page.getByText('Another arrangement').click();
      await page.fill('#vb-across', '2');
      await page.fill('#vb-down', '2');
      await submit(page);
      await page.getByText('Almost there').waitFor();
      await page.close();
    });

    it('searches once at a time', async () => {
      let searches = 0;
      let finish;
      homey.app.discovery.discover = () => {
        searches += 1;
        return new Promise((resolve) => {
          finish = resolve;
        });
      };
      const { page } = await host.openPairing('note-array', await homey.pair('note-array'));
      await page.getByText('Local network').click();
      await submit(page);
      await waitFor(() => searches === 1);
      for (const index of [1, 0, 1]) await page.locator('.vb-tile').nth(index).click();
      finish([{ host: '192.0.2.7', name: null, enabled: true, mac: null }]);
      await page.getByText('192.0.2.7').waitFor();
      assert.equal(searches, 1);
      await page.close();
    });

    it('repairs a board', async () => {
      const board = await createBoard();
      cloud.addBoard('token');
      const device = await addFlagship(board);
      const { page, state } = await host.openPairing('flagship', await homey.repair(device));
      await page.getByRole('button', { name: 'Change the connections' }).click();
      await page.getByText('Change how Homey reaches this board').waitFor();
      assert.equal(await page.locator('#vb-name').count(), 0);
      await page.getByRole('button', { name: 'Set up' }).click();
      await page.fill('#vb-token', 'token');
      await submit(page);
      await page.getByRole('button', { name: 'Remove' }).first().click();
      await page.getByText('Not set up').waitFor();
      await submit(page);
      await waitFor(() => state.isDone);
      assert.deepEqual(device.connections.tiles, []);
      assert.equal(device.transport.kind, 'cloud');
      await page.close();
    });

    it('writes on the board from the device', async () => {
      const board = await createBoard();
      board.grid[0][0] = CHIP.red;
      const device = await addFlagship(board);
      const { page, state } = await host.openPairing('flagship', await homey.repair(device));
      await page.getByText('in exactly the right place on Hallway').waitFor();
      const canvas = page.locator('.vb-canvas .vb-board');
      assert.equal(await canvas.locator('.is-chip').count(), 1, 'starts with what is on the board');
      await tap(page, canvas, 3, 10);
      await page.keyboard.type('hi');
      await page.keyboard.press('Enter');
      await page.keyboard.type('you');
      await page.selectOption('#vb-duration', { label: '5 min' });
      await submit(page);
      await page.getByText('The message is on the board').waitFor();
      assert.deepEqual(board.grid[3].slice(9, 13), [0, 8, 9, 0]);
      assert.deepEqual(board.grid[4].slice(9, 14), [0, 25, 15, 21, 0]);
      assert.equal(board.grid[0][0], CHIP.red);
      assert.equal(device.engine.isTemporary, true);
      assert.equal(state.isDone, false, 'stays open for a next message');

      board.intercept = () => ({ status: 500, body: 'Oops' });
      await page.getByRole('button', { name: 'Clear' }).click();
      assert.equal(await page.getByText('The message is on the board').count(), 0);
      await submit(page);
      await page.getByRole('alert').waitFor();
      board.intercept = null;
      await page.getByRole('button', { name: 'Undo' }).click();
      assert.equal(await canvas.locator('.is-chip').count(), 1);

      await page.getByRole('button', { name: 'Change the connections' }).click();
      await page.getByRole('button', { name: 'Write a message' }).click();
      await canvas.waitFor();
      await page.close();
    });

    it('explains what is wrong with a message, not with the connection', async () => {
      const board = await createBoard();
      const device = await addFlagship(board);
      const { page } = await host.openPairing('flagship', await homey.repair(device));
      board.key = 'another';
      await page.locator('.vb-canvas .vb-board').waitFor();
      await submit(page);
      await page.getByText(homey.locale.errors.invalid_key).waitFor();
      await page.close();
    });

    it('scrolls a large Note Array on a phone', async () => {
      const boards = await Promise.all([0, 1, 2, 3].map(() => createBoard({ rows: 3, cols: 15 })));
      const device = await homey.addDevice('note-array', {
        name: 'Wide',
        data: { id: 'wide' },
        store: {
          tilesX: 4,
          tilesY: 1,
          tiles: boards.map(({ host: address, key }, col) => ({
            row: 0, col, host: address, key, mac: null,
          })),
        },
      });
      await device.engine.sync();
      const { page } = await host.openPairing('note-array', await homey.repair(device), { width: 375 });
      const canvas = page.locator('.vb-canvas .vb-board');
      await canvas.waitFor();
      const measure = () => canvas.evaluate((element) => {
        const cursor = element.querySelector('.is-cursor')?.getBoundingClientRect();
        const { left, right } = element.parentElement.getBoundingClientRect();
        return {
          flap: element.querySelector('.vb-flap').offsetWidth,
          touch: getComputedStyle(element).touchAction,
          isCursorVisible: Boolean(cursor && cursor.left >= left - 1 && cursor.right <= right + 1),
          pageWidth: document.documentElement.scrollWidth,
        };
      });
      const { flap, ...rest } = await measure();
      assert.ok(flap >= 12, `${flap} pixels is too small to tap`);
      assert.deepEqual(rest, { touch: 'manipulation', isCursorVisible: true, pageWidth: 375 });
      await tap(page, canvas, 1, 0);
      await page.keyboard.type('a'.repeat(40));
      assert.equal((await measure()).isCursorVisible, true, 'the board follows the text');
      await page.locator('[data-tool="63"]').click();
      assert.equal((await measure()).touch, 'none', 'a finger draws');
      await page.close();
    });

    it('lets go of the keyboard focus', async () => {
      const device = await addFlagship(await createBoard());
      const { page } = await host.openPairing('flagship', await homey.repair(device));
      await tap(page, page.locator('.vb-canvas .vb-board'), 0, 0);
      const isInCanvas = () => page.evaluate(() => Boolean(document.activeElement.closest('.vb-canvas')));
      assert.equal(await isInCanvas(), true);
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Shift+Tab');
      assert.equal(await isInCanvas(), false);
      await page.close();
    });

    it('starts with the connections when the board is out of reach', async () => {
      const board = await createBoard();
      const device = await addFlagship(board);
      await device.setUnavailable('Gone');
      const { page } = await host.openPairing('flagship', await homey.repair(device));
      await page.getByText('Change how Homey reaches this board').waitFor();
      await page.close();
    });
  });

  describe('writing on the board', () => {
    /** Open the widget and tap a flap. */
    async function write(board, row, col) {
      const device = await addFlagship(board);
      const { page, state } = await host.openWidget('board', { deviceIds: [device.getId()] });
      await waitFor(() => state.isReady);
      await tap(page, page.locator('#board'), row, col);
      return { device, page, state };
    }
    const flaps = (page) => page.locator('.vb-flap').evaluateAll((all) => all.map(({ textContent }) => textContent || ' '));
    const line = async (page, row) => (await flaps(page)).slice(row * 22, (row + 1) * 22).join('');
    /** What a phone does: it changes the text, without telling the keys. */
    const change = (page, edit) => page.locator('.vb-typing').evaluate((field, [from, to]) => {
      field.value = field.value.replace(from, to);
      field.dispatchEvent(new Event('input'));
    }, edit);

    it('puts letters exactly where the user taps', async () => {
      const board = await createBoard();
      board.grid[5][21] = CHIP.red;
      const { page } = await write(board, 2, 5);
      await page.keyboard.type('hey');
      assert.equal(await line(page, 2), '     HEY              ');
      await page.keyboard.press('Enter');
      await page.keyboard.type('you');
      assert.equal(await line(page, 3), '     YOU              ', 'goes on below the first letter');
      await tap(page, page.locator('#board'), 0, 21);
      await page.keyboard.type('ab');
      assert.equal(await line(page, 0), `${' '.repeat(21)}A`);
      assert.equal(await line(page, 1), `B${' '.repeat(21)}`);
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ArrowRight');
      await page.keyboard.type('c');
      assert.equal((await line(page, 2)).slice(0, 4), '  C ');

      await page.getByRole('button', { name: 'Green' }).click();
      await tap(page, page.locator('#board'), 5, 0);
      await page.getByRole('button', { name: 'Erase' }).click();
      await tap(page, page.locator('#board'), 0, 21);
      await page.selectOption('#duration', { value: '3600' });
      await page.click('#send-board');
      await page.getByText('Temporary message until').waitFor();
      assert.equal(board.grid[5][0], CHIP.green);
      assert.equal(board.grid[5][21], CHIP.red, 'keeps what was there');
      assert.equal(board.grid[0][21], 0);
      assert.deepEqual(board.grid[2].slice(4, 9), [0, 8, 5, 25, 0]);
      assert.equal(await page.locator('#send-board').isVisible(), false);
      await page.close();
    });

    it('erases with the keyboard, also what was there already', async () => {
      const board = await createBoard();
      [1, 2, 3].forEach((code, col) => {
        board.grid[0][col] = code;
      });
      const { page } = await write(board, 0, 3);
      await page.keyboard.type('d');
      for (let i = 0; i < 3; i++) await page.keyboard.press('Backspace');
      assert.equal((await line(page, 0)).slice(0, 4), 'A   ');
      await page.keyboard.type('x');
      assert.equal((await line(page, 0)).slice(0, 4), 'AX  ');
      await page.keyboard.press('Home');
      await page.click('#undo');
      await tap(page, page.locator('#board'), 0, 0);
      await page.keyboard.press('Delete');
      assert.equal((await line(page, 0))[0], ' ');
      await page.click('#cancel');
      await waitFor(async () => (await line(page, 0)).slice(0, 3) === 'ABC');
      assert.equal(board.grid[0][0], 1);
      await page.close();
    });

    it('follows a phone that changes words', async () => {
      const board = await createBoard();
      const { page } = await write(board, 1, 2);
      await change(page, [/$/, 'teh']);
      await change(page, ['teh', 'the ']);
      await change(page, [/$/, 'cat']);
      assert.equal(await line(page, 1), '  THE CAT             ');
      await change(page, [/ cat$/, '']);
      assert.equal(await line(page, 1), '  THE                 ');
      await change(page, [/.*/s, '']);
      assert.equal(await line(page, 1), ' '.repeat(22));
      await page.close();
    });

    it('puts emoji on the board', async () => {
      const board = await createBoard();
      const { page } = await write(board, 1, 3);
      await page.keyboard.type('hi ');
      await page.getByRole('button', { name: 'Emoji' }).last().click();
      await page.getByText('Tap a spot and choose an emoji').waitFor();
      assert.equal(await page.evaluate(() => document.activeElement.className === 'vb-typing'), false, 'puts the keyboard away');
      await page.getByRole('button', { name: '😀' }).click();
      assert.equal(await line(page, 1), '   HI :D              ');
      // The last lines and columns, where the drawing doesn't fit
      await tap(page, page.locator('#board'), 5, 21);
      await page.getByRole('button', { name: '🇳🇱' }).click();
      await tap(page, page.locator('#board'), 0, 9);
      await page.getByRole('button', { name: '🌙' }).click();
      await page.getByRole('button', { name: '❌' }).click();
      await page.click('#undo');
      await page.getByRole('button', { name: 'Type' }).click();
      assert.equal(await page.locator('.vb-emoji').isVisible(), false);
      await page.keyboard.type('zz');
      await page.click('#send-board');
      await waitFor(() => board.grid[5][21] === CHIP.blue);
      assert.deepEqual(board.grid.slice(3).map((row) => row.slice(16)), [CHIP.red, CHIP.white, CHIP.blue].map((code) => [0, code, code, code, code, code]));
      assert.deepEqual(board.grid[0].slice(9, 15), [0, CHIP.yellow, CHIP.yellow, 0, 26, 26]);
      assert.deepEqual(board.grid[1].slice(9, 13), [CHIP.yellow, CHIP.yellow, 0, 0]);
      await page.close();
    });

    it('has the heart of the board on a single flap', async () => {
      const board = await createBoard({ rows: 3, cols: 15 });
      const device = await homey.addDevice('note', {
        name: 'Note', data: { id: 'note' }, store: { tiles: [{ row: 0, col: 0, host: board.host, key: board.key, mac: null }] },
      });
      await device.engine.sync();
      const { page } = await host.openWidget('board', { deviceIds: [device.getId()] });
      await page.click('#edit');
      await page.locator('[data-tool=emoji]').click();
      const symbols = page.locator('.vb-symbols');
      await symbols.getByRole('button', { name: '❤' }).click();
      await symbols.getByRole('button', { name: '🟩' }).click();
      await symbols.getByRole('button', { name: '❤' }).click();
      await page.click('#send-board');
      await waitFor(() => board.grid[0][2] === 62);
      assert.deepEqual(board.grid[0].slice(0, 4), [62, CHIP.green, 62, 0]);

      await page.click('#text');
      await page.locator('#chip-heart').click();
      assert.equal(await page.inputValue('#text'), '❤️');
      assert.equal(await page.locator('.vb-flap.is-heart').count(), 1);
      await page.close();
    });

    it('has a degree sign where a board has no heart', async () => {
      const board = await createBoard();
      const { page } = await write(board, 0, 0);
      await page.locator('[data-tool=emoji]').click();
      await page.locator('.vb-symbols').getByRole('button', { name: '°' }).click();
      assert.equal((await line(page, 0))[0], '°');
      assert.equal(await page.locator('#chip-heart').isVisible(), false);
      await page.close();
    });

    it('draws an emoji from the keyboard of a phone', async () => {
      const board = await createBoard();
      const { page } = await write(board, 0, 0);
      await page.keyboard.type('hi ');
      await change(page, [/$/, '🎁']);
      assert.equal(await page.locator('.vb-flap.is-chip').count(), 15);
      await page.keyboard.type('x');
      assert.equal((await line(page, 0)).trimEnd(), 'HI       X');
      await change(page, [/$/, '🙂']);
      assert.equal((await line(page, 0)).trimEnd(), 'HI       X:)');
      await page.close();
    });

    it('keeps the text around an emoji', async () => {
      const board = await createBoard();
      const { page } = await write(board, 0, 0);
      await change(page, [/$/, 'Hoera 🎁']);
      assert.equal((await line(page, 0)).trimEnd(), 'HOERA');
      assert.equal(await page.locator('.vb-flap.is-chip').count(), 15);
      await page.click('#undo');
      await page.click('#undo');

      // Some phones offer an emoji in the place of a word
      await tap(page, page.locator('#board'), 0, 0);
      await page.keyboard.type('gift');
      await change(page, ['gift', '🎁']);
      assert.equal((await line(page, 0)).trimEnd(), '');
      assert.equal(await page.locator('.vb-flap.is-chip').count(), 15);
      await page.close();
    });

    it('goes from a text to the emoji', async () => {
      const board = await createBoard();
      const device = await addFlagship(board);
      const { page } = await host.openWidget('board', { deviceIds: [device.getId()] });
      await page.click('#text');
      await page.keyboard.type('hi');
      await page.locator('#chips').getByRole('button', { name: 'Emoji' }).click();
      await page.getByRole('button', { name: '👍' }).click();
      assert.equal((await flaps(page)).join('').trim(), 'HI +1');
      await page.close();
    });

    it('does not zoom in when the user taps quickly', async () => {
      const board = await createBoard();
      const { page } = await write(board, 0, 0);
      await page.locator('[data-tool=emoji]').click();
      assert.match(await page.locator('meta[name=viewport]').last().getAttribute('content'), /user-scalable=no/);
      const actions = await page.locator('html, button').evaluateAll((all) => all.map((element) => getComputedStyle(element).touchAction));
      assert.deepEqual([...new Set(actions)], ['manipulation']);
      assert.equal(await page.locator('#board').evaluate((element) => getComputedStyle(element).touchAction), 'none');
      await page.close();

      const settings = await host.openSettings();
      assert.equal(await settings.page.evaluate(() => getComputedStyle(document.documentElement).touchAction), 'manipulation');
      await settings.page.close();
    });

    it('has room for a finger on every color', async () => {
      const board = await createBoard();
      const device = await addFlagship(board);
      const { page, state } = await host.openWidget('board', { deviceIds: [device.getId()], width: 320 });
      await waitFor(() => state.isReady);
      await tap(page, page.locator('#board'), 0, 0);
      const widths = await page.locator('.vb-tools button').evaluateAll((all) => all.map(({ offsetWidth }) => offsetWidth));
      assert.ok(Math.min(...widths) >= 24, `${widths}`);
      await page.close();
    });

    it('stays on the board', async () => {
      const board = await createBoard();
      const { page } = await write(board, 5, 20);
      await page.keyboard.type('a');
      await page.keyboard.press('Enter');
      await page.keyboard.type('b');
      assert.equal(await line(page, 5), `${' '.repeat(20)}AB`);
      await page.close();
    });

    it('goes on with a text and with a design', async () => {
      const board = await createBoard();
      const device = await addFlagship(board);
      homey.app.designs.save({ name: 'Small', grid: createGrid(3, 15, CHIP.blue) });
      const { page } = await host.openWidget('board', { deviceIds: [device.getId()] });
      await page.click('#text');
      await page.keyboard.type('hi');
      await page.click('#edit');
      assert.equal((await flaps(page)).join('').trim(), 'HI');
      await page.selectOption('#design', { label: 'Small' });
      assert.equal(await page.locator('.vb-flap.is-chip').count(), 45);
      await device.showText('other');
      assert.equal(await page.locator('.vb-flap.is-chip').count(), 45, 'news waits');
      await page.click('#wipe');
      await page.keyboard.type('top');
      assert.equal((await line(page, 0)).trim(), 'TOP');
      await page.close();
    });

    it('tells when a message has to wait', async () => {
      const board = await createBoard();
      const { device, page } = await write(board, 0, 0);
      device.showGrid = async () => 'held';
      await page.keyboard.type('hi');
      await page.click('#send-board');
      await page.getByText('This follows after the quiet hours').waitFor();
      await page.close();
    });

    it('keeps a message that is not going to be shown', async () => {
      const board = await createBoard();
      const { device, page } = await write(board, 0, 0);
      device.showGrid = async () => 'skipped';
      await page.keyboard.type('hi');
      await page.click('#send-board');
      await page.getByText('Choose Lasting to show it afterwards').waitFor();
      assert.equal((await line(page, 0)).trimEnd(), 'HI');
      delete device.showGrid;
      await page.click('#send-board');
      await waitFor(() => board.grid[0][0] === 8);
      await page.close();
    });

    it('keeps the message when sending fails', async () => {
      const board = await createBoard();
      const { page } = await write(board, 0, 0);
      await page.keyboard.type('hi');
      board.intercept = () => ({ status: 500, body: 'Oops' });
      await page.click('#send-board');
      await page.locator('.status.is-error').waitFor();
      assert.equal((await line(page, 0)).slice(0, 2), 'HI');
      board.intercept = null;
      await page.click('#send-board');
      await waitFor(() => board.grid[0][0] === 8);
      await page.close();
    });
  });

  describe('widget', () => {
    it('shows the board, and follows it', async () => {
      const board = await createBoard();
      const device = await addFlagship(board);
      const { page, state } = await host.openWidget('board', { deviceIds: [device.getId()] });
      await waitFor(() => state.isReady);
      assert.ok(state.height > 200);
      await device.showText('hello');
      await waitFor(async () => await read(page) === 'HELLO');
      await page.close();
    });

    it('fits wide letters on their flaps', async () => {
      const board = await createBoard();
      board.grid[0].splice(0, 4, 23, 13, 9, CHIP.red);
      const device = await addFlagship(board);
      const { page, state } = await host.openWidget('board', { deviceIds: [device.getId()] });
      await waitFor(() => state.isReady);
      const letters = await page.locator('.vb-flap span').evaluateAll((all) => all.map((letter) => {
        const { width } = letter.getBoundingClientRect();
        return [letter.textContent, width <= letter.parentElement.offsetWidth + 1];
      }));
      assert.deepEqual(letters.slice(0, 2), [['W', true], ['M', true]]);
      await page.close();
    });

    it('turns its flaps until the message is there', async () => {
      const board = await createBoard();
      const device = await addFlagship(board);
      const { page } = await host.openWidget('board', { deviceIds: [device.getId()] });
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await device.showText('ab');
      await page.locator('.is-turning').first().waitFor();
      await waitFor(async () => (await page.locator('.vb-flap').allTextContents()).join('') === 'AB');
      await page.close();
    });

    it('puts a message on the board', async () => {
      const board = await createBoard();
      const device = await addFlagship(board);
      const { page } = await host.openWidget('board', { deviceIds: [device.getId()] });
      await page.click('#text');
      await page.keyboard.type('hi ');
      await page.getByRole('button', { name: 'Green' }).click();
      assert.equal(await page.locator('.vb-flap.is-chip').count(), 1, 'shows a preview');
      await page.selectOption('#duration', { label: '5 min' });
      await page.click('#send');
      await page.getByText('Temporary message until').waitFor();
      assert.equal(board.grid.flat().filter(Boolean).length, 3);
      assert.equal(await page.inputValue('#text'), '');
      await page.getByText('End now').click();
      await waitFor(() => board.grid.flat().every((code) => code === 0));
      await page.getByText('End now').waitFor({ state: 'hidden' });
      await page.close();
    });

    it('shows a design', async () => {
      const board = await createBoard();
      const device = await addFlagship(board);
      homey.app.designs.save({ name: 'Small', grid: createGrid(3, 15, CHIP.blue) });
      homey.app.designs.save({ name: 'Too large', grid: createGrid(6, 60, CHIP.blue) });
      const { page } = await host.openWidget('board', { deviceIds: [device.getId()] });
      await page.click('#text');
      await page.locator('#design').waitFor();
      assert.deepEqual(await page.locator('#design option').allTextContents(), ['Design', 'Small']);
      await page.selectOption('#design', { label: 'Small' });
      assert.equal(await page.locator('.vb-flap.is-chip').count(), 45);
      await page.click('#send');
      await waitFor(() => board.grid.flat().filter((code) => code === CHIP.blue).length === 45);
      await page.close();
    });

    it('explains what is wrong', async () => {
      const board = await createBoard();
      const device = await addFlagship(board);
      const { page } = await host.openWidget('board', { deviceIds: [device.getId()] });
      board.intercept = () => ({ status: 500, body: 'Oops' });
      await page.click('#text');
      await page.keyboard.type('hi');
      await page.click('#send');
      await page.locator('.status.is-error').waitFor();
      assert.equal(await page.inputValue('#text'), 'hi', 'keeps the text');
      await page.close();

      const empty = await host.openWidget('board', {});
      await empty.page.getByText('Choose a board').waitFor();
      await waitFor(() => empty.state.isReady);
      await empty.page.close();

      const quiet = await host.openWidget('board', { deviceIds: [device.getId()], settings: { controls: false } });
      await waitFor(() => quiet.state.isReady);
      assert.equal(await quiet.page.locator('#composer').isVisible(), false);
      await quiet.page.close();
    });
  });

  describe('settings', () => {
    it('draws and saves a design, and shows it', async () => {
      const board = await createBoard();
      await addFlagship(board);
      const { page, state } = await host.openSettings();
      await page.getByText('No designs yet').waitFor();
      await page.click('#new');
      const canvas = page.locator('#canvas');
      await canvas.click({ position: { x: 20, y: 20 } });
      await page.keyboard.type('hey');
      await page.keyboard.press('Backspace');
      await page.getByRole('button', { name: 'Red' }).click();
      const { x, y, width, height } = await canvas.boundingBox();
      await page.mouse.move(x + 20, y + height - 20);
      await page.mouse.down();
      await page.mouse.move(x + width - 20, y + height - 20);
      await page.mouse.up();
      await page.click('#save');
      await page.getByText('Enter a name for the design').waitFor();
      await page.fill('#name', 'Red line');
      await page.click('#save');
      await page.getByRole('heading', { name: 'Red line' }).waitFor();

      const [design] = homey.app.designs.list();
      assert.deepEqual(design.grid[0].slice(0, 4), [8, 5, 0, 0]);
      assert.deepEqual(design.grid[5], new Array(22).fill(CHIP.red));
      await page.getByRole('button', { name: 'Show on board' }).click();
      await waitFor(() => board.grid[5][21] === CHIP.red);
      assert.deepEqual(state.alerts, []);
      await page.close();
    });

    it('changes, copies and deletes designs', async () => {
      const board = await createBoard();
      board.grid[0][0] = 8;
      await addFlagship(board);
      homey.app.designs.save({ name: 'Blue', grid: createGrid(3, 15, CHIP.blue) });
      const { page, state } = await host.openSettings();
      await page.getByRole('button', { name: 'Edit' }).click();
      await page.selectOption('#size', '22x6');
      assert.equal(await page.locator('#canvas .is-chip').count(), 45);
      await page.click('#undo');
      assert.equal(await page.inputValue('#size'), '15x3');
      await page.fill('#placed', 'hi');
      await page.click('#place');
      await page.click('#save');
      await waitFor(() => homey.app.designs.list()[0].grid[1][6] === 8);
      assert.equal(homey.app.designs.list()[0].grid[1][8], CHIP.blue);

      await page.getByRole('button', { name: 'Duplicate' }).click();
      assert.equal(await page.inputValue('#name'), 'Blue 2');
      await page.fill('#name', 'blue');
      await page.click('#save');
      await page.getByText('There is already a design blue of this size').waitFor();
      await page.fill('#name', 'Blue 2');
      await page.click('#save');
      await page.getByRole('heading', { name: 'Blue 2' }).waitFor();
      assert.equal(homey.app.designs.list().length, 2);
      await page.getByRole('button', { name: 'Duplicate' }).last().click();
      assert.equal(await page.inputValue('#name'), 'Blue 3');
      await page.click('#close');
      await page.locator('#overview').waitFor();

      await page.getByRole('button', { name: 'Delete' }).first().click();
      await page.getByRole('heading', { name: 'Blue 2' }).waitFor();
      await waitFor(() => homey.app.designs.list().length === 1);
      assert.match(state.questions[0], /Delete the design Blue\?/);

      await page.getByRole('button', { name: 'Use as design' }).click();
      assert.equal(await page.locator('#canvas .vb-flap').first().textContent(), 'H');
      await page.click('#close');
      await page.locator('#overview').waitFor();
      await page.close();
    });
  });
});

/** Tap the middle of a flap. */
async function tap(page, board, row, col) {
  const flap = board.locator('.vb-flap').nth(row * 22 + col);
  const { x, y, width, height } = await flap.boundingBox();
  await page.touchscreen.tap(x + width / 2, y + height / 2);
}

/** @param {() => any} check */
async function waitFor(check) {
  const end = Date.now() + 5000;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((resolve) => {
      setTimeout(resolve, 10);
    });
  }
  assert.fail(`Took too long: ${check}`);
}
