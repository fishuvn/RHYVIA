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

/**
 * Parses the EXIF Orientation tag (0x0112) from a raw JPEG APP1 payload.
 * Returns:
 * - `null` if the APP1 payload is not an EXIF segment (`Exif\0\0`) or has a malformed TIFF/IFD header
 * - `1..8` if a valid EXIF header is present (defaults to `1` when tag 0x0112 is absent or invalid)
 */
export function parseExifOrientation(exifSegment: Uint8Array): number | null {
  // Expected: "Exif\0\0" followed by 8-byte TIFF header ("II" or "MM", magic 42, IFD0 offset)
  if (exifSegment.length < 14 || asciiAt(exifSegment, 0, 6) !== 'Exif\0\0') {
    return null;
  }
  const tiffStart = 6;
  const endian = asciiAt(exifSegment, tiffStart, 2);
  const littleEndian = endian === 'II';
  if (!littleEndian && endian !== 'MM') return null;

  const read16 = (off: number) =>
    littleEndian ? readUint16LE(exifSegment, off) : readUint16BE(exifSegment, off);
  const read32 = (off: number) =>
    littleEndian ? readUint32LE(exifSegment, off) : readUint32BE(exifSegment, off);

  if (read16(tiffStart + 2) !== 42) return null;
  const ifdOffset = read32(tiffStart + 4);
  if (ifdOffset < 8) return null;
  const ifdPos = tiffStart + ifdOffset;
  if (ifdPos < tiffStart + 8 || ifdPos + 2 > exifSegment.length) return null;

  const entryCount = read16(ifdPos);
  const maxEntries = Math.floor((exifSegment.length - (ifdPos + 2)) / 12);
  const countToScan = Math.min(entryCount, maxEntries);
  for (let i = 0; i < countToScan; i += 1) {
    const entryPos = ifdPos + 2 + i * 12;
    const tag = read16(entryPos);
    if (tag === 0x0112) {
      const fieldType = read16(entryPos + 2);
      const valueCount = read32(entryPos + 4);
      // EXIF 2.32: Orientation tag MUST be SHORT (type 3), count 1, value 1..8
      if (fieldType !== 3 || valueCount !== 1) return 1;
      const value = read16(entryPos + 8);
      return value >= 1 && value <= 8 ? value : 1;
    }
  }
  return 1;
}

/**
 * Synthesizes a minimal 36-byte JPEG APP1 EXIF segment containing ONLY the
 * TIFF IFD0 Orientation tag (0x0112) for valid non-default orientations (2..8).
 * Contains zero GPS, camera, device, timestamp, thumbnail, or other metadata.
 */
export function buildMinimalOrientationExifSegment(orientation: number): Uint8Array {
  if (!Number.isInteger(orientation) || orientation < 2 || orientation > 8) {
    throw new RangeError(`Orientation must be an integer between 2 and 8; got ${orientation}.`);
  }
  return new Uint8Array([
    0xff, 0xe1, // APP1 marker
    0x00, 0x22, // Segment length = 34 (2 length bytes + 32 payload bytes)
    0x45, 0x78, 0x69, 0x66, 0x00, 0x00, // "Exif\0\0"
    0x4d, 0x4d, // Big-endian TIFF ("MM")
    0x00, 0x2a, // TIFF magic (42)
    0x00, 0x00, 0x00, 0x08, // IFD0 offset = 8 bytes from TIFF start
    0x00, 0x01, // IFD0 entry count = 1
    0x01, 0x12, // Tag 0x0112 (Orientation)
    0x00, 0x03, // Type 3 (SHORT)
    0x00, 0x00, 0x00, 0x01, // Count = 1
    0x00, orientation, // Orientation value (2..8), left-aligned in BE 4-byte field
    0x00, 0x00, // Value field padding
    0x00, 0x00, 0x00, 0x00, // Next IFD offset = 0 (no IFD1/thumbnail)
  ]);
}

