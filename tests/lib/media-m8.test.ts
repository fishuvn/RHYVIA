import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { AuthGuardProfile } from '@/lib/errors';
import { validateCloudflareR2Config } from '@/lib/media/config';
import { LocalSafeImageProcessor, sniffImageMimeType } from '@/lib/media/image-processor';
import {
  buildOpaqueMediaObjectKey,
  isValidOpaqueObjectKey,
  parseLegacySupabaseStorageUrl,
} from '@/lib/media/keys';
import { MediaProviderError, type MediaStorageProvider } from '@/lib/media/provider';
import { CloudflareR2Provider } from '@/lib/media/r2-provider';
import {
  MediaService,
  type MediaRepository,
  type MediaUsageQuotaSnapshot,
} from '@/lib/media/service';
import type {
  MediaDeletionOutboxRecord,
  MediaObjectRecord,
  MediaStorageScope,
  MediaVariantMap,
} from '@/lib/media/types';
import {
  buildPublicVariantMap,
  pickDisplayMediaUrl,
  resolvePublicVariantUrl,
} from '@/lib/media/variants';
import { executeAccountDeletion } from '@/lib/mobile/account-lifecycle';

const GOLDEN_FIXTURE = JSON.parse(
  fs.readFileSync(
    path.join(process.cwd(), 'tests/fixtures/m8-media-contract-golden.v1.json'),
    'utf8'
  )
);

function buildTestPng(width: number, height: number, includeTextAndExif = false): Uint8Array {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const makeChunk = (type: string, data: number[]) => {
    const len = data.length;
    return [
      (len >>> 24) & 0xff,
      (len >>> 16) & 0xff,
      (len >>> 8) & 0xff,
      len & 0xff,
      ...Array.from(type).map((c) => c.charCodeAt(0)),
      ...data,
      0,
      0,
      0,
      0, // dummy CRC for header-level test
    ];
  };
  const ihdr = [
    (width >>> 24) & 0xff,
    (width >>> 16) & 0xff,
    (width >>> 8) & 0xff,
    width & 0xff,
    (height >>> 24) & 0xff,
    (height >>> 16) & 0xff,
    (height >>> 8) & 0xff,
    height & 0xff,
    8,
    2,
    0,
    0,
    0,
  ];
  const chunks = [
    ...sig,
    ...makeChunk('IHDR', ihdr),
    ...(includeTextAndExif
      ? [
          ...makeChunk('eXIf', [0x4d, 0x4d, 0x00, 0x2a, 0x47, 0x50, 0x53]),
          ...makeChunk('tEXt', Array.from('GPS=35.6595,139.7004').map((c) => c.charCodeAt(0))),
        ]
      : []),
    ...makeChunk('IDAT', [0x78, 0x9c, 0x63, 0x00, 0x01]),
    ...makeChunk('IEND', []),
  ];
  return new Uint8Array(chunks);
}

function buildTestJpeg(width: number, height: number, options?: { withExifGps?: boolean; orientation?: number }): Uint8Array {
  const bytes: number[] = [0xff, 0xd8]; // SOI
  if (options?.withExifGps) {
    // Minimal EXIF APP1 segment containing TIFF header, orientation tag 0x0112, and GPS marker text
    const orientation = options.orientation ?? 6;
    const exifPayload = [
      0x45, 0x78, 0x69, 0x66, 0x00, 0x00, // "Exif\0\0"
      0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, // Big-endian TIFF + IFD0 offset 8
      0x00, 0x01, // 1 IFD entry
      0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, (orientation >>> 8) & 0xff, orientation & 0xff, 0x00, 0x00,
      0x47, 0x50, 0x53, 0x5f, 0x53, 0x45, 0x43, 0x52, 0x45, 0x54, // "GPS_SECRET"
    ];
    const segLen = exifPayload.length + 2;
    bytes.push(0xff, 0xe1, (segLen >>> 8) & 0xff, segLen & 0xff, ...exifPayload);
  }
  // SOF0 segment (baseline DCT)
  const sofPayload = [
    8, // precision
    (height >>> 8) & 0xff,
    height & 0xff,
    (width >>> 8) & 0xff,
    width & 0xff,
    3,
    1, 0x11, 0,
    2, 0x11, 1,
    3, 0x11, 1,
  ];
  const sofLen = sofPayload.length + 2;
  bytes.push(0xff, 0xc0, (sofLen >>> 8) & 0xff, sofLen & 0xff, ...sofPayload);
  // SOS + dummy entropy data + EOI
  bytes.push(0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0xaa, 0xbb, 0xff, 0xd9);
  return new Uint8Array(bytes);
}

