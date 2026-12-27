'use strict';

const Homey = require('homey');
const { BoardEngine } = require('../board-engine');
const {
  CHIP, gridToLines, gridToText, isDrawing,
} = require('../characters');
const { ErrorCode, VestaboardError, translateError } = require('../errors');
const {
  assertGrid, blankChip, createGrid, isBlank, resolveFilled,
} = require('../grid');
const { layoutLines, layoutText } = require('../layout');
const { parseTime, quietUntil } = require('../quiet-hours');
const { renderBoard } = require('../render/board-image');
const { CloudTransport, createMemory, readMemory } = require('../transports/cloud');
const { FallbackTransport } = require('../transports/fallback');
const { LocalBoard, normalizeHost } = require('../transports/local');
const { parseCode } = require('../vbml');
const {
  createTransport, findCloud, readConfig, readGeometry,
} = require('./board-config');

/** Failures in a row before a board counts as gone. */
const MAX_FAILURES = 3;
const RELOCATE_INTERVAL = 5 * 60 * 1000;
/** How often to try every address in the network, for a board that is gone. */
const SCAN_INTERVAL = { min: RELOCATE_INTERVAL - 60 * 1000, max: 12 * 60 * 60 * 1000 };
const LAST_SEEN_INTERVAL = 60 * 1000;

/**
 * @typedef {object} MessageOptions
 * @property {number} [duration] Milliseconds, for a temporary message.
 * @property {boolean} [urgent]
 * @property {string} [justify]
 * @property {string} [align]
 * @property {string} [transition]
 * @property {string} [speed]
 */

/** @param {any} value */
function isSet(value) {
  return value !== undefined && value !== null && value !== '' && value !== 'default';
}

/**
 * Whether a board may have another address: something else answers there, or
 * nothing at all.
 *
 * @param {any} error
 */
function hasMaybeMoved(error) {
  return error instanceof VestaboardError && (error.isConnectivity || error.code === ErrorCode.INVALID_KEY);
}

/** One Vestaboard, or one Note Array. */
class VestaboardDevice extends Homey.Device {

  // These get their real values in onInit()

  /** @type {BoardEngine} */
  engine = /** @type {any} */ (null);

  /** @type {any} Any of the transports. */
  transport = null;

  /** @type {import('./board-config').BoardConfig} */
  config = /** @type {any} */ (null);

  /** @type {import('./board-config').Connections} */
  connections = /** @type {any} */ (null);

  /** @type {import('../models').Geometry} */
  geometry = /** @type {any} */ (null);

  /** What to remember about the board in the cloud. */
  cloudMemory = createMemory();

  /** @type {any} */
  image = null;

  /** Failures in a row. */
  failures = 0;

  isStopped = false;

  relocatedAt = -Infinity;

  /** @type {number|null} Since when a board doesn't answer at its address. */
  missingSince = null;

  seenAt = -Infinity;

  /**
   * What Homey shows now. Unknown after a restart.
   *
   * @type {string|null|undefined}
   */
  warning;

  /** @type {number|null} The end of the temporary message, as the widgets know it. */
  temporaryUntil = null;

  /** @type {NodeJS.Timeout|null} */
  pollTimer = null;

  /** @type {NodeJS.Timeout|null} */
  saveTimer = null;

  /** @type {Buffer|null} The image of what the board shows now. */
  png = null;

  /** @returns {string} */
  get model() {
    return this.driver.id;
  }

  async onInit() {
    this.config = readConfig(this.getSettings(), this.model);
    this.connections = this.readConnections();
    this.geometry = readGeometry(this.model, this.connections);
    this.cloudMemory = readMemory(this.getStoreValue('cloudMemory'));
    this.transport = this.createTransport();
    this.engine = this.createEngine(this.getStoreValue('engine'));

    this.registerCapabilityListener('button.clear', async () => {
      await this.run(() => this.clear());
    });
    this.registerCapabilityListener('button.refresh', async () => {
      // The user may have just turned it on, so search again when needed
      this.relocatedAt = -Infinity;
      this.missingSince = null;
      await this.run(() => this.engine.sync());
    });

    await this.createImage().catch((error) => this.error('Could not create the image:', error));
    await this.updateText();
    await this.updateLabels();
    this.engine.start();
    // Homey may have seen a new address before this device was ready
    for (const { mac, address } of /** @type {any} */ (this.homey.app).getMacResults()) {
      this.onAddressFound(mac, address).catch((error) => this.error(error));
    }
    this.poll();
  }

