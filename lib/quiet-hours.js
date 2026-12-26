'use strict';

const MINUTE = 60 * 1000;
const DAY_MINUTES = 24 * 60;

/**
 * @param {string} time Such as `22:30`.
 * @returns {number|null} Minutes since midnight.
 */
function parseTime(time) {
  const match = /^\s*(\d{1,2})[:.](\d{2})\s*$/.exec(String(time ?? ''));
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  return hours < 24 && minutes < 60 ? hours * 60 + minutes : null;
}

/**
 * @param {number} now
 * @param {string|undefined} timezone
 * @returns {number} Minutes since midnight in that time zone, with a fraction.
 */
function minutesOfDay(now, timezone) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(now));
  /** @param {string} type */
  const read = (type) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return read('hour') * 60 + read('minute') + read('second') / 60;
}

/**
 * @param {object} options
 * @param {string} options.start
 * @param {string} options.end
 * @param {string} [options.timezone]
 * @param {number} options.now
 * @returns {number|null} When the current quiet hours end, or `null` outside of them.
 */
function quietUntil({
  start, end, timezone, now,
}) {
  const from = parseTime(start);
  const until = parseTime(end);
  if (from === null || until === null || from === until) return null;
  const current = minutesOfDay(now, timezone);
  const isQuiet = from < until
    ? current >= from && current < until
    : current >= from || current < until;
  if (!isQuiet) return null;
  const left = (until - current + DAY_MINUTES) % DAY_MINUTES;
  return now + Math.ceil(left * MINUTE);
}

module.exports = { parseTime, quietUntil };
