'use strict';

const Homey = require('homey');
const { PairingFlow } = require('./pairing');

/** Shared by all models: they only differ in size. */
class VestaboardDriver extends Homey.Driver {

  /** @type {import('./pairing').Draft|null} A board that is being added. */
  draft = null;

  /** @param {any} session */
  async onPair(session) {
    new PairingFlow({ driver: this, session }).start();
  }

  /**
   * @param {any} session
   * @param {any} device
   */
  async onRepair(session, device) {
    new PairingFlow({ driver: this, session, device }).start();
  }

}

module.exports = VestaboardDriver;
