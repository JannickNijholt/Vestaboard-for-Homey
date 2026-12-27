'use strict';

const { randomUUID } = require('node:crypto');
const { ErrorCode, VestaboardError, translateError } = require('../errors');
const { normalizeMac } = require('../discovery');
const { resolveNames } = require('../mdns');
const { MAX_TILES, MODELS, createGeometry, detectGeometry } = require('../models');
const { CloudTransport } = require('../transports/cloud');
const { connectLocalBoard, normalizeHost } = require('../transports/local');

/** How long to remember a board that wasn't added yet. */
const DRAFT_AGE = 60 * 60 * 1000;

/**
 * What was set up before the view closed.
 *
 * @typedef {object} Draft
 * @property {number} savedAt
 * @property {import('../transports/local').Tile[]} tiles
 * @property {string|null} cloudToken
 * @property {number} tilesX
 * @property {number} tilesY
 * @property {boolean} isLayoutKnown
 * @property {string[]} newKeys
 */

/**
 * The conversation behind the view for adding and repairing a board.
 *
 * Keys and tokens stay here; the view only gets to see a key that was just
 * created, so the user can write it down.
 *
 * Homey ends the conversation when the view is gone for less than a minute, for
 * instance to look up a token in an email. So the driver holds on to what has
 * been set up, and a next conversation goes on from there.
 */
class PairingFlow {

  /**
   * @param {object} options
   * @param {any} options.driver
   * @param {any} options.session
   * @param {any} [options.device] The device to repair, or none when adding one.
   */
  constructor({ driver, session, device = null }) {
    this.driver = driver;
    this.session = session;
    this.device = device;
    this.homey = driver.homey;
    this.model = /** @type {'flagship'|'note'|'note-array'} */ (driver.id);

    const connections = device?.connections;
    /** @type {string|null} */
    this.cloudToken = connections?.cloudToken ?? null;
    /** @type {Map<string, import('../transports/local').Tile>} */
    this.tiles = new Map((connections?.tiles ?? []).map((/** @type {any} */ tile) => [`${tile.row}.${tile.col}`, tile]));
    this.tilesX = connections?.tilesX ?? 1;
    this.tilesY = connections?.tilesY ?? 1;
    /** Whether the arrangement of a Note Array comes from the user or the cloud. */
    this.isLayoutKnown = Boolean(connections);
    /** @type {string[]} Keys the user may not have written down yet. */
    this.newKeys = [];
    this.isResumed = false;
    if (!device) this.resume();
  }

  /** Go on with a board that wasn't added yet. */
  resume() {
    const draft = /** @type {Draft|null} */ (this.driver.draft);
    if (!draft || Date.now() - draft.savedAt > DRAFT_AGE) return;
    this.cloudToken = draft.cloudToken && !this.isTokenUsed(draft.cloudToken) ? draft.cloudToken : null;
    this.tiles = new Map(draft.tiles.filter(({ key }) => !this.isKeyUsed(key)).map((tile) => [`${tile.row}.${tile.col}`, tile]));
    this.tilesX = draft.tilesX;
    this.tilesY = draft.tilesY;
    this.isLayoutKnown = draft.isLayoutKnown;
    this.newKeys = draft.newKeys;
    this.isResumed = this.cloudToken !== null || this.tiles.size > 0;
  }

  saveDraft() {
    if (this.device) return;
    this.driver.draft = /** @type {Draft} */ ({
      savedAt: Date.now(),
      tiles: Array.from(this.tiles.values()),
      cloudToken: this.cloudToken,
      tilesX: this.tilesX,
      tilesY: this.tilesY,
      isLayoutKnown: this.isLayoutKnown,
      newKeys: this.newKeys,
    });
  }

