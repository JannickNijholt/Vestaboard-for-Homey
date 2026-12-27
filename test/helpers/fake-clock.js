'use strict';

/** Time that only passes when a test says so. */
class FakeClock {

  constructor(start = Date.UTC(2026, 0, 15, 12, 0, 0)) {
    this.time = start;
    this.timers = new Map();
    this.nextId = 1;
    this.now = () => this.time;
    this.setTimer = (callback, ms) => {
      const id = this.nextId++;
      this.timers.set(id, { callback, at: this.time + ms });
      return id;
    };
    this.clearTimer = (id) => this.timers.delete(id);
  }

  /** Let everything that doesn't depend on time finish. */
  static async settle(rounds = 20) {
    for (let i = 0; i < rounds; i++) {
      await new Promise((resolve) => {
        setImmediate(resolve);
      });
    }
  }

  async advance(ms) {
    const end = this.time + ms;
    for (;;) {
      const due = [...this.timers].filter(([, { at }]) => at <= end).sort(([, a], [, b]) => a.at - b.at)[0];
      if (!due) break;
      const [id, { callback, at }] = due;
      this.timers.delete(id);
      this.time = Math.max(this.time, at);
      callback();
      await FakeClock.settle();
    }
    this.time = end;
    await FakeClock.settle();
  }

}

module.exports = { FakeClock };
