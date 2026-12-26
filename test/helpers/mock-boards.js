'use strict';

/**
 * Stand-ins for a Vestaboard on the local network and for the Vestaboard cloud.
 * They follow the documentation, and what the real cloud answers to requests
 * without a valid token.
 */
const http = require('node:http');
const { createGrid } = require('../../lib/grid');
const { isValidCode } = require('../../lib/characters');

/** @param {http.IncomingMessage} request */
async function readBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

class MockServer {

  constructor() {
    this.requests = [];
    this.port = 0;
    /** @type {((request: any) => { status: number, body?: any, headers?: any, hang?: boolean }|undefined)|null} */
    this.intercept = null;
  }

  async start(port = this.port) {
    this.server = http.createServer(async (request, response) => {
      const text = await readBody(request);
      let json;
      try {
        json = text ? JSON.parse(text) : undefined;
      } catch {
        json = undefined;
      }
      const call = {
        method: request.method, path: request.url, headers: request.headers, json, text,
      };
      this.requests.push(call);
      const result = this.intercept?.(call) ?? this.handle(call);
      if (result.hang) return;
      const isText = typeof result.body === 'string';
      response.writeHead(result.status, {
        'Content-Type': isText ? 'text/plain' : 'application/json', ...this.headers, ...result.headers,
      });
      response.end(isText ? result.body : JSON.stringify(result.body ?? {}));
    });
    await new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(port, '127.0.0.1', () => resolve(undefined));
    });
    this.port = this.server.address().port;
    return this;
  }

  async stop() {
    const { server } = this;
    if (!server) return;
    this.server = null;
    server.closeAllConnections();
    await new Promise((resolve) => {
      server.close(resolve);
    });
  }

  get host() {
    return `127.0.0.1:${this.port}`;
  }

  writes() {
    return this.requests.filter(({ method, path }) => method === 'POST' && (path === '/' || path === '/local-api/message'));
  }

}

class MockLocalBoard extends MockServer {

  constructor({
    rows = 6, cols = 22, key = 'local-key', enablementToken = 'enablement-token', version = '2.4.1',
  } = {}) {
    super();
    this.rows = rows;
    this.cols = cols;
    this.key = key;
    this.enablementToken = enablementToken;
    this.headers = { Server: `Vestaboard/${version}` };
    /** What the board shows, in the codes of the Local API. */
    this.grid = createGrid(rows, cols);
    this.lastAnimation = null;
  }

  handle({ method, path, headers, json }) {
    if (path === '/local-api/enablement' && method === 'POST') {
      if (headers['x-vestaboard-local-api-enablement-token'] !== this.enablementToken) {
        return { status: 401, body: 'Invalid enablement token' };
      }
      return { status: 200, body: { message: 'Local API enabled', apiKey: this.key } };
    }
    if (path !== '/local-api/message') return { status: 404, body: 'Not found' };
    if (headers['x-vestaboard-local-api-key'] !== this.key) return { status: 401, body: 'Invalid API key' };
    if (method === 'GET') return { status: 200, body: { message: this.grid } };

    const characters = Array.isArray(json) ? json : json?.characters;
    const isValid = Array.isArray(characters)
      && characters.length === this.rows
      && characters.every((row) => row.length === this.cols
        && row.every((code) => isValidCode(code) && code !== 71));
    if (!isValid) return { status: 400, body: { message: 'Invalid characters' } };
    this.grid = characters;
    this.lastAnimation = Array.isArray(json) ? null : { ...json, characters: undefined };
    return { status: 201, body: { message: 'Message sent' } };
  }

}

class MockCloud extends MockServer {

  constructor() {
    super();
    /** @type {Map<string, any>} */
    this.boards = new Map();
    this.nextId = 1;
  }

  addBoard(token, { rows = 6, cols = 22, ...rest } = {}) {
    const board = {
      rows,
      cols,
      grid: createGrid(rows, cols),
      id: 'initial',
      transition: { transition: 'classic', transitionSpeed: 'gentle' },
      muted: false,
      ...rest,
    };
    this.boards.set(token, board);
    return board;
  }

  get url() {
    return `http://127.0.0.1:${this.port}`;
  }

  handle({ method, path, headers, json }) {
    const token = headers['x-vestaboard-token'];
    if (!token) return { status: 401, body: { status: 'error', message: 'Missing API Key' } };
    const board = this.boards.get(token);
    if (!board) return { status: 403, body: { status: 'error', message: 'Invalid API Key' } };

    if (path === '/' && method === 'GET') {
      return {
        status: 200,
        body: { currentMessage: board.grid ? { layout: JSON.stringify(board.grid), id: board.id } : null },
      };
    }
    if (path === '/' && method === 'POST') {
      const { characters, forced } = json ?? {};
      const isValid = Array.isArray(characters)
        && characters.length === board.rows
        && characters.every((row) => row.length === board.cols && row.every(isValidCode));
      if (!isValid) return { status: 400, body: { status: 'error', message: 'Invalid characters' } };
      if (characters.flat().every((code) => code === 0)) {
        return { status: 400, body: { status: 'error', message: 'Message cannot be blank' } };
      }
      if (board.muted && !forced) {
        return {
          status: 423,
          body: { status: 'error', message: 'This Vestaboard\'s installables are paused.', type: 'SubscriptionMuted' },
        };
      }
      board.grid = characters;
      board.id = `message-${this.nextId++}`;
      board.shownWith = { ...board.transition };
      return { status: 200, body: { status: 'ok', id: board.id, created: 1700000000000 } };
    }
    if (path === '/transition' && method === 'GET') return { status: 200, body: board.transition };
    if (path === '/transition' && method === 'PUT') {
      board.transition = { transition: json.transition, transitionSpeed: json.transitionSpeed };
      return { status: 200, body: board.transition };
    }
    if (path === '/mute' && method === 'PUT') {
      board.muted = true;
      return { status: 200, body: { muted: true, duration: json.duration, mutedUntil: '2030-01-01T00:00:00.000Z' } };
    }
    if (path === '/mute' && method === 'DELETE') {
      board.muted = false;
      return { status: 200, body: { muted: false } };
    }
    return { status: 404, body: { status: 'error', message: 'Not found' } };
  }

}

module.exports = { MockLocalBoard, MockCloud };