function buildTestWebp(width: number, height: number, withExif = false): Uint8Array {
  const chunks: number[] = [];
  const pushChunk = (fourCC: string, payload: number[]) => {
    const len = payload.length;
    chunks.push(
      ...Array.from(fourCC).map((c) => c.charCodeAt(0)),
      len & 0xff,
      (len >>> 8) & 0xff,
      (len >>> 16) & 0xff,
      (len >>> 24) & 0xff,
      ...payload,
      ...(len % 2 === 1 ? [0] : [])
    );
  };

  const wMinus1 = width - 1;
  const hMinus1 = height - 1;
  pushChunk('VP8X', [
    withExif ? 0x08 : 0x00,
    0,
    0,
    0,
    wMinus1 & 0xff,
    (wMinus1 >>> 8) & 0xff,
    (wMinus1 >>> 16) & 0xff,
    hMinus1 & 0xff,
    (hMinus1 >>> 8) & 0xff,
    (hMinus1 >>> 16) & 0xff,
  ]);
  pushChunk('VP8 ', [0x01, 0x02, 0x03, 0x04]);
  if (withExif) {
    pushChunk('EXIF', Array.from('GPS_WEBP_TAG').map((c) => c.charCodeAt(0)));
  }

  const riffSize = 4 + chunks.length;
  return new Uint8Array([
    0x52, 0x49, 0x46, 0x46,
    riffSize & 0xff,
    (riffSize >>> 8) & 0xff,
    (riffSize >>> 16) & 0xff,
    (riffSize >>> 24) & 0xff,
    0x57, 0x45, 0x42, 0x50,
    ...chunks,
  ]);
}

class InMemoryMediaRepo implements MediaRepository {
  records = new Map<string, MediaObjectRecord>();
  outbox = new Map<string, MediaDeletionOutboxRecord>();
  quotaOverride: MediaUsageQuotaSnapshot | null = null;

  async findById(mediaId: string): Promise<MediaObjectRecord | null> {
    return this.records.get(mediaId) ?? null;
  }

  async findByOwnerAndClientRequestId(
    ownerId: string,
    clientRequestId: string
  ): Promise<MediaObjectRecord | null> {
    for (const r of this.records.values()) {
      if (r.ownerId === ownerId && r.clientRequestId === clientRequestId) return r;
    }
    return null;
  }

  async getUserQuotaUsage(ownerId: string): Promise<MediaUsageQuotaSnapshot> {
    if (this.quotaOverride) return this.quotaOverride;
    let activeObjectCount = 0;
    let activeTotalBytes = 0;
    for (const r of this.records.values()) {
      if (r.ownerId === ownerId && ['pending_upload', 'processing', 'ready'].includes(r.status)) {
        activeObjectCount += 1;
        activeTotalBytes += r.byteSize ?? r.expectedByteSize;
      }
    }
    return { activeObjectCount, activeTotalBytes, recentAuthorizations: activeObjectCount };
  }

  async createPendingMedia(input: Parameters<MediaRepository['createPendingMedia']>[0]): Promise<MediaObjectRecord> {
    const nowIso = new Date().toISOString();
    const rec: MediaObjectRecord = {
      id: input.id,
      ownerId: input.ownerId,
      provider: input.provider,
      bucket: input.bucket,
      objectKey: input.objectKey,
      purpose: input.purpose,
      visibility: input.visibility,
      mimeType: input.mimeType,
      expectedByteSize: input.expectedByteSize,
      byteSize: null,
      width: null,
      height: null,
      orientation: null,
      sha256Checksum: null,
      exifStripped: false,
      variants: {},
      status: 'pending_upload',
      deletionStatus: 'active',
      clientRequestId: input.clientRequestId,
      entityType: input.entityType,
      entityId: input.entityId,
      uploadExpiresAt: input.uploadExpiresAt,
      finalizedAt: null,
      deletedAt: null,
      failureCode: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    this.records.set(rec.id, rec);
    return rec;
  }

  async markProcessing(mediaId: string): Promise<boolean> {
    const rec = this.records.get(mediaId);
    if (!rec || rec.status !== 'pending_upload') return false;
    rec.status = 'processing';
    return true;
  }

  async markReady(input: Parameters<MediaRepository['markReady']>[0]): Promise<MediaObjectRecord> {
    const rec = this.records.get(input.mediaId)!;
    Object.assign(rec, {
      status: 'ready',
      deletionStatus: 'active',
      byteSize: input.byteSize,
      width: input.width,
      height: input.height,
      orientation: input.orientation,
      sha256Checksum: input.sha256Checksum,
      exifStripped: input.exifStripped,
      variants: input.variants,
      finalizedAt: input.finalizedAt,
      failureCode: null,
    });
    return rec;
  }

  async markFailed(mediaId: string, failureCode: string): Promise<void> {
    const rec = this.records.get(mediaId);
    if (rec) {
      rec.status = 'failed';
      rec.failureCode = failureCode;
    }
  }

  async markDeleted(mediaId: string, deletedAt: string): Promise<void> {
    const rec = this.records.get(mediaId);
    if (rec) {
      rec.status = 'deleted';
      rec.deletionStatus = 'deleted';
      rec.deletedAt = deletedAt;
    }
  }

  async markPendingDeleteAndEnqueue(
    input: Parameters<MediaRepository['markPendingDeleteAndEnqueue']>[0]
  ): Promise<void> {
    const rec = this.records.get(input.mediaId);
    if (rec && rec.deletionStatus !== 'deleted') {
      rec.status = 'pending_delete';
      rec.deletionStatus = 'queued';
    }
    const id = `job-${this.outbox.size + 1}`;
    this.outbox.set(id, {
      id,
      mediaObjectId: input.mediaId,
      provider: input.provider,
      bucket: input.bucket,
      objectKey: input.objectKey,
      reason: input.reason,
      status: 'pending',
      attempts: 0,
      maxAttempts: 3,
      nextAttemptAt: new Date(0).toISOString(),
      leaseExpiresAt: null,
      lastErrorCode: input.lastErrorCode ?? null,
    });
  }

  async claimDeletionJobs(
    limit: number,
    _leaseSeconds: number,
    scope: MediaStorageScope
  ): Promise<MediaDeletionOutboxRecord[]> {
    const claimed: MediaDeletionOutboxRecord[] = [];
    for (const job of this.outbox.values()) {
      if (
        job.status === 'pending' &&
        job.provider === scope.provider &&
        scope.buckets.includes(job.bucket) &&
        claimed.length < limit
      ) {
        job.status = 'processing';
        job.attempts += 1;
        claimed.push(job);
      }
    }
    return claimed;
  }

  async completeDeletionJob(jobId: string, succeeded: boolean, errorCode?: string | null): Promise<void> {
    const job = this.outbox.get(jobId);
    if (!job) return;
    if (succeeded) {
      job.status = 'completed';
      if (job.mediaObjectId) await this.markDeleted(job.mediaObjectId, new Date().toISOString());
    } else if (job.attempts >= job.maxAttempts) {
      job.status = 'dead_letter';
      job.lastErrorCode = errorCode ?? 'DELETE_FAILED';
      if (job.mediaObjectId) {
        const rec = this.records.get(job.mediaObjectId);
        if (rec) rec.deletionStatus = 'failed';
      }
    } else {
      job.status = 'pending';
      job.lastErrorCode = errorCode ?? 'DELETE_FAILED';
    }
  }

  async listExpiredPendingUploads(
    nowIso: string,
    limit: number,
    scope: MediaStorageScope
  ): Promise<MediaObjectRecord[]> {
    return [...this.records.values()]
      .filter(
        (r) =>
          r.status === 'pending_upload' &&
          r.uploadExpiresAt <= nowIso &&
          r.provider === scope.provider &&
          scope.buckets.includes(r.bucket)
      )
      .slice(0, limit);
  }
}

class InMemoryStorageProvider implements MediaStorageProvider {
  readonly providerName = 'cloudflare_r2' as const;
  readonly bucket = 'rhyvia-media-staging';
  objects = new Map<string, { bytes: Uint8Array; contentType: string; cacheControl?: string }>();
  failNextDelete = false;

