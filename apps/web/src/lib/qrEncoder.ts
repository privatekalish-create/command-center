/**
 * Zero-dependency pure TypeScript QR Code Model 2 encoder.
 * Supports Byte mode (UTF-8), versions 1–20, ECC level M,
 * Reed-Solomon error correction over GF(256), and ISO/IEC 18004 mask scoring.
 */

interface VersionSpec {
  ecPerBlock: number;
  g1Blocks: number;
  g1Data: number;
  g2Blocks: number;
  g2Data: number;
  align: readonly number[];
}

// ISO/IEC 18004 Table 9 (ECC Level M) & Annex E Table E.1 (Alignment Patterns)
const VERSION_SPECS: readonly VersionSpec[] = [
  // v0 placeholder (1-indexed)
  { ecPerBlock: 0, g1Blocks: 0, g1Data: 0, g2Blocks: 0, g2Data: 0, align: [] },
  // v1 (21x21) - 16 data bytes
  { ecPerBlock: 10, g1Blocks: 1, g1Data: 16, g2Blocks: 0, g2Data: 0, align: [] },
  // v2 (25x25) - 28 data bytes
  { ecPerBlock: 16, g1Blocks: 1, g1Data: 28, g2Blocks: 0, g2Data: 0, align: [6, 18] },
  // v3 (29x29) - 44 data bytes
  { ecPerBlock: 26, g1Blocks: 1, g1Data: 44, g2Blocks: 0, g2Data: 0, align: [6, 22] },
  // v4 (33x33) - 64 data bytes
  { ecPerBlock: 18, g1Blocks: 2, g1Data: 32, g2Blocks: 0, g2Data: 0, align: [6, 26] },
  // v5 (37x37) - 86 data bytes
  { ecPerBlock: 24, g1Blocks: 2, g1Data: 43, g2Blocks: 0, g2Data: 0, align: [6, 30] },
  // v6 (41x41) - 108 data bytes
  { ecPerBlock: 16, g1Blocks: 4, g1Data: 27, g2Blocks: 0, g2Data: 0, align: [6, 34] },
  // v7 (45x45) - 124 data bytes
  { ecPerBlock: 18, g1Blocks: 4, g1Data: 31, g2Blocks: 0, g2Data: 0, align: [6, 22, 38] },
  // v8 (49x49) - 154 data bytes
  { ecPerBlock: 22, g1Blocks: 2, g1Data: 38, g2Blocks: 2, g2Data: 39, align: [6, 24, 42] },
  // v9 (53x53) - 182 data bytes
  { ecPerBlock: 22, g1Blocks: 3, g1Data: 36, g2Blocks: 2, g2Data: 37, align: [6, 26, 46] },
  // v10 (57x57) - 216 data bytes
  { ecPerBlock: 26, g1Blocks: 4, g1Data: 43, g2Blocks: 1, g2Data: 44, align: [6, 28, 50] },
  // v11 (61x61) - 254 data bytes
  { ecPerBlock: 30, g1Blocks: 1, g1Data: 50, g2Blocks: 4, g2Data: 51, align: [6, 30, 54] },
  // v12 (65x65) - 290 data bytes
  { ecPerBlock: 22, g1Blocks: 6, g1Data: 36, g2Blocks: 2, g2Data: 37, align: [6, 32, 58] },
  // v13 (69x69) - 334 data bytes
  { ecPerBlock: 22, g1Blocks: 8, g1Data: 37, g2Blocks: 1, g2Data: 38, align: [6, 34, 62] },
  // v14 (73x73) - 365 data bytes
  { ecPerBlock: 24, g1Blocks: 4, g1Data: 40, g2Blocks: 5, g2Data: 41, align: [6, 26, 46, 66] },
  // v15 (77x77) - 415 data bytes
  { ecPerBlock: 24, g1Blocks: 5, g1Data: 41, g2Blocks: 5, g2Data: 42, align: [6, 26, 48, 70] },
  // v16 (81x81) - 453 data bytes
  { ecPerBlock: 28, g1Blocks: 7, g1Data: 45, g2Blocks: 3, g2Data: 46, align: [6, 26, 50, 74] },
  // v17 (85x85) - 507 data bytes
  { ecPerBlock: 28, g1Blocks: 10, g1Data: 46, g2Blocks: 1, g2Data: 47, align: [6, 30, 54, 78] },
  // v18 (89x89) - 563 data bytes
  { ecPerBlock: 26, g1Blocks: 9, g1Data: 43, g2Blocks: 4, g2Data: 44, align: [6, 30, 56, 82] },
  // v19 (93x93) - 627 data bytes
  { ecPerBlock: 26, g1Blocks: 3, g1Data: 44, g2Blocks: 11, g2Data: 45, align: [6, 30, 58, 86] },
  // v20 (97x97) - 669 data bytes
  { ecPerBlock: 26, g1Blocks: 3, g1Data: 41, g2Blocks: 13, g2Data: 42, align: [6, 34, 62, 90] },
];

