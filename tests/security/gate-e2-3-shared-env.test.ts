// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { validateCloudflareR2Config } from '@/lib/media/config';
import { MediaProviderError, type MediaStorageProvider } from '@/lib/media/provider';
import { MediaService, type MediaRepository } from '@/lib/media/service';
import {
  createConfiguredMediaService,
  SupabaseMediaRepository,
} from '@/lib/media/supabase-repository';
import type {
  MediaDeletionOutboxRecord,
  MediaObjectRecord,
  MediaProviderName,
  MediaStorageScope,
} from '@/lib/media/types';
import {
  computeWorkerHmacSignature,
  resetWorkerReplayCacheForTests,
} from '@/lib/media/worker-auth';
import {
  assertBucketsSafeForRuntime,
  resolveAppEnvironment,
  verifyOutboxWorkerEnvironment,
} from '@/lib/security/runtime-env';
import { POST as outboxDrainPost } from '@/app/api/v1/media/internal/outbox-drain/route';
import { GET as mediaUrlGet } from '@/app/api/v1/media/[mediaId]/url/route';
import {
  buildPrivacySafePushPayload,
  dispatchClaimedBatch,
  parseAllowedPushEnvironments,
  resolveCanonicalOrigin,
  resolvePushDryRunMode,
  type ClaimedDelivery,
} from '@/lib/mobile/push-dispatch';
import {
  enqueueMediaDeletionsIdempotently,
  evaluateAccountLifecycleOriginGuard,
  executeAccountDeletion,
} from '@/lib/mobile/account-lifecycle';

const USER_A = { id: '11111111-1111-4111-8111-111111111111', role: 'user' as const, is_banned: false };

function makeBucketProvider(
  providerName: MediaProviderName,
  bucket: string,
  options: {
    existingKeys?: string[];
    failDeletes?: boolean;
    deleteErrorCode?: MediaProviderError['code'];
  } = {}
): MediaStorageProvider & {
  deletedKeys: string[];
  existing: Set<string>;
  failDeletes: boolean;
} {
  const existing = new Set(options.existingKeys ?? []);
  const deletedKeys: string[] = [];
  const state = { failDeletes: Boolean(options.failDeletes) };

  return {
    providerName,
    bucket,
    deletedKeys,
    existing,
    get failDeletes() {
      return state.failDeletes;
    },
    set failDeletes(val: boolean) {
      state.failDeletes = val;
    },
    createPresignedUpload: vi.fn().mockResolvedValue({
      method: 'PUT' as const,
      url: `https://r2.example/${bucket}/upload`,
      headers: {},
      expiresAt: '2099-01-01T00:05:00Z',
    }),
    createPresignedDownload: vi.fn().mockResolvedValue({
      url: `https://r2.example/${bucket}/download`,
      expiresAt: '2099-01-01T00:05:00Z',
    }),
    headObject: vi.fn().mockResolvedValue(null),
    getObjectBytes: vi.fn().mockResolvedValue(null),
    putObject: vi.fn().mockResolvedValue({ etag: '"e"', byteSize: 10 }),
    deleteObject: vi.fn().mockImplementation(async (objectKey: string) => {
      deletedKeys.push(objectKey);
      if (state.failDeletes) {
        throw new MediaProviderError(
          options.deleteErrorCode ?? 'PROVIDER_ERROR',
          `Simulated delete failure on ${bucket}`,
          { retryable: true, httpStatus: 503 }
        );
      }
      if (!existing.has(objectKey)) {
        // Mirrors R2 HTTP 404 -> alreadyMissing: true
        return { deleted: true, alreadyMissing: true };
      }
      existing.delete(objectKey);
      return { deleted: true, alreadyMissing: false };
    }),
  };
}

class SharedInMemoryMediaRepository implements MediaRepository {
  records = new Map<string, MediaObjectRecord>();
  outbox = new Map<string, MediaDeletionOutboxRecord>();
  ignoreClaimScope = false;
  ignoreSweepScope = false;
  markProcessingCalls: string[] = [];
  enqueueCalls: string[] = [];
  detachCalls: string[] = [];

  async findById(mediaId: string): Promise<MediaObjectRecord | null> {
    return this.records.get(mediaId) ?? null;
  }
  async findByOwnerAndClientRequestId(
    ownerId: string,
    clientRequestId: string
  ): Promise<MediaObjectRecord | null> {
    for (const rec of this.records.values()) {
      if (rec.ownerId === ownerId && rec.clientRequestId === clientRequestId) {
        return rec;
      }
    }
    return null;
  }
  async getUserQuotaUsage() {
    return { activeObjectCount: 0, activeTotalBytes: 0, recentAuthorizations: 0 };
  }
  async createPendingMedia(): Promise<MediaObjectRecord> {
    throw new Error('not used');
  }
  async markProcessing(mediaId: string): Promise<boolean> {
    this.markProcessingCalls.push(mediaId);
    const rec = this.records.get(mediaId);
    if (!rec || rec.status !== 'pending_upload') return false;
    rec.status = 'processing';
    return true;
  }
  async markReady(): Promise<MediaObjectRecord | null> {
    throw new Error('not used');
  }
  async markFailed(mediaId: string, failureCode: string): Promise<void> {
    const rec = this.records.get(mediaId);
    if (rec && rec.status === 'processing') {
      rec.status = 'failed';
      rec.failureCode = failureCode;
    }
  }
  nowIso = '2026-12-03T12:00:00.000Z';
  retryBackoffMs = 0;

