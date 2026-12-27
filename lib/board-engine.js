'use strict';

const { EventEmitter } = require('node:events');
const { ErrorCode, VestaboardError } = require('./errors');
const { createGrid, gridsEqual, isGrid } = require('./grid');

/** Pauses between attempts to deliver something the user isn't waiting for. */
const RETRY_DELAYS = [15, 30, 60, 120, 300].map((seconds) => seconds * 1000);

/** Reading the board says little until a new message has fully arrived. */
const SETTLE_TIME = { local: 5000, cloud: 20000 };
const SETTLE_TIME_ANIMATED = 25000;

/** What is on the board counts as known for this long. */
const FRESH_TIME = 5000;

/** Node can't handle longer timers. */
const MAX_TIMER = 12 * 60 * 60 * 1000;

/**
 * What became of a message:
 * - `shown`: it is on the board.
 * - `queued`: it follows as soon as the cloud accepts another message.
 * - `held`: it follows when the quiet hours are over.
 * - `after_temporary`: it follows when the temporary message is over.
 * - `skipped`: a temporary message that isn't shown because of the quiet hours.
 *
 * @typedef {'shown'|'queued'|'held'|'after_temporary'|'skipped'} Outcome
 */

/**
 * @typedef {object} ShowOptions
 * @property {number} [duration] Milliseconds, for a temporary message.
 * @property {boolean} [urgent] Show it right away, even during quiet hours.
 * @property {string} [transition]
 * @property {string} [speed]
 */

/**
 * @typedef {object} Message
 * @property {number[][]} grid
 * @property {boolean} [urgent]
 * @property {string} [transition]
 * @property {string} [speed]
 * @property {boolean} [isNew] Whether a lasting message was never on the board yet.
 */

/** @typedef {Message & { duration: number, until: number|null }} TemporaryMessage */

/**
 * @typedef {object} EngineState Everything needed to carry on after a restart.
 * @property {number[][]|null} shown
 * @property {'local'|'cloud'|null} via
 * @property {Message|null} base
 * @property {TemporaryMessage|null} temporary
 * @property {boolean} dirty
 * @property {{ id: string|null, grid: number[][]|null }|null} cloud
 * @property {import('./transports/local').Missed[]} missed
 */

/**
 * Decides what a board shows.
 *
 * The board has a lasting message, and possibly a temporary one on top of it.
 * The engine delivers whichever applies, waits when the cloud or the quiet hours
 * ask for that, tries again when a board is away, and notices when somebody
 * changes the board from elsewhere.
 *
 * Events:
 * - `change` `(grid, { external, initial })`: the board shows something else, or
 *   it was read for the very first time.
 * - `temporary` `(active)`: a temporary message started or ended.
 * - `success` `(result)` and `failure` `(error)`: outcome of contacting the board.
 * - `state` `(state)`: something to remember for after a restart.
 */
class BoardEngine extends EventEmitter {

