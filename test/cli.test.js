'use strict';

/**
 * CLI tests. Every test runs the real `bin/cli.js` in a child process with a
 * throwaway data folder, so nothing touches the developer's saved pets.
 *
 * DESKTOP_PETS_NO_LAUNCH makes `run` report what it would start without
 * spawning the app, which keeps the suite headless.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const CLI = path.join(ROOT, 'bin', 'cli.js');
const pkg = require('../package.json');

let dataDir;

test.beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-pets-cli-'));
});

test.afterEach(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function run(args) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    env: {
      ...process.env,
      DESKTOP_PETS_DATA_DIR: dataDir,
      DESKTOP_PETS_NO_LAUNCH: '1',
    },
  });
}

test('--help explains the commands', () => {
  for (const args of [['--help'], ['help'], ['-h']]) {
    const result = run(args);
    assert.equal(result.status, 0);
    assert.match(result.stdout, /Usage:/);
    assert.match(result.stdout, /desktop-pets run <pet\.\.\.>/);
    assert.match(result.stdout, new RegExp(pkg.version.replace(/\./g, '\\.')));
  }
});

test('--version prints the package version', () => {
  for (const args of [['--version'], ['-v']]) {
    const result = run(args);
    assert.equal(result.status, 0);
    assert.equal(result.stdout.trim(), pkg.version);
  }
});

test('no command prints help and fails', () => {
  const result = run([]);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /Usage:/);
});

test('an unknown command fails with the help text', () => {
  const result = run(['dance']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /unknown command "dance"/);
  assert.match(result.stdout, /Usage:/);
});

test('list prints every bundled pet with its description', () => {
  const result = run(['list']);
  assert.equal(result.status, 0);
  for (const id of ['cat', 'dog', 'elephant', 'lion']) {
    assert.match(result.stdout, new RegExp(`^${id}\\s`, 'm'));
  }
  assert.match(result.stdout, /A sleepy orange tabby/);
  assert.match(result.stdout, /Run one with: desktop-pets run <pet>/);
});

test('stats on a fresh data folder says there is nothing saved', () => {
  const result = run(['stats']);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /No saved stats yet/);
  assert.match(result.stdout, /Run a pet first: desktop-pets run cat/);
});

test('stats prints saved hunger and happiness', () => {
  fs.writeFileSync(
    path.join(dataDir, 'state.json'),
    JSON.stringify({
      version: 1,
      pets: {
        cat: { hunger: 82.4, happiness: 61.9, updatedAt: Date.now() - 120_000 },
        dog: { hunger: 100, happiness: 100, updatedAt: Date.now() },
      },
    })
  );

  const result = run(['stats']);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /cat\s+82\s+62\s+2m ago/);
  assert.match(result.stdout, /dog\s+100\s+100\s+just now/);
});

test('reset restores one pet without touching the others', () => {
  fs.writeFileSync(
    path.join(dataDir, 'state.json'),
    JSON.stringify({
      version: 1,
      pets: { cat: { hunger: 1, happiness: 2, updatedAt: 1 }, dog: { hunger: 50, happiness: 50, updatedAt: 1 } },
    })
  );

  const result = run(['reset', 'cat']);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Reset Cat: hunger 100, happiness 100\./);

  const state = JSON.parse(fs.readFileSync(path.join(dataDir, 'state.json'), 'utf8'));
  assert.equal(state.pets.cat.hunger, 100);
  assert.equal(state.pets.dog.hunger, 50);
});

test('reset needs exactly one known pet', () => {
  const missing = run(['reset']);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /needs exactly one pet/);

  const unknown = run(['reset', 'unicorn']);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /unicorn.*not installed/);
});

test('run reports the pets it would start', () => {
  const single = run(['run', 'cat']);
  assert.equal(single.status, 0);
  assert.equal(single.stdout.trim(), 'Would launch Cat.');

  const multiple = run(['run', 'cat', 'dog']);
  assert.equal(multiple.status, 0);
  assert.equal(multiple.stdout.trim(), 'Would launch Cat, Golden Retriever.');

  const repeated = run(['run', 'cat', 'cat']);
  assert.equal(repeated.stdout.trim(), 'Would launch Cat.');
});

test('run without pets and with unknown pets fails clearly', () => {
  const empty = run(['run']);
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /"run" needs at least one pet/);

  const unknown = run(['run', 'cat', 'dragon', 'phoenix']);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /unknown pets: dragon, phoenix \(available: cat, dog, elephant, lion\)/);

  const traversal = run(['run', '../cat']);
  assert.equal(traversal.status, 1);
});

test('a corrupt state file does not break the CLI', () => {
  fs.writeFileSync(path.join(dataDir, 'state.json'), '{ not json');

  const warn = console.warn;
  console.warn = () => {};
  try {
    const result = run(['stats']);
    assert.equal(result.status, 0);
    assert.match(result.stdout, /No saved stats yet/);
  } finally {
    console.warn = warn;
  }

  const backups = fs.readdirSync(dataDir).filter((name) => name.startsWith('state.json.corrupt-'));
  assert.equal(backups.length, 1);
});

test('a malformed pet pack is reported and skipped by list', () => {
  const petsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-pets-packs-'));
  try {
    fs.mkdirSync(path.join(petsDir, 'cat'), { recursive: true });
    fs.writeFileSync(path.join(petsDir, 'cat', 'pet.json'), '{ broken');

    const result = spawnSync(process.execPath, [CLI, 'list'], {
      cwd: ROOT,
      encoding: 'utf8',
      env: {
        ...process.env,
        DESKTOP_PETS_DATA_DIR: dataDir,
        DESKTOP_PETS_PETS_DIR: petsDir,
        DESKTOP_PETS_NO_LAUNCH: '1',
      },
    });

    assert.equal(result.status, 0);
    assert.match(result.stdout, /No pet packs found\./);
    assert.match(result.stderr, /Skipped "cat"/);
  } finally {
    fs.rmSync(petsDir, { recursive: true, force: true });
  }
});