  async markDeleted(
    mediaId: string,
    deletedAt: string,
    allowedCurrentStatuses?: readonly MediaObjectRecord['status'][]
  ): Promise<boolean> {
    const rec = this.records.get(mediaId);
    if (!rec) return false;
    if (
      allowedCurrentStatuses &&
      allowedCurrentStatuses.length > 0 &&
      !allowedCurrentStatuses.includes(rec.status)
    ) {
      return false;
    }
    if (rec.status === 'deleted') {
      return true;
    }
    rec.status = 'deleted';
    rec.deletionStatus = 'deleted';
    rec.deletedAt = deletedAt;
    return true;
  }
  async detachMediaFromEntities(record: MediaObjectRecord): Promise<void> {
    this.detachCalls.push(record.id);
  }
  async markPendingDeleteAndEnqueue(input: {
    mediaId: string;
    provider: MediaProviderName;
    bucket: string;
    objectKey: string;
    reason: MediaDeletionOutboxRecord['reason'];
    lastErrorCode?: string | null;
    forceEnqueueIfDeleted?: boolean;
  }): Promise<void> {
    this.enqueueCalls.push(input.mediaId);
    const rec = this.records.get(input.mediaId);
    if (!rec && !input.forceEnqueueIfDeleted) {
      return;
    }
    if (rec) {
      if (rec.deletionStatus === 'deleted' && !input.forceEnqueueIfDeleted) {
        return;
      }
      if (rec.deletionStatus !== 'deleted') {
        rec.status = 'pending_delete';
        rec.deletionStatus = 'queued';
      }
    }
    for (const existing of this.outbox.values()) {
      if (
        existing.provider === input.provider &&
        existing.bucket === input.bucket &&
        existing.objectKey === input.objectKey &&
        (existing.status === 'pending' || existing.status === 'processing')
      ) {
        if (existing.status === 'processing') {
          throw new MediaProviderError(
            'PROVIDER_ERROR',
            'A media deletion job for this object is currently processing; retry to confirm cleanup.',
            { retryable: true, httpStatus: 503 }
          );
        }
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
    leaseSeconds: number,
    scope: MediaStorageScope
  ): Promise<MediaDeletionOutboxRecord[]> {
    const cleanProvider = scope?.provider?.trim() ?? '';
    const cleanBuckets = (scope?.buckets ?? []).map((b) => b.trim()).filter(Boolean);
    if (!this.ignoreClaimScope && (!cleanProvider || cleanBuckets.length === 0)) {
      throw new MediaProviderError('UNKNOWN_BUCKET', 'OUTBOX_SCOPE_REQUIRED', {
        retryable: false,
        httpStatus: 400,
      });
    }
    const nowMs = Date.parse(this.nowIso);
    const leaseUntil = new Date(nowMs + leaseSeconds * 1000).toISOString();
    const claimed: MediaDeletionOutboxRecord[] = [];
    for (const job of this.outbox.values()) {
      const duePending = job.status === 'pending' && Date.parse(job.nextAttemptAt) <= nowMs;
      const expiredLease =
        job.status === 'processing' &&
        job.leaseExpiresAt !== null &&
        Date.parse(job.leaseExpiresAt) <= nowMs;
      if ((!duePending && !expiredLease) || claimed.length >= limit) continue;
      if (!this.ignoreClaimScope) {
        if (job.provider !== cleanProvider || !cleanBuckets.includes(job.bucket)) {
          continue;
        }
      }
      job.status = 'processing';
      job.attempts += 1;
      job.leaseExpiresAt = leaseUntil;
      claimed.push(job);
    }
    return claimed;
  }
  async completeDeletionJob(
    jobId: string,
    succeeded: boolean,
    errorCode?: string | null
  ): Promise<void> {
    const job = this.outbox.get(jobId);
    if (!job) {
      throw new MediaProviderError('NOT_FOUND', 'Outbox job was not found during completion', {
        retryable: false,
        httpStatus: 404,
      });
    }
    if (job.status === 'completed') {
      return;
    }
    job.leaseExpiresAt = null;
    if (succeeded) {
      job.status = 'completed';
      job.lastErrorCode = null;
      if (job.mediaObjectId) {
        await this.markDeleted(job.mediaObjectId, this.nowIso);
      }
    } else if (job.attempts >= job.maxAttempts) {
      job.status = 'dead_letter';
      job.lastErrorCode = errorCode ?? 'DELETE_FAILED';
      if (job.mediaObjectId) {
        const rec = this.records.get(job.mediaObjectId);
        if (rec && rec.deletionStatus !== 'deleted') {
          rec.deletionStatus = 'failed';
          rec.failureCode = job.lastErrorCode;
        }
      }
    } else {
      job.status = 'pending';
      job.lastErrorCode = errorCode ?? 'DELETE_FAILED';
      job.nextAttemptAt = new Date(
        Date.parse(this.nowIso) + this.retryBackoffMs * job.attempts
      ).toISOString();
    }
  }
  async listExpiredPendingUploads(
    nowIso: string,
    limit: number,
    scope: MediaStorageScope
  ): Promise<MediaObjectRecord[]> {
    const nowMs = Date.parse(nowIso);
    return [...this.records.values()]
      .filter((r) => {
        if (r.status !== 'pending_upload' || Date.parse(r.uploadExpiresAt) > nowMs) return false;
        if (!this.ignoreSweepScope) {
          return r.provider === scope.provider && scope.buckets.includes(r.bucket);
        }
        return true;
      })
      .slice(0, limit);
  }
}

function makeMediaRecord(overrides: Partial<MediaObjectRecord> = {}): MediaObjectRecord {
  return {
    id: '22222222-2222-4222-8222-222222222222',
    ownerId: USER_A.id,
    provider: 'cloudflare_r2',
    bucket: 'rhyvia',
    objectKey: 'm/vp/2026/12/22222222-2222-4222-8222-222222222222/src.png',
    purpose: 'venue_photo',
    visibility: 'public',
    mimeType: 'image/png',
    expectedByteSize: 1024,
    byteSize: 1024,
    width: 400,
    height: 300,
    orientation: 1,
    sha256Checksum: 'abc',
    exifStripped: true,
    variants: {},
    status: 'ready',
    deletionStatus: 'active',
    clientRequestId: null,
    entityType: 'venue',
    entityId: null,
    uploadExpiresAt: '2026-12-03T00:00:00.000Z',
    finalizedAt: '2026-12-03T00:00:00.000Z',
    deletedAt: null,
    failureCode: null,
    createdAt: '2026-12-03T00:00:00.000Z',
    updatedAt: '2026-12-03T00:00:00.000Z',
    ...overrides,
  };
}

function makeService(
  repo: MediaRepository,
  publicProvider: MediaStorageProvider,
  privateProvider: MediaStorageProvider
): MediaService {
  return new MediaService({
    repository: repo,
    provider: publicProvider,
    privateProvider,
    delivery: {
      publicBaseUrl: 'https://media.rhyvia.app',
      imagesTransformEnabled: false,
      imagesTransformBaseUrl: null,
      uploadTtlSeconds: 300,
      signedReadTtlSeconds: 300,
    },
    now: () => new Date('2026-12-03T12:00:00.000Z'),
  });
}

describe('Gate E2.3 — R-01 Deterministic Media Storage Routing & Outbox Isolation', () => {
  it('rejects unknown bucket fail-closed on direct delete and outbox drain without calling fallback bucket (wrong-bucket 404 prevented)', async () => {
    const repo = new SharedInMemoryMediaRepository();
    repo.ignoreClaimScope = true; // Simulate pre-migration or misbehaving claim returning a foreign bucket

    const prodKey = 'm/vp/2026/12/22222222-2222-4222-8222-222222222222/src.png';
    // Staging providers do NOT contain prodKey — if fallback ran, they would return 404 (alreadyMissing: true)!
    const stagingPublic = makeBucketProvider('cloudflare_r2', 'rhyvia-media-staging', { existingKeys: [] });
    const stagingPrivate = makeBucketProvider('cloudflare_r2', 'rhyvia-media-private-staging', { existingKeys: [] });
    const stagingService = makeService(repo, stagingPublic, stagingPrivate);

    const prodRecord = makeMediaRecord({ bucket: 'rhyvia', objectKey: prodKey });
    repo.records.set(prodRecord.id, prodRecord);

    // 1. Direct deleteMedia from staging on a production record must fail closed with 409 STORAGE_ROUTE_MISMATCH
    const directRes = await stagingService.deleteMedia(USER_A, prodRecord.id);
    expect(directRes.ok).toBe(false);
    if (!directRes.ok) {
      expect(directRes.httpStatus).toBe(409);
      expect(directRes.error.code).toBe('STORAGE_ROUTE_MISMATCH');
    }
    expect(stagingPublic.deletedKeys).toHaveLength(0);
    expect(stagingPrivate.deletedKeys).toHaveLength(0);
    expect(repo.detachCalls).toHaveLength(0);
    expect(repo.records.get(prodRecord.id)?.deletionStatus).toBe('active');

    // 1b. Even an already-deleted foreign-bucket production record must fail closed with
    //     409 STORAGE_ROUTE_MISMATCH before touching shared entity tables via detachMediaFromEntities
    const prodDeletedRecord = makeMediaRecord({
      id: '33333333-3333-4333-8333-333333333399',
      bucket: 'rhyvia',
      objectKey: 'm/vp/2026/12/33333333-3333-4333-8333-333333333399/src.webp',
      status: 'deleted',
      deletionStatus: 'deleted',
    });
    repo.records.set(prodDeletedRecord.id, prodDeletedRecord);
    const replayForeignRes = await stagingService.deleteMedia(USER_A, prodDeletedRecord.id);
    expect(replayForeignRes.ok).toBe(false);
    if (!replayForeignRes.ok) {
      expect(replayForeignRes.httpStatus).toBe(409);
      expect(replayForeignRes.error.code).toBe('STORAGE_ROUTE_MISMATCH');
    }
    expect(repo.detachCalls).toHaveLength(0);

    // 2. Outbox job for production bucket 'rhyvia' forced into staging worker -> fails closed (UNKNOWN_BUCKET)
    repo.outbox.set('job-prod', {
      id: 'job-prod',
      mediaObjectId: prodRecord.id,
      provider: 'cloudflare_r2',
      bucket: 'rhyvia',
      objectKey: prodKey,
      reason: 'account_delete',
      status: 'pending',
      attempts: 0,
      maxAttempts: 3,
      nextAttemptAt: new Date(0).toISOString(),
      leaseExpiresAt: null,
      lastErrorCode: null,
    });

    const batch = await stagingService.processDeletionOutboxBatch(10, 60);
    expect(batch).toEqual({ claimed: 1, completed: 0, retried: 1, routingRejected: 1 });
    // CRITICAL: zero DeleteObject calls sent to wrong bucket; never treated as 404 alreadyMissing
    expect(stagingPublic.deletedKeys).toHaveLength(0);
    expect(stagingPrivate.deletedKeys).toHaveLength(0);

    const job = repo.outbox.get('job-prod')!;
    expect(job.status).toBe('pending');
    expect(job.lastErrorCode).toBe('UNKNOWN_BUCKET');
    expect(job.provider).toBe('cloudflare_r2');
    expect(job.bucket).toBe('rhyvia');
    expect(job.objectKey).toBe(prodKey);
  });

  it('rejects provider mismatch (legacy supabase_storage outbox record) without touching R2 or silently reinterpreting it', async () => {
    const repo = new SharedInMemoryMediaRepository();
    repo.ignoreClaimScope = true;

    const prodPublic = makeBucketProvider('cloudflare_r2', 'rhyvia');
    const prodPrivate = makeBucketProvider('cloudflare_r2', 'rhyvia-media-private');
    const prodService = makeService(repo, prodPublic, prodPrivate);

    repo.outbox.set('job-legacy', {
      id: 'job-legacy',
      mediaObjectId: null,
      provider: 'supabase_storage',
      bucket: 'report-media',
      objectKey: '11111111-1111-4111-8111-111111111111/old.jpg',
      reason: 'account_delete',
      status: 'pending',
      attempts: 0,
      maxAttempts: 2,
      nextAttemptAt: new Date(0).toISOString(),
      leaseExpiresAt: null,
      lastErrorCode: null,
    });

    // Attempt 1 -> pending with PROVIDER_MISMATCH
    const first = await prodService.processDeletionOutboxBatch(10, 60);
    expect(first).toEqual({ claimed: 1, completed: 0, retried: 1, routingRejected: 1 });
    expect(prodPublic.deletedKeys).toHaveLength(0);
    expect(prodPrivate.deletedKeys).toHaveLength(0);
    expect(repo.outbox.get('job-legacy')?.lastErrorCode).toBe('PROVIDER_MISMATCH');

    // Attempt 2 (reaches maxAttempts=2) -> dead_letter preserving original storage identity
    const second = await prodService.processDeletionOutboxBatch(10, 60);
    expect(second).toEqual({ claimed: 1, completed: 0, retried: 1, routingRejected: 1 });
    const dead = repo.outbox.get('job-legacy')!;
    expect(dead.status).toBe('dead_letter');
    expect(dead.lastErrorCode).toBe('PROVIDER_MISMATCH');
    expect(dead.provider).toBe('supabase_storage');
    expect(dead.bucket).toBe('report-media');
    expect(dead.objectKey).toBe('11111111-1111-4111-8111-111111111111/old.jpg');
  });

  it('accepts alreadyMissing (404) ONLY after verifying the exact intended provider and bucket', async () => {
    const repo = new SharedInMemoryMediaRepository();
    const prodPublic = makeBucketProvider('cloudflare_r2', 'rhyvia', { existingKeys: [] });
    const prodPrivate = makeBucketProvider('cloudflare_r2', 'rhyvia-media-private', { existingKeys: [] });
    const prodService = makeService(repo, prodPublic, prodPrivate);

    const key = 'm/rm/2026/12/33333333-3333-4333-8333-333333333333/src.png';
    const privRec = makeMediaRecord({
      id: '33333333-3333-4333-8333-333333333333',
      bucket: 'rhyvia-media-private',
      purpose: 'report_media',
      visibility: 'private',
      objectKey: key,
    });
    repo.records.set(privRec.id, privRec);
    repo.outbox.set('job-priv-404', {
      id: 'job-priv-404',
      mediaObjectId: privRec.id,
      provider: 'cloudflare_r2',
      bucket: 'rhyvia-media-private',
      objectKey: key,
      reason: 'user_delete',
      status: 'pending',
      attempts: 0,
      maxAttempts: 3,
      nextAttemptAt: new Date(0).toISOString(),
      leaseExpiresAt: null,
      lastErrorCode: null,
    });

    const res = await prodService.processDeletionOutboxBatch(10, 60);
    expect(res).toEqual({ claimed: 1, completed: 1, retried: 0 });
    expect(prodPublic.deletedKeys).toHaveLength(0);
    expect(prodPrivate.deletedKeys).toEqual([key]);
    expect(repo.outbox.get('job-priv-404')?.status).toBe('completed');
    expect(repo.records.get(privRec.id)?.deletionStatus).toBe('deleted');
  });

  it('preserves original storage identity across retries and dead-letter on transient provider failures', async () => {
    const repo = new SharedInMemoryMediaRepository();
    const key = 'm/vp/2026/12/44444444-4444-4444-8444-444444444444/src.png';
    const prodPublic = makeBucketProvider('cloudflare_r2', 'rhyvia', {
      existingKeys: [key],
      failDeletes: true,
      deleteErrorCode: 'TIMEOUT',
    });
    const prodPrivate = makeBucketProvider('cloudflare_r2', 'rhyvia-media-private');
    const prodService = makeService(repo, prodPublic, prodPrivate);

    const rec = makeMediaRecord({
      id: '44444444-4444-4444-8444-444444444444',
      bucket: 'rhyvia',
      objectKey: key,
    });
    repo.records.set(rec.id, rec);
    repo.outbox.set('job-retry', {
      id: 'job-retry',
      mediaObjectId: rec.id,
      provider: 'cloudflare_r2',
      bucket: 'rhyvia',
      objectKey: key,
      reason: 'mod_delete',
      status: 'pending',
      attempts: 0,
      maxAttempts: 2,
      nextAttemptAt: new Date(0).toISOString(),
      leaseExpiresAt: null,
      lastErrorCode: null,
    });

    const first = await prodService.processDeletionOutboxBatch(10, 60);
    expect(first).toEqual({ claimed: 1, completed: 0, retried: 1 });
    expect(repo.outbox.get('job-retry')?.status).toBe('pending');
    expect(repo.outbox.get('job-retry')?.lastErrorCode).toBe('TIMEOUT');

    const second = await prodService.processDeletionOutboxBatch(10, 60);
    expect(second).toEqual({ claimed: 1, completed: 0, retried: 1 });
    const dead = repo.outbox.get('job-retry')!;
    expect(dead.status).toBe('dead_letter');
    expect(dead.lastErrorCode).toBe('TIMEOUT');
    expect(dead.provider).toBe('cloudflare_r2');
    expect(dead.bucket).toBe('rhyvia');
    expect(dead.objectKey).toBe(key);
    expect(repo.records.get(rec.id)?.deletionStatus).toBe('failed');
  });

  it('strictly separates staging, production, and legacy jobs across claim and expired-upload sweeps in a shared DB', async () => {
    const repo = new SharedInMemoryMediaRepository();
    const stagingKey = 'm/vp/2026/12/55555555-5555-4555-8555-555555555551/src.png';
    const prodKey = 'm/vp/2026/12/55555555-5555-4555-8555-555555555552/src.png';
    const expiredStagingKey = 'm/vp/2026/12/55555555-5555-4555-8555-555555555553/src.png';
    const expiredProdKey = 'm/vp/2026/12/55555555-5555-4555-8555-555555555554/src.png';

    const stagingPub = makeBucketProvider('cloudflare_r2', 'rhyvia-media-staging', { existingKeys: [stagingKey] });
    const stagingPriv = makeBucketProvider('cloudflare_r2', 'rhyvia-media-private-staging');
    const prodPub = makeBucketProvider('cloudflare_r2', 'rhyvia', { existingKeys: [prodKey] });
    const prodPriv = makeBucketProvider('cloudflare_r2', 'rhyvia-media-private');

    const stagingSvc = makeService(repo, stagingPub, stagingPriv);
    const prodSvc = makeService(repo, prodPub, prodPriv);

    // Seed pending outbox jobs for staging, production, and legacy supabase_storage
    repo.outbox.set('job-s', {
      id: 'job-s',
      mediaObjectId: null,
      provider: 'cloudflare_r2',
      bucket: 'rhyvia-media-staging',
      objectKey: stagingKey,
      reason: 'user_delete',
      status: 'pending',
      attempts: 0,
      maxAttempts: 3,
      nextAttemptAt: new Date(0).toISOString(),
      leaseExpiresAt: null,
      lastErrorCode: null,
    });
    repo.outbox.set('job-p', {
      id: 'job-p',
      mediaObjectId: null,
      provider: 'cloudflare_r2',
      bucket: 'rhyvia',
      objectKey: prodKey,
      reason: 'user_delete',
      status: 'pending',
      attempts: 0,
      maxAttempts: 3,
      nextAttemptAt: new Date(0).toISOString(),
      leaseExpiresAt: null,
      lastErrorCode: null,
    });
    repo.outbox.set('job-l', {
      id: 'job-l',
      mediaObjectId: null,
      provider: 'supabase_storage',
      bucket: 'report-media',
      objectKey: 'u1/legacy.jpg',
      reason: 'account_delete',
      status: 'pending',
      attempts: 0,
      maxAttempts: 3,
      nextAttemptAt: new Date(0).toISOString(),
      leaseExpiresAt: null,
      lastErrorCode: null,
    });

    // Seed expired pending uploads for both staging & production
    const expS = makeMediaRecord({
      id: '55555555-5555-4555-8555-555555555553',
      bucket: 'rhyvia-media-staging',
      objectKey: expiredStagingKey,
      status: 'pending_upload',
      uploadExpiresAt: '2026-12-03T11:00:00.000Z',
    });
    const expP = makeMediaRecord({
      id: '55555555-5555-4555-8555-555555555554',
      bucket: 'rhyvia',
      objectKey: expiredProdKey,
      status: 'pending_upload',
      uploadExpiresAt: '2026-12-03T11:00:00.000Z',
    });
    repo.records.set(expS.id, expS);
    repo.records.set(expP.id, expP);

    // Staging drains ONLY staging job; prod & legacy stay untouched (attempts === 0)
    const sDrain = await stagingSvc.processDeletionOutboxBatch(25, 60);
    expect(sDrain).toEqual({ claimed: 1, completed: 1, retried: 0 });
    expect(stagingPub.deletedKeys).toEqual([stagingKey]);
    expect(repo.outbox.get('job-p')?.status).toBe('pending');
    expect(repo.outbox.get('job-p')?.attempts).toBe(0);
    expect(repo.outbox.get('job-l')?.status).toBe('pending');
    expect(repo.outbox.get('job-l')?.attempts).toBe(0);

    // Even if repository ignores sweep scope, stagingSvc defense-in-depth skips prod expired upload
    repo.ignoreSweepScope = true;
    const sSweep = await stagingSvc.sweepExpiredPendingUploads(25);
    expect(sSweep).toEqual({ swept: 1 });
    expect(repo.records.get(expS.id)?.status).toBe('pending_delete');
    expect(repo.records.get(expP.id)?.status).toBe('pending_upload');

    // Production drains ONLY production job; legacy stays untouched
    const pDrain = await prodSvc.processDeletionOutboxBatch(25, 60);
    expect(pDrain).toEqual({ claimed: 1, completed: 1, retried: 0 });
    expect(prodPub.deletedKeys).toEqual([prodKey]);
    expect(repo.outbox.get('job-l')?.status).toBe('pending');
    expect(repo.outbox.get('job-l')?.attempts).toBe(0);
  });

  it('fails closed in SupabaseMediaRepository when 202612040002 bucket-scoping RPC is missing (PGRST202)', async () => {
    const rpcSpy = vi.fn().mockResolvedValue({
      data: null,
      error: { code: 'PGRST202', message: 'Could not find the function public.claim_media_deletion_jobs(p_allowed_buckets, p_lease_seconds, p_limit, p_provider)' },
    });
    const fakeAdmin = { rpc: rpcSpy } as unknown as ConstructorParameters<typeof SupabaseMediaRepository>[0];
    const repo = new SupabaseMediaRepository(fakeAdmin);

    await expect(
      repo.claimDeletionJobs(10, 60, {
        provider: 'cloudflare_r2',
        buckets: ['rhyvia-media-staging'],
      })
    ).rejects.toMatchObject({
      code: 'UNCONFIGURED',
      httpStatus: 503,
      retryable: false,
      message: expect.stringContaining('OUTBOX_BUCKET_SCOPING_MIGRATION_REQUIRED'),
    });

    // Must NOT fall back to a second unscoped rpc call
    expect(rpcSpy).toHaveBeenCalledTimes(1);
    expect(rpcSpy).toHaveBeenCalledWith('claim_media_deletion_jobs', {
      p_limit: 10,
      p_lease_seconds: 60,
      p_provider: 'cloudflare_r2',
      p_allowed_buckets: ['rhyvia-media-staging'],
    });
  });

  it('rejects empty or missing scope in SupabaseMediaRepository.claimDeletionJobs before invoking RPC', async () => {
    const rpcSpy = vi.fn();
    const fakeAdmin = { rpc: rpcSpy } as unknown as ConstructorParameters<typeof SupabaseMediaRepository>[0];
    const repo = new SupabaseMediaRepository(fakeAdmin);

    await expect(
      repo.claimDeletionJobs(10, 60, { provider: 'cloudflare_r2', buckets: [] })
    ).rejects.toMatchObject({
      code: 'UNKNOWN_BUCKET',
      message: expect.stringContaining('OUTBOX_SCOPE_REQUIRED'),
    });
    expect(rpcSpy).not.toHaveBeenCalled();
  });
});

describe('Gate E2.3 — R-03 Shared-Environment Worker & Edge Function Safeguards', () => {
  const envSnapshot: Record<string, string | undefined> = {};
  const ENV_KEYS = [
    'RHYVIA_APP_ENV',
    'NEXT_PUBLIC_SITE_URL',
    'RHYVIA_MEDIA_WORKER_SECRET',
    'RHYVIA_MEDIA_WORKER_REQUIRE_HMAC',
    'RHYVIA_MEDIA_WORKER_ALLOW_STAGING',
    'CLOUDFLARE_R2_BUCKET',
    'CLOUDFLARE_R2_PRIVATE_BUCKET',
  ];

  beforeEach(() => {
    resetWorkerReplayCacheForTests();
    for (const k of ENV_KEYS) envSnapshot[k] = process.env[k];
  });

  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (envSnapshot[k] === undefined) delete process.env[k];
      else process.env[k] = envSnapshot[k];
    }
  });

