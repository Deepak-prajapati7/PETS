'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const store = require('../src/store');

let tempDir;

test.beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-pets-store-'));
  store.configure(tempDir);
});

test.afterEach(() => {
  store.configure(null);
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('missing state loads as an empty document', () => {
  assert.deepEqual(store.loadState(), { version: 1, pets: {} });
  assert.equal(store.getPetState('cat'), null);
  assert.deepEqual(store.listPetStates(), []);
});

test('stats round-trip through state.json', () => {
  const saved = store.savePetState('cat', {
    hunger: 72.4,
    happiness: 91.2,
    updatedAt: 123456,
  });

  assert.deepEqual(saved, { hunger: 72.4, happiness: 91.2, updatedAt: 123456 });
  assert.deepEqual(store.getPetState('cat'), saved);

  const file = path.join(tempDir, 'state.json');
  const document = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(document.version, 1);
  assert.equal(document.pets.cat.hunger, 72.4);
  assert.equal(document.pets.cat.updatedAt, 123456);
});

test('multiple pets are saved independently', () => {
  store.savePetStates({
    cat: { hunger: 100, happiness: 80, updatedAt: 2000 },
    dog: { hunger: 40, happiness: 60, updatedAt: 1000 },
  });

  assert.equal(store.getPetState('cat').hunger, 100);
  assert.equal(store.getPetState('dog').hunger, 40);

  const listed = store.listPetStates();
  assert.deepEqual(
    listed.map((pet) => pet.name),
    ['cat', 'dog']
  );
});

test('saving one pet does not erase another', () => {
  store.savePetState('cat', { hunger: 50, happiness: 50, updatedAt: 1 });
  store.savePetState('dog', { hunger: 70, happiness: 70, updatedAt: 2 });
  assert.equal(store.getPetState('cat').hunger, 50);
  assert.equal(store.getPetState('dog').hunger, 70);
});

test('reset restores full stats and stamps the save time', () => {
  store.savePetState('cat', { hunger: 3, happiness: 7, updatedAt: 1 });
  const reset = store.resetPetState('cat', 5000);
  assert.deepEqual(reset, { name: 'cat', hunger: 100, happiness: 100, updatedAt: 5000 });
  assert.deepEqual(store.getPetState('cat'), { hunger: 100, happiness: 100, updatedAt: 5000 });
});

test('loading applies offline decay based on updatedAt', () => {
  const now = 10_000_000;
  const oneHourAgo = now - 60 * 60 * 1000;
  store.savePetState('cat', { hunger: 100, happiness: 100, updatedAt: oneHourAgo });

  const loaded = store.loadPetStats('cat', now);
  assert.equal(loaded.saved, true);
  assert.equal(loaded.elapsedMs, 60 * 60 * 1000);
  assert.equal(loaded.stats.hunger, 85);
  assert.equal(loaded.stats.happiness, 88);
});

test('loading a brand-new pet gives full stats without writing', () => {
  const loaded = store.loadPetStats('cat', 1000);
  assert.equal(loaded.saved, false);
  assert.deepEqual(loaded.stats, { hunger: 100, happiness: 100 });
  assert.equal(store.getPetState('cat'), null);
});

test('offline decay caps prevent pets from dying after a long absence', () => {
  const now = 100 * 24 * 60 * 60 * 1000;
  store.savePetState('cat', { hunger: 100, happiness: 100, updatedAt: 0 });
  const loaded = store.loadPetStats('cat', now);
  assert.equal(loaded.stats.hunger, 45);
  assert.equal(loaded.stats.happiness, 55);
});

test('a corrupt state file is backed up instead of crashing', () => {
  const file = path.join(tempDir, 'state.json');
  fs.writeFileSync(file, '{ this is not json');

  const originalWarn = console.warn;
  console.warn = () => {};
  try {
    assert.deepEqual(store.loadState(), { version: 1, pets: {} });
  } finally {
    console.warn = originalWarn;
  }

  const backups = fs.readdirSync(tempDir).filter((name) => name.startsWith('state.json.corrupt-'));
  assert.equal(backups.length, 1);
  assert.equal(fs.readFileSync(path.join(tempDir, backups[0]), 'utf8'), '{ this is not json');
});

test('invalid saved values are normalized', () => {
  const file = path.join(tempDir, 'state.json');
  fs.writeFileSync(
    file,
    JSON.stringify({
      version: 999,
      pets: {
        cat: { hunger: 500, happiness: -10, updatedAt: 123 },
        broken: null,
      },
    })
  );

  const loaded = store.loadState();
  assert.equal(loaded.version, 1);
  assert.deepEqual(loaded.pets.cat, { hunger: 100, happiness: 0, updatedAt: 123 });
  assert.equal(loaded.pets.broken, undefined);
});

test('defaultDataDir follows each platform convention', () => {
  const env = {};
  const appId = store.APP_NAME;
  assert.equal(
    store.defaultDataDir('darwin', env, '/Users/example'),
    path.join('/Users/example', 'Library', 'Application Support', appId)
  );
  assert.equal(
    store.defaultDataDir('win32', { APPDATA: 'C:\\Users\\example\\AppData\\Roaming' }, 'C:\\Users\\example'),
    path.join('C:\\Users\\example\\AppData\\Roaming', appId)
  );
  assert.equal(
    store.defaultDataDir('linux', { XDG_CONFIG_HOME: '/home/example/.config' }, '/home/example'),
    path.join('/home/example/.config', appId)
  );
  assert.equal(
    store.defaultDataDir('linux', {}, '/home/example'),
    path.join('/home/example', '.config', appId)
  );
  assert.equal(
    store.defaultDataDir('linux', { DESKTOP_PETS_DATA_DIR: '/tmp/custom' }, '/home/example'),
    '/tmp/custom'
  );
});

test('the data folder matches the Neutralino applicationId', () => {
  // neutralino.config.json sets dataLocation "system", so the app writes to
  // this folder; the CLI must resolve the same one.
  const config = JSON.parse(
    fs.readFileSync(path.join(__dirname, '..', 'neutralino.config.json'), 'utf8')
  );
  assert.equal(store.APP_NAME, config.applicationId);
  assert.equal(store.legacyDataDir('linux', {}, '/home/example').endsWith('desktop-pets'), true);
});

test('stats from the retired Electron folder are migrated once', () => {
  const legacyFile = path.join(tempDir, 'legacy-state.json');
  const targetFile = path.join(tempDir, 'new', 'state.json');
  fs.writeFileSync(legacyFile, JSON.stringify({ version: 1, pets: { cat: { hunger: 42 } } }));

  assert.equal(store.migrateLegacyState(targetFile, legacyFile), true);
  assert.equal(fs.readFileSync(targetFile, 'utf8'), fs.readFileSync(legacyFile, 'utf8'));

  // Nothing to copy on the next start.
  assert.equal(store.migrateLegacyState(targetFile, legacyFile), false);
  assert.equal(store.migrateLegacyState(targetFile, path.join(tempDir, 'missing.json')), false);
});

test('corrupt state backups are capped instead of piling up', () => {
  const file = path.join(tempDir, 'state.json');
  const originalWarn = console.warn;
  console.warn = () => {};
  try {
    for (let i = 0; i < 6; i += 1) {
      fs.writeFileSync(file, `{ broken ${i}`);
      store.loadState();
    }
  } finally {
    console.warn = originalWarn;
  }

  const backups = fs.readdirSync(tempDir).filter((name) => name.startsWith('state.json.corrupt-'));
  assert.equal(backups.length, store.MAX_CORRUPT_BACKUPS);
});

test('unsafe pet ids and invalid data directories are rejected by store', () => {
  const file = path.join(tempDir, 'state.json');
  fs.writeFileSync(
    file,
    '{"version":1,"pets":{"__proto__":{"hunger":10,"happiness":10},"constructor":{"hunger":10,"happiness":10},"../evil":{"hunger":10,"happiness":10},"cat":{"hunger":88,"happiness":77,"updatedAt":100}}}'
  );

  const loaded = store.loadState();
  assert.deepEqual(Object.keys(loaded.pets), ['cat']);
  assert.equal(Object.getPrototypeOf(loaded.pets), Object.prototype);

  assert.throws(() => store.savePetState('__proto__', { hunger: 50, happiness: 50 }), /invalid pet name/);
  assert.throws(() => store.savePetState('../cat', { hunger: 50, happiness: 50 }), /invalid pet name/);
  assert.throws(() => store.resetPetState('constructor'), /invalid pet name/);
  assert.throws(() => store.configure('/tmp/bad\0dir'), /invalid data directory/);
  assert.throws(
    () => store.defaultDataDir('linux', { DESKTOP_PETS_DATA_DIR: '/tmp/bad\0dir' }, '/home/example'),
    /invalid DESKTOP_PETS_DATA_DIR/
  );
});