/**
 * Full-stream ITU-T T.81 JPEG validator and metadata stripper.
 *
 * Deliberate privacy tradeoff: APP2 ICC color profiles are stripped because ICC profile
 * descriptions/tags can carry arbitrary user/device strings; wide-gamut (e.g. Display P3)
 * photos therefore render as sRGB (color-profile fidelity is NOT claimed where ICC is stripped).
 * By contrast, at most one strictly validated 12-byte Adobe APP14 color-transform marker
 * ("Adobe" + 7 numeric bytes, zero text/PII) is preserved so 4-component CMYK/YCCK and
 * 3-component Adobe RGB JPEGs retain accurate channel-decoding semantics.
 */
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
  const MAX_JPEG_SEGMENTS = 4096;
  const MAX_JPEG_SCANS = 64;
  let segmentCount = 0;
  let scanCount = 0;
  let orientationInsertIndex = 1;
  let seenNonApp0Segment = false;
  let seenJfifApp0 = false;
  let seenSof = false;
  let sofMarker = 0;
  let sofComponentCount = 0;
  const sofComponentIds = new Set<number>();
  let adobeApp14Payload: Uint8Array | null = null;
  let adobeColorTransform: number | null = null;
  let pos = 2;
  let width = 0;
  let height = 0;
  let orientation = 1;
  let parsedPrimaryExif = false;
  let metadataRemoved = false;
  let reachedEoi = false;

  while (pos < bytes.length) {
    if (bytes[pos] !== 0xff) {
      return { ok: false, message: 'Invalid JPEG marker boundary.' };
    }
    const ffRunStart = pos;
    while (pos < bytes.length && bytes[pos] === 0xff) {
      pos += 1;
    }
    if (pos >= bytes.length) {
      return { ok: false, message: 'Truncated JPEG marker.' };
    }
    if (pos - ffRunStart > 1) {
      // Collapse redundant 0xFF padding bytes cleanly
      metadataRemoved = true;
    }
    const marker = bytes[pos];
    pos += 1;

    segmentCount += 1;
    if (segmentCount > MAX_JPEG_SEGMENTS) {
      return { ok: false, message: 'JPEG exceeds maximum segment limit.' };
    }

    // EOI (End of Image)
    if (marker === 0xd9) {
      if (!seenSof || scanCount === 0) {
        return { ok: false, message: 'JPEG EOI appeared before valid frame and scan data.' };
      }
      kept.push(new Uint8Array([0xff, 0xd9]));
      reachedEoi = true;
      if (pos < bytes.length) {
        // Strip arbitrary post-EOI trailing payloads (Motion Photo, UltraHDR gain map, MPF, polyglots)
        metadataRemoved = true;
      }
      break;
    }

    // Reject standalone/invalid markers outside entropy-coded scans (ITU-T T.81)
    if (
      marker === 0x00 ||
      marker === 0x01 ||
      marker === 0xd8 ||
      (marker >= 0xd0 && marker <= 0xd7)
    ) {
      return { ok: false, message: 'Invalid or unexpected standalone JPEG marker.' };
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

    // SOS (Start of Scan): validate header, scan entropy-coded data through stuffed 0xFF00 &
    // RST0..RST7 markers until the next real JPEG marker (supports progressive/multi-scan JPEGs).
    if (marker === 0xda) {
      if (!seenSof) {
        return { ok: false, message: 'JPEG SOS appeared before SOF frame header.' };
      }
      scanCount += 1;
      if (scanCount > MAX_JPEG_SCANS) {
        return { ok: false, message: 'JPEG exceeds maximum scan limit.' };
      }
      if (segPayload.length < 6) {
        return { ok: false, message: 'Truncated JPEG SOS header.' };
      }
      const scanComponents = segPayload[0];
      if (
        scanComponents < 1 ||
        scanComponents > 4 ||
        scanComponents > sofComponentCount ||
        segPayload.length !== 4 + scanComponents * 2
      ) {
        return { ok: false, message: 'Malformed JPEG SOS header length.' };
      }
      const seenScanComponents = new Set<number>();
      for (let j = 0; j < scanComponents; j += 1) {
        const compBase = 1 + j * 2;
        const cs = segPayload[compBase];
        const td = segPayload[compBase + 1] >> 4;
        const ta = segPayload[compBase + 1] & 0x0f;
        if (!sofComponentIds.has(cs) || seenScanComponents.has(cs) || td > 3 || ta > 3) {
          return { ok: false, message: 'Malformed JPEG SOS component specification.' };
        }
        seenScanComponents.add(cs);
      }
      const spectralBase = 1 + scanComponents * 2;
      const ss = segPayload[spectralBase];
      const se = segPayload[spectralBase + 1];
      const ah = segPayload[spectralBase + 2] >> 4;
      const al = segPayload[spectralBase + 2] & 0x0f;
      if (ss > se || se > 63 || ah > 13 || al > 13) {
        return { ok: false, message: 'Malformed JPEG SOS spectral or approximation bounds.' };
      }
      if (
        (sofMarker === 0xc0 || sofMarker === 0xc1) &&
        (ss !== 0 || se !== 63 || ah !== 0 || al !== 0)
      ) {
        return { ok: false, message: 'Invalid JPEG SOS spectral parameters for sequential frame.' };
      }

      let scanPos = segEnd;
      let nextMarkerPos = -1;
      while (scanPos < bytes.length) {
        if (bytes[scanPos] !== 0xff) {
          scanPos += 1;
          continue;
        }
        const candidateStart = scanPos;
        if (scanPos + 1 >= bytes.length) {
          return { ok: false, message: 'Truncated JPEG scan data before EOI.' };
        }
        // Single 0xFF 0x00 is a byte-stuffed literal 0xFF inside entropy-coded scan data
        if (bytes[scanPos + 1] === 0x00) {
          scanPos += 2;
          continue;
        }
        let mPos = scanPos + 1;
        while (mPos < bytes.length && bytes[mPos] === 0xff) {
          mPos += 1;
        }
        if (mPos >= bytes.length) {
          return { ok: false, message: 'Truncated JPEG scan data before EOI.' };
        }
        const scanMarker = bytes[mPos];
        if (scanMarker === 0x00) {
          return { ok: false, message: 'Malformed byte-stuffing sequence in JPEG scan data.' };
        }
        // RST0..RST7 restart markers are valid inside entropy-coded scan data
        if (scanMarker >= 0xd0 && scanMarker <= 0xd7) {
          scanPos = mPos + 1;
          continue;
        }
        nextMarkerPos = candidateStart;
        break;
      }

      if (nextMarkerPos < 0) {
        return { ok: false, message: 'Truncated JPEG missing EOI marker.' };
      }

      seenNonApp0Segment = true;
      kept.push(bytes.subarray(segStart, nextMarkerPos));
      pos = nextMarkerPos;
      continue;
    }

    // Supported coding processes: Baseline DCT (SOF0), Extended Sequential DCT (SOF1), Progressive DCT (SOF2).
    // Unsupported exotic variants (lossless SOF3, arithmetic/differential/hierarchical SOF5..SOF15) fail closed.
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      if (seenSof) {
        return { ok: false, message: 'Multiple JPEG SOF frames are not supported.' };
      }
      if (scanCount > 0) {
        return { ok: false, message: 'Unexpected JPEG SOF frame after scan data.' };
      }
      if (segPayload.length < 9) {
        return { ok: false, message: 'Truncated JPEG SOF frame.' };
      }
      const precision = segPayload[0];
      if (precision !== 8) {
        return { ok: false, message: 'Unsupported JPEG sample precision (only 8-bit is supported).' };
      }
      const componentCount = segPayload[5];
      if (
        componentCount < 1 ||
        componentCount > 4 ||
        segPayload.length !== 6 + componentCount * 3
      ) {
        return { ok: false, message: 'Malformed JPEG SOF frame length.' };
      }
      for (let i = 0; i < componentCount; i += 1) {
        const compBase = 6 + i * 3;
        const ci = segPayload[compBase];
        const hi = segPayload[compBase + 1] >> 4;
        const vi = segPayload[compBase + 1] & 0x0f;
        const tqi = segPayload[compBase + 2];
        if (sofComponentIds.has(ci) || hi < 1 || hi > 4 || vi < 1 || vi > 4 || tqi > 3) {
          return { ok: false, message: 'Malformed JPEG SOF component specification.' };
        }
        sofComponentIds.add(ci);
      }
      height = readUint16BE(segPayload, 1);
      width = readUint16BE(segPayload, 3);
      if (width <= 0 || height <= 0) {
        return { ok: false, message: 'JPEG image missing valid frame dimensions.' };
      }
      sofMarker = marker;
      sofComponentCount = componentCount;
      seenSof = true;
      seenNonApp0Segment = true;
      kept.push(bytes.subarray(segStart, segEnd));
      pos = segEnd;
      continue;
    }

    // Required structural coding tables (valid both before and between progressive scans):
    // DQT (0xDB), DHT (0xC4), DRI (0xDD), validated strictly per ITU-T T.81 §B.2.4.
    if (marker === 0xdb) {
      if (segPayload.length === 0) {
        return { ok: false, message: 'Empty JPEG DQT segment.' };
      }
      let off = 0;
      while (off < segPayload.length) {
        const pq = segPayload[off] >> 4;
        const tq = segPayload[off] & 0x0f;
        if (pq > 1 || tq > 3) {
          return { ok: false, message: 'Malformed JPEG DQT precision or table identifier.' };
        }
        const tableLen = 1 + 64 * (pq + 1);
        if (off + tableLen > segPayload.length) {
          return { ok: false, message: 'Truncated or malformed JPEG DQT table payload.' };
        }
        off += tableLen;
      }
      seenNonApp0Segment = true;
      kept.push(bytes.subarray(segStart, segEnd));
      pos = segEnd;
      continue;
    }

    if (marker === 0xc4) {
      if (segPayload.length === 0) {
        return { ok: false, message: 'Empty JPEG DHT segment.' };
      }
      let off = 0;
      while (off < segPayload.length) {
        if (off + 17 > segPayload.length) {
          return { ok: false, message: 'Truncated JPEG DHT table header.' };
        }
        const tc = segPayload[off] >> 4;
        const th = segPayload[off] & 0x0f;
        if (tc > 1 || th > 3) {
          return { ok: false, message: 'Malformed JPEG DHT class or table identifier.' };
        }
        let symbolCount = 0;
        for (let i = 1; i <= 16; i += 1) {
          symbolCount += segPayload[off + i];
        }
        if (symbolCount > 256 || off + 17 + symbolCount > segPayload.length) {
          return { ok: false, message: 'Truncated or oversized JPEG DHT symbol table.' };
        }
        off += 17 + symbolCount;
      }
      seenNonApp0Segment = true;
      kept.push(bytes.subarray(segStart, segEnd));
      pos = segEnd;
      continue;
    }

    if (marker === 0xdd) {
      if (segPayload.length !== 2) {
        return { ok: false, message: 'Malformed JPEG DRI segment length.' };
      }
      seenNonApp0Segment = true;
      kept.push(bytes.subarray(segStart, segEnd));
      pos = segEnd;
      continue;
    }

    // APP0 (0xE0): retain at most one leading thumbnail-free JFIF\0 header; strip JFIF RGB
    // thumbnails, JFXX\0 extension thumbnails, duplicate APP0s, and non-JFIF APP0 payloads.
    if (marker === 0xe0) {
      if (
        !seenJfifApp0 &&
        !seenNonApp0Segment &&
        segPayload.length >= 14 &&
        asciiAt(segPayload, 0, 5) === 'JFIF\0'
      ) {
        seenJfifApp0 = true;
        const xThumb = segPayload[12];
        const yThumb = segPayload[13];
        if (xThumb === 0 && yThumb === 0 && segPayload.length === 14) {
          kept.push(bytes.subarray(segStart, segEnd));
        } else {
          // Rewrite as clean 18-byte raw (length=16) thumbnail-free JFIF APP0 preserving version/units/density
          const cleanJfif = new Uint8Array(18);
          cleanJfif[0] = 0xff;
          cleanJfif[1] = 0xe0;
          cleanJfif[2] = 0x00;
          cleanJfif[3] = 0x10; // segment length = 16 (2 length bytes + 14 JFIF payload bytes)
          cleanJfif.set(segPayload.subarray(0, 12), 4);
          cleanJfif[16] = 0x00; // Xthumbnail = 0
          cleanJfif[17] = 0x00; // Ythumbnail = 0
          kept.push(cleanJfif);
          metadataRemoved = true;
        }
        orientationInsertIndex = kept.length;
      } else {
        metadataRemoved = true;
      }
      pos = segEnd;
      continue;
    }

    // APP14 (0xEE): preserve at most one strictly validated 12-byte Adobe color-transform marker
    // ("Adobe" + version + flags0 + flags1 + transform in {0,1,2}) so CMYK/YCCK and Adobe RGB
    // JPEGs decode accurately. Reject malformed/inter-scan/conflicting Adobe APP14 markers;
    // strip non-Adobe APP14 payloads as untrusted metadata.
    if (marker === 0xee) {
      const isAdobePrefix = segPayload.length >= 5 && asciiAt(segPayload, 0, 5) === 'Adobe';
      if (isAdobePrefix) {
        if (scanCount > 0) {
          return { ok: false, message: 'Unexpected Adobe APP14 marker after scan data.' };
        }
        if (segPayload.length !== 12) {
          return { ok: false, message: 'Malformed Adobe APP14 marker length.' };
        }
        const transform = segPayload[11];
        if (transform > 2) {
          return { ok: false, message: 'Unsupported Adobe APP14 color transform value.' };
        }
        if (adobeApp14Payload) {
          let identical = adobeApp14Payload.length === segPayload.length;
          for (let i = 0; identical && i < segPayload.length; i += 1) {
            if (adobeApp14Payload[i] !== segPayload[i]) identical = false;
          }
          if (!identical) {
            return { ok: false, message: 'Conflicting Adobe APP14 color-transform markers.' };
          }
          // Duplicate identical Adobe APP14: drop redundant copy
          metadataRemoved = true;
        } else {
          adobeApp14Payload = segPayload;
          adobeColorTransform = transform;
          seenNonApp0Segment = true;
          kept.push(bytes.subarray(segStart, segEnd));
        }
      } else {
        metadataRemoved = true;
      }
      pos = segEnd;
      continue;
    }

    // Strip EXIF/XMP (APP1), ICC profiles (APP2), IPTC (APP13), Comments (COM), and remaining
    // non-essential APPn metadata (APP2..APP15 except validated Adobe APP14 above) across both
    // pre-scan and inter-scan segments.
    if (marker === 0xe1 || marker === 0xfe || (marker >= 0xe2 && marker <= 0xef)) {
      if (marker === 0xe1 && !parsedPrimaryExif && scanCount === 0) {
        const parsedOrientation = parseExifOrientation(segPayload);
        if (parsedOrientation !== null) {
          orientation = parsedOrientation;
          parsedPrimaryExif = true;
        }
      }
      metadataRemoved = true;
      pos = segEnd;
      continue;
    }

    // Any other marker (unsupported SOF variants, DAC, DNL, DHP, EXP, reserved JPGn/0x02..0xBF/0xF0..0xFD)
    // fails closed rather than smuggling unknown segments through.
    return {
      ok: false,
      message: `Unsupported or malformed JPEG marker (0x${marker.toString(16).padStart(2, '0')}).`,
    };
  }

  if (!seenSof || scanCount === 0 || !reachedEoi || width <= 0 || height <= 0) {
    return { ok: false, message: 'JPEG image missing valid frame dimensions, scan data, or EOI marker.' };
  }

  // Validate Adobe APP14 color transform compatibility against SOF component count:
  // transform 0 = Grayscale (1), RGB (3), or CMYK (4); transform 1 = YCbCr (3); transform 2 = YCCK (4).
  if (adobeColorTransform !== null) {
    const validForComponents =
      (adobeColorTransform === 0 &&
        (sofComponentCount === 1 || sofComponentCount === 3 || sofComponentCount === 4)) ||
      (adobeColorTransform === 1 && sofComponentCount === 3) ||
      (adobeColorTransform === 2 && sofComponentCount === 4);
    if (!validForComponents) {
      return {
        ok: false,
        message: 'Adobe APP14 color transform conflicts with JPEG component count.',
      };
    }
  }

  // Re-emit a minimal Orientation-only EXIF APP1 segment for orientations 2..8 so
  // portrait/mirrored photos render upright after stripping all identifying metadata.
  if (orientation >= 2 && orientation <= 8) {
    kept.splice(orientationInsertIndex, 0, buildMinimalOrientationExifSegment(orientation));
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

function containsAsciiNeedleInSlice(
  bytes: Uint8Array,
  start: number,
  end: number,
  needle: string
): boolean {
  const nLen = needle.length;
  if (nLen === 0 || end - start < nLen) return false;
  const firstCode = needle.charCodeAt(0);
  const limit = end - nLen;
  for (let i = start; i <= limit; i += 1) {
    if (bytes[i] !== firstCode) continue;
    let match = true;
    for (let j = 1; j < nLen; j += 1) {
      if (bytes[i + j] !== needle.charCodeAt(j)) {
        match = false;
        break;
      }
    }
    if (match) return true;
  }
  return false;
}

function fourCC(tag: string): number {
  return (
    ((tag.charCodeAt(0) << 24) >>> 0) +
    ((tag.charCodeAt(1) << 16) >>> 0) +
    ((tag.charCodeAt(2) << 8) >>> 0) +
    (tag.charCodeAt(3) >>> 0)
  );
}

const BOX_FTYP = fourCC('ftyp');
const BOX_MDAT = fourCC('mdat');
const BOX_META = fourCC('meta');
const BOX_IPRP = fourCC('iprp');
const BOX_IPCO = fourCC('ipco');
const BOX_IINF = fourCC('iinf');
const BOX_INFE = fourCC('infe');
const BOX_IREF = fourCC('iref');
const BOX_DINF = fourCC('dinf');
const BOX_MOOV = fourCC('moov');
const BOX_TRAK = fourCC('trak');
const BOX_MDIA = fourCC('mdia');
const BOX_MINF = fourCC('minf');
const BOX_STBL = fourCC('stbl');
const BOX_EDTS = fourCC('edts');
const BOX_ISPE = fourCC('ispe');
const BOX_EXIF = fourCC('Exif');
const BOX_XML = fourCC('xml ');
const BOX_BXML = fourCC('bxml');
const BOX_UUID = fourCC('uuid');
const BOX_UDTA = fourCC('udta');
const BOX_COLR = fourCC('colr');
const COLR_PROF = fourCC('prof');
const COLR_RICC = fourCC('rICC');

const AVIF_MAX_BOXES = 2048;
const AVIF_MAX_DEPTH = 12;

const AVIF_PLAIN_CONTAINERS = new Set<number>([
  BOX_IPRP,
  BOX_IPCO,
  BOX_DINF,
  BOX_MOOV,
  BOX_TRAK,
  BOX_MDIA,
  BOX_MINF,
  BOX_STBL,
  BOX_EDTS,
]);

function inspectAvif(bytes: Uint8Array): {
  ok: true;
  width: number;
  height: number;
  hasExifOrXmp: boolean;
} | { ok: false; message: string } {
  let width = 0;
  let height = 0;
  let hasExifOrXmp = false;
  let sawFtyp = false;
  let boxesVisited = 0;
  let corruptReason: string | null = null;

  const walkRange = (start: number, end: number, depth: number): void => {
    if (corruptReason) return;
    if (depth > AVIF_MAX_DEPTH) {
      corruptReason = 'AVIF box nesting exceeds safe limit.';
      return;
    }

    let pos = start;
    while (pos < end) {
      if (end - pos < 8) {
        corruptReason = 'Truncated ISO BMFF box header in AVIF image.';
        return;
      }

      boxesVisited += 1;
      if (boxesVisited > AVIF_MAX_BOXES) {
        corruptReason = 'AVIF image exceeds maximum safe ISO BMFF box count.';
        return;
      }

      const rawSize = readUint32BE(bytes, pos);
      const boxType = readUint32BE(bytes, pos + 4);
      let headerSize = 8;
      let boxSize = rawSize;

      if (rawSize === 1) {
        if (end - pos < 16) {
          corruptReason = 'Truncated 64-bit ISO BMFF largesize box header in AVIF image.';
          return;
        }
        const hi = readUint32BE(bytes, pos + 8);
        const lo = readUint32BE(bytes, pos + 12);
        if (hi > 0x001fffff) {
          corruptReason = 'AVIF 64-bit box size exceeds safe integer range.';
          return;
        }
        boxSize = hi * 0x100000000 + lo;
        headerSize = 16;
      } else if (rawSize === 0) {
        boxSize = end - pos;
      }

      if (boxSize < headerSize || pos + boxSize > end) {
        corruptReason = 'Corrupt ISO BMFF box size in AVIF image.';
        return;
      }

      const payloadStart = pos + headerSize;
      const boxEnd = pos + boxSize;

      if (depth === 0 && pos === 0 && boxType !== BOX_FTYP) {
        corruptReason = 'AVIF image must begin with an ISO BMFF ftyp box.';
        return;
      }

      if (boxType === BOX_FTYP) {
        sawFtyp = true;
      } else if (boxType === BOX_MDAT) {
        // Never scan compressed AV1 bitstream bytes in `mdat` for metadata tags.
      } else if (boxType === BOX_ISPE) {
        // FullBox: 4-byte version+flags, 4-byte image_width, 4-byte image_height
        if (boxEnd - payloadStart < 12) {
          corruptReason = 'Truncated AVIF ispe box.';
          return;
        }
        const w = readUint32BE(bytes, payloadStart + 4);
        const h = readUint32BE(bytes, payloadStart + 8);
        if (w > 0 && h > 0) {
          width = Math.max(width, w);
          height = Math.max(height, h);
        }
      } else if (
        boxType === BOX_EXIF ||
        boxType === BOX_XML ||
        boxType === BOX_BXML ||
        boxType === BOX_UUID ||
        boxType === BOX_UDTA
      ) {
        hasExifOrXmp = true;
      } else if (boxType === BOX_COLR) {
        // Embedded ICC color profiles ('prof' / 'rICC') can carry unstripped metadata blobs.
        if (boxEnd - payloadStart >= 4) {
          const colourType = readUint32BE(bytes, payloadStart);
          if (colourType === COLR_PROF || colourType === COLR_RICC) {
            hasExifOrXmp = true;
          }
        }
      } else if (boxType === BOX_INFE) {
        if (
          containsAsciiNeedleInSlice(bytes, payloadStart, boxEnd, 'Exif') ||
          containsAsciiNeedleInSlice(bytes, payloadStart, boxEnd, 'mime') ||
          containsAsciiNeedleInSlice(bytes, payloadStart, boxEnd, 'application/rdf+xml') ||
          containsAsciiNeedleInSlice(bytes, payloadStart, boxEnd, 'http://ns.adobe.com/xap/1.0/') ||
          containsAsciiNeedleInSlice(bytes, payloadStart, boxEnd, 'x:xmpmeta')
        ) {
          hasExifOrXmp = true;
        }
      } else if (boxType === BOX_META || boxType === BOX_IREF) {
        // ISO BMFF `meta` and `iref` are FullBoxes (4-byte version + flags before child boxes).
        if (boxEnd - payloadStart < 4) {
          corruptReason =
            boxType === BOX_META ? 'Truncated AVIF meta box.' : 'Truncated AVIF iref box.';
          return;
        }
        walkRange(payloadStart + 4, boxEnd, depth + 1);
      } else if (boxType === BOX_IINF) {
        // ISO BMFF `iinf` is a FullBox: 4-byte version/flags + entry_count (2 bytes if v0, 4 bytes if >= v1).
        if (boxEnd - payloadStart < 6) {
          corruptReason = 'Truncated AVIF iinf box.';
          return;
        }
        const version = bytes[payloadStart];
        const childrenStart = payloadStart + 4 + (version === 0 ? 2 : 4);
        if (childrenStart > boxEnd) {
          corruptReason = 'Truncated AVIF iinf box.';
          return;
        }
        walkRange(childrenStart, boxEnd, depth + 1);
      } else if (AVIF_PLAIN_CONTAINERS.has(boxType)) {
        walkRange(payloadStart, boxEnd, depth + 1);
      } else if (
        // Defensive check on unknown non-mdat metadata boxes for embedded XMP XML payloads
        containsAsciiNeedleInSlice(bytes, payloadStart, boxEnd, 'application/rdf+xml') ||
        containsAsciiNeedleInSlice(bytes, payloadStart, boxEnd, 'http://ns.adobe.com/xap/1.0/') ||
        containsAsciiNeedleInSlice(bytes, payloadStart, boxEnd, 'x:xmpmeta')
      ) {
        hasExifOrXmp = true;
      }

      pos = boxEnd;
    }
  };

  walkRange(0, bytes.length, 0);

  if (corruptReason) {
    return { ok: false, message: corruptReason };
  }
  if (!sawFtyp || width <= 0 || height <= 0) {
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
          message:
            'AVIF image contains embedded EXIF or XMP metadata. Strip metadata before uploading or upload JPEG/PNG/WebP.',
        };
      }
      width = parsed.width;
      height = parsed.height;
    }

    if (sanitizedBytes.byteLength > input.maxBytes) {
      return {
        ok: false,
        code: 'OVERSIZED',
        message: `Sanitized image payload exceeds maximum allowed size (${input.maxBytes} bytes).`,
      };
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