  it('blocks staging outbox-drain worker by default and rejects production bucket collisions even when opted in', async () => {
    expect(resolveAppEnvironment({ NEXT_PUBLIC_SITE_URL: 'https://rhyvia-staging.vercel.app' })).toBe('staging');
    expect(resolveAppEnvironment({ NEXT_PUBLIC_SITE_URL: 'https://rhyvia.app' })).toBe('production');

    const defaultStaging = verifyOutboxWorkerEnvironment({
      NEXT_PUBLIC_SITE_URL: 'https://rhyvia-staging.vercel.app',
    });
    expect(defaultStaging.ok).toBe(false);
    if (!defaultStaging.ok) {
      expect(defaultStaging.status).toBe(403);
      expect(defaultStaging.code).toBe('STAGING_WORKER_DISABLED');
    }

    const collidingStaging = verifyOutboxWorkerEnvironment({
      RHYVIA_APP_ENV: 'staging',
      RHYVIA_MEDIA_WORKER_ALLOW_STAGING: 'true',
      CLOUDFLARE_R2_BUCKET: 'rhyvia',
      CLOUDFLARE_R2_PRIVATE_BUCKET: 'rhyvia-media-private-staging',
    });
    expect(collidingStaging.ok).toBe(false);
    if (!collidingStaging.ok) {
      expect(collidingStaging.status).toBe(503);
      expect(collidingStaging.code).toBe('PRODUCTION_BUCKET_COLLISION');
    }

    expect(
      assertBucketsSafeForRuntime(['rhyvia-media-staging', 'rhyvia-media-private-staging'], {
        RHYVIA_APP_ENV: 'staging',
      }).ok
    ).toBe(true);

    // End-to-end POST route test: valid HMAC + staging runtime -> 403 STAGING_WORKER_DISABLED; replay -> 409
    const secret = 'gate-e2-3-worker-secret-32chars!!';
    const ts = String(Math.floor(Date.now() / 1000));
    const idem = 'idem-gate-e2-3-staging-check';
    const pathname = '/api/v1/media/internal/outbox-drain';
    const sig = computeWorkerHmacSignature(secret, ts, 'POST', pathname, idem);

    process.env.RHYVIA_APP_ENV = 'staging';
    process.env.RHYVIA_MEDIA_WORKER_SECRET = secret;
    process.env.RHYVIA_MEDIA_WORKER_REQUIRE_HMAC = 'true';
    delete process.env.RHYVIA_MEDIA_WORKER_ALLOW_STAGING;

    const req1 = new Request(`https://rhyvia-staging.vercel.app${pathname}`, {
      method: 'POST',
      headers: {
        'x-rhyvia-worker-timestamp': ts,
        'x-rhyvia-worker-signature': sig,
        'x-rhyvia-worker-idempotency-key': idem,
      },
    });
    const res1 = await outboxDrainPost(req1);
    expect(res1.status).toBe(403);
    expect(await res1.json()).toMatchObject({ code: 'STAGING_WORKER_DISABLED' });

    // Replaying exact same signed invocation is still rejected with 409 WORKER_REPLAY before env check
    const req2 = new Request(`https://rhyvia-staging.vercel.app${pathname}`, {
      method: 'POST',
      headers: {
        'x-rhyvia-worker-timestamp': ts,
        'x-rhyvia-worker-signature': sig,
        'x-rhyvia-worker-idempotency-key': idem,
      },
    });
    const res2 = await outboxDrainPost(req2);
    expect(res2.status).toBe(409);
    expect(await res2.json()).toMatchObject({ code: 'WORKER_REPLAY' });
  });

  it('fails closed on dispatch-push dry-run mode, canonical origin allowlist, and push environment filtering', async () => {
    expect(resolvePushDryRunMode(undefined)).toBe(true);
    expect(resolvePushDryRunMode('')).toBe(true);
    expect(resolvePushDryRunMode('true')).toBe(true);
    expect(resolvePushDryRunMode('FALSE_TYPO')).toBe(true);
    expect(resolvePushDryRunMode('false')).toBe(false);

    expect(resolveCanonicalOrigin('https://evil.example')).toBe('https://rhyvia.app');
    expect(resolveCanonicalOrigin('https://rhyvia-staging.vercel.app/')).toBe('https://rhyvia-staging.vercel.app');
    expect(parseAllowedPushEnvironments('sandbox')).toEqual(['sandbox']);
    expect(parseAllowedPushEnvironments('')).toBeNull();

    const completed: Array<{ id: string; status: string; code: string | null; invalidated: boolean }> = [];
    const sendFcm = vi.fn().mockResolvedValue({ httpStatus: 200 });
    const sendApns = vi.fn().mockResolvedValue({ httpStatus: 200 });

    const deliveries: ClaimedDelivery[] = [
      {
        delivery_id: 'del-prod',
        notification_id: 'n-1',
        token_id: 't-1',
        provider: 'apns',
        environment: 'production',
        device_token: 'prod-device-token',
        attempt_count: 1,
        notification_type: 'forum_reply',
        title: 'Reply',
        body: 'Body',
        deep_link_path: '/forum/1',
        dedupe_key: 'k1',
      },
      {
        delivery_id: 'del-sandbox',
        notification_id: 'n-2',
        token_id: 't-2',
        provider: 'apns',
        environment: 'sandbox',
        device_token: 'sandbox-device-token',
        attempt_count: 1,
        notification_type: 'forum_reply',
        title: 'Reply',
        body: 'Body',
        deep_link_path: '/forum/2',
        dedupe_key: 'k2',
      },
    ];

    const summary = await dispatchClaimedBatch(
      {
        claimBatch: async () => deliveries,
        sendFcm,
        sendApns,
        completeDelivery: async (id, status, code, _next, invalidated) => {
          completed.push({ id, status, code, invalidated });
        },
      },
      { dryRun: false, allowedEnvironments: ['sandbox'] }
    );

    expect(summary.sent).toBe(1);
    expect(sendApns).toHaveBeenCalledTimes(1);
    expect(sendApns).toHaveBeenCalledWith('sandbox-device-token', 'sandbox', expect.any(Object));
    expect(completed.find((c) => c.id === 'del-prod')).toEqual({
      id: 'del-prod',
      status: 'suppressed',
      code: 'ENV_NOT_ALLOWED',
      invalidated: false,
    });
  });

  it('guards account-delete/export from staging browser origin for real users while allowing test UUIDs, prod origin, and native mobile', () => {
    const blocked = evaluateAccountLifecycleOriginGuard({
      origin: 'https://rhyvia-staging.vercel.app',
      userId: 'real-prod-user-uuid',
      blockedOriginsRaw: 'https://rhyvia-staging.vercel.app',
      allowedTestUserIdsRaw: 'test-user-uuid-1,test-user-uuid-2',
    });
    expect(blocked.allowed).toBe(false);
    expect(blocked.code).toBe('STAGING_ACCOUNT_ACTION_BLOCKED');

    expect(
      evaluateAccountLifecycleOriginGuard({
        origin: 'https://rhyvia-staging.vercel.app',
        userId: 'test-user-uuid-1',
        blockedOriginsRaw: 'https://rhyvia-staging.vercel.app',
        allowedTestUserIdsRaw: 'test-user-uuid-1,test-user-uuid-2',
      }).allowed
    ).toBe(true);

    expect(
      evaluateAccountLifecycleOriginGuard({
        origin: 'https://rhyvia.app',
        userId: 'real-prod-user-uuid',
        blockedOriginsRaw: 'https://rhyvia-staging.vercel.app',
        allowedTestUserIdsRaw: '',
      }).allowed
    ).toBe(true);

    // Native Android/Apple clients send no browser Origin header
    expect(
      evaluateAccountLifecycleOriginGuard({
        origin: null,
        userId: 'real-prod-user-uuid',
        blockedOriginsRaw: 'https://rhyvia-staging.vercel.app',
        allowedTestUserIdsRaw: '',
      }).allowed
    ).toBe(true);
  });
});

