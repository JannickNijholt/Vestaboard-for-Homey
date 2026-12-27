'use strict';

/**
 * Random days for a Note Array on the local network, of which the Notes come
 * and go one by one. In the end all of them have to show their part of the last
 * message.
 *
 * Try more days with `RANDOM_DAYS=5000 node --test test/note-array.random.test.js`.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { BoardEngine } = require('../lib/board-engine');
const { VestaboardError, ErrorCode } = require('../lib/errors');
const { createGrid } = require('../lib/grid');
const { createGeometry } = require('../lib/models');
const { LocalTransport } = require('../lib/transports/local');
const { FakeClock } = require('./helpers/fake-clock');
const { createPicker } = require('./helpers/random');

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const GEOMETRY = createGeometry('note-array', 3, 1);
const part = (code) => createGrid(GEOMETRY.tileRows, GEOMETRY.tileCols, code);

class RandomDay {

  constructor(seed) {
    this.pick = createPicker(seed);
    this.clock = new FakeClock();
    this.story = [`Day ${seed}`];
    this.notes = [0, 1, 2].map((index) => ({
      index, grid: part(1), isOff: false, loses: null,
    }));
    this.nextCode = 2;
    this.pending = 0;
    this.state = null;
    this.lasting = [{ code: 1, isAccepted: true }];
  }

  tell(...words) {
    this.story.push(`${(this.clock.now() - Date.UTC(2026, 0, 15, 12)) / 1000}s ${words.join(' ')}`);
  }

  /** The network. */
  async request(url, { method = 'GET', json = null } = {}) {
    const note = this.notes[Number(/note-(\d)/.exec(url)?.[1])];
    const ms = this.pick(0, 0, 300, 2000);
    if (ms) {
      await new Promise((resolve) => {
        this.clock.setTimer(resolve, ms);
      });
    }
    if (note.isOff) throw new VestaboardError(ErrorCode.TIMEOUT, 'Off');
    const answer = (body) => ({ status: 200, text: JSON.stringify(body), headers: { server: 'Vestaboard/1' } });
    if (method === 'GET') return answer({ message: note.grid });

    const { loses } = note;
    note.loses = null;
    if (loses !== 'message') note.grid = json;
    this.tell('  Note', note.index, 'gets', json[0][0], loses ? `but the ${loses} gets lost` : '');
    if (loses) throw new VestaboardError(ErrorCode.TIMEOUT, 'No answer', { sent: true });
    return answer({});
  }

  createEngine() {
    this.engine = new BoardEngine({
      size: GEOMETRY,
      transport: new LocalTransport({
        geometry: GEOMETRY,
        tiles: this.notes.map(({ index }) => ({
          row: 0, col: index, host: `note-${index}`, key: 'key',
        })),
        request: /** @type {any} */ ((url, options) => this.request(url, options)),
      }),
      state: this.state,
      now: this.clock.now,
      setTimer: this.clock.setTimer,
      clearTimer: this.clock.clearTimer,
    });
    this.engine.on('state', (state) => {
      this.state = JSON.parse(JSON.stringify(state));
    });
    this.engine.start();
  }

  async poll() {
    this.engine.sync().catch(() => {});
    await FakeClock.settle(12);
  }

  async pass(ms) {
    const step = 15 * SECOND;
    for (let time = 0; time < ms; time += step) {
      await this.clock.advance(Math.min(step, ms - time));
      await this.poll();
    }
  }

  send(options) {
    const code = this.nextCode++;
    const message = { code, isAccepted: false };
    if (options.duration === undefined) this.lasting.push(message);
    this.tell('send', code, JSON.stringify(options));
    this.pending += 1;
    this.engine.show(createGrid(GEOMETRY.rows, GEOMETRY.cols, code), options).then((outcome) => {
      message.isAccepted = true;
      this.tell('  ', code, outcome);
    }, (error) => {
      this.tell('  ', code, error.code);
    }).finally(() => {
      this.pending -= 1;
    });
  }

  /** Everything works again, and the board gets time to catch up. */
  async recover() {
    this.notes.forEach((note) => Object.assign(note, { isOff: false, loses: null }));
    await this.pass(6 * MINUTE);
  }

  async changeElsewhere() {
    await this.recover();
    if (this.engine.dirty || this.engine.base?.isNew || this.pending > 0) return;
    const code = this.nextCode++;
    this.notes.forEach((note) => {
      note.grid = part(code);
    });
    this.tell('from elsewhere', code);
    this.lasting.push({ code, isAccepted: true });
    await this.poll();
    await this.clock.advance(10 * SECOND);
  }

  async restart() {
    await this.pass(MINUTE);
    let isIdle = false;
    this.engine.queue.then(() => {
      isIdle = true;
    });
    for (let i = 0; i < 40 && !isIdle; i++) await this.clock.advance(SECOND);
    if (!isIdle || this.engine.unconfirmed || this.engine.delivery) return;
    this.tell('restart');
    this.engine.destroy();
    this.createEngine();
  }

  async next() {
    const { pick } = this;
    const note = pick(...this.notes);
    const events = {
      lasting: () => this.send({}),
      temporary: () => this.send({ duration: pick(10 * SECOND, MINUTE, HOUR) }),
      end: () => {
        this.tell('end');
        this.engine.endTemporary();
      },
      elsewhere: () => this.changeElsewhere(),
      off: () => {
        note.isOff = true;
        this.tell('off', note.index);
      },
      on: () => {
        note.isOff = false;
        this.tell('on', note.index);
      },
      reset: () => {
        // Loses what it showed, while it already missed a message
        const isMissed = this.engine.missed.some(({ col }) => col === note.index);
        if (!note.isOff || !isMissed || this.engine.delivery) return;
        note.grid = part(0);
        this.tell('reset', note.index);
      },
      lose: () => {
        note.loses = pick('answer', 'message');
      },
      restart: () => this.restart(),
      time: () => this.pass(pick(SECOND, 6 * SECOND, 20 * SECOND, MINUTE, 10 * MINUTE)),
    };
    await events[pick(
      'lasting', 'lasting', 'temporary', 'temporary', 'off', 'off', 'on', 'on', 'on', 'lose', 'end',
      'time', 'time', 'time', 'restart', 'elsewhere', 'reset',
    )]();
    await FakeClock.settle(12);
  }

  async run() {
    this.createEngine();
    await this.poll();
    await this.clock.advance(20 * SECOND);
    for (let i = 0; i < 16; i++) await this.next();
    this.tell('all is well again');
    await this.recover();
    for (let i = 0; i < 9; i++) {
      await this.clock.advance(10 * MINUTE);
      await this.poll();
    }
    await this.clock.advance(20 * SECOND);
    this.check();
  }

  check() {
    const { engine } = this;
    const story = this.story.join('\n  ');
    const codes = this.notes.map(({ grid }) => grid[0][0]);
    assert.equal(new Set(codes).size, 1, `Shows ${codes}. ${story}`);
    assert.deepEqual(
      [engine.dirty, engine.temporary, engine.missed, this.pending, this.clock.timers.size],
      [false, null, [], 0, 0],
      `Didn't finish. ${story}`,
    );
    const last = this.lasting.findLastIndex(({ isAccepted }) => isAccepted);
    // Later messages failed, but may have arrived after all
    const expected = this.lasting.slice(last).map(({ code }) => code);
    if (last === 0) expected.push(0);
    assert.ok(expected.includes(codes[0]), `Shows ${codes[0]} instead of ${expected.join(' or ')}. ${story}`);
  }

}

test('every Note ends with its part of the last message', async () => {
  const days = Number(process.env.RANDOM_DAYS) || 200;
  const first = Number(process.env.RANDOM_START) || 1;
  for (let seed = first; seed < first + days; seed++) await new RandomDay(seed).run();
});