// GF(256) log/antilog tables with primitive polynomial 0x11d (x^8 + x^4 + x^3 + x^2 + 1)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsComputeEcc(data: Uint8Array, ecLen: number): Uint8Array {
  const gen = rsGeneratorPoly(ecLen);
  const rem = new Uint8Array(ecLen);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecLen - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecLen; j++) {
        rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return rem;
}

function totalDataCodewords(spec: VersionSpec): number {
  return spec.g1Blocks * spec.g1Data + spec.g2Blocks * spec.g2Data;
}

function pickVersion(byteLen: number): number {
  for (let v = 1; v < VERSION_SPECS.length; v++) {
    const capBytes = totalDataCodewords(VERSION_SPECS[v]);
    // 4-bit mode indicator + 8-bit (v1-9) or 16-bit (v10-20) length
    const headerBits = 4 + (v <= 9 ? 8 : 16);
    const totalBits = headerBits + byteLen * 8;
    if (totalBits <= capBytes * 8) {
      return v;
    }
  }
  throw new Error(
    `QR payload too large (${byteLen} bytes). Maximum for versions 1–20 at ECC level M is 666 bytes.`,
  );
}

class BitBuffer {
  private readonly bits: number[] = [];

  append(value: number, length: number): void {
    for (let i = length - 1; i >= 0; i--) {
      this.bits.push((value >>> i) & 1);
    }
  }

  get length(): number {
    return this.bits.length;
  }

  toBytes(): Uint8Array {
    const out = new Uint8Array(Math.ceil(this.bits.length / 8));
    for (let i = 0; i < this.bits.length; i++) {
      if (this.bits[i]) {
        out[i >>> 3] |= 0x80 >>> (i & 7);
      }
    }
    return out;
  }
}

function buildCodewords(bytes: Uint8Array, version: number): Uint8Array {
  const spec = VERSION_SPECS[version];
  const dataCapacity = totalDataCodewords(spec);
  const dataCapBits = dataCapacity * 8;

  const buf = new BitBuffer();
  // Byte mode indicator: 0100
  buf.append(0b0100, 4);
  // Character count indicator: 8 bits (v1-9) or 16 bits (v10-20)
  buf.append(bytes.length, version <= 9 ? 8 : 16);
  for (let i = 0; i < bytes.length; i++) {
    buf.append(bytes[i], 8);
  }
  // Terminator (up to 4 zero bits)
  const terminatorLen = Math.min(4, dataCapBits - buf.length);
  if (terminatorLen > 0) buf.append(0, terminatorLen);
  // Pad to byte boundary
  const padAlign = (8 - (buf.length % 8)) % 8;
  if (padAlign > 0) buf.append(0, padAlign);

  const rawData = buf.toBytes();
  const dataBytes = new Uint8Array(dataCapacity);
  dataBytes.set(rawData.subarray(0, Math.min(rawData.length, dataCapacity)));
  let padToggle = true;
  for (let i = rawData.length; i < dataCapacity; i++) {
    dataBytes[i] = padToggle ? 0xec : 0x11;
    padToggle = !padToggle;
  }

  // Split into RS blocks
  const dataBlocks: Uint8Array[] = [];
  const eccBlocks: Uint8Array[] = [];
  let offset = 0;
  for (let b = 0; b < spec.g1Blocks; b++) {
    const block = dataBytes.subarray(offset, offset + spec.g1Data);
    offset += spec.g1Data;
    dataBlocks.push(block);
    eccBlocks.push(rsComputeEcc(block, spec.ecPerBlock));
  }
  for (let b = 0; b < spec.g2Blocks; b++) {
    const block = dataBytes.subarray(offset, offset + spec.g2Data);
    offset += spec.g2Data;
    dataBlocks.push(block);
    eccBlocks.push(rsComputeEcc(block, spec.ecPerBlock));
  }

  // Interleave data codewords, then EC codewords
  const totalBlocks = spec.g1Blocks + spec.g2Blocks;
  const maxDataLen = Math.max(spec.g1Data, spec.g2Data);
  const totalLen = dataCapacity + totalBlocks * spec.ecPerBlock;
  const result = new Uint8Array(totalLen);
  let idx = 0;

  for (let col = 0; col < maxDataLen; col++) {
    for (let b = 0; b < totalBlocks; b++) {
      if (col < dataBlocks[b].length) {
        result[idx++] = dataBlocks[b][col];
      }
    }
  }
  for (let col = 0; col < spec.ecPerBlock; col++) {
    for (let b = 0; b < totalBlocks; b++) {
      result[idx++] = eccBlocks[b][col];
    }
  }
  return result;
}

