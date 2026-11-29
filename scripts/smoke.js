#!/usr/bin/env node
'use strict';

/**
 * Development smoke test.
 *
 * Launches the real Electron app with cat and dog in a throwaway data folder,
 * lets it run its feed/play demo, captures transparent-window screenshots and
 * verifies that no renderer errors were reported. The terminal prints where
 * the screenshots are, so they can be opened for a visual check.
 *
 * Usage: npm run smoke
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const outputDir = path.join(os.tmpdir(), `desktop-pets-smoke-${Date.now()}`);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-pets-smoke-data-'));

fs.mkdirSync(outputDir, { recursive: true });

let electronBinary;
try {
  electronBinary = require('electron');
} catch (error) {
  console.error(`Electron is not installed. Run "npm install" first.\n${error.message}`);
  process.exit(1);
}

console.log(`Smoke-test data: ${dataDir}`);
console.log(`Screenshots:     ${outputDir}\n`);

// A dedicated Chromium profile keeps the smoke test from touching the real
// app's cache or fighting it for the single-instance lock.
const electronDataDir = path.join(dataDir, 'electron');

const result = spawnSync(
  electronBinary,
  [`--user-data-dir=${electronDataDir}`, ROOT, '--pets', 'cat', 'dog'],
  {
    env: {
      ...process.env,
      DESKTOP_PETS_SMOKE: '1',
      DESKTOP_PETS_SMOKE_OUT: outputDir,
      DESKTOP_PETS_DATA_DIR: dataDir,
    },
    stdio: 'inherit',
    timeout: 45_000,
  }
);

fs.rmSync(dataDir, { recursive: true, force: true });

if (result.error) {
  console.error(`\nSmoke test could not finish: ${result.error.message}`);
  process.exit(1);
}

const expected = [
  'idle-cat.png',
  'idle-dog.png',
  'food.png',
  'feeding.png',
  'feeding-right.png',
  'playing.png',
  'sleeping.png',
  'hungry.png',
  'happy.png',
  'stats.png',
  'state.json',
];
const missing = expected.filter((file) => !fs.existsSync(path.join(outputDir, file)));

if (missing.length > 0) {
  console.error(`\nMissing smoke-test output: ${missing.join(', ')}`);
  process.exit(1);
}

const report = JSON.parse(fs.readFileSync(path.join(outputDir, 'state.json'), 'utf8'));
if (report.smokeErrors && report.smokeErrors.length > 0) {
  console.error('\nRenderer errors:');
  for (const error of report.smokeErrors) console.error(`  - ${error}`);
  process.exit(1);
}

console.log(`\nSmoke test passed. Open the screenshots here:\n  ${outputDir}`);
for (const file of expected.filter((name) => name.endsWith('.png'))) {
  console.log(`  ${path.join(outputDir, file)}`);
}
process.exit(result.status === 0 ? 0 : 1);
