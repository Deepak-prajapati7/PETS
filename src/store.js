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
const { isSafeId, isSafeDataDir } = require('./ipc-validation');

// The Neutralino runtime stores app data under the applicationId from
// neutralino.config.json, so the CLI has to use the exact same folder to see
// the stats the running app writes.
const APP_NAME = 'io.github.desktoppets.app';
// The retired Electron build used `desktop-pets`; its state is migrated once.
const LEGACY_APP_NAME = 'desktop-pets';
const STATE_VERSION = 1;
const MAX_CORRUPT_BACKUPS = 3;

let configuredDir = null;

function platformDir(name, platform, env, home) {
  if (env.DESKTOP_PETS_DATA_DIR) {
    if (!isSafeDataDir(env.DESKTOP_PETS_DATA_DIR)) {
      throw new Error('invalid DESKTOP_PETS_DATA_DIR');
    }
    return path.resolve(env.DESKTOP_PETS_DATA_DIR);
  }

  switch (platform) {
    case 'darwin':
      return path.join(home, 'Library', 'Application Support', name);
    case 'win32':
      return path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), name);
    default:
      return path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), name);
  }
}

/** Per-platform application data folder shared with the app. */
function defaultDataDir(platform = process.platform, env = process.env, home = os.homedir()) {
  return platformDir(APP_NAME, platform, env, home);
}

/** Where the Electron development build kept its state. */
function legacyDataDir(platform = process.platform, env = process.env, home = os.homedir()) {
  return platformDir(LEGACY_APP_NAME, platform, env, home);
}

/**
 * Point the store at a specific directory. The Electron main process passes
 * app.getPath('userData'); tests use a temp folder.
 */
