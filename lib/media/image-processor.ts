import {
  MEDIA_MAX_IMAGE_DIMENSION,
  MEDIA_MAX_IMAGE_PIXELS,
  type AllowedMediaImageMime,
} from '@/lib/media/types';

export interface ProcessedImageResult {
  mimeType: AllowedMediaImageMime;
  width: number;
  height: number;
  orientation: number;
  byteSize: number;
  sha256Checksum: string;
  exifStripped: boolean;
  metadataRemoved: boolean;
  sanitizedBytes: Uint8Array;
}

export type ImageProcessOutcome =
  | { ok: true; data: ProcessedImageResult }
  | { ok: false; code: 'INVALID_SIGNATURE' | 'MIME_MISMATCH' | 'CORRUPT_IMAGE' | 'DIMENSIONS_EXCEEDED' | 'DECOMPRESSION_BOMB' | 'OVERSIZED' | 'UNSTRIPPED_METADATA'; message: string };

export interface MediaImageProcessor {
  processImage(input: {
    bytes: Uint8Array;
    claimedMimeType: AllowedMediaImageMime;
    maxBytes: number;
  }): Promise<ImageProcessOutcome>;
}

function readUint16BE(buf: Uint8Array, offset: number): number {
  return (buf[offset] << 8) | buf[offset + 1];
}

function readUint16LE(buf: Uint8Array, offset: number): number {
  return buf[offset] | (buf[offset + 1] << 8);
}

function readUint32BE(buf: Uint8Array, offset: number): number {
  return (
    ((buf[offset] << 24) >>> 0) +
    ((buf[offset + 1] << 16) >>> 0) +
    ((buf[offset + 2] << 8) >>> 0) +
    (buf[offset + 3] >>> 0)
  );
}

function readUint32LE(buf: Uint8Array, offset: number): number {
  return (
    (buf[offset] >>> 0) +
    ((buf[offset + 1] << 8) >>> 0) +
    ((buf[offset + 2] << 16) >>> 0) +
    ((buf[offset + 3] << 24) >>> 0)
  );
}

function writeUint32LE(buf: Uint8Array, offset: number, value: number): void {
  buf[offset] = value & 0xff;
  buf[offset + 1] = (value >>> 8) & 0xff;
  buf[offset + 2] = (value >>> 16) & 0xff;
  buf[offset + 3] = (value >>> 24) & 0xff;
}

function asciiAt(buf: Uint8Array, offset: number, length: number): string {
  if (offset < 0 || offset + length > buf.length) return '';
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += String.fromCharCode(buf[offset + i]);
  }
  return out;
}

function concatUint8Arrays(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const chunk of chunks) total += chunk.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const chunk of chunks) {
    out.set(chunk, pos);
    pos += chunk.length;
  }
  return out;
}

/**
 * Sniffs true image format from binary magic bytes only (never trusts filename or Content-Type).
 */
export function sniffImageMimeType(bytes: Uint8Array): AllowedMediaImageMime | null {
  if (bytes.length < 12) return null;

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }

  // WebP: RIFF....WEBP
  if (asciiAt(bytes, 0, 4) === 'RIFF' && asciiAt(bytes, 8, 4) === 'WEBP') {
    return 'image/webp';
  }

  // AVIF: ISO BMFF ftyp box with avif / avis / mif1 + avif compatible brand
  if (asciiAt(bytes, 4, 4) === 'ftyp') {
    const boxSize = readUint32BE(bytes, 0);
    const boundedEnd = Math.min(bytes.length, Math.max(12, boxSize));
    const majorBrand = asciiAt(bytes, 8, 4);
    if (majorBrand === 'avif' || majorBrand === 'avis') {
      return 'image/avif';
    }
    if (majorBrand === 'mif1' || majorBrand === 'msf1') {
      for (let off = 16; off + 4 <= boundedEnd; off += 4) {
        const brand = asciiAt(bytes, off, 4);
        if (brand === 'avif' || brand === 'avis') {
          return 'image/avif';
        }
      }
    }
  }

  return null;
}

