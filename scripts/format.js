#!/usr/bin/env node
'use strict';

/**
 * Zero-dependency formatter.
 *
 *   npm run format        rewrite files with the house style
 *   npm run format:check  fail if anything is off (used by CI)
 *
 * The house style is intentionally tiny: LF line endings, no trailing
 * whitespace, no tabs, and exactly one newline at the end of a file. It is not
 * a general-purpose formatter and does not re-indent code, so it never fights
 * with the way someone wrote a function.
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const CHECK = process.argv.includes('--check');

const TARGETS = ['bin', 'src', 'scripts', 'test', 'resources', 'pets', '.github', 'docs'];
const ROOT_FILES = ['README.md', 'CONTRIBUTING.md', 'SECURITY.md', 'CODE_OF_CONDUCT.md', 'LICENSE', '.gitignore'];
const EXTENSIONS = new Set(['.js', '.json', '.md', '.css', '.html', '.yml', '.yaml']);
const SKIP_DIRS = new Set(['node_modules', 'dist', 'releases', '.git', '.tmp', '.freebuff']);
// Vendored, minified build of the Neutralino client.
const SKIP_FILES = new Set(['resources/js/neutralino.js', 'package-lock.json']);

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
    else if (entry.isFile() && EXTENSIONS.has(path.extname(entry.name))) files.push(full);
  }
  return files;
}

function normalize(source) {
  const lines = source
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/, ''));
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return `${lines.join('\n')}\n`;
}

const files = [
  ...ROOT_FILES.map((name) => path.join(ROOT, name)),
  ...TARGETS.flatMap((directory) => walk(path.join(ROOT, directory))),
].filter((file) => fs.existsSync(file) && !SKIP_FILES.has(relative(file)));

const changed = [];

for (const file of files) {
  const source = fs.readFileSync(file, 'utf8');
  const formatted = normalize(source);
  if (source === formatted) continue;
  changed.push(relative(file));
  if (!CHECK) fs.writeFileSync(file, formatted, 'utf8');
}

if (changed.length === 0) {
  console.log(`format: ${files.length} files clean`);
  process.exit(0);
}

if (CHECK) {
  console.error(`format: ${changed.length} file(s) need formatting (run "npm run format"):\n`);
  for (const name of changed) console.error(`  ${name}`);
  process.exit(1);
}

console.log(`format: rewrote ${changed.length} file(s)`);
for (const name of changed) console.log(`  ${name}`);