  /**
   * @param {object} options
   * @param {{ rows: number, cols: number }} options.size
   * @param {{ read(options?: any): Promise<any>, write(grid: number[][], options?: any): Promise<any> }} options.transport
   * @param {(now: number) => number|null} [options.getQuietUntil] End of the quiet hours, if it is quiet now.
   * @param {() => boolean} [options.getForced] Whether to always override the settings of Vestaboard itself.
   * @param {EngineState|null} [options.state] As emitted before a restart.
   * @param {() => number} [options.now]
   * @param {(callback: () => void, ms: number) => any} [options.setTimer]
   * @param {(timer: any) => void} [options.clearTimer]
   * @param {(...args: any[]) => void} [options.log]
   */
  constructor({
    size,
    transport,
    getQuietUntil = () => null,
    getForced = () => false,
    state = null,
    now = Date.now,
    setTimer = setTimeout,
    clearTimer = clearTimeout,
    log = () => {},
  }) {
    super();
    this.size = size;
    this.transport = transport;
    this.getQuietUntil = getQuietUntil;
    this.getForced = getForced;
    this.now = now;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.log = log;

    const known = this.checkState(state);
    /** What the board shows, as far as we know. */
    this.shown = known.shown;
    /** The connection that told us. */
    this.via = known.via;
    /** The lasting message. */
    this.base = known.base;
    /** The temporary message on top of it. */
    this.temporary = known.temporary;
    /** Whether the board still has to get the current message. */
    this.dirty = known.dirty;
    /** The last message the cloud knows of. Local messages pass it by. */
    this.cloud = known.cloud;
    /** Parts of a Note Array that still have to get the last message. */
    this.missed = known.missed;

    /**
     * State from before changes that weren't delivered yet, to return to when
     * that fails.
     *
     * @type {{ base: Message|null, temporary: TemporaryMessage|null, dirty: boolean }|null}
     */
    this.checkpoint = null;
    /**
     * A message of which we don't know whether it arrived.
     *
     * @type {{ message: Message, temporary: TemporaryMessage|null, sentAt: number }|null}
     */
    this.unconfirmed = null;
    /** Whether the last `temporary` event said that there is one. */
    this.announced = known.temporary !== null;
    /** Changes with every message, to notice a newer one. */
    this.revision = 0;
    /** Whether the lasting message returns after a temporary one. */
    this.restoring = false;
    /** Whether that temporary message was urgent. */
    this.restoringUrgent = false;
    this.attempts = 0;
    this.retryAt = 0;
    /** Whether `retryAt` was set by the cloud, and must be respected. */
    this.isRateLimited = false;
    this.settleUntil = -Infinity;
    this.syncedAt = -Infinity;
    this.destroyed = false;

    /** @type {Promise<any>} */
    this.queue = Promise.resolve();
    /** @type {Promise<Outcome>|null} */
    this.waiting = null;
    /** @type {any} */
    this.timer = null;
  }

  /**
   * @param {EngineState|null} state
   * @returns {EngineState}
   */
  checkState(state) {
    /** @param {any} grid */
    const isUsable = (grid) => isGrid(grid) && grid.length === this.size.rows && grid[0].length === this.size.cols;
    const isIntact = state !== null && typeof state === 'object'
      && (!state.shown || isUsable(state.shown))
      && (!state.base || isUsable(state.base.grid))
      && (!state.temporary || isUsable(state.temporary.grid));
    if (!isIntact) {
      return {
        shown: null, via: null, base: null, temporary: null, dirty: false, cloud: null, missed: [],
      };
    }
    return {
      shown: state.shown ?? null,
      via: state.via ?? null,
      base: state.base ?? null,
      temporary: state.temporary ?? null,
      dirty: state.dirty === true,
      cloud: state.cloud ?? null,
      missed: Array.isArray(state.missed) ? state.missed : [],
    };
  }

  /** @returns {EngineState} */
  getState() {
    return {
      shown: this.shown,
      via: this.via,
      base: this.base,
      temporary: this.temporary,
      dirty: this.dirty,
      cloud: this.cloud,
      missed: this.missed,
    };
  }

  save() {
    this.emit('state', this.getState());
  }

  /** Tell when a temporary message started or ended. */
  announce() {
    if (this.announced === this.isTemporary) return;
    this.announced = this.isTemporary;
    this.emit('temporary', this.isTemporary);
  }

  /** Whether a temporary message is on the board, or about to be. */
  get isTemporary() {
    return this.temporary !== null;
  }

  /** Whether the board still has to get a message that was never on it. */
  get isWaiting() {
    return this.dirty && (this.base?.isNew === true || this.temporary?.until === null);
  }

  /** Carry on after a restart. */
  start() {
    this.schedule();
  }

  /** @param {BoardEngine['transport']} transport */
  setTransport(transport) {
    this.transport = transport;
    this.attempts = 0;
    if (!this.isRateLimited) this.retryAt = 0;
    this.schedule();
  }

  /** Call when the answer of `getQuietUntil` may have changed. */
  reconsider() {
    this.schedule();
  }

  destroy() {
    this.destroyed = true;
    if (this.timer) this.clearTimer(this.timer);
    this.timer = null;
    this.removeAllListeners();
  }