describe('Gate E2.3.3 — E2.3.2 NO-GO Remediation Regression Tests', () => {
  const envSnapshot: Record<string, string | undefined> = {};
  const ENV_KEYS = [
    'RHYVIA_APP_ENV',
    'NEXT_PUBLIC_APP_ENV',
    'NEXT_PUBLIC_SITE_URL',
    'NEXT_PUBLIC_SUPABASE_URL',
    'NEXT_PUBLIC_SUPABASE_ANON_KEY',
    'SUPABASE_SERVICE_ROLE_KEY',
    'VERCEL_ENV',
    'VERCEL_URL',
    'VERCEL_PROJECT_PRODUCTION_URL',
    'RHYVIA_STAGING_ALLOW_SHARED_BUCKETS',
    'RHYVIA_MEDIA_WORKER_SECRET',
    'RHYVIA_MEDIA_WORKER_REQUIRE_HMAC',
    'RHYVIA_MEDIA_WORKER_ALLOW_STAGING',
    'CLOUDFLARE_R2_ACCOUNT_ID',
    'CLOUDFLARE_R2_ACCESS_KEY_ID',
    'CLOUDFLARE_R2_SECRET_ACCESS_KEY',
    'CLOUDFLARE_R2_BUCKET',
    'CLOUDFLARE_R2_PRIVATE_BUCKET',
  ];

  beforeEach(() => {
    resetWorkerReplayCacheForTests();
    for (const k of ENV_KEYS) envSnapshot[k] = process.env[k];
  });

  afterEach(() => {
    vi.restoreAllMocks();
    for (const k of ENV_KEYS) {
      if (envSnapshot[k] === undefined) delete process.env[k];
      else process.env[k] = envSnapshot[k];
    }
  });

  it('H-2: completeUpload validates storage route BEFORE markProcessing, expiry enqueue, or ready-private replay (zero DB mutation, zero 500)', async () => {
    const repo = new SharedInMemoryMediaRepository();
    const stagingPublic = makeBucketProvider('cloudflare_r2', 'rhyvia-media-staging');
    const stagingPrivate = makeBucketProvider('cloudflare_r2', 'rhyvia-media-private-staging');
    const stagingService = makeService(repo, stagingPublic, stagingPrivate);

    // 1. Foreign-bucket pending_upload -> must return 409 STORAGE_ROUTE_MISMATCH WITHOUT calling markProcessing
    const foreignPending = makeMediaRecord({
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
      bucket: 'rhyvia',
      objectKey: 'm/vp/2026/12/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1/src.png',
      status: 'pending_upload',
      uploadExpiresAt: '2026-12-03T13:00:00.000Z',
    });
    repo.records.set(foreignPending.id, foreignPending);

    const pendingRes = await stagingService.completeUpload(USER_A, foreignPending.id);
    expect(pendingRes.ok).toBe(false);
    if (!pendingRes.ok) {
      expect(pendingRes.httpStatus).toBe(409);
      expect(pendingRes.error.code).toBe('STORAGE_ROUTE_MISMATCH');
    }
    expect(repo.markProcessingCalls).toHaveLength(0);
    expect(repo.records.get(foreignPending.id)?.status).toBe('pending_upload');

    // 2. Foreign-bucket EXPIRED pending_upload -> must return 409 STORAGE_ROUTE_MISMATCH WITHOUT mutating/enqueuing
    const foreignExpired = makeMediaRecord({
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2',
      bucket: 'rhyvia',
      objectKey: 'm/vp/2026/12/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2/src.png',
      status: 'pending_upload',
      uploadExpiresAt: '2026-12-03T11:00:00.000Z',
    });
    repo.records.set(foreignExpired.id, foreignExpired);

    const expiredRes = await stagingService.completeUpload(USER_A, foreignExpired.id);
    expect(expiredRes.ok).toBe(false);
    if (!expiredRes.ok) {
      expect(expiredRes.httpStatus).toBe(409);
      expect(expiredRes.error.code).toBe('STORAGE_ROUTE_MISMATCH');
    }
    expect(repo.enqueueCalls).toHaveLength(0);
    expect(repo.outbox.size).toBe(0);
    expect(repo.records.get(foreignExpired.id)?.status).toBe('pending_upload');

    // 3. Foreign-bucket READY private record -> must return 409 STORAGE_ROUTE_MISMATCH (never throw unhandled 500)
    const foreignReadyPrivate = makeMediaRecord({
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3',
      bucket: 'rhyvia-media-private',
      purpose: 'report_media',
      visibility: 'private',
      objectKey: 'm/rm/2026/12/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3/src.png',
      status: 'ready',
      deletionStatus: 'active',
    });
    repo.records.set(foreignReadyPrivate.id, foreignReadyPrivate);

    const replayRes = await stagingService.completeUpload(USER_A, foreignReadyPrivate.id);
    expect(replayRes.ok).toBe(false);
    if (!replayRes.ok) {
      expect(replayRes.httpStatus).toBe(409);
      expect(replayRes.error.code).toBe('STORAGE_ROUTE_MISMATCH');
    }
  });

  it('L-3: authorizeUpload idempotent replay and resolveMediaUrl private reject foreign-bucket records with 409 STORAGE_ROUTE_MISMATCH', async () => {
    const repo = new SharedInMemoryMediaRepository();
    const stagingPublic = makeBucketProvider('cloudflare_r2', 'rhyvia-media-staging');
    const stagingPrivate = makeBucketProvider('cloudflare_r2', 'rhyvia-media-private-staging');
    const stagingService = makeService(repo, stagingPublic, stagingPrivate);

    const existingProdPending = makeMediaRecord({
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1',
      bucket: 'rhyvia',
      objectKey: 'm/av/2026/12/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1/src.png',
      purpose: 'avatar',
      visibility: 'public',
      mimeType: 'image/png',
      expectedByteSize: 1024,
      byteSize: 1024,
      status: 'pending_upload',
      clientRequestId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      uploadExpiresAt: '2026-12-03T13:00:00.000Z',
    });
    repo.records.set(existingProdPending.id, existingProdPending);

    const authReplay = await stagingService.authorizeUpload(USER_A, {
      purpose: 'avatar',
      mimeType: 'image/png',
      byteSize: 1024,
      clientRequestId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    });
    expect(authReplay.ok).toBe(false);
    if (!authReplay.ok) {
      expect(authReplay.httpStatus).toBe(409);
      expect(authReplay.error.code).toBe('STORAGE_ROUTE_MISMATCH');
    }

    const foreignPrivate = makeMediaRecord({
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2',
      bucket: 'rhyvia-media-private',
      purpose: 'report_media',
      visibility: 'private',
      objectKey: 'm/rm/2026/12/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2/src.png',
      status: 'ready',
      deletionStatus: 'active',
    });
    repo.records.set(foreignPrivate.id, foreignPrivate);

    const resolved = await stagingService.resolveMediaUrl(USER_A, foreignPrivate.id, 'card');
    expect(resolved.ok).toBe(false);
    if (!resolved.ok) {
      expect(resolved.httpStatus).toBe(409);
      expect(resolved.error.code).toBe('STORAGE_ROUTE_MISMATCH');
    }
  });

  it('M-2: runtime-env fails closed on malformed RHYVIA_APP_ENV, staging Vercel prod URLs, development production-bucket collisions, and removes shared-bucket bypass', () => {
    // 1. Malformed non-empty RHYVIA_APP_ENV must fail closed to 'staging', never fall through to 'production'
    expect(
      resolveAppEnvironment({
        RHYVIA_APP_ENV: 'stage',
        VERCEL_ENV: 'production',
        NEXT_PUBLIC_SITE_URL: 'https://rhyvia.app',
      })
    ).toBe('staging');
    expect(
      resolveAppEnvironment({
        NEXT_PUBLIC_APP_ENV: 'prod-typo',
        VERCEL_ENV: 'production',
      })
    ).toBe('staging');

    // 2. Separate staging Vercel project (VERCEL_ENV='production' + VERCEL_PROJECT_PRODUCTION_URL='rhyvia-staging.vercel.app') -> 'staging'
    expect(
      resolveAppEnvironment({
        VERCEL_ENV: 'production',
        VERCEL_PROJECT_PRODUCTION_URL: 'rhyvia-staging.vercel.app',
      })
    ).toBe('staging');
    expect(
      resolveAppEnvironment({
        VERCEL_ENV: 'production',
        VERCEL_URL: 'https://staging.rhyvia.app',
      })
    ).toBe('staging');

    // 3. Undocumented RHYVIA_STAGING_ALLOW_SHARED_BUCKETS escape hatch MUST NOT bypass bucket protection
    const bypassAttempt = assertBucketsSafeForRuntime(['rhyvia', 'rhyvia-media-private'], {
      RHYVIA_APP_ENV: 'staging',
      RHYVIA_STAGING_ALLOW_SHARED_BUCKETS: 'true',
    });
    expect(bypassAttempt.ok).toBe(false);
    if (!bypassAttempt.ok) {
      expect(bypassAttempt.status).toBe(503);
      expect(bypassAttempt.code).toBe('PRODUCTION_BUCKET_COLLISION');
    }

    // 4. Local 'development' runtime MUST ALSO block protected production buckets & unopted outbox worker
    const devBucketGuard = assertBucketsSafeForRuntime(['rhyvia'], {
      NODE_ENV: 'development',
    });
    expect(devBucketGuard.ok).toBe(false);
    if (!devBucketGuard.ok) {
      expect(devBucketGuard.status).toBe(503);
      expect(devBucketGuard.code).toBe('PRODUCTION_BUCKET_COLLISION');
    }

    const devWorkerGuard = verifyOutboxWorkerEnvironment({
      NODE_ENV: 'development',
    });
    expect(devWorkerGuard.ok).toBe(false);
    if (!devWorkerGuard.ok) {
      expect(devWorkerGuard.status).toBe(403);
      expect(devWorkerGuard.code).toBe('STAGING_WORKER_DISABLED');
    }
  });

  it('M-3 & M-4: SupabaseMediaRepository maps permanent SQLSTATEs non-retryably and fails closed on unscoped listExpiredPendingUploads', async () => {
    for (const [sqlstate, expectedCode, expectedStatus] of [
      ['22023', 'UNKNOWN_BUCKET', 400],
      ['42501', 'AUTH_ERROR', 403],
      ['55000', 'UNCONFIGURED', 503],
    ] as const) {
      const rpcSpy = vi.fn().mockResolvedValue({
        data: null,
        error: { code: sqlstate, message: `Permanent SQL failure ${sqlstate}` },
      });
      const fakeAdmin = { rpc: rpcSpy } as unknown as ConstructorParameters<typeof SupabaseMediaRepository>[0];
      const repo = new SupabaseMediaRepository(fakeAdmin);

      await expect(
        repo.claimDeletionJobs(10, 60, {
          provider: 'cloudflare_r2',
          buckets: ['rhyvia-media-staging'],
        })
      ).rejects.toMatchObject({
        code: expectedCode,
        httpStatus: expectedStatus,
        retryable: false,
      });
    }

    // M-4: listExpiredPendingUploads MUST fail closed without querying DB when scope is empty/missing
    const fromSpy = vi.fn();
    const fakeAdmin = { from: fromSpy } as unknown as ConstructorParameters<typeof SupabaseMediaRepository>[0];
    const repo = new SupabaseMediaRepository(fakeAdmin);

    await expect(
      repo.listExpiredPendingUploads('2026-12-03T12:00:00.000Z', 25, {
        provider: 'cloudflare_r2',
        buckets: [],
      })
    ).rejects.toMatchObject({
      code: 'UNKNOWN_BUCKET',
      httpStatus: 400,
      retryable: false,
      message: expect.stringContaining('OUTBOX_SCOPE_REQUIRED'),
    });
    expect(fromSpy).not.toHaveBeenCalled();
  });

  it('M-3: outbox-drain route logs structured secret-free console.error on MediaProviderError and unexpected 500 failures', async () => {
    const secret = 'gate-e2-3-3-error-log-secret-32chars!';
    process.env.RHYVIA_APP_ENV = 'production';
    process.env.RHYVIA_MEDIA_WORKER_SECRET = secret;
    process.env.RHYVIA_MEDIA_WORKER_REQUIRE_HMAC = 'true';
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key-placeholder';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-secret-placeholder';
    process.env.CLOUDFLARE_R2_ACCOUNT_ID = 'acct123456';
    process.env.CLOUDFLARE_R2_ACCESS_KEY_ID = 'ak123456';
    process.env.CLOUDFLARE_R2_SECRET_ACCESS_KEY = 'sk-super-secret-value';
    process.env.CLOUDFLARE_R2_BUCKET = 'rhyvia';
    process.env.CLOUDFLARE_R2_PRIVATE_BUCKET = 'rhyvia-media-private';

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const pathname = '/api/v1/media/internal/outbox-drain';

    // Case 1: MediaProviderError (e.g. 503 UNCONFIGURED from missing migration / paused rollback)
    vi.spyOn(MediaService.prototype, 'sweepExpiredPendingUploads').mockRejectedValueOnce(
      new MediaProviderError('UNCONFIGURED', 'OUTBOX_UNSCOPED_CLAIM_DISABLED', {
        retryable: false,
        httpStatus: 503,
      })
    );

    const ts1 = String(Math.floor(Date.now() / 1000));
    const idem1 = 'idem-e2-3-3-provider-err';
    const sig1 = computeWorkerHmacSignature(secret, ts1, 'POST', pathname, idem1);
    const res1 = await outboxDrainPost(
      new Request(`https://rhyvia.app${pathname}`, {
        method: 'POST',
        headers: {
          'x-rhyvia-worker-timestamp': ts1,
          'x-rhyvia-worker-signature': sig1,
          'x-rhyvia-worker-idempotency-key': idem1,
        },
      })
    );
    expect(res1.status).toBe(503);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    const log1 = String(errorSpy.mock.calls[0]?.[0] ?? '');
    expect(JSON.parse(log1)).toMatchObject({
      event: 'media_outbox_drain_error',
      appEnv: 'production',
      code: 'UNCONFIGURED',
      httpStatus: 503,
      retryable: false,
    });
    expect(log1).not.toContain(secret);
    expect(log1).not.toContain('sk-super-secret-value');

    // Case 2: Unexpected runtime error -> 500 INTERNAL_ERROR with structured console.error
    vi.spyOn(MediaService.prototype, 'sweepExpiredPendingUploads').mockRejectedValueOnce(
      new Error('Unexpected database socket drop')
    );

    const ts2 = String(Math.floor(Date.now() / 1000));
    const idem2 = 'idem-e2-3-3-unexpected-err';
    const sig2 = computeWorkerHmacSignature(secret, ts2, 'POST', pathname, idem2);
    const res2 = await outboxDrainPost(
      new Request(`https://rhyvia.app${pathname}`, {
        method: 'POST',
        headers: {
          'x-rhyvia-worker-timestamp': ts2,
          'x-rhyvia-worker-signature': sig2,
          'x-rhyvia-worker-idempotency-key': idem2,
        },
      })
    );
    expect(res2.status).toBe(500);
    expect(errorSpy).toHaveBeenCalledTimes(2);
    const log2 = String(errorSpy.mock.calls[1]?.[0] ?? '');
    expect(JSON.parse(log2)).toMatchObject({
      event: 'media_outbox_drain_error',
      appEnv: 'production',
      code: 'INTERNAL_ERROR',
      httpStatus: 500,
      retryable: true,
    });
  });

  it('M-5: push-dispatch allows https://staging.rhyvia.app, normalizes uppercase origins, and validates origin inside buildPrivacySafePushPayload', () => {
    expect(resolveCanonicalOrigin('https://staging.rhyvia.app/')).toBe('https://staging.rhyvia.app');
    expect(resolveCanonicalOrigin('HTTPS://RHYVIA-STAGING.VERCEL.APP/')).toBe(
      'https://rhyvia-staging.vercel.app'
    );
    expect(resolveCanonicalOrigin('HTTPS://RHYVIA.APP')).toBe('https://rhyvia.app');

    const delivery: ClaimedDelivery = {
      delivery_id: 'del-origin',
      notification_id: 'n-origin',
      token_id: 't-origin',
      provider: 'fcm',
      environment: 'production',
      device_token: 'tok-origin',
      attempt_count: 1,
      notification_type: 'forum_reply',
      title: 'Reply',
      body: 'Body',
      deep_link_path: '/forum/99',
      dedupe_key: 'k99',
    };

    const evilPayload = buildPrivacySafePushPayload(delivery, 'https://evil.example');
    expect(evilPayload.canonicalUrl).toBe('https://rhyvia.app/forum/99');

    const stagingPayload = buildPrivacySafePushPayload(delivery, 'HTTPS://STAGING.RHYVIA.APP/');
    expect(stagingPayload.canonicalUrl).toBe('https://staging.rhyvia.app/forum/99');
  });
});

