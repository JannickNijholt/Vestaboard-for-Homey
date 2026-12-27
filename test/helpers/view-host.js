'use strict';

/**
 * Shows the views of the app in a real browser, connected to the fake Homey.
 */
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const ROOT = path.join(__dirname, '..', '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

/** Runs in the page: the `Homey` that views get, for as far as they use it. */
function createClient(kind, texts, options) {
  const listeners = {};
  window.__receive = (event, data) => (listeners[event] ?? []).forEach((listener) => listener(data));
  const base = {
    __(key, tokens = {}) {
      const text = key.split('.').reduce((value, part) => value?.[part], texts);
      if (typeof text !== 'string') {
        window.__call('missingText', key);
        return null;
      }
      const result = Object.entries(tokens).reduce((value, [name, token]) => value.replace(new RegExp(`__${name}__`, 'g'), token), text);
      if (/__\w+?__|\{\{/.test(result)) window.__call('missingText', `${key}: ${result}`);
      return result;
    },
    on(event, listener) {
      (listeners[event] ??= []).push(listener);
    },
  };
  /** Errors cross the border as plain data. */
  const call = async (...args) => {
    const { error, result } = await window.__call(...args);
    if (error) throw new Error(error);
    return result;
  };
  if (kind === 'pair') {
    return {
      ...base,
      emit: (event, data) => call('emit', event, data),
      createDevice: (device) => call('createDevice', device),
      done: () => call('done'),
      setTitle: () => {},
    };
  }
  if (kind === 'widget') {
    return {
      ...base,
      ready: (args) => call('ready', args),
      setHeight: (height) => call('setHeight', height),
      api: (method, uri, body) => call('api', method, uri, body),
      getSettings: () => options.settings,
      getDeviceIds: () => options.deviceIds,
      getWidgetInstanceId: () => 'widget',
      hapticFeedback: () => {
        // Homey only allows this right after a touch
        throw new Error('shortPressHapticFeedback can only be called during a user touch or click event.');
      },
    };
  }
  return {
    ...base,
    ready: () => call('ready'),
    api(method, uri, body, callback) {
      call('api', method, uri, body).then((result) => callback(null, result), (error) => callback(error));
    },
    alert: (message) => call('alert', message),
    confirm: (message, icon, callback) => call('confirm', message).then((isSure) => callback(null, isSure)),
  };
}

class ViewHost {

  constructor(homey) {
    this.homey = homey;
    this.calls = [];
    this.pageErrors = [];
    this.confirmation = true;
  }

  async start() {
    this.browser = await chromium.launch();
    return this;
  }

  async stop() {
    await this.browser.close();
  }

  /** @param {(name: string, args: any[]) => Promise<any>} handle */
  async open(kind, body, {
    width = 390, height = 760, isDark = false, scale = 1, options = {}, handle, onUpdate = null,
  }) {
    const page = await this.browser.newPage({
      viewport: { width, height }, deviceScaleFactor: scale, hasTouch: true, reducedMotion: 'reduce',
    });
    page.on('pageerror', (error) => this.pageErrors.push(error.message));
    page.on('console', (message) => message.type() === 'error' && this.pageErrors.push(message.text()));
    await page.exposeFunction('__call', async (name, ...args) => {
      this.calls.push({ name, args });
      if (name === 'missingText') {
        this.pageErrors.push(`Missing text: ${args[0]}`);
        return {};
      }
      try {
        return { result: await handle(name, args) };
      } catch (error) {
        return { error: error.message };
      }
    });
    if (onUpdate) this.homey.listeners.add(({ event, data }) => page.evaluate(([name, value]) => window.__receive(name, value), [event, data]).catch(() => {}));

    const setUp = `window.__client = (${createClient})(${JSON.stringify(kind)}, ${JSON.stringify(this.homey.locale)}, ${JSON.stringify(options)});`;
    const isFragment = kind === 'pair';
    const html = isFragment
      ? `<!DOCTYPE html><html class="${isDark ? 'homey-dark-mode' : ''}"><head><meta charset="utf-8"><style>${read('test/helpers/homey.css')}</style><script>${setUp} window.Homey = window.__client;</script></head><body class="view">${body}</body></html>`
      : body
        .replace(/<script[^>]*src="\/homey.js"[^>]*><\/script>/, '')
        .replace('<html', `<html class="${isDark ? 'homey-dark-mode' : ''}"`)
        .replace('<head>', `<head><style>${read('test/helpers/homey.css')}</style><script>${setUp} addEventListener('load', () => window.onHomeyReady(window.__client));</script>`)
        .replace('<body>', '<body class="view">');
    await page.route('**/*', (route) => (route.request().url() === 'http://homey.test/'
      ? route.fulfill({ contentType: 'text/html', body: html })
      : route.abort()));
    await page.goto('http://homey.test/');
    return page;
  }

  async openPairing(driverId, session, options = {}) {
    const state = { device: null, isDone: false };
    const page = await this.open('pair', read(`drivers/${driverId}/pair/connect.html`), {
      ...options,
      handle: async (name, args) => {
        if (name === 'emit') return session.emit(...args);
        if (name === 'createDevice') {
          state.device = await session.createDevice(...args);
          return null;
        }
        if (name === 'done') state.isDone = true;
        return null;
      },
    });
    return { page, state };
  }

  async openWidget(id, { settings = { controls: true }, deviceIds = [], ...options } = {}) {
    const state = { isReady: false, height: 0 };
    const page = await this.open('widget', read(`widgets/${id}/public/index.html`), {
      ...options,
      options: { settings, deviceIds },
      onUpdate: true,
      handle: async (name, args) => {
        if (name === 'api') return this.homey.callApi(id, ...args);
        if (name === 'ready') Object.assign(state, { isReady: true, height: args[0].height });
        if (name === 'setHeight') [state.height] = args;
        return null;
      },
    });
    return { page, state };
  }

  async openSettings(options = {}) {
    const state = { isReady: false, alerts: [], questions: [] };
    const page = await this.open('settings', read('settings/index.html'), {
      ...options,
      onUpdate: true,
      handle: async (name, args) => {
        if (name === 'api') return this.homey.callApi(null, ...args);
        if (name === 'ready') state.isReady = true;
        if (name === 'alert') state.alerts.push(args[0]);
        if (name === 'confirm') {
          state.questions.push(args[0]);
          return this.confirmation;
        }
        return null;
      },
    });
    return { page, state };
  }

}

module.exports = { ViewHost };
