'use strict';

/**
 * A stand-in for Homey that runs the real app: it reads the real manifest,
 * keeps to its rules, and complains about everything Homey would refuse.
 */
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { randomUUID } = require('node:crypto');

const ROOT = path.join(__dirname, '..', '..');
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));

/** What goes through a socket or into storage comes out as plain data. */
const toData = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

// Base classes

class SimpleClass extends EventEmitter {

  log(...args) {
    this.homey.logs.push(args.join(' '));
  }

  error(...args) {
    this.homey.errors.push(args);
  }

}

/** What the next instance belongs to: the classes have no arguments in the SDK. */
let context = null;

class App extends SimpleClass {

  constructor() {
    super();
    Object.assign(this, context);
  }

}

class Driver extends SimpleClass {

  constructor() {
    super();
    Object.assign(this, context);
    this.devices = [];
  }

  getDevices() {
    return [...this.devices];
  }

}

class Device extends SimpleClass {

  constructor() {
    super();
    Object.assign(this, context);
    this.capabilityListeners = {};
    this.capabilityValues = {};
    this.availability = { isAvailable: true, message: null };
    this.warningText = null;
    this.camera = null;
  }

  getId() {
    return this.uuid;
  }

  getName() {
    return this.fields.name;
  }

  getData() {
    return this.fields.data;
  }

  getSettings() {
    return { ...this.fields.settings };
  }

  getSetting(key) {
    return this.fields.settings[key];
  }

  async setSettings(changes) {
    this.assertExists();
    Object.entries(changes).forEach(([key, value]) => this.driver.assertSetting(key, value));
    Object.assign(this.fields.settings, toData(changes));
  }

  getStoreValue(key) {
    return toData(this.fields.store[key]) ?? null;
  }

  async setStoreValue(key, value) {
    this.assertExists();
    this.fields.store[key] = toData(value);
  }

  getCapabilityValue(id) {
    this.assertCapability(id);
    return this.capabilityValues[id] ?? null;
  }

  async setCapabilityValue(id, value) {
    this.assertExists();
    this.assertCapability(id);
    assert.ok(value === null || typeof value === 'string', `Invalid value for ${id}: ${value}`);
    this.capabilityValues[id] = value;
  }

  registerCapabilityListener(id, listener) {
    this.assertCapability(id);
    this.capabilityListeners[id] = listener;
  }

  assertCapability(id) {
    assert.ok(this.driver.manifest.capabilities.includes(id), `Invalid capability: ${id}`);
  }

  assertExists() {
    assert.ok(!this.isDeleted, 'This device is gone');
  }

  getAvailable() {
    return this.availability.isAvailable;
  }

  async setAvailable() {
    this.assertExists();
    this.availability = { isAvailable: true, message: null };
  }

  async setUnavailable(message) {
    this.assertExists();
    assert.equal(typeof message, 'string');
    this.availability = { isAvailable: false, message };
  }

  async setWarning(message) {
    this.assertExists();
    this.warningText = message;
  }

  async unsetWarning() {
    this.assertExists();
    this.warningText = null;
  }

  async setLastSeenAt() {
    this.lastSeenAt = Date.now();
  }

  async setCameraImage(id, title, image) {
    assert.equal(typeof title, 'string');
    this.camera = { id, title, image };
  }

}

class FakeImage {

  constructor() {
    this.updates = 0;
  }

  setStream(callback) {
    this.callback = callback;
  }

  async update() {
    this.updates += 1;
  }

  async unregister() {
    this.isUnregistered = true;
  }

  /** @returns {Promise<Buffer>} */
  async read() {
    const stream = new PassThrough();
    const chunks = [];
    stream.on('data', (chunk) => chunks.push(chunk));
    const done = new Promise((resolve, reject) => {
      stream.on('end', resolve).on('error', reject);
    });
    await this.callback(stream);
    await done;
    return Buffer.concat(chunks);
  }

}

// Homey itself

class FakeHomey {

  constructor({ language = 'en', timezone = 'Europe/Amsterdam', settings = {}, macs = {} } = {}) {
    this.logs = [];
    this.errors = [];
    this.manifest = manifest;
    this.language = language;
    this.locale = JSON.parse(fs.readFileSync(path.join(ROOT, 'locales', `${language}.json`), 'utf8'));
    this.missingTexts = new Set();
    this.timers = new Set();
    this.realtime = [];
    this.listeners = new Set();
    this.triggers = [];

    this.i18n = { getLanguage: () => language };
    this.clock = Object.assign(new EventEmitter(), { getTimezone: () => timezone });
    this.settings = Object.assign(new EventEmitter(), {
      values: toData(settings),
      get(key) {
        return toData(this.values[key]) ?? null;
      },
      set(key, value) {
        this.values[key] = toData(value);
        this.emit('set', key);
      },
    });
    this.arp = {
      getMAC: async (host) => {
        if (!macs[host]) throw new Error('Not found');
        return macs[host];
      },
    };
    this.images = { createImage: async () => new FakeImage() };
    this.api = {
      realtime: async (event, data) => {
        const message = { event, data: toData(data) };
        this.realtime.push(message);
        this.listeners.forEach((listener) => listener(message));
      },
    };
    const strategies = Object.fromEntries(Object.keys(manifest.discovery ?? {}).map((id) => [
      id, Object.assign(new EventEmitter(), { results: {}, getDiscoveryResults() { return this.results; } }),
    ]));
    this.discovery = {
      getStrategy: (id) => {
        assert.ok(strategies[id], `Invalid discovery strategy: ${id}`);
        return strategies[id];
      },
    };
    this.flow = this.createFlow();
    /** @type {Record<string, any>} */
    this.driverById = {};
    this.drivers = { getDrivers: () => this.driverById };
  }