describe('Gate E2.3.5 — E2.3.4 Independent Review Remediation Regression Tests', () => {
  const envSnapshot: Record<string, string | undefined> = {};
  const ENV_KEYS = [
    'NODE_ENV',
    'RHYVIA_APP_ENV',
    'NEXT_PUBLIC_APP_ENV',
    'NEXT_PUBLIC_SITE_URL',
    'NEXT_PUBLIC_SUPABASE_URL',
    'NEXT_PUBLIC_SUPABASE_ANON_KEY',
    'SUPABASE_SERVICE_ROLE_KEY',
    'VERCEL_ENV',
    'VERCEL_URL',
    'VERCEL_PROJECT_PRODUCTION_URL',
    'RHYVIA_MEDIA_WORKER_SECRET',
    'RHYVIA_MEDIA_WORKER_REQUIRE_HMAC',
    'RHYVIA_MEDIA_WORKER_ALLOW_STAGING',
    'CLOUDFLARE_R2_ACCOUNT_ID',
    'CLOUDFLARE_R2_ACCESS_KEY_ID',
    'CLOUDFLARE_R2_SECRET_ACCESS_KEY',
    'CLOUDFLARE_R2_BUCKET',
    'CLOUDFLARE_R2_PRIVATE_BUCKET',
  ];

  beforeEach(() => {
    resetWorkerReplayCacheForTests();
    for (const k of ENV_KEYS) envSnapshot[k] = process.env[k];
  });

  afterEach(() => {
    vi.restoreAllMocks();
    for (const k of ENV_KEYS) {
      if (envSnapshot[k] === undefined) delete process.env[k];
      else process.env[k] = envSnapshot[k];
    }
  });

  it('NEW-H1 & NEW-M1: Vercel Preview, local dev pull, test runtime, conflicting signals, and NEXT_PUBLIC_APP_ENV all fail closed', () => {
    // 1. Vercel PR Preview on production project injects VERCEL_PROJECT_PRODUCTION_URL='rhyvia.app'
    expect(
      resolveAppEnvironment({
        VERCEL_ENV: 'preview',
        VERCEL_PROJECT_PRODUCTION_URL: 'rhyvia.app',
        VERCEL_URL: 'rhyvia-git-pr5-team.vercel.app',
      })
    ).toBe('staging');

    // 2. Conflicting RHYVIA_APP_ENV='production' + VERCEL_ENV='preview' -> fail closed to 'staging'
    expect(
      resolveAppEnvironment({
        RHYVIA_APP_ENV: 'production',
        VERCEL_ENV: 'preview',
        VERCEL_PROJECT_PRODUCTION_URL: 'rhyvia.app',
      })
    ).toBe('staging');

    // 3. Local dev shell after `vercel env pull` (NODE_ENV=development + prod SITE_URL) -> 'development'
    expect(
      resolveAppEnvironment({
        NODE_ENV: 'development',
        NEXT_PUBLIC_SITE_URL: 'https://rhyvia.app',
      })
    ).toBe('development');

    // 4. Conflicting RHYVIA_APP_ENV='production' + staging hostname -> fail closed to 'staging'
    expect(
      resolveAppEnvironment({
        RHYVIA_APP_ENV: 'production',
        NEXT_PUBLIC_SITE_URL: 'https://rhyvia-staging.vercel.app',
      })
    ).toBe('staging');

    // 5. VERCEL_ENV='production' on unrecognized host -> fail closed to 'staging'
    expect(
      resolveAppEnvironment({
        VERCEL_ENV: 'production',
        VERCEL_PROJECT_PRODUCTION_URL: 'unrecognized-deploy.vercel.app',
      })
    ).toBe('staging');

    // 6. Legitimate Vercel production deployment -> 'production'
    expect(
      resolveAppEnvironment({
        VERCEL_ENV: 'production',
        VERCEL_PROJECT_PRODUCTION_URL: 'rhyvia.app',
      })
    ).toBe('production');

    // 7. NEW-M1: NEXT_PUBLIC_APP_ENV='production' MUST NOT override staging hostname or test/dev server env
    expect(
      resolveAppEnvironment({
        NEXT_PUBLIC_APP_ENV: 'production',
        NEXT_PUBLIC_SITE_URL: 'https://rhyvia-staging.vercel.app',
      })
    ).toBe('staging');
    expect(
      resolveAppEnvironment({
        NEXT_PUBLIC_APP_ENV: 'production',
        NODE_ENV: 'test',
      })
    ).toBe('test');

    // 8. NEW-M1: appEnv === 'test' MUST NOT bypass bucket collision or worker guards
    const testBucketGuard = assertBucketsSafeForRuntime(['rhyvia', 'rhyvia-media-private'], {
      NODE_ENV: 'test',
    });
    expect(testBucketGuard.ok).toBe(false);
    if (!testBucketGuard.ok) {
      expect(testBucketGuard.status).toBe(503);
      expect(testBucketGuard.code).toBe('PRODUCTION_BUCKET_COLLISION');
    }

    const testWorkerGuard = verifyOutboxWorkerEnvironment({ NODE_ENV: 'test' });
    expect(testWorkerGuard.ok).toBe(false);
    if (!testWorkerGuard.ok) {
      expect(testWorkerGuard.status).toBe(403);
      expect(testWorkerGuard.code).toBe('STAGING_WORKER_DISABLED');
    }
  });

  it('NEW-M3: processDeletionOutboxBatch separates deleteObject from completeDeletionJob, continues remaining claimed jobs, and classifies completion SQLSTATEs', async () => {
    const repo = new SharedInMemoryMediaRepository();
    const key1 = 'm/vp/2026/12/11111111-1111-4111-8111-111111111111/src.png';
    const key2 = 'm/vp/2026/12/11111111-1111-4111-8111-111111111112/src.png';
    const prodPub = makeBucketProvider('cloudflare_r2', 'rhyvia', { existingKeys: [key1, key2] });
    const prodPriv = makeBucketProvider('cloudflare_r2', 'rhyvia-media-private');
    const prodSvc = makeService(repo, prodPub, prodPriv);

    repo.outbox.set('job-1', {
      id: 'job-1',
      mediaObjectId: null,
      provider: 'cloudflare_r2',
      bucket: 'rhyvia',
      objectKey: key1,
      reason: 'user_delete',
      status: 'pending',
      attempts: 0,
      maxAttempts: 3,
      nextAttemptAt: new Date(0).toISOString(),
      leaseExpiresAt: null,
      lastErrorCode: null,
    });
    repo.outbox.set('job-2', {
      id: 'job-2',
      mediaObjectId: null,
      provider: 'cloudflare_r2',
      bucket: 'rhyvia',
      objectKey: key2,
      reason: 'user_delete',
      status: 'pending',
      attempts: 0,
      maxAttempts: 3,
      nextAttemptAt: new Date(0).toISOString(),
      leaseExpiresAt: null,
      lastErrorCode: null,
    });

    const completionCalls: Array<{ jobId: string; succeeded: boolean; errorCode?: string | null }> = [];
    const origComplete = repo.completeDeletionJob.bind(repo);
    vi.spyOn(repo, 'completeDeletionJob').mockImplementation(async (jobId, succeeded, errorCode) => {
      completionCalls.push({ jobId, succeeded, errorCode });
      if (jobId === 'job-1') {
        throw new MediaProviderError('PROVIDER_ERROR', 'Transient DB blip', {
          retryable: true,
          httpStatus: 503,
        });
      }
      return origComplete(jobId, succeeded, errorCode);
    });

    const batch = await prodSvc.processDeletionOutboxBatch(10, 60);
    // Job 1 deleted from R2, DB completion threw transient error -> MUST NOT call completeDeletionJob(job-1, false, 'DELETE_FAILED')!
    // Job 2 MUST still execute and complete cleanly!
    expect(batch).toEqual({ claimed: 2, completed: 1, retried: 0, completionErrors: 1 });
    expect(completionCalls).toEqual([
      { jobId: 'job-1', succeeded: true, errorCode: null },
      { jobId: 'job-2', succeeded: true, errorCode: null },
    ]);
    expect(repo.outbox.get('job-2')?.status).toBe('completed');

    // Verify SupabaseMediaRepository.completeDeletionJob maps SQLSTATEs to MediaProviderError
    for (const [sqlstate, expectedCode, expectedStatus, expectedRetryable] of [
      ['42501', 'AUTH_ERROR', 403, false],
      ['P0002', 'NOT_FOUND', 404, false],
      ['22023', 'UNKNOWN_BUCKET', 400, false],
      ['42883', 'UNCONFIGURED', 503, false],
      ['08006', 'PROVIDER_ERROR', 503, true],
    ] as const) {
      const rpcSpy = vi.fn().mockResolvedValue({
        data: null,
        error: { code: sqlstate, message: `SQL ${sqlstate}` },
      });
      const fakeAdmin = { rpc: rpcSpy } as unknown as ConstructorParameters<typeof SupabaseMediaRepository>[0];
      const supaRepo = new SupabaseMediaRepository(fakeAdmin);
      await expect(supaRepo.completeDeletionJob('job-x', true, null)).rejects.toMatchObject({
        code: expectedCode,
        httpStatus: expectedStatus,
        retryable: expectedRetryable,
      });
    }
  });

  it('NEW-M4: SupabaseMediaRepository.listExpiredPendingUploads throws MediaProviderError on DB error instead of silently returning []', async () => {
    const limitSpy = vi.fn().mockResolvedValue({
      data: null,
      error: { code: '08006', message: 'connection failure' },
    });
    const fakeAdmin = {
      from: () => ({
        select: () => ({
          eq: () => ({
            lte: () => ({
              eq: () => ({
                in: () => ({
                  limit: limitSpy,
                }),
              }),
            }),
          }),
        }),
      }),
    } as unknown as ConstructorParameters<typeof SupabaseMediaRepository>[0];
    const supaRepo = new SupabaseMediaRepository(fakeAdmin);

    await expect(
      supaRepo.listExpiredPendingUploads('2026-12-03T12:00:00.000Z', 25, {
        provider: 'cloudflare_r2',
        buckets: ['rhyvia'],
      })
    ).rejects.toMatchObject({
      code: 'PROVIDER_ERROR',
      httpStatus: 503,
      retryable: true,
    });
  });

  it('NEW-M5: createConfiguredMediaService and non-worker media routes preserve PRODUCTION_BUCKET_COLLISION code', async () => {
    process.env.RHYVIA_APP_ENV = 'staging';
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key-placeholder';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-secret-placeholder';
    process.env.CLOUDFLARE_R2_ACCOUNT_ID = 'acct123456';
    process.env.CLOUDFLARE_R2_ACCESS_KEY_ID = 'ak123456';
    process.env.CLOUDFLARE_R2_SECRET_ACCESS_KEY = 'sk-placeholder';
    process.env.CLOUDFLARE_R2_BUCKET = 'rhyvia';
    process.env.CLOUDFLARE_R2_PRIVATE_BUCKET = 'rhyvia-media-private-staging';

    const configured = createConfiguredMediaService();
    expect(configured.ok).toBe(false);
    if (!configured.ok) {
      expect(configured).toMatchObject({ code: 'PRODUCTION_BUCKET_COLLISION' });
    }

    const res = await mediaUrlGet(
      new Request('https://rhyvia-staging.vercel.app/api/v1/media/22222222-2222-4222-8222-222222222222/url'),
      { params: Promise.resolve({ mediaId: '22222222-2222-4222-8222-222222222222' }) }
    );
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({
      code: 'PRODUCTION_BUCKET_COLLISION',
      retryable: false,
    });
  });

  it('PRE-M6: account-delete outbox enqueue handles partial 23505 duplicates idempotently and fails closed on non-23505 DB errors before auth.users deletion', async () => {
    const src = fs.readFileSync(
      path.resolve(__dirname, '../../supabase/functions/account-delete/index.ts'),
      'utf8'
    );
    expect(src).not.toMatch(/\.from\('media_deletion_outbox'\)\s*\.insert\(outboxRows\)/);
    expect(src).toContain('enqueueMediaDeletionsIdempotently');

    const ownedRows = [
      { id: 'm1', provider: 'cloudflare_r2', bucket: 'rhyvia', object_key: 'm/vp/1/src.png' },
      { id: 'm2', provider: 'cloudflare_r2', bucket: 'rhyvia-media-private', object_key: 'm/rm/2/src.png' },
      { id: 'm3', provider: 'cloudflare_r2', bucket: 'rhyvia', object_key: 'm/av/3/src.png' },
    ];

    // 1. Partial duplicate: m1 already has an active outbox job (23505) -> m2 and m3 MUST still be queued!
    const insertedKeys: string[] = [];
    const markedIds: string[] = [];
    const partialRes = await enqueueMediaDeletionsIdempotently(ownedRows, {
      markMediaPendingDelete: async (ids) => {
        markedIds.push(...ids);
      },
      insertOutboxRow: async (row) => {
        if (row.media_object_id === 'm1') {
          return { error: { code: '23505', message: 'duplicate key value violates unique constraint' } };
        }
        insertedKeys.push(row.object_key);
        return { error: null };
      },
    });
    expect(markedIds).toEqual(['m1', 'm2', 'm3']);
    expect(insertedKeys).toEqual(['m/rm/2/src.png', 'm/av/3/src.png']);
    expect(partialRes).toEqual({ queuedCount: 2, alreadyQueuedCount: 1, skippedDeletedCount: 0 });

    // 2. Real DB/transaction failure (non-23505) on m2 MUST throw and abort executeAccountDeletion BEFORE deleteAuthUser
    const deleteAuthUser = vi.fn();
    const deleteOutcome = await executeAccountDeletion(
      {
        reserveAccountDeletion: vi.fn().mockResolvedValue({
          allowed: true,
          reserved: true,
          executionToken: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          generation: 1,
          status: 'reserved',
        }),
        markAccountDeletionInFlight: vi.fn().mockResolvedValue({ updated: true, status: 'deleting_auth', generation: 1 }),
        releaseAccountDeletionReservation: vi.fn().mockResolvedValue(undefined),
        finalizeAccountDeletionReservation: vi.fn().mockResolvedValue(true),
        listUserStoragePaths: vi.fn().mockResolvedValue([]),
        removeStoragePaths: vi.fn().mockResolvedValue({ failedPaths: [] }),
        enqueueOwnedMediaDeletions: async () => {
          const res = await enqueueMediaDeletionsIdempotently(ownedRows, {
            markMediaPendingDelete: async () => {},
            insertOutboxRow: async (row) => {
              if (row.media_object_id === 'm1') {
                return { error: { code: '23505', message: 'already queued' } };
              }
              if (row.media_object_id === 'm2') {
                return { error: { code: '40001', message: 'serialization failure' } };
              }
              return { error: null };
            },
          });
          return { queuedCount: res.queuedCount + res.alreadyQueuedCount };
        },
        deleteUserPushTokens: vi.fn().mockResolvedValue(undefined),
        deleteAuthUser,
      },
      { id: USER_A.id, email: 'a@rhyvia.app' },
      { confirmation: 'DELETE' }
    );
    expect(deleteOutcome.ok).toBe(false);
    if (!deleteOutcome.ok) {
      expect(deleteOutcome.status).toBe(502);
      expect(deleteOutcome.code).toBe('PARTIAL_STORAGE_CLEANUP');
      expect(deleteOutcome.retryable).toBe(true);
    }
    expect(deleteAuthUser).not.toHaveBeenCalled();
  });

  it('NEW-L2: evaluateAccountLifecycleOriginGuard falls back to Referer and normalizes default :443 port', () => {
    const refererBlocked = evaluateAccountLifecycleOriginGuard({
      origin: null,
      referer: 'https://rhyvia-staging.vercel.app/profile/settings?tab=danger',
      userId: 'real-prod-user',
      blockedOriginsRaw: 'https://rhyvia-staging.vercel.app',
      allowedTestUserIdsRaw: '',
    } as Parameters<typeof evaluateAccountLifecycleOriginGuard>[0]);
    expect(refererBlocked.allowed).toBe(false);
    expect(refererBlocked.code).toBe('STAGING_ACCOUNT_ACTION_BLOCKED');

    const portBlocked = evaluateAccountLifecycleOriginGuard({
      origin: 'https://rhyvia-staging.vercel.app:443',
      userId: 'real-prod-user',
      blockedOriginsRaw: 'https://rhyvia-staging.vercel.app',
      allowedTestUserIdsRaw: '',
    });
    expect(portBlocked.allowed).toBe(false);
    expect(portBlocked.code).toBe('STAGING_ACCOUNT_ACTION_BLOCKED');
  });

  it('NEW-L3: authorizeUpload pending replay uses expectedByteSize when byteSize is null, and R2 config rejects uppercase bucket names', async () => {
    const repo = new SharedInMemoryMediaRepository();
    const stagingPublic = makeBucketProvider('cloudflare_r2', 'rhyvia-media-staging');
    const stagingPrivate = makeBucketProvider('cloudflare_r2', 'rhyvia-media-private-staging');
    const stagingService = makeService(repo, stagingPublic, stagingPrivate);

    // Real DB pending_upload rows have byteSize = null and expectedByteSize = requested size
    const pendingWithNullByteSize = makeMediaRecord({
      id: 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1',
      bucket: 'rhyvia',
      objectKey: 'm/av/2026/12/dddddddd-dddd-4ddd-8ddd-ddddddddddd1/src.png',
      purpose: 'avatar',
      visibility: 'public',
      mimeType: 'image/png',
      expectedByteSize: 1024,
      byteSize: null,
      status: 'pending_upload',
      clientRequestId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
      uploadExpiresAt: '2026-12-03T13:00:00.000Z',
    });
    repo.records.set(pendingWithNullByteSize.id, pendingWithNullByteSize);

    const authReplay = await stagingService.authorizeUpload(USER_A, {
      purpose: 'avatar',
      mimeType: 'image/png',
      byteSize: 1024,
      clientRequestId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    });
    expect(authReplay.ok).toBe(false);
    if (!authReplay.ok) {
      expect(authReplay.httpStatus).toBe(409);
      expect(authReplay.error.code).toBe('STORAGE_ROUTE_MISMATCH');
    }

    const upperCfg = validateCloudflareR2Config({
      CLOUDFLARE_R2_ACCOUNT_ID: 'acct123456',
      CLOUDFLARE_R2_ACCESS_KEY_ID: 'ak123456',
      CLOUDFLARE_R2_SECRET_ACCESS_KEY: 'sk123456',
      CLOUDFLARE_R2_BUCKET: 'RHYVIA-STAGING',
      CLOUDFLARE_R2_PRIVATE_BUCKET: 'rhyvia-media-private-staging',
    });
    expect(upperCfg.ok).toBe(false);
  });

  it('NEW-L4 & NEW-L5: multi-provider additionalProviders claim/sweep scopes, 42883/transient claim errors, and concurrent-race ready-private replay', async () => {
    const repo = new SharedInMemoryMediaRepository();
    const r2Pub = makeBucketProvider('cloudflare_r2', 'rhyvia', { existingKeys: [] });
    const r2Priv = makeBucketProvider('cloudflare_r2', 'rhyvia-media-private', { existingKeys: [] });
    const legacySupa = makeBucketProvider('supabase_storage', 'report-media', {
      existingKeys: ['u1/legacy.jpg'],
    });

    const multiSvc = new MediaService({
      repository: repo,
      provider: r2Pub,
      privateProvider: r2Priv,
      additionalProviders: [legacySupa],
      delivery: {
        publicBaseUrl: 'https://media.rhyvia.app',
        imagesTransformEnabled: false,
        imagesTransformBaseUrl: null,
        uploadTtlSeconds: 300,
        signedReadTtlSeconds: 300,
      },
      now: () => new Date('2026-12-03T12:00:00.000Z'),
    });

    repo.outbox.set('job-supa-multi', {
      id: 'job-supa-multi',
      mediaObjectId: null,
      provider: 'supabase_storage',
      bucket: 'report-media',
      objectKey: 'u1/legacy.jpg',
      reason: 'account_delete',
      status: 'pending',
      attempts: 0,
      maxAttempts: 3,
      nextAttemptAt: new Date(0).toISOString(),
      leaseExpiresAt: null,
      lastErrorCode: null,
    });

    const multiDrain = await multiSvc.processDeletionOutboxBatch(10, 60);
    expect(multiDrain).toEqual({ claimed: 1, completed: 1, retried: 0 });
    expect(legacySupa.deletedKeys).toEqual(['u1/legacy.jpg']);

    // Verify 42883 -> non-retryable 503 UNCONFIGURED, transient -> retryable 503 PROVIDER_ERROR
    for (const [code, expCode, expRetryable] of [
      ['42883', 'UNCONFIGURED', false],
      ['08006', 'PROVIDER_ERROR', true],
    ] as const) {
      const rpcSpy = vi.fn().mockResolvedValue({ data: null, error: { code, message: `err ${code}` } });
      const supaRepo = new SupabaseMediaRepository(
        { rpc: rpcSpy } as unknown as ConstructorParameters<typeof SupabaseMediaRepository>[0]
      );
      await expect(
        supaRepo.claimDeletionJobs(5, 60, { provider: 'cloudflare_r2', buckets: ['rhyvia'] })
      ).rejects.toMatchObject({ code: expCode, httpStatus: 503, retryable: expRetryable });
    }

    // Verify outbox-drain HTTP 503 PRODUCTION_BUCKET_COLLISION when staging opts into worker with prod bucket
    const secret = 'gate-e2-3-5-collision-secret-32chars!';
    const ts = String(Math.floor(Date.now() / 1000));
    const idem = 'idem-e2-3-5-bucket-collision';
    const pathname = '/api/v1/media/internal/outbox-drain';
    const sig = computeWorkerHmacSignature(secret, ts, 'POST', pathname, idem);

    process.env.RHYVIA_APP_ENV = 'staging';
    process.env.RHYVIA_MEDIA_WORKER_SECRET = secret;
    process.env.RHYVIA_MEDIA_WORKER_REQUIRE_HMAC = 'true';
    process.env.RHYVIA_MEDIA_WORKER_ALLOW_STAGING = 'true';
    process.env.CLOUDFLARE_R2_BUCKET = 'rhyvia';
    process.env.CLOUDFLARE_R2_PRIVATE_BUCKET = 'rhyvia-media-private-staging';

    const collisionRes = await outboxDrainPost(
      new Request(`https://rhyvia-staging.vercel.app${pathname}`, {
        method: 'POST',
        headers: {
          'x-rhyvia-worker-timestamp': ts,
          'x-rhyvia-worker-signature': sig,
          'x-rhyvia-worker-idempotency-key': idem,
        },
      })
    );
    expect(collisionRes.status).toBe(503);
    expect(await collisionRes.json()).toMatchObject({
      code: 'PRODUCTION_BUCKET_COLLISION',
      retryable: false,
    });
  });
});