  /**
   * Put a message on the board.
   *
   * @param {number[][]} grid
   * @param {ShowOptions} [options]
   * @returns {Promise<Outcome>} Fails when the board can't be reached.
   */
  async show(grid, {
    duration, urgent = false, transition, speed,
  } = {}) {
    const isTemporary = duration !== undefined;
    const isQuiet = this.getQuietUntil(this.now()) !== null;
    if (isTemporary && isQuiet && !urgent) return 'skipped';

    /** @type {Message} */
    const message = {
      grid, urgent, transition, speed, isNew: true,
    };
    if (!isTemporary && this.temporary && !urgent) {
      // The temporary message stays, and gives way to this one when it's over
      this.base = message;
      if (this.checkpoint) {
        this.checkpoint.base = message;
        // Should the temporary message fail, then it's the turn of this one
        if (!this.checkpoint.temporary) this.checkpoint.dirty = true;
      }
      this.save();
      return 'after_temporary';
    }

    if (!this.checkpoint) {
      this.checkpoint = { base: this.base, temporary: this.temporary, dirty: this.dirty };
    }
    if (isTemporary) {
      this.temporary = { ...message, duration: Math.max(1000, duration), until: null };
    } else {
      this.base = message;
      this.temporary = null;
    }
    this.revision += 1;
    this.dirty = true;
    this.restoring = false;
    this.attempts = 0;
    if (!this.isRateLimited) this.retryAt = 0;
    return this.deliver();
  }

  /**
   * End the temporary message before its time.
   *
   * @returns {Promise<boolean>} `false` when there is none.
   */
  async endTemporary() {
    if (!this.temporary) return false;
    this.dropTemporary();
    // It has ended, whether or not the board can show that right now
    await this.deliver().catch((error) => this.log('Could not restore the message yet:', error.message));
    return true;
  }

  dropTemporary() {
    // Without anything to return to, an outdated message is still worse
    this.base ??= { grid: createGrid(this.size.rows, this.size.cols) };
    this.restoringUrgent = this.temporary?.urgent === true;
    this.temporary = null;
    this.checkpoint = null;
    this.revision += 1;
    this.dirty = true;
    this.restoring = true;
    this.attempts = 0;
    if (!this.isRateLimited) this.retryAt = 0;
    this.save();
    this.announce();
  }

  /**
   * Read the board, and take over what somebody else put on it.
   *
   * @returns {Promise<void>} Fails when the board can't be reached.
   */
  sync() {
    const reading = this.queue.then(async () => {
      if (this.destroyed) return;
      await this.read();
      const canRetry = this.dirty && !this.isRateLimited && this.retryAt > this.now();
      if (canRetry) {
        // The board is back, so there is no reason to wait any longer
        this.retryAt = 0;
        this.schedule();
      }
    });
    this.queue = reading.catch(() => {});
    return reading;
  }

  async read() {
    let result;
    try {
      result = await this.transport.read({
        expected: this.shown, missed: this.missed, isSettling: this.now() < this.settleUntil,
      });
    } catch (error) {
      this.emit('failure', error);
      throw error;
    }
    if (this.destroyed) return;
    this.syncedAt = this.now();
    if (result.missed && result.missed.length !== this.missed.length) {
      this.missed = result.missed;
      this.save();
    }
    this.emit('success', result);
    if (!result.grid) {
      // The cloud has never seen a message for this board
      this.cloud = { id: null, grid: null };
      return;
    }
    if (!this.isNews(result)) return;

    const { grid } = result;
    const isInitial = this.shown === null;
    const isOurs = this.unconfirmed !== null && gridsEqual(grid, this.unconfirmed.message.grid);
    this.shown = grid;
    this.via = result.via;
    if (isOurs) this.confirm();
    else this.takeOver(grid);
    this.unconfirmed = null;
    this.save();
    this.schedule();
    this.announce();
    this.emit('change', grid, { external: !isOurs, initial: isInitial });
  }

  /**
   * Accept a message from somebody else: they chose it, so it's the one that
   * lasts. Only a message that still waits for the board goes before it.
   *
   * @param {number[][]} grid
   */
  takeOver(grid) {
    const { checkpoint } = this;
    if (checkpoint) {
      if (!checkpoint.dirty || !checkpoint.base?.isNew) {
        checkpoint.base = { grid };
        checkpoint.dirty = false;
      }
      checkpoint.temporary = null;
    }
    if (!this.dirty || !this.base?.isNew) this.base = { grid };
    if (this.temporary?.until) this.temporary = null;
    if (!this.isWaiting) {
      this.dirty = false;
      this.restoring = false;
    }
  }