  async onUninit() {
    await this.stop();
  }

  async onAdded() {
    /** @type {any} */ (this.driver).draft = null;
  }

  async onDeleted() {
    await this.stop({ isFinal: true });
    await this.image?.unregister().catch(() => {});
  }

  async stop({ isFinal = false } = {}) {
    if (this.pollTimer) this.homey.clearTimeout(this.pollTimer);
    this.pollTimer = null;
    const isSaved = this.saveTimer === null;
    if (this.saveTimer) this.homey.clearTimeout(this.saveTimer);
    this.saveTimer = null;
    this.isStopped = true;
    this.engine?.destroy();
    this.transport?.destroy({ isFinal });
    if (!isSaved && !isFinal) await this.save().catch((error) => this.error('Could not save:', error));
  }

  /** @param {import('../board-engine').EngineState|null} state */
  createEngine(state) {
    const engine = new BoardEngine({
      size: this.geometry,
      transport: this.transport,
      state,
      getQuietUntil: (now) => this.getQuietUntil(now),
      getForced: () => this.config.forced,
      setTimer: (callback, ms) => this.homey.setTimeout(callback, ms),
      clearTimer: (timer) => this.homey.clearTimeout(timer),
      log: (...args) => this.log(...args),
    });
    engine.on('change', (grid, details) => this.onBoardChange(grid, details));
    engine.on('temporary', (active) => this.onTemporary(active));
    engine.on('success', (result) => this.onSuccess(result));
    engine.on('failure', (error) => this.onFailure(error));
    engine.on('state', () => this.onState());
    return engine;
  }

  /**
   * Do something for the user, and explain in their language what went wrong.
   *
   * @template T
   * @param {() => Promise<T>} action
   * @returns {Promise<T>}
   */
  async run(action) {
    try {
      return await action();
    } catch (error) {
      if (!(error instanceof VestaboardError)) this.error(error);
      throw new Error(translateError(this.homey, error), { cause: error });
    }
  }

  // Connections

  /** @returns {import('./board-config').Connections} */
  readConnections() {
    return {
      cloudToken: this.getStoreValue('cloudToken') || null,
      tiles: this.getStoreValue('tiles') || [],
      tilesX: this.getStoreValue('tilesX') || 1,
      tilesY: this.getStoreValue('tilesY') || 1,
    };
  }

  createTransport() {
    try {
      return createTransport({
        model: this.model,
        connections: this.connections,
        config: this.config,
        cloudMemory: this.cloudMemory,
        onCloudMemory: () => this.saveSoon(),
        log: (...args) => this.log(...args),
      });
    } catch (error) {
      if (!(error instanceof VestaboardError)) throw error;
      // Lets the user repair the device
      const fail = async () => {
        throw error;
      };
      return { read: fail, write: fail, destroy() {}, kind: this.config.connection };
    }
  }

  replaceTransport() {
    const previous = this.transport;
    this.transport = this.createTransport();
    this.engine.setTransport(this.transport);
    // Without a successor the board has to get its own transition back now
    const isFinal = findCloud(previous)?.memory !== findCloud(this.transport)?.memory;
    previous?.destroy({ isFinal });
    this.failures = 0;
  }

  /**
   * Take over new connections, after repairing the device.
   *
   * @param {Partial<import('./board-config').Connections>} connections
   */
  async updateConnections(connections) {
    const { cloudToken } = this.connections;
    for (const [key, value] of Object.entries(connections)) await this.setStoreValue(key, value);
    this.connections = this.readConnections();
    if (this.connections.cloudToken !== cloudToken) this.cloudMemory = createMemory();

    const { rows, cols } = this.geometry;
    this.geometry = readGeometry(this.model, this.connections);
    const isResized = this.geometry.rows !== rows || this.geometry.cols !== cols;
    if (isResized) {
      // Nothing of what we knew fits this board anymore
      this.engine.destroy();
      this.engine = this.createEngine(null);
    }
    this.replaceTransport();
    this.saveSoon();
    await this.updateLabels();
    if (isResized) await this.refreshViews();
    this.pollSoon();
  }

