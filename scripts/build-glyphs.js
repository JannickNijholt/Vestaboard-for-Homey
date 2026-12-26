'use strict';

/**
 * Draw all characters of a Vestaboard for lib/render/board-image.js, so Homey
 * can make images without a font or a graphics library.
 *
 * Needs Playwright with Chromium, and the Inter font (SIL Open Font License).
 */
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { chromium } = require('playwright');
const { CHAR_BY_CODE, SPECIAL } = require('../lib/characters');
const { SIZES } = require('../lib/render/theme');

const FONT = process.env.INTER_FONT || '/usr/share/fonts/opentype/inter/Inter-Medium.otf';
const OUTPUT = path.join(__dirname, '..', 'lib', 'render', 'glyphs.json');

async function main() {
  const glyphs = Object.entries(CHAR_BY_CODE)
    .filter(([code]) => code !== '0')
    .map(([code, char]) => ({ name: code, char }));
  glyphs.push({ name: String(SPECIAL), char: '°' }, { name: 'heart', char: 'heart' });

  const browser = await chromium.launch();
  const page = await browser.newPage();
  const font = fs.readFileSync(FONT).toString('base64');
  const { flapWidth: width, flapHeight: height } = SIZES;
  const pixels = await page.evaluate(async (input) => {
    const face = new FontFace('Board', `url(data:font/otf;base64,${input.font})`);
    await face.load();
    document.fonts.add(face);
    const canvas = document.createElement('canvas');
    canvas.width = input.width;
    canvas.height = input.height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    return input.glyphs.flatMap(({ char }) => {
      context.clearRect(0, 0, input.width, input.height);
      context.fillStyle = '#fff';
      if (char === 'heart') {
        context.save();
        context.translate(input.width / 2, input.height / 2 + 1);
        context.scale(1.02, 1.02);
        context.beginPath();
        context.moveTo(0, 10);
        context.bezierCurveTo(-13, 0, -11, -10, -5, -10);
        context.bezierCurveTo(-2, -10, 0, -8, 0, -5.5);
        context.bezierCurveTo(0, -8, 2, -10, 5, -10);
        context.bezierCurveTo(11, -10, 13, 0, 0, 10);
        context.fill();
        context.restore();
      } else {
        context.font = '33px Board';
        context.textAlign = 'center';
        // Same baseline for all, with the capitals in the middle
        const capital = context.measureText('H');
        const wide = context.measureText(char).width;
        const scale = Math.min(1, (input.width - 1) / wide);
        context.save();
        context.translate(input.width / 2, (input.height + capital.actualBoundingBoxAscent) / 2);
        context.scale(scale, 1);
        context.fillText(char, 0, 0);
        context.restore();
      }
      const { data } = context.getImageData(0, 0, input.width, input.height);
      return Array.from({ length: input.width * input.height }, (_, i) => Math.round(data[i * 4 + 3] / 17));
    });
  }, {
    font, width, height, glyphs,
  });
  await browser.close();

  const packed = Buffer.alloc(Math.ceil(pixels.length / 2));
  pixels.forEach((value, index) => {
    packed[index >> 1] |= index & 1 ? value : value << 4;
  });
  const atlas = {
    width,
    height,
    names: glyphs.map(({ name }) => name),
    data: zlib.deflateSync(packed, { level: 9 }).toString('base64'),
  };
  fs.writeFileSync(OUTPUT, `${JSON.stringify(atlas, null, 2)}\n`);
  console.log(`${glyphs.length} characters, ${fs.statSync(OUTPUT).size} bytes`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
