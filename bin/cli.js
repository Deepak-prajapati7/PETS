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
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const pkg = require('../package.json');
const store = require('../src/store');
const { listPets, loadPet } = require('../src/pet-loader');
const { isSafeDataDir } = require('../src/ipc-validation');
const { runtimeName, findExistingRuntime, ensureRuntime } = require('../scripts/install-runtime');

function printHelp() {
  console.log(`desktop-pets v${pkg.version}
Animated pixel pets that live on your desktop.

Usage:
  desktop-pets run <pet...>   Launch one or more pets
  desktop-pets remove <pet...> Remove pets from the desktop
  desktop-pets remove --all   Remove every pet and keep the tray app open
  desktop-pets stop           Stop all running pets cleanly
  desktop-pets setup          Download and verify the desktop runtime for this OS
  desktop-pets list           List installed pet packs
  desktop-pets stats          Show saved stats
  desktop-pets reset <pet>    Reset a pet's hunger and happiness
  desktop-pets uninstall      Stop all pets and remove Desktop Pets data/app from this system
  desktop-pets --help         Show this help
  desktop-pets --version      Print the version

Examples:
  desktop-pets run cat
  desktop-pets run cat dog
  desktop-pets remove cat
  desktop-pets remove --all
  desktop-pets stop
  npx desktop-pets run cat

Install with: npm install -g desktop-pets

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

async function resolveRuntime() {
  const name = runtimeName();
  const existing = findExistingRuntime(name);
  if (existing) return { binary: existing, name };

  console.log(`Runtime (${name}) not found locally; downloading verified Neutralino binary...`);
  return ensureRuntime({ quiet: false });
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error && error.code === 'EPERM';
  }
}

function listRuntimeProcesses(name) {
  const results = [];
  try {
    if (process.platform === 'win32') {
      const out = spawnSync(
        'powershell',
        [
          '-NoProfile',
          '-Command',
          `Get-CimInstance Win32_Process -Filter "Name='${name}'" | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress`,
        ],
        { encoding: 'utf8', windowsHide: true }
      );
      if (out.status === 0 && out.stdout && out.stdout.trim()) {
        const parsed = JSON.parse(out.stdout);
        const list = Array.isArray(parsed) ? parsed : [parsed];
        for (const item of list) {
          if (item && Number.isInteger(item.ProcessId) && item.ProcessId !== process.pid) {
            results.push({ pid: item.ProcessId, args: String(item.CommandLine || '') });
          }
        }
      }
      return results;
    }

    const out = spawnSync('ps', ['-eo', 'pid=,args='], { encoding: 'utf8' });
    if (out.status === 0 && out.stdout) {
      for (const line of out.stdout.split('\n')) {
        const match = /^\s*(\d+)\s+(\S+)(.*)$/.exec(line);
        if (!match) continue;
        const pid = Number(match[1]);
        if (pid === process.pid) continue;
        if (path.basename(match[2]) === name) {
          results.push({ pid, args: `${match[2]}${match[3]}` });
        }
      }
    }
  } catch {
    /* process listing unavailable */
  }
  return results;
}

function isChildWindowArgs(args) {
  return args.includes('--url=/resources/pet.html') || args.includes('--url=/resources/stats.html');
}

// Neutralino has no single-instance guard of its own: check for a live
// controller (ignoring orphaned child windows from crashed/old sessions).
function appIsRunning(name) {
  const lockFile = path.join(store.getDataDir(), 'controller.lock');
  try {
    const lock = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
    if (lock && Number.isInteger(lock.pid) && isPidAlive(lock.pid)) {
      return true;
    }
  } catch {
    /* no valid lock file */
  }

  const procs = listRuntimeProcesses(name);
  if (procs.some((proc) => !isChildWindowArgs(proc.args))) {
    return true;
  }

  // No controller is running: terminate any orphaned pet/stats child windows
  // left behind by an earlier crash so the new launch starts cleanly.
  for (const proc of procs) {
    if (isChildWindowArgs(proc.args)) {
      try {
        process.kill(proc.pid, 'SIGTERM');
      } catch {
        /* already gone */
      }
    }
  }
  return false;
}

function runningPetIds(updatedAfter = 0) {
  try {
    const file = path.join(store.getDataDir(), 'running.json');
    if (updatedAfter > 0 && fs.statSync(file).mtimeMs < updatedAfter - 5) return [];
    const record = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(record && record.pets) ? record.pets : [];
  } catch {
    return [];
  }
}

async function waitForPets(names, timeoutMs = 15000, startedAfter = 0) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (startedAfter > 0) {
      try {
        const lock = JSON.parse(
          fs.readFileSync(path.join(store.getDataDir(), 'controller.lock'), 'utf8')
        );
        if (!lock || Number(lock.startedAt) < startedAfter) {
          await new Promise((resolve) => setTimeout(resolve, 150));
          continue;
        }
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 150));
        continue;
      }
    }
    const running = new Set(runningPetIds(startedAfter));
    if (names.every((name) => running.has(name))) return true;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return false;
}

function resolveMacLauncher(binary, name) {
  if (process.platform !== 'darwin') return binary;
  try {
    const appDir = path.join(store.getDataDir(), 'runtime', 'DesktopPets.app', 'Contents');
    const macosDir = path.join(appDir, 'MacOS');
    const execPath = path.join(macosDir, name);
    const plistPath = path.join(appDir, 'Info.plist');
    fs.mkdirSync(macosDir, { recursive: true });
    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key>
  <string>${name}</string>
  <key>CFBundleIdentifier</key>
  <string>io.github.desktoppets.app</string>
  <key>CFBundleName</key>
  <string>Desktop Pets</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
`;
    if (!fs.existsSync(plistPath) || fs.readFileSync(plistPath, 'utf8') !== plist) {
      fs.writeFileSync(plistPath, plist, 'utf8');
    }
    try {
      const target = fs.readlinkSync(execPath);
      if (target !== binary) {
        fs.unlinkSync(execPath);
        fs.symlinkSync(binary, execPath);
      }
    } catch {
      fs.rmSync(execPath, { force: true });
      fs.symlinkSync(binary, execPath);
    }
    return execPath;
  } catch {
    return binary;
  }
}