  __(key, tokens = {}) {
    if (typeof key === 'object') return key[this.language] ?? key.en;
    const text = key.split('.').reduce((value, part) => value?.[part], this.locale);
    if (typeof text !== 'string') {
      this.missingTexts.add(key);
      return null;
    }
    const result = Object.entries(tokens).reduce((value, [name, token]) => value.replace(new RegExp(`__${name}__`, 'g'), token), text);
    if (/__\w+?__|\{\{/.test(result)) this.missingTexts.add(`${key}: ${result}`);
    return result;
  }

  setTimeout(callback, ms) {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      callback();
    }, ms);
    this.timers.add(timer);
    return timer;
  }

  clearTimeout(timer) {
    clearTimeout(timer);
    this.timers.delete(timer);
  }

  createFlow() {
    const cards = {};
    const getCard = (kind, id) => {
      const definition = manifest.flow[kind].find((card) => card.id === id);
      assert.ok(definition, `Invalid Flow card: ${id}`);
      const key = `${kind}.${id}`;
      cards[key] ??= {
        definition,
        autocomplete: {},
        registerRunListener(listener) {
          this.run = listener;
          return this;
        },
        registerArgumentAutocompleteListener(name, listener) {
          const argument = definition.args.find((arg) => arg.name === name);
          assert.equal(argument?.type, 'autocomplete', `Invalid autocomplete argument: ${name}`);
          this.autocomplete[name] = listener;
          return this;
        },
      };
      return cards[key];
    };
    return {
      cards,
      getActionCard: (id) => getCard('actions', id),
      getConditionCard: (id) => getCard('conditions', id),
      getDeviceTriggerCard: (id) => {
        const { definition } = getCard('triggers', id);
        return {
          trigger: async (device, tokens = {}) => {
            const expected = definition.tokens ?? [];
            assert.deepEqual(Object.keys(tokens).sort(), expected.map(({ name }) => name).sort(), `Tokens of ${id}`);
            expected.forEach(({ name, type }) => {
              const actual = type === 'image' ? 'object' : type;
              assert.equal(typeof tokens[name], actual, `Token ${name} of ${id}`);
            });
            this.triggers.push({ id, device, tokens });
          },
        };
      },
    };
  }

  // Life cycle

  async start() {
    const load = Module._load;
    Module._load = (request, ...rest) => (request === 'homey' ? { App, Driver, Device, manifest } : load(request, ...rest));
    try {
      const AppClass = require(path.join(ROOT, 'app.js'));
      this.driverClasses = Object.fromEntries(manifest.drivers.map(({ id }) => [id, {
        DriverClass: require(path.join(ROOT, 'drivers', id, 'driver.js')),
        DeviceClass: require(path.join(ROOT, 'drivers', id, 'device.js')),
      }]));
      context = { homey: this, id: manifest.id, manifest };
      this.app = new AppClass();
    } finally {
      Module._load = load;
    }
    for (const definition of manifest.drivers) {
      context = { homey: this, id: definition.id, manifest: definition };
      const driver = new this.driverClasses[definition.id].DriverClass();
      driver.assertSetting = (key, value) => assertSetting(definition, key, value);
      this.driverById[definition.id] = driver;
    }
    await this.app.onInit();
    for (const driver of Object.values(this.driverById)) await driver.onInit?.();
    return this;
  }

  /** Stop everything, like when the app is updated. */
  async stop() {
    for (const driver of Object.values(this.driverById)) {
      for (const device of driver.devices) await device.onUninit?.();
    }
    this.timers.forEach((timer) => clearTimeout(timer));
    this.timers.clear();
  }

  // What a user does