  async createPresignedUpload(input: Parameters<MediaStorageProvider['createPresignedUpload']>[0]) {
    const now = input.now ?? new Date();
    return {
      method: 'PUT' as const,
      url: `https://example-account.r2.cloudflarestorage.com/${this.bucket}/${input.objectKey}?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Expires=${input.expiresInSeconds}`,
      headers: { 'Content-Type': input.contentType },
      expiresAt: new Date(now.getTime() + input.expiresInSeconds * 1000).toISOString(),
    };
  }

  async createPresignedDownload(input: Parameters<MediaStorageProvider['createPresignedDownload']>[0]) {
    const now = input.now ?? new Date();
    return {
      url: `https://example-account.r2.cloudflarestorage.com/${this.bucket}/${input.objectKey}?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Expires=${input.expiresInSeconds}`,
      expiresAt: new Date(now.getTime() + input.expiresInSeconds * 1000).toISOString(),
    };
  }

  async headObject(objectKey: string) {
    const obj = this.objects.get(objectKey);
    if (!obj) return null;
    return { contentLength: obj.bytes.byteLength, contentType: obj.contentType, etag: '"mock-etag"' };
  }

  async getObjectBytes(objectKey: string, maxBytes: number) {
    const obj = this.objects.get(objectKey);
    if (!obj) return null;
    if (obj.bytes.byteLength > maxBytes) {
      throw new MediaProviderError('PAYLOAD_TOO_LARGE', 'Too large', { retryable: false, httpStatus: 413 });
    }
    return obj.bytes;
  }

  async putObject(input: Parameters<MediaStorageProvider['putObject']>[0]) {
    this.objects.set(input.objectKey, {
      bytes: input.body,
      contentType: input.contentType,
      cacheControl: input.cacheControl,
    });
    return { etag: '"mock-etag"', byteSize: input.body.byteLength };
  }

  async deleteObject(objectKey: string) {
    if (this.failNextDelete) {
      this.failNextDelete = false;
      throw new MediaProviderError('NETWORK_ERROR', 'Transient R2 outage', { retryable: true, httpStatus: 503 });
    }
    const existed = this.objects.delete(objectKey);
    return { deleted: true, alreadyMissing: !existed };
  }
}

const USER_A: AuthGuardProfile = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  role: 'user',
  is_banned: false,
};
const USER_B: AuthGuardProfile = {
  id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  role: 'user',
  is_banned: false,
};
const MOD_USER: AuthGuardProfile = {
  id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  role: 'moderator',
  is_banned: false,
};
const BANNED_USER: AuthGuardProfile = {
  id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  role: 'user',
  is_banned: true,
};

