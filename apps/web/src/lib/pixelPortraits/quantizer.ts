import { parseHexRgb } from './palettes.js';
import type { PixelPalette, QuantizeOptions } from './types.js';
import { PORTRAIT_NATIVE_SIZE } from './types.js';

/** Pure-TS UTF-8 byte length helper usable in both Node and Browser. */
export function utf8ByteLength(value: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(value).length;
  }
  let bytes = 0;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i++;
    } else bytes += 3;
  }
  return bytes;
}

/**
 * Center-crops a source RGBA buffer to a square and downscales to `targetSize x targetSize` (default 48x48).
 * Uses area-box averaging for large photographic inputs and crisp sampling for pixel-scale inputs.
 */
export function downscaleRgbaNearestOrBox(
  rgba: Uint8ClampedArray,
  srcWidth: number,
  srcHeight: number,
  targetSize: number = PORTRAIT_NATIVE_SIZE,
): Uint8ClampedArray {
  if (srcWidth <= 0 || srcHeight <= 0 || targetSize <= 0) {
    return new Uint8ClampedArray(Math.max(1, targetSize) * Math.max(1, targetSize) * 4);
  }

  const out = new Uint8ClampedArray(targetSize * targetSize * 4);
  const cropSize = Math.min(srcWidth, srcHeight);
  const cropX = Math.floor((srcWidth - cropSize) / 2);
  const cropY = Math.floor((srcHeight - cropSize) / 2);
  const scale = cropSize / targetSize;

  // Use nearest-neighbor when source is already small or an exact integer upscale of target
  const useNearest = scale <= 1.25 || (cropSize % targetSize === 0 && cropSize <= targetSize * 4);

  if (useNearest) {
    for (let y = 0; y < targetSize; y++) {
      const sy = cropY + Math.min(cropSize - 1, Math.floor((y + 0.5) * scale));
      for (let x = 0; x < targetSize; x++) {
        const sx = cropX + Math.min(cropSize - 1, Math.floor((x + 0.5) * scale));
        const srcIdx = (sy * srcWidth + sx) * 4;
        const dstIdx = (y * targetSize + x) * 4;
        out[dstIdx] = rgba[srcIdx];
        out[dstIdx + 1] = rgba[srcIdx + 1];
        out[dstIdx + 2] = rgba[srcIdx + 2];
        out[dstIdx + 3] = rgba[srcIdx + 3];
      }
    }
    return out;
  }

  // Area-box downscale preserving crisp alpha weight
  for (let y = 0; y < targetSize; y++) {
    const y0 = cropY + Math.floor(y * scale);
    const y1 = Math.min(cropY + cropSize, Math.max(y0 + 1, Math.ceil((y + 1) * scale) + cropY));
    for (let x = 0; x < targetSize; x++) {
      const x0 = cropX + Math.floor(x * scale);
      const x1 = Math.min(cropX + cropSize, Math.max(x0 + 1, Math.ceil((x + 1) * scale) + cropX));

      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let sumA = 0;
      let opaqueWeight = 0;
      let count = 0;

      for (let sy = y0; sy < y1; sy++) {
        for (let sx = x0; sx < x1; sx++) {
          const idx = (sy * srcWidth + sx) * 4;
          const a = rgba[idx + 3];
          sumA += a;
          if (a > 0) {
            sumR += rgba[idx] * a;
            sumG += rgba[idx + 1] * a;
            sumB += rgba[idx + 2] * a;
            opaqueWeight += a;
          }
          count++;
        }
      }

      const dstIdx = (y * targetSize + x) * 4;
      if (opaqueWeight > 0) {
        out[dstIdx] = Math.round(sumR / opaqueWeight);
        out[dstIdx + 1] = Math.round(sumG / opaqueWeight);
        out[dstIdx + 2] = Math.round(sumB / opaqueWeight);
        out[dstIdx + 3] = Math.round(sumA / Math.max(1, count));
      }
    }
  }

  return out;
}

/**
 * Quantizes an RGBA buffer strictly onto the 16..32 color `palette.colors` using
 * perceptual weighted RGB distance (`0.299 R^2 + 0.587 G^2 + 0.114 B^2`).
 * Transparent pixels receive index `255` in `indices` and `[0,0,0,0]` in `rgba`.
 */