function getBchFormatInfo(maskId: number): number {
  // ECC Level M = 00 (2 bits), maskId = 3 bits
  const data = (0b00 << 3) | (maskId & 0x7);
  let rem = data << 10;
  const gen = 0x537;
  for (let i = 14; i >= 10; i--) {
    if ((rem >>> i) & 1) {
      rem ^= gen << (i - 10);
    }
  }
  return (((data << 10) | rem) ^ 0x5412) & 0x7fff;
}

function getBchVersionInfo(version: number): number {
  let rem = version << 12;
  const gen = 0x1f25;
  for (let i = 17; i >= 12; i--) {
    if ((rem >>> i) & 1) {
      rem ^= gen << (i - 12);
    }
  }
  return (version << 12) | rem;
}

function createMatrix(size: number): boolean[][] {
  return Array.from({ length: size }, () => Array<boolean>(size).fill(false));
}

function setFunctionModule(
  modules: boolean[][],
  isFunction: boolean[][],
  x: number,
  y: number,
  dark: boolean,
): void {
  if (x < 0 || y < 0 || x >= modules.length || y >= modules.length) return;
  modules[y][x] = dark;
  isFunction[y][x] = true;
}

function drawFinderPattern(
  modules: boolean[][],
  isFunction: boolean[][],
  cx: number,
  cy: number,
): void {
  for (let dy = -4; dy <= 4; dy++) {
    for (let dx = -4; dx <= 4; dx++) {
      const dist = Math.max(Math.abs(dx), Math.abs(dy));
      const dark = dist !== 2 && dist !== 4;
      setFunctionModule(modules, isFunction, cx + dx, cy + dy, dark);
    }
  }
}

function drawAlignmentPattern(
  modules: boolean[][],
  isFunction: boolean[][],
  cx: number,
  cy: number,
): void {
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      const dist = Math.max(Math.abs(dx), Math.abs(dy));
      setFunctionModule(modules, isFunction, cx + dx, cy + dy, dist !== 1);
    }
  }
}

function drawFormatBits(modules: boolean[][], isFunction: boolean[][], maskId: number): void {
  const size = modules.length;
  const bits = getBchFormatInfo(maskId);

  // First copy (top-left finder perimeter)
  for (let i = 0; i <= 5; i++) {
    setFunctionModule(modules, isFunction, 8, i, ((bits >>> i) & 1) === 1);
  }
  setFunctionModule(modules, isFunction, 8, 7, ((bits >>> 6) & 1) === 1);
  setFunctionModule(modules, isFunction, 8, 8, ((bits >>> 7) & 1) === 1);
  setFunctionModule(modules, isFunction, 7, 8, ((bits >>> 8) & 1) === 1);
  for (let i = 9; i < 15; i++) {
    setFunctionModule(modules, isFunction, 14 - i, 8, ((bits >>> i) & 1) === 1);
  }

  // Second copy (bottom-left and top-right)
  for (let i = 0; i < 8; i++) {
    setFunctionModule(modules, isFunction, size - 1 - i, 8, ((bits >>> i) & 1) === 1);
  }
  for (let i = 8; i < 15; i++) {
    setFunctionModule(modules, isFunction, 8, size - 15 + i, ((bits >>> i) & 1) === 1);
  }
  // Fixed dark module
  setFunctionModule(modules, isFunction, 8, size - 8, true);
}

