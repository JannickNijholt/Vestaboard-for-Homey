'use strict';

const { CHIP } = require('../characters');
const { ErrorCode, VestaboardError } = require('../errors');
const {
  createGrid, gridsEqual, isBlank, isGrid, looksSame, pasteGrid, resolveFilled, sliceGrid,
} = require('../grid');
const { request: httpRequest, parseJson, sleep } = require('../http');
const { createGeometry, detectGeometry } = require('../models');
const { toLocalAnimation } = require('../transitions');

const DEFAULT_PORT = 7000;
const MESSAGE_PATH = '/local-api/message';
const ENABLEMENT_PATH = '/local-api/enablement';
const TIMEOUT = 8000;
const CONNECT_TIMEOUT = 4000;
const RETRY_DELAY = 1000;

/** Earlier messages to recognise on a board that was away. */
const MAX_BEFORE = 5;

/**
 * @typedef {object} Tile One physical board.
 * @property {number} row Position in a Note Array, counted in boards.
 * @property {number} col
 * @property {string} host IP address or hostname, optionally with a port.
 * @property {string} key Local API key.
 * @property {string|null} [mac]
 */

/** @typedef {{ row: number, col: number, host: string, error: VestaboardError }} TileFailure */

/**
 * A part of a Note Array that missed the last message.
 *
 * @typedef {{ row: number, col: number, before: number[][][] }} Missed
 *   `before` is what it may show until it gets the message; empty when we have no idea.
 */

/**
 * @typedef {object} WriteResult
 * @property {string|null} id Message id, only known by the cloud.
 * @property {TileFailure[]} failures Parts of a Note Array that didn't take part.
 * @property {Missed[]} [missed] Pass this on to the next call.
 * @property {'local'|'cloud'} via
 */

/** @typedef {WriteResult & { grid: number[][]|null }} ReadResult */

/**
 * Clean up an address the user typed.
 *
 * @param {string} input Such as `192.168.1.20` or `http://vestaboard.local:7000/`.
 * @returns {string} `host` or `host:port`, or an empty string when it is no address.
 */
