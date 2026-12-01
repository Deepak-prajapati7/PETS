#!/usr/bin/env node
'use strict';

/**
 * Downloads and SHA-256-verifies the single Neutralino runtime binary needed
 * for the current OS and CPU architecture.
 *
 * Used by:
 *   - `postinstall` (so `npm install -g` works without cloning the repo)
 *   - `desktop-pets setup` and automatic on-demand setup in `bin/cli.js`
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const https = require('node:https');
const path = require('node:path');
const zlib = require('node:zlib');

const neuConfig = require('../neutralino.config.json');
const store = require('../src/store');

const VERSION = String(neuConfig.cli && neuConfig.cli.binaryVersion ? neuConfig.cli.binaryVersion : '6.10.0');
const DOWNLOAD_URL = `https://github.com/neutralinojs/neutralinojs/releases/download/v${VERSION}/neutralinojs-v${VERSION}.zip`;
const MAX_ZIP_BYTES = 32 * 1024 * 1024;
const MAX_ENTRY_BYTES = 16 * 1024 * 1024;

// SHA-256 checksums for official Neutralinojs v6.10.0 release binaries.
const EXPECTED_SHA256 = Object.freeze({
  'neutralino-linux_arm64': '45adf8cb979c3ea6b1a305c2a81ab742f44170370aada0e34940b8a8ecf6f36f',
  'neutralino-linux_armhf': 'c0c506806a635fe202d23e124178bf018b3f4db0f0a0411a30028e9e1c2982f9',
  'neutralino-linux_x64': 'fc55bf46b51eaadcaea589654b0b25772b5922c9a287fd4031681759f5dae69d',
  'neutralino-mac_arm64': '465df1dff561716efaecc9e20e481825adf135a0e1587608928820199ce8ae9b',
  'neutralino-mac_universal': '14edc29d1d7452724073d1221e5ea0fa1d867f37ec9fed53428063562c648668',
  'neutralino-mac_x64': '8267ce6e607da9cf2b230b3fd8f1157fa700782888740e8579c90235895de998',
  'neutralino-win_x64.exe': '1b3f87c0dd1b53015f8b33aae17ea2fa806cceba18afe2737b9f522438ed043d',
});

function runtimeName(platform = process.platform, arch = process.arch) {
  switch (platform) {
    case 'darwin':
      return arch === 'arm64' ? 'neutralino-mac_arm64' : 'neutralino-mac_x64';
    case 'win32':
      return 'neutralino-win_x64.exe';
    default:
      if (arch === 'arm64') return 'neutralino-linux_arm64';
      if (arch === 'arm') return 'neutralino-linux_armhf';
      return 'neutralino-linux_x64';
  }
}

function runtimeLocations(name = runtimeName()) {
  const pkgBin = path.resolve(__dirname, '..', 'bin', name);
  const userCache = path.join(store.getDataDir(), 'runtime', VERSION, name);
  return [pkgBin, userCache];
}

function findExistingRuntime(name = runtimeName()) {
  for (const candidate of runtimeLocations(name)) {
    try {
      const stat = fs.statSync(candidate);
      if (stat.isFile() && stat.size > 0) return candidate;
    } catch {
      /* check next location */
    }
  }
  return null;
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

/**
 * Extract one named file from an in-memory ZIP archive using Node built-ins.
 */
function extractZipEntry(zipBuffer, targetName) {
  if (!Buffer.isBuffer(zipBuffer) || zipBuffer.length < 22) {
    throw new Error('invalid ZIP archive');
  }

  // Locate End of Central Directory (0x06054b50) within last 64 KB.
  const minOffset = Math.max(0, zipBuffer.length - 65557);
  let eocdOffset = -1;
  for (let i = zipBuffer.length - 22; i >= minOffset; i -= 1) {
    if (zipBuffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) throw new Error('ZIP End of Central Directory not found');

  const totalEntries = zipBuffer.readUInt16LE(eocdOffset + 10);
  const cdOffset = zipBuffer.readUInt32LE(eocdOffset + 16);
  let cursor = cdOffset;

  for (let idx = 0; idx < totalEntries; idx += 1) {
    if (cursor + 46 > zipBuffer.length || zipBuffer.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error('corrupt ZIP central directory');
    }

    const method = zipBuffer.readUInt16LE(cursor + 10);
    const compressedSize = zipBuffer.readUInt32LE(cursor + 20);
    const uncompressedSize = zipBuffer.readUInt32LE(cursor + 24);
    const nameLen = zipBuffer.readUInt16LE(cursor + 28);
    const extraLen = zipBuffer.readUInt16LE(cursor + 30);
    const commentLen = zipBuffer.readUInt16LE(cursor + 32);
    const localHeaderOffset = zipBuffer.readUInt32LE(cursor + 42);
    const entryName = zipBuffer.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');

    cursor += 46 + nameLen + extraLen + commentLen;

    if (path.posix.basename(entryName) !== targetName || entryName.includes('..')) continue;
    if (uncompressedSize > MAX_ENTRY_BYTES || compressedSize > MAX_ENTRY_BYTES) {
      throw new Error(`${targetName} exceeds size limit`);
    }

    if (
      localHeaderOffset + 30 > zipBuffer.length ||
      zipBuffer.readUInt32LE(localHeaderOffset) !== 0x04034b50
    ) {
      throw new Error('corrupt ZIP local file header');
    }
    const localNameLen = zipBuffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = zipBuffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > zipBuffer.length) throw new Error('truncated ZIP entry');

    const compressed = zipBuffer.subarray(dataStart, dataEnd);
    let output;
    if (method === 0) output = Buffer.from(compressed);
    else if (method === 8) output = zlib.inflateRawSync(compressed, { maxOutputLength: MAX_ENTRY_BYTES });
    else throw new Error(`unsupported ZIP compression method ${method}`);

    if (output.length !== uncompressedSize) {
      throw new Error(`extracted size mismatch for ${targetName}`);
    }
    return output;
  }

  throw new Error(`${targetName} not found in Neutralino release archive`);
}