export function quantizeRgbaToPalette(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  palette: PixelPalette,
  options?: Pick<QuantizeOptions, 'alphaThreshold' | 'addOutline'>,
): { rgba: Uint8ClampedArray; indices: Uint8Array; usedColors: number } {
  const alphaThreshold = options?.alphaThreshold ?? 128;
  const addOutline = options?.addOutline ?? false;
  const paletteRgb = palette.colors.map((hex) => parseHexRgb(hex));
  const pixelCount = width * height;
  const outRgba = new Uint8ClampedArray(pixelCount * 4);
  const indices = new Uint8Array(pixelCount);

  for (let i = 0; i < pixelCount; i++) {
    const srcOffset = i * 4;
    const a = rgba[srcOffset + 3] ?? 0;
    if (a < alphaThreshold) {
      indices[i] = 255;
      continue;
    }

    const r = rgba[srcOffset];
    const g = rgba[srcOffset + 1];
    const b = rgba[srcOffset + 2];

    let bestIdx = 0;
    let bestDist = Number.POSITIVE_INFINITY;
    for (let c = 0; c < paletteRgb.length; c++) {
      const [pr, pg, pb] = paletteRgb[c];
      const dr = r - pr;
      const dg = g - pg;
      const db = b - pb;
      const dist = 0.299 * dr * dr + 0.587 * dg * dg + 0.114 * db * db;
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = c;
      }
    }

    indices[i] = bestIdx;
    const [qr, qg, qb] = paletteRgb[bestIdx];
    outRgba[srcOffset] = qr;
    outRgba[srcOffset + 1] = qg;
    outRgba[srcOffset + 2] = qb;
    outRgba[srcOffset + 3] = 255;
  }

  // Optional 1px dark RPG outline around opaque silhouette
  if (addOutline && paletteRgb.length > 0) {
    const outlineIdx = palette.slots.outline < paletteRgb.length ? palette.slots.outline : 0;
    const [or, og, ob] = paletteRgb[outlineIdx];
    const snapshot = new Uint8Array(indices);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        if (snapshot[i] !== 255) continue;
        const hasOpaqueNeighbor =
          (x > 0 && snapshot[i - 1] !== 255) ||
          (x < width - 1 && snapshot[i + 1] !== 255) ||
          (y > 0 && snapshot[i - width] !== 255) ||
          (y < height - 1 && snapshot[i + width] !== 255);
        if (hasOpaqueNeighbor) {
          indices[i] = outlineIdx;
          const off = i * 4;
          outRgba[off] = or;
          outRgba[off + 1] = og;
          outRgba[off + 2] = ob;
          outRgba[off + 3] = 255;
        }
      }
    }
  }

  const used = new Set<number>();
  for (let i = 0; i < indices.length; i++) {
    if (indices[i] !== 255) used.add(indices[i]);
  }

  return { rgba: outRgba, indices, usedColors: used.size };
}

// ============================================================================
// Pure-TS Indexed PNG Encoder (IHDR + PLTE + tRNS + IDAT + IEND)
// ============================================================================

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array): number {
  let s1 = 1;
  let s2 = 0;
  const MOD = 65521;
  for (let i = 0; i < bytes.length; i++) {
    s1 = (s1 + bytes[i]) % MOD;
    s2 = (s2 + s1) % MOD;
  }
  return ((s2 << 16) | s1) >>> 0;
}

function writeU32BE(buf: Uint8Array, offset: number, value: number): void {
  buf[offset] = (value >>> 24) & 0xff;
  buf[offset + 1] = (value >>> 16) & 0xff;
  buf[offset + 2] = (value >>> 8) & 0xff;
  buf[offset + 3] = value & 0xff;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  writeU32BE(chunk, 0, data.length);
  for (let i = 0; i < 4; i++) {
    chunk[4 + i] = type.charCodeAt(i);
  }
  chunk.set(data, 8);
  const crcInput = chunk.subarray(4, 8 + data.length);
  writeU32BE(chunk, 8 + data.length, crc32(crcInput));
  return chunk;
}

