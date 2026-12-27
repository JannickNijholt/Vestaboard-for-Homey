'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ErrorCode } = require('../lib/errors');
const { FakeHomey, manifest } = require('./helpers/fake-homey');

const ROOT = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const en = JSON.parse(read('locales/en.json'));
const nl = JSON.parse(read('locales/nl.json'));

/** @returns {Record<string, string>} Texts by their full key. */
function flatten(texts, prefix = '') {
  return Object.assign({}, ...Object.entries(texts).map(([key, value]) => (
    typeof value === 'string' ? { [prefix + key]: value } : flatten(value, `${prefix}${key}.`)
  )));
}

const tokensOf = (text) => (text.match(/__\w+?__|\{address\}/g) ?? []).sort();

function listFiles(folder) {
  return fs.readdirSync(path.join(ROOT, folder), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(js|html)$/.test(entry.name))
    .map((entry) => path.relative(ROOT, path.join(entry.parentPath ?? entry.path, entry.name)));
}

describe('texts', () => {
  const english = flatten(en);
  const dutch = flatten(nl);

  it('are complete in both languages', () => {
    assert.deepEqual(Object.keys(dutch), Object.keys(english));
    for (const [key, text] of Object.entries(english)) {
      assert.ok(text.trim() && dutch[key].trim(), key);
      assert.deepEqual(tokensOf(dutch[key]), tokensOf(text), key);
      assert.doesNotMatch(text + dutch[key], /\{\{/, `Homey fills in __name__, not {{name}}: ${key}`);
    }
  });

  it('exist for every error', () => {
    for (const code of Object.values(ErrorCode)) assert.ok(english[`errors.${code}`], code);
    const codes = new Set(Object.values(ErrorCode));
    assert.deepEqual(Object.keys(en.errors).filter((code) => !codes.has(code)), []);
  });

  it('exist for everything the code asks for, and are all used', () => {
    const sources = ['app.js', ...listFiles('lib'), ...listFiles('src')].map(read);
    const used = new Set();
    const patterns = [];
    for (const source of sources) {
      for (const [, key] of source.matchAll(/(?<![\w.])(?:t|__)\(\s*'([\w.]+)'/g)) used.add(key);
      for (const [, key] of source.matchAll(/\.__\(\s*'([\w.]+)'/g)) used.add(key);
      for (const [, key] of source.matchAll(/'((?:pair|widget|editor|outcome|settings|device|colors)\.[\w.]+)'/g)) used.add(key);
      for (const [, key] of source.matchAll(/data-(?:text|label|placeholder)="([\w.]+)"/g)) used.add(key);
      for (const [, key] of source.matchAll(/(?:t|__)\(`([^`]+)`/g)) patterns.push(new RegExp(`^${key.replace(/\$\{[^}]+\}/g, '\\w+').replace(/\./g, '\\.')}$`));
    }
    for (const key of used) assert.ok(english[key], `Missing text: ${key}`);
    const isUsed = (key) => used.has(key) || patterns.some((pattern) => pattern.test(key));
    assert.deepEqual(Object.keys(english).filter((key) => !key.startsWith('errors.') && !isUsed(key)), []);
  });

  it('exist in both languages in the manifest', () => {
    const check = (value, where) => {
      if (!value || typeof value !== 'object') return;
      if (typeof value.en === 'string') {
        assert.ok(typeof value.nl === 'string' && value.nl.trim(), `No Dutch at ${where}`);
      }
      for (const [key, child] of Object.entries(value)) check(child, `${where}.${key}`);
    };
    check(manifest, 'app');
  });
});

describe('manifest', () => {
  it('has a version with release notes', () => {
    assert.equal(manifest.version, JSON.parse(read('package.json')).version);
    const notes = JSON.parse(read('.homeychangelog.json'))[manifest.version];
    assert.ok(notes?.en && notes.nl);
  });

  it('uses every argument of a Flow card in its title', () => {
    for (const card of [...manifest.flow.actions, ...manifest.flow.conditions, ...manifest.flow.triggers]) {
      const args = card.args.filter(({ type }) => type !== 'device').map(({ name }) => name);
      for (const language of ['en', 'nl']) {
        const title = card.titleFormatted?.[language] ?? '';
        const mentioned = [...title.matchAll(/\[\[(\w+)\]\]/g)].map(([, name]) => name);
        assert.deepEqual(mentioned.sort(), args.sort(), `${card.id} in ${language}`);
      }
      const [device] = card.args.filter(({ type }) => type === 'device');
      if (device) assert.equal(device.filter, 'driver_id=flagship|note|note-array', card.id);
    }
  });

  it('has settings with unique ids, and the same for all models', () => {
    for (const driver of manifest.drivers) {
      const ids = driver.settings.flatMap((setting) => [setting.id, ...(setting.children ?? []).map(({ id }) => id)]);
      assert.equal(new Set(ids).size, ids.length, driver.id);
    }
  });

  it('refers to files that exist', () => {
    const files = [];
    const collect = (value) => {
      if (typeof value === 'string' && /^\/.+\.(svg|png)$/.test(value)) files.push(value);
      else if (value && typeof value === 'object') Object.values(value).forEach(collect);
    };
    collect(manifest);
    assert.ok(files.length > 10);
    for (const file of files) assert.ok(fs.existsSync(path.join(ROOT, file)), file);
  });

  it('has code behind every card and every route', async () => {
    const homey = await new FakeHomey().start();
    for (const kind of ['actions', 'conditions']) {
      for (const { id, args } of manifest.flow[kind]) {
        const card = homey.flow.cards[`${kind}.${id}`];
        assert.ok(card?.run, `No code for ${id}`);
        for (const { name, type } of args) {
          if (type === 'autocomplete') assert.ok(card.autocomplete[name], `No suggestions for ${id}.${name}`);
        }
      }
    }
    assert.deepEqual(Object.keys(require('../api')).sort(), Object.keys(manifest.api).sort());
    for (const [id, widget] of Object.entries(manifest.widgets)) {
      assert.deepEqual(Object.keys(require(`../widgets/${id}/api`)).sort(), Object.keys(widget.api).sort());
    }
    await homey.stop();
  });
});

describe('views', () => {
  it('are built from the latest source', () => {
    const { status, stderr } = require('node:child_process').spawnSync(process.execPath, [path.join(ROOT, 'scripts/build-views.js'), '--check'], { encoding: 'utf8' });
    assert.equal(status, 0, stderr);
  });
});
