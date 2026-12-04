import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { DELETE as deleteMediaRoute } from '@/app/api/v1/media/[mediaId]/route';
import type { AuthGuardProfile } from '@/lib/errors';
import { validateCloudflareR2Config } from '@/lib/media/config';
import {
  buildMinimalOrientationExifSegment,
  LocalSafeImageProcessor,
  parseExifOrientation,
  sniffImageMimeType,
} from '@/lib/media/image-processor';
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
import * as supabaseRepoModule from '@/lib/media/supabase-repository';
import { SupabaseMediaRepository } from '@/lib/media/supabase-repository';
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
  profiles = new Map<string, { avatar_media_id: string | null; avatar_url: string | null }>();
  venuePhotos = new Map<string, { id: string; media_id: string | null; media_url: string }>();
  problemReports = new Map<
    string,
    { id: string; media_id: string | null; media_url: string | null; media_type: string | null }
  >();
  callLog: string[] = [];
  failNextDetach: Error | null = null;
  failNextMarkDeleted: Error | null = null;
  failNextFindById: Error | null = null;
  attachMediaToEntity?: MediaRepository['attachMediaToEntity'];

  async findById(mediaId: string): Promise<MediaObjectRecord | null> {
    if (this.failNextFindById) {
      const errToThrow = this.failNextFindById;
      this.failNextFindById = null;
      throw errToThrow;
    }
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

  async markReady(input: Parameters<MediaRepository['markReady']>[0]): Promise<MediaObjectRecord | null> {
    const rec = this.records.get(input.mediaId);
    if (!rec || rec.status !== 'processing' || rec.deletionStatus !== 'active') {
      return null;
    }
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
    if (rec && rec.status === 'processing') {
      rec.status = 'failed';
      rec.failureCode = failureCode;
    }
  }

  async markDeleted(mediaId: string, deletedAt: string): Promise<void> {
    this.callLog.push(`markDeleted:${mediaId}`);
    if (this.failNextMarkDeleted) {
      const errToThrow = this.failNextMarkDeleted;
      this.failNextMarkDeleted = null;
      throw errToThrow;
    }
    const rec = this.records.get(mediaId);
    if (rec) {
      rec.status = 'deleted';
      rec.deletionStatus = 'deleted';
      rec.deletedAt = deletedAt;
    }
  }

  async detachMediaFromEntities(record: MediaObjectRecord): Promise<void> {
    this.callLog.push(`detach:${record.purpose}:${record.id}`);
    if (this.failNextDetach) {
      const errToThrow = this.failNextDetach;
      this.failNextDetach = null;
      throw errToThrow;
    }
    if (record.purpose === 'avatar') {
      for (const profile of this.profiles.values()) {
        if (profile.avatar_media_id === record.id) {
          profile.avatar_media_id = null;
          profile.avatar_url = null;
        }
      }
    } else if (record.purpose === 'venue_photo') {
      for (const [photoId, photo] of this.venuePhotos.entries()) {
        if (photo.media_id === record.id) {
          this.venuePhotos.delete(photoId);
        }
      }
    } else if (record.purpose === 'report_media') {
      for (const report of this.problemReports.values()) {
        if (report.media_id === record.id) {
          report.media_id = null;
          report.media_url = null;
          report.media_type = null;
        }
      }
    }
  }

  async markPendingDeleteAndEnqueue(
    input: Parameters<MediaRepository['markPendingDeleteAndEnqueue']>[0]
  ): Promise<void> {
    this.callLog.push(`enqueue:${input.mediaId}`);
    const rec = this.records.get(input.mediaId);
    if (rec && rec.deletionStatus === 'deleted' && !input.forceEnqueueIfDeleted) {
      return;
    }
    if (rec && rec.deletionStatus !== 'deleted') {
      rec.status = 'pending_delete';
      rec.deletionStatus = 'queued';
    }
    // Deduplicate active outbox jobs for the same object (mirrors idx_media_deletion_outbox_active_object)
    for (const existing of this.outbox.values()) {
      if (
        existing.provider === input.provider &&
        existing.bucket === input.bucket &&
        existing.objectKey === input.objectKey &&
        (existing.status === 'pending' || existing.status === 'processing')
      ) {
        return;
      }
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

function extractJpegSegments(bytes: Uint8Array): Array<{ marker: number; payload: Uint8Array; raw: Uint8Array }> {
  const segments: Array<{ marker: number; payload: Uint8Array; raw: Uint8Array }> = [];
  let pos = 2;
  while (pos < bytes.length) {
    if (bytes[pos] !== 0xff) break;
    while (pos < bytes.length && bytes[pos] === 0xff) pos += 1;
    if (pos >= bytes.length) break;
    const marker = bytes[pos];
    pos += 1;
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    const segLen = (bytes[pos] << 8) | bytes[pos + 1];
    const raw = bytes.subarray(pos - 2, pos + segLen);
    const payload = bytes.subarray(pos + 2, pos + segLen);
    segments.push({ marker, payload, raw });
    pos += segLen;
  }
  return segments;
}

function buildRichMetadataJpeg(
  width: number,
  height: number,
  options: {
    orientation?: number;
    endian?: 'MM' | 'II';
    includeJfifApp0?: boolean;
    includeXmpApp1?: boolean;
    includeIptcApp13?: boolean;
    includeApp2Icc?: boolean;
    includeComment?: boolean;
    customExifPayload?: number[];
  } = {}
): Uint8Array {
  const bytes: number[] = [0xff, 0xd8]; // SOI

  if (options.includeJfifApp0) {
    const jfif = [0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00];
    const len = jfif.length + 2;
    bytes.push(0xff, 0xe0, (len >>> 8) & 0xff, len & 0xff, ...jfif);
  }

  if (options.customExifPayload) {
    const len = options.customExifPayload.length + 2;
    bytes.push(0xff, 0xe1, (len >>> 8) & 0xff, len & 0xff, ...options.customExifPayload);
  } else if (options.orientation !== undefined) {
    const le = options.endian === 'II';
    const u16 = (v: number) => (le ? [v & 0xff, (v >>> 8) & 0xff] : [(v >>> 8) & 0xff, v & 0xff]);
    const u32 = (v: number) =>
      le
        ? [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]
        : [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
    const ascii = (s: string) => Array.from(s).map((c) => c.charCodeAt(0));
    // Two IFD entries: Make (0x010f) + Orientation (0x0112), plus GPS/Serial/DateTime strings
    const exifPayload = [
      ...ascii('Exif\0\0'),
      ...(le ? [0x49, 0x49] : [0x4d, 0x4d]),
      ...u16(42),
      ...u32(8),
      ...u16(2), // 2 IFD entries
      ...u16(0x010f), ...u16(2), ...u32(6), ...u32(38), // Make ASCII
      ...u16(0x0112), ...u16(3), ...u32(1), ...u16(options.orientation), 0x00, 0x00, // Orientation SHORT
      ...u32(0), // next IFD
      ...ascii('Canon\0GPS_LAT_35.6595_SERIAL_998877_2026:12:04'),
    ];
    const segLen = exifPayload.length + 2;
    bytes.push(0xff, 0xe1, (segLen >>> 8) & 0xff, segLen & 0xff, ...exifPayload);
  }

  if (options.includeXmpApp1) {
    const xmp = Array.from('http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>XMP_OWNER_SECRET</x:xmpmeta>').map((c) =>
      c.charCodeAt(0)
    );
    const len = xmp.length + 2;
    bytes.push(0xff, 0xe1, (len >>> 8) & 0xff, len & 0xff, ...xmp);
  }

  if (options.includeApp2Icc) {
    const icc = Array.from('ICC_PROFILE_PRIVATE_TAG').map((c) => c.charCodeAt(0));
    const len = icc.length + 2;
    bytes.push(0xff, 0xe2, (len >>> 8) & 0xff, len & 0xff, ...icc);
  }

  if (options.includeIptcApp13) {
    const iptc = Array.from('Photoshop 3.0\0IPTC_AUTHOR_BYLINE').map((c) => c.charCodeAt(0));
    const len = iptc.length + 2;
    bytes.push(0xff, 0xed, (len >>> 8) & 0xff, len & 0xff, ...iptc);
  }

  if (options.includeComment) {
    const com = Array.from('JPEG_COMMENT_DEVICE_ID').map((c) => c.charCodeAt(0));
    const len = com.length + 2;
    bytes.push(0xff, 0xfe, (len >>> 8) & 0xff, len & 0xff, ...com);
  }

  // SOF0
  const sofPayload = [
    8,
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
  bytes.push(0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0xaa, 0xbb, 0xff, 0xd9);
  return new Uint8Array(bytes);
}

describe('F-C05 JPEG Orientation Preservation Without Retaining Identifying EXIF Metadata', () => {
  const processor = new LocalSafeImageProcessor();

  it.each([1, 2, 3, 4, 5, 6, 7, 8] as const)(
    'handles EXIF orientation %i accurately (both BE MM and LE II), stripping all GPS/camera/XMP/IPTC/COM data',
    async (orientation) => {
      for (const endian of ['MM', 'II'] as const) {
        const rawJpeg = buildRichMetadataJpeg(1600, 1200, {
          orientation,
          endian,
          includeJfifApp0: true,
          includeXmpApp1: true,
          includeIptcApp13: true,
          includeApp2Icc: true,
          includeComment: true,
        });

        const res = await processor.processImage({
          bytes: rawJpeg,
          claimedMimeType: 'image/jpeg',
          maxBytes: 8 * 1024 * 1024,
        });
        expect(res.ok).toBe(true);
        if (!res.ok) continue;

        expect(res.data.exifStripped).toBe(true);
        expect(res.data.metadataRemoved).toBe(true);
        expect(res.data.orientation).toBe(orientation);
        expect(res.data.width).toBe(orientation >= 5 ? 1200 : 1600);
        expect(res.data.height).toBe(orientation >= 5 ? 1600 : 1200);

        // Zero privacy-sensitive metadata survives
        const decoded = new TextDecoder('latin1').decode(res.data.sanitizedBytes);
        expect(decoded).not.toContain('Canon');
        expect(decoded).not.toContain('GPS_LAT');
        expect(decoded).not.toContain('SERIAL_998877');
        expect(decoded).not.toContain('2026:12:04');
        expect(decoded).not.toContain('XMP_OWNER_SECRET');
        expect(decoded).not.toContain('ICC_PROFILE_PRIVATE_TAG');
        expect(decoded).not.toContain('IPTC_AUTHOR_BYLINE');
        expect(decoded).not.toContain('JPEG_COMMENT_DEVICE_ID');

        const segments = extractJpegSegments(res.data.sanitizedBytes);
        // JFIF APP0 remains first immediately after SOI
        expect(segments[0]?.marker).toBe(0xe0);
        // No APP2..APP15 or COM segments remain
        expect(
          segments.filter((s) => s.marker === 0xfe || (s.marker >= 0xe2 && s.marker <= 0xef))
        ).toHaveLength(0);

        const app1Segments = segments.filter((s) => s.marker === 0xe1);
        if (orientation === 1) {
          expect(app1Segments).toHaveLength(0);
        } else {
          expect(app1Segments).toHaveLength(1);
          expect(segments[1]?.marker).toBe(0xe1);
          expect(app1Segments[0].raw).toEqual(buildMinimalOrientationExifSegment(orientation));
          expect(app1Segments[0].raw.byteLength).toBe(36);
          expect(parseExifOrientation(app1Segments[0].payload)).toBe(orientation);

          // Re-processing the sanitized JPEG is idempotent and preserves orientation + checksum
          const reprocessed = await processor.processImage({
            bytes: res.data.sanitizedBytes,
            claimedMimeType: 'image/jpeg',
            maxBytes: 8 * 1024 * 1024,
          });
          expect(reprocessed.ok).toBe(true);
          if (reprocessed.ok) {
            expect(reprocessed.data.orientation).toBe(orientation);
            expect(reprocessed.data.width).toBe(res.data.width);
            expect(reprocessed.data.height).toBe(res.data.height);
            expect(reprocessed.data.sha256Checksum).toBe(res.data.sha256Checksum);
          }
        }
      }
    }
  );

  it('keeps clean metadata-free JPEGs untouched and strips EXIF without re-emitting APP1 when orientation is absent or malformed', async () => {
    const cleanJpeg = buildTestJpeg(800, 600);
    const cleanRes = await processor.processImage({
      bytes: cleanJpeg,
      claimedMimeType: 'image/jpeg',
      maxBytes: 8 * 1024 * 1024,
    });
    expect(cleanRes.ok).toBe(true);
    if (cleanRes.ok) {
      expect(cleanRes.data.metadataRemoved).toBe(false);
      expect(cleanRes.data.orientation).toBe(1);
      expect(cleanRes.data.sanitizedBytes).toEqual(cleanJpeg);
    }

    const ascii = (s: string) => Array.from(s).map((c) => c.charCodeAt(0));
    const malformedPayloads: Array<{ label: string; payload: number[] }> = [
      { label: 'bad TIFF magic', payload: [...ascii('Exif\0\0MM'), 0x00, 0x99, 0x00, 0x00, 0x00, 0x08] },
      { label: 'ifdOffset < 8', payload: [...ascii('Exif\0\0MM'), 0x00, 0x2a, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01] },
      { label: 'ifdOffset out of bounds', payload: [...ascii('Exif\0\0MM'), 0x00, 0x2a, 0x00, 0x00, 0xff, 0xff] },
      {
        label: 'out-of-range orientation 9',
        payload: [
          ...ascii('Exif\0\0MM'), 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08,
          0x00, 0x01, 0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, 0x09, 0x00, 0x00,
        ],
      },
      {
        label: 'wrong TIFF type ASCII (2) for orientation tag',
        payload: [
          ...ascii('Exif\0\0MM'), 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08,
          0x00, 0x01, 0x01, 0x12, 0x00, 0x02, 0x00, 0x00, 0x00, 0x01, 0x00, 0x06, 0x00, 0x00,
        ],
      },
      {
        label: 'wrong count (2) for orientation tag',
        payload: [
          ...ascii('Exif\0\0MM'), 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08,
          0x00, 0x01, 0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x02, 0x00, 0x06, 0x00, 0x00,
        ],
      },
      {
        label: 'truncated IFD entry claiming 50 entries',
        payload: [...ascii('Exif\0\0MM'), 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, 0x00, 0x32, 0x01, 0x12],
      },
      {
        label: 'valid EXIF with zero Orientation tag',
        payload: [
          ...ascii('Exif\0\0MM'), 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08,
          0x00, 0x01, 0x01, 0x0f, 0x00, 0x02, 0x00, 0x00, 0x00, 0x04, 0x41, 0x42, 0x43, 0x00,
        ],
      },
    ];

    for (const { label, payload } of malformedPayloads) {
      const jpeg = buildRichMetadataJpeg(900, 600, { customExifPayload: payload });
      const res = await processor.processImage({
        bytes: jpeg,
        claimedMimeType: 'image/jpeg',
        maxBytes: 8 * 1024 * 1024,
      });
      expect(res.ok, label).toBe(true);
      if (res.ok) {
        expect(res.data.orientation, label).toBe(1);
        expect(res.data.metadataRemoved, label).toBe(true);
        expect(res.data.width, label).toBe(900);
        expect(res.data.height, label).toBe(600);
        const app1s = extractJpegSegments(res.data.sanitizedBytes).filter((s) => s.marker === 0xe1);
        expect(app1s, label).toHaveLength(0);
      }
    }
  });

  it('fails closed on corrupt/adversarial JPEG framing and rejects invalid synthesized orientations', async () => {
    const truncatedSegment = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x50, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00]);
    const badBoundary = new Uint8Array([0xff, 0xd8, 0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc, 0xde, 0xf0, 0xff, 0xd9]);
    const missingSos = new Uint8Array([
      0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x01, 0x00, 0x01, 0x00, 0x01, 0x01, 0x11, 0x00, 0xff, 0xd9,
    ]);

    for (const corrupt of [truncatedSegment, badBoundary, missingSos]) {
      const res = await processor.processImage({
        bytes: corrupt,
        claimedMimeType: 'image/jpeg',
        maxBytes: 8 * 1024 * 1024,
      });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(['CORRUPT_IMAGE', 'INVALID_SIGNATURE']).toContain(res.code);
    }

    for (const bad of [0, 1, 9, -1, 1.5, Number.NaN]) {
      expect(() => buildMinimalOrientationExifSegment(bad)).toThrow(RangeError);
    }

    // Restart markers (RST0..RST7) before SOS are rejected per ITU-T T.81
    const preSosRst = new Uint8Array([
      0xff, 0xd8, 0xff, 0xd0, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x10, 0x00, 0x10, 0x01, 0x01, 0x11, 0x00,
      0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0xff, 0xd9,
    ]);
    const rstRes = await processor.processImage({
      bytes: preSosRst,
      claimedMimeType: 'image/jpeg',
      maxBytes: 8 * 1024 * 1024,
    });
    expect(rstRes.ok).toBe(false);
    if (!rstRes.ok) expect(rstRes.code).toBe('CORRUPT_IMAGE');
  });

  it('handles XMP-before-EXIF, dual EXIF APP1 (first wins), no-APP0 placement, and post-synthesis maxBytes ceiling', async () => {
    const ascii = (s: string) => Array.from(s).map((c) => c.charCodeAt(0));
    const makeExifPayload = (orientation: number, includeNextIfd = true) => [
      ...ascii('Exif\0\0MM'),
      0x00, 0x2a,
      0x00, 0x00, 0x00, 0x08,
      0x00, 0x01,
      0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, orientation, 0x00, 0x00,
      ...(includeNextIfd ? [0x00, 0x00, 0x00, 0x00] : []),
    ];
    const makeSegment = (marker: number, payload: number[]) => {
      const len = payload.length + 2;
      return [0xff, marker, (len >>> 8) & 0xff, len & 0xff, ...payload];
    };
    const sofAndSos = [
      0xff, 0xc0, 0x00, 0x11, 8, 0x04, 0xb0, 0x06, 0x40, 3, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1,
      0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0xaa, 0xbb, 0xff, 0xd9,
    ];

    // 1. XMP APP1 preceding EXIF APP1 (orientation 8), followed by second EXIF APP1 (orientation 3), no APP0
    const xmpPayload = ascii('http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>XMP_FIRST</x:xmpmeta>');
    const multiApp1Jpeg = new Uint8Array([
      0xff, 0xd8,
      ...makeSegment(0xe1, xmpPayload),
      ...makeSegment(0xe1, makeExifPayload(8)),
      ...makeSegment(0xe1, makeExifPayload(3)),
      ...sofAndSos,
    ]);
    const multiRes = await processor.processImage({
      bytes: multiApp1Jpeg,
      claimedMimeType: 'image/jpeg',
      maxBytes: 8 * 1024 * 1024,
    });
    expect(multiRes.ok).toBe(true);
    if (multiRes.ok) {
      expect(multiRes.data.orientation).toBe(8); // first valid EXIF wins over XMP and second EXIF
      expect(multiRes.data.width).toBe(1200);
      expect(multiRes.data.height).toBe(1600);
      const segs = extractJpegSegments(multiRes.data.sanitizedBytes);
      expect(segs[0]?.marker).toBe(0xe1); // no APP0 -> inserted immediately after SOI
      expect(segs.filter((s) => s.marker === 0xe1)).toHaveLength(1);
      expect(segs[0]?.raw).toEqual(buildMinimalOrientationExifSegment(8));
      expect(new TextDecoder('latin1').decode(multiRes.data.sanitizedBytes)).not.toContain('XMP_FIRST');
    }

    // 2. Boundary-sized JPEG with 32-byte minimal EXIF (no trailing next-IFD) expands by +4 bytes -> OVERSIZED
    const compactExifJpeg = new Uint8Array([
      0xff, 0xd8,
      ...makeSegment(0xe1, makeExifPayload(6, false)),
      ...sofAndSos,
    ]);
    const boundaryRes = await processor.processImage({
      bytes: compactExifJpeg,
      claimedMimeType: 'image/jpeg',
      maxBytes: compactExifJpeg.byteLength, // exact input size; +4 byte synthesized EXIF must fail closed
    });
    expect(boundaryRes.ok).toBe(false);
    if (!boundaryRes.ok) {
      expect(boundaryRes.code).toBe('OVERSIZED');
    }
  });

  it('HIGH-3 & MEDIUM-4: sanitizes progressive/multi-scan JPEGs, inter-scan metadata, post-EOI payloads, APP0 thumbnails, stuffed bytes/RST, and rejects malformed/duplicate SOF & reserved markers', async () => {
    const ascii = (s: string) => Array.from(s).map((c) => c.charCodeAt(0));
    const makeSegment = (marker: number, payload: number[]) => {
      const len = payload.length + 2;
      return [0xff, marker, (len >>> 8) & 0xff, len & 0xff, ...payload];
    };
    const makeSofPayload = (w: number, h: number, components = 3) => {
      const compBytes: number[] = [];
      for (let i = 1; i <= components; i += 1) compBytes.push(i, 0x11, 0);
      return [8, (h >>> 8) & 0xff, h & 0xff, (w >>> 8) & 0xff, w & 0xff, components, ...compBytes];
    };
    const makeSosHeader = (components = 1) => {
      const compBytes: number[] = [];
      for (let i = 1; i <= components; i += 1) compBytes.push(i, 0x00);
      return makeSegment(0xda, [components, ...compBytes, 0x00, 0x3f, 0x00]);
    };
    const exifOrientation6 = [
      ...ascii('Exif\0\0MM'),
      0x00, 0x2a, 0x00, 0x00, 0x00, 0x08,
      0x00, 0x01,
      0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, 0x06, 0x00, 0x00,
      0x00, 0x00, 0x00, 0x00,
      ...ascii('PRE_SCAN_GPS_SECRET'),
    ];

    // 1. Progressive multi-scan JPEG (SOF2) with JFIF RGB thumbnail, JFXX thumbnail, stuffed 0xFF00,
    //    valid scan RST0, inter-scan APP1/COM metadata, second DHT + SOS, and post-EOI Motion Photo payload
    const jfifWithThumb = [
      0x4a, 0x46, 0x49, 0x46, 0x00, // JFIF\0
      0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, // v1.1 density
      0x02, 0x02, // 2x2 RGB thumbnail (12 bytes)
      ...ascii('THUMB_SECRET'),
    ];
    const jfxxThumb = [...ascii('JFXX\0'), 0x10, ...ascii('JFXX_EMBEDDED_JPEG_GPS')];
    const progressiveJpeg = new Uint8Array([
      0xff, 0xd8, // SOI
      ...makeSegment(0xe0, jfifWithThumb),
      ...makeSegment(0xe0, jfxxThumb),
      ...makeSegment(0xe1, exifOrientation6),
      ...makeSegment(0xdb, [0x00, 0x01, 0x02, 0x03]), // DQT
      ...makeSegment(0xc2, makeSofPayload(1600, 1200, 3)), // SOF2 progressive
      ...makeSegment(0xdd, [0x00, 0x04]), // DRI
      ...makeSegment(0xc4, [0x00, 0x01, 0x02]), // DHT #1
      ...makeSosHeader(1), // SOS #1
      0x11, 0xff, 0x00, 0x22, // byte-stuffed 0xFF00 inside scan #1
      0xff, 0xd0, // valid RST0 inside scan #1
      0x33, 0x44,
      ...makeSegment(0xe1, [...ascii('Exif\0\0INTER_SCAN_GPS_LEAK')]), // inter-scan APP1
      ...makeSegment(0xfe, ascii('INTER_SCAN_COMMENT_SECRET')), // inter-scan COM
      ...makeSegment(0xc4, [0x01, 0x05, 0x06]), // DHT #2
      ...makeSosHeader(1), // SOS #2
      0x55, 0xff, 0x00, 0x66,
      0xff, 0xd9, // EOI
      ...ascii('POST_EOI_MOTION_PHOTO_MP4_GPS_PAYLOAD'), // trailing data after EOI
    ]);

    const progRes = await processor.processImage({
      bytes: progressiveJpeg,
      claimedMimeType: 'image/jpeg',
      maxBytes: 8 * 1024 * 1024,
    });
    expect(progRes.ok).toBe(true);
    if (progRes.ok) {
      expect(progRes.data.exifStripped).toBe(true);
      expect(progRes.data.metadataRemoved).toBe(true);
      expect(progRes.data.orientation).toBe(6);
      expect(progRes.data.width).toBe(1200);
      expect(progRes.data.height).toBe(1600);

      const decoded = new TextDecoder('latin1').decode(progRes.data.sanitizedBytes);
      expect(decoded).not.toContain('THUMB_SECRET');
      expect(decoded).not.toContain('JFXX_EMBEDDED_JPEG_GPS');
      expect(decoded).not.toContain('PRE_SCAN_GPS_SECRET');
      expect(decoded).not.toContain('INTER_SCAN_GPS_LEAK');
      expect(decoded).not.toContain('INTER_SCAN_COMMENT_SECRET');
      expect(decoded).not.toContain('POST_EOI_MOTION_PHOTO_MP4_GPS_PAYLOAD');

      // Output ends strictly at EOI (0xFF 0xD9)
      const out = progRes.data.sanitizedBytes;
      expect(out[out.length - 2]).toBe(0xff);
      expect(out[out.length - 1]).toBe(0xd9);

      // Clean 18-byte raw (segment length=16, 14-byte payload) thumbnail-free JFIF APP0 followed by exact 36-byte orientation APP1
      const segs = extractJpegSegments(out);
      expect(segs[0]?.marker).toBe(0xe0);
      expect(segs[0]?.raw.byteLength).toBe(18);
      expect(segs[0]?.payload.byteLength).toBe(14);
      expect(Array.from(segs[0]?.payload.subarray(0, 12) ?? [])).toEqual(jfifWithThumb.slice(0, 12));
      expect(segs[0]?.payload[12]).toBe(0);
      expect(segs[0]?.payload[13]).toBe(0);
      expect(segs[1]?.marker).toBe(0xe1);
      expect(segs[1]?.raw).toEqual(buildMinimalOrientationExifSegment(6));
    }

    // 2. Missing EOI / truncated scan must fail closed (never claim exifStripped)
    const missingEoi = new Uint8Array([
      0xff, 0xd8,
      ...makeSegment(0xc0, makeSofPayload(640, 480)),
      ...makeSosHeader(1),
      0x11, 0xff, 0x00, 0x22, // no EOI
    ]);
    const missingEoiRes = await processor.processImage({
      bytes: missingEoi,
      claimedMimeType: 'image/jpeg',
      maxBytes: 8 * 1024 * 1024,
    });
    expect(missingEoiRes.ok).toBe(false);
    if (!missingEoiRes.ok) expect(missingEoiRes.code).toBe('CORRUPT_IMAGE');

    // 3. MEDIUM-4: Duplicate SOF frames (65535x65535 followed by 100x100) must fail closed
    const dupSof = new Uint8Array([
      0xff, 0xd8,
      ...makeSegment(0xc0, makeSofPayload(65535, 65535)),
      ...makeSegment(0xc0, makeSofPayload(100, 100)),
      ...makeSosHeader(1),
      0xaa, 0xff, 0xd9,
    ]);
    const dupSofRes = await processor.processImage({
      bytes: dupSof,
      claimedMimeType: 'image/jpeg',
      maxBytes: 8 * 1024 * 1024,
    });
    expect(dupSofRes.ok).toBe(false);
    if (!dupSofRes.ok) expect(dupSofRes.code).toBe('CORRUPT_IMAGE');

    // 4. MEDIUM-4: Malformed SOF payload length (claims 3 components but only supplies 1 component)
    const badSofLen = new Uint8Array([
      0xff, 0xd8,
      ...makeSegment(0xc0, [8, 0x01, 0x00, 0x01, 0x00, 3, 1, 0x11, 0]),
      ...makeSosHeader(1),
      0xaa, 0xff, 0xd9,
    ]);
    const badSofRes = await processor.processImage({
      bytes: badSofLen,
      claimedMimeType: 'image/jpeg',
      maxBytes: 8 * 1024 * 1024,
    });
    expect(badSofRes.ok).toBe(false);
    if (!badSofRes.ok) expect(badSofRes.code).toBe('CORRUPT_IMAGE');

    // 5. Invalid/reserved/unsupported markers fail closed (0xFF00 pre-SOS, nested SOI, TEM, JPG0, SOF3)
    const invalidCases = [
      new Uint8Array([0xff, 0xd8, 0xff, 0x00, ...makeSegment(0xc0, makeSofPayload(100, 100)), ...makeSosHeader(1), 0xaa, 0xff, 0xd9]),
      new Uint8Array([0xff, 0xd8, 0xff, 0xd8, ...makeSegment(0xc0, makeSofPayload(100, 100)), ...makeSosHeader(1), 0xaa, 0xff, 0xd9]),
      new Uint8Array([0xff, 0xd8, 0xff, 0x01, ...makeSegment(0xc0, makeSofPayload(100, 100)), ...makeSosHeader(1), 0xaa, 0xff, 0xd9]),
      new Uint8Array([0xff, 0xd8, ...makeSegment(0xf0, [0x01, 0x02]), ...makeSegment(0xc0, makeSofPayload(100, 100)), ...makeSosHeader(1), 0xaa, 0xff, 0xd9]),
      new Uint8Array([0xff, 0xd8, ...makeSegment(0xc3, makeSofPayload(100, 100)), ...makeSosHeader(1), 0xaa, 0xff, 0xd9]),
    ];
    for (const invalid of invalidCases) {
      const r = await processor.processImage({
        bytes: invalid,
        claimedMimeType: 'image/jpeg',
        maxBytes: 8 * 1024 * 1024,
      });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.code).toBe('CORRUPT_IMAGE');
    }

    // 6. Segment count DoS cap (>4096 segments) fails closed
    const manySegments: number[] = [0xff, 0xd8];
    for (let i = 0; i < 4097; i += 1) {
      manySegments.push(0xff, 0xfe, 0x00, 0x02);
    }
    manySegments.push(...makeSegment(0xc0, makeSofPayload(100, 100)), ...makeSosHeader(1), 0xaa, 0xff, 0xd9);
    const dosRes = await processor.processImage({
      bytes: new Uint8Array(manySegments),
      claimedMimeType: 'image/jpeg',
      maxBytes: 8 * 1024 * 1024,
    });
    expect(dosRes.ok).toBe(false);
    if (!dosRes.ok) expect(dosRes.code).toBe('CORRUPT_IMAGE');
  });
});

describe('F-B14 Media Deletion Reference Integrity & Explicit Repository Error Propagation', () => {
  function createHarness() {
    const repo = new InMemoryMediaRepo();
    const provider = new InMemoryStorageProvider();
    const privateProvider = new InMemoryStorageProvider();
    Object.defineProperty(privateProvider, 'bucket', { value: 'rhyvia-media-private-staging' });
    let idSeq = 0;
    const ids = [
      '33333333-3333-4333-8333-333333333301',
      '33333333-3333-4333-8333-333333333302',
      '33333333-3333-4333-8333-333333333303',
    ];
    const service = new MediaService({
      repository: repo,
      provider,
      privateProvider,
      delivery: {
        publicBaseUrl: 'https://media-staging.rhyvia.app',
        imagesTransformEnabled: false,
        imagesTransformBaseUrl: null,
        uploadTtlSeconds: 300,
        signedReadTtlSeconds: 300,
      },
      now: () => new Date('2026-12-04T10:00:00.000Z'),
      generateId: () => ids[idSeq++] ?? '33333333-3333-4333-8333-333333333399',
    });
    return { repo, provider, privateProvider, service };
  }

  async function seedReadyMedia(
    harness: ReturnType<typeof createHarness>,
    purpose: 'avatar' | 'venue_photo' | 'report_media',
    clientRequestId: string
  ) {
    const auth = await harness.service.authorizeUpload(USER_A, {
      purpose,
      mimeType: 'image/png',
      byteSize: 2048,
      clientRequestId,
    });
    if (!auth.ok) throw new Error(`Failed to authorize ${purpose}`);
    const target = purpose === 'report_media' ? harness.privateProvider : harness.provider;
    await target.putObject({
      objectKey: auth.data.objectKey,
      body: buildTestPng(400, 400),
      contentType: 'image/png',
      cacheControl:
        purpose === 'report_media'
          ? 'private, no-store, max-age=0'
          : 'public, max-age=31536000, immutable',
    });
    const done = await harness.service.completeUpload(USER_A, auth.data.mediaId);
    if (!done.ok) throw new Error(`Failed to complete ${purpose}`);
    return auth.data;
  }

  it('clears avatar, venue_photo, and report_media entity references on delete while leaving unrelated references intact', async () => {
    const harness = createHarness();
    const avatar = await seedReadyMedia(harness, 'avatar', '10000000-0000-4000-8000-000000000001');
    const venuePhoto = await seedReadyMedia(harness, 'venue_photo', '10000000-0000-4000-8000-000000000002');
    const reportMedia = await seedReadyMedia(harness, 'report_media', '10000000-0000-4000-8000-000000000003');

    const unrelatedId = '99999999-9999-4999-8999-999999999999';
    harness.repo.profiles.set(USER_A.id, {
      avatar_media_id: avatar.mediaId,
      avatar_url: 'https://media-staging.rhyvia.app/avatar-a.png',
    });
    harness.repo.profiles.set(USER_B.id, {
      avatar_media_id: unrelatedId,
      avatar_url: 'https://media-staging.rhyvia.app/avatar-b.png',
    });
    harness.repo.venuePhotos.set('vp-1', {
      id: 'vp-1',
      media_id: venuePhoto.mediaId,
      media_url: 'https://media-staging.rhyvia.app/vp-1.png',
    });
    harness.repo.venuePhotos.set('vp-other', {
      id: 'vp-other',
      media_id: unrelatedId,
      media_url: 'https://media-staging.rhyvia.app/vp-other.png',
    });
    harness.repo.problemReports.set('pr-1', {
      id: 'pr-1',
      media_id: reportMedia.mediaId,
      media_url: 'https://media-staging.rhyvia.app/pr-1.png',
      media_type: 'image',
    });
    harness.repo.problemReports.set('pr-other', {
      id: 'pr-other',
      media_id: unrelatedId,
      media_url: 'https://media-staging.rhyvia.app/pr-other.png',
      media_type: 'image',
    });

    // Unauthorized user B cannot delete or clear user A's references
    const forbidden = await harness.service.deleteMedia(USER_B, avatar.mediaId);
    expect(forbidden.ok).toBe(false);
    expect(forbidden.httpStatus).toBe(403);
    expect(harness.repo.profiles.get(USER_A.id)?.avatar_media_id).toBe(avatar.mediaId);

    // Delete avatar (owner) -> marks deleted BEFORE detaching, clears USER_A only
    harness.repo.callLog = [];
    const delAv = await harness.service.deleteMedia(USER_A, avatar.mediaId);
    expect(delAv.ok).toBe(true);
    expect(delAv.httpStatus).toBe(200);
    expect(harness.repo.callLog).toEqual([
      `markDeleted:${avatar.mediaId}`,
      `detach:avatar:${avatar.mediaId}`,
    ]);
    expect(harness.repo.profiles.get(USER_A.id)).toEqual({ avatar_media_id: null, avatar_url: null });
    expect(harness.repo.profiles.get(USER_B.id)?.avatar_media_id).toBe(unrelatedId);

    // Delete venue_photo (moderator) -> deletes matching row only
    const delVp = await harness.service.deleteMedia(MOD_USER, venuePhoto.mediaId);
    expect(delVp.ok).toBe(true);
    expect(delVp.httpStatus).toBe(200);
    expect(harness.repo.venuePhotos.has('vp-1')).toBe(false);
    expect(harness.repo.venuePhotos.has('vp-other')).toBe(true);

    // Delete report_media (owner) -> clears media_id, media_url, and media_type on matching row only
    const delRm = await harness.service.deleteMedia(USER_A, reportMedia.mediaId);
    expect(delRm.ok).toBe(true);
    expect(delRm.httpStatus).toBe(200);
    expect(harness.repo.problemReports.get('pr-1')).toEqual({
      id: 'pr-1',
      media_id: null,
      media_url: null,
      media_type: null,
    });
    expect(harness.repo.problemReports.get('pr-other')?.media_id).toBe(unrelatedId);
  });

  it('does not report success when entity cleanup fails and repairs references idempotently on retry and concurrent calls', async () => {
    const harness = createHarness();
    const avatar = await seedReadyMedia(harness, 'avatar', '20000000-0000-4000-8000-000000000001');
    harness.repo.profiles.set(USER_A.id, {
      avatar_media_id: avatar.mediaId,
      avatar_url: 'https://media-staging.rhyvia.app/avatar-retry.png',
    });

    // Attempt 1: storage delete + markDeleted succeed, but entity detach fails -> MUST NOT return 200
    harness.repo.failNextDetach = new MediaProviderError('PROVIDER_ERROR', 'Transient DB timeout', {
      retryable: true,
      httpStatus: 503,
    });
    const firstAttempt = await harness.service.deleteMedia(USER_A, avatar.mediaId);
    expect(firstAttempt.ok).toBe(false);
    expect(firstAttempt.httpStatus).toBe(503);
    if (!firstAttempt.ok) {
      expect(firstAttempt.error.code).toBe('INTERNAL_ERROR');
      expect(firstAttempt.error.retryable).toBe(true);
    }
    expect(harness.repo.outbox.size).toBe(0); // Never misclassified as storage DELETE_FAILED
    expect(harness.repo.profiles.get(USER_A.id)?.avatar_media_id).toBe(avatar.mediaId);

    // Attempt 2 (retry on already-deleted record): runs idempotent detach and succeeds with 200 replay
    const retryAttempt = await harness.service.deleteMedia(USER_A, avatar.mediaId);
    expect(retryAttempt.ok).toBe(true);
    expect(retryAttempt.httpStatus).toBe(200);
    if (retryAttempt.ok) {
      expect(retryAttempt.data.deletionStatus).toBe('deleted');
      expect(retryAttempt.data.idempotentReplay).toBe(true);
    }
    expect(harness.repo.profiles.get(USER_A.id)).toEqual({ avatar_media_id: null, avatar_url: null });

    // Concurrent deletes on a second ready venue photo both succeed cleanly
    const venuePhoto = await seedReadyMedia(harness, 'venue_photo', '20000000-0000-4000-8000-000000000002');
    harness.repo.venuePhotos.set('vp-race', {
      id: 'vp-race',
      media_id: venuePhoto.mediaId,
      media_url: 'https://media-staging.rhyvia.app/vp-race.png',
    });
    const [r1, r2] = await Promise.all([
      harness.service.deleteMedia(USER_A, venuePhoto.mediaId),
      harness.service.deleteMedia(USER_A, venuePhoto.mediaId),
    ]);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(harness.repo.venuePhotos.has('vp-race')).toBe(false);
  });

  it('enqueues outbox and detaches entity refs on storage failure, and fails closed if markDeleted or findById errors', async () => {
    const harness = createHarness();
    const vp = await seedReadyMedia(harness, 'venue_photo', '30000000-0000-4000-8000-000000000001');
    harness.repo.venuePhotos.set('vp-queued', {
      id: 'vp-queued',
      media_id: vp.mediaId,
      media_url: 'https://media-staging.rhyvia.app/vp-queued.png',
    });

    // Storage outage -> enqueue FIRST, then detach entity ref, return 202 queued
    harness.provider.failNextDelete = true;
    harness.repo.callLog = [];
    const queuedRes = await harness.service.deleteMedia(USER_A, vp.mediaId);
    expect(queuedRes.ok).toBe(true);
    expect(queuedRes.httpStatus).toBe(202);
    expect(harness.repo.callLog).toEqual([`enqueue:${vp.mediaId}`, `detach:venue_photo:${vp.mediaId}`]);
    expect(harness.repo.outbox.size).toBe(1);
    expect(harness.repo.venuePhotos.has('vp-queued')).toBe(false);

    // findById DB failure -> 503 INTERNAL_ERROR (never misleading 404)
    harness.repo.failNextFindById = new MediaProviderError('PROVIDER_ERROR', 'DB unavailable', {
      retryable: true,
      httpStatus: 503,
    });
    const lookupFail = await harness.service.deleteMedia(USER_A, vp.mediaId);
    expect(lookupFail.ok).toBe(false);
    expect(lookupFail.httpStatus).toBe(503);

    // markDeleted DB failure after storage delete -> 503 INTERNAL_ERROR (never misclassified as 202 queued)
    const av2 = await seedReadyMedia(harness, 'avatar', '30000000-0000-4000-8000-000000000002');
    harness.repo.failNextMarkDeleted = new MediaProviderError('PROVIDER_ERROR', 'Write timeout', {
      retryable: true,
      httpStatus: 503,
    });
    const markFail = await harness.service.deleteMedia(USER_A, av2.mediaId);
    expect(markFail.ok).toBe(false);
    expect(markFail.httpStatus).toBe(503);
    expect(harness.repo.outbox.size).toBe(1); // still only vp's outbox job
  });

  it('SupabaseMediaRepository builds exact targeted cleanup queries and never swallows Supabase { error } results', async () => {
    const calls: Array<{ table: string; op: string; payload?: unknown; eq?: [string, unknown] }> = [];
    let nextError: { code?: string; message: string } | null = null;

    const makeFakeAdmin = () =>
      ({
        from: (table: string) => ({
          select: () => ({
            eq: () => ({
              maybeSingle: async () =>
                nextError ? { data: null, error: nextError } : { data: null, error: null },
              eq: () => ({
                maybeSingle: async () =>
                  nextError ? { data: null, error: nextError } : { data: null, error: null },
              }),
              in: async () =>
                nextError ? { data: null, error: nextError } : { data: [], error: null },
              gte: async () =>
                nextError ? { count: null, error: nextError } : { count: 0, error: null },
            }),
          }),
          update: (payload: unknown) => ({
            eq: (col: string, val: unknown) => {
              calls.push({ table, op: 'update', payload, eq: [col, val] });
              return {
                eq: () => ({
                  select: async () =>
                    nextError ? { data: null, error: nextError } : { data: [{ id: val }], error: null },
                }),
                then: (resolve: (value: { error: typeof nextError }) => unknown) =>
                  Promise.resolve({ error: nextError }).then(resolve),
              };
            },
          }),
          delete: () => ({
            eq: async (col: string, val: unknown) => {
              calls.push({ table, op: 'delete', eq: [col, val] });
              return { error: nextError };
            },
          }),
        }),
      }) as unknown as ConstructorParameters<typeof SupabaseMediaRepository>[0];

    const repo = new SupabaseMediaRepository(makeFakeAdmin());
    const baseRecord = (purpose: MediaObjectRecord['purpose'], id: string): MediaObjectRecord => ({
      id,
      ownerId: USER_A.id,
      provider: 'cloudflare_r2',
      bucket: 'rhyvia-media-staging',
      objectKey: `m/vp/2026/12/${id}/src.png`,
      purpose,
      visibility: purpose === 'report_media' ? 'private' : 'public',
      mimeType: 'image/png',
      expectedByteSize: 1024,
      byteSize: 1024,
      width: 400,
      height: 400,
      orientation: 1,
      sha256Checksum: 'a'.repeat(64),
      exifStripped: true,
      variants: {},
      status: 'deleted',
      deletionStatus: 'deleted',
      clientRequestId: null,
      entityType: null,
      entityId: null,
      uploadExpiresAt: '2026-12-04T10:05:00.000Z',
      finalizedAt: '2026-12-04T10:00:00.000Z',
      deletedAt: '2026-12-04T10:01:00.000Z',
      failureCode: null,
      createdAt: '2026-12-04T10:00:00.000Z',
      updatedAt: '2026-12-04T10:01:00.000Z',
    });

    await repo.detachMediaFromEntities(baseRecord('avatar', '44444444-4444-4444-8444-444444444401'));
    await repo.detachMediaFromEntities(baseRecord('venue_photo', '44444444-4444-4444-8444-444444444402'));
    await repo.detachMediaFromEntities(baseRecord('report_media', '44444444-4444-4444-8444-444444444403'));

    expect(calls).toEqual([
      {
        table: 'profiles',
        op: 'update',
        payload: { avatar_media_id: null, avatar_url: null },
        eq: ['avatar_media_id', '44444444-4444-4444-8444-444444444401'],
      },
      {
        table: 'venue_photos',
        op: 'delete',
        eq: ['media_id', '44444444-4444-4444-8444-444444444402'],
      },
      {
        table: 'problem_reports',
        op: 'update',
        payload: { media_id: null, media_url: null, media_type: null },
        eq: ['media_id', '44444444-4444-4444-8444-444444444403'],
      },
    ]);

    // Every repository read/write surfaces Supabase errors instead of swallowing them
    nextError = { code: '57014', message: 'statement timeout' };
    await expect(repo.findById('44444444-4444-4444-8444-444444444401')).rejects.toThrow(MediaProviderError);
    await expect(
      repo.findByOwnerAndClientRequestId(USER_A.id, '44444444-4444-4444-8444-444444444401')
    ).rejects.toThrow(MediaProviderError);
    await expect(repo.getUserQuotaUsage(USER_A.id, 600)).rejects.toThrow(MediaProviderError);
    await expect(repo.markProcessing('44444444-4444-4444-8444-444444444401')).rejects.toThrow(MediaProviderError);
    await expect(
      repo.detachMediaFromEntities(baseRecord('avatar', '44444444-4444-4444-8444-444444444401'))
    ).rejects.toThrow(MediaProviderError);
    await expect(
      repo.detachMediaFromEntities(baseRecord('venue_photo', '44444444-4444-4444-8444-444444444402'))
    ).rejects.toThrow(MediaProviderError);
    await expect(
      repo.detachMediaFromEntities(baseRecord('report_media', '44444444-4444-4444-8444-444444444403'))
    ).rejects.toThrow(MediaProviderError);

    // SQLSTATE mapping: 42501 -> AUTH_ERROR (403, non-retryable), PGRST205 -> UNCONFIGURED (503, non-retryable)
    nextError = { code: '42501', message: 'permission denied for table profiles' };
    await expect(
      repo.detachMediaFromEntities(baseRecord('avatar', '44444444-4444-4444-8444-444444444401'))
    ).rejects.toMatchObject({ code: 'AUTH_ERROR', httpStatus: 403, retryable: false });

    nextError = { code: 'PGRST205', message: 'table missing in schema cache' };
    await expect(
      repo.findById('44444444-4444-4444-8444-444444444401')
    ).rejects.toMatchObject({ code: 'UNCONFIGURED', httpStatus: 503, retryable: false });
  });

  it('completeUpload never leaks raw DB error messages, handles expired-upload enqueue errors, and preserves ready status if attachMediaToEntity fails', async () => {
    const harness = createHarness();
    const auth = await harness.service.authorizeUpload(USER_A, {
      purpose: 'avatar',
      mimeType: 'image/png',
      byteSize: 2048,
      clientRequestId: '50000000-0000-4000-8000-000000000001',
    });
    expect(auth.ok).toBe(true);
    if (!auth.ok) return;

    await harness.provider.putObject({
      objectKey: auth.data.objectKey,
      body: buildTestPng(400, 400),
      contentType: 'image/png',
      cacheControl: 'public, max-age=31536000, immutable',
    });

    // Attach failure after markReady returns structured 503 without leaking raw SQL error or corrupting status to failed
    harness.repo.attachMediaToEntity = async () => {
      throw new MediaProviderError('PROVIDER_ERROR', 'relation "public.profiles" violates constraint xyz', {
        retryable: true,
        httpStatus: 503,
      });
    };
    const attachFail = await harness.service.completeUpload(USER_A, auth.data.mediaId);
    expect(attachFail.ok).toBe(false);
    expect(attachFail.httpStatus).toBe(503);
    if (!attachFail.ok) {
      expect(attachFail.error.error).not.toContain('public.profiles');
      expect(attachFail.error.error).not.toContain('constraint xyz');
    }
    expect((await harness.repo.findById(auth.data.mediaId))?.status).toBe('ready');

    // Storage failure during completeUpload with secondary markFailed DB outage returns structured 502 without leaking raw error
    const auth2 = await harness.service.authorizeUpload(USER_A, {
      purpose: 'venue_photo',
      mimeType: 'image/png',
      byteSize: 2048,
      clientRequestId: '50000000-0000-4000-8000-000000000002',
    });
    expect(auth2.ok).toBe(true);
    if (!auth2.ok) return;
    harness.provider.headObject = async () => {
      throw new MediaProviderError('PROVIDER_ERROR', 'INTERNAL_SECRET_HOST_5432_DETAIL', {
        retryable: true,
        httpStatus: 502,
      });
    };
    harness.repo.markFailed = async () => {
      throw new MediaProviderError('PROVIDER_ERROR', 'DB_DOWN_DURING_MARK_FAILED', {
        retryable: true,
        httpStatus: 503,
      });
    };
    const compFail = await harness.service.completeUpload(USER_A, auth2.data.mediaId);
    expect(compFail.ok).toBe(false);
    expect(compFail.httpStatus).toBe(502);
    if (!compFail.ok) {
      expect(compFail.error.error).not.toContain('INTERNAL_SECRET_HOST_5432_DETAIL');
      expect(compFail.error.error).not.toContain('DB_DOWN_DURING_MARK_FAILED');
    }
  });

  it('HIGH-1: completeUpload retry repairs failed attachment, avoids duplicate venue_photos, and prevents stale avatar retries from overwriting newer avatars', async () => {
    const harness = createHarness();
    const venueId = '77777777-7777-4777-8777-777777777701';
    const vpAuth = await harness.service.authorizeUpload(USER_A, {
      purpose: 'venue_photo',
      mimeType: 'image/png',
      byteSize: 2048,
      clientRequestId: '60000000-0000-4000-8000-000000000001',
      entityId: venueId,
    });
    expect(vpAuth.ok).toBe(true);
    if (!vpAuth.ok) return;

    await harness.provider.putObject({
      objectKey: vpAuth.data.objectKey,
      body: buildTestPng(400, 400),
      contentType: 'image/png',
      cacheControl: 'public, max-age=31536000, immutable',
    });

    let failAttachOnce = true;
    harness.repo.attachMediaToEntity = async ({ record, canonicalUrl }) => {
      const live = await harness.repo.findById(record.id);
      if (!live || live.status !== 'ready' || live.deletionStatus !== 'active') {
        throw new MediaProviderError('CONFLICT', 'Media no longer active', {
          retryable: false,
          httpStatus: 409,
        });
      }
      if (failAttachOnce) {
        failAttachOnce = false;
        throw new MediaProviderError('PROVIDER_ERROR', 'Transient insert timeout', {
          retryable: true,
          httpStatus: 503,
        });
      }
      if (record.purpose === 'venue_photo') {
        for (const existing of harness.repo.venuePhotos.values()) {
          if (existing.media_id === record.id) return;
        }
        harness.repo.venuePhotos.set(`vp-${harness.repo.venuePhotos.size + 1}`, {
          id: `vp-${harness.repo.venuePhotos.size + 1}`,
          media_id: record.id,
          media_url: canonicalUrl,
        });
      }
    };

    // Attempt 1: markReady succeeds, attach fails -> 503 retryable, 0 venue_photos rows
    const first = await harness.service.completeUpload(USER_A, vpAuth.data.mediaId, {
      photoType: 'cabinet',
    });
    expect(first.ok).toBe(false);
    expect(first.httpStatus).toBe(503);
    expect(harness.repo.venuePhotos.size).toBe(0);

    // Attempt 2 (retry): repairs missing attachment and returns 200 OK
    const second = await harness.service.completeUpload(USER_A, vpAuth.data.mediaId, {
      photoType: 'cabinet',
    });
    expect(second.ok).toBe(true);
    expect(second.httpStatus).toBe(200);
    expect(harness.repo.venuePhotos.size).toBe(1);

    // Attempt 3 (repeated retry): idempotent no-op, still exactly 1 venue_photos row
    const third = await harness.service.completeUpload(USER_A, vpAuth.data.mediaId, {
      photoType: 'cabinet',
    });
    expect(third.ok).toBe(true);
    expect(harness.repo.venuePhotos.size).toBe(1);

    // SupabaseMediaRepository.attachMediaToEntity: stale avatar retry never overwrites a newer avatar,
    // and venue_photo dedupes by media_id before inserting.
    const profileUpdates: Array<{ payload: unknown; filter: string }> = [];
    const venuePhotoInserts: unknown[] = [];
    const olderAvatarId = '88888888-8888-4888-8888-888888888801';
    const newerAvatarId = '88888888-8888-4888-8888-888888888802';
    const existingVpId = '88888888-8888-4888-8888-888888888803';
    const dbMediaRows: Record<string, Record<string, unknown>> = {
      [olderAvatarId]: {
        id: olderAvatarId,
        owner_id: USER_A.id,
        provider: 'cloudflare_r2',
        bucket: 'rhyvia-media-staging',
        object_key: `m/av/2026/12/${olderAvatarId}/src.png`,
        purpose: 'avatar',
        visibility: 'public',
        mime_type: 'image/png',
        expected_byte_size: 1024,
        byte_size: 1024,
        width: 256,
        height: 256,
        orientation: 1,
        sha256_checksum: 'a'.repeat(64),
        exif_stripped: true,
        variants: { thumb: 'https://media-staging.rhyvia.app/old.png' },
        status: 'ready',
        deletion_status: 'active',
        client_request_id: null,
        entity_type: 'profile',
        entity_id: USER_A.id,
        upload_expires_at: '2026-12-04T10:05:00.000Z',
        finalized_at: '2026-12-04T10:00:00.000Z',
        deleted_at: null,
        failure_code: null,
        created_at: '2026-12-04T10:00:00.000Z',
        updated_at: '2026-12-04T10:00:00.000Z',
      },
      [newerAvatarId]: {
        id: newerAvatarId,
        owner_id: USER_A.id,
        provider: 'cloudflare_r2',
        bucket: 'rhyvia-media-staging',
        object_key: `m/av/2026/12/${newerAvatarId}/src.png`,
        purpose: 'avatar',
        visibility: 'public',
        mime_type: 'image/png',
        expected_byte_size: 1024,
        byte_size: 1024,
        width: 256,
        height: 256,
        orientation: 1,
        sha256_checksum: 'b'.repeat(64),
        exif_stripped: true,
        variants: { thumb: 'https://media-staging.rhyvia.app/new.png' },
        status: 'ready',
        deletion_status: 'active',
        client_request_id: null,
        entity_type: 'profile',
        entity_id: USER_A.id,
        upload_expires_at: '2026-12-04T10:15:00.000Z',
        finalized_at: '2026-12-04T10:10:00.000Z',
        deleted_at: null,
        failure_code: null,
        created_at: '2026-12-04T10:10:00.000Z',
        updated_at: '2026-12-04T10:10:00.000Z',
      },
      [existingVpId]: {
        id: existingVpId,
        owner_id: USER_A.id,
        provider: 'cloudflare_r2',
        bucket: 'rhyvia-media-staging',
        object_key: `m/vp/2026/12/${existingVpId}/src.png`,
        purpose: 'venue_photo',
        visibility: 'public',
        mime_type: 'image/png',
        expected_byte_size: 1024,
        byte_size: 1024,
        width: 400,
        height: 400,
        orientation: 1,
        sha256_checksum: 'c'.repeat(64),
        exif_stripped: true,
        variants: { detail: 'https://media-staging.rhyvia.app/vp.png' },
        status: 'ready',
        deletion_status: 'active',
        client_request_id: null,
        entity_type: 'venue',
        entity_id: venueId,
        upload_expires_at: '2026-12-04T10:15:00.000Z',
        finalized_at: '2026-12-04T10:10:00.000Z',
        deleted_at: null,
        failure_code: null,
        created_at: '2026-12-04T10:10:00.000Z',
        updated_at: '2026-12-04T10:10:00.000Z',
      },
    };
    const fakeAdmin = {
      from: (table: string) => {
        if (table === 'media_objects') {
          return {
            select: () => ({
              eq: (_col: string, val: string) => ({
                maybeSingle: async () => ({ data: dbMediaRows[val] ?? null, error: null }),
              }),
            }),
          };
        }
        if (table === 'profiles') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: { avatar_media_id: newerAvatarId }, error: null }),
              }),
            }),
            update: (payload: unknown) => ({
              eq: () => ({
                eq: async (_c: string, prev: string) => {
                  profileUpdates.push({ payload, filter: `eq:${prev}` });
                  return { error: null };
                },
                is: async () => {
                  profileUpdates.push({ payload, filter: 'is:null' });
                  return { error: null };
                },
              }),
            }),
          };
        }
        if (table === 'venue_photos') {
          return {
            select: () => ({
              eq: (_col: string, val: string) => ({
                limit: () => ({
                  maybeSingle: async () => ({
                    data: val === existingVpId ? { id: 'existing-vp-row' } : null,
                    error: null,
                  }),
                }),
              }),
            }),
            insert: async (payload: unknown) => {
              venuePhotoInserts.push(payload);
              return { error: null };
            },
          };
        }
        throw new Error(`Unexpected table ${table}`);
      },
    } as unknown as ConstructorParameters<typeof SupabaseMediaRepository>[0];

    const sbRepo = new SupabaseMediaRepository(fakeAdmin);
    const oldRec = (await sbRepo.findById(olderAvatarId))!;
    await sbRepo.attachMediaToEntity({
      record: oldRec,
      actorId: USER_A.id,
      canonicalUrl: 'https://media-staging.rhyvia.app/old.png',
    });
    expect(profileUpdates).toHaveLength(0); // stale retry did NOT overwrite newer avatar

    const vpRec = (await sbRepo.findById(existingVpId))!;
    await sbRepo.attachMediaToEntity({
      record: vpRec,
      actorId: USER_A.id,
      canonicalUrl: 'https://media-staging.rhyvia.app/vp.png',
      photoType: 'cabinet',
    });
    expect(venuePhotoInserts).toHaveLength(0); // existing venue_photo skipped (no duplicate)
  });

  it('HIGH-2: concurrent deleteMedia during processing prevents markReady resurrection, cleans up R2, and avoids attaching deleted media', async () => {
    const harness = createHarness();
    const auth = await harness.service.authorizeUpload(USER_A, {
      purpose: 'avatar',
      mimeType: 'image/png',
      byteSize: 2048,
      clientRequestId: '70000000-0000-4000-8000-000000000001',
    });
    expect(auth.ok).toBe(true);
    if (!auth.ok) return;

    await harness.provider.putObject({
      objectKey: auth.data.objectKey,
      body: buildTestPng(400, 400),
      contentType: 'image/png',
      cacheControl: 'public, max-age=31536000, immutable',
    });

    const attachSpy = vi.fn().mockResolvedValue(undefined);
    harness.repo.attachMediaToEntity = attachSpy;

    // Ordering A: deleteMedia arrives while completeUpload is mid-processing (right before putObject finishes)
    const origPut = harness.provider.putObject.bind(harness.provider);
    let deleteResult: Awaited<ReturnType<MediaService['deleteMedia']>> | null = null;
    harness.provider.putObject = async (input) => {
      const putRes = await origPut(input);
      // Simulate concurrent DELETE arriving while media_objects.status === 'processing'
      deleteResult = await harness.service.deleteMedia(USER_A, auth.data.mediaId);
      return putRes;
    };

    const completeRes = await harness.service.completeUpload(USER_A, auth.data.mediaId);
    // deleteMedia queued deletion (202) instead of falsely claiming 200 deleted during processing
    expect(deleteResult).not.toBeNull();
    expect(deleteResult!.ok).toBe(true);
    expect(deleteResult!.httpStatus).toBe(202);
    // completeUpload lost conditional markReady -> returned 409 CONFLICT, cleaned up R2 object, and did NOT attach
    expect(completeRes.ok).toBe(false);
    expect(completeRes.httpStatus).toBe(409);
    if (!completeRes.ok) expect(completeRes.error.code).toBe('CONFLICT');
    expect(attachSpy).not.toHaveBeenCalled();
    expect(harness.provider.objects.has(auth.data.objectKey)).toBe(false);
    expect((await harness.repo.findById(auth.data.mediaId))?.status).toBe('pending_delete');

    // Ordering B: completeUpload loses markReady AND immediate cleanup deleteObject fails -> enqueues outbox fallback
    const auth2 = await harness.service.authorizeUpload(USER_A, {
      purpose: 'avatar',
      mimeType: 'image/png',
      byteSize: 2048,
      clientRequestId: '70000000-0000-4000-8000-000000000002',
    });
    expect(auth2.ok).toBe(true);
    if (!auth2.ok) return;
    await harness.provider.putObject({
      objectKey: auth2.data.objectKey,
      body: buildTestPng(400, 400),
      contentType: 'image/png',
      cacheControl: 'public, max-age=31536000, immutable',
    });
    harness.provider.putObject = async (input) => {
      const putRes = await origPut(input);
      // Simulate record already marked deleted before markReady, and next deleteObject throws
      await harness.repo.markDeleted(auth2.data.mediaId, '2026-12-04T10:00:01.000Z');
      harness.provider.failNextDelete = true;
      return putRes;
    };
    const lostRaceRes = await harness.service.completeUpload(USER_A, auth2.data.mediaId);
    expect(lostRaceRes.ok).toBe(false);
    expect(lostRaceRes.httpStatus).toBe(409);
    expect(
      [...harness.repo.outbox.values()].some((j) => j.mediaObjectId === auth2.data.mediaId)
    ).toBe(true);
  });

  it('MEDIUM-6: outbox-drain detaches lingering entity references even when caller never retries DELETE, and retries job if detach fails', async () => {
    const harness = createHarness();
    const vp = await seedReadyMedia(harness, 'venue_photo', '80000000-0000-4000-8000-000000000001');
    harness.repo.venuePhotos.set('vp-outbox', {
      id: 'vp-outbox',
      media_id: vp.mediaId,
      media_url: 'https://media-staging.rhyvia.app/vp-outbox.png',
    });

    // Initial DELETE hits R2 failure AND fails during detachMediaFromEntities -> caller gets 503 and never retries
    harness.provider.failNextDelete = true;
    harness.repo.failNextDetach = new MediaProviderError('PROVIDER_ERROR', 'Transient DB failure', {
      retryable: true,
      httpStatus: 503,
    });
    const failedDel = await harness.service.deleteMedia(USER_A, vp.mediaId);
    expect(failedDel.ok).toBe(false);
    expect(failedDel.httpStatus).toBe(503);
    expect(harness.repo.outbox.size).toBe(1);
    expect(harness.repo.venuePhotos.has('vp-outbox')).toBe(true);

    // Outbox run #1: R2 delete succeeds, but detachMediaFromEntities fails again -> job MUST NOT complete
    harness.repo.failNextDetach = new MediaProviderError('PROVIDER_ERROR', 'Still unavailable', {
      retryable: true,
      httpStatus: 503,
    });
    const drain1 = await harness.service.processDeletionOutboxBatch(10, 60);
    expect(drain1).toEqual({ claimed: 1, completed: 0, retried: 1 });
    expect((await harness.repo.findById(vp.mediaId))?.deletionStatus).toBe('queued');
    expect(harness.repo.venuePhotos.has('vp-outbox')).toBe(true);

    // Outbox run #2: detach succeeds -> cleans up venue_photos row and completes job with zero redundant jobs
    const drain2 = await harness.service.processDeletionOutboxBatch(10, 60);
    expect(drain2).toEqual({ claimed: 1, completed: 1, retried: 0 });
    expect((await harness.repo.findById(vp.mediaId))?.deletionStatus).toBe('deleted');
    expect(harness.repo.venuePhotos.has('vp-outbox')).toBe(false);
    expect(harness.repo.outbox.size).toBe(1);
  });

  it('MEDIUM-5 & Low-1: maps service_role 42501 to 503 (not 403), catches presign errors, and tests DELETE route error headers', async () => {
    const harness = createHarness();
    // Service-role 42501 maps to 503 INTERNAL_ERROR (not misleading client 403 FORBIDDEN)
    harness.repo.failNextFindById = new MediaProviderError('AUTH_ERROR', 'permission denied for table media_objects', {
      retryable: false,
      httpStatus: 403,
    });
    const permFail = await harness.service.deleteMedia(USER_A, '33333333-3333-4333-8333-333333333301');
    expect(permFail.ok).toBe(false);
    expect(permFail.httpStatus).toBe(503);
    if (!permFail.ok) {
      expect(permFail.error.code).toBe('INTERNAL_ERROR');
      expect(permFail.error.retryable).toBe(false);
      expect(permFail.error.error).not.toContain('permission denied');
    }

    // Presign failure in authorizeUpload is caught and returned as structured error (no unhandled throw)
    harness.provider.createPresignedUpload = async () => {
      throw new MediaProviderError('NETWORK_ERROR', 'RAW_SIGNING_SECRET_DETAIL', {
        retryable: true,
        httpStatus: 503,
      });
    };
    const presignFail = await harness.service.authorizeUpload(USER_A, {
      purpose: 'avatar',
      mimeType: 'image/png',
      byteSize: 1024,
      clientRequestId: '90000000-0000-4000-8000-000000000001',
    });
    expect(presignFail.ok).toBe(false);
    expect(presignFail.httpStatus).toBe(503);
    if (!presignFail.ok) {
      expect(presignFail.error.error).not.toContain('RAW_SIGNING_SECRET_DETAIL');
    }

    // Route-level DELETE /api/v1/media/[mediaId] tests: unauthenticated 401, 200 success, 503 cleanup failure, and unexpected 500
    const actorSpy = vi.spyOn(supabaseRepoModule, 'resolveMediaApiActor');
    const cfgSpy = vi.spyOn(supabaseRepoModule, 'createConfiguredMediaService');
    try {
      actorSpy.mockResolvedValueOnce(null);
      const r401 = await deleteMediaRoute(
        new Request('https://rhyvia.app/api/v1/media/33333333-3333-4333-8333-333333333301', { method: 'DELETE' }),
        { params: Promise.resolve({ mediaId: '33333333-3333-4333-8333-333333333301' }) }
      );
      expect(r401.status).toBe(401);
      expect(r401.headers.get('cache-control')).toContain('no-store');

      actorSpy.mockRejectedValueOnce(new Error('RAW_SUPABASE_AUTH_FAILURE'));
      const r500 = await deleteMediaRoute(
        new Request('https://rhyvia.app/api/v1/media/33333333-3333-4333-8333-333333333301', { method: 'DELETE' }),
        { params: Promise.resolve({ mediaId: '33333333-3333-4333-8333-333333333301' }) }
      );
      expect(r500.status).toBe(500);
      expect(r500.headers.get('cache-control')).toContain('no-store');
      const body500 = await r500.json();
      expect(body500.code).toBe('INTERNAL_ERROR');
      expect(body500.error).not.toContain('RAW_SUPABASE_AUTH_FAILURE');

      const routeHarness = createHarness();
      const seeded = await seedReadyMedia(routeHarness, 'avatar', '90000000-0000-4000-8000-000000000002');
      actorSpy.mockResolvedValueOnce(USER_A);
      cfgSpy.mockReturnValueOnce({ ok: true, service: routeHarness.service });
      const r200 = await deleteMediaRoute(
        new Request(`https://rhyvia.app/api/v1/media/${seeded.mediaId}`, { method: 'DELETE' }),
        { params: Promise.resolve({ mediaId: seeded.mediaId }) }
      );
      expect(r200.status).toBe(200);
      expect(r200.headers.get('cache-control')).toContain('no-store');
      expect((await r200.json()).deletionStatus).toBe('deleted');
    } finally {
      actorSpy.mockRestore();
      cfgSpy.mockRestore();
    }
  });
});