  start() {
    /** @type {Record<string, (data: any) => Promise<any>>} */
    const handlers = {
      context: () => this.getContext(),
      discover: () => this.discover(),
      set_layout: (data) => this.setLayout(data),
      connect_local: (data) => this.connectLocal(data),
      connect_cloud: (data) => this.connectCloud(data),
      forget: (data) => this.forget(data),
      restart: () => this.restart(),
      finish: (data) => this.finish(data),
      show_grid: (data) => this.showGrid(data),
    };
    for (const [event, handler] of Object.entries(handlers)) {
      this.session.setHandler(event, async (/** @type {any} */ data) => {
        try {
          return { ok: true, result: await handler(data ?? {}) };
        } catch (error) {
          // Sent as data, as the view needs more than the text of the error
          if (!(error instanceof VestaboardError)) this.driver.error(error);
          else this.driver.log('Pairing:', error.message);
          return {
            ok: false,
            code: error instanceof VestaboardError ? error.code : 'unknown',
            message: translateError(this.homey, error),
            newKey: /** @type {any} */ (error)?.newKey,
          };
        }
      });
    }
  }

  get app() {
    return this.homey.app;
  }

  get geometry() {
    return createGeometry(this.model, this.tilesX, this.tilesY);
  }

  async getContext() {
    const base = this.model === 'flagship' ? MODELS.flagship : MODELS.note;
    const { name } = this.driver.manifest;
    return {
      isRepair: this.device !== null,
      model: this.model,
      tileRows: base.rows,
      tileCols: base.cols,
      maxTiles: MAX_TILES,
      name: this.device?.getName() ?? name[this.homey.i18n.getLanguage()] ?? name.en,
      connection: this.device?.config.connection ?? null,
      hasCloud: this.cloudToken !== null,
      isResumed: this.isResumed,
      newKeys: this.newKeys,
      board: this.device?.getSnapshot() ?? null,
      isLayoutKnown: this.isLayoutKnown,
      ...this.getLayout(),
    };
  }

  getLayout() {
    return {
      tilesX: this.tilesX,
      tilesY: this.tilesY,
      tiles: Array.from(this.tiles.values(), ({ row, col, host }) => ({ row, col, host })),
    };
  }

  async discover() {
    /** @type {import('../discovery').FoundBoard[]} */
    const boards = await this.app.discovery.discover();
    /** @type {import('../transports/local').Tile[]} */
    const used = this.getOtherDevices().flatMap((device) => device.connections.tiles);
    const known = [...used, ...this.tiles.values()];
    const keys = Array.from(new Set(known.map(({ key }) => key)));
    const results = await Promise.all(boards.map(async (board) => {
      const isHere = (/** @type {import('../transports/local').Tile} */ { host, mac }) => host === board.host || Boolean(mac && mac === board.mac);
      const result = {
        host: board.host, name: board.name, enabled: board.enabled, inUse: used.some(isHere),
      };
      if (!board.enabled || known.some(isHere)) return result;
      // A board can have several addresses, and only its key tells
      const key = await this.app.discovery.findKey(board.host, keys);
      if (!key) return result;
      const isListed = known.some((tile) => tile.key === key && boards.some(({ host, enabled }) => enabled && host === tile.host));
      return isListed ? null : { ...result, inUse: used.some((tile) => tile.key === key) };
    }));
    return results.filter((result) => result !== null);
  }

  /** @returns {any[]} */
  getOtherDevices() {
    return this.app.getBoards().filter((/** @type {any} */ board) => board !== this.device);
  }

  /** @param {{ tilesX: number, tilesY: number }} data */
  async setLayout({ tilesX, tilesY }) {
    this.checkLayout(tilesX, tilesY);
    this.tilesX = tilesX;
    this.tilesY = tilesY;
    this.isLayoutKnown = true;
    for (const [key, { row, col }] of this.tiles) {
      if (row >= tilesY || col >= tilesX) this.tiles.delete(key);
    }
    this.saveDraft();
    return this.getLayout();
  }

