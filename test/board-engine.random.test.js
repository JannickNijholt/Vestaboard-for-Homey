'use strict';

/**
 * Puts the board engine through random days: slow boards, lost answers, quiet
 * hours, restarts, and people who use the board from elsewhere. In the end the
 * board has to show the last message that was meant to last.
 *
 * Try more days with `RANDOM_DAYS=50000 node --test test/board-engine.random.test.js`.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { BoardEngine } = require('../lib/board-engine');
const { VestaboardError, ErrorCode } = require('../lib/errors');
const { createGrid } = require('../lib/grid');
const { FakeClock } = require('./helpers/fake-clock');

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const SIZE = { rows: 1, cols: 2 };
const FIRST_MESSAGE = 1;

/** The same numbers for the same seed (mulberry32). */
function createRandom(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6D2B79F5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 2 ** 32;
  };
}

class RandomDay {

  constructor(seed) {
    const random = createRandom(seed);
    this.pick = (...options) => options[Math.floor(random() * options.length)];
    this.clock = new FakeClock();
    this.via = this.pick('local', 'cloud');
    this.story = [`Day ${seed}, ${this.via}`];
    this.nextCode = 10;
    this.pending = 0;
    this.quietUntil = null;
    this.isOffline = false;
    this.losesAnswer = false;
    this.lastWrite = -Infinity;
    this.state = null;
    this.show(FIRST_MESSAGE);
    /** What was on the board at some moment. */
    this.seen = new Set();
    /** Lasting messages, in the order in which they were chosen. */
    this.lasting = [{ code: FIRST_MESSAGE, isAccepted: true }];
  }

  tell(...words) {
    this.story.push(`${(this.clock.now() - Date.UTC(2026, 0, 15, 12)) / 1000}s ${words.join(' ')}`);
  }

  /** Put something on the board without the engine. */
  show(code) {
    this.grid = createGrid(SIZE.rows, SIZE.cols, code);
    this.id = `id-${this.nextCode}-${this.clock.now()}`;
  }

  // What the engine talks to

  get kind() {
    return this.via;
  }

  async delay() {
    const ms = this.pick(0, 0, 200, 1500, 6000);
    if (ms) {
      await new Promise((resolve) => {
        this.clock.setTimer(resolve, ms);
      });
    }
    if (this.isOffline) throw new VestaboardError(ErrorCode.UNREACHABLE, 'Offline');
  }

  answer(fields) {
    return {
      id: this.via === 'cloud' ? this.id : null, failures: [], missed: [], via: this.via, ...fields,
    };
  }

  async read() {
    await this.delay();
    return this.answer({ grid: this.grid });
  }

  async write(grid) {
    await this.delay();
    const wait = this.via === 'cloud' ? this.lastWrite + 15 * SECOND - this.clock.now() : 0;
    if (wait > 0) throw new VestaboardError(ErrorCode.RATE_LIMITED, 'Too soon', { retryAfter: wait });
    this.lastWrite = this.clock.now();
    const [[code]] = grid;
    this.show(code);
    this.seen.add(code);
    this.tell('  board:', code, this.losesAnswer ? 'but the answer gets lost' : '');
    const { losesAnswer } = this;
    this.losesAnswer = false;
    if (losesAnswer) throw new VestaboardError(ErrorCode.TIMEOUT, 'No answer', { sent: true });
    return this.answer({});
  }

  createEngine() {
    this.engine = new BoardEngine({
      size: SIZE,
      transport: this,
      state: this.state,
      getQuietUntil: (now) => (this.quietUntil !== null && now < this.quietUntil ? this.quietUntil : null),
      now: this.clock.now,
      setTimer: this.clock.setTimer,
      clearTimer: this.clock.clearTimer,
    });
    this.engine.on('state', (state) => {
      this.state = JSON.parse(JSON.stringify(state));
    });
    this.engine.start();
  }

  // What happens during the day

  async pass(ms) {
    const step = 15 * SECOND;
    for (let time = 0; time < ms; time += step) {
      await this.clock.advance(Math.min(step, ms - time));
      await this.poll();
    }
  }

  async poll() {
    this.engine.sync().catch(() => {});
    await FakeClock.settle(10);
  }

  async waitForAnswers() {
    for (let i = 0; i < 40 && this.pending > 0; i++) await this.clock.advance(SECOND);
  }

