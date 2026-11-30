#!/usr/bin/env node
'use strict';

// Runs the Neutralino app from a terminal so Ctrl+C (SIGINT) stops the whole
// process tree, including every pet window. The Neutralino controller spawns
// each pet as its own OS process; Ctrl+C on the controller alone leaves those
// behind, which is why this wrapper is needed.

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
      return process.arch === 'arm64'
        ? 'neutralino-linux_arm64'
        : 'neutralino-linux_x64';
  }
}

const BINARY = binaryName();

function killAllNeutralino() {
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/IM', BINARY, '/T', '/F'], { stdio: 'ignore' });
    } else {
      // Neutralino spawns each window as its own process (and its own process
      // group), so killing the controller's tree alone leaves pet windows
      // behind. Kill every process whose name matches the runtime binary.
      let pids = [];
      try {
        const out = spawnSync('pgrep', ['-x', BINARY], { encoding: 'utf8' });
        pids = (out.stdout || '').split(/\n/).map((s) => s.trim()).filter(Boolean);
      } catch {
        /* pgrep missing */
      }
      for (const p of pids) {
        try { process.kill(Number(p), 'SIGTERM'); } catch { /* gone */ }
      }
      setTimeout(() => {
        for (const p of pids) {
          try { process.kill(Number(p), 'SIGKILL'); } catch { /* gone */ }
        }
      }, 1500).unref();
    }
  } catch {
    /* nothing to kill */
  }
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

const binary = path.join(ROOT, 'bin', binaryName());
const args = ['--load-dir-res', `--path=${ROOT}`, ...process.argv.slice(2)];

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
  process.exit(code == null ? (signal ? 1 : 0) : code);
});

child.on('error', (error) => {
  console.error(`[run-app] could not start ${binary}: ${error.message}`);
  process.exit(1);
});