  /** Show how the board is connected in the settings of the device. */
  async updateLabels() {
    const { tiles, cloudToken } = this.connections;
    const isSingle = this.model !== 'note-array';
    const addresses = isSingle
      ? tiles[0]?.host ?? ''
      : tiles.map(({ row, col, host }) => `${row + 1}.${col + 1}: ${host}`).join('\n');
    const labels = {
      address: addresses || (isSingle ? '' : this.homey.__('device.not_connected')),
      cloud_status: this.homey.__(cloudToken ? 'device.connected' : 'device.not_connected'),
    };
    const settings = this.getSettings();
    const changed = Object.entries(labels).filter(([key, value]) => settings[key] !== value);
    if (changed.length > 0) {
      await this.setSettings(Object.fromEntries(changed)).catch((error) => this.error('Could not update settings:', error));
    }
  }

  /**
   * @param {{ oldSettings: any, newSettings: any, changedKeys: string[] }} event
   */
  async onSettings({ newSettings, changedKeys }) {
    await this.run(async () => {
      const config = readConfig(newSettings, this.model);
      const { cloudToken, tiles } = this.connections;
      if (changedKeys.includes('connection')) {
        if (config.connection === 'cloud' && !cloudToken) throw new VestaboardError(ErrorCode.CLOUD_REQUIRED);
        if (config.connection === 'local' && tiles.length === 0) throw new VestaboardError(ErrorCode.LOCAL_REQUIRED);
      }
      if (config.quietHours) {
        const { start, end } = config.quietHours;
        if (parseTime(start) === null || parseTime(end) === null) throw new VestaboardError(ErrorCode.INVALID_TIME);
      }
      if (changedKeys.includes('address') && this.model !== 'note-array') {
        await this.changeAddress(newSettings.address);
      }

      this.config = config;
      const needsTransport = ['connection', 'fallback', 'board_color', 'address'].some((key) => changedKeys.includes(key));
      if (needsTransport) this.replaceTransport();
      this.engine.reconsider();
      this.pollSoon();
      if (changedKeys.includes('board_color') || changedKeys.includes('special_flap')) {
        // Wait until Homey has stored the settings
        this.homey.setTimeout(() => {
          this.refreshViews().catch((error) => this.error(error));
        }, 100);
      }
    });
  }

  /** @param {string} input */
  async changeAddress(input) {
    const [tile] = this.connections.tiles;
    if (!tile) throw new VestaboardError(ErrorCode.LOCAL_REQUIRED);
    const host = normalizeHost(input);
    if (!host) throw new VestaboardError(ErrorCode.INVALID_ADDRESS);
    await new LocalBoard(host, tile.key).read();
    await this.storeTiles([{ ...tile, host, mac: null }]);
  }

  /** @param {import('../transports/local').Tile[]} tiles */
  async storeTiles(tiles) {
    this.connections = { ...this.connections, tiles };
    await this.setStoreValue('tiles', tiles);
  }

  /**
   * Look for boards that no longer answer at their address: they may have got
   * another one from the router.
   *
   * @param {(tile: import('../transports/local').Tile) => boolean} isMissing
   */
  async relocate(isMissing) {
    const now = Date.now();
    this.missingSince ??= now;
    if (now - this.relocatedAt < RELOCATE_INTERVAL) return;
    this.relocatedAt = now;
    // Soon at first, as the router may be starting up, and less and less after that
    const maxScanAge = Math.min(Math.max((now - this.missingSince) / 2, SCAN_INTERVAL.min), SCAN_INTERVAL.max);

    const { tiles } = this.connections;
    // Boards may have swapped addresses, so those of the missing ones count too
    const taken = tiles.filter((tile) => !isMissing(tile)).map(({ host }) => host);
    /** @type {typeof tiles} */
    const found = [];
    for (const tile of tiles) {
      const host = isMissing(tile)
        ? await /** @type {any} */ (this.homey.app).discovery.relocate(tile, taken, { maxScanAge })
        : null;
      if (host) {
        this.log(`Found board ${tile.row}.${tile.col} at ${host} instead of ${tile.host}`);
        taken.push(host);
      }
      found.push(host ? { ...tile, host } : tile);
    }
    const hasMoved = found.some((tile, index) => tile !== tiles[index]);
    if (hasMoved && !this.isStopped && this.connections.tiles === tiles) await this.moveTiles(found);
  }