  send(options) {
    const code = this.nextCode++;
    const message = { code, isAccepted: false };
    if (options.duration === undefined) this.lasting.push(message);
    this.tell('send', code, JSON.stringify(options));
    this.pending += 1;
    this.engine.show(createGrid(SIZE.rows, SIZE.cols, code), options).then((outcome) => {
      message.isAccepted = true;
      this.tell('  ', code, outcome);
    }, (error) => {
      this.tell('  ', code, error.code);
    }).finally(() => {
      this.pending -= 1;
    });
  }

  /** Somebody uses the app of Vestaboard. */
  async changeElsewhere() {
    if (this.isOffline) return;
    // Right after a message of our own there is no telling who sent what
    const isBusy = () => this.pending > 0 || this.engine.isSettling || this.engine.delivery || this.engine.dirty;
    for (let i = 0; i < 20 && (i === 0 || isBusy()); i++) await this.pass(30 * SECOND);
    const isWaiting = this.engine.base?.isNew === true;
    const code = this.nextCode++;
    this.show(code);
    this.seen.add(code);
    this.lasting.push({ code, isAccepted: !isWaiting });
    this.tell('from elsewhere', code);
    await this.poll();
    await this.clock.advance(7 * SECOND);
  }

  async restart() {
    await this.waitForAnswers();
    // Knowing what became of a message takes one more look at the board
    if (this.engine.unconfirmed || this.engine.delivery) return;
    this.tell('restart');
    this.engine.destroy();
    await this.clock.advance(20 * SECOND);
    this.createEngine();
  }

  async next() {
    const {
      pick, clock, engine,
    } = this;
    const events = {
      lasting: () => this.send({}),
      urgent: () => this.send({ urgent: true }),
      temporary: () => this.send({ duration: pick(10 * SECOND, MINUTE, HOUR), urgent: pick(true, false, false) }),
      end: () => {
        this.tell('end');
        engine.endTemporary();
      },
      elsewhere: () => this.changeElsewhere(),
      offline: () => {
        this.isOffline = true;
        this.tell('offline');
      },
      online: () => {
        this.isOffline = false;
        this.tell('online');
      },
      lose: () => {
        this.losesAnswer = true;
      },
      quiet: () => {
        const isQuiet = this.quietUntil !== null && clock.now() < this.quietUntil;
        this.quietUntil = isQuiet ? null : clock.now() + pick(MINUTE, HOUR);
        this.tell(isQuiet ? 'quiet hours off' : 'quiet hours');
        engine.reconsider();
      },
      restart: () => this.restart(),
      time: () => this.pass(pick(SECOND, SECOND, 6 * SECOND, 20 * SECOND, MINUTE, 10 * MINUTE)),
      poll: () => this.poll(),
    };
    await events[pick(
      'lasting', 'lasting', 'urgent', 'temporary', 'temporary', 'temporary', 'end', 'elsewhere', 'offline',
      'online', 'online', 'lose', 'quiet', 'restart', 'time', 'time', 'time', 'time', 'poll',
    )]();
    await FakeClock.settle(10);
  }

  async run() {
    this.createEngine();
    await this.poll();
    await this.clock.advance(20 * SECOND);
    for (let i = 0; i < 18; i++) await this.next();

    this.tell('all is well again');
    Object.assign(this, { isOffline: false, losesAnswer: false, quietUntil: null });
    this.engine.reconsider();
    await this.pass(5 * MINUTE);
    for (let i = 0; i < 15; i++) {
      await this.clock.advance(10 * MINUTE);
      await this.poll();
    }
    await this.clock.advance(20 * SECOND);
    this.check();
  }

  check() {
    const { engine } = this;
    const story = this.story.join('\n  ');
    const [[code]] = this.grid;
    assert.deepEqual(
      [engine.shown?.[0][0], engine.dirty, engine.temporary, engine.checkpoint, this.pending, this.clock.timers.size],
      [code, false, null, null, 0, 0],
      `Didn't finish. ${story}`,
    );
    const last = this.lasting.findLastIndex(({ isAccepted }) => isAccepted);
    // A message that seemed to fail may be on the board after all
    const allowed = this.lasting.slice(last + 1).filter((message) => !message.isAccepted && this.seen.has(message.code));
    const expected = [this.lasting[last], ...allowed].map((message) => message.code);
    // When it was never seen, an empty board has to do
    if (last === 0) expected.push(0);
    assert.ok(expected.includes(code), `Shows ${code} instead of ${expected.join(' or ')}. ${story}`);
  }

}

test('always ends with the last message, whatever happens', async () => {
  const days = Number(process.env.RANDOM_DAYS) || 500;
  const first = Number(process.env.RANDOM_START) || 1;
  for (let seed = first; seed < first + days; seed++) await new RandomDay(seed).run();
});
