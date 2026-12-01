'use strict';

/**
 * Pet pack loader and validator.
 *
 * A pet is a folder under pets/ containing pet.json and horizontal sprite
 * sheets. Nothing here is pet-specific: adding a folder adds a pet. Loader
 * errors are written for humans because they end up in the CLI and tray UI.
 */

const fs = require('node:fs');
const path = require('node:path');
const { REQUIRED_ANIMATIONS } = require('./pet-engine');
const { SAFE_ID, isSafeId } = require('./ipc-validation');

const DEFAULT_PETS_DIR = path.join(__dirname, '..', 'pets');
const FOOD_TYPES = Object.freeze(['meat', 'fish', 'grass', 'seeds']);
const DEFAULT_FOOD = 'meat';
const SAFE_NAME = SAFE_ID;
const SAFE_FILE = /^[a-z0-9][a-z0-9._-]*\.png$/i;

// Limits keep a broken or hostile pack from eating memory. They are far above
// anything a hand-drawn pixel pet needs (a bundled sheet is a few KB).
const LIMITS = Object.freeze({
  metadataLength: 200,
  descriptionLength: 1000,
  configBytes: 256 * 1024,
  sheetBytes: 8 * 1024 * 1024,
  packBytes: 32 * 1024 * 1024,
  sheetPixels: 16 * 1024 * 1024,
});

function petsDirectory() {
  return process.env.DESKTOP_PETS_PETS_DIR
    ? path.resolve(process.env.DESKTOP_PETS_PETS_DIR)
    : DEFAULT_PETS_DIR;
}

/** Directory names of installed pet packs, in stable alphabetical order. */
function listPetIds(directory = petsDirectory()) {
  let entries;
  try {
    entries = fs.readdirSync(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }

  return entries
    .filter((entry) => entry.isDirectory() && isSafeId(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));
}

/** Read a PNG's IHDR to confirm the sheet is a horizontal strip of frames. */
function readPngSize(file) {
  const buffer = Buffer.alloc(24);
  const fd = fs.openSync(file, 'r');
  try {
    const bytes = fs.readSync(fd, buffer, 0, 24, 0);
    if (bytes < 24) throw new Error('file is too short to be a PNG');
  } finally {
    fs.closeSync(fd);
  }

  const signature = buffer.subarray(0, 8).toString('hex');
  if (signature !== '89504e470d0a1a0a') throw new Error('not a PNG file');
  return {
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20),
  };
}

function asPositiveNumber(value, field) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) {
    throw new Error(`"${field}" must be a positive number`);
  }
  return number;
}

function asRequiredString(value, field, maxLength = LIMITS.metadataLength) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`"${field}" must be a non-empty string`);
  }
  const text = value.trim();
  if (text.length > maxLength) {
    throw new Error(`"${field}" must be ${maxLength} characters or fewer`);
  }
  return text;
}

function asOptionalString(value, field, maxLength) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new Error(`"${field}" must be a string`);
  const text = value.trim();
  if (text.length > maxLength) {
    throw new Error(`"${field}" must be ${maxLength} characters or fewer`);
  }
  return text;
}

/**
 * Validate an already-parsed pet.json object. Exported for contributors and
 * tests. The returned config is normalized and safe to pass to the engine.
 */
