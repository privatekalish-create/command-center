import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const assetsDir = path.resolve(__dirname, '..', 'assets');
fs.mkdirSync(assetsDir, { recursive: true });

// CRC32 table for valid PNG chunks
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter: None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([signature, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

function blend(dst, r, g, b, a) {
  if (a <= 0) return;
  const sa = Math.min(1, Math.max(0, a));
  const da = dst[3] / 255;
  const outA = sa + da * (1 - sa);
  if (outA <= 0) return;
  dst[0] = Math.round((r * sa + dst[0] * da * (1 - sa)) / outA);
  dst[1] = Math.round((g * sa + dst[1] * da * (1 - sa)) / outA);
  dst[2] = Math.round((b * sa + dst[2] * da * (1 - sa)) / outA);
  dst[3] = Math.round(outA * 255);
}

// Modern neutral app icon:
// Rounded slate tile + crisp blue hairline border + white geometric hub/chevron mark + green status dot.
function sdRoundedBox(px, py, bx, by, r) {
  const qx = Math.abs(px) - bx + r;
  const qy = Math.abs(py) - by + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

function sdSegment(px, py, ax, ay, bx, by) {
  const pax = px - ax, pay = py - ay;
  const bax = bx - ax, bay = by - ay;
  const h = Math.max(0, Math.min(1, (pax * bax + pay * bay) / (bax * bax + bay * bay)));
  return Math.hypot(pax - bax * h, pay - bay * h);
}

function samplePixel(nx, ny) {
  const dst = [0, 0, 0, 0];
  const tileD = sdRoundedBox(nx, ny, 0.9, 0.9, 0.24);
  if (tileD <= 0) {
    // Clean dark slate gradient (#0f172a -> #1e293b)
    const t = (ny + 1) * 0.5;
    blend(dst, 15 + 15 * (1 - t), 23 + 18 * (1 - t), 42 + 17 * (1 - t), 1);

    // Subtle crisp blue border ring
    if (tileD >= -0.065) {
      blend(dst, 59, 130, 246, 0.85);
    } else if (tileD >= -0.085) {
      blend(dst, 148, 163, 184, 0.2);
    }
  }

  // Subtle central hub lines (connected command node motif)
  const nodes = [
    [-0.36, -0.34],
    [0.36, -0.34],
    [-0.36, 0.34],
    [0.36, 0.34],
  ];
  for (const [cx, cy] of nodes) {
    const lineD = sdSegment(nx, ny, 0, 0, cx, cy);
    if (lineD <= 0.055) {
      blend(dst, 96, 165, 250, 0.92);
    }
  }
  for (const [cx, cy] of nodes) {
    const nodeD = Math.hypot(nx - cx, ny - cy);
    if (nodeD <= 0.13) {
      blend(dst, 241, 245, 249, 1);
    }
  }

  // Center white hub ring + blue core
  const centerD = Math.hypot(nx, ny);
  if (centerD <= 0.18) {
    blend(dst, 248, 250, 252, 1);
  }
  if (centerD <= 0.085) {
    blend(dst, 37, 99, 235, 1);
  }

  // Small emerald online indicator dot (bottom-right)
  const dotD = Math.hypot(nx - 0.58, ny - 0.58);
  if (dotD <= 0.135) {
    blend(dst, 15, 23, 42, 1);
  }
  if (dotD <= 0.095) {
    blend(dst, 34, 197, 94, 1);
  }

  return dst;
}

function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const samples = size >= 64 ? 3 : 4; // super-sampled anti-aliasing
  const invSamples = 1 / (samples * samples);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let rAcc = 0, gAcc = 0, bAcc = 0, aAcc = 0;
      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const nx = ((x + (sx + 0.5) / samples) / size) * 2 - 1;
          const ny = ((y + (sy + 0.5) / samples) / size) * 2 - 1;
          const px = samplePixel(nx, ny);
          const a = px[3] / 255;
          rAcc += px[0] * a;
          gAcc += px[1] * a;
          bAcc += px[2] * a;
          aAcc += a;
        }
      }
      const outA = aAcc * invSamples;
      const idx = (y * size + x) * 4;
      if (outA > 0) {
        rgba[idx] = Math.round((rAcc * invSamples) / outA);
        rgba[idx + 1] = Math.round((gAcc * invSamples) / outA);
        rgba[idx + 2] = Math.round((bAcc * invSamples) / outA);
        rgba[idx + 3] = Math.round(outA * 255);
      }
    }
  }
  return encodePng(size, size, rgba);
}

function buildIco(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(entries.length, 4);

  const dir = Buffer.alloc(16 * entries.length);
  let offset = 6 + dir.length;
  for (let i = 0; i < entries.length; i++) {
    const { size, png } = entries[i];
    const base = i * 16;
    dir[base] = size >= 256 ? 0 : size;
    dir[base + 1] = size >= 256 ? 0 : size;
    dir[base + 2] = 0; // palette colors
    dir[base + 3] = 0; // reserved
    dir.writeUInt16LE(1, base + 4); // planes
    dir.writeUInt16LE(32, base + 6); // bpp
    dir.writeUInt32LE(png.length, base + 8);
    dir.writeUInt32LE(offset, base + 12);
    offset += png.length;
  }
  return Buffer.concat([header, dir, ...entries.map((e) => e.png)]);
}

const sizes = [256, 64, 48, 32, 16];
const rendered = sizes.map((size) => ({ size, png: renderIcon(size) }));

fs.writeFileSync(path.join(assetsDir, 'icon.png'), rendered[0].png);
fs.writeFileSync(path.join(assetsDir, 'tray.png'), rendered.find((e) => e.size === 32).png);
fs.writeFileSync(path.join(assetsDir, 'icon.ico'), buildIco(rendered));
console.log('[ICON] Generated icon.png (256), tray.png (32), icon.ico (256/64/48/32/16)');
