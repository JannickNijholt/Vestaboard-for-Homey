'use strict';

const { createGeometry } = require('../models');
const { CloudTransport } = require('../transports/cloud');
const { FallbackTransport } = require('../transports/fallback');
const { LocalTransport } = require('../transports/local');
const { ErrorCode, VestaboardError } = require('../errors');

/**
 * How to reach a board. Kept in the store of a device and not in its settings,
 * as keys and tokens are secret.
 *
 * @typedef {object} Connections
 * @property {string|null} cloudToken
 * @property {import('../transports/local').Tile[]} tiles Local boards: one, or all Notes of an array.
 * @property {number} tilesX Notes next to each other.
 * @property {number} tilesY Notes on top of each other.
 */

/**
 * Settings of a device, ready to use.
 *
 * @typedef {object} BoardConfig
 * @property {'local'|'cloud'} connection
 * @property {boolean} fallback
 * @property {'black'|'white'} boardColor
 * @property {boolean} heart Whether flap 62 shows a heart.
 * @property {import('../layout').Justify} justify
 * @property {import('../layout').Align} align
 * @property {string|undefined} transition
 * @property {string|undefined} speed
 * @property {{ start: string, end: string }|null} quietHours
 * @property {boolean} forced
 * @property {{ local: number, cloud: number }} pollInterval In milliseconds.
 */

/**
 * @param {Record<string, any>} settings
 * @param {string} model
 * @returns {BoardConfig}
 */
function readConfig(settings, model) {
  const seconds = (/** @type {any} */ value, /** @type {number} */ fallback, /** @type {number} */ min) => (
    1000 * Math.max(min, Number.isFinite(Number(value)) && value !== null ? Number(value) : fallback)
  );
  return {
    connection: settings.connection === 'cloud' ? 'cloud' : 'local',
    fallback: settings.fallback !== false,
    boardColor: settings.board_color === 'white' ? 'white' : 'black',
    // Every Note has a heart; on a Flagship it depends on its age
    heart: model !== 'flagship' || settings.special_flap === 'heart',
    justify: settings.justify ?? 'center',
    align: settings.align ?? 'center',
    transition: settings.transition && settings.transition !== 'board' ? settings.transition : undefined,
    speed: settings.transition_speed ?? 'gentle',
    quietHours: settings.quiet_enabled
      ? { start: settings.quiet_start, end: settings.quiet_end }
      : null,
    forced: settings.override_vestaboard === true,
    pollInterval: {
      local: seconds(settings.poll_interval_local, 15, 5),
      cloud: seconds(settings.poll_interval_cloud, 60, 15),
    },
  };
}

/**
 * @param {string} model
 * @param {{ tilesX?: number, tilesY?: number }} connections
 */
function readGeometry(model, { tilesX = 1, tilesY = 1 }) {
  return createGeometry(/** @type {any} */ (model), tilesX, tilesY);
}

/**
 * @param {object} options
 * @param {string} options.model
 * @param {Connections} options.connections
 * @param {BoardConfig} options.config
 * @param {import('../transports/cloud').CloudMemory} [options.cloudMemory]
 * @param {() => void} [options.onCloudMemory]
 * @param {(...args: any[]) => void} [options.log]
 */
function createTransport({
  model, connections, config, cloudMemory, onCloudMemory, log,
}) {
  const { boardColor } = config;
  const { cloudToken, tiles } = connections;
  const local = tiles.length > 0
    ? new LocalTransport({ geometry: readGeometry(model, connections), tiles, boardColor })
    : null;
  const isCloudUsed = cloudToken && (config.connection === 'cloud' || config.fallback || !local);
  const cloud = isCloudUsed ? new CloudTransport({
    token: cloudToken, boardColor, memory: cloudMemory, onMemory: onCloudMemory, log,
  }) : null;

  const [primary, secondary] = config.connection === 'cloud' ? [cloud, local] : [local, cloud];
  if (primary && secondary && config.fallback) return new FallbackTransport({ primary, secondary, log });
  const transport = primary ?? secondary;
  if (!transport) throw new VestaboardError(ErrorCode.NOT_CONFIGURED, 'No connection configured');
  return transport;
}

/**
 * @param {any} transport
 * @returns {CloudTransport|null} The part that uses the cloud, if any.
 */
function findCloud(transport) {
  const candidates = transport instanceof FallbackTransport ? [transport.primary, transport.secondary] : [transport];
  return candidates.find((candidate) => candidate instanceof CloudTransport) ?? null;
}

module.exports = {
  readConfig, readGeometry, createTransport, findCloud,
};