function deflateStoredZlib(raw: Uint8Array): Uint8Array {
  // Split into <= 65535-byte stored DEFLATE blocks (usually 1 block for 48x48 = 2352 bytes)
  const MAX_BLOCK = 65535;
  const blockCount = Math.max(1, Math.ceil(raw.length / MAX_BLOCK));
  const outLen = 2 + raw.length + blockCount * 5 + 4;
  const out = new Uint8Array(outLen);

  // Zlib header: CM=8 (Deflate), CINFO=7 (32K), FCHECK valid for 0x78 0x01
  out[0] = 0x78;
  out[1] = 0x01;

  let pos = 2;
  let offset = 0;
  for (let b = 0; b < blockCount; b++) {
    const isFinal = b === blockCount - 1;
    const len = Math.min(MAX_BLOCK, raw.length - offset);
    const nlen = ~len & 0xffff;
    out[pos++] = isFinal ? 0x01 : 0x00;
    out[pos++] = len & 0xff;
    out[pos++] = (len >>> 8) & 0xff;
    out[pos++] = nlen & 0xff;
    out[pos++] = (nlen >>> 8) & 0xff;
    out.set(raw.subarray(offset, offset + len), pos);
    pos += len;
    offset += len;
  }

  writeU32BE(out, pos, adler32(raw));
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/**
 * Encodes quantized palette `indices` into an indexed PNG (`IHDR` + `PLTE` + `tRNS` + `IDAT` + `IEND`).
 * Palette index `0` in the PNG PLTE is reserved for transparent (`tRNS = [0]`),
 * and `palette.colors[0..N-1]` occupy PLTE indices `1..N`.
 */
export function encodeIndexedPngBytes(
  indices: Uint8Array,
  width: number,
  height: number,
  palette: PixelPalette,
): Uint8Array {
  const paletteRgb = palette.colors.map((hex) => parseHexRgb(hex));

  // PNG Signature
  const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

  // IHDR: width, height, bitDepth=8, colorType=3 (indexed), compression=0, filter=0, interlace=0
  const ihdrData = new Uint8Array(13);
  writeU32BE(ihdrData, 0, width);
  writeU32BE(ihdrData, 4, height);
  ihdrData[8] = 8;
  ihdrData[9] = 3;
  ihdrData[10] = 0;
  ihdrData[11] = 0;
  ihdrData[12] = 0;
  const ihdr = makePngChunk('IHDR', ihdrData);

  // PLTE: index 0 = transparent [0,0,0], indices 1..N = palette.colors
  const plteData = new Uint8Array((1 + paletteRgb.length) * 3);
  for (let i = 0; i < paletteRgb.length; i++) {
    const [r, g, b] = paletteRgb[i];
    const off = (i + 1) * 3;
    plteData[off] = r;
    plteData[off + 1] = g;
    plteData[off + 2] = b;
  }
  const plte = makePngChunk('PLTE', plteData);

  // tRNS: index 0 has alpha 0; all remaining PLTE entries default to 255
  const trns = makePngChunk('tRNS', new Uint8Array([0]));

  // Raw scanlines with filter byte 0 per row
  const stride = 1 + width;
  const rawScanlines = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const rowOff = y * stride;
    rawScanlines[rowOff] = 0;
    for (let x = 0; x < width; x++) {
      const idx = indices[y * width + x];
      rawScanlines[rowOff + 1 + x] = idx < paletteRgb.length ? idx + 1 : 0;
    }
  }

  const idat = makePngChunk('IDAT', deflateStoredZlib(rawScanlines));
  const iend = makePngChunk('IEND', new Uint8Array(0));

  const totalLen =
    signature.length + ihdr.length + plte.length + trns.length + idat.length + iend.length;
  const png = new Uint8Array(totalLen);
  let pos = 0;
  for (const part of [signature, ihdr, plte, trns, idat, iend]) {
    png.set(part, pos);
    pos += part.length;
  }
  return png;
}

export function encodeIndexedPngDataUrl(
  indices: Uint8Array,
  width: number,
  height: number,
  palette: PixelPalette,
): string {
  const bytes = encodeIndexedPngBytes(indices, width, height, palette);
  return `data:image/png;base64,${bytesToBase64(bytes)}`;
}

