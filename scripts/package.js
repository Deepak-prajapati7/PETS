#!/usr/bin/env node
'use strict';

// Builds compressed release archives of the app payload in dist/.
//
//   node scripts/package.js            # current platform
//   node scripts/package.js --all      # every platform
//   node scripts/package.js win linux  # selected platforms
//
// Each archive holds only what the app needs at runtime: the Neutralino
// binary for that platform, the config, resources/, src/, pets/ and assets/.

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const LAUNCH_DIR = path.join(ROOT, '.tmp', 'launch');

const SHARED = [
  'neutralino.config.json',
  'package.json',
  'LICENSE',
  'ARTWORK-LICENSE.md',
  'bin/cli.js',
  'scripts/install-runtime.js',
  'resources',
  'src',
  'pets',
  'assets',
];

const RUNTIMES = {
  'mac-arm64': 'bin/neutralino-mac_arm64',
  'mac-x64': 'bin/neutralino-mac_x64',
  'mac-universal': 'bin/neutralino-mac_universal',
  'linux-x64': 'bin/neutralino-linux_x64',
  'linux-arm64': 'bin/neutralino-linux_arm64',
  'linux-armhf': 'bin/neutralino-linux_armhf',
  'win-x64': 'bin/neutralino-win_x64.exe',
};

function hostPlatform() {
  const os = process.platform;
  if (os === 'darwin') {
    return process.arch === 'arm64' ? 'mac-arm64' : 'mac-x64';
  }
  if (os === 'win32') {
    return 'win-x64';
  }
  return process.arch === 'arm64' ? 'linux-arm64' : 'linux-x64';
}

function parseTargets(argv) {
  const args = argv.filter((a) => !a.startsWith('-'));
  if (argv.includes('--all')) {
    return Object.keys(RUNTIMES);
  }
  if (args.length === 0) {
    return [hostPlatform()];
  }
  const unknown = args.filter((a) => !RUNTIMES[a]);
  if (unknown.length > 0) {
    throw new Error(
      `Unknown platform(s): ${unknown.join(', ')}\nKnown: ${Object.keys(RUNTIMES).join(', ')}`
    );
  }
  return args;
}

function readSize(file) {
  return fs.statSync(file).size;
}

function formatSize(bytes) {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${Math.round(bytes / 1024)} KB`;
}

/**
 * Write the launchers that ship next to the runtime, so an extracted archive
 * starts with ./desktop-pets instead of a 22 MB binary name.
 */
function writeLaunchers(target, runtime) {
  const directory = path.join(LAUNCH_DIR, target);
  fs.mkdirSync(directory, { recursive: true });

  const unix = `#!/bin/sh\n# desktop-pets launcher: runs the Neutralino runtime in this folder.\ncd "$(dirname "$0")" || exit 1\nexec "./${path.basename(runtime)}" --load-dir-res --path="$(pwd)" "$@"\n`;
  fs.writeFileSync(path.join(directory, 'desktop-pets'), unix, { mode: 0o755 });

  const windows = [
    '@echo off',
    'rem desktop-pets launcher: runs the Neutralino runtime in this folder.',
    'cd /d "%~dp0"',
    `start "" "${path.basename(runtime)}" --load-dir-res --path="%CD%" %*`,
    '',
  ].join('\r\n');
  fs.writeFileSync(path.join(directory, 'desktop-pets.cmd'), windows);

  return directory;
}

function build(target) {
  const runtime = RUNTIMES[target];
  if (!fs.existsSync(path.join(ROOT, runtime))) {
    throw new Error(`Missing runtime binary: ${runtime}`);
  }

  const archive = path.join(DIST, `desktop-pets-${target}.tar.gz`);
  const entries = [runtime, ...SHARED].filter((entry) =>
    fs.existsSync(path.join(ROOT, entry))
  );
  const launcherDir = writeLaunchers(target, runtime);

  const result = spawnSync(
    'tar',
    ['-czf', archive, '-C', ROOT, ...entries, '-C', launcherDir, 'desktop-pets', 'desktop-pets.cmd'],
    { stdio: 'inherit' }
  );
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`tar failed for ${target} (exit ${result.status})`);
  }

  const runtimeBytes = readSize(path.join(ROOT, runtime));
  const archiveBytes = readSize(archive);
  const ratio = Math.round((archiveBytes / runtimeBytes) * 100);
  console.log(
    `  ${target.padEnd(14)} runtime ${formatSize(runtimeBytes).padStart(7)}` +
      `  -> archive ${formatSize(archiveBytes).padStart(7)} (${ratio}% of runtime)`
  );
  return archiveBytes;
}

function main() {
  const targets = parseTargets(process.argv.slice(2));
  fs.mkdirSync(DIST, { recursive: true });
  console.log(`Building ${targets.length} archive(s) in dist/`);
  try {
    const total = targets.map(build).reduce((sum, n) => sum + n, 0);
    console.log(`Total compressed: ${formatSize(total)}`);
  } finally {
    fs.rmSync(LAUNCH_DIR, { recursive: true, force: true });
  }
}

try {
  main();
} catch (error) {
  console.error(`package: ${error.message}`);
  process.exit(1);
}