  /** @param {import('../transports/local').Tile[]} tiles */
  async moveTiles(tiles) {
    await this.storeTiles(tiles);
    await this.updateLabels();
    this.replaceTransport();
    this.pollSoon();
  }

  /**
   * Homey noticed that a device on the network has another address. It may have
   * two, so an address that works stays.
   *
   * @param {string|null} mac
   * @param {string|null} [address]
   */
  async onAddressFound(mac, address) {
    if (!mac || !address) return;
    const moved = this.connections.tiles.find((tile) => tile.mac === mac && tile.host !== address);
    if (!moved || await /** @type {any} */ (this.homey.app).discovery.findKey(moved.host, [moved.key])) return;
    if (this.isStopped || !this.connections.tiles.includes(moved)) return;
    await this.moveTiles(this.connections.tiles.map((tile) => (tile === moved ? { ...tile, host: address } : tile)));
  }

  // Keeping up with the board

  pollSoon() {
    if (this.isStopped) return;
    if (this.pollTimer) this.homey.clearTimeout(this.pollTimer);
    this.pollTimer = this.homey.setTimeout(() => this.poll(), 1000);
  }

  poll() {
    if (this.pollTimer) this.homey.clearTimeout(this.pollTimer);
    this.pollTimer = null;
    this.engine.sync().catch((error) => {
      if (!(error instanceof VestaboardError)) this.error(error);
    }).then(() => {
      if (this.isStopped || this.pollTimer) return;
      const kind = /** @type {'local'|'cloud'} */ (this.transport.kind);
      this.pollTimer = this.homey.setTimeout(() => this.poll(), this.config.pollInterval[kind]);
    });
  }

  /** @param {import('../transports/local').WriteResult} result */
  onSuccess({ failures }) {
    this.failures = 0;
    const now = Date.now();
    if (now - this.seenAt > LAST_SEEN_INTERVAL) {
      this.seenAt = now;
      this.setLastSeenAt?.().catch(() => {});
    }
    if (!this.getAvailable()) {
      this.setAvailable().then(() => this.notifyViews()).catch((error) => this.error(error));
      this.trigger('connection_restored');
    }
    this.updateWarning(failures);

    const lost = failures.filter(({ error }) => hasMaybeMoved(error));
    if (lost.length > 0) {
      this.relocate((tile) => lost.some(({ row, col }) => row === tile.row && col === tile.col))
        .catch((error) => this.error('Could not relocate:', error));
    } else if (this.transport instanceof FallbackTransport
      && hasMaybeMoved(this.transport.primaryError) && this.transport.primary.kind === 'local') {
      this.relocate(() => true).catch((error) => this.error('Could not relocate:', error));
    } else {
      this.missingSince = null;
    }
  }

  /** @param {any} error */
  onFailure(error) {
    this.log('Failed:', error.message);
    if (!(error instanceof VestaboardError) || !(error.isConnectivity || error.isCredentials)) return;
    this.failures += 1;
    const isGone = hasMaybeMoved(error) && (this.failures >= 2 || error.isCredentials);
    // Without the internet, a board in the cloud is still at its address
    const isLocal = this.transport instanceof FallbackTransport || this.transport.kind === 'local';
    if (isGone && isLocal) {
      this.relocate(() => true).catch((failure) => this.error('Could not relocate:', failure));
    }
    if (error.isCredentials || this.failures >= MAX_FAILURES) {
      const wasAvailable = this.getAvailable();
      this.setUnavailable(translateError(this.homey, error))
        .then(() => this.notifyViews())
        .catch((failure) => this.error(failure));
      if (wasAvailable) this.trigger('connection_lost');
    }
  }

  /** @param {import('../transports/local').TileFailure[]} failures */
  updateWarning(failures) {
    let warning = null;
    if (failures.length > 0) {
      warning = this.homey.__('device.notes_missing', {
        notes: failures.map(({ row, col }) => `${row + 1}.${col + 1}`).join(', '),
        reason: translateError(this.homey, failures[0].error),
      });
    } else if (this.transport instanceof FallbackTransport && this.transport.primaryError) {
      warning = this.homey.__(`device.fallback_${this.transport.kind}`, {
        reason: translateError(this.homey, this.transport.primaryError),
      });
    }
    if (warning === this.warning) return;
    this.warning = warning;
    (warning ? this.setWarning(warning) : this.unsetWarning()).catch((/** @type {any} */ error) => this.error(error));
  }

