'use strict';

/**
 * Persistence for pet stats.
 *
 * Electron writes to app.getPath('userData') by calling configure(); the CLI
 * uses the same platform-specific default location without needing Electron,
 * so `desktop-pets stats` and the running app always agree.
 *
 * The file is a small JSON document:
 *   { "version": 1, "pets": { "cat": { "hunger": 82.4, "happiness": 90, "updatedAt": 170... } } }
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStats, applyOfflineDecay, clamp, round1 } = require('./pet-engine');

const APP_NAME = 'desktop-pets';
const STATE_VERSION = 1;

let configuredDir = null;

/** The same directory Electron's app.getPath('userData') returns. */
function defaultDataDir(platform = process.platform, env = process.env, home = os.homedir()) {
  if (env.DESKTOP_PETS_DATA_DIR) return path.resolve(env.DESKTOP_PETS_DATA_DIR);

  switch (platform) {
    case 'darwin':
      return path.join(home, 'Library', 'Application Support', APP_NAME);
    case 'win32':
      return path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), APP_NAME);
    default:
      return path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), APP_NAME);
  }
}

/**
 * Point the store at a specific directory. The Electron main process passes
 * app.getPath('userData'); tests use a temp folder.
 */
function configure(directory) {
  configuredDir = directory ? path.resolve(directory) : null;
}

function getDataDir() {
  return configuredDir || defaultDataDir();
}

function getStateFile() {
  return path.join(getDataDir(), 'state.json');
}

function emptyState() {
  return { version: STATE_VERSION, pets: {} };
}

function normalizeEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const stats = createStats(raw);
  const updatedAt = Number(raw.updatedAt);
  return {
    hunger: round1(clamp(stats.hunger, 0, 100)),
    happiness: round1(clamp(stats.happiness, 0, 100)),
    updatedAt: Number.isFinite(updatedAt) ? updatedAt : Date.now(),
  };
}

function normalizeState(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyState();
  const pets = {};
  if (raw.pets && typeof raw.pets === 'object' && !Array.isArray(raw.pets)) {
    for (const [name, entry] of Object.entries(raw.pets)) {
      if (typeof name !== 'string' || !name) continue;
      const normalized = normalizeEntry(entry);
      if (normalized) pets[name] = normalized;
    }
  }
  return { version: STATE_VERSION, pets };
}

/**
 * Read the state file. A missing file is normal. A corrupt file is moved aside
 * so the next save can start clean without destroying whatever was there.
 */
function loadState() {
  const file = getStateFile();
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return emptyState();
    console.warn(`[desktop-pets] could not read ${file}: ${error.message}`);
    return emptyState();
  }

  try {
    return normalizeState(JSON.parse(text));
  } catch (error) {
    const backup = `${file}.corrupt-${Date.now()}`;
    try {
      fs.renameSync(file, backup);
      console.warn(`[desktop-pets] state file was invalid; moved it to ${backup}`);
    } catch (renameError) {
      console.warn(`[desktop-pets] state file was invalid and could not be backed up: ${renameError.message}`);
    }
    return emptyState();
  }
}

function writeState(state) {
  const directory = getDataDir();
  const file = getStateFile();
  const temp = `${file}.${process.pid}.tmp`;

  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');

  try {
    fs.renameSync(temp, file);
  } catch (error) {
    // Windows can refuse to replace a file that another process has open.
    if (error.code === 'EPERM' || error.code === 'EEXIST') {
      fs.rmSync(file, { force: true });
      fs.renameSync(temp, file);
    } else {
      throw error;
    }
  }
}

function saveState(state) {
  writeState(normalizeState(state));
}

/** Raw saved entry for a pet, or null if it has never been saved. */
function getPetState(name) {
  const state = loadState();
  return state.pets[name] || null;
}

/**
 * Save one or more pets in a single atomic write.
 * @param {Record<string, {hunger:number,happiness:number,updatedAt?:number}>} entries
 */
function savePetStates(entries) {
  const state = loadState();
  const now = Date.now();
  for (const [name, entry] of Object.entries(entries)) {
    if (!entry) continue;
    const stats = createStats(entry);
    state.pets[name] = {
      hunger: round1(stats.hunger),
      happiness: round1(stats.happiness),
      updatedAt: Number.isFinite(entry.updatedAt) ? entry.updatedAt : now,
    };
  }
  saveState(state);
  return state;
}

function savePetState(name, entry) {
  return savePetStates({ [name]: entry }).pets[name];
}

/**
 * Load a pet's stats and apply offline decay. Returns fresh defaults for a new
 * pet. `elapsedMs` is useful for logging what happened while the app was closed.
 */
function loadPetStats(name, now = Date.now()) {
  const saved = getPetState(name);
  if (!saved) {
    return { stats: createStats(), saved: false, elapsedMs: 0, updatedAt: null };
  }
  const elapsedMs = Math.max(0, now - saved.updatedAt);
  return {
    stats: applyOfflineDecay(saved, elapsedMs),
    saved: true,
    elapsedMs,
    updatedAt: saved.updatedAt,
  };
}

/** Reset a pet to full hunger/happiness and stamp it as saved now. */
function resetPetState(name, now = Date.now()) {
  const defaultStats = createStats();
  savePetState(name, { ...defaultStats, updatedAt: now });
  return {
    name,
    hunger: defaultStats.hunger,
    happiness: defaultStats.happiness,
    updatedAt: now,
  };
}

/** All saved pets, newest first. Used by `desktop-pets stats`. */
function listPetStates() {
  const state = loadState();
  return Object.entries(state.pets)
    .map(([name, entry]) => ({ name, ...entry }))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

module.exports = {
  APP_NAME,
  STATE_VERSION,
  configure,
  getDataDir,
  getStateFile,
  defaultDataDir,
  loadState,
  saveState,
  getPetState,
  savePetState,
  savePetStates,
  loadPetStats,
  resetPetState,
  listPetStates,
};