describe('Gate E2.4.2 — M0-SEC-L2 & M0-SEC-L4 Remediation Regression Tests', () => {
  it('M0-SEC-L2: Origin: null and invalid Origin headers fall back to Referer without weakening staging restrictions', () => {
    const blockedOriginsRaw = 'https://rhyvia-staging.vercel.app';
    const allowedTestUserIdsRaw = 'test-user-allow-1';

    // 1. Literal "null" Origin (case-insensitive / padded) MUST fall back to Referer and block staging
    for (const opaqueOrigin of ['null', 'NULL', '  null  ']) {
      const res = evaluateAccountLifecycleOriginGuard({
        origin: opaqueOrigin,
        referer: 'https://rhyvia-staging.vercel.app/profile/settings?tab=danger',
        userId: 'real-prod-user',
        blockedOriginsRaw,
        allowedTestUserIdsRaw,
      });
      expect(res.allowed).toBe(false);
      expect(res.code).toBe('STAGING_ACCOUNT_ACTION_BLOCKED');

      // Allowlisted staging test UUID still permitted
      expect(
        evaluateAccountLifecycleOriginGuard({
          origin: opaqueOrigin,
          referer: 'https://rhyvia-staging.vercel.app/profile',
          userId: 'test-user-allow-1',
          blockedOriginsRaw,
          allowedTestUserIdsRaw,
        }).allowed
      ).toBe(true);
    }

    // 2. Literal "null" Origin with valid production Referer, absent Referer, or invalid Referer -> allowed
    expect(
      evaluateAccountLifecycleOriginGuard({
        origin: 'null',
        referer: 'https://rhyvia.app/profile',
        userId: 'real-prod-user',
        blockedOriginsRaw,
        allowedTestUserIdsRaw,
      }).allowed
    ).toBe(true);

    expect(
      evaluateAccountLifecycleOriginGuard({
        origin: 'null',
        referer: null,
        userId: 'real-prod-user',
        blockedOriginsRaw,
        allowedTestUserIdsRaw,
      }).allowed
    ).toBe(true);

    expect(
      evaluateAccountLifecycleOriginGuard({
        origin: 'null',
        referer: 'not-a-valid-url',
        userId: 'real-prod-user',
        blockedOriginsRaw,
        allowedTestUserIdsRaw,
      }).allowed
    ).toBe(true);

    // 3. Invalid / non-HTTP(S) Origin MUST NOT shadow a staging Referer
    for (const badOrigin of ['not-a-url', 'javascript:alert(1)', 'file:///etc/passwd', 'ftp://rhyvia.app']) {
      const res = evaluateAccountLifecycleOriginGuard({
        origin: badOrigin,
        referer: 'https://rhyvia-staging.vercel.app:443/account',
        userId: 'real-prod-user',
        blockedOriginsRaw,
        allowedTestUserIdsRaw,
      });
      expect(res.allowed).toBe(false);
      expect(res.code).toBe('STAGING_ACCOUNT_ACTION_BLOCKED');
    }

    // 4. Absent Origin + valid staging Referer -> blocked; absent Origin + valid prod Referer -> allowed; both absent -> allowed
    expect(
      evaluateAccountLifecycleOriginGuard({
        origin: undefined,
        referer: 'https://rhyvia-staging.vercel.app/profile',
        userId: 'real-prod-user',
        blockedOriginsRaw,
        allowedTestUserIdsRaw,
      }).allowed
    ).toBe(false);

    expect(
      evaluateAccountLifecycleOriginGuard({
        origin: null,
        referer: 'https://rhyvia.app/profile',
        userId: 'real-prod-user',
        blockedOriginsRaw,
        allowedTestUserIdsRaw,
      }).allowed
    ).toBe(true);

    expect(
      evaluateAccountLifecycleOriginGuard({
        origin: null,
        referer: null,
        userId: 'real-prod-user',
        blockedOriginsRaw,
        allowedTestUserIdsRaw,
      }).allowed
    ).toBe(true);

    // 5. Invalid Origin + invalid Referer -> allowed (no staging origin)
    expect(
      evaluateAccountLifecycleOriginGuard({
        origin: 'not-a-url',
        referer: 'also-not-a-url',
        userId: 'real-prod-user',
        blockedOriginsRaw,
        allowedTestUserIdsRaw,
      }).allowed
    ).toBe(true);

    // 6. Valid Origin takes precedence over Referer (staging Origin blocked even with prod/invalid Referer; prod Origin allowed)
    expect(
      evaluateAccountLifecycleOriginGuard({
        origin: 'https://rhyvia-staging.vercel.app',
        referer: 'https://rhyvia.app/profile',
        userId: 'real-prod-user',
        blockedOriginsRaw,
        allowedTestUserIdsRaw,
      }).allowed
    ).toBe(false);

    expect(
      evaluateAccountLifecycleOriginGuard({
        origin: 'https://rhyvia-staging.vercel.app',
        referer: 'not-a-url',
        userId: 'real-prod-user',
        blockedOriginsRaw,
        allowedTestUserIdsRaw,
      }).allowed
    ).toBe(false);

    expect(
      evaluateAccountLifecycleOriginGuard({
        origin: 'https://rhyvia.app',
        referer: 'https://rhyvia-staging.vercel.app/profile',
        userId: 'real-prod-user',
        blockedOriginsRaw,
        allowedTestUserIdsRaw,
      }).allowed
    ).toBe(true);
  });

  it('M0-SEC-L4: account-delete guards markMediaPendingDelete with .neq(deletion_status, deleted) and handles already-deleted, pending, failed, and concurrent cleanup races', async () => {
    // 1. Static source verification on supabase/functions/account-delete/index.ts
    const src = fs.readFileSync(
      path.resolve(__dirname, '../../supabase/functions/account-delete/index.ts'),
      'utf8'
    );
    const markBlockMatch = src.match(/markMediaPendingDelete:\s*async\s*\(ids\)\s*=>\s*\{[\s\S]*?\},/);
    expect(markBlockMatch, 'markMediaPendingDelete block must exist in account-delete/index.ts').toBeTruthy();
    const markBlock = markBlockMatch![0];
    expect(markBlock).toContain(".update({ status: 'pending_delete', deletion_status: 'queued' })");
    expect(markBlock).toContain(".in('id', [...ids])");
    expect(markBlock).toContain(".neq('deletion_status', 'deleted')");
    expect(markBlock).toContain(".select('id')");

    // 2. Stateful in-memory simulation mirroring exact DB semantics:
    //    - m-already-deleted: already deletion_status='deleted' before SELECT (excluded upfront)
    //    - m-concurrent-deleted: active at SELECT, concurrently marked 'deleted' before UPDATE
    //    - m-pending: already 'queued' with active outbox row (23505 on insert)
    //    - m-failed: previously 'failed' (dead_lettered) -> must be re-queued cleanly on retry
    //    - m-active: normal active media -> must be marked pending_delete/queued and enqueued
    type MediaRowState = {
      id: string;
      provider: string;
      bucket: string;
      object_key: string;
      status: string;
      deletion_status: 'active' | 'queued' | 'failed' | 'deleted';
    };
    const dbMedia = new Map<string, MediaRowState>([
      [
        'm-already-deleted',
        {
          id: 'm-already-deleted',
          provider: 'cloudflare_r2',
          bucket: 'rhyvia',
          object_key: 'm/av/1/already.png',
          status: 'deleted',
          deletion_status: 'deleted',
        },
      ],
      [
        'm-concurrent-deleted',
        {
          id: 'm-concurrent-deleted',
          provider: 'cloudflare_r2',
          bucket: 'rhyvia',
          object_key: 'm/vp/2/raced.png',
          status: 'pending_delete',
          deletion_status: 'queued',
        },
      ],
      [
        'm-pending',
        {
          id: 'm-pending',
          provider: 'cloudflare_r2',
          bucket: 'rhyvia-media-private',
          object_key: 'm/rm/3/pending.png',
          status: 'pending_delete',
          deletion_status: 'queued',
        },
      ],
      [
        'm-failed',
        {
          id: 'm-failed',
          provider: 'cloudflare_r2',
          bucket: 'rhyvia',
          object_key: 'm/vp/4/failed.png',
          status: 'pending_delete',
          deletion_status: 'failed',
        },
      ],
      [
        'm-active',
        {
          id: 'm-active',
          provider: 'cloudflare_r2',
          bucket: 'rhyvia',
          object_key: 'm/vp/5/active.png',
          status: 'ready',
          deletion_status: 'active',
        },
      ],
    ]);
    const activeOutboxMediaIds = new Set<string>(['m-pending']);
    const insertedOutboxIds: string[] = [];

    // Initial SELECT mirrors `.neq('deletion_status', 'deleted')`
    const selected = [...dbMedia.values()].filter((r) => r.deletion_status !== 'deleted');
    expect(selected.map((r) => r.id)).not.toContain('m-already-deleted');

    // Simulate concurrent outbox worker completing `m-concurrent-deleted` BEFORE markMediaPendingDelete runs
    const raced = dbMedia.get('m-concurrent-deleted')!;
    raced.status = 'deleted';
    raced.deletion_status = 'deleted';

    const raceRes = await enqueueMediaDeletionsIdempotently(selected, {
      markMediaPendingDelete: async (ids) => {
        const updated: string[] = [];
        for (const id of ids) {
          const row = dbMedia.get(id);
          if (row && row.deletion_status !== 'deleted') {
            row.status = 'pending_delete';
            row.deletion_status = 'queued';
            updated.push(id);
          }
        }
        return updated;
      },
      insertOutboxRow: async (row) => {
        if (activeOutboxMediaIds.has(row.media_object_id)) {
          return { error: { code: '23505', message: 'duplicate active outbox job' } };
        }
        activeOutboxMediaIds.add(row.media_object_id);
        insertedOutboxIds.push(row.media_object_id);
        return { error: null };
      },
    });

    // Verify race safety & idempotency
    expect(raceRes).toEqual({
      queuedCount: 2, // m-failed + m-active
      alreadyQueuedCount: 1, // m-pending (23505)
      skippedDeletedCount: 1, // m-concurrent-deleted
    });
    expect(insertedOutboxIds).toEqual(['m-failed', 'm-active']);
    expect(dbMedia.get('m-already-deleted')?.deletion_status).toBe('deleted');
    expect(dbMedia.get('m-concurrent-deleted')?.deletion_status).toBe('deleted');
    expect(dbMedia.get('m-concurrent-deleted')?.status).toBe('deleted');
    expect(dbMedia.get('m-failed')?.deletion_status).toBe('queued');
    expect(dbMedia.get('m-active')?.deletion_status).toBe('queued');

    // 3. Re-running account-delete enqueue (retry) is completely idempotent (0 newly queued, 3 alreadyQueued, 0 skipped)
    const retrySelected = [...dbMedia.values()].filter((r) => r.deletion_status !== 'deleted');
    const retryRes = await enqueueMediaDeletionsIdempotently(retrySelected, {
      markMediaPendingDelete: async (ids) =>
        ids.filter((id) => dbMedia.get(id)?.deletion_status !== 'deleted'),
      insertOutboxRow: async (row) =>
        activeOutboxMediaIds.has(row.media_object_id)
          ? { error: { code: '23505', message: 'duplicate active outbox job' } }
          : { error: null },
    });
    expect(retryRes).toEqual({ queuedCount: 0, alreadyQueuedCount: 3, skippedDeletedCount: 0 });

    // 4. All rows concurrently deleted before markMediaPendingDelete -> zero outbox inserts, executeAccountDeletion succeeds cleanly
    const insertSpy = vi.fn();
    const deleteAuthUser = vi.fn().mockResolvedValue({ deleted: true, alreadyGone: false });
    const allDeletedOutcome = await executeAccountDeletion(
      {
        reserveAccountDeletion: vi.fn().mockResolvedValue({
          allowed: true,
          reserved: true,
          executionToken: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          generation: 1,
          status: 'reserved',
        }),
        markAccountDeletionInFlight: vi.fn().mockResolvedValue({ updated: true, status: 'deleting_auth', generation: 1 }),
        releaseAccountDeletionReservation: vi.fn().mockResolvedValue(undefined),
        finalizeAccountDeletionReservation: vi.fn().mockResolvedValue(true),
        listUserStoragePaths: vi.fn().mockResolvedValue([]),
        removeStoragePaths: vi.fn().mockResolvedValue({ failedPaths: [] }),
        enqueueOwnedMediaDeletions: async () => {
          const res = await enqueueMediaDeletionsIdempotently(
            [{ id: 'm-gone', provider: 'cloudflare_r2', bucket: 'rhyvia', object_key: 'm/av/9/gone.png' }],
            {
              markMediaPendingDelete: async () => [],
              insertOutboxRow: insertSpy,
            }
          );
          expect(res).toEqual({ queuedCount: 0, alreadyQueuedCount: 0, skippedDeletedCount: 1 });
          return { queuedCount: res.queuedCount + res.alreadyQueuedCount };
        },
        deleteUserPushTokens: vi.fn().mockResolvedValue(undefined),
        deleteAuthUser,
      },
      { id: USER_A.id, email: 'a@rhyvia.app' },
      { confirmation: 'DELETE' }
    );
    expect(allDeletedOutcome.ok).toBe(true);
    expect(insertSpy).not.toHaveBeenCalled();
    expect(deleteAuthUser).toHaveBeenCalledTimes(1);
  });

  it('recognizes canonical production rhyvia.fishu.io.vn with and without RHYVIA_APP_ENV while failing closed on previews, staging conflicts, and unknown hosts', async () => {
    const prodBuckets = ['rhyvia', 'rhyvia-media-private'] as const;

    // 1. Canonical production WITHOUT RHYVIA_APP_ENV (Vercel production + non-Vercel Node host)
    const prodVercelNoExplicit = {
      VERCEL_ENV: 'production',
      VERCEL_PROJECT_PRODUCTION_URL: 'rhyvia.fishu.io.vn',
      NEXT_PUBLIC_SITE_URL: 'https://rhyvia.fishu.io.vn',
      VERCEL_URL: 'rhyvia-prod-build-abc123.vercel.app',
    };
    expect(resolveAppEnvironment(prodVercelNoExplicit)).toBe('production');
    expect(assertBucketsSafeForRuntime(prodBuckets, prodVercelNoExplicit)).toEqual({
      ok: true,
      appEnv: 'production',
    });
    expect(verifyOutboxWorkerEnvironment(prodVercelNoExplicit)).toEqual({
      ok: true,
      appEnv: 'production',
    });

    expect(
      resolveAppEnvironment({ NEXT_PUBLIC_SITE_URL: 'https://rhyvia.fishu.io.vn' })
    ).toBe('production');
    expect(
      resolveAppEnvironment({
        VERCEL_ENV: 'production',
        VERCEL_PROJECT_PRODUCTION_URL: 'RHYVIA.FISHU.IO.VN',
      })
    ).toBe('production');

    // 2. Canonical production WITH RHYVIA_APP_ENV='production'
    const prodVercelWithExplicit = {
      RHYVIA_APP_ENV: 'production',
      ...prodVercelNoExplicit,
    };
    expect(resolveAppEnvironment(prodVercelWithExplicit)).toBe('production');
    expect(assertBucketsSafeForRuntime(prodBuckets, prodVercelWithExplicit)).toEqual({
      ok: true,
      appEnv: 'production',
    });
    expect(verifyOutboxWorkerEnvironment(prodVercelWithExplicit)).toEqual({
      ok: true,
      appEnv: 'production',
    });

    // 3. Production-project Vercel Preview (VERCEL_PROJECT_PRODUCTION_URL='rhyvia.fishu.io.vn') -> fail closed to 'staging'
    const prodProjectPreview = {
      VERCEL_ENV: 'preview',
      VERCEL_PROJECT_PRODUCTION_URL: 'rhyvia.fishu.io.vn',
      NEXT_PUBLIC_SITE_URL: 'https://rhyvia.fishu.io.vn',
      VERCEL_URL: 'rhyvia-git-pr18-fishuvn.vercel.app',
    };
    expect(resolveAppEnvironment(prodProjectPreview)).toBe('staging');
    expect(
      resolveAppEnvironment({ ...prodProjectPreview, RHYVIA_APP_ENV: 'production' })
    ).toBe('staging');

    const previewBucketGuard = assertBucketsSafeForRuntime(prodBuckets, prodProjectPreview);
    expect(previewBucketGuard.ok).toBe(false);
    if (!previewBucketGuard.ok) {
      expect(previewBucketGuard.status).toBe(503);
      expect(previewBucketGuard.code).toBe('PRODUCTION_BUCKET_COLLISION');
    }

    const previewWorkerGuard = verifyOutboxWorkerEnvironment({
      ...prodProjectPreview,
      RHYVIA_APP_ENV: 'production',
    });
    expect(previewWorkerGuard.ok).toBe(false);
    if (!previewWorkerGuard.ok) {
      expect(previewWorkerGuard.status).toBe(403);
      expect(previewWorkerGuard.code).toBe('STAGING_WORKER_DISABLED');
    }

    // 4. rhyvia-staging.vercel.app with conflicting production signals -> ALWAYS fail closed to 'staging'
    const stagingWithConflictingProd = {
      RHYVIA_APP_ENV: 'production',
      VERCEL_ENV: 'production',
      NEXT_PUBLIC_APP_ENV: 'production',
      NEXT_PUBLIC_SITE_URL: 'https://rhyvia-staging.vercel.app',
      VERCEL_PROJECT_PRODUCTION_URL: 'rhyvia.fishu.io.vn',
    };
    expect(resolveAppEnvironment(stagingWithConflictingProd)).toBe('staging');
    expect(
      resolveAppEnvironment({
        RHYVIA_APP_ENV: 'production',
        VERCEL_ENV: 'production',
        NEXT_PUBLIC_SITE_URL: 'https://rhyvia.fishu.io.vn',
        VERCEL_PROJECT_PRODUCTION_URL: 'rhyvia-staging.vercel.app',
      })
    ).toBe('staging');
    expect(
      resolveAppEnvironment({
        RHYVIA_APP_ENV: 'production',
        VERCEL_ENV: 'production',
        NEXT_PUBLIC_SITE_URL: 'https://rhyvia.fishu.io.vn',
        VERCEL_URL: 'rhyvia-staging.vercel.app',
      })
    ).toBe('staging');

    const stagingBucketGuard = assertBucketsSafeForRuntime(prodBuckets, stagingWithConflictingProd);
    expect(stagingBucketGuard.ok).toBe(false);
    if (!stagingBucketGuard.ok) {
      expect(stagingBucketGuard.status).toBe(503);
      expect(stagingBucketGuard.code).toBe('PRODUCTION_BUCKET_COLLISION');
    }

    const stagingWorkerGuard = verifyOutboxWorkerEnvironment(stagingWithConflictingProd);
    expect(stagingWorkerGuard.ok).toBe(false);
    if (!stagingWorkerGuard.ok) {
      expect(stagingWorkerGuard.status).toBe(403);
      expect(stagingWorkerGuard.code).toBe('STAGING_WORKER_DISABLED');
    }

    // 5. Unknown hosts, subdomains, lookalikes, malformed URLs, and conflicting flags -> fail closed to 'staging'
    for (const untrustedEnv of [
      { VERCEL_ENV: 'production', NEXT_PUBLIC_SITE_URL: 'https://sub.rhyvia.fishu.io.vn' },
      { RHYVIA_APP_ENV: 'production', NEXT_PUBLIC_SITE_URL: 'https://sub.rhyvia.fishu.io.vn' },
      { VERCEL_ENV: 'production', NEXT_PUBLIC_SITE_URL: 'https://rhyvia.fishu.io.vn.evil.example' },
      { RHYVIA_APP_ENV: 'production', VERCEL_PROJECT_PRODUCTION_URL: 'rhyvia-abc123.vercel.app' },
      { RHYVIA_APP_ENV: 'production', NEXT_PUBLIC_SITE_URL: 'https://user:pass@rhyvia.fishu.io.vn' },
      { RHYVIA_APP_ENV: 'production', NEXT_PUBLIC_SITE_URL: 'https://@rhyvia.fishu.io.vn' },
      { RHYVIA_APP_ENV: 'production', NEXT_PUBLIC_SITE_URL: 'http://[malformed' },
      {
        VERCEL_ENV: 'production',
        NODE_ENV: 'development',
        VERCEL_PROJECT_PRODUCTION_URL: 'rhyvia.fishu.io.vn',
      },
      {
        RHYVIA_APP_ENV: 'production',
        VERCEL_ENV: 'production',
        NEXT_PUBLIC_SITE_URL: 'https://rhyvia.fishu.io.vn',
        NEXT_PUBLIC_APP_ENV: 'staging',
      },
      {
        RHYVIA_APP_ENV: 'production',
        VERCEL_ENV: 'unexpected',
        NEXT_PUBLIC_SITE_URL: 'https://rhyvia.fishu.io.vn',
      },
    ]) {
      expect(resolveAppEnvironment(untrustedEnv)).toBe('staging');
    }
    expect(
      resolveAppEnvironment({
        NEXT_PUBLIC_SITE_URL: 'https://rhyvia.fishu.io.vn',
        VERCEL_PROJECT_PRODUCTION_URL: 'other-preview.vercel.app',
      })
    ).toBe('development');

    // 6. End-to-end createConfiguredMediaService() & outbox-drain guard integration via process.env
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://dfngybicrsbgbdwcefin.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
    process.env.CLOUDFLARE_R2_ACCOUNT_ID = '0123456789abcdef0123456789abcdef';
    process.env.CLOUDFLARE_R2_ACCESS_KEY_ID = 'r2-access-key';
    process.env.CLOUDFLARE_R2_SECRET_ACCESS_KEY = 'r2-secret-key';
    process.env.CLOUDFLARE_R2_BUCKET = 'rhyvia';
    process.env.CLOUDFLARE_R2_PRIVATE_BUCKET = 'rhyvia-media-private';
    delete process.env.RHYVIA_APP_ENV;
    delete process.env.NEXT_PUBLIC_APP_ENV;
    delete process.env.RHYVIA_MEDIA_WORKER_ALLOW_STAGING;

    // 6a. Canonical production rhyvia.fishu.io.vn without RHYVIA_APP_ENV -> media service allowed
    process.env.VERCEL_ENV = 'production';
    process.env.VERCEL_PROJECT_PRODUCTION_URL = 'rhyvia.fishu.io.vn';
    process.env.NEXT_PUBLIC_SITE_URL = 'https://rhyvia.fishu.io.vn';
    process.env.VERCEL_URL = 'rhyvia-prod-abc123.vercel.app';
    expect(createConfiguredMediaService().ok).toBe(true);

    // 6b. Production-project preview -> media service blocked with PRODUCTION_BUCKET_COLLISION
    process.env.VERCEL_ENV = 'preview';
    const previewMediaSvc = createConfiguredMediaService();
    expect(previewMediaSvc.ok).toBe(false);
    if (!previewMediaSvc.ok) {
      expect(previewMediaSvc.code).toBe('PRODUCTION_BUCKET_COLLISION');
    }

    // 6c. rhyvia-staging.vercel.app with conflicting production signals -> media service 503 + outbox-drain 403
    process.env.RHYVIA_APP_ENV = 'production';
    process.env.VERCEL_ENV = 'production';
    process.env.NEXT_PUBLIC_SITE_URL = 'https://rhyvia-staging.vercel.app';
    process.env.VERCEL_PROJECT_PRODUCTION_URL = 'rhyvia.fishu.io.vn';

    const conflictingMediaSvc = createConfiguredMediaService();
    expect(conflictingMediaSvc.ok).toBe(false);
    if (!conflictingMediaSvc.ok) {
      expect(conflictingMediaSvc.code).toBe('PRODUCTION_BUCKET_COLLISION');
    }

    const secret = 'rhyvia-prod-hostname-worker-secret-32c!';
    const ts = String(Math.floor(Date.now() / 1000));
    const idem = 'idem-rhyvia-staging-conflict-check';
    const pathname = '/api/v1/media/internal/outbox-drain';
    const sig = computeWorkerHmacSignature(secret, ts, 'POST', pathname, idem);
    process.env.RHYVIA_MEDIA_WORKER_SECRET = secret;
    process.env.RHYVIA_MEDIA_WORKER_REQUIRE_HMAC = 'true';

    const outboxRes = await outboxDrainPost(
      new Request(`https://rhyvia-staging.vercel.app${pathname}`, {
        method: 'POST',
        headers: {
          'x-rhyvia-worker-timestamp': ts,
          'x-rhyvia-worker-signature': sig,
          'x-rhyvia-worker-idempotency-key': idem,
        },
      })
    );
    expect(outboxRes.status).toBe(403);
    expect(await outboxRes.json()).toMatchObject({ code: 'STAGING_WORKER_DISABLED' });
  });
});