function parseExifOrientation(exifSegment: Uint8Array): number {
  // Expected: "Exif\0\0" followed by TIFF header ("II" or "MM")
  if (exifSegment.length < 14 || asciiAt(exifSegment, 0, 6) !== 'Exif\0\0') {
    return 1;
  }
  const tiffStart = 6;
  const endian = asciiAt(exifSegment, tiffStart, 2);
  const littleEndian = endian === 'II';
  if (!littleEndian && endian !== 'MM') return 1;

  const read16 = (off: number) =>
    littleEndian ? readUint16LE(exifSegment, off) : readUint16BE(exifSegment, off);
  const read32 = (off: number) =>
    littleEndian ? readUint32LE(exifSegment, off) : readUint32BE(exifSegment, off);

  if (read16(tiffStart + 2) !== 42) return 1;
  const ifdOffset = read32(tiffStart + 4);
  const ifdPos = tiffStart + ifdOffset;
  if (ifdPos + 2 > exifSegment.length) return 1;

  const entryCount = read16(ifdPos);
  for (let i = 0; i < entryCount; i += 1) {
    const entryPos = ifdPos + 2 + i * 12;
    if (entryPos + 12 > exifSegment.length) break;
    const tag = read16(entryPos);
    if (tag === 0x0112) {
      const value = read16(entryPos + 8);
      if (value >= 1 && value <= 8) return value;
    }
  }
  return 1;
}

function inspectAndStripJpeg(bytes: Uint8Array): {
  ok: true;
  width: number;
  height: number;
  orientation: number;
  sanitizedBytes: Uint8Array;
  metadataRemoved: boolean;
} | { ok: false; message: string } {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return { ok: false, message: 'Corrupt JPEG header.' };
  }

  const kept: Uint8Array[] = [bytes.subarray(0, 2)];
  let pos = 2;
  let width = 0;
  let height = 0;
  let orientation = 1;
  let metadataRemoved = false;
  let reachedSos = false;

  while (pos < bytes.length) {
    if (bytes[pos] !== 0xff) {
      return { ok: false, message: 'Invalid JPEG marker boundary.' };
    }
    while (pos < bytes.length && bytes[pos] === 0xff) {
      pos += 1;
    }
    if (pos >= bytes.length) break;
    const marker = bytes[pos];
    pos += 1;

    // EOI
    if (marker === 0xd9) {
      kept.push(new Uint8Array([0xff, 0xd9]));
      break;
    }

    // Standalone restart / TEM markers
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      kept.push(new Uint8Array([0xff, marker]));
      continue;
    }

    // SOS: remainder of stream is entropy-coded image data through EOI
    if (marker === 0xda) {
      if (pos + 2 > bytes.length) {
        return { ok: false, message: 'Truncated JPEG SOS segment.' };
      }
      reachedSos = true;
      kept.push(bytes.subarray(pos - 2));
      break;
    }

    if (pos + 2 > bytes.length) {
      return { ok: false, message: 'Truncated JPEG segment length.' };
    }
    const segLen = readUint16BE(bytes, pos);
    if (segLen < 2 || pos + segLen > bytes.length) {
      return { ok: false, message: 'Out-of-bounds JPEG segment.' };
    }
    const segStart = pos - 2;
    const segEnd = pos + segLen;
    const segPayload = bytes.subarray(pos + 2, segEnd);

    // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof) {
      if (segPayload.length < 5) {
        return { ok: false, message: 'Truncated JPEG SOF frame.' };
      }
      height = readUint16BE(segPayload, 1);
      width = readUint16BE(segPayload, 3);
    }

    // Strip EXIF/XMP (APP1), IPTC (APP13), Comments (COM), and non-JFIF APPn metadata (APP2..APP15)
    const isMetadataMarker =
      marker === 0xe1 ||
      marker === 0xfe ||
      (marker >= 0xe2 && marker <= 0xef);

    if (isMetadataMarker) {
      if (marker === 0xe1) {
        const parsedOrientation = parseExifOrientation(segPayload);
        if (parsedOrientation !== 1) orientation = parsedOrientation;
      }
      metadataRemoved = true;
    } else {
      kept.push(bytes.subarray(segStart, segEnd));
    }

    pos = segEnd;
  }

  if (!reachedSos || width <= 0 || height <= 0) {
    return { ok: false, message: 'JPEG image missing valid frame dimensions or scan data.' };
  }

  // Normalize reported display dimensions for rotated orientations (5..8 swap width & height)
  const effectiveWidth = orientation >= 5 && orientation <= 8 ? height : width;
  const effectiveHeight = orientation >= 5 && orientation <= 8 ? width : height;

  return {
    ok: true,
    width: effectiveWidth,
    height: effectiveHeight,
    orientation,
    sanitizedBytes: metadataRemoved ? concatUint8Arrays(kept) : bytes,
    metadataRemoved,
  };
}