/** Convenience pure-TS helper: quantizes a 48x48 RGBA frame into a compact PNG data URL. */
export function quantizeAndEncodeRgbaToDataUrl(
  rgba: Uint8ClampedArray,
  srcWidth: number,
  srcHeight: number,
  options: QuantizeOptions,
): { pngDataUrl: string; byteLength: number; usedColors: number } {
  const targetSize = options.targetSize ?? PORTRAIT_NATIVE_SIZE;
  const scaled = downscaleRgbaNearestOrBox(rgba, srcWidth, srcHeight, targetSize);
  const quantized = quantizeRgbaToPalette(scaled, targetSize, targetSize, options.palette, {
    alphaThreshold: options.alphaThreshold,
    addOutline: options.addOutline,
  });
  const pngDataUrl = encodeIndexedPngDataUrl(
    quantized.indices,
    targetSize,
    targetSize,
    options.palette,
  );
  return {
    pngDataUrl,
    byteLength: utf8ByteLength(pngDataUrl),
    usedColors: quantized.usedColors,
  };
}

/**
 * Browser-only helper (safely guarded for Node imports): decodes an uploaded File/Blob/URL
 * onto an offscreen canvas, downscales to 48x48, quantizes to the 16..32 color palette,
 * and returns the indexed PNG data URL.
 */
export async function quantizeImageFileToPortrait(
  fileOrUrl: Blob | string,
  palette: PixelPalette,
  options?: { targetSize?: number; alphaThreshold?: number; addOutline?: boolean },
): Promise<{ pngDataUrl: string; byteLength: number; usedColors: number }> {
  if (typeof document === 'undefined') {
    throw new Error('quantizeImageFileToPortrait requires a browser DOM canvas environment');
  }

  const targetSize = options?.targetSize ?? PORTRAIT_NATIVE_SIZE;
  let width = 0;
  let height = 0;
  let drawSource: CanvasImageSource | null = null;
  let objectUrlToRevoke: string | null = null;
  let bitmapToClose: ImageBitmap | null = null;

  try {
    if (typeof createImageBitmap !== 'undefined' && fileOrUrl instanceof Blob) {
      bitmapToClose = await createImageBitmap(fileOrUrl);
      width = bitmapToClose.width;
      height = bitmapToClose.height;
      drawSource = bitmapToClose;
    } else {
      const srcUrl =
        typeof fileOrUrl === 'string'
          ? fileOrUrl
          : (objectUrlToRevoke = URL.createObjectURL(fileOrUrl));
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        if (typeof Image === 'undefined') {
          reject(new Error('Image constructor is unavailable'));
          return;
        }
        const el = new Image();
        el.crossOrigin = 'anonymous';
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Failed to decode source image'));
        el.src = srcUrl;
      });
      width = img.naturalWidth || img.width;
      height = img.naturalHeight || img.height;
      drawSource = img;
    }

    if (!drawSource || width <= 0 || height <= 0) {
      throw new Error('Source image has invalid dimensions');
    }

    // Cap intermediate decode surface to <= 256px for fast box-downscaling
    const maxDim = Math.min(256, Math.max(width, height));
    const scale = maxDim / Math.max(width, height);
    const sampleW = Math.max(1, Math.round(width * scale));
    const sampleH = Math.max(1, Math.round(height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = sampleW;
    canvas.height = sampleH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas 2D context unavailable');
    }
    ctx.drawImage(drawSource, 0, 0, sampleW, sampleH);
    const imageData = ctx.getImageData(0, 0, sampleW, sampleH);

    return quantizeAndEncodeRgbaToDataUrl(imageData.data, sampleW, sampleH, {
      targetSize,
      palette,
      alphaThreshold: options?.alphaThreshold,
      addOutline: options?.addOutline,
    });
  } finally {
    if (bitmapToClose && typeof bitmapToClose.close === 'function') {
      bitmapToClose.close();
    }
    if (objectUrlToRevoke) {
      URL.revokeObjectURL(objectUrlToRevoke);
    }
  }
}
