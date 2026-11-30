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
  process.exit(code == null ? 0 : code);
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