function drawVersionBits(modules: boolean[][], isFunction: boolean[][], version: number): void {
  if (version < 7) return;
  const size = modules.length;
  const bits = getBchVersionInfo(version);
  for (let i = 0; i < 18; i++) {
    const dark = ((bits >>> i) & 1) === 1;
    const a = size - 11 + (i % 3);
    const b = Math.floor(i / 3);
    setFunctionModule(modules, isFunction, a, b, dark);
    setFunctionModule(modules, isFunction, b, a, dark);
  }
}

function drawFunctionPatterns(
  modules: boolean[][],
  isFunction: boolean[][],
  version: number,
): void {
  const size = modules.length;

  // Timing patterns
  for (let i = 0; i < size; i++) {
    setFunctionModule(modules, isFunction, 6, i, i % 2 === 0);
    setFunctionModule(modules, isFunction, i, 6, i % 2 === 0);
  }

  // Finder patterns + separators
  drawFinderPattern(modules, isFunction, 3, 3);
  drawFinderPattern(modules, isFunction, size - 4, 3);
  drawFinderPattern(modules, isFunction, 3, size - 4);

  // Alignment patterns (skip corners overlapping finder patterns)
  const positions = VERSION_SPECS[version].align;
  for (let i = 0; i < positions.length; i++) {
    for (let j = 0; j < positions.length; j++) {
      const isCorner =
        (i === 0 && j === 0) ||
        (i === 0 && j === positions.length - 1) ||
        (i === positions.length - 1 && j === 0);
      if (isCorner) continue;
      drawAlignmentPattern(modules, isFunction, positions[i], positions[j]);
    }
  }

  // Reserve format & version info modules before placing data
  drawFormatBits(modules, isFunction, 0);
  drawVersionBits(modules, isFunction, version);
}

function placeDataBits(modules: boolean[][], isFunction: boolean[][], codewords: Uint8Array): void {
  const size = modules.length;
  let bitIdx = 0;
  const totalBits = codewords.length * 8;

  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      const upward = ((right + 1) & 2) === 0;
      const y = upward ? size - 1 - vert : vert;
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        if (!isFunction[y][x]) {
          let dark = false;
          if (bitIdx < totalBits) {
            dark = ((codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1) === 1;
            bitIdx++;
          }
          modules[y][x] = dark;
        }
      }
    }
  }
}

function maskBit(maskId: number, x: number, y: number): boolean {
  switch (maskId) {
    case 0:
      return (x + y) % 2 === 0;
    case 1:
      return y % 2 === 0;
    case 2:
      return x % 3 === 0;
    case 3:
      return (x + y) % 3 === 0;
    case 4:
      return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
    case 5:
      return ((x * y) % 2) + ((x * y) % 3) === 0;
    case 6:
      return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
    case 7:
      return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
    default:
      return false;
  }
}

function applyMask(modules: boolean[][], isFunction: boolean[][], maskId: number): void {
  const size = modules.length;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (!isFunction[y][x] && maskBit(maskId, x, y)) {
        modules[y][x] = !modules[y][x];
      }
    }
  }
}