function configure(directory) {
  if (directory === null || directory === undefined || directory === '') {
    configuredDir = null;
    return;
  }
  if (!isSafeDataDir(directory)) {
    throw new Error('invalid data directory');
  }
  configuredDir = path.resolve(directory);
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

/**
 * Schema migrations run in order until the document reaches STATE_VERSION.
 * Add a step here (for example `1: migrateV1ToV2`) instead of changing the
 * shape of `normalizeEntry`; existing user state must keep loading.
 */
const MIGRATIONS = {};

function migrate(raw) {
  let state = raw;
  let version = Number.isInteger(state.version) ? state.version : 1;
  while (version < STATE_VERSION) {
    const step = MIGRATIONS[version];
    if (typeof step !== 'function') break;
    state = step(state);
    version = Number.isInteger(state.version) ? state.version : version + 1;
  }
  return state;
}

function normalizeState(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyState();
  const pets = {};
  raw = migrate(raw);
  if (raw.pets && typeof raw.pets === 'object' && !Array.isArray(raw.pets)) {
    for (const [name, entry] of Object.entries(raw.pets)) {
      if (!Object.hasOwn(raw.pets, name) || !isSafeId(name)) continue;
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
/**
 * Keep the newest few corrupt backups. A state file that keeps failing (for
 * example a read-only folder) must not fill the disk with copies.
 */
function pruneCorruptBackups(file, keep = MAX_CORRUPT_BACKUPS) {
  const directory = path.dirname(file);
  const prefix = `${path.basename(file)}.corrupt-`;
  let names;
  try {
    names = fs.readdirSync(directory).filter((name) => name.startsWith(prefix)).sort();
  } catch {
    return;
  }
  for (const name of names.slice(0, Math.max(0, names.length - keep))) {
    try {
      fs.rmSync(path.join(directory, name), { force: true });
    } catch {
      /* a leftover backup is harmless */
    }
  }
}

/**
 * Copy the state file written by the retired Electron build into the folder the
 * Neutralino app uses. Only runs once, and only when no state exists yet.
 */
function migrateLegacyState(file, legacy = path.join(legacyDataDir(), 'state.json')) {
  if (path.resolve(legacy) === path.resolve(file)) return false;
  if (fs.existsSync(file)) return false;

  let text;
  try {
    text = fs.readFileSync(legacy, 'utf8');
  } catch {
    return false;
  }

  const temp = `${file}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(temp, text, 'utf8');
    fs.renameSync(temp, file);
    console.warn('[desktop-pets] migrated saved stats from previous app data folder');
    return true;
  } catch (error) {
    try {
      fs.rmSync(temp, { force: true });
    } catch {
      /* ignore */
    }
    console.warn(`[desktop-pets] could not migrate legacy stats: ${error.message}`);
    return false;
  }
}

function loadState() {
  const file = getStateFile();
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') {
      // Only the default folder inherits the retired Electron state; an
      // explicitly configured folder (tests, DESKTOP_PETS_DATA_DIR) stays dry.
      if (!configuredDir && migrateLegacyState(file)) return loadState();
      return emptyState();
    }
    console.warn(`[desktop-pets] could not read state.json: ${error.message}`);
    return emptyState();
  }

  try {
    return normalizeState(JSON.parse(text));
  } catch (error) {
    pruneCorruptBackups(file, MAX_CORRUPT_BACKUPS - 1);
    // A counter keeps two failures in the same millisecond from overwriting
    // each other, which would silently lose the earlier copy.
    let backup = `${file}.corrupt-${Date.now()}`;
    for (let n = 2; fs.existsSync(backup); n += 1) backup = `${file}.corrupt-${Date.now()}-${n}`;
    try {
      fs.renameSync(file, backup);
      console.warn(`[desktop-pets] state.json was invalid; backed up to ${path.basename(backup)}`);
    } catch (renameError) {
      console.warn(`[desktop-pets] state.json was invalid and could not be backed up: ${renameError.message}`);
    }
    return emptyState();
  }
}

function writeState(state) {
  const directory = getDataDir();
  const file = getStateFile();
  const temp = `${file}.${process.pid}.tmp`;

  fs.mkdirSync(directory, { recursive: true });

  try {
    fs.writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');

    try {
      fs.renameSync(temp, file);
    } catch (error) {
      // Windows can refuse to replace a file that another process has open.
      if (error.code === 'EPERM' || error.code === 'EEXIST' || error.code === 'EBUSY') {
        fs.rmSync(file, { force: true });
        fs.renameSync(temp, file);
      } else {
        throw error;
      }
    }
  } finally {
    // A failed write must not leave temp files behind.
    try {
      fs.rmSync(temp, { force: true });
    } catch {
      /* already renamed or gone */
    }
  }
}

function saveState(state) {
  writeState(normalizeState(state));
}

/** Raw saved entry for a pet, or null if it has never been saved. */
function getPetState(name) {
  if (!isSafeId(name)) return null;
  const state = loadState();
  return Object.hasOwn(state.pets, name) ? state.pets[name] : null;
}

/**
 * Save one or more pets in a single atomic write.
 * @param {Record<string, {hunger:number,happiness:number,updatedAt?:number}>} entries
 */
function savePetStates(entries) {
  if (!entries || typeof entries !== 'object' || Array.isArray(entries)) {
    throw new TypeError('entries must be an object');
  }
  const state = loadState();
  const now = Date.now();
  for (const [name, entry] of Object.entries(entries)) {
    if (!Object.hasOwn(entries, name) || !isSafeId(name)) {
      throw new Error(`invalid pet name "${String(name)}"`);
    }
    if (!entry || typeof entry !== 'object') continue;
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
  if (!isSafeId(name)) throw new Error(`invalid pet name "${String(name)}"`);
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
  if (!isSafeId(name)) throw new Error(`invalid pet name "${String(name)}"`);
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
  LEGACY_APP_NAME,
  STATE_VERSION,
  MAX_CORRUPT_BACKUPS,
  configure,
  getDataDir,
  getStateFile,
  defaultDataDir,
  legacyDataDir,
  migrateLegacyState,
  loadState,
  saveState,
  getPetState,
  savePetState,
  savePetStates,
  loadPetStats,
  resetPetState,
  listPetStates,
};
