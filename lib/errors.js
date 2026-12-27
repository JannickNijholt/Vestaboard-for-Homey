'use strict';

/**
 * Error codes shared by the transports, the board engine and the user interface.
 * Every code has a translation under `errors.<code>` in the locale files.
 */
const ErrorCode = Object.freeze({
  UNREACHABLE: 'unreachable',
  TIMEOUT: 'timeout',
  HOST_NOT_FOUND: 'host_not_found',
  INVALID_KEY: 'invalid_key',
  INVALID_TOKEN: 'invalid_token',
  NO_PAIRED_BOARD: 'no_paired_board',
  NOT_A_VESTABOARD: 'not_a_vestaboard',
  MUTED: 'muted',
  RATE_LIMITED: 'rate_limited',
  REJECTED: 'rejected',
  SERVER_ERROR: 'server_error',
  BAD_RESPONSE: 'bad_response',
  WRONG_SIZE: 'wrong_size',
  WRONG_MODEL: 'wrong_model',
  INVALID_VBML: 'invalid_vbml',
  CLOUD_REQUIRED: 'cloud_required',
  LOCAL_REQUIRED: 'local_required',
  NOT_CONFIGURED: 'not_configured',
  ALREADY_PAIRED: 'already_paired',
  DESIGN_NOT_FOUND: 'design_not_found',
  DESIGN_WRONG_SIZE: 'design_wrong_size',
  NAME_REQUIRED: 'name_required',
  NAME_TAKEN: 'name_taken',
  TOO_MANY_DESIGNS: 'too_many_designs',
  INVALID_ADDRESS: 'invalid_address',
  INVALID_TIME: 'invalid_time',
  BOARD_NOT_FOUND: 'board_not_found',
});

/**
 * Codes for which the other connection of a board is worth a try.
 *
 * @type {Set<string>}
 */
const CONNECTIVITY_CODES = new Set([
  ErrorCode.UNREACHABLE,
  ErrorCode.TIMEOUT,
  ErrorCode.HOST_NOT_FOUND,
  ErrorCode.NOT_A_VESTABOARD,
  ErrorCode.SERVER_ERROR,
  ErrorCode.BAD_RESPONSE,
]);

/**
 * Codes that only the user can fix, by entering new credentials.
 *
 * @type {Set<string>}
 */
const CREDENTIAL_CODES = new Set([
  ErrorCode.INVALID_KEY,
  ErrorCode.INVALID_TOKEN,
  ErrorCode.NO_PAIRED_BOARD,
  ErrorCode.NOT_CONFIGURED,
]);

class VestaboardError extends Error {

  /**
   * @param {string} code One of {@link ErrorCode}.
   * @param {string} [message] Technical description, for logs.
   * @param {object} [details]
   * @param {Record<string, string|number>} [details.tokens] For the translation.
   * @param {number} [details.status] HTTP status.
   * @param {unknown} [details.cause]
   * @param {boolean} [details.sent] Whether the request may have reached the board.
   * @param {number} [details.retryAfter] Milliseconds to wait before trying again.
   */
  constructor(code, message, details = {}) {
    super(message || code);
    this.name = 'VestaboardError';
    this.code = code;
    this.tokens = details.tokens || {};
    this.status = details.status;
    this.sent = details.sent ?? false;
    this.retryAfter = details.retryAfter;
    if (details.cause !== undefined) this.cause = details.cause;
  }

  get isConnectivity() {
    return CONNECTIVITY_CODES.has(this.code);
  }

  get isCredentials() {
    return CREDENTIAL_CODES.has(this.code);
  }

}

/**
 * Turn any error into a sentence for the user, in their language.
 *
 * @param {{ __: (key: string, tokens?: object) => string }} homey
 * @param {any} error
 * @returns {string}
 */
function translateError(homey, error) {
  if (error instanceof VestaboardError || (error && error.name === 'VestaboardError')) {
    const key = `errors.${error.code}`;
    const text = homey.__(key, error.tokens);
    if (text && text !== key) return text;
  }
  return (error && error.message) || String(error);
}

module.exports = { ErrorCode, VestaboardError, translateError };
