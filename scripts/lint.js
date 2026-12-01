#!/usr/bin/env node
'use strict';

/**
 * Zero-dependency lint.
 *
 * The project deliberately has no runtime dependencies, and adding a full
 * linter plus its plugin tree for ~7k lines of plain CommonJS is not worth it.
 * This catches the problems that actually break a release:
 *
 *   - a JavaScript file that does not parse
 *   - CRLF line endings (they break the shebang and diff review)
 *   - leftover `debugger` statements
 *   - `eval` / `new Function` in shipped code
 *   - remote URLs in the renderer or app code (the app must stay local-first)
 *
 * Run with `npm run lint`.
 */

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const SOURCE_DIRS = ['bin', 'src', 'scripts', 'test', 'resources'];
const SKIP_DIRS = new Set(['node_modules', 'dist', 'releases', '.git', '.tmp', '.freebuff']);
// Vendored code and the CommonJS shim for Neutralino's webview.
const ALLOWLIST = new Set([
  // Vendored minified client from the Neutralino release.
  'resources/js/neutralino.js',
  // Loads src/*.js CommonJS modules inside the Neutralino webview, which has
  // neither require() nor Node built-ins. CSP allows it explicitly.
  'resources/js/modules.js',
  // Installer script downloads and SHA-256-verifies the Neutralino binary for npm installs;
  // it is never loaded by the desktop app itself.
  'scripts/install-runtime.js',
  // This file contains the patterns it looks for.
  'scripts/lint.js',
]);

const problems = [];

function relative(file) {
  return path.relative(ROOT, file).split(path.sep).join('/');
}

function walk(directory, files = []) {
  let entries;
  try {
    entries = fs.readdirSync(directory, { withFileTypes: true });
  } catch {
    return files;
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) walk(full, files);
    else if (entry.isFile() && entry.name.endsWith('.js')) files.push(full);
  }
  return files;
}

function check(file) {
  const name = relative(file);
  const source = fs.readFileSync(file, 'utf8');

  if (source.includes('\r\n')) {
    problems.push(`${name}: uses CRLF line endings`);
  }

  try {
    // Compiling is enough: it catches syntax errors without executing anything.
    new vm.Script(source, { filename: name });
  } catch (error) {
    problems.push(`${name}: ${error.message}`);
    return;
  }

  if (ALLOWLIST.has(name)) return;

  const lines = source.split('\n');
  lines.forEach((line, index) => {
    const lineNumber = index + 1;
    const code = line.replace(/(^|[^:])\/\/.*$/, '$1');
    if (/(^|[^\w.$])debugger\s*;/.test(code)) {
      problems.push(`${name}:${lineNumber}: debugger statement`);
    }
    if (/(^|[^\w.$])eval\s*\(/.test(code)) {
      problems.push(`${name}:${lineNumber}: eval() is not allowed`);
    }
    if (/new\s+Function\s*\(/.test(code)) {
      problems.push(`${name}:${lineNumber}: new Function() is not allowed`);
    }
    if (/https?:\/\//.test(code) && !/^\s*\*/.test(line)) {
      problems.push(`${name}:${lineNumber}: remote URL in code (the app must stay offline)`);
    }
  });
}

const files = SOURCE_DIRS.flatMap((directory) => walk(path.join(ROOT, directory)));

for (const file of files) check(file);

if (problems.length > 0) {
  console.error(`lint: ${problems.length} problem(s)\n`);
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}

console.log(`lint: ${files.length} JavaScript files clean`);
