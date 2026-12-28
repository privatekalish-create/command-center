/**
 * Client-side image optimization & EXIF orientation normalization utility.
 *
 * - Normalizes EXIF rotation via `createImageBitmap(blob, { imageOrientation: 'from-image' })`
 *   with an HTMLImageElement + manual JPEG EXIF orientation parser fallback for older WebViews.
 * - Downscales to fit within `maxEdge` (default 2048px) on the longest edge without upscaling.
 * - Compresses to JPEG quality 0.85 by default.
 * - Supports `keepOriginal: true` to bypass resizing/re-encoding completely.
 */

export const DEFAULT_MAX_EDGE = 2048;
export const DEFAULT_JPEG_QUALITY = 0.85;

export interface OptimizeImageOptions {
  /** Maximum length of the longest edge in pixels. Defaults to 2048. */
  maxEdge?: number;
  /** JPEG/WebP compression quality in [0, 1]. Defaults to 0.85. */
  quality?: number;
  /** When true, skip resizing and re-encoding and return the original image bytes. */
  keepOriginal?: boolean;
  /** Override filename (used to generate output filename with updated extension when re-encoded). */
  filename?: string;
  /** Fallback MIME type when input is raw base64 or a Blob without a type. */
  mimeType?: string;
  /** Explicit output MIME type. Defaults to 'image/jpeg'. */
  outputMimeType?: 'image/jpeg' | 'image/webp' | 'image/png';
}

export interface OptimizedImageResult {
  blob: Blob;
  dataBase64: string;
  mimeType: string;
  filename: string;
  width: number;
  height: number;
  originalWidth: number;
  originalHeight: number;
  sizeBytes: number;
  originalSizeBytes: number;
  optimized: boolean;
}

export function computeTargetDimensions(
  width: number,
  height: number,
  maxEdge: number = DEFAULT_MAX_EDGE,
): { width: number; height: number; resized: boolean } {
  const safeMax = Math.max(1, Math.floor(maxEdge));
  if (width <= 0 || height <= 0) {
    return { width: Math.max(0, Math.round(width)), height: Math.max(0, Math.round(height)), resized: false };
  }
  const longest = Math.max(width, height);
  if (longest <= safeMax) {
    return { width: Math.round(width), height: Math.round(height), resized: false };
  }
  const scale = safeMax / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
    resized: true,
  };
}

/**
 * Strip the `data:<mime>;base64,` prefix from a data URL, or return raw base64 unchanged.
 */
export function dataUrlToBase64(dataUrl: string): string {
  const comma = dataUrl.indexOf(',');
  return comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
}

/**
 * Convert a Blob or File to a raw base64 string (without data URL prefix).
 */
export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? '');
      resolve(dataUrlToBase64(result));
    };
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read image data'));
    reader.readAsDataURL(blob);
  });
}

/**
 * Decode a raw base64 string (or data URL) into a Blob.
 */
export function base64ToBlob(dataBase64: string, mimeType: string = 'image/jpeg'): Blob {
  let effectiveMime = mimeType;
  let raw = dataBase64;
  if (dataBase64.startsWith('data:')) {
    const semi = dataBase64.indexOf(';');
    const comma = dataBase64.indexOf(',');
    if (semi > 5) {
      effectiveMime = dataBase64.slice(5, semi) || effectiveMime;
    }
    raw = comma >= 0 ? dataBase64.slice(comma + 1) : '';
  }
  const binary = atob(raw);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: effectiveMime });
}

function normalizeMimeType(mime: string | undefined, filename?: string): string {
  if (mime) {
    const lower = mime.toLowerCase().trim();
    if (lower === 'image/jpg') return 'image/jpeg';
    return lower;
  }
  if (filename) {
    const lower = filename.toLowerCase();
    if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
    if (lower.endsWith('.png')) return 'image/png';
    if (lower.endsWith('.webp')) return 'image/webp';
    if (lower.endsWith('.gif')) return 'image/gif';
    if (lower.endsWith('.heic') || lower.endsWith('.heif')) return 'image/heic';
  }
  return 'image/jpeg';
}

function extensionForMime(mimeType: string): string {
  switch (mimeType) {
    case 'image/jpeg':
      return '.jpg';
    case 'image/png':
      return '.png';
    case 'image/webp':
      return '.webp';
    case 'image/gif':
      return '.gif';
    default:
      return '.jpg';
  }
}

function replaceExtension(filename: string, targetMimeType: string): string {
  const ext = extensionForMime(targetMimeType);
  const base = filename.trim() || 'photo';
  const dot = base.lastIndexOf('.');
  if (dot > 0) {
    return `${base.slice(0, dot)}${ext}`;
  }
  return `${base}${ext}`;
}

