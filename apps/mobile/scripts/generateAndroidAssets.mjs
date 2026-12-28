#!/usr/bin/env node
/**
 * Generates Android adaptive launcher icons and obsidian (#090a0d) splash screens
 * from assets/icon-source.png (falling back to apps/desktop/assets/icon.png)
 * using pure Node.js (zero external dependencies).
 *
 * Outputs:
 *   - mipmap-{mdpi,hdpi,xhdpi,xxhdpi,xxxhdpi}/ic_launcher.png
 *   - mipmap-{mdpi,hdpi,xhdpi,xxhdpi,xxxhdpi}/ic_launcher_round.png
 *   - mipmap-{mdpi,hdpi,xhdpi,xxhdpi,xxxhdpi}/ic_launcher_foreground.png
 *   - mipmap-anydpi-v26/ic_launcher.xml
 *   - mipmap-anydpi-v26/ic_launcher_round.xml
 *   - values/ic_launcher_background.xml
 *   - drawable/splash.png
 *   - drawable-{port,land}-{mdpi,hdpi,xhdpi,xxhdpi,xxxhdpi}/splash.png
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const mobileRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(mobileRoot, '..', '..');
const masterIconPath = path.join(repoRoot, 'assets', 'icon-source.png');
const fallbackIconPath = path.join(repoRoot, 'apps', 'desktop', 'assets', 'icon.png');
const srcIconPath = fs.existsSync(masterIconPath) ? masterIconPath : fallbackIconPath;
const resDir = path.join(mobileRoot, 'android', 'app', 'src', 'main', 'res');

const BG_COLOR = [0x09, 0x0a, 0x0d, 0xff]; // #090a0d obsidian
const BG_HEX = '#090a0d';

// Precompute CRC32 table for PNG chunk checksums
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePngRgba(filePath) {
  const buf = fs.readFileSync(filePath);
  const signature = buf.subarray(0, 8);
  if (!signature.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    throw new Error(`Not a valid PNG file: ${filePath}`);
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idatChunks = [];

  while (offset < buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const data = buf.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;

    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }
  }

  if (bitDepth !== 8 || interlace !== 0 || (colorType !== 6 && colorType !== 2)) {
    throw new Error(
      `Unsupported PNG format in ${filePath}: bitDepth=${bitDepth}, colorType=${colorType}, interlace=${interlace}`
    );
  }

  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const inflated = zlib.inflateSync(Buffer.concat(idatChunks));
  const raw = Buffer.alloc(height * stride);

  let inPos = 0;
  for (let y = 0; y < height; y++) {
    const filter = inflated[inPos++];
    const rowStart = y * stride;
    const prevRowStart = (y - 1) * stride;
    for (let x = 0; x < stride; x++) {
      const byte = inflated[inPos++];
      const a = x >= bpp ? raw[rowStart + x - bpp] : 0;
      const b = y > 0 ? raw[prevRowStart + x] : 0;
      const c = y > 0 && x >= bpp ? raw[prevRowStart + x - bpp] : 0;
      let val = byte;
      if (filter === 1) val = (byte + a) & 0xff;
      else if (filter === 2) val = (byte + b) & 0xff;
      else if (filter === 3) val = (byte + ((a + b) >>> 1)) & 0xff;
      else if (filter === 4) val = (byte + paethPredictor(a, b, c)) & 0xff;
      raw[rowStart + x] = val;
    }
  }

  if (colorType === 6) {
    return { width, height, data: raw };
  }

  const rgba = Buffer.alloc(width * height * 4);
  for (let i = 0, j = 0; i < width * height * 3; i += 3, j += 4) {
    rgba[j] = raw[i];
    rgba[j + 1] = raw[i + 1];
    rgba[j + 2] = raw[i + 2];
    rgba[j + 3] = 255;
  }
  return { width, height, data: rgba };
}

function encodePngRgba(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = width * 4;
  const filtered = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    const outOff = y * (stride + 1);
    filtered[outOff] = 0; // filter type None
    rgba.copy(filtered, outOff + 1, y * stride, y * stride + stride);
  }

  const idat = zlib.deflateSync(filtered, { level: 9 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', idat),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

function createCanvas(width, height, fillRgba) {
  const data = Buffer.alloc(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = fillRgba[0];
    data[i + 1] = fillRgba[1];
    data[i + 2] = fillRgba[2];
    data[i + 3] = fillRgba[3];
  }
  return { width, height, data };
}

function resizeBilinear(src, dstW, dstH) {
  const dst = Buffer.alloc(dstW * dstH * 4);
  const xRatio = (src.width - 1) / Math.max(1, dstW - 1);
  const yRatio = (src.height - 1) / Math.max(1, dstH - 1);

  for (let y = 0; y < dstH; y++) {
    const sy = y * yRatio;
    const y0 = Math.floor(sy);
    const y1 = Math.min(src.height - 1, y0 + 1);
    const fy = sy - y0;

    for (let x = 0; x < dstW; x++) {
      const sx = x * xRatio;
      const x0 = Math.floor(sx);
      const x1 = Math.min(src.width - 1, x0 + 1);
      const fx = sx - x0;

      const i00 = (y0 * src.width + x0) * 4;
      const i10 = (y0 * src.width + x1) * 4;
      const i01 = (y1 * src.width + x0) * 4;
      const i11 = (y1 * src.width + x1) * 4;
      const di = (y * dstW + x) * 4;

      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      // Interpolate in premultiplied alpha space to avoid dark/light fringes
      const a00 = src.data[i00 + 3] / 255;
      const a10 = src.data[i10 + 3] / 255;
      const a01 = src.data[i01 + 3] / 255;
      const a11 = src.data[i11 + 3] / 255;
      const a = a00 * w00 + a10 * w10 + a01 * w01 + a11 * w11;

      if (a <= 0.0001) {
        dst[di] = 0;
        dst[di + 1] = 0;
        dst[di + 2] = 0;
        dst[di + 3] = 0;
        continue;
      }

      for (let c = 0; c < 3; c++) {
        const premul =
          src.data[i00 + c] * a00 * w00 +
          src.data[i10 + c] * a10 * w10 +
          src.data[i01 + c] * a01 * w01 +
          src.data[i11 + c] * a11 * w11;
        dst[di + c] = Math.min(255, Math.max(0, Math.round(premul / a)));
      }
      dst[di + 3] = Math.min(255, Math.max(0, Math.round(a * 255)));
    }
  }
  return { width: dstW, height: dstH, data: dst };
}

function downsamplePremultiplied(src, dstW, dstH) {
  if (src.width === dstW && src.height === dstH) {
    return { width: dstW, height: dstH, data: Buffer.from(src.data) };
  }

  const dst = Buffer.alloc(dstW * dstH * 4);
  const scaleX = src.width / dstW;
  const scaleY = src.height / dstH;

  for (let dy = 0; dy < dstH; dy++) {
    const sy0 = dy * scaleY;
    const sy1 = (dy + 1) * scaleY;
    const iy0 = Math.floor(sy0);
    const iy1 = Math.min(src.height - 1, Math.floor(sy1 - 1e-6));

    for (let dx = 0; dx < dstW; dx++) {
      const sx0 = dx * scaleX;
      const sx1 = (dx + 1) * scaleX;
      const ix0 = Math.floor(sx0);
      const ix1 = Math.min(src.width - 1, Math.floor(sx1 - 1e-6));

      let rAcc = 0;
      let gAcc = 0;
      let bAcc = 0;
      let aAcc = 0;
      let wAcc = 0;

      for (let sy = iy0; sy <= iy1; sy++) {
        const wy = Math.min(sy + 1, sy1) - Math.max(sy, sy0);
        if (wy <= 0) continue;
        const rowOffset = sy * src.width;
        for (let sx = ix0; sx <= ix1; sx++) {
          const wx = Math.min(sx + 1, sx1) - Math.max(sx, sx0);
          if (wx <= 0) continue;
          const w = wx * wy;
          const si = (rowOffset + sx) * 4;
          const sa = src.data[si + 3] / 255;
          rAcc += src.data[si] * sa * w;
          gAcc += src.data[si + 1] * sa * w;
          bAcc += src.data[si + 2] * sa * w;
          aAcc += sa * w;
          wAcc += w;
        }
      }

      const di = (dy * dstW + dx) * 4;
      if (wAcc <= 0 || aAcc <= 1e-6) {
        dst[di] = 0;
        dst[di + 1] = 0;
        dst[di + 2] = 0;
        dst[di + 3] = 0;
        continue;
      }

      const outA = Math.min(1, Math.max(0, aAcc / wAcc));
      dst[di] = Math.min(255, Math.max(0, Math.round(rAcc / aAcc)));
      dst[di + 1] = Math.min(255, Math.max(0, Math.round(gAcc / aAcc)));
      dst[di + 2] = Math.min(255, Math.max(0, Math.round(bAcc / aAcc)));
      dst[di + 3] = Math.min(255, Math.max(0, Math.round(outA * 255)));
    }
  }

  return { width: dstW, height: dstH, data: dst };
}

function resizeImage(src, dstW, dstH) {
  if (dstW <= src.width && dstH <= src.height) {
    return downsamplePremultiplied(src, dstW, dstH);
  }
  return resizeBilinear(src, dstW, dstH);
}

function compositeCenter(canvas, icon) {
  const ox = Math.floor((canvas.width - icon.width) / 2);
  const oy = Math.floor((canvas.height - icon.height) / 2);

  for (let y = 0; y < icon.height; y++) {
    const dy = oy + y;
    if (dy < 0 || dy >= canvas.height) continue;
    for (let x = 0; x < icon.width; x++) {
      const dx = ox + x;
      if (dx < 0 || dx >= canvas.width) continue;
      const si = (y * icon.width + x) * 4;
      const di = (dy * canvas.width + dx) * 4;
      const sa = icon.data[si + 3] / 255;
      const da = canvas.data[di + 3] / 255;
      const outA = sa + da * (1 - sa);
      if (outA <= 0) continue;
      for (let c = 0; c < 3; c++) {
        const outC = (icon.data[si + c] * sa + canvas.data[di + c] * da * (1 - sa)) / outA;
        canvas.data[di + c] = Math.min(255, Math.max(0, Math.round(outC)));
      }
      canvas.data[di + 3] = Math.min(255, Math.max(0, Math.round(outA * 255)));
    }
  }
}

function applyCircleMask(canvas) {
  const cx = (canvas.width - 1) / 2;
  const cy = (canvas.height - 1) / 2;
  const r = Math.min(canvas.width, canvas.height) / 2;
  for (let y = 0; y < canvas.height; y++) {
    for (let x = 0; x < canvas.width; x++) {
      const dist = Math.hypot(x - cx, y - cy);
      if (dist > r) {
        canvas.data[(y * canvas.width + x) * 4 + 3] = 0;
      } else if (dist > r - 1) {
        const coverage = Math.max(0, r - dist);
        const ai = (y * canvas.width + x) * 4 + 3;
        canvas.data[ai] = Math.round(canvas.data[ai] * coverage);
      }
    }
  }
}

function applyRoundedRectMask(canvas, radiusRatio = 0.2) {
  const w = canvas.width;
  const h = canvas.height;
  const r = Math.min(w, h) * radiusRatio;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const px = Math.max(r - x, 0, x - (w - 1 - r));
      const py = Math.max(r - y, 0, y - (h - 1 - r));
      const dist = Math.hypot(px, py);
      if (dist > r) {
        canvas.data[(y * w + x) * 4 + 3] = 0;
      } else if (dist > r - 1) {
        const coverage = Math.max(0, r - dist);
        const ai = (y * w + x) * 4 + 3;
        canvas.data[ai] = Math.round(canvas.data[ai] * coverage);
      }
    }
  }
}

function writePng(outPath, canvas) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, encodePngRgba(canvas.width, canvas.height, canvas.data));
}

if (!fs.existsSync(srcIconPath)) {
  console.error(`ERROR: Source icon not found at ${srcIconPath}`);
  process.exit(1);
}

if (!fs.existsSync(resDir)) {
  console.error(`ERROR: Android res directory not found at ${resDir}`);
  console.error('Run "npx cap add android" inside apps/mobile first.');
  process.exit(1);
}

const src = decodePngRgba(srcIconPath);
console.log(`[assets] Loaded ${srcIconPath} (${src.width}x${src.height})`);

const mipmapSpecs = [
  { density: 'mdpi', legacy: 48, adaptive: 108 },
  { density: 'hdpi', legacy: 72, adaptive: 162 },
  { density: 'xhdpi', legacy: 96, adaptive: 216 },
  { density: 'xxhdpi', legacy: 144, adaptive: 324 },
  { density: 'xxxhdpi', legacy: 192, adaptive: 432 },
];

for (const spec of mipmapSpecs) {
  const dir = path.join(resDir, `mipmap-${spec.density}`);

  // Legacy square (rounded corners) launcher icon
  const iconSize = Math.round(spec.legacy * 0.78);
  const scaledLegacy = resizeImage(src, iconSize, iconSize);
  const square = createCanvas(spec.legacy, spec.legacy, BG_COLOR);
  compositeCenter(square, scaledLegacy);
  applyRoundedRectMask(square, 0.22);
  writePng(path.join(dir, 'ic_launcher.png'), square);

  // Legacy round launcher icon
  const round = createCanvas(spec.legacy, spec.legacy, BG_COLOR);
  compositeCenter(round, scaledLegacy);
  applyCircleMask(round);
  writePng(path.join(dir, 'ic_launcher_round.png'), round);

  // Adaptive icon foreground (centered within 66% safe zone of 108dp canvas)
  const fgIconSize = Math.round(spec.adaptive * 0.56);
  const scaledFg = resizeImage(src, fgIconSize, fgIconSize);
  const fg = createCanvas(spec.adaptive, spec.adaptive, [0, 0, 0, 0]);
  compositeCenter(fg, scaledFg);
  writePng(path.join(dir, 'ic_launcher_foreground.png'), fg);
}

// Adaptive icon XML definitions
const anyDpiDir = path.join(resDir, 'mipmap-anydpi-v26');
fs.mkdirSync(anyDpiDir, { recursive: true });
const adaptiveXml = `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_launcher_background"/>
    <foreground android:drawable="@mipmap/ic_launcher_foreground"/>
</adaptive-icon>
`;
fs.writeFileSync(path.join(anyDpiDir, 'ic_launcher.xml'), adaptiveXml, 'utf8');
fs.writeFileSync(path.join(anyDpiDir, 'ic_launcher_round.xml'), adaptiveXml, 'utf8');

// Background color resource
const valuesDir = path.join(resDir, 'values');
fs.mkdirSync(valuesDir, { recursive: true });
const bgColorXml = `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_launcher_background">${BG_HEX}</color>
</resources>
`;
fs.writeFileSync(path.join(valuesDir, 'ic_launcher_background.xml'), bgColorXml, 'utf8');

// Dark obsidian splash screens
const splashSpecs = [
  { folder: 'drawable', width: 480, height: 800 },
  { folder: 'drawable-port-mdpi', width: 320, height: 480 },
  { folder: 'drawable-port-hdpi', width: 480, height: 800 },
  { folder: 'drawable-port-xhdpi', width: 720, height: 1280 },
  { folder: 'drawable-port-xxhdpi', width: 960, height: 1600 },
  { folder: 'drawable-port-xxxhdpi', width: 1280, height: 1920 },
  { folder: 'drawable-land-mdpi', width: 480, height: 320 },
  { folder: 'drawable-land-hdpi', width: 800, height: 480 },
  { folder: 'drawable-land-xhdpi', width: 1280, height: 720 },
  { folder: 'drawable-land-xxhdpi', width: 1600, height: 960 },
  { folder: 'drawable-land-xxxhdpi', width: 1920, height: 1280 },
];

for (const spec of splashSpecs) {
  const logoSize = Math.round(Math.min(spec.width, spec.height) * 0.24);
  const scaledLogo = resizeImage(src, logoSize, logoSize);
  const splash = createCanvas(spec.width, spec.height, BG_COLOR);
  compositeCenter(splash, scaledLogo);
  writePng(path.join(resDir, spec.folder, 'splash.png'), splash);
}

console.log('[assets] Generated adaptive launcher icons and obsidian splash screens.');
