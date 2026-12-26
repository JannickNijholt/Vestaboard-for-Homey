'use strict';

/**
 * Draw the icons and images of the app.
 *
 * Needs Playwright with Chromium, and the Inter font (SIL Open Font License).
 */
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { CHIP } = require('../lib/characters');
const { pasteGrid } = require('../lib/grid');
const { layoutLines } = require('../lib/layout');
const { createGeometry } = require('../lib/models');
const { bundleLibrary } = require('./build-views');

const ROOT = path.join(__dirname, '..');
const read = (/** @type {string} */ file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const write = (/** @type {string} */ file, /** @type {string|Buffer} */ content) => {
  fs.mkdirSync(path.dirname(path.join(ROOT, file)), { recursive: true });
  fs.writeFileSync(path.join(ROOT, file), content);
};

// Icons: lines on a canvas of 960 by 960

const round = (/** @type {number} */ value) => Math.round(value * 10) / 10;

/**
 * A board seen a little from the right.
 *
 * @param {object} options
 * @param {number} options.width
 * @param {number} options.height
 * @param {number} options.depth
 * @param {number} options.stroke
 * @param {number[][]} options.panels Position and size of every panel: x, y, width, height.
 * @param {number} options.rows Flaps per panel.
 * @param {number} options.cols
 * @param {number} options.flap Size of a flap relative to its cell.
 */
function drawBoardIcon({
  width, height, depth, stroke, panels, rows, cols, flap,
}) {
  const slope = 0.12;
  const total = width + depth;
  const startX = (960 - total) / 2;
  const startY = (960 - height - width * slope) / 2 + width * slope;
  /** The front rises to the right, the side goes down again. */
  const front = (/** @type {number} */ x, /** @type {number} */ y) => `${round(startX + x)} ${round(startY + y - x * slope)}`;
  const side = (/** @type {number} */ z, /** @type {number} */ y) => `${round(startX + width + z)} ${round(startY + y - width * slope + z * 0.42)}`;
  const quad = (/** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ w, /** @type {number} */ h) => `M${front(x, y)}L${front(x + w, y)}L${front(x + w, y + h)}L${front(x, y + h)}Z`;

  const outlines = panels.map(([x, y, w, h]) => quad(x, y, w, h));
  const edge = `M${front(width, 0)}L${side(depth, 0)}L${side(depth, height - depth * 0.6)}L${front(width, height)}`;
  const flaps = panels.flatMap(([x, y, w, h]) => {
    const inset = Math.min(w, h) * 0.13;
    const cellWidth = (w - inset * 2) / cols;
    const cellHeight = (h - inset * 2) / rows;
    return Array.from({ length: rows * cols }, (_, index) => {
      const row = Math.floor(index / cols);
      const col = index % cols;
      const flapWidth = cellWidth * flap;
      const flapHeight = cellHeight * flap;
      return quad(
        x + inset + col * cellWidth + (cellWidth - flapWidth) / 2,
        y + inset + row * cellHeight + (cellHeight - flapHeight) / 2,
        flapWidth,
        flapHeight,
      );
    });
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 960">
  <path d="${outlines.join('')}${edge}" fill="none" stroke="#000" stroke-width="${stroke}" stroke-linejoin="round"/>
  <path d="${flaps.join('')}"/>
</svg>
`;
}

const ICONS = {
  // A single flap
  'assets/icon.svg': `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 960">
  <g fill="none" stroke="#000" stroke-width="52" stroke-linejoin="round" stroke-linecap="round">
    <rect x="166" y="26" width="628" height="908" rx="72"/>
    <path d="M166 480h144M650 480h144"/>
  </g>
  <path d="M273 250h112l95 306 95-306h112L540 710H420z"/>
</svg>
`,
  'assets/message.svg': `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 960">
  <rect x="35" y="190" width="890" height="580" rx="60" fill="none" stroke="#000" stroke-width="70"/>
  <path d="M170 325h110v140H170zM340 325h110v140H340zM510 325h110v140H510zM680 325h110v140H680zM170 505h110v140H170zM340 505h110v140H340z"/>
</svg>
`,
  'drivers/flagship/assets/icon.svg': drawBoardIcon({
    width: 850, height: 460, depth: 80, stroke: 28, panels: [[0, 0, 850, 460]], rows: 4, cols: 8, flap: 0.62,
  }),
  'drivers/note/assets/icon.svg': drawBoardIcon({
    width: 840, height: 270, depth: 90, stroke: 30, panels: [[0, 0, 840, 270]], rows: 2, cols: 7, flap: 0.64,
  }),
  'drivers/note-array/assets/icon.svg': drawBoardIcon({
    width: 860,
    height: 480,
    depth: 70,
    stroke: 28,
    panels: [[0, 0, 430, 240], [430, 0, 430, 240], [0, 240, 430, 240], [430, 240, 430, 240]],
    rows: 2,
    cols: 4,
    flap: 0.6,
  }),
};

// Boards with a message

/** @param {string[]} lines */
function compose(lines, /** @type {any} */ geometry) {
  return layoutLines(lines, { ...geometry, justify: 'center', align: 'center' }).grid;
}

const flagship = createGeometry('flagship');
const note = createGeometry('note');
const array = createGeometry('note-array', 2, 2);

/** Bars of colour along both sides. */
function addSides(/** @type {number[][]} */ grid, /** @type {number[]} */ colors) {
  grid.forEach((row, index) => {
    const color = colors[index % colors.length];
    row[0] = color;
    row[1] = color;
    row[row.length - 1] = color;
    row[row.length - 2] = color;
  });
  return grid;
}

const SUNSET = [CHIP.yellow, CHIP.orange, CHIP.orange, CHIP.red, CHIP.violet, CHIP.violet];
const BOARDS = {
  flagship: {
    ...flagship, grid: addSides(compose(['', 'good evening', '', 'lights are on', 'dinner at 7:00', ''], flagship), SUNSET),
  },
  note: {
    ...note, heart: true, grid: compose(['welcome home', '{heart}', 'it is 21 inside'], note),
  },
  array: {
    ...array,
    heart: true,
    boardColor: 'white',
    grid: addSides(compose(['today', '', 'sunny and 24', 'train at 8:12', '', 'have a good one'], array), [CHIP.blue, CHIP.blue, CHIP.green, CHIP.green, CHIP.yellow, CHIP.yellow]),
  },
};

/** The preview may not have text, so it shows a pattern. */
function drawPattern() {
  const { rows, cols } = flagship;
  const grid = Array.from({ length: rows }, () => Array.from({ length: cols }, () => 0));
  const heart = [' xx xx ', 'xxxxxxx', 'xxxxxxx', ' xxxxx ', '  xxx  ', '   x   '];
  const colors = [CHIP.red, CHIP.orange, CHIP.yellow, CHIP.green, CHIP.blue, CHIP.violet];
  heart.forEach((line, row) => Array.from(line).forEach((char, col) => {
    if (char === 'x') pasteGrid(grid, [[colors[row]]], row, col + 7);
  }));
  return grid;
}

// Pages

const FONT = process.env.INTER_FONT || '/usr/share/fonts/opentype/inter/Inter-Medium.otf';

/** @param {string} body */
function createPage(body, /** @type {Record<string, any>} */ boards) {
  return `<!DOCTYPE html><meta charset="utf-8">
<style>
@font-face { font-family: Inter; font-weight: 500; src: url(data:font/otf;base64,${fs.readFileSync(FONT).toString('base64')}); }
* { box-sizing: border-box; }
body { margin: 0; overflow: hidden; }
${read('src/shared/board.css')}
.vb-flap { border-radius: 2px; }
</style>
${body}
<script>
${bundleLibrary()}
${read('src/shared/board.js')}
document.fonts.load('500 20px Inter').then(() => {
  Object.entries(${JSON.stringify(boards)}).forEach(([id, board]) => {
    const view = new BoardView(document.getElementById(id));
    view.setBoard(board);
    view.setGrid(board.grid, { animate: false });
  });
  document.body.dataset.ready = '';
});
</script>`;
}

/** A living room with a Flagship on the wall. */
const ROOM = createPage(`<style>
.room { position: relative; width: 1000px; height: 700px; overflow: hidden; background: radial-gradient(circle at 84% 46%, #f7d9a8 0, #dfae7c 24%, #b87f5c 52%, #8a5a48 100%); }
.wash { position: absolute; inset: 0; background: linear-gradient(180deg, rgba(40, 18, 18, 0.35), transparent 35%); }
.glow { position: absolute; top: 204px; left: 658px; width: 400px; height: 400px; background: radial-gradient(circle, rgba(255, 233, 189, .9), rgba(255, 223, 159, 0) 70%); }
#board { position: absolute; top: 92px; left: 130px; width: 700px; border-radius: 7px; box-shadow: 0 2px 0 rgba(255,255,255,.12) inset, 0 26px 44px rgba(40, 16, 10, 0.5), 0 5px 10px rgba(40, 16, 10, 0.45); }
svg { position: absolute; inset: 0; }
</style>
<div class="room">
  <div class="wash"></div>
  <div class="glow"></div>
  <div id="board"></div>
  <svg viewBox="0 0 1000 700" width="1000" height="700">
    <defs>
      <linearGradient id="wood" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#7a4a2e"/><stop offset="1" stop-color="#4f2d1c"/></linearGradient>
      <linearGradient id="shade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff0cf"/><stop offset="1" stop-color="#ffd58c"/></linearGradient>
      <linearGradient id="pot" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#e9e2d8"/><stop offset="1" stop-color="#b9ab9b"/></linearGradient>
    </defs>
    <rect x="0" y="640" width="1000" height="60" fill="#3b221a"/>
    <ellipse cx="500" cy="664" rx="470" ry="16" fill="#1f100c" opacity=".5"/>
    <rect x="60" y="530" width="880" height="118" rx="6" fill="url(#wood)"/>
    <rect x="60" y="530" width="880" height="9" rx="4" fill="#9c6643"/>
    <path d="M353 541v106M647 541v106" stroke="#3d2215" stroke-width="3"/>
    <path d="M330 582v26M376 582v26M624 582v26M670 582v26" stroke="#d9a878" stroke-width="5" stroke-linecap="round"/>
    <path d="M100 648v26M900 648v26" stroke="#2c1710" stroke-width="12"/>
    <path d="M858 440v84" stroke="#3a2a22" stroke-width="8"/>
    <ellipse cx="858" cy="526" rx="42" ry="8" fill="#3a2a22"/>
    <path d="M818 350h80l28 96H790z" fill="url(#shade)"/>
    <g fill="#33513a">
      <path d="M128 470c-10-70-54-92-88-100 6 52 32 92 82 104z"/>
      <path d="M130 470c-4-84 10-122 46-158 18 58 2 118-38 162z" fill="#44694b"/>
      <path d="M126 474c-28-40-62-48-104-44 22 36 56 54 102 50z" fill="#3d5f44"/>
      <path d="M134 474c20-52 54-70 96-72-10 46-42 74-92 78z" fill="#2b4631"/>
    </g>
    <path d="M94 468h76l-10 64h-56z" fill="url(#pot)"/>
    <g>
      <rect x="470" y="512" width="126" height="18" rx="2" fill="#23415a"/>
      <rect x="480" y="496" width="108" height="16" rx="2" fill="#d8c7ac"/>
      <rect x="474" y="481" width="116" height="15" rx="2" fill="#a8402e"/>
      <path d="M504 455h46v14a12 12 0 0 1-12 12h-22a12 12 0 0 1-12-12z" fill="#efe8dd"/>
      <path d="M550 459h6a7 7 0 0 1 0 14h-7" fill="none" stroke="#efe8dd" stroke-width="4"/>
    </g>
  </svg>
</div>`, { board: BOARDS.flagship });

/** @param {any} board */
const createDriverPage = (board, /** @type {number} */ width) => createPage(`<style>
body { display: flex; align-items: center; justify-content: center; width: 1000px; height: 1000px; background: #fff; }
#board { width: ${width}px; border-radius: 9px; box-shadow: 0 0 0 1px rgba(0,0,0,.08), 0 30px 50px rgba(0,0,0,.22), 0 6px 12px rgba(0,0,0,.18); }
</style><div id="board"></div>`, { board });

/** @param {boolean} isDark */
const createPreviewPage = (isDark) => createPage(`<style>
body { display: flex; align-items: center; justify-content: center; width: 1024px; height: 1024px; background: transparent; }
.card { width: 880px; overflow: hidden; border-radius: 56px; background: ${isDark ? '#2a2a2e' : '#fff'}; box-shadow: 0 24px 60px rgba(0,0,0,${isDark ? 0.5 : 0.18}); }
#board { border-radius: 0; }
.entry { display: flex; gap: 24px; padding: 36px 40px 40px; }
.entry i { height: 76px; border-radius: 38px; background: ${isDark ? '#44444a' : '#e8e8ec'}; }
.entry i:first-child { flex: 1; }
.entry i:last-child { width: 76px; background: #0082fa; }
</style><div class="card"><div id="board"></div><div class="entry"><i></i><i></i></div></div>`, {
  board: { ...flagship, grid: drawPattern() },
});

const IMAGES = [
  { html: ROOM, width: 1000, height: 700, folder: 'assets/images', scales: { small: 0.25, large: 0.5, xlarge: 1 } },
  ...[
    { id: 'flagship', board: BOARDS.flagship, width: 900 },
    { id: 'note', board: BOARDS.note, width: 860 },
    { id: 'note-array', board: BOARDS.array, width: 900 },
  ].map(({ id, board, width }) => ({
    html: createDriverPage(board, width),
    width: 1000,
    height: 1000,
    folder: `drivers/${id}/assets/images`,
    scales: { small: 0.075, large: 0.5, xlarge: 1 },
  })),
];

async function main() {
  for (const [file, svg] of Object.entries(ICONS)) write(file, svg);

  const browser = await chromium.launch();
  for (const {
    html, width, height, folder, scales,
  } of IMAGES) {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 2 });
    await page.setContent(html);
    await page.waitForSelector('[data-ready]');
    const source = (await page.screenshot()).toString('base64');
    for (const [name, scale] of Object.entries(scales)) {
      // Scaled down from a large picture, which keeps small ones sharp
      const data = await page.evaluate(async ([image, targetWidth, targetHeight]) => {
        const picture = new Image();
        picture.src = `data:image/png;base64,${image}`;
        await picture.decode();
        const bitmap = await createImageBitmap(picture, {
          resizeWidth: Number(targetWidth), resizeHeight: Number(targetHeight), resizeQuality: 'high',
        });
        const canvas = document.createElement('canvas');
        canvas.width = Number(targetWidth);
        canvas.height = Number(targetHeight);
        /** @type {any} */ (canvas.getContext('2d')).drawImage(bitmap, 0, 0);
        return canvas.toDataURL('image/png').split(',')[1];
      }, [source, Math.round(width * scale), Math.round(height * scale)]);
      write(`${folder}/${name}.png`, Buffer.from(data, 'base64'));
    }
    await page.close();
  }

  for (const isDark of [false, true]) {
    const page = await browser.newPage({ viewport: { width: 1024, height: 1024 } });
    await page.setContent(createPreviewPage(isDark));
    await page.waitForSelector('[data-ready]');
    write(`widgets/board/preview-${isDark ? 'dark' : 'light'}.png`, await page.screenshot({ omitBackground: true }));
    await page.close();
  }
  await browser.close();
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
