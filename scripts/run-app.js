#!/usr/bin/env node
'use strict';

// Runs the Neutralino app from a terminal so Ctrl+C (SIGINT) stops the whole
// process tree, including every pet window. The Neutralino controller spawns
// each pet as its own OS process; Ctrl+C on the controller alone leaves those
// behind, which is why this wrapper is needed.

const fs = require('node:fs');
const { spawn, spawnSync } = require('node:child_process');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

function binaryName() {
  switch (process.platform) {
    case 'darwin':
      return process.arch === 'arm64'
        ? 'neutralino-mac_arm64'
        : 'neutralino-mac_x64';
    case 'win32':
      return 'neutralino-win_x64.exe';
    default:
      if (process.arch === 'arm64') return 'neutralino-linux_arm64';
      if (process.arch === 'arm') return 'neutralino-linux_armhf';
      return 'neutralino-linux_x64';
  }
}

const BINARY = binaryName();

/**
 * Kill every process of the Neutralino runtime.
 *
 * Neutralino spawns each window as its own process (and its own process
 * group), so killing the controller's tree alone leaves pet windows behind.
 * `onDone` runs once the kills have had time to land.
 */
function killAllNeutralino(onDone) {
  const finish = typeof onDone === 'function' ? onDone : () => {};
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/IM', BINARY, '/T', '/F'], { stdio: 'ignore' });
      setTimeout(finish, 300);
      return;
    }
    let pids = [];
    try {
      const psOut = spawnSync('ps', ['-eo', 'pid=,args='], { encoding: 'utf8' });
      if (psOut.status === 0 && psOut.stdout) {
        for (const line of psOut.stdout.split('\n')) {
          const match = /^\s*(\d+)\s+(\S+)/.exec(line);
          if (!match) continue;
          const pid = Number(match[1]);
          if (pid !== process.pid && path.basename(match[2]) === BINARY) {
            pids.push(String(pid));
          }
        }
      } else {
        const out = spawnSync('pgrep', ['-x', BINARY], { encoding: 'utf8' });
        pids = (out.stdout || '').split(/\n/).map((s) => s.trim()).filter(Boolean);
      }
    } catch {
      /* process listing unavailable */
    }
    for (const p of pids) {
      try { process.kill(Number(p), 'SIGTERM'); } catch { /* gone */ }
    }
    setTimeout(() => {
      for (const p of pids) {
        try { process.kill(Number(p), 'SIGKILL'); } catch { /* gone */ }
      }
      finish();
    }, 800);
  } catch {
    finish();
  }
}

// `node scripts/run-app.js --stop` terminates a running app from any terminal.
if (process.argv.includes('--stop')) {
  killAllNeutralino(() => {
    console.log('[run-app] stopped desktop-pets');
    process.exit(0);
  });
} else {
  startApp();
}

function killTree(pid) {
  if (!pid) return;
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      // Negative pid kills the whole process group.
      try {
        process.kill(-pid, 'SIGTERM');
      } catch {
        process.kill(pid, 'SIGTERM');
      }
      setTimeout(() => {
        try {
          process.kill(-pid, 'SIGKILL');
        } catch {
          try {
            process.kill(pid, 'SIGKILL');
          } catch {
            /* already gone */
          }
        }
      }, 1500).unref();
    }
  } catch {
    /* nothing to kill */
  }
  // Pet windows live in their own process groups, so also sweep by name.
  killAllNeutralino();
}

function startApp() {
  const binary = path.join(ROOT, 'bin', BINARY);
  if (!fs.existsSync(binary)) {
    console.error(`[run-app] missing Neutralino runtime (${BINARY}). Run "npm run runtime" first.`);
    process.exit(1);
  }
  const args = ['--load-dir-res', `--path=${ROOT}`, ...process.argv.slice(2)];
  // The controller honours this argument, so DEV and CLI runs share one folder.
  if (process.env.DESKTOP_PETS_DATA_DIR) {
    args.push(`--desktop-pets-data-dir=${path.resolve(process.env.DESKTOP_PETS_DATA_DIR)}`);
  }

  const child = spawn(binary, args, {
    cwd: ROOT,
    stdio: 'inherit',
    detached: process.platform !== 'win32',
  });

  let stopping = false;
  function stop(code) {
    if (stopping) return;
    stopping = true;
    killTree(child.pid);
    // Give SIGTERM/SIGKILL time to land before exiting the wrapper.
    setTimeout(() => process.exit(code == null ? 0 : code), 2000);
  }

  process.on('SIGINT', () => stop(130));
  process.on('SIGTERM', () => stop(143));
  process.on('SIGHUP', () => stop(129));

  child.on('exit', (code, signal) => {
    if (stopping) return;
    stopping = true;
    // A stop signal means `npm run stop` (or a kill) ended the app on purpose.
    const intentional = signal === 'SIGTERM' || signal === 'SIGINT' || signal === 'SIGHUP';
    process.exit(code == null ? (intentional ? 0 : 1) : code);
  });

  child.on('error', (error) => {
    console.error(`[run-app] could not start ${binary}: ${error.message}`);
    process.exit(1);
  });
}
