#!/usr/bin/env node
'use strict';

/**
 * Generates the placeholder pixel-art sprite sheets for the starter pets.
 *
 * Everything here uses Node built-ins only: a tiny RGBA canvas, a Bresenham
 * line rasterizer and a minimal PNG encoder backed by zlib. That keeps the
 * project free of native image dependencies so `npx desktop-pets` works out of
 * the box on Windows, macOS and Linux.
 *
 * Usage:
 *   node scripts/generate-placeholder-sprites.js
 *
 * Sheets are horizontal strips of square frames, matching the format described
 * in pets/<name>/pet.json and the README. Replace the PNGs with real art at any
 * time - the engine only reads pet.json.
 */

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const FRAME = 48;
const ROOT = path.join(__dirname, '..');

// ---------------------------------------------------------------------------
// PNG encoding
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeAndData = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typeAndData), 0);
  return Buffer.concat([length, typeAndData, crc]);
}

function encodePNG(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // filter: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA
  header[10] = 0; // deflate
  header[11] = 0; // adaptive filtering
  header[12] = 0; // no interlace

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------------------------------------------------------------------------
// Tiny raster canvas
// ---------------------------------------------------------------------------

const colorCache = new Map();

function parseColor(color) {
  if (Array.isArray(color)) return color;
  let parsed = colorCache.get(color);
  if (parsed) return parsed;
  const hex = color.replace('#', '');
  parsed = [
    parseInt(hex.slice(0, 2), 16),
    parseInt(hex.slice(2, 4), 16),
    parseInt(hex.slice(4, 6), 16),
    hex.length >= 8 ? parseInt(hex.slice(6, 8), 16) : 255,
  ];
  colorCache.set(color, parsed);
  return parsed;
}

class Frame {
  constructor(width = FRAME, height = FRAME) {
    this.width = width;
    this.height = height;
    this.pixels = Buffer.alloc(width * height * 4);
  }

  set(x, y, color) {
    const px = Math.round(x);
    const py = Math.round(y);
    if (px < 0 || py < 0 || px >= this.width || py >= this.height) return;
    const [r, g, b, a] = parseColor(color);
    const offset = (py * this.width + px) * 4;
    if (a === 255) {
      this.pixels[offset] = r;
      this.pixels[offset + 1] = g;
      this.pixels[offset + 2] = b;
      this.pixels[offset + 3] = 255;
      return;
    }
    // Source-over blend for the rare translucent pixel.
    const srcA = a / 255;
    const dstA = this.pixels[offset + 3] / 255;
    const outA = srcA + dstA * (1 - srcA);
    if (outA === 0) return;
    this.pixels[offset] = Math.round((r * srcA + this.pixels[offset] * dstA * (1 - srcA)) / outA);
    this.pixels[offset + 1] = Math.round(
      (g * srcA + this.pixels[offset + 1] * dstA * (1 - srcA)) / outA
    );
    this.pixels[offset + 2] = Math.round(
      (b * srcA + this.pixels[offset + 2] * dstA * (1 - srcA)) / outA
    );
    this.pixels[offset + 3] = Math.round(outA * 255);
  }

  rect(x, y, width, height, color) {
    for (let py = y; py < y + height; py += 1) {
      for (let px = x; px < x + width; px += 1) {
        this.set(px, py, color);
      }
    }
  }

  ellipse(cx, cy, rx, ry, color) {
    const minX = Math.floor(cx - rx);
    const maxX = Math.ceil(cx + rx);
    const minY = Math.floor(cy - ry);
    const maxY = Math.ceil(cy + ry);
    for (let y = minY; y <= maxY; y += 1) {
      for (let x = minX; x <= maxX; x += 1) {
        if (insideEllipse(x, y, cx, cy, rx, ry)) this.set(x, y, color);
      }
    }
  }

  triangle(a, b, c, color) {
    const minX = Math.floor(Math.min(a[0], b[0], c[0]));
    const maxX = Math.ceil(Math.max(a[0], b[0], c[0]));
    const minY = Math.floor(Math.min(a[1], b[1], c[1]));
    const maxY = Math.ceil(Math.max(a[1], b[1], c[1]));
    const area = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
    if (area === 0) return;
    for (let y = minY; y <= maxY; y += 1) {
      for (let x = minX; x <= maxX; x += 1) {
        const u = ((b[1] - c[1]) * (x - c[0]) + (c[0] - b[0]) * (y - c[1])) / area;
        const v = ((c[1] - a[1]) * (x - c[0]) + (a[0] - c[0]) * (y - c[1])) / area;
        if (u >= 0 && v >= 0 && u + v <= 1) this.set(x, y, color);
      }
    }
  }

  line(x0, y0, x1, y1, color, thickness = 1) {
    let x = Math.round(x0);
    let y = Math.round(y0);
    const endX = Math.round(x1);
    const endY = Math.round(y1);
    const dx = Math.abs(endX - x);
    const dy = -Math.abs(endY - y);
    const sx = x < endX ? 1 : -1;
    const sy = y < endY ? 1 : -1;
    let error = dx + dy;
    const offset = Math.floor((thickness - 1) / 2);

    for (;;) {
      this.rect(x - offset, y - offset, thickness, thickness, color);
      if (x === endX && y === endY) break;
      const doubled = 2 * error;
      if (doubled >= dy) {
        error += dy;
        x += sx;
      }
      if (doubled <= dx) {
        error += dx;
        y += sy;
      }
    }
  }

  polyline(points, color, thickness = 1) {
    for (let i = 0; i < points.length - 1; i += 1) {
      this.line(
        points[i][0],
        points[i][1],
        points[i + 1][0],
        points[i + 1][1],
        color,
        thickness
      );
    }
  }

  mirrored() {
    const out = new Frame(this.width, this.height);
    for (let y = 0; y < this.height; y += 1) {
      for (let x = 0; x < this.width; x += 1) {
        const from = (y * this.width + x) * 4;
        const to = (y * this.width + (this.width - 1 - x)) * 4;
        this.pixels.copy(out.pixels, to, from, from + 4);
      }
    }
    return out;
  }
}

function insideEllipse(x, y, cx, cy, rx, ry) {
  const dx = (x - cx) / rx;
  const dy = (y - cy) / ry;
  return dx * dx + dy * dy <= 1;
}

function scaleTriangle(triangle, factor) {
  const cx = (triangle[0][0] + triangle[1][0] + triangle[2][0]) / 3;
  const cy = (triangle[0][1] + triangle[1][1] + triangle[2][1]) / 3;
  return triangle.map(([x, y]) => [cx + (x - cx) * factor, cy + (y - cy) * factor]);
}

// ---------------------------------------------------------------------------
// Pet palettes and poses
// ---------------------------------------------------------------------------

const CAT = {
  fur: '#f6aa64',
  furDark: '#d6823e',
  furLight: '#ffe0b3',
  belly: '#fff5e4',
  outline: '#3b2822',
  eye: '#261814',
  shine: '#ffffff',
  cheek: '#ff96a8',
  nose: '#f06e88',
  earInner: '#ffb7c5',
  stripe: '#c96b2e',
  whisker: '#8a644e',
  tongue: '#f06e88',
  collar: '#e85266',
  bell: '#ffd55a',
  ears: 'pointy',
  tail: 'curl',
  muzzle: '#fff5e4',
  brow: '#c96b2e',
};

// A golden retriever: warm golden coat, feathery chest and tail, long droopy
// ears and a lighter muzzle. The pack id stays "dog" so existing commands and
// saved stats keep working.
const DOG = {
  fur: '#ebb34d',
  furDark: '#bf8329',
  furLight: '#fbe6b6',
  belly: '#fff4d8',
  outline: '#3b2822',
  eye: '#261814',
  shine: '#ffffff',
  cheek: '#ff9c9e',
  nose: '#241814',
  earInner: '#a86b24',
  stripe: null,
  whisker: null,
  tongue: '#f26f8a',
  collar: '#3f9c88',
  ears: 'floppy',
  earLong: true,
  tail: 'plume',
  muzzle: '#fdf0cf',
  brow: '#b87c28',
  chest: '#fff5dd',
  muzzleLong: true,
  paws: true,
  shade: true,
  ridge: '#f6cf78',
};

const ELEPHANT = {
  fur: '#a3b3c4',
  furDark: '#8091a3',
  furLight: '#d1dce6',
  belly: '#e9eff5',
  outline: '#2d3440',
  eye: '#1f252e',
  shine: '#ffffff',
  cheek: '#f69eb4',
  nose: '#8e9fb0',
  earInner: '#f0b8c8',
  stripe: null,
  whisker: null,
  tongue: '#e8889e',
  ears: 'big',
  tail: 'tuft',
  tailTuft: '#7c8d9e',
  muzzle: '#d1dce6',
  brow: '#7c8d9e',
  trunk: true,
  tusk: true,
  tusks: '#fff9ea',
};

const LION = {
  fur: '#f2bc61',
  furDark: '#d0933b',
  furLight: '#ffe3ab',
  belly: '#fff4d9',
  outline: '#3b2822',
  eye: '#261814',
  shine: '#ffffff',
  cheek: '#ff989a',
  nose: '#8c5236',
  earInner: '#f7bda8',
  stripe: null,
  whisker: '#8a644e',
  tongue: '#f06e88',
  ears: 'pointy',
  tail: 'tuft',
  tailTuft: '#96541f',
  mane: '#a85d1c',
  maneLight: '#d98c2e',
  muzzle: '#fff4d9',
  brow: '#c98836',
};

const STYLES = { cat: CAT, dog: DOG, elephant: ELEPHANT, lion: LION };

// ---------------------------------------------------------------------------
// Drawing pieces
// ---------------------------------------------------------------------------

function drawTail(frame, style, cx, cy, sway, low) {
  if (style.tail === 'tuft') {
    // Lion tail: a thin line ending in a dark tuft.
    const points = low
      ? [
          [cx - 10, cy + 1],
          [cx - 15, cy + 3],
        ]
      : [
          [cx - 10, cy - 2],
          [cx - 15, cy - 6 - sway],
          [cx - 17, cy - 11 - sway * 2],
        ];
    frame.polyline(points, style.outline, 4);
    frame.polyline(points, style.fur, 2);
    const tip = points[points.length - 1];
    frame.ellipse(tip[0] - 1, tip[1] - 1, 3.5, 3, style.outline);
    frame.ellipse(tip[0] - 1, tip[1] - 1, 2.5, 2, style.tailTuft || style.furDark);
    return;
  }

  if (style.tail === 'feather') {
    // Parrot tail: a fan of long feathers.
    const baseX = cx - 10;
    const baseY = cy - 2;
    const feathers = low
      ? [
          [-7, 4],
          [-5, 6],
          [-2, 6],
        ]
      : [
          [-12, -5 - sway],
          [-14, -1 - sway],
          [-11, 4 - sway],
        ];
    for (const [dx, dy] of feathers) {
      frame.line(baseX, baseY, baseX + dx, baseY + dy, style.outline, 3);
      frame.line(baseX, baseY, baseX + dx, baseY + dy, style.tailFeather || style.furDark, 1.5);
    }
    return;
  }

  if (style.tail === 'plume') {
    // Golden retriever plume: one thick, slightly curved tail with a pale
    // feathered underside. Small tufts keep it from reading as a balloon.
    const points = low
      ? [
          [cx - 9, cy + 1],
          [cx - 14, cy + 3],
          [cx - 17, cy + 4],
        ]
      : [
          [cx - 9, cy],
          [cx - 14, cy - 5 - sway],
          [cx - 17, cy - 10 - sway * 2],
          [cx - 16 + sway, cy - 14 - sway],
        ];
    frame.polyline(points, style.outline, 9);
    frame.polyline(points, style.fur, 7);
    const tip = points[points.length - 1];
    frame.ellipse(tip[0], tip[1] - 1, 4, 4, style.outline);
    frame.ellipse(tip[0], tip[1] - 1, 3, 3, style.fur);
    // Pale feathering along the underside of the tail.
    frame.ellipse(points[1][0] - 1, points[1][1] + 2, 2, 1.5, style.furLight);
    frame.ellipse(tip[0] - 1, tip[1] + 1, 2, 2, style.furLight);
    return;
  }

  if (style.tail === 'curl') {
    const points = low
      ? [
          [cx - 9, cy],
          [cx - 15, cy + 1],
          [cx - 18, cy + 5],
        ]
      : [
          [cx - 9, cy - 2],
          [cx - 15, cy - 5 - sway],
          [cx - 18, cy - 11 - sway],
          [cx - 15 + sway, cy - 16],
        ];
    frame.polyline(points, style.outline, 4);
    frame.polyline(points, style.fur, 2);
    const tip = points[points.length - 1];
    frame.rect(tip[0], tip[1], 2, 2, style.furLight);
    return;
  }

  const points = low
    ? [
        [cx - 10, cy + 1],
        [cx - 14, cy + 3],
      ]
    : [
        [cx - 10, cy - 2],
        [cx - 14, cy - 7 - sway],
        [cx - 16, cy - 11 - sway * 2],
      ];
  frame.polyline(points, style.outline, 4);
  frame.polyline(points, style.fur, 2);
  const tip = points[points.length - 1];
  frame.rect(tip[0], tip[1], 2, 2, style.furLight);
}

function drawLeg(frame, style, x, top, height, far) {
  if (height <= 0) return;

  if (style.thinLegs) {
    frame.rect(x, top, 2, height, style.outline);
    frame.rect(x, top, 1, Math.max(1, height - 1), far ? style.furDark : style.leg);
    return;
  }

  const color = style.leg || (far ? style.furDark : style.fur);
  const paw = style.paws ? style.belly : far ? style.furDark : style.furLight;
  // Chubby rounded paw-legs for a cuter silhouette.
  frame.rect(x - 1, top, 6, height, style.outline);
  frame.rect(x, top, 4, Math.max(1, height - 1), color);
  frame.ellipse(x + 1.5, top + height - 1, 2.5, 1.5, style.outline);
  frame.rect(x, top + height - 2, 4, 2, paw);
}

function drawRaisedPaw(frame, style, x, top, far) {
  const color = far ? style.furDark : style.fur;
  frame.rect(x - 1, top, 5, 7, style.outline);
  frame.rect(x, top + 2, 3, 4, color);
  frame.rect(x, top, 3, 2, style.furLight);
}

function drawPointyEar(frame, style, triangle) {
  const expanded = scaleTriangle(triangle, 1.14);
  frame.triangle(expanded[0], expanded[1], expanded[2], style.outline);
  const fur = scaleTriangle(triangle, 0.72);
  frame.triangle(fur[0], fur[1], fur[2], style.fur);
  const inner = scaleTriangle(triangle, 0.34);
  frame.triangle(inner[0], inner[1], inner[2], style.earInner);
}

function drawEars(frame, style, hx, hy, droop) {
  if (style.ears === 'pointy') {
    const tipDrop = droop * 5;
    drawPointyEar(frame, style, [
      [hx - 8, hy - 2],
      [hx - 7 + droop * 2, hy - 11 + tipDrop],
      [hx - 1, hy - 4],
    ]);
    drawPointyEar(frame, style, [
      [hx + 1, hy - 4],
      [hx + 7 - droop * 2, hy - 11 + tipDrop],
      [hx + 8, hy - 2],
    ]);
    return;
  }

  if (style.ears === 'big') {
    // Elephant ears: two wide fans behind the head.
    for (const side of [-1, 1]) {
      const ex = hx + side * 6;
      frame.ellipse(ex, hy - 1 + droop * 2, 6, 8.5, style.outline);
      frame.ellipse(ex, hy - 1 + droop * 2, 5, 7.5, style.fur);
      frame.ellipse(ex + side, hy + 3 + droop * 2, 3, 3.5, style.earInner);
    }
    return;
  }

  if (style.ears === 'crest') {
    // Parrot crest: a few feathers on top of the head.
    const crest = style.crest || style.furLight;
    const spikes = [
      [-4, 1],
      [0, 2],
      [3, 1],
    ];
    for (const [dx, lift] of spikes) {
      const bx = hx + dx;
      frame.triangle(
        [bx - 2, hy - 6],
        [bx + 2, hy - 6],
        [bx + droop * 2, hy - 10 - lift],
        style.outline
      );
      frame.triangle([bx - 1, hy - 6], [bx + 1, hy - 6], [bx, hy - 9 - lift], crest);
    }
    return;
  }

  if (style.ears === 'none') return;

  // Floppy dog ears hang on either side of the head. Retrievers get longer,
  // slightly flatter ears with a soft inner fold that reach below the muzzle.
  const earRx = style.earLong ? 3.5 : 4;
  const earRy = style.earLong ? 9 : 7;
  const earY = hy + 1 + droop * 2 + (style.earLong ? 1.5 : 0);
  for (const side of [-1, 1]) {
    const ex = hx + side * 8;
    frame.ellipse(ex, earY, earRx, earRy, style.outline);
    frame.ellipse(ex, earY, earRx - 1, earRy - 1, style.furDark);
    frame.ellipse(ex, earY + 2.5, 1.5, 3.5, style.earInner);
  }
}

function drawHead(frame, style, hx, hy, mood = 'open', options = {}) {
  const droop = options.droop || 0;
  const mouth = options.mouth || (mood === 'happy' ? 'smile' : 'line');

  if (style.mane) {
    // A lion's mane sits behind the head and ears.
    const ring = [
      [0, -9],
      [6, -7],
      [8, -1],
      [7, 5],
      [4, 8],
      [0, 9],
      [-4, 8],
      [-7, 5],
      [-8, -1],
      [-6, -7],
    ];
    for (const [dx, dy] of ring) frame.ellipse(hx + dx, hy + dy, 4, 4, style.outline);
    for (const [dx, dy] of ring) frame.ellipse(hx + dx, hy + dy, 3, 3, style.maneLight || style.mane);
    frame.ellipse(hx, hy, 10, 10, style.mane);
  }

  drawEars(frame, style, hx, hy, droop);

  frame.ellipse(hx, hy, 9.8, style.muzzleLong ? 9 : 9.5, style.outline);
  frame.ellipse(hx, hy, 8.8, style.muzzleLong ? 8 : 8.5, style.fur);

  if (style.muzzleLong) {
    frame.ellipse(hx + 3.5, hy + 4, 5.4, 3.2, style.outline);
    frame.ellipse(hx + 3.5, hy + 4, 4.6, 2.5, style.muzzle);
    frame.ellipse(hx + 1.5, hy + 5.6, 2.4, 1.4, style.muzzle);
  } else {
    frame.ellipse(hx + 1, hy + 4, 5.2, 3.6, style.muzzle);
  }

  if (style.stripe) {
    frame.rect(hx - 3, hy - 7, 1, 3, style.stripe);
    frame.rect(hx + 0, hy - 8, 1, 3, style.stripe);
    frame.rect(hx + 3, hy - 7, 1, 3, style.stripe);
  } else if (style.brow) {
    frame.rect(hx - 6, hy - 5, 2, 1, style.brow);
    frame.rect(hx + 4, hy - 5, 2, 1, style.brow);
  }

  // Rosy blush cheeks!
  if (style.cheek) {
    frame.ellipse(hx - 6.5, hy + 2.5, 1.8, 1.1, style.cheek);
    frame.ellipse(hx + 6.5, hy + 2.5, 1.8, 1.1, style.cheek);
  }

  const eyeY = hy - 2.5;

  if (mood === 'closed') {
    frame.set(hx - 6, eyeY + 1, style.outline);
    frame.rect(hx - 5, eyeY + 2, 2, 1, style.outline);
    frame.set(hx - 3, eyeY + 1, style.outline);
    frame.set(hx + 3, eyeY + 1, style.outline);
    frame.rect(hx + 4, eyeY + 2, 2, 1, style.outline);
    frame.set(hx + 6, eyeY + 1, style.outline);
  } else if (mood === 'happy') {
    frame.set(hx - 6, eyeY + 2, style.outline);
    frame.rect(hx - 5, eyeY + 1, 2, 1, style.outline);
    frame.set(hx - 3, eyeY + 2, style.outline);
    frame.set(hx + 3, eyeY + 2, style.outline);
    frame.rect(hx + 4, eyeY + 1, 2, 1, style.outline);
    frame.set(hx + 6, eyeY + 2, style.outline);
  } else if (mood === 'sad') {
    frame.rect(hx - 6, eyeY, 3, 3, style.eye);
    frame.rect(hx + 4, eyeY, 3, 3, style.eye);
    frame.set(hx - 6, eyeY, style.shine);
    frame.set(hx + 4, eyeY, style.shine);
    frame.set(hx - 4, eyeY + 2, style.shine);
    frame.set(hx + 6, eyeY + 2, style.shine);
    frame.rect(hx - 6, eyeY - 2, 2, 1, style.furDark);
    frame.rect(hx + 5, eyeY - 2, 2, 1, style.furDark);
  } else {
    // Big glossy kawaii eyes with dual highlights.
    frame.rect(hx - 6, eyeY, 3, 4, style.eye);
    frame.rect(hx + 4, eyeY, 3, 4, style.eye);
    frame.rect(hx - 6, eyeY, 2, 2, style.shine);
    frame.rect(hx + 4, eyeY, 2, 2, style.shine);
    frame.set(hx - 4, eyeY + 3, style.shine);
    frame.set(hx + 6, eyeY + 3, style.shine);
  }

  // Nose, mouth, beak or trunk, depending on the species.
  const mx = style.muzzleLong ? hx + 3 : hx + 1;
  const noseX = style.muzzleLong ? hx + 5 : hx;
  if (style.trunk) {
    if (style.tusk) {
      frame.triangle([hx - 3, hy + 7], [hx + 1, hy + 7], [hx - 2, hy + 12], style.tusks);
    }
    const trunk =
      mood === 'happy'
        ? [
            [hx + 1, hy + 2],
            [hx + 6, hy + 3],
            [hx + 9, hy],
            [hx + 8, hy - 4],
          ]
        : [
            [hx + 1, hy + 2],
            [hx + 4, hy + 6],
            [hx + 4, hy + 10],
            [hx + 1, hy + 13],
          ];
    frame.polyline(trunk, style.outline, 6);
    frame.polyline(trunk, style.fur, 4);
    const tip = trunk[trunk.length - 1];
    frame.rect(tip[0] - 1, tip[1] - 1, 3, 2, style.furDark);
  } else if (style.beak) {
    frame.triangle([mx - 2, hy + 1], [mx + 4, hy + 3], [mx - 1, hy + 6], style.outline);
    frame.triangle([mx - 1, hy + 2], [mx + 3, hy + 3], [mx - 1, hy + 5], style.beakColor);
  } else {
    frame.rect(noseX, hy + 2, 3, 2, style.nose);
    frame.set(noseX + 1, hy + 4, style.nose);
    if (mouth === 'eat') {
      frame.rect(mx - 1, hy + 5, 3, 2, style.outline);
      if (options.chew) frame.rect(mx, hy + 6, 1, 1, style.tongue);
    } else if (mouth === 'tongue') {
      frame.rect(mx - 2, hy + 5, 1, 1, style.outline);
      frame.rect(mx - 1, hy + 6, 3, 1, style.outline);
      frame.rect(mx + 2, hy + 5, 1, 1, style.outline);
      frame.rect(mx, hy + 6, 2, 3, style.tongue);
    } else if (mouth === 'smile') {
      frame.rect(mx - 2, hy + 5, 1, 1, style.outline);
      frame.rect(mx - 1, hy + 6, 2, 1, style.outline);
      frame.set(mx + 1, hy + 5, style.outline);
      frame.rect(mx + 2, hy + 6, 2, 1, style.outline);
      frame.set(mx + 4, hy + 5, style.outline);
    } else if (mouth === 'sad') {
      frame.rect(mx - 1, hy + 6, 3, 1, style.outline);
    } else {
      // Cute `:3` kitty/puppy mouth
      frame.set(mx - 2, hy + 5, style.outline);
      frame.set(mx - 1, hy + 6, style.outline);
      frame.set(mx, hy + 5, style.outline);
      frame.set(mx + 1, hy + 6, style.outline);
      frame.set(mx + 2, hy + 5, style.outline);
    }
  }

  if (style.whisker) {
    frame.rect(hx - 14, hy + 3, 6, 1, style.whisker);
    frame.rect(hx - 14, hy + 5, 6, 1, style.whisker);
    frame.rect(hx + 7, hy + 3, 6, 1, style.whisker);
    frame.rect(hx + 7, hy + 5, 6, 1, style.whisker);
  }
}

function drawStanding(style, options = {}) {
  const frame = new Frame();
  const bob = options.bob || 0;
  const jump = options.jump || 0;
  const bodyDy = options.bodyDy || 0;
  const phase = options.phase;
  const cx = 21;
  const cy = 32 + bob + jump + bodyDy;
  const hx = 35;
  const hy = 21 + bob + jump + bodyDy + (options.headDy || 0);
  const mood = options.mood || 'open';
  const sway = options.sway || 0;

  drawTail(frame, style, cx, cy, sway, Boolean(options.tailLow));

  const phaseCount = options.phaseCount || 8;
  const swing = phase == null ? 0 : Math.sin((phase / phaseCount) * Math.PI * 2);
  const step = Math.round(swing * 2.4);
  const lifts =
    phase == null
      ? [0, 0, 0, 0]
      : [0, 1, 2, 3].map((index) =>
          Math.max(
            0,
            Math.round(Math.sin((phase / phaseCount) * Math.PI * 2 + (index * Math.PI) / 2) * 2.6)
          )
        );
  const legTop = 38 + bob + jump;
  const heights = lifts.map((lift) => 7 - lift);

  // Far legs live behind the body.
  drawLeg(frame, style, cx - 9 + step, legTop, heights[0], true);
  if (!options.frontUp) {
    drawLeg(frame, style, cx + 8 - step, legTop, heights[1], true);
  } else {
    drawRaisedPaw(frame, style, cx + 8, 34 + jump, true);
  }

  frame.ellipse(cx, cy, 13, 9, style.outline);
  frame.ellipse(cx, cy, 11.5, 8, style.fur);

  if (style.shade) {
    // Golden coat: a soft sunlit ridge along the back keeps the body from
    // reading as a flat oval without looking like a patch.
    frame.ellipse(cx - 2, cy - 4, 8, 1.8, style.ridge || style.furLight);
  }

  frame.ellipse(cx + 3, cy + 4, 6.5, 4.5, style.belly);

  if (style.chest) {
    // Feathery chest ruff.
    frame.ellipse(cx + 7, cy + 2, 3.5, 4.5, style.chest);
    frame.ellipse(cx - 8, cy + 2, 2, 3, style.furDark);
  }

  if (style.wings) {
    frame.ellipse(cx - 2, cy - 1, 7, 5, style.outline);
    frame.ellipse(cx - 2, cy - 1, 6, 4, style.wing);
    frame.ellipse(cx - 4, cy, 3, 1.6, style.wingLight);
  }

  if (style.stripe) {
    for (const offset of [-6, -1, 4]) {
      for (let y = cy - 7; y <= cy - 2; y += 1) {
        if (insideEllipse(cx + offset, y, cx, cy, 11.5, 8)) {
          frame.set(cx + offset, y, style.stripe);
          frame.set(cx + offset + 1, y, style.stripe);
        }
      }
    }
  } else if (style.patch) {
    frame.ellipse(cx - 5, cy - 3, 3.5, 2, style.patch);
  }

  // Near legs.
  drawLeg(frame, style, cx - 4 - step, legTop, heights[2], false);
  if (!options.frontUp) {
    drawLeg(frame, style, cx + 3 + step, legTop, heights[3], false);
  } else {
    drawRaisedPaw(frame, style, cx + 4, 32 + jump, false);
  }

  if (style.collar) {
    frame.rect(cx + 8, cy - 3, 6, 2, style.collar);
    if (style.bell) frame.rect(cx + 12, cy - 1, 2, 2, style.bell);
  }

  drawHead(frame, style, hx, hy, mood, {
    droop: options.droop || 0,
    mouth: options.mouth,
    chew: options.chew,
  });

  if (options.sparkle) {
    const sx = options.sparkleX || 7;
    const sy = options.sparkleY || 8;
    const sc = '#ffd866';
    frame.set(sx, sy - 1, sc);
    frame.set(sx, sy + 1, sc);
    frame.set(sx - 1, sy, sc);
    frame.set(sx + 1, sy, sc);
    frame.set(sx, sy, '#ffffff');
  }

  return frame;
}

function drawSitting(style, options = {}) {
  const frame = new Frame();
  const bob = options.bob || 0;
  const sway = options.sway || 0;
  const cx = 20;
  const cy = 33 + bob;
  const hx = 31;
  const hy = 19 + bob + (options.headDy || 0);
  const mood = options.mood || 'open';

  // Tail curled around the feet.
  const tail = [
    [cx - 8, cy + 8],
    [5, cy + 9],
    [3, cy + 4 + sway],
    [7, cy + 1 + sway],
  ];
  frame.polyline(tail, style.outline, 4);
  frame.polyline(tail, style.fur, 2);

  frame.ellipse(cx, cy, 12, 11, style.outline);
  frame.ellipse(cx, cy, 10.5, 10, style.fur);

  if (style.shade) {
    frame.ellipse(cx + 1, cy - 6, 7, 2, style.ridge || style.furLight);
  }

  frame.ellipse(14, cy + 5, 6, 5, style.furDark);
  frame.ellipse(25, cy + 4, 5.5, 4, style.belly);

  if (style.chest) {
    // Feathery chest ruff spilling over the front legs.
    frame.ellipse(cx + 7, cy + 3, 3.5, 4.5, style.chest);
  }

  if (style.wings) {
    frame.ellipse(cx - 1, cy - 2, 7, 5.5, style.outline);
    frame.ellipse(cx - 1, cy - 2, 6, 4.5, style.wing);
    frame.ellipse(cx - 3, cy - 1, 3, 1.6, style.wingLight);
  }

  if (style.stripe) {
    for (const offset of [-6, -1, 4]) {
      for (let y = cy - 9; y <= cy - 4; y += 1) {
        if (insideEllipse(cx + offset, y, cx, cy, 10.5, 10)) {
          frame.set(cx + offset, y, style.stripe);
          frame.set(cx + offset + 1, y, style.stripe);
        }
      }
    }
  } else if (style.patch) {
    frame.ellipse(cx - 4, cy - 3, 3.5, 2, style.patch);
  }

  // A small gap between the two front legs keeps them readable at 3x scale.
  drawLeg(frame, style, 25, 32 + bob, 12, true);
  drawLeg(frame, style, 32, 31 + bob, 13, false);

  if (style.collar) {
    frame.rect(26, 26 + bob, 7, 2, style.collar);
    if (style.bell) frame.rect(31, 28 + bob, 2, 2, style.bell);
  }

  drawHead(frame, style, hx, hy, mood, {
    droop: options.droop || 0,
    mouth: options.mouth,
  });

  return frame;
}

function drawSleeping(style, breathing) {
  const frame = new Frame();
  const cy = 36 + (breathing ? 0 : 1);
  const headY = 31 + (breathing ? 0 : 1);

  drawTail(frame, style, 20, 41, 0, true);

  frame.ellipse(23, cy, 15, 7.5 + (breathing ? 0.5 : 0), style.outline);
  frame.ellipse(23, cy, 13.5, 6.5 + (breathing ? 0.5 : 0), style.fur);
  frame.ellipse(27, cy + 3, 7, 3, style.belly);

  if (style.wings) {
    frame.ellipse(20, cy - 1, 8, 4, style.outline);
    frame.ellipse(20, cy - 1, 7, 3, style.wing);
  }

  if (style.stripe) {
    for (const offset of [-6, 0]) {
      for (let y = cy - 5; y <= cy - 1; y += 1) {
        if (insideEllipse(14 + offset, y, 23, cy, 13.5, 6.5)) {
          frame.set(14 + offset, y, style.stripe);
          frame.set(15 + offset, y, style.stripe);
        }
      }
    }
  } else if (style.patch) {
    frame.ellipse(17, cy - 2, 3.5, 2, style.patch);
  }

  // Tail curled around the front.
  frame.polyline(
    [
      [10, 41],
      [16, 44],
      [25, 44],
    ],
    style.outline,
    3
  );
  frame.polyline(
    [
      [10, 41],
      [16, 44],
      [25, 44],
    ],
    style.fur,
    1.5
  );

  drawHead(frame, style, 33, headY, 'closed', { droop: 1 });
  frame.ellipse(37, 40, 4, 2.5, style.outline);
  frame.ellipse(37, 40, 3, 1.8, style.furLight);

  return frame;
}

// ---------------------------------------------------------------------------
// Animation frames
// ---------------------------------------------------------------------------

function animationFrames(style) {
  const idle = Array.from({ length: 8 }, (_, index) => {
    const wave = Math.sin((index / 8) * Math.PI * 2);
    return drawSitting(style, {
      bob: wave > 0.65 ? 1 : 0,
      sway: Math.round(wave * 1.2),
      mood: index === 6 ? 'closed' : 'open',
    });
  });

  const walkRight = Array.from({ length: 8 }, (_, index) => {
    const wave = Math.sin((index / 8) * Math.PI * 2);
    return drawStanding(style, {
      phase: index,
      phaseCount: 8,
      bob: Math.abs(Math.round(wave)),
      sway: Math.round(wave * 1.4),
      mood: 'open',
    });
  });

  const walkLeft = walkRight.map((frame) => frame.mirrored());

  const sleep = Array.from({ length: 6 }, (_, index) => drawSleeping(style, index < 3));

  // Smooth chewing cycle: head dips smoothly toward the snack and chews.
  const eat = Array.from({ length: 6 }, (_, index) =>
    drawStanding(style, {
      bob: index === 2 || index === 3 ? 1 : 0,
      headDy: [7, 10, 13, 14, 12, 9][index],
      mood: index === 2 || index === 3 ? 'closed' : 'open',
      mouth: 'eat',
      chew: index === 2 || index === 4,
      tailLow: true,
      sway: Math.round(Math.sin((index / 6) * Math.PI * 2)),
    })
  );

  // Smooth 8-frame playful pounce with full legs and joyful sparkles.
  const play = Array.from({ length: 8 }, (_, index) => {
    const arc = Math.sin((index / 8) * Math.PI);
    return drawStanding(style, {
      jump: -Math.round(arc * 3),
      sway: Math.round(Math.sin((index / 8) * Math.PI * 2) * 1.8),
      mood: 'happy',
      mouth: style.ears === 'floppy' && index % 4 < 2 ? 'tongue' : 'smile',
      frontUp: true,
      phase: index,
      phaseCount: 8,
      sparkle: index % 2 === 0,
      sparkleX: index % 4 === 0 ? 7 : 41,
      sparkleY: index % 4 === 0 ? 9 : 7,
    });
  });

  const hungry = Array.from({ length: 6 }, (_, index) => {
    const wave = Math.sin((index / 6) * Math.PI * 2);
    return drawSitting(style, {
      bob: wave > 0.5 ? 1 : 0,
      headDy: 2 + (wave > 0.5 ? 1 : 0),
      sway: Math.round(wave),
      mood: 'sad',
      mouth: 'sad',
      droop: 1,
    });
  });

  const happy = Array.from({ length: 8 }, (_, index) => {
    const arc = Math.sin((index / 8) * Math.PI);
    return drawStanding(style, {
      jump: -Math.round(arc * 3),
      sway: Math.round(Math.sin((index / 8) * Math.PI * 2) * 1.8),
      mood: 'happy',
      mouth: style.ears === 'floppy' && index % 4 < 2 ? 'tongue' : 'smile',
      sparkle: index % 2 === 1,
      sparkleX: index % 4 === 1 ? 8 : 40,
      sparkleY: index % 4 === 1 ? 8 : 6,
    });
  });

  return {
    idle,
    'walk-left': walkLeft,
    'walk-right': walkRight,
    sleep,
    eat,
    play,
    hungry,
    happy,
  };
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

function writeSheet(frames, outputFile) {
  const width = FRAME * frames.length;
  const rgba = Buffer.alloc(width * FRAME * 4);

  frames.forEach((frame, index) => {
    for (let y = 0; y < FRAME; y += 1) {
      const sourceStart = y * FRAME * 4;
      const targetStart = (y * width + index * FRAME) * 4;
      frame.pixels.copy(rgba, targetStart, sourceStart, sourceStart + FRAME * 4);
    }
  });

  fs.writeFileSync(outputFile, encodePNG(width, FRAME, rgba));
  return { file: outputFile, width, height: FRAME, frames: frames.length };
}

function makeTrayIcon() {
  const frame = new Frame(32, 32);
  const dark = '#3a2a24';
  const orange = '#f0a35e';
  const cream = '#ffd6a1';

  const toes = [
    [8, 12, 3.2],
    [13.5, 8.5, 3.4],
    [19, 8.5, 3.4],
    [24.5, 12, 3.2],
  ];

  for (const [x, y, radius] of toes) {
    frame.ellipse(x, y, radius + 1, radius + 1, dark);
    frame.ellipse(x, y, radius, radius, orange);
  }

  frame.ellipse(16, 21, 8, 6.5, dark);
  frame.ellipse(16, 21, 6.5, 5, orange);
  frame.ellipse(13, 19, 2, 1.5, cream);

  return encodePNG(32, 32, frame.pixels);
}

function main() {
  for (const [petId, style] of Object.entries(STYLES)) {
    const outputDir = path.join(ROOT, 'pets', petId);
    fs.mkdirSync(outputDir, { recursive: true });

    const animations = animationFrames(style);
    for (const [name, frames] of Object.entries(animations)) {
      const result = writeSheet(frames, path.join(outputDir, `${name}.png`));
      console.log(
        `  ${petId}/${name}.png  ${result.frames} frames  ${result.width}x${result.height}`
      );
    }
  }

  const assetsDir = path.join(ROOT, 'assets');
  fs.mkdirSync(assetsDir, { recursive: true });
  fs.writeFileSync(path.join(assetsDir, 'tray-icon.png'), makeTrayIcon());
  console.log('  assets/tray-icon.png  32x32');

  console.log('\nPlaceholder sprites generated. Edit pet.json to use your own art.');
}

if (require.main === module) {
  main();
}

module.exports = { encodePNG, Frame, animationFrames, STYLES };