  /** @param {number} now */
  getQuietUntil(now) {
    const { quietHours } = this.config;
    if (!quietHours) return null;
    return quietUntil({ ...quietHours, timezone: this.homey.clock.getTimezone(), now });
  }

  /** The engine has something new to remember. */
  onState() {
    this.saveSoon();
    const until = this.engine.temporary?.until ?? null;
    if (until === this.temporaryUntil) return;
    this.temporaryUntil = until;
    this.notifyViews();
  }

  /** Combines the changes of one message, to spare the storage of Homey. */
  saveSoon() {
    if (this.saveTimer || this.isStopped) return;
    this.saveTimer = this.homey.setTimeout(() => {
      this.saveTimer = null;
      this.save().catch((error) => this.error('Could not save:', error));
    }, 500);
  }

  async save() {
    await Promise.all([
      this.setStoreValue('engine', this.engine.getState()),
      this.setStoreValue('cloudMemory', this.cloudMemory),
    ]);
  }

  // Telling Homey what the board shows

  /**
   * @param {number[][]} grid
   * @param {{ external: boolean, initial: boolean }} details
   */
  onBoardChange(grid, { external, initial }) {
    this.refreshViews().catch((error) => this.error(error));
    if (!initial) this.trigger('message_changed', { ...this.getTokens(grid), external });
  }

  /** @param {boolean} active */
  onTemporary(active) {
    this.notifyViews();
    if (!active) this.trigger('temporary_ended');
  }

  /**
   * What the board says. A drawing has no words, and doesn't fit on one line.
   *
   * @param {number[][]} grid
   * @returns {string}
   */
  describe(grid) {
    const text = gridToText(grid, { heart: this.config.heart });
    if (!isDrawing(grid)) return text;
    return /** @type {any} */ (this.homey.app).designs.find(grid, this.config.boardColor)?.name
      ?? this.homey.__('device.drawing', { colors: text });
  }

  /** @param {number[][]} grid */
  getTokens(grid) {
    const { heart, boardColor } = this.config;
    return {
      text: this.describe(grid),
      lines: gridToLines(grid, { heart, boardColor }),
      ...(this.image && { image: this.image }),
    };
  }

  /**
   * @param {string} id
   * @param {Record<string, any>} [tokens]
   */
  trigger(id, tokens = {}) {
    this.homey.flow.getDeviceTriggerCard(id).trigger(this, tokens)
      .catch((error) => this.error(`Could not trigger ${id}:`, error));
  }

  async refreshViews() {
    this.png = null;
    this.notifyViews();
    await this.updateText();
    await this.image?.update();
  }

  notifyViews() {
    Promise.resolve(this.homey.api.realtime('board', this.getSnapshot()))
      .catch((error) => this.error('Could not update widgets:', error));
  }

  async updateText() {
    const { shown } = this.engine;
    const text = shown ? this.describe(shown) : null;
    if (this.getCapabilityValue('vestaboard_message') !== text) {
      await this.setCapabilityValue('vestaboard_message', text);
    }
  }

  async createImage() {
    const image = await this.homey.images.createImage();
    image.setStream((stream) => {
      this.png ??= renderBoard(this.engine.shown ?? createGrid(this.geometry.rows, this.geometry.cols), {
        ...this.geometry, boardColor: this.config.boardColor, heart: this.config.heart,
      });
      stream.end(this.png);
    });
    await this.setCameraImage('board', this.homey.__('device.image'), image);
    this.image = image;
  }

  /** Everything a view needs to draw this board. */
  getSnapshot() {
    const { geometry, engine, config } = this;
    return {
      id: this.getBoardId(),
      name: this.getName(),
      model: geometry.model,
      rows: geometry.rows,
      cols: geometry.cols,
      tileRows: geometry.tileRows,
      tileCols: geometry.tileCols,
      boardColor: config.boardColor,
      heart: config.heart,
      justify: config.justify,
      align: config.align,
      grid: engine.shown,
      isTemporary: engine.isTemporary,
      temporaryUntil: engine.temporary?.until ?? null,
      isAvailable: this.getAvailable(),
      connection: this.transport.kind,
    };
  }

  /** The id Homey uses for this device, also in widgets. */
  getBoardId() {
    return this.getId?.() ?? /** @type {any} */ (this).__id;
  }

