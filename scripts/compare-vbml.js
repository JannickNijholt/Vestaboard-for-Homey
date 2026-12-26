'use strict';

/**
 * Compare our own VBML composer with the public one of Vestaboard, by sending
 * random messages to both. Needs internet, so it isn't part of the test suite.
 *
 * Usage: npm run test:oracle [-- <number of messages> [<seed>]]
 */
const { gridsEqual } = require('../lib/grid');
const { gridToLines } = require('../lib/characters');
const { composeVbml } = require('../lib/vbml');

const ENDPOINT = 'https://cloud.vestaboard.com/vbml/compose';
const PARALLEL = 6;

const count = Number(process.argv[2] || 120);
let seed = Number(process.argv[3] || 1);

/** Repeatable random numbers (mulberry32). */
function random() {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

const integer = (min, max) => min + Math.floor(random() * (max - min + 1));
const pick = (list) => list[integer(0, list.length - 1)];

const WORDS = ['hello', 'a', 'to', 'world!', 'vestaboard', '{63}', '{64}{65}', '12:30', 'café', '{{name}}', 'extraordinarily', 'x', '&', '"ok"'];
const SIZES = [{ rows: 6, cols: 22 }, { rows: 3, cols: 15 }, { rows: 6, cols: 30 }];

function randomTemplate() {
  let text = '';
  const words = integer(1, 12);
  for (let i = 0; i < words; i++) text += pick(WORDS) + pick([' ', ' ', ' ', ' ', '  ', '\n', '\n\n']);
  // Theirs drops empty lines when the next one starts with a code or a space
  return text.trim().replace(/\n\n+(?=[{\s])/g, '\n');
}

function randomComponent({ rows, cols }) {
  const component = {
    template: randomTemplate(),
    style: {
      justify: pick(['left', 'center', 'right', 'justified']),
      align: pick(['top', 'center', 'bottom', 'justified']),
    },
  };
  // Theirs counts the space at the end of a wrapped line as part of the block,
  // which puts it slightly off centre. So keep lines short enough not to wrap.
  if (component.style.justify === 'justified') {
    component.template = Array.from({ length: integer(1, 3) }, () => pick(['hello x', 'a', '{64} ok', '12:30'])).join('\n');
  } else if (random() < 0.7) {
    component.style.width = integer(1, cols);
    component.style.height = integer(1, rows);
  }
  if (random() < 0.2) component.style.absolutePosition = { x: integer(0, cols - 1), y: integer(0, rows - 1) };
  if (random() < 0.1) {
    component.rawCharacters = Array.from({ length: integer(1, rows) }, () => [pick([0, 63, 66]), pick([1, 2])]);
  }
  return component;
}

async function compare() {
  const size = pick(SIZES);
  const vbml = {
    props: { name: pick(['Ada', 'Grace Hopper', '{66}']) },
    style: { height: size.rows, width: size.cols },
    components: Array.from({ length: integer(1, 4) }, () => randomComponent(size)),
  };
  const response = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(vbml),
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${await response.text()}`);
  const expected = await response.json();
  const actual = composeVbml(vbml, size);
  if (gridsEqual(expected, actual)) return true;
  console.log(`\nDifferent: ${JSON.stringify(vbml)}`);
  console.log(`--- theirs\n${gridToLines(expected)}\n--- ours\n${gridToLines(actual)}`);
  return false;
}

async function main() {
  let same = 0;
  let different = 0;
  for (let done = 0; done < count; done += PARALLEL) {
    const batch = Array.from({ length: Math.min(PARALLEL, count - done) }, compare);
    for (const equal of await Promise.all(batch)) {
      if (equal) same += 1;
      else different += 1;
    }
  }
  console.log(`\n${same} the same, ${different} different`);
  process.exitCode = different ? 1 : 0;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