  /**
   * @param {number} tilesX
   * @param {number} tilesY
   */
  checkLayout(tilesX, tilesY) {
    const isValid = Number.isInteger(tilesX) && Number.isInteger(tilesY)
      && tilesX > 0 && tilesY > 0 && tilesX * tilesY > 1 && tilesX * tilesY <= MAX_TILES;
    if (this.model === 'note-array' && isValid) return;
    throw new VestaboardError(ErrorCode.WRONG_SIZE, `Can't make an array of ${tilesX}x${tilesY}`, {
      tokens: { expected: `2-${MAX_TILES}`, actual: `${tilesX} × ${tilesY}` },
    });
  }

  /** @param {{ host: string, credential: string, row?: number, col?: number }} data */
  async connectLocal({
    host: input, credential, row = 0, col = 0,
  }) {
    const typed = normalizeHost(input);
    if (!typed) throw new VestaboardError(ErrorCode.INVALID_ADDRESS, `"${input}" isn't an address`);
    // Homey may not know the names on the local network, and a fixed address is
    // needed anyway to recognise a board that moves
    const host = /\.local$/i.test(typed)
      ? (await resolveNames([typed])).get(typed.toLowerCase())?.[0] ?? typed
      : typed;

    const position = `${row}.${col}`;
    // Also at another address, as a board may have moved
    const secret = String(credential ?? '').trim() || this.tiles.get(position)?.key;
    if (!secret) throw new VestaboardError(ErrorCode.INVALID_KEY, 'No key entered');

    const { board, newKey } = await this.openLocalBoard(host, secret);
    /** @param {VestaboardError & { newKey?: string }} error */
    const withKey = (error) => {
      // A new key can't be requested again, so don't let it get lost
      if (newKey) error.newKey = newKey;
      return error;
    };
    const expected = this.model === 'flagship' ? 'flagship' : 'note';
    if (board.geometry.model !== expected) {
      throw withKey(this.getWrongModelError(board.geometry));
    }
    const isUsed = this.isKeyUsed(board.key)
      || Array.from(this.tiles).some(([key, tile]) => key !== position && tile.key === board.key);
    if (isUsed) throw withKey(new VestaboardError(ErrorCode.ALREADY_PAIRED, `${host} is already in use`));

    this.tiles.set(position, {
      row, col, host, key: board.key, mac: await this.findMac(host),
    });
    if (newKey) this.newKeys = [...this.newKeys.filter((key) => key !== newKey), newKey];
    this.saveDraft();
    return {
      host,
      grid: board.grid,
      newKeys: this.newKeys,
      isComplete: this.isLocalComplete(),
    };
  }

  /**
   * A board trades an enablement token for a key only once. After that the same
   * token has to keep working here, in case the first attempt was cut short.
   *
   * @param {string} host
   * @param {string} secret A key or an enablement token.
   */
  async openLocalBoard(host, secret) {
    const { newKeys } = this.app;
    const id = `${host} ${secret}`;
    const known = newKeys.get(id);
    try {
      const board = await connectLocalBoard(host, known ?? secret);
      if (board.isNewKey) newKeys.set(id, board.key);
      return { board, newKey: board.isNewKey ? board.key : known ?? null };
    } catch (error) {
      const { newKey } = /** @type {any} */ (error);
      if (newKey) newKeys.set(id, newKey);
      throw error;
    }
  }

  /** @param {string} key */
  isKeyUsed(key) {
    return this.getOtherDevices().some((device) => device.connections.tiles.some((/** @type {any} */ tile) => tile.key === key));
  }

  /** @param {string} token */
  isTokenUsed(token) {
    return this.getOtherDevices().some((device) => device.connections.cloudToken === token);
  }

  /**
   * Remembering the MAC address helps to find a board that got another address.
   *
   * @param {string} host
   */
  async findMac(host) {
    try {
      const found = this.app.getMacResults().find((/** @type {any} */ result) => result.address === host);
      return normalizeMac(found?.mac ?? await this.homey.arp.getMAC(host));
    } catch {
      return null;
    }
  }

  isLocalComplete() {
    return this.tiles.size === this.tilesX * this.tilesY;
  }