function validatePet(raw, options = {}) {
  const directory = options.directory ? path.resolve(options.directory) : null;
  const id = options.id === undefined ? 'pet' : options.id;
  if (!isSafeId(id)) {
    throw new Error(`invalid pet name "${String(id)}" (use letters, numbers, "-" or "_")`);
  }

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('pet.json must contain an object');
  }

  const name = raw.name === undefined ? id : asRequiredString(raw.name, 'name');
  const frameWidth = Math.round(asPositiveNumber(raw.frameWidth, 'frameWidth'));
  const frameHeight = Math.round(asPositiveNumber(raw.frameHeight, 'frameHeight'));
  const scale = asPositiveNumber(raw.scale, 'scale');

  if (frameWidth < 8 || frameWidth > 1024 || frameHeight < 8 || frameHeight > 1024) {
    throw new Error('frameWidth and frameHeight must be between 8 and 1024 pixels');
  }
  if (scale > 12) throw new Error('"scale" must be 12 or less');

  let food = DEFAULT_FOOD;
  if (raw.food !== undefined) {
    if (typeof raw.food !== 'string' || !FOOD_TYPES.includes(raw.food)) {
      throw new Error(`"food" must be one of ${FOOD_TYPES.join(', ')}`);
    }
    food = raw.food;
  }

  let bottomPadding = 8;
  if (raw.bottomPadding !== undefined) {
    const padding = Number(raw.bottomPadding);
    if (!Number.isFinite(padding) || padding < 0) {
      throw new Error('"bottomPadding" must be a non-negative number');
    }
    bottomPadding = Math.round(padding);
    if (bottomPadding > 64) throw new Error('"bottomPadding" must be 64 or less');
  }

  if (!raw.animations || typeof raw.animations !== 'object' || Array.isArray(raw.animations)) {
    throw new Error('"animations" must be an object');
  }

  const realDir = directory ? fs.realpathSync(directory) : null;
  const animations = {};
  let totalBytes = 0;
  for (const state of REQUIRED_ANIMATIONS) {
    const definition = raw.animations[state];
    if (!definition || typeof definition !== 'object' || Array.isArray(definition)) {
      throw new Error(`missing required animation "${state}"`);
    }

    const file = asRequiredString(definition.file, `animations.${state}.file`);
    if (!SAFE_FILE.test(file) || path.basename(file) !== file) {
      throw new Error(`animations.${state}.file must be a simple .png filename`);
    }

    const frames = Math.round(asPositiveNumber(definition.frames, `animations.${state}.frames`));
    const fps = asPositiveNumber(definition.fps, `animations.${state}.fps`);
    if (frames < 1 || frames > 120) {
      throw new Error(`animations.${state}.frames must be between 1 and 120`);
    }
    if (fps > 60) throw new Error(`animations.${state}.fps must be 60 or less`);

    const filePath = directory ? path.join(directory, file) : null;
    if (filePath) {
      let lstat;
      let stat;
      try {
        lstat = fs.lstatSync(filePath);
        if (lstat.isSymbolicLink()) {
          throw new Error(`animations.${state}.file must not be a symbolic link: ${file}`);
        }
        const realFile = fs.realpathSync(filePath);
        if (realFile !== path.join(realDir, file)) {
          throw new Error(`animations.${state}.file escapes the pack folder: ${file}`);
        }
        stat = fs.statSync(filePath);
      } catch (error) {
        if (error && /symbolic link|escapes/.test(error.message)) throw error;
        throw new Error(`animations.${state}.file is missing: ${file}`);
      }
      if (!stat.isFile() || stat.size === 0) {
        throw new Error(`animations.${state}.file is empty: ${file}`);
      }
      if (stat.size > LIMITS.sheetBytes) {
        throw new Error(
          `animations.${state}.file is ${Math.round(stat.size / 1024)} KB, ` +
            `over the ${Math.round(LIMITS.sheetBytes / 1024 / 1024)} MB limit`
        );
      }
      totalBytes += stat.size;
      if (totalBytes > LIMITS.packBytes) {
        throw new Error(
          `this pet pack is over ${Math.round(LIMITS.packBytes / 1024 / 1024)} MB of sprite sheets`
        );
      }

      const size = readPngSize(filePath);
      const expectedWidth = frameWidth * frames;
      if (size.width !== expectedWidth || size.height !== frameHeight) {
        throw new Error(
          `animations.${state}.file is ${size.width}x${size.height}, expected ${expectedWidth}x${frameHeight} ` +
            `(${frames} frames of ${frameWidth}x${frameHeight})`
        );
      }
      if (size.width * size.height > LIMITS.sheetPixels) {
        throw new Error(
          `animations.${state}.file is ${size.width}x${size.height}, over the ` +
            `${LIMITS.sheetPixels / 1024 / 1024} megapixel limit`
        );
      }
    }

    animations[state] = { file, frames, fps };
  }

  return {
    id,
    name,
    description: asOptionalString(raw.description, 'description', LIMITS.descriptionLength),
    author: asOptionalString(raw.author, 'author', LIMITS.metadataLength),
    version: asOptionalString(raw.version, 'version', LIMITS.metadataLength),
    frameWidth,
    frameHeight,
    scale,
    bottomPadding,
    food,
    animations,
    directory,
  };
}

/** Load and validate one pet pack by folder name. */
function loadPet(id, options = {}) {
  if (!isSafeId(id)) {
    throw new Error(`invalid pet name "${String(id)}" (use letters, numbers, "-" or "_")`);
  }

  const rootDir = path.resolve(options.petsDir || petsDirectory());
  const directory = path.join(rootDir, id);
  const configFile = path.join(directory, 'pet.json');

  let raw;
  try {
    const dirStat = fs.lstatSync(directory);
    if (dirStat.isSymbolicLink()) {
      throw new Error(`pet pack "${id}" must not be a symbolic link`);
    }
    const cfgLstat = fs.lstatSync(configFile);
    if (cfgLstat.isSymbolicLink()) {
      throw new Error('pet.json must not be a symbolic link');
    }
    const stat = fs.statSync(configFile);
    if (stat.size > LIMITS.configBytes) {
      throw new Error(`pet.json is ${Math.round(stat.size / 1024)} KB, too large to be a pet pack`);
    }
    raw = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new Error(`"${id}" is not installed (no pets/${id}/pet.json)`);
    }
    throw new Error(`could not read pets/${id}/pet.json: ${error.message}`);
  }

  return validatePet(raw, { directory, id });
}

/**
 * Load every installed pet. Invalid packs are skipped and reported in `errors`
 * instead of preventing valid pets from running.
 */
function listPets(options = {}) {
  const directory = options.petsDir || petsDirectory();
  const pets = [];
  const errors = [];

  for (const id of listPetIds(directory)) {
    try {
      pets.push(loadPet(id, { petsDir: directory }));
    } catch (error) {
      errors.push({ id, message: error.message });
    }
  }

  return { pets, errors };
}

/** Size of the transparent window needed for a pet, in CSS pixels. */
function getWindowSize(pet) {
  const spriteWidth = Math.round(pet.frameWidth * pet.scale);
  const spriteHeight = Math.round(pet.frameHeight * pet.scale);
  const bottomPadding = Number.isFinite(pet.bottomPadding) ? pet.bottomPadding : 8;
  return {
    width: Math.max(spriteWidth + 140, 240),
    height: spriteHeight + 92 + bottomPadding,
    spriteWidth,
    spriteHeight,
  };
}

module.exports = {
  DEFAULT_PETS_DIR,
  LIMITS,
  FOOD_TYPES,
  DEFAULT_FOOD,
  REQUIRED_ANIMATIONS,
  petsDirectory,
  listPetIds,
  listPets,
  loadPet,
  validatePet,
  getWindowSize,
};