  /** A message we had given up on turns out to be on the board. */
  confirm() {
    if (!this.unconfirmed) return;
    const { message, temporary, sentAt } = this.unconfirmed;
    const until = temporary && sentAt + temporary.duration;
    const arrived = temporary && { ...temporary, until };
    if (this.checkpoint) {
      this.checkpoint = { base: temporary ? this.checkpoint.base : message, temporary: arrived, dirty: false };
    }
    message.isNew = false;
    const isCurrent = (this.temporary ?? this.base) === message;
    if (this.isWaiting && !isCurrent) return;
    this.temporary = arrived;
    if (!temporary) this.base = message;
    this.dirty = false;
    this.restoring = false;
  }

  /**
   * Whether a message was put on the board by somebody else.
   *
   * @param {{ grid: number[][], id?: string|null, via: 'local'|'cloud' }} result
   */
  isNews({ grid, id = null, via }) {
    if (via === 'cloud') {
      const previous = this.cloud;
      const isSame = previous !== null
        && (id !== null && previous.id !== null ? id === previous.id : gridsEqual(grid, previous.grid));
      if (isSame) return false;
      if (this.now() < this.settleUntil && !gridsEqual(grid, this.shown)) return false;
      this.cloud = { id, grid };
      // The cloud doesn't know about local messages, so on first sight what it
      // says may well be outdated
      if (previous === null && this.shown !== null && this.via === 'local') return false;
    } else if (this.now() < this.settleUntil) {
      return false;
    }
    return !gridsEqual(grid, this.shown);
  }

  /**
   * Deliver the current message, after whatever is going on now. Messages that
   * follow each other faster than the board can take them are combined: only the
   * last one is sent.
   *
   * @returns {Promise<Outcome>}
   */
  deliver() {
    if (!this.waiting) {
      const delivery = this.queue.then(() => {
        this.waiting = null;
        return this.deliverNow();
      });
      this.waiting = delivery;
      this.queue = delivery.catch(() => {});
    }
    return this.waiting;
  }

  /** @returns {Promise<Outcome>} */
  async deliverNow() {
    if (this.destroyed || !this.dirty) return 'shown';

    const isStarting = this.temporary?.until === null && !this.checkpoint?.temporary;
    const isStale = this.now() - this.syncedAt > FRESH_TIME && this.now() >= this.settleUntil;
    if (isStarting && !this.base?.isNew && (isStale || !this.base)) {
      // Find out what to return to afterwards
      await this.read().catch(() => {});
    }

    const { revision, temporary } = this;
    const message = temporary ?? this.base;
    if (!message) return 'shown';

    if (!message.urgent && !this.restoring && this.getQuietUntil(this.now()) !== null) {
      if (temporary) {
        this.skipTemporary();
        return 'skipped';
      }
      this.commit();
      return 'held';
    }
    if (this.isRateLimited && this.retryAt > this.now()) {
      this.commit();
      return 'queued';
    }

    // The same message twice in a row: the board already has it
    const isRepeated = this.now() < this.settleUntil && gridsEqual(message.grid, this.shown);
    let result = null;
    try {
      if (!isRepeated) {
        result = await this.transport.write(message.grid, {
          transition: message.transition,
          speed: message.speed,
          forced: message.urgent === true || (this.restoring && this.restoringUrgent) || this.getForced(),
          expected: this.shown,
          missed: this.missed,
        });
      }
    } catch (error) {
      if (this.destroyed) throw error;
      if (error instanceof VestaboardError && error.code === ErrorCode.RATE_LIMITED) {
        this.isRateLimited = true;
        this.retryAt = this.now() + (error.retryAfter ?? RETRY_DELAYS[0]);
        this.commit();
        return 'queued';
      }
      this.isRateLimited = false;
      this.emit('failure', error);
      if (error instanceof VestaboardError && error.sent) {
        this.unconfirmed = { message, temporary, sentAt: this.now() };
      }
      if (!this.checkpoint) {
        this.retryAt = this.now() + RETRY_DELAYS[Math.min(this.attempts, RETRY_DELAYS.length - 1)];
        this.attempts += 1;
        this.schedule();
      } else if (this.revision === revision) {
        // Somebody waits for this message, and gets to hear that it failed
        this.revert();
        if (this.unconfirmed && await this.hasArrived(message)) return 'shown';
      }
      throw error;
    }
    if (this.destroyed) return 'shown';

    message.isNew = false;
    if (temporary && temporary.until === null) temporary.until = this.now() + temporary.duration;
    if (result) this.registerDelivery(message, result);
    if (this.revision === revision) {
      this.dirty = false;
      this.restoring = false;
      this.commit();
    } else if (this.checkpoint) {
      // Should the next message fail, then this is the one to return to
      this.checkpoint = { base: temporary ? this.checkpoint.base : message, temporary, dirty: false };
    }
    return 'shown';
  }