function normalizeHost(input) {
  const text = String(input ?? '').trim();
  if (!text) return '';
  try {
    const url = new URL(/^[a-z]+:\/\//i.test(text) ? text : `http://${text}`);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    const port = url.port ? Number(url.port) : DEFAULT_PORT;
    return port === DEFAULT_PORT ? url.hostname : `${url.hostname}:${port}`;
  } catch {
    return '';
  }
}

/** @param {string} host */
function baseUrl(host) {
  return `http://${/:\d+$/.test(host) ? host : `${host}:${DEFAULT_PORT}`}`;
}

/** @param {import('../http').HttpResponse} response */
function readVersion(response) {
  const match = /vestaboard(?:\/([\w.-]+))?/i.exec(String(response.headers.server ?? ''));
  return match ? match[1] || '' : null;
}

/**
 * On a white Vestaboard the Local API means the opposite with 69 and 70.
 *
 * @type {Map<number, number>}
 */
const SWAPPED = new Map([[CHIP.white, CHIP.black], [CHIP.black, CHIP.white]]);

/**
 * Translate between the codes of the Local API and the ones used in this app.
 *
 * @param {number[][]} grid
 * @param {'black'|'white'} boardColor
 */
function convertChips(grid, boardColor) {
  if (boardColor !== 'white') return grid;
  return grid.map((row) => row.map((code) => SWAPPED.get(code) ?? code));
}

/**
 * The Local API of one physical board.
 *
 * @see https://docs.vestaboard.com/docs/local-api/introduction
 */
class LocalBoard {

  /**
   * @param {string} host
   * @param {string} [key]
   * @param {{ request?: import('../http').HttpRequest, retryDelay?: number }} [dependencies]
   */
  constructor(host, key = '', { request = httpRequest, retryDelay = RETRY_DELAY } = {}) {
    this.host = host;
    this.key = key;
    this.request = request;
    this.retryDelay = retryDelay;
  }

  /**
   * @param {string} path
   * @param {import('../http').HttpOptions} [options]
   */
  async call(path, options = {}) {
    const send = () => this.request(`${baseUrl(this.host)}${path}`, {
      timeout: TIMEOUT, connectTimeout: CONNECT_TIMEOUT, ...options,
    });
    try {
      return await send();
    } catch (error) {
      // The small web server on the board refuses connections while it is busy.
      // Only try again when the board can't have seen the first attempt.
      const refused = error instanceof VestaboardError
        && error.code === ErrorCode.UNREACHABLE && !error.sent;
      if (!refused) throw error;
      await sleep(this.retryDelay);
      return send();
    }
  }

  /** @param {import('../http').HttpResponse} response */
  checkStatus(response) {
    const { status, text } = response;
    if (status >= 200 && status < 300) return;
    const detail = (parseJson(text)?.message || text || `HTTP ${status}`).toString().slice(0, 200);
    const message = `${this.host} answered HTTP ${status}: ${detail}`;
    if (status === 401 || status === 403) throw new VestaboardError(ErrorCode.INVALID_KEY, message, { status });
    if (status === 429) throw new VestaboardError(ErrorCode.RATE_LIMITED, message, { status, retryAfter: 15000 });
    if (status >= 500) throw new VestaboardError(ErrorCode.SERVER_ERROR, message, { status, tokens: { status } });
    if (status === 404 || (status >= 300 && status < 400)) {
      throw new VestaboardError(ErrorCode.NOT_A_VESTABOARD, message, { status });
    }
    throw new VestaboardError(ErrorCode.REJECTED, message, { status, tokens: { detail } });
  }

  /**
   * Look for a Vestaboard at this address. Works without a key.
   *
   * @returns {Promise<{ version: string|null }>}
   */
  async probe() {
    const response = await this.call(MESSAGE_PATH);
    const version = readVersion(response);
    const isRefusal = response.status === 401 && /api key/i.test(response.text);
    if (version === null && !isRefusal) {
      throw new VestaboardError(ErrorCode.NOT_A_VESTABOARD, `${this.host} isn't a Vestaboard`);
    }
    return { version: version || null };
  }

  /**
   * Trade the enablement token Vestaboard sent by email for a key.
   *
   * @param {string} token
   * @returns {Promise<string>}
   */
  async enable(token) {
    const response = await this.call(ENABLEMENT_PATH, {
      method: 'POST',
      headers: { 'X-Vestaboard-Local-Api-Enablement-Token': token },
    });
    this.checkStatus(response);
    const key = parseJson(response.text)?.apiKey;
    if (typeof key !== 'string' || !key) {
      throw new VestaboardError(ErrorCode.INVALID_KEY, `${this.host} didn't return a key: ${response.text.slice(0, 200)}`);
    }
    return key;
  }

  /** @returns {Promise<{ grid: number[][], version: string|null }>} */
  async read() {
    const response = await this.call(MESSAGE_PATH, { headers: { 'X-Vestaboard-Local-Api-Key': this.key } });
    this.checkStatus(response);
    const body = parseJson(response.text);
    const grid = Array.isArray(body) ? body : body?.message;
    if (!isGrid(grid)) {
      const isVestaboard = readVersion(response) !== null || body?.message !== undefined;
      throw new VestaboardError(
        isVestaboard ? ErrorCode.BAD_RESPONSE : ErrorCode.NOT_A_VESTABOARD,
        `${this.host} returned no message: ${response.text.slice(0, 200)}`,
      );
    }
    return { grid, version: readVersion(response) || null };
  }

  /**
   * Whether this is on the board. Not when it can't be reached.
   *
   * @param {number[][]} characters
   */
  async shows(characters) {
    try {
      return gridsEqual((await this.read()).grid, characters);
    } catch {
      return false;
    }
  }

  /**
   * @param {number[][]} characters
   * @param {{ strategy?: string, step_interval_ms?: number, step_size?: number }} [animation]
   */
  async write(characters, animation = {}) {
    const response = await this.call(MESSAGE_PATH, {
      method: 'POST',
      headers: { 'X-Vestaboard-Local-Api-Key': this.key },
      json: animation.strategy ? { characters, ...animation } : characters,
    });
    this.checkStatus(response);
  }

}

/**
 * Sends messages straight to one or more boards on the local network. Vestaboard
 * has no single address for a Note Array, so each Note gets its own part.
 */
class LocalTransport {

  /**
   * @param {object} options
   * @param {import('../models').Geometry} options.geometry
   * @param {Tile[]} options.tiles
   * @param {'black'|'white'} [options.boardColor]
   * @param {import('../http').HttpRequest} [options.request]
   * @param {number} [options.retryDelay]
   */
  constructor({ geometry, tiles, boardColor = 'black', request, retryDelay }) {
    this.kind = /** @type {const} */ ('local');
    this.geometry = geometry;
    this.boardColor = boardColor;
    this.tiles = tiles.map((tile) => ({
      ...tile, board: new LocalBoard(tile.host, tile.key, { request, retryDelay }),
    }));
    /** @type {string|null} */
    this.version = null;
  }

  /**
   * Run something on every tile. Fails only when none of them succeeds.
   *
   * @param {(tile: LocalTransport['tiles'][number]) => Promise<void>} action
   * @returns {Promise<TileFailure[]>}
   */
  async forEachTile(action) {
    if (this.tiles.length === 0) {
      throw new VestaboardError(ErrorCode.NOT_CONFIGURED, 'No local boards configured');
    }
    /** @type {TileFailure[]} */
    const failures = [];
    await Promise.all(this.tiles.map(async (tile) => {
      try {
        await action(tile);
      } catch (error) {
        if (!(error instanceof VestaboardError)) throw error;
        failures.push({
          row: tile.row, col: tile.col, host: tile.host, error,
        });
      }
    }));
    if (failures.length === this.tiles.length) {
      // Report what the user can act on, if any of the boards says so
      const failure = failures.find(({ error }) => error.isCredentials) ?? failures[0];
      throw failure.error;
    }
    return failures;
  }

  /**
   * The part of a message that belongs on one tile.
   *
   * @param {number[][]} grid
   * @param {{ row: number, col: number }} tile
   */
  partOf(grid, { row, col }) {
    const { tileRows, tileCols } = this.geometry;
    return sliceGrid(grid, row * tileRows, col * tileCols, tileRows, tileCols);
  }

  /**
   * Read the message. A board that missed its part of the last message gets it
   * now, if it is back and nobody sent another message in the meantime.
   *
   * @param {object} [options]
   * @param {number[][]|null} [options.expected] What the whole board should show.
   * @param {Missed[]} [options.missed] As returned by the previous call.
   * @param {boolean} [options.isSettling] Whether the last message may still be on its way.
   * @returns {Promise<ReadResult>}
   *   Boards that don't answer count as showing what they should.
   */
  async read({ expected = null, missed = [], isSettling = false } = {}) {
    const {
      rows, cols, tileRows, tileCols,
    } = this.geometry;
    /** @type {Map<LocalTransport['tiles'][number], number[][]>} */
    const parts = new Map();
    const failures = await this.forEachTile(async (tile) => {
      const { grid, version } = await tile.board.read();
      if (grid.length !== tileRows || grid[0].length !== tileCols) {
        throw new VestaboardError(ErrorCode.WRONG_MODEL, `${tile.host} is ${grid[0].length}x${grid.length}`, {
          tokens: { expected: `${tileCols} × ${tileRows}`, actual: `${grid[0].length} × ${grid.length}` },
        });
      }
      if (version) this.version = version;
      parts.set(tile, resolveFilled(convertChips(grid, this.boardColor), this.boardColor));
    });

    const remaining = expected && missed.length > 0
      ? await this.catchUp({
        expected, missed, isSettling, parts, failures,
      })
      : [];

    const grid = createGrid(rows, cols);
    for (const tile of this.tiles) {
      const part = parts.get(tile) ?? (expected && this.partOf(expected, tile));
      if (part) pasteGrid(grid, part, tile.row * tileRows, tile.col * tileCols);
    }
    return {
      // The cloud leaves a chip on an empty board
      grid: isBlank(grid, this.boardColor) ? createGrid(rows, cols) : grid,
      id: null,
      failures,
      missed: remaining,
      via: this.kind,
    };
  }

  /**
   * Bring boards that missed the last message up to date.
   *
   * @param {object} options
   * @param {number[][]} options.expected
   * @param {Missed[]} options.missed
   * @param {boolean} options.isSettling
   * @param {Map<LocalTransport['tiles'][number], number[][]>} options.parts What the boards show; updated.
   * @param {TileFailure[]} options.failures Updated as well.
   * @returns {Promise<Missed[]>} The ones that are still behind.
   */
  async catchUp({
    expected, missed, isSettling, parts, failures,
  }) {
    const isSame = (/** @type {number[][]} */ a, /** @type {number[][]} */ b) => looksSame(a, b, this.boardColor);
    const find = (/** @type {LocalTransport['tiles'][number]} */ tile) => missed.find(({ row, col }) => row === tile.row && col === tile.col);
    // When the others show something else, there is a newer message
    const isCurrent = Array.from(parts).every(([tile, part]) => find(tile) || isSame(part, this.partOf(expected, tile)));

    /** @type {Missed[]} */
    const remaining = [];
    await Promise.all(this.tiles.map(async (tile) => {
      const miss = find(tile);
      if (!miss) return;
      const part = parts.get(tile);
      if (!part) {
        remaining.push(miss);
        return;
      }
      if (!isCurrent) {
        if (isSettling) remaining.push(miss);
        return;
      }
      const wanted = this.partOf(expected, tile);
      const { before } = miss;
      const isBehind = !isSame(part, wanted) && (before.length === 0
        || isBlank(part, this.boardColor) || before.some((earlier) => isSame(part, earlier)));
      if (!isBehind) return;
      parts.set(tile, wanted);
      try {
        await tile.board.write(convertChips(wanted, this.boardColor));
      } catch (error) {
        if (!(error instanceof VestaboardError)) throw error;
        remaining.push(miss);
        failures.push({
          row: tile.row, col: tile.col, host: tile.host, error,
        });
      }
    }));
    return remaining;
  }

  /**
   * @param {number[][]} grid
   * @param {{ transition?: string, speed?: string, expected?: number[][]|null, missed?: Missed[] }} [options]
   *   `expected` is what the board should show until now.
   * @returns {Promise<WriteResult>}
   */
  async write(grid, {
    transition, speed, expected = null, missed = [],
  } = {}) {
    const { tileRows, tileCols } = this.geometry;
    const animation = toLocalAnimation(transition, speed, { rows: tileRows, cols: tileCols });
    const message = resolveFilled(grid, this.boardColor);
    const failures = await this.forEachTile(async (tile) => {
      const characters = convertChips(this.partOf(message, tile), this.boardColor);
      try {
        await tile.board.write(characters, animation);
      } catch (error) {
        // Only the answer may have got lost, so have a look at the board
        const isShown = error instanceof VestaboardError && error.sent && await tile.board.shows(characters);
        if (!isShown) throw error;
      }
    });
    return {
      id: null,
      failures,
      missed: failures.map(({ row, col }) => {
        // Even if it seemed to miss the previous message, it may show that one
        const earlier = missed.find((miss) => miss.row === row && miss.col === col)?.before;
        const isKnown = expected !== null && earlier?.length !== 0;
        const before = isKnown ? [...(earlier ?? []), this.partOf(expected, { row, col })] : [];
        // Most likely it still shows the very first one
        if (before.length > MAX_BEFORE) before.splice(1, 1);
        return { row, col, before };
      }),
      via: this.kind,
    };
  }

  destroy() {}

}

/**
 * Connect to a board with whatever the user has: a key, or the enablement token
 * from the email of Vestaboard. The latter is traded for a key.
 *
 * @param {string} host
 * @param {string} credential
 * @param {{ request?: import('../http').HttpRequest, retryDelay?: number }} [dependencies]
 * @returns {Promise<{
 *   key: string,
 *   isNewKey: boolean,
 *   grid: number[][],
 *   version: string|null,
 *   geometry: import('../models').Geometry,
 * }>}
 */
async function connectLocalBoard(host, credential, dependencies = {}) {
  let key = credential.trim();
  let isNewKey = false;
  let result;
  try {
    result = await new LocalBoard(host, key, dependencies).read();
  } catch (error) {
    if (!(error instanceof VestaboardError) || error.code !== ErrorCode.INVALID_KEY) throw error;
    key = await new LocalBoard(host, '', dependencies).enable(key);
    isNewKey = true;
    result = await new LocalBoard(host, key, dependencies).read().catch((readError) => {
      // The key can't be requested twice, so hand it over whatever happens next
      readError.newKey = key;
      throw readError;
    });
  }
  const { grid, version } = result;
  const geometry = detectGeometry(grid.length, grid[0].length);
  if (!geometry) {
    throw new VestaboardError(ErrorCode.BAD_RESPONSE, `Unknown board size ${grid[0].length}x${grid.length}`);
  }
  // One address is always one physical board
  return {
    key,
    isNewKey,
    grid,
    version,
    geometry: geometry.model === 'note-array' ? createGeometry('note') : geometry,
  };
}

module.exports = {
  DEFAULT_PORT,
  LocalBoard,
  LocalTransport,
  connectLocalBoard,
  normalizeHost,
};
