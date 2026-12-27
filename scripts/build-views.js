'use strict';

/**
 * Build the views from src/. Every view becomes a single HTML file, with all
 * scripts and styles inside: Homey doesn't reliably load separate files in the
 * views for pairing and settings.
 *
 * Usage: node scripts/build-views.js [--check]
 *   --check only tells whether the views are up to date.
 */
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

/** Parts of the library that work in a browser as well. */
const LIBRARY = ['errors', 'characters', 'emoji', 'grid', 'layout', 'models', 'render/theme'];

/** Views and the places they end up in. */
const VIEWS = {
  'src/pair/index.html': [
    '.homeycompose/drivers/pair/connect/index.html',
    '.homeycompose/drivers/repair/connect/index.html',
  ],
  'src/widget/index.html': ['widgets/board/public/index.html'],
  'src/settings/index.html': ['settings/index.html'],
};

const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

/** Combine the library into one script that defines `VB`. */
function bundleLibrary() {
  const modules = LIBRARY.map((name) => {
    const source = read(`lib/${name}.js`).replace(/^'use strict';\n+/, '');
    return `  ${JSON.stringify(path.basename(name))}: (module, exports, require) => {\n${source}  },`;
  });
  return `const VB = (() => {
  'use strict';
  const cache = {};
  const load = (path) => {
    const name = path.split('/').pop();
    if (!cache[name]) {
      const module = { exports: {} };
      cache[name] = module;
      modules[name](module, module.exports, load);
    }
    return cache[name].exports;
  };
  const modules = {
${modules.join('\n')}
  };
  return Object.assign({}, ...Object.keys(modules).map(load));
})();`;
}

/** @param {string} source */
function buildView(source) {
  return read(source)
    .replace(/^.*<!-- style: (\S+) -->.*$/gm, (line, file) => `<style>\n${read(file).trim()}\n</style>`)
    .replace(/^.*<!-- scripts: (.+?) -->.*$/gm, (line, files) => {
      const scripts = files.split(' ').map((file) => (file === 'library' ? bundleLibrary() : read(file).trim()));
      // One function around all of them, as a view can be loaded more than once.
      // A closing tag in a script would end it too early.
      const script = `(() => {\n${scripts.join('\n\n')}\n})();`.replace(/<\/script/gi, '<\\/script');
      return `<script>\n${script}\n</script>`;
    });
}

function main() {
  const isCheck = process.argv.includes('--check');
  const outdated = [];
  for (const [source, targets] of Object.entries(VIEWS)) {
    const html = buildView(source);
    for (const target of targets) {
      const file = path.join(ROOT, target);
      if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === html) continue;
      outdated.push(target);
      if (isCheck) continue;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, html);
    }
  }
  if (isCheck && outdated.length > 0) {
    console.error(`Out of date, run "npm run build": ${outdated.join(', ')}`);
    process.exitCode = 1;
    return;
  }
  console.log(outdated.length > 0 ? `Built ${outdated.join(', ')}` : 'All views are up to date');
}

if (require.main === module) main();

module.exports = { bundleLibrary };