async function launch(names, petsById) {
  const labels = names.map((name) => petsById.get(name).name).join(', ');

  // Test seam: `npm test` must not open real windows. Nothing sets this during
  // normal use, so the CLI behaves exactly as before.
  if (process.env.DESKTOP_PETS_NO_LAUNCH === '1') {
    console.log(`Would launch ${labels}.`);
    return;
  }

  let runtime;
  try {
    runtime = await resolveRuntime();
  } catch (error) {
    fail(error.message);
    return;
  }

  if (appIsRunning(runtime.name)) {
    try {
      fs.appendFileSync(
        path.join(store.getDataDir(), 'control.jsonl'),
        `${JSON.stringify({ type: 'add-pets', pets: names })}\n`,
        'utf8'
      );
    } catch (error) {
      fail(`could not send the add request to desktop-pets: ${error.message}`);
      return;
    }
    if (!(await waitForPets(names))) {
      fail(`the app is running, but it did not start ${labels}. Check the Desktop Pets debug log.`);
      return;
    }
    console.log(`Pets ready on the desktop: ${labels}.`);
    return;
  }

  const appRoot = path.resolve(__dirname, '..');
  const args = [
    '--load-dir-res',
    `--path=${appRoot}`,
    `--desktop-pets-launch=${names.join(',')}`,
  ];
  // Keep the app on the same data folder the CLI reads (DESKTOP_PETS_DATA_DIR).
  if (process.env.DESKTOP_PETS_DATA_DIR) {
    if (!isSafeDataDir(process.env.DESKTOP_PETS_DATA_DIR)) {
      fail('DESKTOP_PETS_DATA_DIR is invalid');
      return;
    }
    const resolvedDir = path.resolve(process.env.DESKTOP_PETS_DATA_DIR);
    args.push(`--desktop-pets-data-dir-uri=${encodeURIComponent(resolvedDir)}`);
  }

  const launchStartedAt = Date.now();
  const executable = resolveMacLauncher(runtime.binary, runtime.name);
  let child;
  try {
    child = spawn(executable, args, {
      cwd: appRoot,
      detached: true,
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

  if (!(await waitForPets(names, 15000, launchStartedAt))) {
    fail(`Desktop Pets did not start ${labels}. Check the Desktop Pets debug log for startup errors.`);
    return;
  }

  console.log(`Pets ready on the desktop: ${labels}.`);
  console.log(
    'Right-click a pet for Feed, Sleep, Wake, Running, Playing, Jumping, Stats and Quit.'
  );
}

async function commandRun(args) {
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

  await launch(names, petsById);
}

async function commandRemove(args) {
  const removeAll = args.includes('--all');
  const names = [...new Set(args.filter((arg) => !arg.startsWith('-')))];
  if ((!removeAll && names.length === 0) || (removeAll && names.length > 0)) {
    fail('use "remove <pet...>" or "remove --all"', true);
    return;
  }

  const { pets } = listPets();
  const petsById = new Map(pets.map((pet) => [pet.id, pet]));
  const unknown = names.filter((name) => !petsById.has(name));
  if (unknown.length > 0) {
    fail(`unknown pet${unknown.length > 1 ? 's' : ''}: ${unknown.join(', ')}`);
    return;
  }

  if (process.env.DESKTOP_PETS_NO_LAUNCH === '1') {
    const labels = removeAll ? 'all pets' : names.map((name) => petsById.get(name).name).join(', ');
    console.log(`Would remove ${labels}.`);
    return;
  }

  if (!appIsRunning(runtimeName())) {
    console.log('Desktop Pets is not running.');
    return;
  }

  const request = removeAll
    ? { type: 'remove-all' }
    : { type: 'remove-pets', pets: names };
  try {
    fs.appendFileSync(path.join(store.getDataDir(), 'control.jsonl'), `${JSON.stringify(request)}\n`, 'utf8');
  } catch (error) {
    fail(`could not send the remove request to desktop-pets: ${error.message}`);
    return;
  }

  const labels = removeAll ? 'all pets' : names.map((name) => petsById.get(name).name).join(', ');
  console.log(`Removing ${labels} from the desktop.`);
  if (removeAll) console.log('The tray app will stay open. Use "desktop-pets stop" to quit it.');
}

async function commandSetup(args) {
  const force = args.includes('--force');
  try {
    const result = await ensureRuntime({ quiet: false, force });
    const verb = result.downloaded ? 'Installed' : 'Verified';
    console.log(`${verb} ${result.name} at ${result.binary}`);
  } catch (error) {
    fail(error.message);
  }
}

function matchesDataDir(procArgs, dataDir, isCustomDir) {
  const plainFlag = `--desktop-pets-data-dir=${dataDir}`;
  const uriFlag = `--desktop-pets-data-dir-uri=${encodeURIComponent(dataDir)}`;
  if (procArgs.includes(plainFlag) || procArgs.includes(uriFlag)) return true;
  if (
    !isCustomDir &&
    !procArgs.includes('--desktop-pets-data-dir=') &&
    !procArgs.includes('--desktop-pets-data-dir-uri=')
  ) {
    return true;
  }
  return false;
}

function collectTargetProcesses(dataDir, isCustomDir) {
  const pids = new Set();
  const lockFile = path.join(dataDir, 'controller.lock');
  try {
    const lock = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
    if (lock && Number.isInteger(lock.pid) && isPidAlive(lock.pid)) {
      pids.add(lock.pid);
    }
  } catch {
    /* no valid lock file */
  }

  const names = [runtimeName()];
  if (process.platform === 'darwin' || process.platform === 'linux') names.push('desktop-pets');
  if (process.platform === 'win32') names.push('Desktop Pets.exe');

  for (const binName of names) {
    for (const proc of listRuntimeProcesses(binName)) {
      if (matchesDataDir(proc.args, dataDir, isCustomDir)) {
        pids.add(proc.pid);
      }
    }
  }
  return [...pids];
}

async function stopAllRunning(dataDir = store.getDataDir()) {
  const isCustomDir = Boolean(process.env.DESKTOP_PETS_DATA_DIR);
  const controlFile = path.join(dataDir, 'control.jsonl');
  const before = collectTargetProcesses(dataDir, isCustomDir);
  if (before.length === 0) return 0;

  if (fs.existsSync(dataDir)) {
    try {
      fs.appendFileSync(controlFile, `${JSON.stringify({ type: 'quit' })}\n`, 'utf8');
      await new Promise((resolve) => setTimeout(resolve, 750));
    } catch {
      /* fall back to direct signal */
    }
  }

  const remaining = collectTargetProcesses(dataDir, isCustomDir);
  for (const pid of remaining) {
    try {
      if (process.platform === 'win32') {
        spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
          stdio: 'ignore',
          windowsHide: true,
        });
      } else {
        process.kill(pid, 'SIGTERM');
      }
    } catch {
      /* already exited */
    }
  }

  if (process.platform !== 'win32' && remaining.length > 0) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    for (const pid of remaining) {
      if (isPidAlive(pid)) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          /* already exited */
        }
      }
    }
  }
  return before.length;
}

