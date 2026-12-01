#!/usr/bin/env node
'use strict';

/**
 * desktop-pets command line interface.
 *
 * `run` validates the pets, then launches the Neutralino app detached so the
 * terminal is immediately usable again. Everything else (list/stats/reset) is
 * plain Node and reads the same JSON state file the app uses.
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const pkg = require('../package.json');
const store = require('../src/store');
const { listPets, loadPet } = require('../src/pet-loader');

function printHelp() {
  console.log(`desktop-pets v${pkg.version}
Animated pixel pets that live on your desktop.

Usage:
  desktop-pets run <pet...>   Launch one or more pets
  desktop-pets list           List installed pet packs
  desktop-pets stats          Show saved stats
  desktop-pets reset <pet>    Reset a pet's hunger and happiness
  desktop-pets --help         Show this help
  desktop-pets --version      Print the version

Examples:
  desktop-pets run cat
  desktop-pets run cat dog

Install with: npm install -g github:Deepak-prajapati7/PETS

Pets keep running in the background. Right-click a pet for Feed, Sleep, Wake,
Running, Playing, Jumping, Stats and Quit, or use the tray icon.
Data folder: ${store.getDataDir()}`);
}

function fail(message, withHelp = false) {
  console.error(`desktop-pets: ${message}`);
  if (withHelp) {
    console.error('');
    printHelp();
  }
  process.exitCode = 1;
}

// The packaged app ships the Neutralino runtime next to this file, so `run`
// launches that binary instead of an Electron install.
function runtimeName() {
  switch (process.platform) {
    case 'darwin':
      return process.arch === 'arm64' ? 'neutralino-mac_arm64' : 'neutralino-mac_x64';
    case 'win32':
      return 'neutralino-win_x64.exe';
    default:
      return process.arch === 'arm64' ? 'neutralino-linux_arm64' : 'neutralino-linux_x64';
  }
}

function resolveRuntime() {
  const name = runtimeName();
  const binary = path.join(__dirname, name);
  if (!fs.existsSync(binary)) {
    throw new Error(
      `the bundled runtime ${name} is missing.\n` +
        `The npm package does not ship platform binaries. Use an extracted release\n` +
        `archive from the releases page, or in a checkout run \`npm run runtime\` once.`
    );
  }
  return { binary, name };
}

// Neutralino has no single-instance guard of its own: a second `run` would add
// a second controller (and a second tray), so check for the runtime first.
function appIsRunning(name) {
  try {
    if (process.platform === 'win32') {
      const out = spawnSync('tasklist', ['/FI', `IMAGENAME eq ${name}`, '/NH'], {
        encoding: 'utf8',
      });
      return String(out.stdout || '').toLowerCase().includes(name.toLowerCase());
    }
    return spawnSync('pgrep', ['-x', name]).status === 0;
  } catch {
    return false;
  }
}

function launch(names, petsById) {
  const labels = names.map((name) => petsById.get(name).name).join(', ');

  // Test seam: `npm test` must not open real windows. Nothing sets this during
  // normal use, so the CLI behaves exactly as before.
  if (process.env.DESKTOP_PETS_NO_LAUNCH === '1') {
    console.log(`Would launch ${labels}.`);
    return;
  }

  let runtime;
  try {
    runtime = resolveRuntime();
  } catch (error) {
    fail(error.message);
    return;
  }

  if (appIsRunning(runtime.name)) {
    console.log('desktop-pets is already running. Use the tray icon to add or remove pets.');
    return;
  }

  const appRoot = path.resolve(__dirname, '..');
  const args = ['--load-dir-res', `--path=${appRoot}`];
  // Keep the app on the same data folder the CLI reads (DESKTOP_PETS_DATA_DIR).
  if (process.env.DESKTOP_PETS_DATA_DIR) {
    args.push(`--desktop-pets-data-dir=${path.resolve(process.env.DESKTOP_PETS_DATA_DIR)}`);
  }

  let child;
  try {
    child = spawn(runtime.binary, args, {
      cwd: appRoot,
      detached: process.platform !== 'win32',
      stdio: 'ignore',
      windowsHide: true,
      env: { ...process.env, DESKTOP_PETS_LAUNCH: names.join(',') },
    });
  } catch (error) {
    fail(`could not launch desktop-pets: ${error.message}`);
    return;
  }

  child.on('error', (error) => {
    console.error(`desktop-pets: the app failed to start: ${error.message}`);
  });
  child.unref();

  console.log(`Launching ${labels}...`);
  console.log('Pets keep running in the background.');
  console.log(
    'Right-click a pet for Feed, Sleep, Wake, Running, Playing, Jumping, Stats and Quit.'
  );
}

function commandRun(args) {
  const names = [...new Set(args.filter((arg) => !arg.startsWith('-')))];
  if (names.length === 0) {
    fail('"run" needs at least one pet, for example: desktop-pets run cat', true);
    return;
  }

  const { pets } = listPets();
  const petsById = new Map(pets.map((pet) => [pet.id, pet]));
  const unknown = names.filter((name) => !petsById.has(name));

  if (unknown.length > 0) {
    const available = pets.length
      ? pets.map((pet) => pet.id).join(', ')
      : 'none - add a pet pack to the pets/ folder';
    fail(`unknown pet${unknown.length > 1 ? 's' : ''}: ${unknown.join(', ')} (available: ${available})`);
    return;
  }

  launch(names, petsById);
}

function commandList() {
  const { pets, errors } = listPets();

  if (pets.length === 0) {
    console.log('No pet packs found.');
  } else {
    const idWidth = Math.max(2, ...pets.map((pet) => pet.id.length));
    console.log('Available pets:\n');
    console.log(`${'ID'.padEnd(idWidth)}  NAME`);
    for (const pet of pets) {
      console.log(`${pet.id.padEnd(idWidth)}  ${pet.name}`);
      if (pet.description) console.log(`${' '.repeat(idWidth)}  ${pet.description}`);
    }
  }

  for (const error of errors) {
    console.error(`\nSkipped "${error.id}": ${error.message}`);
  }

  console.log('\nRun one with: desktop-pets run <pet>');
}

function formatRelative(timestamp) {
  const delta = Date.now() - Number(timestamp);
  if (!Number.isFinite(delta) || delta < 60_000) return 'just now';
  const minutes = Math.floor(delta / 60_000);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function commandStats() {
  const saved = store.listPetStates();

  if (saved.length === 0) {
    console.log('No saved stats yet.');
    console.log('Run a pet first: desktop-pets run cat');
    return;
  }

  const nameWidth = Math.max(3, ...saved.map((entry) => entry.name.length));
  console.log(
    `${'PET'.padEnd(nameWidth)}  ${'HUNGER'.padEnd(6)}  ${'HAPPINESS'.padEnd(9)}  LAST SAVED`
  );

  for (const entry of saved) {
    console.log(
      `${entry.name.padEnd(nameWidth)}  ${String(Math.round(entry.hunger)).padEnd(6)}  ` +
        `${String(Math.round(entry.happiness)).padEnd(9)}  ${formatRelative(entry.updatedAt)}`
    );
  }

  console.log('\nStats decay gently while the app is closed; offline decay is applied at launch.');
  console.log(`Saved in: ${store.getStateFile()}`);
}

function commandReset(args) {
  const names = args.filter((arg) => !arg.startsWith('-'));

  if (names.length !== 1) {
    fail('"reset" needs exactly one pet, for example: desktop-pets reset cat', true);
    return;
  }

  const name = names[0];
  let pet;
  try {
    pet = loadPet(name);
  } catch (error) {
    fail(error.message);
    return;
  }

  const reset = store.resetPetState(name);
  console.log(`Reset ${pet.name}: hunger ${reset.hunger}, happiness ${reset.happiness}.`);
  console.log('If this pet is currently running, restart it to use the reset stats.');
}

function main() {
  const args = process.argv.slice(2);
  const command = args[0];

  if (!command) {
    printHelp();
    process.exitCode = 1;
    return;
  }

  if (command === '--help' || command === '-h' || command === 'help') {
    printHelp();
    return;
  }

  if (command === '--version' || command === '-v') {
    console.log(pkg.version);
    return;
  }

  if (args.includes('--help') || args.includes('-h')) {
    printHelp();
    return;
  }

  switch (command) {
    case 'run':
      commandRun(args.slice(1));
      break;
    case 'list':
      commandList();
      break;
    case 'stats':
      commandStats();
      break;
    case 'reset':
      commandReset(args.slice(1));
      break;
    default:
      fail(`unknown command "${command}"`, true);
  }
}

main();