/**
 * Parse JPEG EXIF Orientation tag (values 1..8) for canvas fallback on older runtimes
 * that do not support `createImageBitmap(blob, { imageOrientation: 'from-image' })`.
 */
async function readJpegExifOrientation(blob: Blob): Promise<number> {
  if (blob.type && blob.type !== 'image/jpeg' && blob.type !== 'image/jpg') {
    return 1;
  }
  try {
    const slice = blob.slice(0, 65536);
    const buffer = await slice.arrayBuffer();
    const view = new DataView(buffer);
    if (view.byteLength < 4 || view.getUint16(0, false) !== 0xffd8) return 1;

    let offset = 2;
    while (offset + 4 <= view.byteLength) {
      const marker = view.getUint16(offset, false);
      offset += 2;
      if (marker === 0xffe1) {
        const segmentLength = view.getUint16(offset, false);
        offset += 2;
        if (offset + 6 > view.byteLength || offset + segmentLength - 2 > view.byteLength) {
          return 1;
        }
        // Check "Exif\0\0"
        if (view.getUint32(offset, false) !== 0x45786966 || view.getUint16(offset + 4, false) !== 0x0000) {
          return 1;
        }
        const tiffStart = offset + 6;
        const littleEndian = view.getUint16(tiffStart, false) === 0x4949;
        const ifdOffset = view.getUint32(tiffStart + 4, littleEndian);
        const dirStart = tiffStart + ifdOffset;
        if (dirStart + 2 > view.byteLength) return 1;
        const entries = view.getUint16(dirStart, littleEndian);
        for (let i = 0; i < entries; i += 1) {
          const entryOffset = dirStart + 2 + i * 12;
          if (entryOffset + 12 > view.byteLength) break;
          if (view.getUint16(entryOffset, littleEndian) === 0x0112) {
            const orientation = view.getUint16(entryOffset + 8, littleEndian);
            return orientation >= 1 && orientation <= 8 ? orientation : 1;
          }
        }
        return 1;
      }
      if ((marker & 0xff00) !== 0xff00) break;
      const len = view.getUint16(offset, false);
      if (len < 2) break;
      offset += len;
    }
  } catch {
    return 1;
  }
  return 1;
}

function loadHtmlImage(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Failed to decode image'));
    };
    img.src = url;
  });
}

function canvasToBlob(canvas: HTMLCanvasElement, mimeType: string, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (result) => {
        if (result) resolve(result);
        else reject(new Error('Failed to encode optimized image'));
      },
      mimeType,
      quality,
    );
  });
}

function drawWithExifOrientation(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  srcWidth: number,
  srcHeight: number,
  dstWidth: number,
  dstHeight: number,
  orientation: number,
): void {
  switch (orientation) {
    case 2: // Flip horizontal
      ctx.transform(-1, 0, 0, 1, dstWidth, 0);
      ctx.drawImage(source, 0, 0, srcWidth, srcHeight, 0, 0, dstWidth, dstHeight);
      break;
    case 3: // Rotate 180
      ctx.transform(-1, 0, 0, -1, dstWidth, dstHeight);
      ctx.drawImage(source, 0, 0, srcWidth, srcHeight, 0, 0, dstWidth, dstHeight);
      break;
    case 4: // Flip vertical
      ctx.transform(1, 0, 0, -1, 0, dstHeight);
      ctx.drawImage(source, 0, 0, srcWidth, srcHeight, 0, 0, dstWidth, dstHeight);
      break;
    case 5: // Transpose
      ctx.transform(0, 1, 1, 0, 0, 0);
      ctx.drawImage(source, 0, 0, srcWidth, srcHeight, 0, 0, dstHeight, dstWidth);
      break;
    case 6: // Rotate 90 CW
      ctx.transform(0, 1, -1, 0, dstWidth, 0);
      ctx.drawImage(source, 0, 0, srcWidth, srcHeight, 0, 0, dstHeight, dstWidth);
      break;
    case 7: // Transverse
      ctx.transform(0, -1, -1, 0, dstWidth, dstHeight);
      ctx.drawImage(source, 0, 0, srcWidth, srcHeight, 0, 0, dstHeight, dstWidth);
      break;
    case 8: // Rotate 270 CW
      ctx.transform(0, -1, 1, 0, 0, dstHeight);
      ctx.drawImage(source, 0, 0, srcWidth, srcHeight, 0, 0, dstHeight, dstWidth);
      break;
    default:
      ctx.drawImage(source, 0, 0, srcWidth, srcHeight, 0, 0, dstWidth, dstHeight);
      break;
  }
}