  /**
   * Look whether a message is on the board although sending it seemed to fail.
   *
   * @param {Message} message
   */
  async hasArrived(message) {
    await this.read().catch(() => {});
    return gridsEqual(this.shown, message.grid);
  }

  /** By the end of the quiet hours a temporary message is of no use anymore. */
  skipTemporary() {
    if (this.checkpoint) {
      this.revert();
      return;
    }
    this.base ??= { grid: this.shown ?? createGrid(this.size.rows, this.size.cols) };
    this.temporary = null;
    this.dirty = this.base.isNew === true || !gridsEqual(this.base.grid, this.shown);
    this.restoring = this.dirty && !this.base.isNew;
    this.commit();
  }

  /**
   * @param {Message} message
   * @param {import('./transports/local').WriteResult} result
   */
  registerDelivery({ grid, transition, speed }, result) {
    const hasChanged = !gridsEqual(this.shown, grid);
    this.shown = grid;
    this.via = result.via;
    if (result.via === 'cloud') this.cloud = { id: result.id, grid };
    this.missed = result.missed ?? [];
    this.unconfirmed = null;
    const isAnimated = speed === 'gentle' && transition !== undefined && transition !== 'classic';
    this.settleUntil = this.now() + (isAnimated ? SETTLE_TIME_ANIMATED : SETTLE_TIME[result.via]);
    this.syncedAt = this.now();
    this.isRateLimited = false;
    this.retryAt = 0;
    this.attempts = 0;
    this.emit('success', result);
    if (hasChanged) this.emit('change', grid, { external: false, initial: false });
  }

  /** Accept the current messages. There's no way back from here. */
  commit() {
    this.checkpoint = null;
    this.save();
    this.schedule();
    this.announce();
  }

  /** Forget about messages that couldn't be delivered. */
  revert() {
    if (!this.checkpoint) return;
    this.base = this.checkpoint.base;
    this.temporary = this.checkpoint.temporary;
    this.dirty = this.checkpoint.dirty;
    this.checkpoint = null;
    this.save();
    this.schedule();
    this.announce();
  }

  /** When there is something to do without anybody asking for it. */
  getWakeTime() {
    const times = [];
    if (this.temporary?.until) times.push(this.temporary.until);
    if (this.dirty) {
      const message = this.temporary ?? this.base;
      // A temporary message doesn't wait for the end of the quiet hours
      const canStart = message?.urgent || this.restoring || this.temporary !== null;
      const quietUntil = canStart ? null : this.getQuietUntil(this.now());
      times.push(Math.max(this.retryAt, quietUntil ?? 0));
    }
    return times.length > 0 ? Math.min(...times) : null;
  }

  schedule() {
    if (this.timer) this.clearTimer(this.timer);
    this.timer = null;
    if (this.destroyed) return;
    const time = this.getWakeTime();
    if (time === null) return;
    const delay = Math.min(MAX_TIMER, Math.max(0, time - this.now()));
    this.timer = this.setTimer(() => {
      this.timer = null;
      this.wake();
    }, delay);
  }

  wake() {
    if (this.destroyed) return;
    const { temporary } = this;
    // A message is on its way, and sets a new timer when it's done
    if (this.checkpoint) return;
    if (temporary?.until && temporary.until <= this.now()) this.dropTemporary();
    const isDue = this.dirty && (this.getWakeTime() ?? Infinity) <= this.now();
    if (!isDue) {
      this.schedule();
      return;
    }
    this.deliver().catch((error) => this.log('Will try again later:', error.message));
  }

}

module.exports = { BoardEngine, RETRY_DELAYS };
