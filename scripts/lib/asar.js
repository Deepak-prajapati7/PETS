'use strict';

/**
 * Minimal zero-dependency ASAR writer for Neutralino `resources.neu` bundles.
 *
 * Keeps release builds self-contained (plain Node 18+, no extra npm packages).
 */

const fs = require('node:fs');
const path = require('node:path');

function align4(n) {
  return n + ((4 - (n % 4)) % 4);
}

function collectEntries(rootDir, currentDir = rootDir, chunks = [], offsetRef = { offset: 0 }) {
  const tree = { files: {} };
  const entries = fs.readdirSync(currentDir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name)
  );

  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const full = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      tree.files[entry.name] = collectEntries(rootDir, full, chunks, offsetRef);
    } else if (entry.isFile()) {
      const data = fs.readFileSync(full);
      const size = data.length;
      tree.files[entry.name] = {
        size,
        offset: String(offsetRef.offset),
      };
      chunks.push(data);
      offsetRef.offset += size;
    }
  }
  return tree;
}

function createAsar(sourceDir, outputFile) {
  const chunks = [];
  const header = collectEntries(sourceDir, sourceDir, chunks, { offset: 0 });
  const jsonBytes = Buffer.from(JSON.stringify(header), 'utf8');
  const jsonAligned = align4(jsonBytes.length);

  // Chromium Pickle for header string: payload = 4-byte string length + aligned UTF-8 bytes.
  const headerPayloadSize = 4 + jsonAligned;
  const headerBuf = Buffer.alloc(4 + headerPayloadSize);
  headerBuf.writeUInt32LE(headerPayloadSize, 0);
  headerBuf.writeUInt32LE(jsonBytes.length, 4);
  jsonBytes.copy(headerBuf, 8);

  // Chromium Pickle for header size: 4-byte uint32 payload.
  const sizeBuf = Buffer.alloc(8);
  sizeBuf.writeUInt32LE(4, 0);
  sizeBuf.writeUInt32LE(headerBuf.length, 4);

  fs.mkdirSync(path.dirname(outputFile), { recursive: true });
  const fd = fs.openSync(outputFile, 'w');
  try {
    fs.writeSync(fd, sizeBuf);
    fs.writeSync(fd, headerBuf);
    for (const chunk of chunks) {
      if (chunk.length > 0) fs.writeSync(fd, chunk);
    }
  } finally {
    fs.closeSync(fd);
  }
}

module.exports = { createAsar };
