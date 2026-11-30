'use strict';

/**
 * Minimal CommonJS loader.
 *
 * The engine, the pet-pack validator and the stats helpers live in src/ as
 * plain CommonJS so `node --test` can import them directly. Neutralino's
 * webview has neither require() nor Node built-ins, so this loader fetches a
 * module's source, runs it with module/exports/require in scope and hands back
 * its exports. Node built-ins the browser cannot provide get small stand-ins
 * (a path helper, and an fs that only throws if something really uses it).
 */

(function () {
  const modules = new Map();
  const sources = new Map();

  function cleanPath(input) {
    const absolute = String(input).startsWith('/');
    const out = [];
    for (const part of String(input).split('/')) {
      if (!part || part === '.') continue;
      if (part === '..') {
        if (out.length && out[out.length - 1] !== '..') out.pop();
        else if (!absolute) out.push('..');
        continue;
      }
      out.push(part);
    }
    return `${absolute ? '/' : ''}${out.join('/')}` || (absolute ? '/' : '.');
  }

  const pathShim = {
    join(...parts) {
      return cleanPath(
        parts
          .filter((part) => part !== undefined && part !== null && part !== '')
          .join('/')
      );
    },
    resolve(...parts) {
      return pathShim.join(...parts);
    },
    dirname(target) {
      const index = String(target).lastIndexOf('/');
      return index <= 0 ? '/' : String(target).slice(0, index);
    },
    basename(target) {
      return String(target).split('/').pop();
    },
  };

  const fsShim = {
    readFileSync() {
      throw new Error('fs is not available in the app window');
    },
    statSync() {
      throw new Error('fs is not available in the app window');
    },
    readdirSync() {
      throw new Error('fs is not available in the app window');
    },
    openSync() {
      throw new Error('fs is not available in the app window');
    },
    readSync() {
      throw new Error('fs is not available in the app window');
    },
    closeSync() {},
  };

  function normalize(id, fromDir) {
    if (id.startsWith('node:')) return id;
    let key = id.startsWith('.') ? pathShim.resolve(fromDir || '', id) : id;
    // `require('./pet-engine')` and `/src/pet-engine.js` must hit the same entry.
    const last = key.split('/').pop() || '';
    if (!/\.[a-z]+$/i.test(last)) key += '.js';
    return key;
  }

  /**
   * Fetch and evaluate one CommonJS file.
   * @returns {Promise<object>} the module's exports
   */
  async function loadModule(id, parentDir = '') {
    const key = normalize(id, parentDir);
    if (modules.has(key)) return modules.get(key);

    if (key === 'node:path') return pathShim;
    if (key === 'node:fs' || key === 'fs') return fsShim;
    if (key === 'node:os' || key === 'os') {
      return { homedir: () => '/', platform: () => 'browser', tmpdir: () => '/tmp' };
    }

    let source = sources.get(key);
    if (source === undefined) {
      const response = await fetch(key);
      if (!response.ok) throw new Error(`cannot load ${key} (${response.status})`);
      source = await response.text();
      sources.set(key, source);
    }

    const dir = pathShim.dirname(key);
    const factory = new Function(
      'module',
      'exports',
      'require',
      '__dirname',
      '__filename',
      `${source}\n//# sourceURL=${key}`
    );
    const module = { exports: {} };
    modules.set(key, module.exports);

    const localRequire = (request) => {
      const target = normalize(request, dir);
      if (target === 'node:path') return pathShim;
      if (target === 'node:fs') return fsShim;
      if (!modules.has(target)) {
        throw new Error(`${request} must be loaded with loadModule() before ${key} uses it`);
      }
      return modules.get(target);
    };

    factory(module, module.exports, localRequire, dir, key);
    modules.set(key, module.exports);
    return module.exports;
  }

  /** Load a module and everything it requires, in dependency order. */
  async function loadModules(entries) {
    const loaded = {};
    for (const [name, url, deps] of entries) {
      if (deps) await loadModules(deps);
      loaded[name] = await loadModule(url);
    }
    return loaded;
  }

  window.PetsModules = { loadModule, loadModules, path: pathShim };
})();
