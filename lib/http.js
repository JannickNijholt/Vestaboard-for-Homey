'use strict';

const http = require('node:http');
const https = require('node:https');
const { ErrorCode, VestaboardError } = require('./errors');

const MAX_RESPONSE_BYTES = 1024 * 1024;

/** Errors that occur before a connection exists, so nothing has been sent. */
const NOT_SENT = new Set([
  'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'EHOSTDOWN', 'ENETDOWN', 'ENOTFOUND', 'EAI_AGAIN', 'EADDRNOTAVAIL',
]);

/**
 * @typedef {object} HttpResponse
 * @property {number} status
 * @property {Record<string, string|string[]|undefined>} headers
 * @property {string} text
 */

/**
 * @typedef {object} HttpOptions
 * @property {string} [method]
 * @property {Record<string, string>} [headers]
 * @property {any} [json] Body, sent as JSON.
 * @property {number} [timeout] For the whole request, in milliseconds.
 * @property {number} [connectTimeout] For setting up the connection.
 */

/** @typedef {(url: string, options?: HttpOptions) => Promise<HttpResponse>} HttpRequest */

/**
 * Make one HTTP request. Unlike `fetch` this tells whether a failed request may
 * have reached the other side, which decides whether it is safe to try again.
 *
 * @type {HttpRequest}
 */
function request(url, {
  method = 'GET', headers = {}, json, timeout = 10000, connectTimeout = timeout,
} = {}) {
  const target = new URL(url);
  const client = target.protocol === 'https:' ? https : http;
  const body = json === undefined ? undefined : Buffer.from(JSON.stringify(json));

  return new Promise((resolve, reject) => {
    let connected = false;
    /** @type {NodeJS.Timeout[]} */
    const timers = [];

    /** @param {VestaboardError} error */
    const fail = (error) => {
      timers.forEach(clearTimeout);
      reject(error);
      clientRequest.destroy();
    };

    const clientRequest = client.request(target, {
      method,
      headers: {
        Accept: 'application/json',
        ...headers,
        ...(body && { 'Content-Type': 'application/json', 'Content-Length': String(body.length) }),
      },
      // The web server of a Vestaboard only listens on IPv4
      family: target.protocol === 'http:' ? 4 : undefined,
      agent: false,
    });

    timers.push(setTimeout(() => {
      fail(new VestaboardError(ErrorCode.TIMEOUT, `No answer from ${target.host} within ${timeout} ms`, { sent: connected }));
    }, timeout));
    if (connectTimeout < timeout) {
      timers.push(setTimeout(() => {
        if (connected) return;
        fail(new VestaboardError(ErrorCode.TIMEOUT, `No connection to ${target.host} within ${connectTimeout} ms`));
      }, connectTimeout));
    }

    clientRequest.on('socket', (socket) => {
      socket.once(client === https ? 'secureConnect' : 'connect', () => {
        connected = true;
      });
    });

    clientRequest.on('error', (/** @type {NodeJS.ErrnoException} */ error) => {
      const code = error.code === 'ENOTFOUND' || error.code === 'EAI_AGAIN'
        ? ErrorCode.HOST_NOT_FOUND
        : ErrorCode.UNREACHABLE;
      fail(new VestaboardError(code, `${method} ${target.host} failed: ${error.message}`, {
        cause: error,
        sent: connected && !NOT_SENT.has(String(error.code)),
      }));
    });

    clientRequest.on('response', (response) => {
      /** @type {Buffer[]} */
      const chunks = [];
      let size = 0;
      response.on('data', (/** @type {Buffer} */ chunk) => {
        size += chunk.length;
        if (size > MAX_RESPONSE_BYTES) {
          fail(new VestaboardError(ErrorCode.BAD_RESPONSE, `${target.host} sent too much data`, { sent: true }));
          return;
        }
        chunks.push(chunk);
      });
      response.on('error', (error) => {
        fail(new VestaboardError(ErrorCode.UNREACHABLE, `Connection to ${target.host} lost: ${error.message}`, {
          cause: error, sent: true,
        }));
      });
      response.on('end', () => {
        timers.forEach(clearTimeout);
        resolve({
          status: response.statusCode || 0,
          headers: response.headers,
          text: Buffer.concat(chunks).toString('utf8'),
        });
      });
    });

    clientRequest.end(body);
  });
}

/**
 * @param {string} text
 * @returns {any} `undefined` when the text isn't JSON.
 */
function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** @param {number} ms */
function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

module.exports = { request, parseJson, sleep };