async function commandStop() {
  if (process.env.DESKTOP_PETS_NO_LAUNCH === '1') {
    console.log('Stopped desktop-pets.');
    return;
  }
  const stopped = await stopAllRunning();
  if (stopped === 0) {
    console.log('desktop-pets is not running.');
  } else {
    console.log('Stopped desktop-pets.');
  }
}

function isSafeToRemoveDir(target) {
  const resolved = path.resolve(target);
  const root = path.parse(resolved).root;
  const home = path.resolve(os.homedir());
  if (!resolved || resolved === root || resolved === home) return false;
  if (!process.env.DESKTOP_PETS_DATA_DIR && path.basename(resolved) !== store.APP_NAME) return false;
  return true;
}

function removeInstalledDesktopApps() {
  const removed = [];
  if (process.platform === 'darwin') {
    for (const appPath of [
      '/Applications/Desktop Pets.app',
      path.join(os.homedir(), 'Applications', 'Desktop Pets.app'),
    ]) {
      if (fs.existsSync(appPath)) {
        fs.rmSync(appPath, { recursive: true, force: true });
        removed.push(appPath);
      }
    }
  } else if (process.platform === 'win32') {
    const localApp = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    const installDir = path.join(localApp, 'Programs', 'Desktop Pets');
    const uninstaller = path.join(installDir, 'Uninstall.exe');
    if (fs.existsSync(uninstaller)) {
      spawnSync(uninstaller, ['/S'], { stdio: 'ignore' });
      removed.push(installDir);
    } else if (fs.existsSync(installDir)) {
      fs.rmSync(installDir, { recursive: true, force: true });
      removed.push(installDir);
    }
    for (const shortcut of [
      path.join(os.homedir(), 'Desktop', 'Desktop Pets.lnk'),
      path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Desktop Pets'),
    ]) {
      if (fs.existsSync(shortcut)) {
        fs.rmSync(shortcut, { recursive: true, force: true });
        removed.push(shortcut);
      }
    }
  }
  return removed;
}