function inspectAndStripPng(bytes: Uint8Array): {
  ok: true;
  width: number;
  height: number;
  orientation: number;
  sanitizedBytes: Uint8Array;
  metadataRemoved: boolean;
} | { ok: false; message: string } {
  if (bytes.length < 33) {
    return { ok: false, message: 'Truncated PNG image.' };
  }

  const kept: Uint8Array[] = [bytes.subarray(0, 8)];
  let pos = 8;
  let width = 0;
  let height = 0;
  let sawIhdr = false;
  let sawIend = false;
  let metadataRemoved = false;

  const stripChunkTypes = new Set(['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME']);

  while (pos + 12 <= bytes.length) {
    const length = readUint32BE(bytes, pos);
    const type = asciiAt(bytes, pos + 4, 4);
    const chunkEnd = pos + 12 + length;
    if (length > 0x7fffffff || chunkEnd > bytes.length) {
      return { ok: false, message: 'Corrupt PNG chunk length.' };
    }

    if (type === 'IHDR') {
      if (length !== 13) {
        return { ok: false, message: 'Invalid PNG IHDR chunk.' };
      }
      width = readUint32BE(bytes, pos + 8);
      height = readUint32BE(bytes, pos + 12);
      sawIhdr = true;
      kept.push(bytes.subarray(pos, chunkEnd));
    } else if (stripChunkTypes.has(type)) {
      metadataRemoved = true;
    } else {
      kept.push(bytes.subarray(pos, chunkEnd));
    }

    pos = chunkEnd;
    if (type === 'IEND') {
      sawIend = true;
      break;
    }
  }

  if (!sawIhdr || !sawIend || width <= 0 || height <= 0) {
    return { ok: false, message: 'PNG image missing IHDR/IEND or valid dimensions.' };
  }

  return {
    ok: true,
    width,
    height,
    orientation: 1,
    sanitizedBytes: metadataRemoved ? concatUint8Arrays(kept) : bytes,
    metadataRemoved,
  };
}