async function decodeImageDimensions(blob: Blob): Promise<{ width: number; height: number }> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
      const dims = { width: bitmap.width, height: bitmap.height };
      bitmap.close();
      return dims;
    } catch {
      // fall through
    }
  }
  const img = await loadHtmlImage(blob);
  return { width: img.naturalWidth || img.width, height: img.naturalHeight || img.height };
}

/**
 * Normalize EXIF rotation, optionally downscale to `maxEdge`, and compress to JPEG.
 * Accepts a `File`, `Blob`, data URL, or raw base64 string.
 */
export async function optimizeImage(
  input: Blob | File | string,
  options: OptimizeImageOptions = {},
): Promise<OptimizedImageResult> {
  const maxEdge = options.maxEdge ?? DEFAULT_MAX_EDGE;
  const quality = options.quality ?? DEFAULT_JPEG_QUALITY;
  const keepOriginal = Boolean(options.keepOriginal);

  const inferredName =
    options.filename ?? (typeof File !== 'undefined' && input instanceof File ? input.name : 'photo.jpg');

  let inputBlob: Blob;
  if (typeof input === 'string') {
    inputBlob = base64ToBlob(input, normalizeMimeType(options.mimeType, inferredName));
  } else {
    inputBlob = input;
  }

  const inputMime = normalizeMimeType(inputBlob.type || options.mimeType, inferredName);
  const originalSizeBytes = inputBlob.size;

  // Bypass optimization if explicitly requested or for animated GIFs without explicit target MIME.
  if (keepOriginal || (inputMime === 'image/gif' && !options.outputMimeType)) {
    const dataBase64 = await blobToBase64(inputBlob);
    let dims = { width: 0, height: 0 };
    try {
      dims = await decodeImageDimensions(inputBlob);
    } catch {
      // Leave dimensions as 0 when decoding fails for pass-through images
    }
    return {
      blob: inputBlob,
      dataBase64,
      mimeType: inputMime,
      filename: inferredName,
      width: dims.width,
      height: dims.height,
      originalWidth: dims.width,
      originalHeight: dims.height,
      sizeBytes: originalSizeBytes,
      originalSizeBytes,
      optimized: false,
    };
  }

  const targetMime = options.outputMimeType ?? 'image/jpeg';
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context is unavailable in this environment');
  }

  let originalWidth = 0;
  let originalHeight = 0;
  let targetWidth = 0;
  let targetHeight = 0;
  let usedBitmap = false;

  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(inputBlob, { imageOrientation: 'from-image' });
      try {
        originalWidth = bitmap.width;
        originalHeight = bitmap.height;
        const target = computeTargetDimensions(originalWidth, originalHeight, maxEdge);
        targetWidth = target.width;
        targetHeight = target.height;
        canvas.width = targetWidth;
        canvas.height = targetHeight;
        if (targetMime === 'image/jpeg') {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, targetWidth, targetHeight);
        }
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(bitmap, 0, 0, targetWidth, targetHeight);
        usedBitmap = true;
      } finally {
        bitmap.close();
      }
    } catch {
      usedBitmap = false;
    }
  }

  if (!usedBitmap) {
    const [img, orientation] = await Promise.all([
      loadHtmlImage(inputBlob),
      readJpegExifOrientation(inputBlob),
    ]);
    const natW = img.naturalWidth || img.width;
    const natH = img.naturalHeight || img.height;
    const swapsAxes = orientation >= 5 && orientation <= 8;
    originalWidth = swapsAxes ? natH : natW;
    originalHeight = swapsAxes ? natW : natH;
    const target = computeTargetDimensions(originalWidth, originalHeight, maxEdge);
    targetWidth = target.width;
    targetHeight = target.height;
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    if (targetMime === 'image/jpeg') {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, targetWidth, targetHeight);
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    drawWithExifOrientation(ctx, img, natW, natH, targetWidth, targetHeight, orientation);
  }

  const outputBlob = await canvasToBlob(canvas, targetMime, quality);
  const dataBase64 = await blobToBase64(outputBlob);
  const outputFilename = replaceExtension(inferredName, targetMime);

  return {
    blob: outputBlob,
    dataBase64,
    mimeType: targetMime,
    filename: outputFilename,
    width: targetWidth,
    height: targetHeight,
    originalWidth,
    originalHeight,
    sizeBytes: outputBlob.size,
    originalSizeBytes,
    optimized: true,
  };
}

/**
 * Convenience helper for optimizing base64 images returned by native camera/photo pickers.
 */
export async function optimizeBase64Image(
  dataBase64: string,
  mimeType: string,
  filename: string,
  options: Omit<OptimizeImageOptions, 'mimeType' | 'filename'> = {},
): Promise<OptimizedImageResult> {
  return optimizeImage(dataBase64, { ...options, mimeType, filename });
}