  // Messages

  /**
   * @param {number[][]} grid
   * @param {MessageOptions} [options]
   */
  async showGrid(grid, {
    duration, urgent, transition, speed,
  } = {}) {
    assertGrid(grid, this.geometry);
    const { boardColor } = this.config;
    // Chips in the colour of the board can't be told from an empty board
    const visible = isBlank(grid, boardColor)
      ? createGrid(this.geometry.rows, this.geometry.cols)
      : resolveFilled(grid, boardColor);
    return this.engine.show(visible, {
      duration,
      urgent,
      transition: isSet(transition) ? transition : this.config.transition,
      speed: isSet(speed) ? speed : this.config.speed,
    });
  }

  /** @param {MessageOptions} options */
  getLayout({ justify, align }) {
    return {
      rows: this.geometry.rows,
      cols: this.geometry.cols,
      heart: this.config.heart,
      justify: /** @type {any} */ (isSet(justify) ? justify : this.config.justify),
      align: /** @type {any} */ (isSet(align) ? align : this.config.align),
    };
  }

  /**
   * @param {string} text
   * @param {MessageOptions} [options]
   */
  async showText(text, options = {}) {
    // A text field in a Flow has no way to start a new line
    const lines = String(text ?? '').replace(/\\n|<br\s*\/?>|\s*\|\s*/gi, '\n');
    const { grid } = layoutText(lines, this.getLayout(options));
    return this.showGrid(grid, options);
  }

  /**
   * @param {string[]} lines
   * @param {MessageOptions} [options]
   */
  async showLines(lines, options = {}) {
    const { grid } = layoutLines(lines.slice(0, this.geometry.rows), this.getLayout(options));
    return this.showGrid(grid, options);
  }

  /**
   * @param {string|object} code VBML or character codes.
   * @param {MessageOptions} [options]
   */
  async showCode(code, options = {}) {
    const { rows, cols } = this.geometry;
    return this.showGrid(parseCode(code, { rows, cols, heart: this.config.heart }), options);
  }

  /**
   * @param {string} id
   * @param {MessageOptions} [options]
   */
  async showDesign(id, options = {}) {
    return this.showGrid(/** @type {any} */ (this.homey.app).designs.render(id, this.geometry), options);
  }

  /**
   * @param {keyof typeof CHIP} color
   * @param {MessageOptions} [options]
   */
  async fill(color, options = {}) {
    const code = CHIP[color];
    const isInvisible = code === blankChip(this.config.boardColor);
    return this.showGrid(createGrid(this.geometry.rows, this.geometry.cols, isInvisible ? 0 : code), options);
  }

  /** @param {MessageOptions} [options] */
  async clear(options = {}) {
    return this.showGrid(createGrid(this.geometry.rows, this.geometry.cols), options);
  }

  async endTemporary() {
    return this.engine.endTemporary();
  }

  /** @param {string} name */
  async saveDesign(name) {
    await this.engine.sync().catch(() => {});
    if (!this.engine.shown) throw new VestaboardError(ErrorCode.UNREACHABLE, 'Nothing is known about this board');
    return /** @type {any} */ (this.homey.app).designs.save({
      name, grid: this.engine.shown, replace: true,
    });
  }

  isBlank() {
    return isBlank(this.engine.shown, this.config.boardColor);
  }

  /** @param {string} text */
  contains(text) {
    const { shown } = this.engine;
    if (!shown) return false;
    const options = { heart: this.config.heart };
    // Compare what the board would make of it, so accents don't matter
    const { grid } = layoutText(String(text ?? ''), { rows: 1, cols: 1000, heart: options.heart });
    const wanted = gridToText(grid, options);
    return wanted !== '' && gridToText(shown, options).includes(wanted);
  }

  getCloud() {
    const cloud = findCloud(this.transport);
    if (cloud) return cloud;
    if (!this.connections.cloudToken) throw new VestaboardError(ErrorCode.CLOUD_REQUIRED);
    return new CloudTransport({ token: this.connections.cloudToken, boardColor: this.config.boardColor });
  }

  /** @param {import('../transports/cloud').MuteDuration} duration */
  async mute(duration) {
    await this.getCloud().mute(duration);
  }

  async unmute() {
    await this.getCloud().unmute();
  }

}

module.exports = VestaboardDevice;
