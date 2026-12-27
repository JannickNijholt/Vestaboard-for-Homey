'use strict';

const Homey = require('homey');
const { DesignStore, SETTINGS_KEY } = require('./lib/designs');
const { BoardDiscovery, normalizeMac } = require('./lib/discovery');
const { ErrorCode, VestaboardError } = require('./lib/errors');
const { registerFlowCards } = require('./lib/homey/flow');

class VestaboardApp extends Homey.App {

  async onInit() {
    this.designs = new DesignStore(this.homey.settings);
    /** @type {Map<string, string>} Keys that boards gave since the start, by address and enablement token. */
    this.newKeys = new Map();
    this.strategy = this.homey.discovery.getStrategy('vestaboard');
    this.discovery = new BoardDiscovery({
      getMacResults: () => this.getMacResults(),
      getLocalAddress: () => this.homey.cloud.getLocalAddress(),
      log: (...args) => this.log(...args),
    });

    this.strategy.on('result', (result) => this.onDiscoveryResult(result));
    for (const result of Object.values(this.strategy.getDiscoveryResults())) this.onDiscoveryResult(result);

    this.homey.clock.on('timezoneChange', () => {
      for (const board of this.getBoards()) board.engine?.reconsider();
    });
    this.homey.settings.on('set', (/** @type {string} */ key) => {
      if (key !== SETTINGS_KEY) return;
      this.notifyDesigns();
      // A drawing goes by the name of its design
      for (const board of this.getBoards()) {
        board.updateText().catch((/** @type {any} */ error) => this.error(error));
      }
    });
    registerFlowCards(this);
    this.log('Vestaboard is ready');
  }

  /** @returns {{ address: string, mac: string|null }[]} Vestaboards that Homey sees on the network. */
  getMacResults() {
    return Object.values(this.strategy?.getDiscoveryResults() ?? {})
      .map((/** @type {any} */ { address, mac, id }) => ({ address, mac: normalizeMac(mac) ?? normalizeMac(id) }));
  }

  /** @param {any} result */
  onDiscoveryResult(result) {
    const report = () => {
      const mac = normalizeMac(result.mac) ?? normalizeMac(result.id);
      for (const board of this.getBoards()) {
        board.onAddressFound?.(mac, result.address).catch((/** @type {any} */ error) => this.error(error));
      }
    };
    result.on('addressChanged', report);
    report();
  }

  /** @returns {any[]} All boards that are ready for use. */
  getBoards() {
    return Object.values(this.homey.drivers.getDrivers())
      .flatMap((driver) => driver.getDevices())
      .filter((/** @type {any} */ device) => device.engine);
  }

  /** @param {string} id */
  getBoard(id) {
    const board = this.getBoards().find((candidate) => candidate.getBoardId() === id);
    if (!board) throw new VestaboardError(ErrorCode.BOARD_NOT_FOUND, `No board with id ${id}`);
    return board;
  }

  /** @param {string} text */
  async showTextEverywhere(text) {
    const boards = this.getBoards();
    if (boards.length === 0) throw new VestaboardError(ErrorCode.BOARD_NOT_FOUND, 'No boards added');
    const results = await Promise.allSettled(boards.map((board) => board.showText(text)));
    const failure = results.find((result) => result.status === 'rejected');
    // The boards that do work have their message, but the user should know
    if (failure) throw /** @type {PromiseRejectedResult} */ (failure).reason;
  }

  notifyDesigns() {
    Promise.resolve(this.homey.api.realtime('designs', null)).catch((error) => this.error(error));
  }

}

module.exports = VestaboardApp;