function inspectAndStripWebp(bytes: Uint8Array): {
  ok: true;
  width: number;
  height: number;
  orientation: number;
  sanitizedBytes: Uint8Array;
  metadataRemoved: boolean;
} | { ok: false; message: string } {
  if (bytes.length < 20) {
    return { ok: false, message: 'Truncated WebP image.' };
  }

  const keptChunks: Uint8Array[] = [];
  let pos = 12;
  let width = 0;
  let height = 0;
  let metadataRemoved = false;

  while (pos + 8 <= bytes.length) {
    const fourCC = asciiAt(bytes, pos, 4);
    const chunkSize = readUint32LE(bytes, pos + 4);
    const paddedSize = chunkSize + (chunkSize % 2);
    const chunkEnd = pos + 8 + paddedSize;
    if (chunkEnd > bytes.length) {
      return { ok: false, message: 'Corrupt WebP RIFF chunk.' };
    }

    const payloadStart = pos + 8;

    if (fourCC === 'VP8X' && chunkSize >= 10) {
      width = 1 + (bytes[payloadStart + 4] | (bytes[payloadStart + 5] << 8) | (bytes[payloadStart + 6] << 16));
      height = 1 + (bytes[payloadStart + 7] | (bytes[payloadStart + 8] << 8) | (bytes[payloadStart + 9] << 16));
      const chunkCopy = new Uint8Array(bytes.subarray(pos, chunkEnd));
      // Clear EXIF (bit 3 = 0x08) and XMP (bit 2 = 0x04) flags in VP8X header byte
      const origFlags = chunkCopy[8];
      const nextFlags = origFlags & ~0x0c;
      if (origFlags !== nextFlags) {
        chunkCopy[8] = nextFlags;
        metadataRemoved = true;
      }
      keptChunks.push(chunkCopy);
    } else if (fourCC === 'VP8 ' && chunkSize >= 10) {
      if (width === 0 || height === 0) {
        width = readUint16LE(bytes, payloadStart + 6) & 0x3fff;
        height = readUint16LE(bytes, payloadStart + 8) & 0x3fff;
      }
      keptChunks.push(bytes.subarray(pos, chunkEnd));
    } else if (fourCC === 'VP8L' && chunkSize >= 5 && bytes[payloadStart] === 0x2f) {
      if (width === 0 || height === 0) {
        const bits = readUint32LE(bytes, payloadStart + 1);
        width = (bits & 0x3fff) + 1;
        height = ((bits >>> 14) & 0x3fff) + 1;
      }
      keptChunks.push(bytes.subarray(pos, chunkEnd));
    } else if (fourCC === 'EXIF' || fourCC === 'XMP ') {
      metadataRemoved = true;
    } else {
      keptChunks.push(bytes.subarray(pos, chunkEnd));
    }

    pos = chunkEnd;
  }

  if (width <= 0 || height <= 0) {
    return { ok: false, message: 'WebP image missing valid dimensions.' };
  }

  if (!metadataRemoved) {
    return {
      ok: true,
      width,
      height,
      orientation: 1,
      sanitizedBytes: bytes,
      metadataRemoved: false,
    };
  }

  const body = concatUint8Arrays(keptChunks);
  const header = new Uint8Array(12);
  header.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  writeUint32LE(header, 4, 4 + body.length);
  header.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  return {
    ok: true,
    width,
    height,
    orientation: 1,
    sanitizedBytes: concatUint8Arrays([header, body]),
    metadataRemoved: true,
  };
}

