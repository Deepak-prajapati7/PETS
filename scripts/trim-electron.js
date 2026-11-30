#!/usr/bin/env node
'use strict';

/**
 * Shave unused weight off the Electron runtime after `npm install`.
 *
 * Electron ships its whole Chromium build, so most of the install is code the
 * app needs. What it does not need:
 *   - every UI language bundle except English (~22 MB on macOS, more on Windows)
 *   - packages that only exist so Electron's own installer can download and
 *     unpack its zip (@electron/get, extract-zip, @types/node, undici)
 *
 * The app binary, GPU libraries, .pak resources and ICU data are left alone,
 * so rendering, retina assets and the tray keep working exactly as before.
 *
 * Runs from `postinstall`, is safe to run repeatedly, and never fails an
 * install: any problem is reported as a warning and the exit code stays 0.
 *
 * Set DESKTOP_PETS_FULL_ELECTRON=1 to keep the untrimmed install, or run
 * `node scripts/trim-electron.js --dry-run` to see what would be removed.
 */

const fs = require('node:fs');
const path = require('node:path');

const DRY_RUN = process.argv.includes('--dry-run');
const SKIP = process.env.DESKTOP_PETS_FULL_ELECTRON === '1';
const KEEP_LOCALES = new Set(['en-US.pak', 'en.pak', 'en.lproj', 'en_US.lproj', 'Base.lproj']);
const INSTALLER_ONLY = ['@electron/get', '@electron-internal/extract-zip', '@types/node', 'undici'];

function sizeOf(target) {
  let stat;
  try {
    stat = fs.lstatSync(target);
  } catch {
    return 0;
  }
  if (stat.isSymbolicLink()) return 0;
  if (!stat.isDirectory()) return stat.size;

  let total = 0;
  let entries = [];
  try {
    entries = fs.readdirSync(target);
  } catch {
    return stat.size;
  }
  for (const entry of entries) total += sizeOf(path.join(target, entry));
  return total;
}

function remove(target) {
  const freed = sizeOf(target);
  if (freed === 0) return 0;
  if (!DRY_RUN) {
    try {
      fs.rmSync(target, { recursive: true, force: true });
    } catch (error) {
      console.warn(`[desktop-pets] could not remove ${target}: ${error.message}`);
      return 0;
    }
  }
  return freed;
}

function removeUnusedLocales(resourcesDir) {
  let freed = 0;
  let entries;
  try {
    entries = fs.readdirSync(resourcesDir);
  } catch {
    return 0;
  }

  for (const entry of entries) {
    const isLocaleBundle = entry.endsWith('.lproj') || entry.endsWith('.pak');
    if (!isLocaleBundle || KEEP_LOCALES.has(entry)) continue;
    freed += remove(path.join(resourcesDir, entry));
  }
  return freed;
}

function trim() {
  let electronDir;
  try {
    electronDir = path.dirname(require.resolve('electron/package.json'));
  } catch {
    return;
  }

  const distDir = path.join(electronDir, 'dist');
  if (!fs.existsSync(distDir)) {
    console.warn('[desktop-pets] Electron runtime is not downloaded yet; skipping trim.');
    return;
  }

  let locales = 0;
  let leftover = 0;

  // Linux and Windows keep language packs in one `locales` folder.
  locales += removeUnusedLocales(path.join(distDir, 'locales'));

  // macOS keeps them inside the framework bundle, plus empty .lproj folders
  // next to it.
  const versionsDir = path.join(
    distDir,
    'Electron.app',
    'Contents',
    'Frameworks',
    'Electron Framework.framework',
    'Versions'
  );
  let versions = [];
  try {
    versions = fs.readdirSync(versionsDir);
  } catch {
    versions = [];
  }
  // `Versions/Current` points at one of the version folders, so count each
  // resource folder once even before anything is deleted.
  const seenResources = new Set();
  for (const version of versions) {
    const resources = path.join(versionsDir, version, 'Resources');
    if (!fs.existsSync(resources)) continue;
    let real;
    try {
      real = fs.realpathSync(resources);
    } catch {
      continue;
    }
    if (seenResources.has(real)) continue;
    seenResources.add(real);
    locales += removeUnusedLocales(resources);
  }
  leftover += removeUnusedLocales(path.join(distDir, 'Electron.app', 'Contents', 'Resources'));

  // Note: `default_app.asar` is deliberately kept. Electron loads it during
  // startup and exits silently (code 1) without it, so it is not dead weight.

  // Dependencies only Electron's installer uses; the runtime never requires
  // them. Look next to Electron first, then inside its own node_modules.
  let installerPackages = 0;
  const moduleRoots = [path.dirname(electronDir), path.join(electronDir, 'node_modules')];
  for (const name of INSTALLER_ONLY) {
    for (const root of moduleRoots) {
      const target = path.join(root, ...name.split('/'));
      if (!fs.existsSync(target)) continue;
      installerPackages += remove(target);
    }
  }

  const freed = locales + leftover + installerPackages;
  const mb = (bytes) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  const verb = DRY_RUN ? 'would free' : 'freed';

  if (freed === 0) {
    console.log('[desktop-pets] Electron install already trimmed.');
    return;
  }

  console.log(
    `[desktop-pets] ${verb} ${mb(freed)} from the Electron install ` +
      `(locales ${mb(locales)}, unused app/installer files ${mb(leftover + installerPackages)}).`
  );
  if (!DRY_RUN) {
    console.log(
      '[desktop-pets] The app runs unchanged. Set DESKTOP_PETS_FULL_ELECTRON=1 and reinstall for the full runtime.'
    );
  }
}

if (SKIP) {
  console.log('[desktop-pets] DESKTOP_PETS_FULL_ELECTRON=1, keeping the full Electron install.');
} else {
  try {
    trim();
  } catch (error) {
    console.warn(`[desktop-pets] Electron trim skipped: ${error.message}`);
  }
}