describe('M8 Media Config, Opaque Keys, SSRF & Variant Policy', () => {
  it('fails closed with exact missing env vars when R2 config is absent (no silent fallback)', () => {
    const res = validateCloudflareR2Config({});
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.missing).toEqual([
        'CLOUDFLARE_R2_ACCOUNT_ID',
        'CLOUDFLARE_R2_BUCKET',
        'CLOUDFLARE_R2_PRIVATE_BUCKET',
        'CLOUDFLARE_R2_ACCESS_KEY_ID',
        'CLOUDFLARE_R2_SECRET_ACCESS_KEY',
      ]);
    }
  });

  it('rejects private/SSRF public media origins and credentialed endpoints', () => {
    const res = validateCloudflareR2Config({
      CLOUDFLARE_R2_ACCOUNT_ID: 'acc123',
      CLOUDFLARE_R2_BUCKET: 'rhyvia-media-staging',
      CLOUDFLARE_R2_PRIVATE_BUCKET: 'rhyvia-media-private-staging',
      CLOUDFLARE_R2_ACCESS_KEY_ID: 'ak',
      CLOUDFLARE_R2_SECRET_ACCESS_KEY: 'sk',
      CLOUDFLARE_R2_PUBLIC_BASE_URL: 'https://169.254.169.254',
    });
    expect(res.ok).toBe(false);

    const credEndpoint = validateCloudflareR2Config({
      CLOUDFLARE_R2_ACCOUNT_ID: 'acc123',
      CLOUDFLARE_R2_BUCKET: 'rhyvia-media-staging',
      CLOUDFLARE_R2_PRIVATE_BUCKET: 'rhyvia-media-private-staging',
      CLOUDFLARE_R2_ACCESS_KEY_ID: 'ak',
      CLOUDFLARE_R2_SECRET_ACCESS_KEY: 'sk',
      CLOUDFLARE_R2_ENDPOINT: 'https://user:pass@evil.example.com',
    });
    expect(credEndpoint.ok).toBe(false);
  });

  it('builds deterministic PII-free opaque keys and rejects path traversal / arbitrary client paths', () => {
    const key = buildOpaqueMediaObjectKey({
      purpose: 'venue_photo',
      mediaId: '33333333-3333-4333-8333-333333333333',
      mimeType: 'image/webp',
      now: new Date('2026-12-02T14:00:00.000Z'),
    });
    expect(key).toBe('m/vp/2026/12/33333333-3333-4333-8333-333333333333/src.webp');
    expect(isValidOpaqueObjectKey(key)).toBe(true);

    for (const bad of [
      '../etc/passwd',
      '/m/vp/2026/12/33333333-3333-4333-8333-333333333333/src.webp',
      'm/vp/2026/12/33333333-3333-4333-8333-333333333333/../../secret.jpg',
      'users/alice@example.com/photo.jpg',
      'm/vp/2026/12/33333333-3333-4333-8333-333333333333/src.svg',
      'm/vp/2026/12/33333333-3333-4333-8333-333333333333/src.webp?token=1',
    ]) {
      expect(isValidOpaqueObjectKey(bad), `Should reject ${bad}`).toBe(false);
    }
  });

  it('parses legacy Supabase Storage URLs strictly on matching project origin only', () => {
    expect(
      parseLegacySupabaseStorageUrl(
        'https://dfngybicrsbgbdwcefin.supabase.co/storage/v1/object/public/venue-media/uid123/abc.jpg',
        'https://dfngybicrsbgbdwcefin.supabase.co'
      )
    ).toEqual({ bucket: 'venue-media', objectPath: 'uid123/abc.jpg' });

    // Reject foreign origin & traversal
    expect(
      parseLegacySupabaseStorageUrl(
        'https://evil.example.com/storage/v1/object/public/venue-media/uid123/abc.jpg',
        'https://dfngybicrsbgbdwcefin.supabase.co'
      )
    ).toBeNull();
    expect(
      parseLegacySupabaseStorageUrl(
        'https://dfngybicrsbgbdwcefin.supabase.co/storage/v1/object/public/venue-media/uid123/../other.jpg',
        'https://dfngybicrsbgbdwcefin.supabase.co'
      )
    ).toBeNull();
  });

  it('enforces approved variant policy, fit=scale-down, and never generates public URLs for private media', () => {
    const vpVariants = buildPublicVariantMap({
      objectKey: 'm/vp/2026/12/33333333-3333-4333-8333-333333333333/src.webp',
      purpose: 'venue_photo',
      visibility: 'public',
      publicBaseUrl: 'https://media-staging.rhyvia.app',
      imagesTransformEnabled: true,
      imagesTransformBaseUrl: 'https://media-staging.rhyvia.app',
    });
    expect(Object.keys(vpVariants).sort()).toEqual(['card', 'detail', 'thumb']);
    expect(vpVariants.card).toContain('width=640,height=640,fit=scale-down,format=auto');
    expect(vpVariants.card).toContain('metadata=none');

    // Avatar only generates thumb + card (never 1600px detail)
    const avVariants = buildPublicVariantMap({
      objectKey: 'm/av/2026/12/33333333-3333-4333-8333-333333333333/src.webp',
      purpose: 'avatar',
      visibility: 'public',
      publicBaseUrl: 'https://media-staging.rhyvia.app',
      imagesTransformEnabled: true,
      imagesTransformBaseUrl: 'https://media-staging.rhyvia.app',
    });
    expect(Object.keys(avVariants).sort()).toEqual(['card', 'thumb']);
    expect(avVariants.detail).toBeUndefined();

    // Private report_media must NEVER resolve public URLs
    expect(
      resolvePublicVariantUrl(
        {
          objectKey: 'm/rm/2026/12/33333333-3333-4333-8333-333333333333/src.jpg',
          purpose: 'report_media',
          visibility: 'private',
          publicBaseUrl: 'https://media-staging.rhyvia.app',
          imagesTransformEnabled: true,
          imagesTransformBaseUrl: 'https://media-staging.rhyvia.app',
        },
        'card'
      )
    ).toBeNull();

    expect(
      pickDisplayMediaUrl({
        variants: avVariants as MediaVariantMap,
        fallbackUrl: 'https://media-staging.rhyvia.app/fallback.webp',
        preferred: 'thumb',
      })
    ).toBe(avVariants.thumb);
  });
});

