#!/usr/bin/env node
'use strict';

/**
 * Desktop release builder for Desktop Pets.
 *
 * Produces standalone, double-clickable desktop packages in releases/:
 *   macOS:   releases/macOS/Desktop Pets.app + Desktop-Pets-<ver>-macOS-universal.dmg
 *   Windows: releases/Windows/Desktop-Pets-<ver>-win-x64.zip (+ -setup.exe when NSIS is installed)
 *   Linux:   releases/Linux/Desktop-Pets-<ver>-linux-<arch>.tar.gz
 *
 * Usage:
 *   node scripts/build-release.js           # current host OS
 *   node scripts/build-release.js --mac
 *   node scripts/build-release.js --win
 *   node scripts/build-release.js --linux
 *   node scripts/build-release.js --all
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { createAsar } = require('./lib/asar');
const pkg = require('../package.json');
const neuConfig = require('../neutralino.config.json');

const ROOT = path.resolve(__dirname, '..');
const RELEASES = path.join(ROOT, 'releases');
const VERSION = pkg.version;

function assertVersionSync() {
  if (pkg.version !== neuConfig.version) {
    throw new Error(
      `Version mismatch: package.json (${pkg.version}) != neutralino.config.json (${neuConfig.version})`
    );
  }
}

function runOrThrow(cmd, args, options = {}) {
  const result = spawnSync(cmd, args, { stdio: 'inherit', ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${cmd} exited with status ${result.status}`);
  }
}

function commandExists(cmd) {
  const checker = process.platform === 'win32' ? 'where' : 'which';
  const res = spawnSync(checker, [cmd], { stdio: 'ignore' });
  return res.status === 0;
}

function requireBinary(name) {
  const full = path.join(ROOT, 'bin', name);
  if (!fs.existsSync(full)) {
    throw new Error(`Missing runtime binary bin/${name}. Run "npm run runtime" first.`);
  }
  return full;
}

function copyRuntimeAssets(targetDir) {
  fs.mkdirSync(targetDir, { recursive: true });
  for (const dir of ['pets', 'assets']) {
    fs.cpSync(path.join(ROOT, dir), path.join(targetDir, dir), { recursive: true });
  }
  for (const file of ['LICENSE', 'ARTWORK-LICENSE.md']) {
    fs.copyFileSync(path.join(ROOT, file), path.join(targetDir, file));
  }
}

function buildResourcesNeu(stageRoot) {
  const resStage = path.join(stageRoot, 'asar-src');
  fs.mkdirSync(resStage, { recursive: true });

  for (const dir of ['resources', 'src', 'pets', 'assets']) {
    fs.cpSync(path.join(ROOT, dir), path.join(resStage, dir), { recursive: true });
  }
  fs.copyFileSync(
    path.join(ROOT, 'neutralino.config.json'),
    path.join(resStage, 'neutralino.config.json')
  );
  // Type definitions are development-only and gitignored.
  fs.rmSync(path.join(resStage, 'resources', 'js', 'neutralino.d.ts'), { force: true });

  const outFile = path.join(stageRoot, 'resources.neu');
  createAsar(resStage, outFile);
  return outFile;
}

function buildIcns(stageRoot, outputIcns) {
  if (process.platform !== 'darwin' || !commandExists('sips') || !commandExists('iconutil')) {
    return false;
  }
  const srcPng = path.join(ROOT, 'assets', 'tray-icon.png');
  const iconset = path.join(stageRoot, 'AppIcon.iconset');
  fs.mkdirSync(iconset, { recursive: true });

  const sizes = [
    ['icon_16x16.png', 16],
    ['icon_16x16@2x.png', 32],
    ['icon_32x32.png', 32],
    ['icon_32x32@2x.png', 64],
    ['icon_128x128.png', 128],
    ['icon_128x128@2x.png', 256],
    ['icon_256x256.png', 256],
    ['icon_256x256@2x.png', 512],
    ['icon_512x512.png', 512],
    ['icon_512x512@2x.png', 1024],
  ];

  for (const [name, px] of sizes) {
    runOrThrow('sips', ['-z', String(px), String(px), srcPng, '--out', path.join(iconset, name)], {
      stdio: 'ignore',
    });
  }
  runOrThrow('iconutil', ['-c', 'icns', iconset, '-o', outputIcns], { stdio: 'ignore' });
  return true;
}

function infoPlistXml(hasIcon) {
  const iconBlock = hasIcon ? '  <key>CFBundleIconFile</key>\n  <string>AppIcon</string>\n' : '';
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key>
  <string>desktop-pets</string>
  <key>CFBundleIdentifier</key>
  <string>${neuConfig.applicationId}</string>
  <key>CFBundleName</key>
  <string>Desktop Pets</string>
  <key>CFBundleDisplayName</key>
  <string>Desktop Pets</string>
  <key>CFBundleVersion</key>
  <string>${VERSION}</string>
  <key>CFBundleShortVersionString</key>
  <string>${VERSION}</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>LSMinimumSystemVersion</key>
  <string>11.0</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSHighResolutionCapable</key>
  <true/>
${iconBlock}</dict>
</plist>
`;
}

function zipFolder(sourceDir, outZip) {
  fs.rmSync(outZip, { force: true });
  if (process.platform === 'win32') {
    runOrThrow('powershell', [
      '-NoProfile',
      '-Command',
      `Compress-Archive -Path '${sourceDir}/*' -DestinationPath '${outZip}' -Force`,
    ]);
    return;
  }
  runOrThrow('zip', ['-r', '-q', outZip, '.'], { cwd: sourceDir });
}

function buildMac(stageRoot, resourcesNeu) {
  const binary = requireBinary('neutralino-mac_universal');
  const outDir = path.join(RELEASES, 'macOS');
  const appDir = path.join(outDir, 'Desktop Pets.app');
  const macosDir = path.join(appDir, 'Contents', 'MacOS');
  const resDir = path.join(appDir, 'Contents', 'Resources');

  fs.rmSync(appDir, { recursive: true, force: true });
  fs.mkdirSync(macosDir, { recursive: true });
  fs.mkdirSync(resDir, { recursive: true });

  const exePath = path.join(macosDir, 'desktop-pets');
  fs.copyFileSync(binary, exePath);
  fs.chmodSync(exePath, 0o755);
  fs.copyFileSync(resourcesNeu, path.join(macosDir, 'resources.neu'));

  copyRuntimeAssets(resDir);
  const icnsPath = path.join(resDir, 'AppIcon.icns');
  const hasIcon = buildIcns(stageRoot, icnsPath);
  fs.writeFileSync(path.join(appDir, 'Contents', 'Info.plist'), infoPlistXml(hasIcon), 'utf8');

  if (process.platform === 'darwin' && commandExists('codesign')) {
    runOrThrow('codesign', ['--force', '--deep', '--sign', '-', appDir]);
  }

  if (process.platform === 'darwin' && commandExists('hdiutil')) {
    const dmgStage = path.join(stageRoot, 'dmg');
    fs.mkdirSync(dmgStage, { recursive: true });
    fs.cpSync(appDir, path.join(dmgStage, 'Desktop Pets.app'), { recursive: true });
    fs.symlinkSync('/Applications', path.join(dmgStage, 'Applications'));
    const dmgPath = path.join(outDir, `Desktop-Pets-${VERSION}-macOS-universal.dmg`);
    fs.rmSync(dmgPath, { force: true });
    runOrThrow('hdiutil', [
      'create',
      '-volname',
      'Desktop Pets',
      '-srcfolder',
      dmgStage,
      '-ov',
      '-format',
      'UDZO',
      dmgPath,
    ]);
    console.log(`macOS: ${path.relative(ROOT, appDir)} & ${path.relative(ROOT, dmgPath)}`);
  } else {
    const zipPath = path.join(outDir, `Desktop-Pets-${VERSION}-macOS-universal.zip`);
    fs.rmSync(zipPath, { force: true });
    runOrThrow('zip', ['-r', '-q', zipPath, 'Desktop Pets.app'], { cwd: outDir });
    console.log(`macOS: ${path.relative(ROOT, appDir)} & ${path.relative(ROOT, zipPath)}`);
  }
}

function buildWin(resourcesNeu) {
  const binary = requireBinary('neutralino-win_x64.exe');
  const outDir = path.join(RELEASES, 'Windows');
  const bundleName = `Desktop-Pets-${VERSION}-win-x64`;
  const bundleDir = path.join(outDir, bundleName);

  fs.rmSync(bundleDir, { recursive: true, force: true });
  fs.mkdirSync(bundleDir, { recursive: true });
  fs.copyFileSync(binary, path.join(bundleDir, 'Desktop Pets.exe'));
  fs.copyFileSync(resourcesNeu, path.join(bundleDir, 'resources.neu'));
  copyRuntimeAssets(bundleDir);

  const zipPath = path.join(outDir, `${bundleName}.zip`);
  zipFolder(bundleDir, zipPath);
  console.log(`Windows portable: ${path.relative(ROOT, zipPath)}`);

  if (commandExists('makensis')) {
    const installerPath = path.join(outDir, `${bundleName}-setup.exe`);
    fs.rmSync(installerPath, { force: true });
    runOrThrow('makensis', [
      `-DAPP_VERSION=${VERSION}`,
      `-DSOURCE_DIR=${bundleDir}`,
      `-DOUT_FILE=${installerPath}`,
      path.join(ROOT, 'packaging', 'windows', 'installer.nsi'),
    ]);
    console.log(`Windows installer: ${path.relative(ROOT, installerPath)}`);
  } else {
    console.log(
      'Windows installer skipped (makensis not installed; portable zip built and packaging/windows/installer.nsi ready)'
    );
  }
}

function buildLinux(stageRoot, resourcesNeu) {
  const outDir = path.join(RELEASES, 'Linux');
  fs.mkdirSync(outDir, { recursive: true });

  const targets = [
    ['x64', 'neutralino-linux_x64'],
    ['arm64', 'neutralino-linux_arm64'],
    ['armhf', 'neutralino-linux_armhf'],
  ];

  let built = 0;
  for (const [arch, binName] of targets) {
    const binPath = path.join(ROOT, 'bin', binName);
    if (!fs.existsSync(binPath)) continue;

    const bundleName = `Desktop-Pets-${VERSION}-linux-${arch}`;
    const bundleDir = path.join(stageRoot, bundleName);
    fs.rmSync(bundleDir, { recursive: true, force: true });
    fs.mkdirSync(bundleDir, { recursive: true });

    const exeOut = path.join(bundleDir, 'desktop-pets');
    fs.copyFileSync(binPath, exeOut);
    fs.chmodSync(exeOut, 0o755);
    fs.copyFileSync(resourcesNeu, path.join(bundleDir, 'resources.neu'));
    copyRuntimeAssets(bundleDir);

    const desktopEntry = [
      '[Desktop Entry]',
      'Type=Application',
      'Name=Desktop Pets',
      'Comment=Animated pixel pets that live on your desktop',
      'Exec=desktop-pets',
      'Icon=assets/tray-icon.png',
      'Terminal=false',
      'Categories=Utility;Amusement;',
      '',
    ].join('\n');
    fs.writeFileSync(path.join(bundleDir, 'desktop-pets.desktop'), desktopEntry, 'utf8');

    const archive = path.join(outDir, `${bundleName}.tar.gz`);
    fs.rmSync(archive, { force: true });
    runOrThrow('tar', ['-czf', archive, '-C', stageRoot, bundleName]);
    console.log(`Linux (${arch}): ${path.relative(ROOT, archive)}`);
    built += 1;
  }

  if (built === 0) {
    throw new Error('No Linux Neutralino binaries found in bin/. Run "npm run runtime" first.');
  }
}

function parseTargets(argv) {
  if (argv.includes('--all')) return ['mac', 'win', 'linux'];
  const selected = [];
  if (argv.includes('--mac')) selected.push('mac');
  if (argv.includes('--win')) selected.push('win');
  if (argv.includes('--linux')) selected.push('linux');
  if (selected.length > 0) return selected;

  if (process.platform === 'darwin') return ['mac'];
  if (process.platform === 'win32') return ['win'];
  return ['linux'];
}

function main() {
  assertVersionSync();
  const targets = parseTargets(process.argv.slice(2));
  const stageRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-pets-build-'));

  try {
    const resourcesNeu = buildResourcesNeu(stageRoot);
    if (targets.includes('mac')) buildMac(stageRoot, resourcesNeu);
    if (targets.includes('win')) buildWin(resourcesNeu);
    if (targets.includes('linux')) buildLinux(stageRoot, resourcesNeu);
  } finally {
    fs.rmSync(stageRoot, { recursive: true, force: true });
  }
}

try {
  main();
} catch (error) {
  console.error(`build-release: ${error.message}`);
  process.exit(1);
}