  /** @param {{ token: string }} data */
  async connectCloud({ token }) {
    const cloudToken = String(token ?? '').trim();
    if (!cloudToken) throw new VestaboardError(ErrorCode.INVALID_TOKEN, 'No token entered');
    const { grid } = await new CloudTransport({ token: cloudToken }).read();
    const found = grid ? detectGeometry(grid.length, grid[0].length) : null;
    if (found) {
      const isRight = found.model === this.model
        && (this.model !== 'note-array' || this.tiles.size === 0
          || (found.tilesX === this.tilesX && found.tilesY === this.tilesY));
      if (!isRight) throw this.getWrongModelError(found);
      this.tilesX = found.tilesX;
      this.tilesY = found.tilesY;
    }
    if (this.isTokenUsed(cloudToken)) {
      throw new VestaboardError(ErrorCode.ALREADY_PAIRED, 'This token is already in use');
    }
    this.cloudToken = cloudToken;
    this.isLayoutKnown = found !== null;
    this.saveDraft();
    return { grid, isLayoutKnown: this.isLayoutKnown, ...this.getLayout() };
  }

  /** @param {import('../models').Geometry} found */
  getWrongModelError(found) {
    const { rows, cols } = this.geometry;
    return new VestaboardError(ErrorCode.WRONG_MODEL, `Expected ${this.model}, found ${found.model}`, {
      tokens: { expected: `${cols} × ${rows}`, actual: `${found.cols} × ${found.rows}` },
    });
  }

  /** @param {{ connection: 'local'|'cloud' }} data */
  async forget({ connection }) {
    if (connection === 'cloud') this.cloudToken = null;
    else this.tiles.clear();
    this.saveDraft();
    return this.getContext();
  }

  /**
   * Write on the board that is being repaired.
   *
   * @param {{ grid: number[][], duration?: number }} data The duration is in seconds.
   */
  async showGrid({ grid, duration = 0 }) {
    if (!this.device) throw new VestaboardError(ErrorCode.NOT_CONFIGURED, 'There is no board yet');
    return { outcome: await this.device.showGrid(grid, { duration: duration > 0 ? duration * 1000 : undefined }) };
  }

  /** Forget the board that wasn't added. */
  async restart() {
    this.cloudToken = null;
    this.tiles.clear();
    this.tilesX = 1;
    this.tilesY = 1;
    this.isLayoutKnown = false;
    this.newKeys = [];
    this.isResumed = false;
    this.driver.draft = null;
    return this.getContext();
  }

  /**
   * @param {{ name?: string, boardColor?: string, specialFlap?: string, connection?: 'local'|'cloud' }} data
   */
  async finish({
    name, boardColor, specialFlap, connection,
  }) {
    // A part of the Notes is of no use without the others
    const hasLocal = this.tiles.size > 0 && this.isLocalComplete();
    if (!hasLocal && !this.cloudToken) throw new VestaboardError(ErrorCode.NOT_CONFIGURED, 'No connection yet');
    // The cloud doesn't tell the size of a board without a message
    if (this.model === 'note-array') this.checkLayout(this.tilesX, this.tilesY);
    const preferred = (connection === 'cloud' && this.cloudToken) || !hasLocal ? 'cloud' : 'local';
    const store = {
      cloudToken: this.cloudToken,
      tiles: hasLocal ? Array.from(this.tiles.values()) : [],
      tilesX: this.tilesX,
      tilesY: this.tilesY,
    };

    if (this.device) {
      await this.device.setSettings({ connection: preferred });
      this.device.config = { ...this.device.config, connection: preferred };
      await this.device.updateConnections(store);
      return null;
    }
    return {
      name: String(name ?? '').trim() || (await this.getContext()).name,
      data: { id: `vestaboard-${randomUUID()}` },
      store,
      settings: {
        connection: preferred,
        board_color: boardColor === 'white' ? 'white' : 'black',
        ...(this.model === 'flagship' && { special_flap: specialFlap === 'heart' ? 'heart' : 'degree' }),
      },
    };
  }

}

module.exports = { PairingFlow };
