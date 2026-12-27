'use strict';

const { test, describe, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { BoardEngine } = require('../lib/board-engine');
const { VestaboardError, ErrorCode } = require('../lib/errors');
const { createGrid } = require('../lib/grid');
const { quietUntil, parseTime } = require('../lib/quiet-hours');
const { FakeClock } = require('./helpers/fake-clock');

const SIZE = { rows: 3, cols: 15 };
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const fill = (code) => createGrid(3, 15, code);
const BLANK = fill(0);

/** A board that does what it's told, or fails when asked to. */
class FakeTransport {

  constructor(clock, via = 'local') {
    this.clock = clock;
    this.via = via;
    this.grid = fill(1);
    this.id = 'first';
    this.error = null;
    this.failOnce = false;
    this.writes = [];
    this.reads = 0;
    this.minInterval = via === 'cloud' ? 15 * SECOND : 0;
    this.lastWrite = -Infinity;
    /** @type {Promise<void>|null} */
    this.gate = null;
    /** @type {Promise<void>|null} */
    this.readGate = null;
    /** @type {{ row: number, col: number, before: any }[]} */
    this.missed = [];
  }

  async read(options) {
    this.reads += 1;
    this.readWith = options;
    if (this.readGate) await this.readGate;
    if (this.error) throw this.error;
    return {
      grid: this.grid, id: this.via === 'cloud' ? this.id : null, failures: [], via: this.via,
    };
  }

  async write(grid, options) {
    if (this.gate) await this.gate;
    const { error } = this;
    if (this.failOnce) this.error = null;
    if (error) throw error;
    const wait = this.lastWrite + this.minInterval - this.clock.now();
    if (wait > 0) throw new VestaboardError(ErrorCode.RATE_LIMITED, 'Too soon', { retryAfter: wait });
    this.lastWrite = this.clock.now();
    this.grid = grid;
    this.id = `sent-${this.writes.length + 1}`;
    const { transition, speed, forced } = options;
    this.writes.push({
      code: grid[0][0], transition, speed, forced,
    });
    return {
      id: this.via === 'cloud' ? this.id : null, failures: [], missed: this.missed, via: this.via,
    };
  }

  get codes() {
    return this.writes.map(({ code }) => code);
  }

}

describe('board engine', () => {
  /** @type {FakeClock} */
  let clock;
  /** @type {FakeTransport} */
  let board;
  /** @type {BoardEngine} */
  let engine;
  /** @type {any[]} */
  let events;
  let quiet = null;
  let state = null;
  const offline = new VestaboardError(ErrorCode.UNREACHABLE, 'offline');

  const create = (via, saved = null) => {
    if (via) board = new FakeTransport(clock, via);
    engine = new BoardEngine({
      size: SIZE,
      transport: board,
      state: saved,
      getQuietUntil: (now) => (quiet !== null && now < quiet ? quiet : null),
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    events = [];
    engine.on('change', (grid, { external }) => events.push(['change', grid[0][0], external]));
    engine.on('temporary', (active) => events.push(['temporary', active]));
    engine.on('failure', (error) => events.push(['failure', error.code]));
    engine.on('state', (saveable) => {
      state = JSON.parse(JSON.stringify(saveable));
    });
    engine.start();
    return engine;
  };

  beforeEach(() => {
    clock = new FakeClock();
    quiet = null;
    state = null;
    create('local');
  });

  test('shows a message', async () => {
    assert.equal(await engine.show(fill(2)), 'shown');
    assert.deepEqual(board.codes, [2]);
    assert.deepEqual(events, [['change', 2, false]]);
    assert.equal(clock.timers.size, 0);
  });

  test('passes on how to show it', async () => {
    await engine.show(fill(2), { transition: 'wave', speed: 'fast' });
    await engine.show(fill(3), { urgent: true });
    assert.deepEqual(board.writes, [
      {
        code: 2, transition: 'wave', speed: 'fast', forced: false,
      },
      {
        code: 3, transition: undefined, speed: undefined, forced: true,
      },
    ]);
  });

  test('returns to what was on the board after a temporary message', async () => {
    await engine.sync();
    assert.equal(await engine.show(fill(5), { duration: MINUTE }), 'shown');
    assert.equal(engine.isTemporary, true);
    await clock.advance(59 * SECOND);
    assert.deepEqual(board.codes, [5]);
    await clock.advance(SECOND);
    assert.deepEqual(board.codes, [5, 1]);
    assert.deepEqual(events, [
      ['change', 1, true], ['change', 5, false], ['temporary', true], ['temporary', false], ['change', 1, false],
    ]);
  });

  test('looks at the board first when it doesn\'t know what to return to', async () => {
    board.grid = fill(9);
    await engine.show(fill(5), { duration: MINUTE });
    await clock.advance(MINUTE);
    assert.deepEqual(board.codes, [5, 9]);
  });

  test('notices a message that was sent from elsewhere just before a temporary one', async () => {
    await engine.show(fill(2));
    await clock.advance(MINUTE);
    board.grid = fill(7);
    await engine.show(fill(5), { duration: MINUTE });
    await clock.advance(MINUTE);
    assert.deepEqual(board.codes, [2, 5, 7]);
  });

  test('clears the board when there is nothing to return to', async () => {
    create('cloud');
    board.grid = null;
    await engine.show(fill(5), { duration: MINUTE });
    await clock.advance(MINUTE);
    assert.deepEqual(board.grid, BLANK);
  });

  test('keeps a normal message for after the temporary one', async () => {
    await engine.show(fill(5), { duration: MINUTE });
    assert.equal(await engine.show(fill(2)), 'after_temporary');
    assert.equal(await engine.show(fill(3)), 'after_temporary');
    assert.deepEqual(board.codes, [5]);
    await clock.advance(MINUTE);
    assert.deepEqual(board.codes, [5, 3]);
  });

  test('replaces a temporary message by a newer one', async () => {
    await engine.show(fill(2));
    await engine.show(fill(5), { duration: MINUTE });
    await clock.advance(30 * SECOND);
    await engine.show(fill(6), { duration: MINUTE });
    await clock.advance(50 * SECOND);
    assert.deepEqual(board.codes, [2, 5, 6]);
    await clock.advance(10 * SECOND);
    assert.deepEqual(board.codes, [2, 5, 6, 2]);
    assert.deepEqual(events.filter(([name]) => name === 'temporary'), [['temporary', true], ['temporary', false]]);
  });

  test('lets an urgent message take the place of a temporary one', async () => {
    await engine.show(fill(5), { duration: MINUTE });
    assert.equal(await engine.show(fill(2), { urgent: true }), 'shown');
    assert.equal(engine.isTemporary, false);
    await clock.advance(HOUR);
    assert.deepEqual(board.codes, [5, 2]);
  });

  test('ends a temporary message early', async () => {
    await engine.show(fill(2));
    assert.equal(await engine.endTemporary(), false);
    await engine.show(fill(5), { duration: HOUR });
    assert.equal(await engine.endTemporary(), true);
    assert.deepEqual(board.codes, [2, 5, 2]);
    await clock.advance(2 * HOUR);
    assert.deepEqual(board.codes, [2, 5, 2]);
  });

  test('tells that a message failed, and forgets about it', async () => {
    await engine.show(fill(2));
    board.error = offline;
    await assert.rejects(engine.show(fill(3)), offline);
    await assert.rejects(engine.show(fill(4), { duration: MINUTE }), offline);
    assert.equal(engine.isTemporary, false);
    board.error = null;
    await clock.advance(HOUR);
    assert.deepEqual(board.codes, [2]);
  });

  test('keeps a temporary message going when its successor fails', async () => {
    await engine.show(fill(2));
    await engine.show(fill(5), { duration: MINUTE });
    board.error = offline;
    await assert.rejects(engine.show(fill(6), { duration: HOUR }), offline);
    assert.equal(engine.isTemporary, true);
    board.error = null;
    await clock.advance(MINUTE);
    assert.deepEqual(board.codes, [2, 5, 2]);
  });

  test('keeps trying to end a temporary message', async () => {
    await engine.show(fill(2));
    await engine.show(fill(5), { duration: MINUTE });
    board.error = offline;
    await clock.advance(MINUTE + 20 * SECOND);
    assert.equal(events.filter(([name]) => name === 'failure').length, 2);
    board.error = null;
    await clock.advance(5 * MINUTE);
    assert.deepEqual(board.codes, [2, 5, 2]);
    assert.equal(clock.timers.size, 0);
  });

  test('doesn\'t wait any longer once the board is back', async () => {
    await engine.show(fill(2));
    await engine.show(fill(5), { duration: MINUTE });
    board.error = offline;
    await clock.advance(10 * MINUTE);
    board.error = null;
    await engine.sync();
    await clock.advance(1);
    assert.deepEqual(board.codes, [2, 5, 2]);
  });

  test('sends only the last of a burst of messages', async () => {
    let open = () => {};
    board.gate = new Promise((resolve) => {
      open = () => resolve(undefined);
    });
    const outcomes = [2, 3, 4, 5].map((code) => engine.show(fill(code)));
    await FakeClock.settle();
    const last = engine.show(fill(6));
    open();
    assert.deepEqual(await Promise.all([...outcomes, last]), ['shown', 'shown', 'shown', 'shown', 'shown']);
    assert.deepEqual(board.codes, [5, 6]);
  });

  test('keeps the last message when an earlier one fails', async () => {
    await engine.show(fill(2));
    /** @type {() => void} */
    let open = () => {};
    board.gate = new Promise((resolve) => {
      open = () => resolve(undefined);
    });
    board.error = offline;
    board.failOnce = true;
    const first = engine.show(fill(3));
    await FakeClock.settle();
    const second = engine.show(fill(4));
    open();
    await assert.rejects(first, offline);
    assert.equal(await second, 'shown');
    assert.deepEqual(board.codes, [2, 4]);
  });

  test('returns to the state before a burst when all of it fails', async () => {
    await engine.show(fill(2));
    board.error = offline;
    const results = await Promise.allSettled([engine.show(fill(3)), engine.show(fill(4), { duration: MINUTE })]);
    assert.deepEqual(results.map(({ status }) => status), ['rejected', 'rejected']);
    assert.equal(engine.base?.grid[0][0], 2);
    assert.equal(engine.isTemporary, false);
    assert.equal(engine.dirty, false);
  });

  describe('in the cloud', () => {
    beforeEach(() => create('cloud'));

    test('spreads messages, and skips the ones in between', async () => {
      assert.equal(await engine.show(fill(2)), 'shown');
      assert.equal(await engine.show(fill(3)), 'queued');
      assert.equal(await engine.show(fill(4)), 'queued');
      assert.deepEqual(board.codes, [2]);
      await clock.advance(15 * SECOND);
      assert.deepEqual(board.codes, [2, 4]);
    });

    test('counts the time of a temporary message from when it appears', async () => {
      await engine.show(fill(2));
      assert.equal(await engine.show(fill(5), { duration: MINUTE }), 'queued');
      await clock.advance(15 * SECOND);
      assert.deepEqual(board.codes, [2, 5]);
      await clock.advance(59 * SECOND);
      assert.deepEqual(board.codes, [2, 5]);
      await clock.advance(SECOND);
      assert.deepEqual(board.codes, [2, 5, 2]);
    });

    test('doesn\'t send the same message twice in a row', async () => {
      await engine.show(fill(2));
      assert.equal(await engine.show(fill(2)), 'shown');
      assert.deepEqual(board.codes, [2]);
      await clock.advance(MINUTE);
      await engine.show(fill(2));
      assert.deepEqual(board.codes, [2, 2]);
    });

    test('ignores an outdated answer right after a message', async () => {
      await engine.sync();
      const { grid } = board;
      await engine.show(fill(5), { duration: MINUTE });
      const sent = board.grid;
      const sentId = board.id;
      Object.assign(board, { grid, id: 'first' });
      await clock.advance(5 * SECOND);
      await engine.sync();
      assert.equal(engine.isTemporary, true);
      Object.assign(board, { grid: sent, id: sentId });
      await clock.advance(20 * SECOND);
      await engine.sync();
      assert.equal(engine.isTemporary, true);
    });

    test('recognises its own message by its id', async () => {
      await engine.show(fill(5));
      board.grid = fill(6); // Vestaboard changed a detail
      await clock.advance(MINUTE);
      await engine.sync();
      assert.deepEqual(events, [['change', 5, false]]);
    });

    test('doesn\'t mistake an old cloud message for a new one after local messages', async () => {
      const cloud = board;
      cloud.grid = fill(8);
      create('local');
      await engine.show(fill(2));
      await clock.advance(MINUTE);
      engine.setTransport(cloud);
      await engine.sync();
      assert.equal(engine.shown?.[0][0], 2);
      Object.assign(cloud, { grid: fill(9), id: 'new' });
      await engine.sync();
      assert.equal(engine.shown?.[0][0], 9);
    });
  });

  describe('changes from elsewhere', () => {
    test('are taken over', async () => {
      await engine.show(fill(2));
      board.grid = fill(7);
      await clock.advance(MINUTE);
      await engine.sync();
      assert.deepEqual(events.at(-1), ['change', 7, true]);
      await engine.show(fill(5), { duration: MINUTE });
      await clock.advance(MINUTE);
      assert.deepEqual(board.codes, [2, 5, 7]);
    });

    test('end a temporary message', async () => {
      await engine.show(fill(5), { duration: HOUR });
      board.grid = fill(7);
      await clock.advance(MINUTE);
      await engine.sync();
      assert.equal(engine.isTemporary, false);
      await clock.advance(HOUR);
      assert.deepEqual(board.codes, [5]);
      assert.deepEqual(board.grid, fill(7));
    });

    test('don\'t matter when a message is still on its way', async () => {
      await engine.show(fill(2));
      quiet = clock.now() + HOUR;
      await engine.show(fill(3));
      board.grid = fill(7);
      await clock.advance(MINUTE);
      await engine.sync();
      await clock.advance(HOUR);
      assert.deepEqual(board.codes, [2, 3]);
    });

    test('are only reported once', async () => {
      await engine.sync();
      await engine.sync();
      assert.deepEqual(events, [['change', 1, true]]);
    });
  });

  describe('during quiet hours', () => {
    beforeEach(async () => {
      await engine.show(fill(2));
      quiet = clock.now() + 8 * HOUR;
    });

    test('keeps the last message for later', async () => {
      assert.equal(await engine.show(fill(3)), 'held');
      assert.equal(await engine.show(fill(4)), 'held');
      await clock.advance(7 * HOUR);
      assert.deepEqual(board.codes, [2]);
      await clock.advance(HOUR);
      assert.deepEqual(board.codes, [2, 4]);
    });

    test('skips temporary messages', async () => {
      assert.equal(await engine.show(fill(5), { duration: MINUTE }), 'skipped');
      await clock.advance(9 * HOUR);
      assert.deepEqual(board.codes, [2]);
    });

    test('skips a temporary message that is overtaken by the quiet hours', async () => {
      const online = create('cloud');
      quiet = null;
      await online.show(fill(2));
      assert.equal(await online.show(fill(5), { duration: MINUTE }), 'queued');
      assert.equal(await online.show(fill(3)), 'after_temporary');
      quiet = clock.now() + HOUR;
      await clock.advance(20 * SECOND);
      assert.equal(online.isTemporary, false);
      assert.deepEqual(board.codes, [2]);
      await clock.advance(HOUR);
      assert.deepEqual(board.codes, [2, 3]);
      assert.equal(clock.timers.size, 0);
    });

    test('leaves the board alone when nothing else waits', async () => {
      const online = create('cloud');
      quiet = null;
      await online.show(fill(2));
      await online.show(fill(5), { duration: MINUTE });
      quiet = clock.now() + HOUR;
      await clock.advance(2 * HOUR);
      assert.deepEqual(board.codes, [2]);
      assert.deepEqual(events.filter(([name]) => name === 'temporary'), [['temporary', true], ['temporary', false]]);
    });

    test('shows urgent messages, and cleans up after them', async () => {
      assert.equal(await engine.show(fill(5), { duration: MINUTE, urgent: true }), 'shown');
      await clock.advance(MINUTE);
      assert.deepEqual(board.codes, [2, 5, 2]);
      assert.deepEqual(board.writes.map(({ forced }) => forced), [false, true, true]);
    });

    test('ends temporary messages that were there before', async () => {
      quiet = null;
      await engine.show(fill(5), { duration: MINUTE });
      quiet = clock.now() + HOUR;
      await clock.advance(MINUTE);
      assert.deepEqual(board.codes, [2, 5, 2]);
    });

    test('delivers when the quiet hours are turned off', async () => {
      await engine.show(fill(3));
      quiet = null;
      engine.reconsider();
      await clock.advance(1);
      assert.deepEqual(board.codes, [2, 3]);
    });
  });

  describe('after a restart', () => {
    test('still ends a temporary message', async () => {
      await engine.show(fill(2));
      await engine.show(fill(5), { duration: MINUTE });
      engine.destroy();
      await clock.advance(30 * SECOND);
      create(null, state);
      assert.equal(engine.isTemporary, true);
      await clock.advance(30 * SECOND);
      assert.deepEqual(board.codes, [2, 5, 2]);
    });

    test('ends one that is overdue right away', async () => {
      await engine.show(fill(2));
      await engine.show(fill(5), { duration: MINUTE });
      engine.destroy();
      await clock.advance(HOUR);
      create(null, state);
      await clock.advance(1);
      assert.deepEqual(board.codes, [2, 5, 2]);
    });

    test('still delivers what was waiting for the quiet hours', async () => {
      quiet = clock.now() + HOUR;
      await engine.show(fill(3));
      engine.destroy();
      create(null, state);
      await clock.advance(HOUR);
      assert.deepEqual(board.codes, [3]);
    });

    test('ignores what doesn\'t fit this board', async () => {
      for (const saved of [{ shown: [[1]] }, { base: { grid: 'x' } }, 'nonsense', { temporary: {} }, {}, { missed: [{ row: 0, col: 0, before: null }] }]) {
        create(null, /** @type {any} */ (saved));
        assert.equal(engine.shown, null);
        assert.equal(engine.isTemporary, false);
        assert.deepEqual(engine.missed, []);
      }
    });
  });

  describe('while something else is going on', () => {
    /** Keep the board busy until the result is called. */
    const hold = (gate) => {
      let open = () => {};
      board[gate] = new Promise((resolve) => {
        open = () => {
          board[gate] = null;
          resolve(undefined);
        };
      });
      return () => open();
    };

    const failAfterNextMessage = () => {
      const { write } = board;
      board.write = async (...args) => {
        const result = await write.apply(board, args);
        Object.assign(board, { write, error: offline });
        return result;
      };
    };

    test('returns to a message that was read just before a temporary one', async () => {
      await engine.show(fill(2));
      await clock.advance(MINUTE);
      board.grid = fill(7);
      const open = hold('readGate');
      const reading = engine.sync();
      await FakeClock.settle();
      const showing = engine.show(fill(5), { duration: MINUTE });
      open();
      await Promise.all([reading, showing]);
      await clock.advance(MINUTE);
      assert.deepEqual(board.codes, [2, 5, 7]);
    });

    test('ends a temporary message although its successor failed', async () => {
      await engine.show(fill(2));
      const open = hold('gate');
      failAfterNextMessage();
      const first = engine.show(fill(5), { duration: MINUTE });
      await FakeClock.settle();
      const second = engine.show(fill(6), { duration: HOUR });
      open();
      await first;
      await assert.rejects(second, offline);
      assert.deepEqual(engine.temporary?.grid, fill(5));
      board.error = null;
      await clock.advance(MINUTE);
      assert.deepEqual(board.codes, [2, 5, 2]);
    });

    test('returns to a delivered message when the next one fails', async () => {
      await engine.show(fill(2));
      const open = hold('gate');
      failAfterNextMessage();
      const first = engine.show(fill(3));
      await FakeClock.settle();
      const second = engine.show(fill(4));
      open();
      await first;
      await assert.rejects(second, offline);
      assert.deepEqual(engine.base?.grid, fill(3));
      assert.equal(engine.dirty, false);
    });

    test('doesn\'t lose a message that waited for a temporary one that failed', async () => {
      await engine.show(fill(2));
      const open = hold('gate');
      board.error = offline;
      const temporary = engine.show(fill(5), { duration: MINUTE });
      await FakeClock.settle();
      assert.equal(await engine.show(fill(3)), 'after_temporary');
      open();
      await assert.rejects(temporary, offline);
      board.error = null;
      await clock.advance(MINUTE);
      assert.deepEqual(board.codes, [2, 3]);
    });
  });

  describe('when it isn\'t clear whether a message arrived', () => {
    const lost = new VestaboardError(ErrorCode.TIMEOUT, 'no answer', { sent: true });

    /** The board gets the message, but its answer doesn't. */
    const loseAnswer = ({ isAway = false } = {}) => {
      const { write } = board;
      board.write = async (...args) => {
        await write.apply(board, args);
        board.write = write;
        if (isAway) board.error = offline;
        throw lost;
      };
    };

    beforeEach(async () => {
      await engine.show(fill(2));
      await clock.advance(MINUTE);
      events.length = 0;
    });

    test('looks on the board', async () => {
      loseAnswer();
      assert.equal(await engine.show(fill(3)), 'shown');
      assert.deepEqual(engine.base?.grid, fill(3));
      assert.deepEqual(events, [['failure', 'timeout'], ['change', 3, false]]);
    });

    test('still ends a temporary message', async () => {
      loseAnswer();
      assert.equal(await engine.show(fill(5), { duration: MINUTE }), 'shown');
      assert.equal(engine.isTemporary, true);
      await clock.advance(MINUTE);
      assert.deepEqual(board.codes, [2, 5, 2]);
      assert.deepEqual(events.filter(([name]) => name === 'temporary'), [['temporary', true], ['temporary', false]]);
    });

    test('recognises it later on', async () => {
      loseAnswer({ isAway: true });
      await assert.rejects(engine.show(fill(5), { duration: HOUR }), lost);
      assert.equal(engine.isTemporary, false);
      board.error = null;
      await clock.advance(MINUTE);
      await engine.sync();
      assert.equal(engine.isTemporary, true);
      await clock.advance(HOUR);
      assert.deepEqual(board.codes, [2, 5, 2]);
    });

    test('returns to it after the next temporary message', async () => {
      loseAnswer({ isAway: true });
      await assert.rejects(engine.show(fill(3)), lost);
      board.error = null;
      await clock.advance(SECOND);
      await engine.show(fill(5), { duration: MINUTE });
      await clock.advance(MINUTE);
      assert.deepEqual(board.codes, [2, 3, 5, 3]);
    });

    test('doesn\'t mind the flaps in between', async () => {
      const mixed = fill(2).map((row, y) => (y === 0 ? fill(5)[0] : row));
      const { write } = board;
      board.write = async (...args) => {
        await write.apply(board, args);
        board.write = write;
        board.grid = mixed;
        throw lost;
      };
      await assert.rejects(engine.show(fill(5), { duration: MINUTE }), lost);
      assert.deepEqual(engine.base?.grid, fill(2));
      await clock.advance(3 * SECOND);
      board.grid = fill(5);
      await engine.sync();
      assert.equal(engine.isTemporary, true);
      await clock.advance(MINUTE);
      assert.deepEqual(board.codes, [2, 5, 2]);
      assert.deepEqual(events.filter(([, , external]) => external), []);
    });

    test('gives the same message its new duration', async () => {
      await engine.show(fill(5), { duration: MINUTE });
      await clock.advance(30 * SECOND);
      loseAnswer();
      assert.equal(await engine.show(fill(5), { duration: HOUR }), 'shown');
      await clock.advance(59 * MINUTE);
      assert.equal(engine.isTemporary, true);
      await clock.advance(MINUTE);
      assert.deepEqual(board.codes, [2, 5, 5, 2]);
    });

    test('sends the message of before again when asked to', async () => {
      loseAnswer({ isAway: true });
      await assert.rejects(engine.show(fill(3)), lost);
      board.error = null;
      assert.equal(await engine.show(fill(2)), 'shown');
      assert.deepEqual(board.codes, [2, 3, 2]);
    });

    test('doesn\'t bring back a temporary message that was ended', async () => {
      quiet = null;
      create('cloud');
      await engine.show(fill(2));
      await engine.show(fill(5), { duration: HOUR });
      loseAnswer({ isAway: true });
      await clock.advance(15 * SECOND);
      assert.deepEqual(board.codes, [2, 5]);
      await engine.endTemporary();
      assert.equal(engine.isTemporary, false);
      board.error = null;
      await engine.sync();
      assert.equal(engine.isTemporary, false);
      await clock.advance(MINUTE);
      assert.deepEqual(board.codes, [2, 5, 2]);
      assert.equal(engine.dirty, false);
    });

    test('forgets about it when something else is on the board', async () => {
      loseAnswer({ isAway: true });
      await assert.rejects(engine.show(fill(5), { duration: MINUTE }), lost);
      board.error = null;
      board.grid = fill(2);
      await clock.advance(MINUTE);
      await engine.sync();
      // The same text much later comes from somebody else
      board.grid = fill(5);
      await clock.advance(HOUR);
      await engine.sync();
      assert.equal(engine.isTemporary, false);
      assert.deepEqual(engine.base?.grid, fill(5));
    });

    test('fails when the message isn\'t there', async () => {
      board.write = async () => {
        throw lost;
      };
      await assert.rejects(engine.show(fill(3)), lost);
      assert.deepEqual(engine.base?.grid, fill(2));
    });
  });

  test('keeps trying when neither the message nor its answer arrives', async () => {
    await engine.show(fill(2));
    await engine.show(fill(5), { duration: MINUTE });
    const { read, write } = board;
    board.write = async () => {
      throw new VestaboardError(ErrorCode.TIMEOUT, 'no answer', { sent: true });
    };
    // Looking at the board takes longer than turning its flaps
    board.read = async () => {
      clock.time += 6 * SECOND;
      return read.call(board, {});
    };
    await clock.advance(MINUTE + SECOND);
    assert.equal(engine.dirty, true);
    Object.assign(board, { read, write });
    await clock.advance(MINUTE);
    assert.deepEqual(board.codes, [2, 5, 2]);
  });

  test('clears a temporary message that was followed by one that never came', async () => {
    create('cloud');
    board.grid = null;
    await engine.show(fill(5), { duration: HOUR });
    assert.equal(await engine.show(fill(6), { duration: HOUR }), 'queued');
    await engine.endTemporary();
    await clock.advance(MINUTE);
    assert.deepEqual(board.codes, [5, 0]);
  });

  test('sends nothing when a temporary message ends before it was shown', async () => {
    create('cloud');
    await engine.show(fill(2));
    assert.equal(await engine.show(fill(6), { duration: HOUR }), 'queued');
    assert.equal(await engine.endTemporary(), true);
    await clock.advance(HOUR);
    assert.deepEqual(board.codes, [2]);
    assert.equal(clock.timers.size, 0);
  });

  test('only tells about temporary messages that were shown', async () => {
    await engine.show(fill(2));
    await clock.advance(MINUTE);
    board.grid = fill(7);
    board.write = async () => {
      throw offline;
    };
    await assert.rejects(engine.show(fill(5), { duration: MINUTE }), offline);
    assert.deepEqual(events.filter(([name]) => name === 'temporary'), []);
    assert.deepEqual(engine.base?.grid, fill(7));
  });

  test('carries on when the clock is set back', async () => {
    create('cloud');
    await engine.show(fill(2));
    await engine.show(fill(5), { duration: MINUTE });
    clock.time -= 2 * HOUR;
    clock.timers.forEach((timer) => {
      timer.at -= 2 * HOUR;
    });
    board.lastWrite = -Infinity;
    await clock.advance(20 * SECOND);
    assert.deepEqual(board.codes, [2, 5]);
    clock.time -= 2 * HOUR;
    clock.timers.forEach((timer) => {
      timer.at -= 2 * HOUR;
    });
    board.lastWrite = -Infinity;
    await clock.advance(3 * MINUTE);
    assert.deepEqual(board.codes, [2, 5, 2]);
  });

  test('doesn\'t keep waiting for the cloud after another failure', async () => {
    create('cloud');
    await engine.show(fill(2));
    assert.equal(await engine.show(fill(3)), 'queued');
    board.error = offline;
    await clock.advance(16 * SECOND);
    board.error = null;
    // The next attempt would be in 15 seconds, but the user asks for one now
    assert.equal(await engine.show(fill(4), { urgent: true }), 'shown');
    assert.deepEqual(board.codes, [2, 4]);
  });

  test('remembers which Notes missed a message', async () => {
    await engine.show(fill(2));
    board.missed = [{ row: 0, col: 1, before: [fill(2)] }];
    await engine.show(fill(3));
    assert.deepEqual(state.missed, board.missed);
    engine.destroy();
    create(null, state);
    await engine.sync();
    assert.deepEqual(board.readWith, { expected: fill(3), missed: board.missed, isSettling: false });
    // The next message is one for all of them
    board.missed = [];
    await engine.show(fill(4));
    assert.deepEqual(state.missed, []);
  });

  test('stops when it is destroyed', async () => {
    await engine.show(fill(5), { duration: MINUTE });
    engine.destroy();
    await clock.advance(HOUR);
    assert.deepEqual(board.codes, [5]);
    assert.equal(clock.timers.size, 0);
  });
});

describe('quiet hours', () => {
  const at = (iso) => Date.parse(iso);
  const night = { start: '22:00', end: '07:00', timezone: 'Europe/Amsterdam' };

  test('span midnight, in the time zone of the user', () => {
    assert.equal(quietUntil({ ...night, now: at('2026-01-15T20:59:00Z') }), null);
    assert.equal(quietUntil({ ...night, now: at('2026-01-15T21:00:00Z') }), at('2026-01-16T06:00:00Z'));
    assert.equal(quietUntil({ ...night, now: at('2026-01-16T05:30:30Z') }), at('2026-01-16T06:00:00Z'));
    assert.equal(quietUntil({ ...night, now: at('2026-01-16T06:00:00Z') }), null);
  });

  test('can be during the day', () => {
    const day = { start: '09:00', end: '17:30', timezone: 'UTC' };
    assert.equal(quietUntil({ ...day, now: at('2026-01-15T12:00:00Z') }), at('2026-01-15T17:30:00Z'));
    assert.equal(quietUntil({ ...day, now: at('2026-01-15T18:00:00Z') }), null);
  });

  test('need two different times', () => {
    assert.equal(quietUntil({ ...night, end: '22:00', now: at('2026-01-15T22:00:00Z') }), null);
    assert.equal(quietUntil({ ...night, end: 'later', now: at('2026-01-15T22:00:00Z') }), null);
    assert.equal(parseTime('7.05'), 425);
    assert.equal(parseTime('24:00'), null);
  });
});
