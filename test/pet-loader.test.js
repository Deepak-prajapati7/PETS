'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  listPets,
  loadPet,
  validatePet,
  getWindowSize,
  REQUIRED_ANIMATIONS,
} = require('../src/pet-loader');

const PROJECT_PETS = path.join(__dirname, '..', 'pets');

test('the bundled pet packs are valid', () => {
  const { pets, errors } = listPets();
  assert.deepEqual(errors, []);
  assert.deepEqual(
    pets.map((pet) => pet.id),
    ['cat', 'dog', 'elephant', 'lion']
  );

  for (const pet of pets) {
    assert.ok(pet.name);
    assert.equal(pet.frameWidth, 48);
    assert.equal(pet.frameHeight, 48);
    assert.equal(pet.scale, 3);
    for (const state of REQUIRED_ANIMATIONS) {
      assert.ok(pet.animations[state], `${pet.id} lacks ${state}`);
    }
  }
});

test('the cat pack exposes metadata and a window size', () => {
  const cat = loadPet('cat');
  assert.equal(cat.id, 'cat');
  assert.equal(cat.name, 'Cat');
  assert.match(cat.description, /tabby/);
  assert.equal(cat.animations.idle.frames, 8);

  assert.deepEqual(getWindowSize(cat), {
    width: 284,
    height: 244,
    spriteWidth: 144,
    spriteHeight: 144,
  });
});

test('each bundled pet declares the food it eats', () => {
  const foods = Object.fromEntries(
    ['cat', 'dog', 'elephant', 'lion'].map((id) => [id, loadPet(id).food])
  );
  assert.deepEqual(foods, { cat: 'fish', dog: 'meat', elephant: 'grass', lion: 'meat' });
});

test('food defaults to meat and rejects unknown kinds', () => {
  const base = {
    frameWidth: 32,
    frameHeight: 32,
    scale: 2,
    animations: Object.fromEntries(
      REQUIRED_ANIMATIONS.map((name) => [name, { file: `${name}.png`, frames: 1, fps: 4 }])
    ),
  };

  assert.equal(validatePet(base, { id: 'plain' }).food, 'meat');
  assert.equal(validatePet({ ...base, food: 'grass' }, { id: 'grazing' }).food, 'grass');
  assert.throws(() => validatePet({ ...base, food: 'pizza' }, { id: 'picky' }), /food/);
});

test('unknown and unsafe pet names are rejected clearly', () => {
  assert.throws(() => loadPet('unicorn'), /not installed/);
  assert.throws(() => loadPet('../cat'), /invalid pet name/);
  assert.throws(() => loadPet('cat/../dog'), /invalid pet name/);
});

test('validatePet rejects missing animations, bad dimensions and path traversal', () => {
  const valid = {
    name: 'Test',
    frameWidth: 32,
    frameHeight: 32,
    scale: 2,
    animations: Object.fromEntries(
      REQUIRED_ANIMATIONS.map((name) => [name, { file: `${name}.png`, frames: 2, fps: 4 }])
    ),
  };

  const loaded = validatePet(valid, { id: 'test' });
  assert.equal(loaded.id, 'test');
  assert.equal(loaded.name, 'Test');
  assert.equal(validatePet({ ...valid, bottomPadding: 0 }).bottomPadding, 0);
  assert.throws(() => validatePet({ ...valid, bottomPadding: -1 }), /non-negative/);

  const missing = structuredClone(valid);
  delete missing.animations.sleep;
  assert.throws(() => validatePet(missing), /missing required animation "sleep"/);

  assert.throws(() => validatePet({ ...valid, frameWidth: 0 }), /frameWidth/);
  assert.throws(() => validatePet({ ...valid, scale: 99 }), /scale/);

  const traversal = structuredClone(valid);
  traversal.animations.idle.file = '../idle.png';
  assert.throws(() => validatePet(traversal), /simple .png filename/);

  const badFrames = structuredClone(valid);
  badFrames.animations.idle.frames = 0;
  assert.throws(() => validatePet(badFrames), /frames/);
});

test('sheet dimensions must match the frame count in pet.json', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-pets-loader-'));
  const petDir = path.join(tempDir, 'mismatch');
  try {
    fs.mkdirSync(petDir);
    fs.cpSync(path.join(PROJECT_PETS, 'cat'), petDir, { recursive: true });

    const config = JSON.parse(fs.readFileSync(path.join(petDir, 'pet.json'), 'utf8'));
    config.animations.idle.frames = 5;
    fs.writeFileSync(path.join(petDir, 'pet.json'), JSON.stringify(config));

    assert.throws(() => loadPet('mismatch', { petsDir: tempDir }), /expected 240x48/);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('non-string, prototype-key and symlinked pet pack files are rejected', () => {
  assert.throws(() => loadPet(null), /invalid pet name/);
  assert.throws(() => loadPet('__proto__'), /invalid pet name/);
  assert.throws(() => loadPet('constructor'), /invalid pet name/);

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-pets-symlink-'));
  const petDir = path.join(tempDir, 'sympet');
  try {
    fs.mkdirSync(petDir);
    fs.cpSync(path.join(PROJECT_PETS, 'cat'), petDir, { recursive: true });
    fs.rmSync(path.join(petDir, 'idle.png'));
    try {
      fs.symlinkSync(path.join(PROJECT_PETS, 'dog', 'idle.png'), path.join(petDir, 'idle.png'));
    } catch {
      return;
    }
    assert.throws(() => loadPet('sympet', { petsDir: tempDir }), /symbolic link/);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