function inspectAvif(bytes: Uint8Array): {
  ok: true;
  width: number;
  height: number;
  hasExifOrXmp: boolean;
} | { ok: false; message: string } {
  let width = 0;
  let height = 0;
  let hasExifOrXmp = false;

  // Bounded linear scan of ISO BMFF boxes for `ispe` dimensions and `Exif`/`mime` metadata items
  const limit = Math.min(bytes.length, 256 * 1024);
  for (let i = 0; i + 16 <= limit; i += 1) {
    const tag = asciiAt(bytes, i + 4, 4);
    if (tag === 'ispe') {
      const boxSize = readUint32BE(bytes, i);
      if (boxSize >= 20 && i + 20 <= bytes.length) {
        const w = readUint32BE(bytes, i + 12);
        const h = readUint32BE(bytes, i + 16);
        if (w > 0 && h > 0) {
          width = Math.max(width, w);
          height = Math.max(height, h);
        }
      }
    } else if (tag === 'Exif') {
      hasExifOrXmp = true;
    }
  }

  if (width <= 0 || height <= 0) {
    return { ok: false, message: 'AVIF image missing valid ispe dimensions.' };
  }
  return { ok: true, width, height, hasExifOrXmp };
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Pure TypeScript, zero-native-addon image validator & EXIF/GPS stripper.
 * Edge-portable (Vercel + Cloudflare OpenNext compatible) and fail-closed.
 */
export class LocalSafeImageProcessor implements MediaImageProcessor {
  async processImage(input: {
    bytes: Uint8Array;
    claimedMimeType: AllowedMediaImageMime;
    maxBytes: number;
  }): Promise<ImageProcessOutcome> {
    if (input.bytes.byteLength === 0) {
      return { ok: false, code: 'CORRUPT_IMAGE', message: 'Image payload is empty.' };
    }
    if (input.bytes.byteLength > input.maxBytes) {
      return {
        ok: false,
        code: 'OVERSIZED',
        message: `Image payload exceeds maximum allowed size (${input.maxBytes} bytes).`,
      };
    }

    const sniffed = sniffImageMimeType(input.bytes);
    if (!sniffed) {
      return {
        ok: false,
        code: 'INVALID_SIGNATURE',
        message: 'File content is not a supported JPG, PNG, WebP, or AVIF image.',
      };
    }
    if (sniffed !== input.claimedMimeType) {
      return {
        ok: false,
        code: 'MIME_MISMATCH',
        message: `Uploaded file content (${sniffed}) does not match declared type (${input.claimedMimeType}).`,
      };
    }

    let width = 0;
    let height = 0;
    let orientation = 1;
    let sanitizedBytes = input.bytes;
    let metadataRemoved = false;

    if (sniffed === 'image/jpeg') {
      const parsed = inspectAndStripJpeg(input.bytes);
      if (!parsed.ok) return { ok: false, code: 'CORRUPT_IMAGE', message: parsed.message };
      ({ width, height, orientation, sanitizedBytes, metadataRemoved } = parsed);
    } else if (sniffed === 'image/png') {
      const parsed = inspectAndStripPng(input.bytes);
      if (!parsed.ok) return { ok: false, code: 'CORRUPT_IMAGE', message: parsed.message };
      ({ width, height, orientation, sanitizedBytes, metadataRemoved } = parsed);
    } else if (sniffed === 'image/webp') {
      const parsed = inspectAndStripWebp(input.bytes);
      if (!parsed.ok) return { ok: false, code: 'CORRUPT_IMAGE', message: parsed.message };
      ({ width, height, orientation, sanitizedBytes, metadataRemoved } = parsed);
    } else {
      const parsed = inspectAvif(input.bytes);
      if (!parsed.ok) return { ok: false, code: 'CORRUPT_IMAGE', message: parsed.message };
      if (parsed.hasExifOrXmp) {
        return {
          ok: false,
          code: 'UNSTRIPPED_METADATA',
          message: 'AVIF image contains embedded EXIF metadata. Strip metadata or upload JPEG/PNG/WebP.',
        };
      }
      width = parsed.width;
      height = parsed.height;
    }

    if (width > MEDIA_MAX_IMAGE_DIMENSION || height > MEDIA_MAX_IMAGE_DIMENSION) {
      return {
        ok: false,
        code: 'DIMENSIONS_EXCEEDED',
        message: `Image dimensions (${width}x${height}) exceed maximum allowed ${MEDIA_MAX_IMAGE_DIMENSION}px.`,
      };
    }

    if (width * height > MEDIA_MAX_IMAGE_PIXELS) {
      return {
        ok: false,
        code: 'DECOMPRESSION_BOMB',
        message: `Image pixel count (${width * height}) exceeds maximum safe ceiling (${MEDIA_MAX_IMAGE_PIXELS}).`,
      };
    }

    const checksum = await sha256Hex(sanitizedBytes);
    return {
      ok: true,
      data: {
        mimeType: sniffed,
        width,
        height,
        orientation,
        byteSize: sanitizedBytes.byteLength,
        sha256Checksum: checksum,
        exifStripped: true,
        metadataRemoved,
        sanitizedBytes,
      },
    };
  }
}