async function commandUninstall() {
  const dataDir = store.getDataDir();
  const isCustomDir = Boolean(process.env.DESKTOP_PETS_DATA_DIR);

  const stopped = process.env.DESKTOP_PETS_NO_LAUNCH === '1' ? 0 : await stopAllRunning(dataDir);
  const removedItems = [];

  if (fs.existsSync(dataDir)) {
    if (!isSafeToRemoveDir(dataDir)) {
      fail(`refusing to remove unsafe data directory: ${dataDir}`);
      return;
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
    removedItems.push(dataDir);
  }

  if (!isCustomDir) {
    removedItems.push(...removeInstalledDesktopApps());
    const legacyDir = store.legacyDataDir();
    if (legacyDir !== dataDir && fs.existsSync(legacyDir) && path.basename(legacyDir) === store.LEGACY_APP_NAME) {
      fs.rmSync(legacyDir, { recursive: true, force: true });
      removedItems.push(legacyDir);
    }
    // Remove downloaded runtime binary inside a global npm install (leave source checkout bin/ intact if .git exists).
    const appRoot = path.resolve(__dirname, '..');
    const localBin = path.join(__dirname, runtimeName());
    if (!fs.existsSync(path.join(appRoot, '.git')) && fs.existsSync(localBin)) {
      fs.rmSync(localBin, { force: true });
      removedItems.push(localBin);
    }
  }

  if (stopped > 0) console.log('Stopped running desktop-pets processes.');
  if (removedItems.length === 0) {
    console.log('No desktop-pets data or installed app files were found.');
  } else {
    console.log('Removed:');
    for (const item of removedItems) console.log(`  - ${item}`);
  }
  if (!isCustomDir) {
    console.log('If installed globally via npm, also run: npm uninstall -g desktop-pets');
  }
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

async function main() {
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
      await commandRun(args.slice(1));
      break;
    case 'remove':
      await commandRemove(args.slice(1));
      break;
    case 'stop':
      await commandStop();
      break;
    case 'setup':
      await commandSetup(args.slice(1));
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
    case 'uninstall':
      await commandUninstall();
      break;
    default:
      fail(`unknown command "${command}"`, true);
  }
}

main().catch((error) => {
  fail(error && error.message ? error.message : String(error));
});