function downloadHttps(url, redirectsLeft = 5) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      reject(new Error('invalid download URL'));
      return;
    }
    if (parsed.protocol !== 'https:') {
      reject(new Error('only HTTPS downloads are permitted'));
      return;
    }

    const req = https.get(
      parsed,
      {
        headers: { 'User-Agent': 'desktop-pets-runtime-installer' },
        timeout: 60000,
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          if (redirectsLeft <= 0) {
            reject(new Error('too many redirects while downloading runtime'));
            return;
          }
          const nextUrl = new URL(res.headers.location, parsed).href;
          downloadHttps(nextUrl, redirectsLeft - 1).then(resolve, reject);
          return;
        }

        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`runtime download returned HTTP ${res.statusCode}`));
          return;
        }

        const chunks = [];
        let total = 0;
        res.on('data', (chunk) => {
          total += chunk.length;
          if (total > MAX_ZIP_BYTES) {
            req.destroy(new Error('runtime download exceeded maximum size limit'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => resolve(Buffer.concat(chunks)));
        res.on('error', reject);
      }
    );

    req.on('timeout', () => req.destroy(new Error('runtime download timed out')));
    req.on('error', reject);
  });
}

function writeBinaryAtomic(targetPath, data) {
  const dir = path.dirname(targetPath);
  const temp = `${targetPath}.${process.pid}.tmp`;
  fs.mkdirSync(dir, { recursive: true });
  try {
    fs.writeFileSync(temp, data);
    if (process.platform !== 'win32') fs.chmodSync(temp, 0o755);
    fs.renameSync(temp, targetPath);
  } finally {
    try {
      fs.rmSync(temp, { force: true });
    } catch {
      /* already renamed */
    }
  }
}

async function ensureRuntime(options = {}) {
  const name = runtimeName();
  if (!options.force) {
    const existing = findExistingRuntime(name);
    if (existing) return { binary: existing, name, downloaded: false };
  }

  const expectedHash = EXPECTED_SHA256[name];
  if (!expectedHash) {
    throw new Error(`no verified SHA-256 checksum configured for ${name}`);
  }

  if (!options.quiet) {
    console.log(`Downloading Neutralino v${VERSION} runtime (${name})...`);
  }

  const zipBuffer = await downloadHttps(DOWNLOAD_URL);
  const binaryData = extractZipEntry(zipBuffer, name);
  const actualHash = sha256(binaryData);
  if (actualHash !== expectedHash) {
    throw new Error(
      `SHA-256 verification failed for ${name} (expected ${expectedHash}, got ${actualHash})`
    );
  }

  const locations = runtimeLocations(name);
  let lastError = null;
  for (const target of locations) {
    try {
      writeBinaryAtomic(target, binaryData);
      return { binary: target, name, downloaded: true };
    } catch (error) {
      lastError = error;
    }
  }

  throw new Error(`could not write ${name}: ${lastError && lastError.message}`);
}

async function main() {
  const quiet = process.argv.includes('--quiet');
  const force = process.argv.includes('--force');
  if (process.env.DESKTOP_PETS_SKIP_RUNTIME === '1') return;

  try {
    const result = await ensureRuntime({ quiet, force });
    if (!quiet) {
      const verb = result.downloaded ? 'Installed' : 'Verified';
      console.log(`${verb} ${result.name}`);
    }
  } catch (error) {
    if (quiet) {
      console.warn(
        `[desktop-pets] runtime download skipped (${error.message}). Run "desktop-pets setup" before launching.`
      );
      return;
    }
    console.error(`desktop-pets: ${error.message}`);
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  VERSION,
  EXPECTED_SHA256,
  runtimeName,
  runtimeLocations,
  findExistingRuntime,
  extractZipEntry,
  ensureRuntime,
};
