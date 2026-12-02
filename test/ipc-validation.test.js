'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const {
  isSafeId,
  isCoordinate,
  safeAction,
  isSafeControllerEvent,
  isSafeDataDir,
  isSafeSnapshotPath,
} = require('../src/ipc-validation');
const { createAsar } = require('../scripts/lib/asar');
const pkg = require('../package.json');
const neuConfig = require('../neutralino.config.json');

const ROOT = path.join(__dirname, '..');

test('isSafeId accepts valid pet/window ids and rejects unsafe ones', () => {
  for (const id of ['cat', 'red-panda', 'frog_2', 'Pet01']) {
    assert.equal(isSafeId(id), true, `expected ${id} to be valid`);
  }

  for (const bad of [
    '',
    ' ',
    null,
    undefined,
    123,
    {},
    ['cat'],
    '../cat',
    '..\\cat',
    'cat/dog',
    'cat\0',
    '-leading-dash',
    '_leading-underscore',
    '__proto__',
    'constructor',
    'prototype',
    'a'.repeat(65),
    'cat dog',
  ]) {
    assert.equal(isSafeId(bad), false, `expected ${String(bad)} to be rejected`);
  }
});

test('isCoordinate rejects NaN, Infinity, strings, null and out-of-range values', () => {
  assert.equal(isCoordinate(0), true);
  assert.equal(isCoordinate(-1920), true);
  assert.equal(isCoordinate(100000), true);
  assert.equal(isCoordinate(-100000), true);

  for (const bad of [
    NaN,
    Infinity,
    -Infinity,
    null,
    undefined,
    '100',
    '',
    true,
    {},
    100001,
    -100001,
  ]) {
    assert.equal(isCoordinate(bad), false, `expected ${String(bad)} to be rejected`);
  }
});

test('safeAction enforces the allowlist and strips extra properties', () => {
  assert.deepEqual(safeAction({ type: 'feed', extra: 'ignored' }), { type: 'feed' });
  assert.deepEqual(safeAction({ type: 'context-menu' }), { type: 'context-menu' });

  for (const bad of [
    null,
    undefined,
    'feed',
    [],
    { type: 'quit' },
    { type: 'remove' },
    { type: 'snapshot-done' },
    { type: 'unknown' },
    { type: 123 },
  ]) {
    assert.equal(safeAction(bad), null);
  }
});

test('isSafeControllerEvent validates object shape and event allowlist', () => {
  assert.equal(isSafeControllerEvent({ type: 'ready' }), true);
  assert.equal(isSafeControllerEvent({ type: 'drag-move', x: 10, y: 20 }), true);
  assert.equal(isSafeControllerEvent(null), false);
  assert.equal(isSafeControllerEvent([]), false);
  assert.equal(isSafeControllerEvent({ type: 'exec' }), false);
  assert.equal(isSafeControllerEvent(JSON.parse('{"__proto__":{},"type":"ready"}')), true);
  const fakeProto = Object.create({ type: 'ready' });
  assert.equal(isSafeControllerEvent(fakeProto), false);
});

test('isSafeDataDir and isSafeSnapshotPath reject null bytes, newlines and traversal', () => {
  assert.equal(isSafeDataDir('/var/lib/desktop-pets'), true);
  assert.equal(isSafeDataDir('C:\\Users\\demo\\AppData\\Roaming\\pets'), true);
  assert.equal(isSafeDataDir(''), false);
  assert.equal(isSafeDataDir('   '), false);
  assert.equal(isSafeDataDir('/tmp/bad\0dir'), false);
  assert.equal(isSafeDataDir('/tmp/bad\ndir'), false);
  assert.equal(isSafeDataDir(null), false);

  assert.equal(isSafeSnapshotPath('/tmp/smoke/idle-cat.png'), true);
  assert.equal(isSafeSnapshotPath('/tmp/smoke/../secret.png'), false);
  assert.equal(isSafeSnapshotPath('/tmp/smoke/file.txt'), false);
  assert.equal(isSafeSnapshotPath('/tmp/smoke/bad\0.png'), false);
  assert.equal(isSafeSnapshotPath(''), false);
});