function scorePenalty(modules: boolean[][]): number {
  const size = modules.length;
  let penalty = 0;

  // Rule N1: consecutive runs of 5+ same-color modules (rows and columns)
  for (let y = 0; y < size; y++) {
    let runColor = modules[y][0];
    let runLen = 1;
    for (let x = 1; x < size; x++) {
      if (modules[y][x] === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = modules[y][x];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }
  for (let x = 0; x < size; x++) {
    let runColor = modules[0][x];
    let runLen = 1;
    for (let y = 1; y < size; y++) {
      if (modules[y][x] === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = modules[y][x];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }

  // Rule N2: 2x2 blocks of same color
  for (let y = 0; y < size - 1; y++) {
    for (let x = 0; x < size - 1; x++) {
      const c = modules[y][x];
      if (
        c === modules[y][x + 1] &&
        c === modules[y + 1][x] &&
        c === modules[y + 1][x + 1]
      ) {
        penalty += 3;
      }
    }
  }

  // Rule N3: finder-like 1:1:3:1:1 patterns preceded or followed by 4 light modules
  const isFinderLike = (slice: boolean[]): boolean => {
    const p1 = [true, false, true, true, true, false, true, false, false, false, false];
    const p2 = [false, false, false, false, true, false, true, true, true, false, true];
    let m1 = true;
    let m2 = true;
    for (let i = 0; i < 11; i++) {
      if (slice[i] !== p1[i]) m1 = false;
      if (slice[i] !== p2[i]) m2 = false;
      if (!m1 && !m2) return false;
    }
    return true;
  };
  const windowBuf = new Array<boolean>(11);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x <= size - 11; x++) {
      for (let k = 0; k < 11; k++) windowBuf[k] = modules[y][x + k];
      if (isFinderLike(windowBuf)) penalty += 40;
    }
  }
  for (let x = 0; x < size; x++) {
    for (let y = 0; y <= size - 11; y++) {
      for (let k = 0; k < 11; k++) windowBuf[k] = modules[y + k][x];
      if (isFinderLike(windowBuf)) penalty += 40;
    }
  }

  // Rule N4: balance of dark modules vs 50%
  let darkCount = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (modules[y][x]) darkCount++;
    }
  }
  const total = size * size;
  const k = Math.ceil(Math.abs(darkCount * 20 - total * 10) / total) - 1;
  penalty += Math.max(0, k) * 10;

  return penalty;
}

/**
 * Encodes a UTF-8 string into a QR Code Model 2 boolean matrix (`true` = dark module).
 * Byte mode, ECC Level M, versions 1–14.
 */
export function encodeQrMatrix(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  const version = pickVersion(bytes.length);
  const size = 17 + 4 * version;

  const modules = createMatrix(size);
  const isFunction = createMatrix(size);
  drawFunctionPatterns(modules, isFunction, version);

  const codewords = buildCodewords(bytes, version);
  placeDataBits(modules, isFunction, codewords);

  let bestMask = 0;
  let bestPenalty = Number.POSITIVE_INFINITY;
  for (let mask = 0; mask < 8; mask++) {
    applyMask(modules, isFunction, mask);
    drawFormatBits(modules, isFunction, mask);
    const penalty = scorePenalty(modules);
    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      bestMask = mask;
    }
    // Revert mask for next iteration
    applyMask(modules, isFunction, mask);
  }

  applyMask(modules, isFunction, bestMask);
  drawFormatBits(modules, isFunction, bestMask);
  return modules;
}

/**
 * Renders a QR code for `text` as a self-contained inline SVG string.
 * Uses a 4-module quiet zone and a single crisp `<path>` for dark modules.
 */
export function renderQrSvg(text: string, size = 224): string {
  const matrix = encodeQrMatrix(text);
  const quiet = 4;
  const total = matrix.length + quiet * 2;
  const parts: string[] = [];

  for (let y = 0; y < matrix.length; y++) {
    const row = matrix[y];
    let x = 0;
    while (x < row.length) {
      if (row[x]) {
        const start = x;
        while (x < row.length && row[x]) x++;
        const len = x - start;
        parts.push(`M${start + quiet},${y + quiet}h${len}v1h-${len}z`);
      } else {
        x++;
      }
    }
  }

  const d = parts.join('');
  const safeSize = Math.max(64, Math.round(size));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${safeSize}" height="${safeSize}" shape-rendering="crispEdges" role="img" aria-label="QR Code"><rect width="${total}" height="${total}" fill="#ffffff"/><path d="${d}" fill="#090a0d"/></svg>`;
}