  /**
   * @param {string} driverId
   * @param {{ name: string, data: object, store?: object, settings?: object }} device
   */
  async addDevice(driverId, device) {
    const driver = this.driverById[driverId];
    const fields = toData(device);
    assert.ok(typeof fields.name === 'string' && fields.name, 'A device needs a name');
    assert.ok(fields.data && Object.keys(fields.data).length > 0, 'A device needs data');
    const isKnown = driver.devices.some(({ fields: { data } }) => JSON.stringify(data) === JSON.stringify(fields.data));
    assert.ok(!isKnown, 'This device was already added');
    Object.entries(fields.settings ?? {}).forEach(([key, value]) => driver.assertSetting(key, value));
    const defaults = Object.fromEntries(listSettings(driver.manifest).map(({ id, value }) => [id, value]));
    context = {
      homey: this,
      driver,
      uuid: device.uuid ?? randomUUID(),
      fields: { store: {}, ...fields, settings: { ...defaults, ...fields.settings } },
    };
    const instance = new this.driverClasses[driverId].DeviceClass();
    driver.devices.push(instance);
    await instance.onInit();
    await instance.onAdded?.();
    return instance;
  }

  async removeDevice(device) {
    device.isDeleted = true;
    await device.onDeleted?.();
    device.driver.devices = device.driver.devices.filter((other) => other !== device);
  }

  /** Change settings in the app of Homey. */
  async changeSettings(device, changes) {
    const oldSettings = device.getSettings();
    Object.entries(changes).forEach(([key, value]) => device.driver.assertSetting(key, value));
    const changedKeys = Object.keys(changes).filter((key) => oldSettings[key] !== changes[key]);
    const newSettings = { ...oldSettings, ...changes };
    await device.onSettings({ oldSettings, newSettings, changedKeys });
    Object.assign(device.fields.settings, changes);
  }

  async press(device, capability) {
    assert.ok(device.capabilityListeners[capability], `No listener for ${capability}`);
    return device.capabilityListeners[capability](true, {});
  }

  /** @param {string} driverId */
  async pair(driverId) {
    return this.createSession(driverId, (driver, session) => driver.onPair(session));
  }

  async repair(device) {
    return this.createSession(device.driver.id, (driver, session) => driver.onRepair(session, device));
  }

  async createSession(driverId, begin) {
    const handlers = {};
    await begin(this.driverById[driverId], {
      setHandler(event, handler) {
        handlers[event] = handler;
        return this;
      },
    });
    return {
      emit: async (event, data) => {
        assert.ok(handlers[event], `No handler for ${event}`);
        return toData(await handlers[event](toData(data)));
      },
      createDevice: (device) => this.addDevice(driverId, device),
    };
  }

  /** Run a Flow card, with arguments like Homey would give. */
  async runCard(kind, id, args = {}) {
    const card = this.flow.cards[`${kind}.${id}`];
    assert.ok(card?.run, `No run listener for ${id}`);
    card.definition.args.forEach(({ name, required }) => {
      assert.ok(args[name] !== undefined || required === false, `Missing argument ${name} for ${id}`);
    });
    Object.keys(args).forEach((name) => {
      assert.ok(card.definition.args.some((arg) => arg.name === name), `Unknown argument ${name} for ${id}`);
    });
    return card.run(args, {});
  }

  runAction(id, args) {
    return this.runCard('actions', id, args);
  }

  checkCondition(id, args) {
    return this.runCard('conditions', id, args);
  }

  /**
   * Call the API of the app, or of a widget.
   *
   * @param {string|null} widgetId
   */
  async callApi(widgetId, method, uri, body) {
    const routes = widgetId ? manifest.widgets[widgetId].api : manifest.api;
    const handlers = require(path.join(ROOT, widgetId ? `widgets/${widgetId}/api.js` : 'api.js'));
    const parts = uri.split('/');
    for (const [name, route] of Object.entries(routes)) {
      const pattern = route.path.split('/');
      const isMatch = route.method === method && pattern.length === parts.length
        && pattern.every((part, index) => part.startsWith(':') || part === parts[index]);
      if (isMatch) {
        const params = Object.fromEntries(pattern.flatMap((part, index) => (
          part.startsWith(':') ? [[part.slice(1), decodeURIComponent(parts[index])]] : []
        )));
        return toData(await handlers[name]({
          homey: this, params, query: {}, body: toData(body) ?? {},
        }));
      }
    }
    throw new Error(`No route for ${method} ${uri}`);
  }

}

function listSettings(definition) {
  return definition.settings.flatMap((setting) => (setting.type === 'group' ? setting.children : [setting]));
}

function assertSetting(definition, key, value) {
  const setting = listSettings(definition).find(({ id }) => id === key);
  assert.ok(setting, `Invalid setting: ${key}`);
  const isValid = {
    dropdown: () => setting.values.some(({ id }) => id === value),
    checkbox: () => typeof value === 'boolean',
    number: () => typeof value === 'number' && value >= setting.min && value <= setting.max,
  }[setting.type]?.() ?? typeof value === 'string';
  assert.ok(isValid, `Invalid value for setting ${key}: ${value}`);
}

module.exports = { FakeHomey, manifest };