test('controller guards simulation and inbox loops against overlap and bad IPC', async () => {
  const controllerSrc = fs.readFileSync(path.join(ROOT, 'resources', 'controller.js'), 'utf8');
  const dataDir = '/virtual-data';
  const files = new Map();
  let writeCalls = 0;
  let releaseWrite = null;
  let readCalls = 0;
  let releaseRead = null;
  const intervals = [];
  const timeouts = [];

  const catDir = path.join(ROOT, 'pets', 'cat');
  const catJson = fs.readFileSync(path.join(catDir, 'pet.json'), 'utf8');
  const catPngs = new Map();
  for (const name of fs.readdirSync(catDir)) {
    if (name.endsWith('.png')) {
      catPngs.set(name, fs.readFileSync(path.join(catDir, name)));
    }
  }

  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    Date,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Map,
    Set,
    JSON,
    Promise,
    Error,
    TypeError,
    Uint8Array,
    DataView,
    RegExp,
    encodeURIComponent,
    setInterval(fn, ms) {
      const id = intervals.length + 1;
      intervals.push({ id, fn, ms, cleared: false });
      return id;
    },
    clearInterval(id) {
      const item = intervals.find((entry) => entry.id === id);
      if (item) item.cleared = true;
    },
    setTimeout(fn, ms) {
      const handle = global.setTimeout(fn, ms);
      timeouts.push(handle);
      return handle;
    },
    clearTimeout(handle) {
      global.clearTimeout(handle);
    },
    NL_PATH: '/virtual-app',
    NL_DATAPATH: dataDir,
    NL_OS: 'Linux',
    window: {
      NL_ARGS: [],
      screen: { availWidth: 1280, availHeight: 800 },
    },
    PetsModules: {
      async loadModule(id) {
        return require(path.join(ROOT, id.replace(/^\//, '')));
      },
    },
    Neutralino: {
      async init() {},
      os: {
        async getEnv(key) {
          if (key === 'DESKTOP_PETS_LAUNCH') return 'cat';
          return '';
        },
        async setTray() {},
        async showMessageBox() {
          return 'NO';
        },
      },
      events: {
        on() {},
      },
      window: {
        async create() {},
        async setSize() {},
        async move() {},
        async setAlwaysOnTop() {},
      },
      app: {
        exit() {},
        async getProcessId() {
          return 4242;
        },
      },
      filesystem: {
        async createDirectory() {},
        async remove(target) {
          files.delete(target);
        },
        async readDirectory(dir) {
          if (dir === '/virtual-app/pets') return [{ entry: 'cat', type: 'DIRECTORY' }];
          return [];
        },
        async getStats(target) {
          if (target === '/virtual-app/pets') {
            return { isDirectory: true, isFile: false, size: 0 };
          }
          if (target === '/virtual-app/pets/cat/pet.json') {
            return { isFile: true, size: Buffer.byteLength(catJson) };
          }
          const pngMatch = /^\/virtual-app\/pets\/cat\/([^/]+\.png)$/.exec(target);
          if (pngMatch && catPngs.has(pngMatch[1])) {
            return { isFile: true, size: catPngs.get(pngMatch[1]).length };
          }
          throw new Error('ENOENT');
        },
        async readBinaryFile(target, opts) {
          const pngMatch = /^\/virtual-app\/pets\/cat\/([^/]+\.png)$/.exec(target);
          if (pngMatch && catPngs.has(pngMatch[1])) {
            const buf = catPngs.get(pngMatch[1]);
            const slice = buf.subarray(opts.pos || 0, (opts.pos || 0) + (opts.size || buf.length));
            return slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength);
          }
          throw new Error('ENOENT');
        },
        async readFile(target) {
          if (target === '/virtual-app/pets/cat/pet.json') return catJson;
          if (target.endsWith('/inbox-cat.jsonl') && releaseRead) {
            readCalls += 1;
            await new Promise((resolve) => {
              const prev = releaseRead;
              releaseRead = () => {
                prev();
                resolve();
              };
            });
          }
          if (!files.has(target)) throw new Error('ENOENT');
          return files.get(target);
        },
        async writeFile(target, content) {
          if (target.endsWith('/ipc.json') && releaseWrite) {
            writeCalls += 1;
            await new Promise((resolve) => {
              const prev = releaseWrite;
              releaseWrite = () => {
                prev();
                resolve();
              };
            });
          }
          files.set(target, content);
        },
        async appendFile(target, content) {
          files.set(target, (files.get(target) || '') + content);
        },
        async move(src, dst) {
          files.set(dst, files.get(src));
          files.delete(src);
        },
      },
    },
  };

  vm.runInNewContext(controllerSrc, sandbox, { filename: 'resources/controller.js' });
  for (let i = 0; i < 40 && !files.has(`${dataDir}/ipc.json`); i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(files.has(`${dataDir}/ipc.json`), true, 'expected controller boot to publish ipc.json');
  assert.equal(files.has(`${dataDir}/controller.lock`), true, 'expected controller.lock to be acquired');

  const simInterval = intervals.find((item) => item.ms === 40);
  const inboxInterval = intervals.find((item) => item.ms === 60);
  assert.ok(simInterval, 'expected 40ms simulation interval');
  assert.ok(inboxInterval, 'expected 60ms inbox interval');

  // Verify overlapping simulation ticks do not run concurrently while ipc.json write is blocked.
  writeCalls = 0;
  let unlocked = false;
  releaseWrite = () => {
    unlocked = true;
  };
  const firstTick = simInterval.fn();
  const secondTick = simInterval.fn();
  await secondTick;
  assert.equal(writeCalls, 1, 'second simulation tick must skip while first is in flight');
  assert.equal(unlocked, false);
  releaseWrite();
  releaseWrite = null;
  await firstTick;

  // Verify overlapping inbox flushes do not run concurrently.
  readCalls = 0;
  files.set(
    `${dataDir}/inbox-cat.jsonl`,
    `${JSON.stringify({ type: 'drag-start' })}\n` +
      `${JSON.stringify({ type: 'drag-move', x: null, y: 50 })}\n` +
      `${JSON.stringify({ type: 'drag-move', x: 1e9, y: 50 })}\n` +
      `${JSON.stringify({ type: 'drag-move', x: 100, y: 120 })}\n` +
      `${JSON.stringify({ type: 'drag-end' })}\n`
  );
  releaseRead = () => {};
  const firstFlush = inboxInterval.fn();
  await new Promise((resolve) => setImmediate(resolve));
  const secondFlush = inboxInterval.fn();
  await secondFlush;
  assert.equal(readCalls, 1, 'second inbox flush must skip while first is in flight');
  releaseRead();
  releaseRead = null;
  await firstFlush;

  // Verify ipc.json coordinates remained finite after invalid drag-move payloads.
  await simInterval.fn();
  const ipc = JSON.parse(files.get(`${dataDir}/ipc.json`));
  assert.equal(Number.isFinite(ipc.pets.cat.x), true);
  assert.equal(Number.isFinite(ipc.pets.cat.y), true);
  assert.equal(ipc.pets.cat.x, 100);
  assert.equal(ipc.pets.cat.y, 120);
});

test('package.json and neutralino.config.json share the exact same version', () => {
  assert.equal(pkg.version, neuConfig.version);
  assert.match(pkg.version, /^\d+\.\d+\.\d+/);
});

test('createAsar writes a valid ASAR archive header and file payloads', () => {
  const os = require('node:os');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-pets-asar-'));
  try {
    const src = path.join(tmp, 'src');
    const out = path.join(tmp, 'resources.neu');
    fs.mkdirSync(path.join(src, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(src, 'a.txt'), 'hello');
    fs.writeFileSync(path.join(src, 'sub', 'b.txt'), 'world!');

    createAsar(src, out);
    const buf = fs.readFileSync(out);
    const headerSize = buf.readUInt32LE(4);
    const jsonLen = buf.readUInt32LE(12);
    const header = JSON.parse(buf.subarray(16, 16 + jsonLen).toString('utf8'));
    const dataOffset = 8 + headerSize;

    const a = header.files['a.txt'];
    const b = header.files.sub.files['b.txt'];
    assert.equal(
      buf.subarray(dataOffset + Number(a.offset), dataOffset + Number(a.offset) + a.size).toString('utf8'),
      'hello'
    );
    assert.equal(
      buf.subarray(dataOffset + Number(b.offset), dataOffset + Number(b.offset) + b.size).toString('utf8'),
      'world!'
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('controller encodes spaced DATA_DIR in processArgs and bridges decode it', async () => {
  const spacePath = '/Users/example/Library/Application Support/io.github.desktoppets.app';
  const encodedArg = `--desktop-pets-data-dir-uri=${encodeURIComponent(spacePath)}`;
  assert.equal(/\s/.test(encodedArg), false, 'encoded URI arg must contain no whitespace');

  // Verify dataDirFromArgs in controller.js, bridge-pet.js, and bridge-stats.js
  for (const relPath of [
    'resources/controller.js',
    'resources/js/bridge-pet.js',
    'resources/js/bridge-stats.js',
  ]) {
    const src = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
    const match = src.match(/function dataDirFromArgs\([\s\S]*?\n  \}/);
    assert.ok(match, `expected dataDirFromArgs in ${relPath}`);
    const makeSandbox = (nlArgs) => ({
      NL_DATAPATH: '/fallback/data',
      window: { NL_ARGS: nlArgs },
      V: { isSafeDataDir },
      isValidDataDir: isSafeDataDir,
      decodeURIComponent,
    });

    const sandbox = makeSandbox(['neutralino', encodedArg]);
    vm.runInNewContext(`${match[0]}\nresult = dataDirFromArgs(window.NL_ARGS) || NL_DATAPATH;`, sandbox);
    assert.equal(sandbox.result, spacePath, `${relPath} should decode spaced path`);

    // Malformed percent-encoding should fall back cleanly instead of throwing
    const badSandbox = makeSandbox(['neutralino', '--desktop-pets-data-dir-uri=%E0%A4%A']);
    vm.runInNewContext(
      `${match[0]}\nresult = dataDirFromArgs(window.NL_ARGS) || NL_DATAPATH;`,
      badSandbox
    );
    assert.equal(badSandbox.result, '/fallback/data', `${relPath} should ignore malformed URI arg`);
  }

  // Verify controller passes URI-encoded processArgs when creating a pet window
  const controllerSrc = fs.readFileSync(path.join(ROOT, 'resources', 'controller.js'), 'utf8');
  const files = new Map();
  const createdWindows = [];
  const catDir = path.join(ROOT, 'pets', 'cat');
  const catJson = fs.readFileSync(path.join(catDir, 'pet.json'), 'utf8');
  const catPngs = new Map();
  for (const name of fs.readdirSync(catDir)) {
    if (name.endsWith('.png')) {
      catPngs.set(name, fs.readFileSync(path.join(catDir, name)));
    }
  }
  const intervals = [];
  const timeouts = [];
  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    Date,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Map,
    Set,
    JSON,
    Promise,
    Error,
    TypeError,
    Uint8Array,
    DataView,
    RegExp,
    encodeURIComponent,
    decodeURIComponent,
    setInterval(fn, ms) {
      const id = intervals.length + 1;
      intervals.push(id);
      return id;
    },
    clearInterval() {},
    setTimeout(fn, ms) {
      const handle = global.setTimeout(fn, ms);
      timeouts.push(handle);
      return handle;
    },
    clearTimeout(handle) {
      global.clearTimeout(handle);
    },
    NL_PATH: '/virtual-app',
    NL_DATAPATH: spacePath,
    NL_OS: 'Darwin',
    window: { NL_ARGS: [], screen: { availWidth: 1280, availHeight: 800 } },
    PetsModules: {
      async loadModule(id) {
        return require(path.join(ROOT, id.replace(/^\//, '')));
      },
    },
    Neutralino: {
      async init() {},
      os: {
        async getEnv(key) {
          return key === 'DESKTOP_PETS_LAUNCH' ? 'cat' : '';
        },
        async setTray() {},
        async showMessageBox() {
          return 'NO';
        },
      },
      events: { on() {} },
      window: {
        async create(url, opts) {
          createdWindows.push({ url, opts });
        },
        async setSize() {},
        async move() {},
        async setAlwaysOnTop() {},
      },
      app: {
        exit() {},
        async getProcessId() {
          return 5151;
        },
      },
      filesystem: {
        async createDirectory() {},
        async remove(target) {
          files.delete(target);
        },
        async readDirectory(dir) {
          return dir === '/virtual-app/pets' ? [{ entry: 'cat', type: 'DIRECTORY' }] : [];
        },
        async getStats(target) {
          if (target === '/virtual-app/pets') return { isDirectory: true, isFile: false, size: 0 };
          if (target === '/virtual-app/pets/cat/pet.json') {
            return { isFile: true, size: Buffer.byteLength(catJson) };
          }
          const m = /^\/virtual-app\/pets\/cat\/([^/]+\.png)$/.exec(target);
          if (m && catPngs.has(m[1])) return { isFile: true, size: catPngs.get(m[1]).length };
          throw new Error('ENOENT');
        },
        async readBinaryFile(target, opts) {
          const m = /^\/virtual-app\/pets\/cat\/([^/]+\.png)$/.exec(target);
          if (m && catPngs.has(m[1])) {
            const buf = catPngs.get(m[1]);
            const slice = buf.subarray(opts.pos || 0, (opts.pos || 0) + (opts.size || buf.length));
            return slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength);
          }
          throw new Error('ENOENT');
        },
        async readFile(target) {
          if (target === '/virtual-app/pets/cat/pet.json') return catJson;
          if (!files.has(target)) throw new Error('ENOENT');
          return files.get(target);
        },
        async writeFile(target, content) {
          files.set(target, content);
        },
        async appendFile(target, content) {
          files.set(target, (files.get(target) || '') + content);
        },
        async move(src, dst) {
          files.set(dst, files.get(src));
          files.delete(src);
        },
      },
    },
  };

  vm.runInNewContext(controllerSrc, sandbox, { filename: 'resources/controller.js' });
  for (let i = 0; i < 40 && createdWindows.length === 0; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  for (const t of timeouts) global.clearTimeout(t);

  assert.equal(createdWindows.length, 1);
  assert.equal(createdWindows[0].opts.processArgs, encodedArg);
  assert.equal(files.has(`${spacePath}/init.json`), true);
});

test('renderer resolves relative Neutralino assetsUrl against window.location.href', async () => {
  const rendererSrc = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'renderer.js'), 'utf8');
  const loadedSrcs = [];
  const makeEl = () => {
    const classes = new Set();
    return {
      style: { setProperty() {} },
      className: '',
      textContent: '',
      children: [],
      classList: {
        add(...names) {
          names.forEach((n) => classes.add(n));
        },
        remove(...names) {
          names.forEach((n) => classes.delete(n));
        },
        toggle(name, force) {
          if (force === undefined) {
            if (classes.has(name)) classes.delete(name);
            else classes.add(name);
          } else if (force) classes.add(name);
          else classes.delete(name);
        },
        contains(name) {
          return classes.has(name);
        },
      },
      addEventListener() {},
      remove() {},
      appendChild(c) {
        this.children.push(c);
      },
      getContext() {
        return {
          imageSmoothingEnabled: false,
          clearRect() {},
          save() {},
          restore() {},
          translate() {},
          scale() {},
          drawImage() {},
          fillRect() {},
          beginPath() {},
          ellipse() {},
          fill() {},
          fillStyle: '',
        };
      },
    };
  };
  const elements = {
    stage: makeEl(),
    'pet-layer': makeEl(),
    sprite: makeEl(),
    bubble: makeEl(),
    hearts: makeEl(),
    food: makeEl(),
    ball: makeEl(),
  };
  const timeouts = [];
  const localOrigin = ['http', '127.0.0.1:45678'].join('://');
  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    URL,
    Promise,
    Error,
    Math,
    Number,
    String,
    Object,
    Array,
    Set,
    performance: { now: () => 1000 },
    setTimeout(fn, ms) {
      const h = global.setTimeout(fn, ms);
      timeouts.push(h);
      return h;
    },
    clearTimeout(h) {
      global.clearTimeout(h);
    },
    Image: class MockImage {
      set src(val) {
        this._src = val;
        loadedSrcs.push(val);
      }
      get src() {
        return this._src;
      }
      async decode() {}
    },
    document: {
      hidden: true,
      documentElement: makeEl(),
      getElementById(id) {
        return elements[id] || makeEl();
      },
      createElement() {
        return makeEl();
      },
      addEventListener() {},
    },
    window: {
      location: { href: `${localOrigin}/resources/pet.html?wid=cat` },
      addEventListener() {},
      desktopPets: {
        async init() {
          return {
            pet: {
              id: 'cat',
              name: 'Cat',
              frameWidth: 48,
              frameHeight: 48,
              scale: 3,
              bottomPadding: 8,
              food: 'fish',
              animations: {
                idle: { file: 'idle.png', frames: 4, fps: 5, loop: true },
              },
            },
            windowSize: { width: 284, height: 244 },
            assetsUrl: '/pets/cat/',
            snapshot: {
              state: 'idle',
              stateAgeMs: 0,
              innerX: 70,
              facing: 1,
              sleeping: false,
              dragging: false,
              bubble: null,
              food: null,
              ball: null,
            },
          };
        },
        onState() {},
      },
    },
  };

  vm.runInNewContext(rendererSrc, sandbox, { filename: 'src/renderer/renderer.js' });
  await new Promise((resolve) => setTimeout(resolve, 25));
  for (const h of timeouts) global.clearTimeout(h);

  assert.equal(elements.bubble.classList.contains('error'), false, elements.bubble.textContent);
  assert.deepEqual(loadedSrcs, [`${localOrigin}/pets/cat/idle.png`]);
});

test('right-click context menu uses a borderless popup without calling setSize on pets', async () => {
  const bridgePetSrc = fs.readFileSync(path.join(ROOT, 'resources', 'js', 'bridge-pet.js'), 'utf8');
  assert.equal(
    bridgePetSrc.includes('setSize'),
    false,
    'bridge-pet.js must not call setSize (macOS setSize strips borderless mode and recenters)'
  );

  const controllerSrc = fs.readFileSync(path.join(ROOT, 'resources', 'controller.js'), 'utf8');
  const dataDir = '/virtual-menu-data';
  const files = new Map();
  const createdWindows = [];
  const catDir = path.join(ROOT, 'pets', 'cat');
  const catJson = fs.readFileSync(path.join(catDir, 'pet.json'), 'utf8');
  const catPngs = new Map();
  for (const name of fs.readdirSync(catDir)) {
    if (name.endsWith('.png')) {
      catPngs.set(name, fs.readFileSync(path.join(catDir, name)));
    }
  }
  const intervals = [];
  const timeouts = [];
  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    Date,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Map,
    Set,
    JSON,
    Promise,
    Error,
    TypeError,
    Uint8Array,
    DataView,
    RegExp,
    encodeURIComponent,
    decodeURIComponent,
    setInterval(fn, ms) {
      const id = intervals.length + 1;
      intervals.push({ id, fn, ms });
      return id;
    },
    clearInterval() {},
    setTimeout(fn, ms) {
      const h = global.setTimeout(fn, ms);
      timeouts.push(h);
      return h;
    },
    clearTimeout(h) {
      global.clearTimeout(h);
    },
    NL_PATH: '/virtual-app',
    NL_DATAPATH: dataDir,
    NL_OS: 'Darwin',
    window: { NL_ARGS: [], screen: { availWidth: 1280, availHeight: 800 } },
    PetsModules: {
      async loadModule(id) {
        return require(path.join(ROOT, id.replace(/^\//, '')));
      },
    },
    Neutralino: {
      async init() {},
      os: {
        async getEnv(key) {
          return key === 'DESKTOP_PETS_LAUNCH' ? 'cat' : '';
        },
        async setTray() {},
        async showMessageBox() {
          return 'NO';
        },
      },
      events: { on() {} },
      window: {
        async create(url, opts) {
          createdWindows.push({ url, opts });
        },
        async setSize() {},
        async move() {},
        async setAlwaysOnTop() {},
      },
      app: {
        exit() {},
        async getProcessId() {
          return 6161;
        },
      },
      filesystem: {
        async createDirectory() {},
        async remove(target) {
          files.delete(target);
        },
        async readDirectory(dir) {
          return dir === '/virtual-app/pets' ? [{ entry: 'cat', type: 'DIRECTORY' }] : [];
        },
        async getStats(target) {
          if (target === '/virtual-app/pets') return { isDirectory: true, isFile: false, size: 0 };
          if (target === '/virtual-app/pets/cat/pet.json') {
            return { isFile: true, size: Buffer.byteLength(catJson) };
          }
          const m = /^\/virtual-app\/pets\/cat\/([^/]+\.png)$/.exec(target);
          if (m && catPngs.has(m[1])) return { isFile: true, size: catPngs.get(m[1]).length };
          throw new Error('ENOENT');
        },
        async readBinaryFile(target, opts) {
          const m = /^\/virtual-app\/pets\/cat\/([^/]+\.png)$/.exec(target);
          if (m && catPngs.has(m[1])) {
            const buf = catPngs.get(m[1]);
            const slice = buf.subarray(opts.pos || 0, (opts.pos || 0) + (opts.size || buf.length));
            return slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength);
          }
          throw new Error('ENOENT');
        },
        async readFile(target) {
          if (target === '/virtual-app/pets/cat/pet.json') return catJson;
          if (!files.has(target)) throw new Error('ENOENT');
          return files.get(target);
        },
        async writeFile(target, content) {
          files.set(target, content);
        },
        async appendFile(target, content) {
          files.set(target, (files.get(target) || '') + content);
        },
        async move(src, dst) {
          files.set(dst, files.get(src));
          files.delete(src);
        },
      },
    },
  };

  vm.runInNewContext(controllerSrc, sandbox, { filename: 'resources/controller.js' });
  for (let i = 0; i < 40 && createdWindows.length === 0; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  const inboxInterval = intervals.find((item) => item.ms === 60);
  const simInterval = intervals.find((item) => item.ms === 40);
  assert.ok(inboxInterval && simInterval);

  const initialIpc = JSON.parse(files.get(`${dataDir}/ipc.json`));
  const startY = initialIpc.pets.cat.y;

  files.set(`${dataDir}/inbox-cat.jsonl`, `${JSON.stringify({ type: 'context-menu' })}\n`);
  await inboxInterval.fn();
  await simInterval.fn();

  assert.equal(createdWindows.length, 2);
  const menuWin = createdWindows[1];
  assert.match(menuWin.url, /^\/resources\/pet-menu\.html\?wid=cat&seq=1&sleep=/);
  assert.equal(menuWin.opts.borderless, true);
  assert.equal(menuWin.opts.alwaysOnTop, true);

  const afterOpenIpc = JSON.parse(files.get(`${dataDir}/ipc.json`));
  assert.equal(afterOpenIpc.pets.cat.y, startY, 'opening context menu must not move the pet');
  assert.deepEqual(afterOpenIpc.menu, { name: 'cat', seq: 1 });

  files.set(`${dataDir}/inbox-cat.jsonl`, `${JSON.stringify({ type: 'menu-closed', seq: 1 })}\n`);
  await inboxInterval.fn();
  const afterCloseIpc = JSON.parse(files.get(`${dataDir}/ipc.json`));
  assert.equal(afterCloseIpc.menu, null);

  for (const h of timeouts) global.clearTimeout(h);
});