describe('M8 Pure-TS Image Validation, EXIF/GPS Stripping & Decompression Bomb Protection', () => {
  const processor = new LocalSafeImageProcessor();

  it('strips EXIF/GPS metadata from JPEG and normalizes rotated orientation dimensions', async () => {
    const rawJpeg = buildTestJpeg(1600, 1200, { withExifGps: true, orientation: 6 });
    expect(new TextDecoder().decode(rawJpeg)).toContain('GPS_SECRET');

    const res = await processor.processImage({
      bytes: rawJpeg,
      claimedMimeType: 'image/jpeg',
      maxBytes: 8 * 1024 * 1024,
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data.exifStripped).toBe(true);
      expect(res.data.metadataRemoved).toBe(true);
      expect(res.data.orientation).toBe(6);
      // Orientation 6 swaps reported display width & height
      expect(res.data.width).toBe(1200);
      expect(res.data.height).toBe(1600);
      expect(new TextDecoder().decode(res.data.sanitizedBytes)).not.toContain('GPS_SECRET');
      expect(res.data.sha256Checksum).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it('strips eXIf and tEXt metadata chunks from PNG and EXIF chunks from WebP', async () => {
    const rawPng = buildTestPng(800, 600, true);
    expect(new TextDecoder().decode(rawPng)).toContain('GPS=35.6595');
    const pngRes = await processor.processImage({
      bytes: rawPng,
      claimedMimeType: 'image/png',
      maxBytes: 8 * 1024 * 1024,
    });
    expect(pngRes.ok).toBe(true);
    if (pngRes.ok) {
      expect(pngRes.data.metadataRemoved).toBe(true);
      expect(new TextDecoder().decode(pngRes.data.sanitizedBytes)).not.toContain('GPS=35.6595');
    }

    const rawWebp = buildTestWebp(1000, 750, true);
    expect(new TextDecoder().decode(rawWebp)).toContain('GPS_WEBP_TAG');
    const webpRes = await processor.processImage({
      bytes: rawWebp,
      claimedMimeType: 'image/webp',
      maxBytes: 8 * 1024 * 1024,
    });
    expect(webpRes.ok).toBe(true);
    if (webpRes.ok) {
      expect(webpRes.data.metadataRemoved).toBe(true);
      expect(new TextDecoder().decode(webpRes.data.sanitizedBytes)).not.toContain('GPS_WEBP_TAG');
    }
  });

  it('rejects MIME spoofing, SVG/HTML payloads, and >25MP decompression bombs', async () => {
    const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    expect(sniffImageMimeType(svgBytes)).toBeNull();
    const svgRes = await processor.processImage({
      bytes: svgBytes,
      claimedMimeType: 'image/png',
      maxBytes: 8 * 1024 * 1024,
    });
    expect(svgRes.ok).toBe(false);

    // Claim JPEG while uploading PNG bytes -> MIME_MISMATCH
    const mismatchRes = await processor.processImage({
      bytes: buildTestPng(400, 400),
      claimedMimeType: 'image/jpeg',
      maxBytes: 8 * 1024 * 1024,
    });
    expect(mismatchRes.ok).toBe(false);
    if (!mismatchRes.ok) expect(mismatchRes.code).toBe('MIME_MISMATCH');

    // 6000x6000 = 36,000,000 pixels > 25,000,000 -> DECOMPRESSION_BOMB
    const bombRes = await processor.processImage({
      bytes: buildTestPng(6000, 6000),
      claimedMimeType: 'image/png',
      maxBytes: 8 * 1024 * 1024,
    });
    expect(bombRes.ok).toBe(false);
    if (!bombRes.ok) expect(bombRes.code).toBe('DECOMPRESSION_BOMB');

    // AVIF with trailing 12-byte Exif box must fail closed (UNSTRIPPED_METADATA)
    const u32 = (n: number) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
    const ascii = (s: string) => Array.from(s).map((c) => c.charCodeAt(0));
    const avifWithTrailingExif = new Uint8Array([
      ...u32(20), ...ascii('ftyp'), ...ascii('avif'), ...u32(0), ...ascii('mif1'),
      ...u32(20), ...ascii('ispe'), ...u32(0), ...u32(400), ...u32(400),
      ...u32(12), ...ascii('Exif'), ...u32(0),
    ]);
    const avifRes = await processor.processImage({
      bytes: avifWithTrailingExif,
      claimedMimeType: 'image/avif',
      maxBytes: 8 * 1024 * 1024,
    });
    expect(avifRes.ok).toBe(false);
    if (!avifRes.ok) expect(avifRes.code).toBe('UNSTRIPPED_METADATA');
  });
});

describe('M8 Cloudflare R2 SigV4 Adapter (Mocked Fetch, Zero Live Calls)', () => {
  it('generates SigV4 presigned PUT/GET URLs and retries bounded 503s without logging secrets', async () => {
    const logSpy = vi.fn();
    let calls = 0;
    const mockFetch: typeof fetch = async () => {
      calls += 1;
      if (calls === 1) return new Response('unavailable', { status: 503 });
      return new Response(null, { status: 204 });
    };

    const provider = new CloudflareR2Provider(
      {
        provider: 'cloudflare_r2',
        accountId: 'acc123',
        bucket: 'rhyvia-media-staging',
        privateBucket: 'rhyvia-media-private-staging',
        accessKeyId: 'TEST_KEY_ID',
        secretAccessKey: 'SUPER_SECRET_NEVER_LOG',
        endpoint: 'https://acc123.r2.cloudflarestorage.com',
        publicBaseUrl: 'https://media-staging.rhyvia.app',
        imagesTransformEnabled: true,
        imagesTransformBaseUrl: 'https://media-staging.rhyvia.app',
        uploadTtlSeconds: 300,
        signedReadTtlSeconds: 300,
        requestTimeoutMs: 2000,
        maxRetries: 2,
      },
      { fetchImpl: mockFetch, sleepImpl: async () => {}, logger: logSpy }
    );

    const key = 'm/vp/2026/12/33333333-3333-4333-8333-333333333333/src.webp';
    const grant = await provider.createPresignedUpload({
      objectKey: key,
      contentType: 'image/webp',
      contentLength: 1024,
      expiresInSeconds: 300,
      now: new Date('2026-12-02T14:00:00.000Z'),
    });
    expect(grant.url).toContain('X-Amz-Algorithm=AWS4-HMAC-SHA256');
    expect(grant.url).toContain('X-Amz-Signature=');
    expect(grant.url).not.toContain('SUPER_SECRET_NEVER_LOG');

    // Presigned GET with response-cache-control must sort uppercase X-Amz-* BEFORE lowercase response-* (ASCII SigV4 order)
    const dlGrant = await provider.createPresignedDownload({
      objectKey: key,
      expiresInSeconds: 300,
      responseCacheControl: 'private, no-store, max-age=0',
      now: new Date('2026-12-02T14:00:00.000Z'),
    });
    expect(dlGrant.url.indexOf('X-Amz-Algorithm=')).toBeLessThan(
      dlGrant.url.indexOf('response-cache-control=')
    );

    const del = await provider.deleteObject(key);
    expect(del).toEqual({ deleted: true, alreadyMissing: false });
    expect(calls).toBe(2);
    expect(JSON.stringify(logSpy.mock.calls)).not.toContain('SUPER_SECRET_NEVER_LOG');
  });
});

describe('M8 MediaService Lifecycle & Shared Golden Contract Parity', () => {
  function createHarness(nowDate = new Date('2026-12-02T14:00:00.000Z')) {
    let currentTime = nowDate;
    const repo = new InMemoryMediaRepo();
    const provider = new InMemoryStorageProvider();
    const service = new MediaService({
      repository: repo,
      provider,
      delivery: {
        publicBaseUrl: 'https://media-staging.rhyvia.app',
        imagesTransformEnabled: true,
        imagesTransformBaseUrl: 'https://media-staging.rhyvia.app',
        uploadTtlSeconds: 300,
        signedReadTtlSeconds: 300,
      },
      now: () => currentTime,
      generateId: () => '33333333-3333-4333-8333-333333333333',
    });
    return {
      repo,
      provider,
      service,
      setTime: (d: Date) => {
        currentTime = d;
      },
    };
  }

  it('satisfies golden cases: upload_authorization_success, completion_success, duplicate_completion, deletion_success', async () => {
    const { service, provider } = createHarness();
    const authReq = GOLDEN_FIXTURE.cases.upload_authorization_success.request;

    const authRes = await service.authorizeUpload(USER_A, authReq);
    expect(authRes.ok).toBe(true);
    expect(authRes.httpStatus).toBe(GOLDEN_FIXTURE.cases.upload_authorization_success.httpStatus);
    if (!authRes.ok) return;
    expect(authRes.data.objectKey).toBe(
      GOLDEN_FIXTURE.cases.upload_authorization_success.response.objectKey
    );

    // Simulate client PUT to presigned URL with WebP containing EXIF
    const rawWebp = buildTestWebp(1600, 1200, true);
    await provider.putObject({
      objectKey: authRes.data.objectKey,
      body: rawWebp,
      contentType: 'image/webp',
      cacheControl: 'public, max-age=31536000, immutable',
    });

    // Complete upload
    const completeRes = await service.completeUpload(USER_A, authRes.data.mediaId);
    expect(completeRes.ok).toBe(true);
    expect(completeRes.httpStatus).toBe(GOLDEN_FIXTURE.cases.completion_success.httpStatus);
    if (!completeRes.ok) return;
    expect(completeRes.data.exifStripped).toBe(true);
    expect(completeRes.data.idempotentReplay).toBe(false);
    expect(completeRes.data.variants).toEqual(
      GOLDEN_FIXTURE.cases.completion_success.response.variants
    );

    // Duplicate completion -> idempotent replay
    const dupRes = await service.completeUpload(USER_A, authRes.data.mediaId);
    expect(dupRes.ok).toBe(true);
    if (dupRes.ok) {
      expect(dupRes.data.idempotentReplay).toBe(true);
    }

    // Delete success
    const delRes = await service.deleteMedia(USER_A, authRes.data.mediaId);
    expect(delRes.ok).toBe(true);
    expect(delRes.httpStatus).toBe(GOLDEN_FIXTURE.cases.deletion_success.httpStatus);
    if (delRes.ok) {
      expect(delRes.data.deletionStatus).toBe('deleted');
    }
    expect(provider.objects.has(authRes.data.objectKey)).toBe(false);

    // Idempotent second delete
    const delAgain = await service.deleteMedia(USER_A, authRes.data.mediaId);
    expect(delAgain.ok).toBe(true);
    if (delAgain.ok) {
      expect(delAgain.data.idempotentReplay).toBe(true);
    }
  });

  it('satisfies golden cases: validation_failure, ownership_failure, expired_upload, missing_object, banned user', async () => {
    const { service } = createHarness();

    // Banned user blocked
    const banned = await service.authorizeUpload(BANNED_USER, {
      purpose: 'venue_photo',
      mimeType: 'image/webp',
      byteSize: 1024,
      clientRequestId: '11111111-1111-4111-8111-111111111111',
    });
    expect(banned.ok).toBe(false);
    if (!banned.ok) expect(banned.error.code).toBe('SUSPENDED');

    // Validation failure (unsupported MIME)
    const badMime = await service.authorizeUpload(USER_A, {
      purpose: 'venue_photo',
      mimeType: 'image/svg+xml',
      byteSize: 1024,
      clientRequestId: '11111111-1111-4111-8111-111111111111',
    });
    expect(badMime.ok).toBe(false);
    expect(badMime.httpStatus).toBe(GOLDEN_FIXTURE.cases.validation_failure.httpStatus);

    // Authorize valid upload for USER_A
    const authRes = await service.authorizeUpload(USER_A, {
      purpose: 'venue_photo',
      mimeType: 'image/webp',
      byteSize: 1024,
      clientRequestId: '11111111-1111-4111-8111-111111111111',
    });
    expect(authRes.ok).toBe(true);
    if (!authRes.ok) return;

    // Cross-user completion rejected (ownership_failure)
    const crossUser = await service.completeUpload(USER_B, authRes.data.mediaId);
    expect(crossUser.ok).toBe(false);
    expect(crossUser.httpStatus).toBe(GOLDEN_FIXTURE.cases.ownership_failure.httpStatus);
    if (!crossUser.ok) expect(crossUser.error.code).toBe('FORBIDDEN');

    // Missing object on complete -> 404 NOT_FOUND
    const missing = await service.completeUpload(USER_A, authRes.data.mediaId);
    expect(missing.ok).toBe(false);
    expect(missing.httpStatus).toBe(GOLDEN_FIXTURE.cases.missing_object.completeHttpStatus);

    // Expired upload authorization -> 410 UPLOAD_EXPIRED + queued orphan sweep
    const h2 = createHarness();
    const auth2 = await h2.service.authorizeUpload(USER_A, {
      purpose: 'avatar',
      mimeType: 'image/png',
      byteSize: 2048,
      clientRequestId: '22222222-2222-4222-8222-222222222222',
    });
    expect(auth2.ok).toBe(true);
    if (!auth2.ok) return;
    h2.setTime(new Date('2026-12-02T14:10:00.000Z')); // past 300s expiry
    const expiredRes = await h2.service.completeUpload(USER_A, auth2.data.mediaId);
    expect(expiredRes.ok).toBe(false);
    expect(expiredRes.httpStatus).toBe(GOLDEN_FIXTURE.cases.expired_upload_authorization.httpStatus);
    if (!expiredRes.ok) expect(expiredRes.error.code).toBe('UPLOAD_EXPIRED');
    expect(h2.repo.outbox.size).toBe(1);
  });

  it('satisfies golden cases: deletion_retry (202 queued) + outbox drain + orphan sweep + private_media_access_denial', async () => {
    const { service, provider, repo } = createHarness();

    // Private report media flow
    const auth = await service.authorizeUpload(USER_A, {
      purpose: 'report_media',
      mimeType: 'image/png',
      byteSize: 4096,
      clientRequestId: '44444444-4444-4444-8444-444444444444',
    });
    expect(auth.ok).toBe(true);
    if (!auth.ok) return;
    expect(auth.data.visibility).toBe('private');

    await provider.putObject({
      objectKey: auth.data.objectKey,
      body: buildTestPng(640, 480),
      contentType: 'image/png',
      cacheControl: 'private, no-store',
    });
    const completed = await service.completeUpload(USER_A, auth.data.mediaId);
    expect(completed.ok).toBe(true);
    if (completed.ok) {
      expect(completed.data.variants).toEqual({});
      expect(completed.data.expiresAt).toBeDefined();
    }

    // Private access denied to anonymous & other users
    const anonResolve = await service.resolveMediaUrl(null, auth.data.mediaId, 'card');
    expect(anonResolve.ok).toBe(false);
    expect(anonResolve.httpStatus).toBe(
      GOLDEN_FIXTURE.cases.private_media_access_denial.httpStatus
    );

    const otherResolve = await service.resolveMediaUrl(USER_B, auth.data.mediaId, 'card');
    expect(otherResolve.ok).toBe(false);
    expect(otherResolve.httpStatus).toBe(403);

    // Owner and moderator receive short-lived signed URL with private no-store cache-control
    const ownerResolve = await service.resolveMediaUrl(USER_A, auth.data.mediaId, 'card');
    expect(ownerResolve.ok).toBe(true);
    if (ownerResolve.ok) {
      expect(ownerResolve.data.expiresAt).toBeDefined();
      expect(ownerResolve.data.cacheControl).toContain('no-store');
    }
    const modResolve = await service.resolveMediaUrl(MOD_USER, auth.data.mediaId, 'card');
    expect(modResolve.ok).toBe(true);

    // Transient provider failure during delete -> 202 queued (NEVER claims 'deleted')
    provider.failNextDelete = true;
    const retryDel = await service.deleteMedia(USER_A, auth.data.mediaId);
    expect(retryDel.ok).toBe(true);
    expect(retryDel.httpStatus).toBe(GOLDEN_FIXTURE.cases.deletion_retry.httpStatus);
    if (retryDel.ok) {
      expect(retryDel.data.deletionStatus).toBe('queued');
      expect(retryDel.data.retryable).toBe(true);
    }
    expect(repo.outbox.size).toBe(1);

    // Drain outbox -> deletes object and marks media_objects deleted
    const drained = await service.processDeletionOutboxBatch(10, 60);
    expect(drained).toEqual({ claimed: 1, completed: 1, retried: 0 });
    expect((await repo.findById(auth.data.mediaId))?.deletionStatus).toBe('deleted');

    // Sweep expired pending upload
    const hSweep = createHarness();
    await hSweep.service.authorizeUpload(USER_A, {
      purpose: 'venue_photo',
      mimeType: 'image/jpeg',
      byteSize: 2048,
      clientRequestId: '55555555-5555-4555-8555-555555555555',
    });
    hSweep.setTime(new Date('2026-12-02T14:20:00.000Z'));
    expect(await hSweep.service.sweepExpiredPendingUploads(10)).toEqual({ swept: 1 });
    expect(hSweep.repo.outbox.size).toBe(1);
  });

  it('enqueues owned M8 media deletions and clears dangling DB refs during account-delete', async () => {
    const enqueueSpy = vi.fn().mockResolvedValue({ queuedCount: 2 });
    const clearRefsSpy = vi.fn().mockResolvedValue(undefined);
    const outcome = await executeAccountDeletion(
      {
        getProfileRole: async () => ({ role: 'user', is_banned: false }),
        countOtherActiveAdmins: async () => 1,
        listUserStoragePaths: async () => [],
        removeStoragePaths: async () => ({ failedPaths: [] }),
        enqueueOwnedMediaDeletions: enqueueSpy,
        clearDanglingMediaReferences: clearRefsSpy,
        deleteUserPushTokens: async () => {},
        deleteAuthUser: async () => ({ deleted: true, alreadyGone: false }),
      },
      { id: USER_A.id, email: 'user@example.com' },
      { confirmation: 'DELETE' }
    );
    expect(outcome.ok).toBe(true);
    expect(enqueueSpy).toHaveBeenCalledWith(USER_A.id);
    expect(clearRefsSpy).toHaveBeenCalledWith(USER_A.id);
  });

  it('routes public venue/avatar media to public bucket and private report_media strictly to private bucket', async () => {
    const repo = new InMemoryMediaRepo();
    const publicProvider = new InMemoryStorageProvider();
    const privateProvider = new InMemoryStorageProvider();
    Object.defineProperty(privateProvider, 'bucket', { value: 'rhyvia-media-private-staging' });

    const service = new MediaService({
      repository: repo,
      provider: publicProvider,
      privateProvider,
      delivery: {
        publicBaseUrl: 'https://pub-example.r2.dev',
        imagesTransformEnabled: false,
        imagesTransformBaseUrl: null,
        uploadTtlSeconds: 300,
        signedReadTtlSeconds: 300,
      },
      now: () => new Date('2026-12-02T15:00:00.000Z'),
    });

    const pubAuth = await service.authorizeUpload(USER_A, {
      purpose: 'venue_photo',
      mimeType: 'image/png',
      byteSize: 2048,
      clientRequestId: '66666666-6666-4666-8666-666666666666',
    });
    expect(pubAuth.ok).toBe(true);
    if (pubAuth.ok) {
      expect(pubAuth.data.upload.url).toContain('/rhyvia-media-staging/');
      expect((await repo.findById(pubAuth.data.mediaId))?.bucket).toBe('rhyvia-media-staging');
    }

    const privAuth = await service.authorizeUpload(USER_A, {
      purpose: 'report_media',
      mimeType: 'image/png',
      byteSize: 2048,
      clientRequestId: '77777777-7777-4777-8777-777777777777',
    });
    expect(privAuth.ok).toBe(true);
    if (!privAuth.ok) return;
    expect(privAuth.data.visibility).toBe('private');
    expect(privAuth.data.upload.url).toContain('/rhyvia-media-private-staging/');
    expect((await repo.findById(privAuth.data.mediaId))?.bucket).toBe('rhyvia-media-private-staging');

    await privateProvider.putObject({
      objectKey: privAuth.data.objectKey,
      body: buildTestPng(320, 240),
      contentType: 'image/png',
      cacheControl: 'private, no-store',
    });
    const completed = await service.completeUpload(USER_A, privAuth.data.mediaId);
    expect(completed.ok).toBe(true);
    if (completed.ok) {
      expect(completed.data.canonicalUrl).toContain('/rhyvia-media-private-staging/');
      expect(completed.data.canonicalUrl).not.toContain('pub-example.r2.dev');
    }
  });
});
